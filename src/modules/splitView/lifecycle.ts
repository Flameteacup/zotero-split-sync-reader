import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import { getPref } from "../../utils/prefs";
import {
  createSplitReaderAdapter,
  forwardReaderCustomEvent,
} from "../../utils/readerEventBridge";
import {
  addAnnotationsToActiveNote,
  clearReadAloudStateForSide,
  getReadAloudEnabledVoices,
  getReadAloudRemoteInterface,
  getReadAloudVoices,
  handleAnnotationDelete,
  handleAnnotationSave,
  handleReadAloudStatus,
  installReadAloudEnabledVoicesWriteHook,
  isReadAloudAvailable,
  openReadAloudFirstRunDialog,
  openReadAloudVoicesDialog,
  pauseReadAloudInBrowser,
  setDataTransferAnnotations,
  setReadAloudEnabledVoices,
  setReadAloudVoice,
  setSplitTabAudioStatus,
  setupAnnotationManagerSync,
  setupSelectionSync,
  shouldSyncLastReadAloudPositionFromBrowser,
  syncLastReadAloudPositionToItem,
  syncReadAloudVoicesToSplitReaders,
  uninstallReadAloudEnabledVoicesWriteHook,
} from "./bridge";
import {
  findReusableReaderTabID,
  getCurrentViewStateFromBrowser,
  getStoredViewState,
  getViewStateFromReader,
  prepareSeparateViewTarget,
  prepareTabDataForSingleReaderClose,
  refreshOpenSplitViewTabTitles,
  registerTabLookup,
  renameSplitViewTab,
  restoreSeparateViewTarget,
  saveViewStateToDisk,
  unregisterTabLookup,
  updateTabDataForSession,
  waitForReaderReady,
  waitForSplitViewToSettle,
  waitForTabClosed,
} from "./session";
import {
  cacheViewerContainers,
  clearLegacySyncEnabledPref,
  getActiveParentItemID,
  getDefaultPrimarySide,
  getInternalReaderFromBrowser,
  getReconcileSettleMs,
  getReaderForBrowser,
  getShortcutsEnabled,
  isBrowserAlive,
  removeTrackedListenersForSide,
  SELF_HANDLED_READER_EVENTS,
  SPLIT_VIEW_PROMPT_COMMAND_ID,
  splitViewHooks,
  splitViewStore,
  trackEventListener,
  trackTimeout,
} from "./state";
import {
  applyAutoReconcileSettings,
  applySyncModeSettings,
  detachPdfJsEventListenersForSide,
  initSyncState,
  setPrimarySide,
  setupCtrlKeyListener,
  setupMainWindowKeyboardListener,
  setupResizeListener,
  setupZoomSyncForBrowser,
  startSyncPolling,
  stopSyncPolling,
} from "./sync";
import type { SeparateViewTarget, SplitSide, SplitTabState } from "./types";
import {
  createReaderBrowser,
  handleSidebarToggle,
  hideReaderSidenav,
  injectContextPaneHandler,
  installToolbarCloseButton,
  openContextMenu,
  setContextPaneOpenForBrowser,
  setupContextPane,
  setupContextPaneObserver,
  setupResizerDrag,
  showContextPaneForSplitView,
  showItemPrompt,
  updateBrowserFlex,
  updateContextPane,
  updateScrollbarColors,
  updateToolbarSyncButtons,
} from "./ui";

// =========================================================================
// Browser & Reader Lifecycle Helpers
// =========================================================================

function waitForBrowserLoad(browser: XULBrowserElement): Promise<void> {
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const maxAttempts = 200;

    const check = () => {
      attempts++;
      try {
        const win = browser.contentWindow;
        if (win && win.document && win.document.readyState === "complete") {
          const wrappedWin = (win as any).wrappedJSObject || win;
          if (typeof wrappedWin.createReader === "function") {
            resolve();
            return;
          }
        }
      } catch {
        // Ignore errors during check
      }

      if (attempts >= maxAttempts) {
        reject(new Error("Timeout waiting for browser to load"));
        return;
      }

      setTimeout(check, 100);
    };

    check();
  });
}

async function waitForInternalReader(
  browser: XULBrowserElement,
): Promise<void> {
  const maxAttempts = 100;
  let attempts = 0;

  while (attempts < maxAttempts) {
    attempts++;
    try {
      const internalReader = getInternalReaderFromBrowser(browser);
      if (internalReader && internalReader._primaryView) {
        if (internalReader._primaryView.initializedPromise) {
          try {
            await internalReader._primaryView.initializedPromise;
          } catch (e) {
            Zotero.debug(`Split view: primaryView initialization failed: ${e}`);
          }
        }
        return;
      }
    } catch {
      // Ignore errors during check
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error("Timeout waiting for internal reader");
}

function unloadBrowser(browser: XULBrowserElement): void {
  try {
    if (isBrowserAlive(browser)) {
      browser.setAttribute("src", "about:blank");
    }
  } catch {
    // Ignore errors
  }
}

async function closeReaderWithoutClosingTab(reader: any): Promise<void> {
  try {
    const win = reader._window;

    if (win) {
      try {
        if (reader._handleLoad) {
          win.removeEventListener("DOMContentLoaded", reader._handleLoad);
        }
        if (reader._handlePointerDown) {
          win.removeEventListener("pointerdown", reader._handlePointerDown);
        }
        if (reader._handlePointerUp) {
          win.removeEventListener("pointerup", reader._handlePointerUp);
        }
      } catch (e) {
        Zotero.debug(
          `Split view: closeReader - removeEventListener failed: ${e}`,
        );
      }
    }

    if (typeof reader.uninit === "function") {
      try {
        reader.uninit();
      } catch (e) {
        Zotero.debug(`Split view: closeReader - uninit failed: ${e}`);
      }
    }

    if (reader._iframe) {
      unloadBrowser(reader._iframe);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    try {
      reader._internalReader = null;
      reader._iframeWindow = null;
    } catch (e) {
      Zotero.debug(`Split view: closeReader - clear refs failed: ${e}`);
    }

    const readers = (Zotero.Reader as any)._readers;
    const index = readers.indexOf(reader);
    if (index !== -1) {
      readers.splice(index, 1);
    }
  } catch (e) {
    Zotero.debug(`Split view: closeReaderWithoutClosingTab failed: ${e}`);
  }
}

async function initializeReader(
  tabID: string,
  browser: XULBrowserElement,
  item: Zotero.Item,
  popupset: XULElement,
  viewState?: any,
  isRight = false,
): Promise<void> {
  await waitForBrowserLoad(browser);

  const win = browser.contentWindow;
  if (!win) throw new Error("Browser contentWindow not available");

  const wrappedWin = (win as any).wrappedJSObject || win;
  const side: SplitSide = isRight ? "right" : "left";

  const data = {
    url: `zotero://attachment/${Zotero.API.getLibraryPrefix(item.libraryID)}/items/${item.key}/`,
  };

  const annotationItems = item.getAnnotations();
  const annotations = await Promise.all(
    annotationItems.map(async (annot: Zotero.Item) => {
      try {
        if (!annot || !annot.isAnnotation()) {
          return null;
        }
        const json: any = await Zotero.Annotations.toJSON(annot);
        json.id = annot.key;
        delete json.key;
        for (const key in json) {
          if (!Array.isArray(json[key])) {
            json[key] = json[key] || "";
          }
        }
        json.tags = json.tags || [];
        return json;
      } catch {
        return null;
      }
    }),
  );
  const validAnnotations = annotations.filter((a) => a !== null);

  const ftl: string[] = [];
  try {
    ftl.push(
      Zotero.File.getContentsFromURL("chrome://zotero/locale/zotero.ftl"),
    );
  } catch {
    // Ignore FTL loading errors
  }
  try {
    ftl.push(
      Zotero.File.getContentsFromURL("chrome://zotero/locale/reader.ftl"),
    );
  } catch {
    // Ignore FTL loading errors
  }

  const itemRef = item;
  const browserRef = browser;
  const popupsetRef = popupset;
  const readAloudEnabled = isReadAloudAvailable();
  const readAloudEnabledVoices = readAloudEnabled
    ? await getReadAloudEnabledVoices()
    : {};
  const readAloudRemoteInterface = readAloudEnabled
    ? getReadAloudRemoteInterface(win)
    : null;

  const showContextPaneToggle = isRight;
  const mainWin = Zotero.getMainWindow();
  const contextPaneOpen = isRight
    ? !((mainWin as any).ZoteroContextPane?.collapsed ?? true)
    : false;

  const isStacked = Zotero.Prefs.get("layout") === "stacked";
  const bottomPlaceholderHeight = isStacked ? 0 : null;

  const readerAdapter = createSplitReaderAdapter({
    tabID,
    item: itemRef,
    iframeWindow: win,
    getInternalReader: () => getInternalReaderFromBrowser(browserRef),
    addToNote: (annots) => addAnnotationsToActiveNote(itemRef, annots),
    instanceID: `${config.addonRef}-${tabID}-${side}`,
  });
  const customEventHandler = (event: Event) => {
    const liveState = splitViewStore.stateMap.get(tabID);
    if (!liveState || liveState.isCleaningUp) return;
    const eventType = (event as any)?.detail?.wrappedJSObject?.type;
    if (SELF_HANDLED_READER_EVENTS.has(eventType)) return;
    forwardReaderCustomEvent(
      event,
      readerAdapter,
      (args) =>
        Components.utils.cloneInto(args, win, {
          wrapReflectors: true,
          cloneFunctions: true,
        }),
      (eventData) => (Zotero.Reader as any)._dispatchEvent(eventData),
    );
  };
  const bridgeState = splitViewStore.stateMap.get(tabID);
  if (bridgeState) {
    trackEventListener(
      bridgeState,
      win,
      "customEvent",
      customEventHandler as EventListener,
      undefined,
      side,
    );
  }

  const readerConfig = {
    type: "pdf",
    data,
    annotations: validAnnotations,
    readOnly: false,
    authorName:
      item.library.libraryType === "group" ? Zotero.Users.getCurrentName() : "",
    showContextPaneToggle,
    contextPaneOpen,
    sidebarWidth: 240,
    sidebarOpen: false,
    bottomPlaceholderHeight,
    rtl: (Zotero as any).rtl,
    fontSize: Zotero.Prefs.get("fontSize"),
    ftl,
    showAnnotations: true,
    textSelectionAnnotationMode: Zotero.Prefs.get(
      "reader.textSelectionAnnotationMode",
    ),
    customThemes:
      (Zotero as any).SyncedSettings?.get(
        Zotero.Libraries.userLibraryID,
        "readerCustomThemes",
      ) ?? [],
    lightTheme: Zotero.Prefs.get("reader.lightTheme"),
    darkTheme: Zotero.Prefs.get("reader.darkTheme"),
    fontFamily: Zotero.Prefs.get("reader.ebookFontFamily"),
    hyphenate: Zotero.Prefs.get("reader.ebookHyphenate"),
    autoDisableNoteTool: Zotero.Prefs.get("reader.autoDisableTool.note"),
    autoDisableTextTool: Zotero.Prefs.get("reader.autoDisableTool.text"),
    autoDisableImageTool: Zotero.Prefs.get("reader.autoDisableTool.image"),
    sidebarView: Zotero.Prefs.get("reader.lastSidebarTab"),
    ...(readAloudEnabled
      ? {
          enableReadAloud: true,
          readAloudVoices: getReadAloudVoices(),
          readAloudEnabledVoices,
          readAloudRemoteInterface,
          loggedIn: !!(Zotero.Sync as any)?.Runner?.enabled,
        }
      : {}),
    primaryViewState: viewState,
    onOpenContextMenu: () => {
      const params = wrappedWin.contextMenuParams;
      if (params) {
        openContextMenu(browserRef, popupsetRef, params);
      }
    },
    onToggleSidebar: (open: boolean) => {
      handleSidebarToggle(tabID, browserRef, open);
    },
    onChangeSidebarWidth: (_width: number) => {},
    onChangeViewState: (vs: any, _primary: boolean) => {
      const s = splitViewStore.stateMap.get(tabID);
      if (s && !s.isCleaningUp) {
        const isLeft = browserRef === s.leftBrowser;
        const stateCopy = JSON.parse(JSON.stringify(vs));
        if (isLeft) {
          s.leftViewState = stateCopy;
        } else {
          s.rightViewState = stateCopy;
        }
        if (shouldSyncLastReadAloudPositionFromBrowser(s, browserRef, vs)) {
          syncLastReadAloudPositionToItem(itemRef, vs);
        }
      }
    },
    onSaveAnnotations: async (annots: any[], callback: () => void) => {
      await handleAnnotationSave(itemRef, annots);
      if (callback) callback();
    },
    onDeleteAnnotations: (ids: string[]) => {
      void handleAnnotationDelete(itemRef, ids);
    },
    onAddToNote: (_annotations: any[]) => {},
    onOpenTagsPopup: (_id: string, _x: number, _y: number) => {},
    onClosePopup: () => {},
    onOpenLink: (url: string) => {
      Zotero.launchURL(url);
    },
    onCopyImage: (_dataURL: string) => {},
    onSaveImageAs: (_dataURL: string) => {},
    onSetDataTransferAnnotations: (
      dataTransfer: any,
      annots: any[],
      fromText: boolean,
    ) => {
      setDataTransferAnnotations(dataTransfer, annots, fromText, itemRef.id);
    },
    onToggleContextPane: () => {
      const mw = Zotero.getMainWindow();
      if ((mw as any).ZoteroContextPane) {
        (mw as any).ZoteroContextPane.togglePane();
        setTimeout(() => {
          const s = splitViewStore.stateMap.get(tabID);
          if (s?.rightBrowser) {
            const isOpen = !((mw as any).ZoteroContextPane?.collapsed ?? true);
            setContextPaneOpenForBrowser(s.rightBrowser, isOpen);
          }
        }, 50);
      }
    },
    ...(readAloudEnabled
      ? {
          onSetReadAloudVoice: (d: any) => {
            setReadAloudVoice(d);
          },
          onSetReadAloudEnabledVoices: async (d: any) => {
            await setReadAloudEnabledVoices(d);
          },
          onSetReadAloudStatus: (status: any) => {
            handleReadAloudStatus(tabID, browserRef, status);
          },
          onPurchaseReadAloudCredits: () => {
            try {
              const { ZOTERO_CONFIG } = ChromeUtils.importESModule(
                "resource://zotero/config.mjs",
              ) as any;
              const url = ZOTERO_CONFIG?.READ_ALOUD_URL;
              if (url) Zotero.launchURL(url);
            } catch {
              // Ignore
            }
          },
          onLogIn: () => {
            setTimeout(() =>
              (Zotero.Utilities.Internal as any).openPreferences(
                "zotero-prefpane-account",
                { action: "logIn" },
              ),
            );
          },
          onOpenReadAloudFirstRunPopup: ({ lang }: any) => {
            openReadAloudFirstRunDialog(browserRef, lang, ftl);
          },
          onOpenReadAloudVoicesPopup: ({ lang, tier }: any) => {
            setTimeout(() => {
              void openReadAloudVoicesDialog(browserRef, lang, tier, ftl);
            });
          },
        }
      : {}),
  };

  wrappedWin.createReader(
    Components.utils.cloneInto(readerConfig, win, {
      wrapReflectors: true,
      cloneFunctions: true,
    }),
  );

  await waitForInternalReader(browser);
  installToolbarCloseButton(tabID, browser, side);

  if (!isRight) {
    hideReaderSidenav(browser);
  } else {
    injectContextPaneHandler(browser);
  }
}

// =========================================================================
// Activation, Focus & Browser Replacement
// =========================================================================

export function activateSide(
  tabID: string,
  side: SplitSide,
  win: Window,
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  const shouldPromotePrimary =
    getPref("followFocusPrimary") &&
    state.primarySide !== null &&
    state.primarySide !== side;
  state.lastGestureSide = side;
  if (state.activeSide === side && !shouldPromotePrimary) return;

  state.activeSide = side;

  if (shouldPromotePrimary) {
    state.primarySide = side;
    state.lastPrimarySide = side;
    stopSyncPolling(tabID);
    initSyncState(tabID);
    startSyncPolling(tabID);
  }

  updateScrollbarColors(tabID);
  updateToolbarSyncButtons(tabID);

  if (state.leftParentItemID === state.rightParentItemID) return;

  const parentItemID =
    side === "left" ? state.leftParentItemID : state.rightParentItemID;
  updateContextPane(tabID, win, parentItemID);
}

function setupBrowserFocusListeners(
  tabID: string,
  browser: XULBrowserElement,
  side: SplitSide,
  win: Window,
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return;

  const scheduleActivation = () =>
    win.setTimeout(() => {
      activateSide(tabID, side, win);
    }, 0);
  const clickHandler = () => scheduleActivation();
  const focusHandler = () => scheduleActivation();
  trackEventListener(
    state,
    browser,
    "click",
    clickHandler as EventListener,
    true,
    side,
  );
  trackEventListener(
    state,
    browser,
    "focus",
    focusHandler as EventListener,
    true,
    side,
  );
}

function setupFocusListeners(
  tabID: string,
  leftBrowser: XULBrowserElement,
  rightBrowser: XULBrowserElement,
  win: Window,
): void {
  setupBrowserFocusListeners(tabID, leftBrowser, "left", win);
  setupBrowserFocusListeners(tabID, rightBrowser, "right", win);
}

async function replaceBrowser(
  tabID: string,
  side: SplitSide,
): Promise<XULBrowserElement | null> {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return null;

  const oldBrowser = side === "left" ? state.leftBrowser : state.rightBrowser;
  const container = oldBrowser.parentNode;
  if (!container) return null;

  const oldReader = getReaderForBrowser(oldBrowser);
  if (oldReader) {
    await closeReaderWithoutClosingTab(oldReader);
  }
  clearReadAloudStateForSide(state, side);
  detachPdfJsEventListenersForSide(state, side);
  removeTrackedListenersForSide(state, side, oldBrowser);

  const doc = oldBrowser.ownerDocument;
  if (!doc) return null;
  const newBrowser = doc.createXULElement("browser") as XULBrowserElement;

  newBrowser.setAttribute("type", "content");
  newBrowser.setAttribute("transparent", "true");
  newBrowser.setAttribute("src", "resource://zotero/reader/reader.html");

  newBrowser.className = oldBrowser.className;

  const oldStyle = (oldBrowser as any).style;
  (newBrowser as any).style.flex = oldStyle.flex;
  (newBrowser as any).style.minWidth = oldStyle.minWidth;
  (newBrowser as any).style.maxWidth = oldStyle.maxWidth;
  (newBrowser as any).style.overflow = oldStyle.overflow;
  (newBrowser as any).style.boxSizing = oldStyle.boxSizing;

  container.replaceChild(newBrowser, oldBrowser);

  if (side === "left") {
    state.leftBrowser = newBrowser;
  } else {
    state.rightBrowser = newBrowser;
  }

  return newBrowser;
}

export async function selectAndLoadPDF(
  tabID: string,
  targetSide: SplitSide,
): Promise<void> {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  const currentItemID =
    targetSide === "left" ? state.leftItemID : state.rightItemID;
  const currentItem = Zotero.Items.get(currentItemID);

  const selectedPDF = await showItemPrompt(currentItem.libraryID);
  if (!selectedPDF) return;

  if (selectedPDF.id === currentItemID) {
    const popup = new ztoolkit.ProgressWindow(addon.data.config.addonName, {
      closeOnClick: true,
    })
      .createLine({
        text: getString("splitview-loaded"),
        type: "default",
        icon: `chrome://${config.addonRef}/content/icons/svreader.svg`,
      })
      .show();
    popup.startCloseTimer(2000);
    return;
  }

  try {
    const hadPrimary = !!state.primarySide;
    if (hadPrimary) {
      stopSyncPolling(tabID);
    }

    const newViewState = await getStoredViewState(selectedPDF);
    const popupset =
      targetSide === "left" ? state.leftPopupset : state.rightPopupset;

    const newBrowser = await replaceBrowser(tabID, targetSide);
    if (!newBrowser) {
      throw new Error("Failed to replace browser element");
    }

    const win = state.mainWindow || Zotero.getMainWindow();
    await initializeReader(
      tabID,
      newBrowser,
      selectedPDF,
      popupset,
      newViewState,
      targetSide === "right",
    );

    setupBrowserFocusListeners(tabID, newBrowser, targetSide, win);
    setupCtrlKeyListener(tabID, newBrowser, targetSide);
    setupZoomSyncForBrowser(tabID, newBrowser, targetSide);

    if (targetSide === "left") {
      state.leftItemID = selectedPDF.id;
      state.leftParentItemID = selectedPDF.parentItemID || selectedPDF.id;
    } else {
      state.rightItemID = selectedPDF.id;
      state.rightParentItemID = selectedPDF.parentItemID || selectedPDF.id;
    }

    state.isSamePDF = state.leftItemID === state.rightItemID;

    if (state.isSamePDF) {
      setupAnnotationManagerSync(tabID);
      setupSelectionSync(tabID);
    }

    updateScrollbarColors(tabID);
    updateToolbarSyncButtons(tabID);
    updateTabDataForSession(tabID);

    await renameSplitViewTab(tabID);

    if (hadPrimary) {
      trackTimeout(
        state,
        () => {
          const s = splitViewStore.stateMap.get(tabID);
          if (s && s.primarySide) {
            cacheViewerContainers(tabID);
            initSyncState(tabID);
            startSyncPolling(tabID);
          }
        },
        500,
      );
    }

    const popup = new ztoolkit.ProgressWindow(addon.data.config.addonName, {
      closeOnClick: true,
    })
      .createLine({
        text: getString("splitview-loaded"),
        type: "default",
        icon: `chrome://${config.addonRef}/content/icons/svreader.svg`,
      })
      .show();
    popup.startCloseTimer(2000);
  } catch (e) {
    Zotero.debug(`Split view: Error loading PDF on ${targetSide} side: ${e}`);

    const popup = new ztoolkit.ProgressWindow(addon.data.config.addonName, {
      closeOnClick: true,
    })
      .createLine({
        text: getString("splitview-not-found"),
        type: "error",
        icon: `chrome://${config.addonRef}/content/icons/svreader.svg`,
      })
      .show();
    popup.startCloseTimer(2000);
  }
}

export async function swapPDFs(tabID: string): Promise<void> {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  try {
    let leftCurrentState: any = null;
    let rightCurrentState: any = null;
    try {
      leftCurrentState = getCurrentViewStateFromBrowser(state.leftBrowser);
    } catch {
      // Browser may be dead
    }
    try {
      rightCurrentState = getCurrentViewStateFromBrowser(state.rightBrowser);
    } catch {
      // Browser may be dead
    }
    const leftViewState = leftCurrentState || state.leftViewState;
    const rightViewState = rightCurrentState || state.rightViewState;

    const oldLeftItemID = state.leftItemID;
    const oldRightItemID = state.rightItemID;
    const oldLeftParentItemID = state.leftParentItemID;
    const oldRightParentItemID = state.rightParentItemID;

    const hadPrimary = !!state.primarySide;
    if (hadPrimary) {
      stopSyncPolling(tabID);
    }

    const newLeftBrowser = await replaceBrowser(tabID, "left");
    const newRightBrowser = await replaceBrowser(tabID, "right");
    if (!newLeftBrowser || !newRightBrowser) {
      throw new Error("Failed to replace browser elements for swap");
    }

    state.leftItemID = oldRightItemID;
    state.rightItemID = oldLeftItemID;
    state.leftParentItemID = oldRightParentItemID;
    state.rightParentItemID = oldLeftParentItemID;
    state.leftViewState = rightViewState;
    state.rightViewState = leftViewState;

    const newLeftItem = Zotero.Items.get(state.leftItemID);
    const newRightItem = Zotero.Items.get(state.rightItemID);
    if (!newLeftItem || !newRightItem) {
      throw new Error("Failed to get items for swap");
    }

    const win = state.mainWindow || Zotero.getMainWindow();
    await Promise.all([
      initializeReader(
        tabID,
        newLeftBrowser,
        newLeftItem,
        state.leftPopupset,
        rightViewState,
        false,
      ),
      initializeReader(
        tabID,
        newRightBrowser,
        newRightItem,
        state.rightPopupset,
        leftViewState,
        true,
      ),
    ]);

    setupFocusListeners(tabID, newLeftBrowser, newRightBrowser, win);
    setupCtrlKeyListener(tabID, newLeftBrowser, "left");
    setupCtrlKeyListener(tabID, newRightBrowser, "right");
    setupZoomSyncForBrowser(tabID, newLeftBrowser, "left");
    setupZoomSyncForBrowser(tabID, newRightBrowser, "right");

    updateScrollbarColors(tabID);
    updateToolbarSyncButtons(tabID);

    const activeParentItemID =
      state.activeSide === "left"
        ? state.leftParentItemID
        : state.rightParentItemID;
    updateContextPane(tabID, win, activeParentItemID);

    if (state.isSamePDF) {
      setupAnnotationManagerSync(tabID);
      setupSelectionSync(tabID);
    }

    updateTabDataForSession(tabID);
    await renameSplitViewTab(tabID);

    if (hadPrimary) {
      trackTimeout(
        state,
        () => {
          const s = splitViewStore.stateMap.get(tabID);
          if (s && s.primarySide) {
            cacheViewerContainers(tabID);
            initSyncState(tabID);
            startSyncPolling(tabID);
          }
        },
        500,
      );
    }

    const popup = new ztoolkit.ProgressWindow(addon.data.config.addonName, {
      closeOnClick: true,
    })
      .createLine({
        text: getString("splitview-swap-pdf"),
        type: "default",
        icon: `chrome://${config.addonRef}/content/icons/svreader.svg`,
      })
      .show();
    popup.startCloseTimer(2000);
  } catch (e) {
    Zotero.debug(`Split view: Error swapping PDFs: ${e}`);
  }
}

// =========================================================================
// Split View Creation, Separation, Reversion & Cleanup
// =========================================================================

function createSplitLayoutContainer(
  win: Window,
  container: Element,
  tabID: string,
) {
  const newContainer = container.cloneNode(false) as HTMLElement;
  container.parentNode?.replaceChild(newContainer, container);

  (newContainer as any).setContextPaneOpen = function (open: boolean) {
    this.dispatchEvent(
      new win.CustomEvent("tab-context-pane-toggle", {
        detail: { open },
      }),
    );
  };
  (newContainer as any).setBottomPlaceholderHeight = function (height: number) {
    this.dispatchEvent(
      new win.CustomEvent("tab-bottom-placeholder-resize", {
        detail: { height },
      }),
    );
  };
  (newContainer as any).onTabSelectionChanged = function (selected: boolean) {
    this.dispatchEvent(
      new win.CustomEvent("tab-selection-change", {
        detail: { selected },
      }),
    );
  };

  (newContainer as any).style.display = "flex";
  (newContainer as any).style.flexDirection = "row";
  (newContainer as any).style.width = "100%";
  (newContainer as any).style.height = "100%";
  (newContainer as any).style.overflow = "hidden";

  const mainHbox = win.document.createXULElement("hbox") as XULElement;
  (mainHbox as any).style.display = "flex";
  (mainHbox as any).style.flexDirection = "row";
  (mainHbox as any).style.flex = "1 1 100%";
  (mainHbox as any).style.width = "100%";
  (mainHbox as any).style.height = "100%";
  (mainHbox as any).style.minWidth = "0";
  (mainHbox as any).style.overflow = "hidden";
  (mainHbox as any).style.boxSizing = "border-box";

  const leftBrowser = createReaderBrowser(win);
  const rightBrowser = createReaderBrowser(win);

  const resizer = win.document.createXULElement("box") as XULElement;
  resizer.className = "split-view-resizer";
  (resizer as any).style.cssText = `
    width: 1px;
    min-width: 1px;
    max-width: 1px;
    flex: 0 0 1px;
    cursor: ew-resize;
    background: var(--fill-quarternary, rgba(0, 0, 0, 0.1));
    position: relative;
    z-index: 100;
    box-sizing: border-box;
  `;
  resizer.setAttribute("mousethrough", "never");

  const leftPopupset = win.document.createXULElement("popupset") as XULElement;
  const rightPopupset = win.document.createXULElement("popupset") as XULElement;

  mainHbox.appendChild(leftBrowser);
  mainHbox.appendChild(resizer);
  mainHbox.appendChild(rightBrowser);
  newContainer.appendChild(mainHbox);
  newContainer.appendChild(leftPopupset);
  newContainer.appendChild(rightPopupset);

  const bottomPlaceholderHandler = (event: any) => {
    const s = splitViewStore.stateMap.get(tabID);
    if (!s || s.isCleaningUp) return;
    const height =
      event.detail?.height !== undefined ? event.detail.height : null;
    try {
      const leftReader = getInternalReaderFromBrowser(s.leftBrowser);
      const rightReader = getInternalReaderFromBrowser(s.rightBrowser);
      if (leftReader?.setBottomPlaceholderHeight) {
        leftReader.setBottomPlaceholderHeight(height);
      }
      if (rightReader?.setBottomPlaceholderHeight) {
        rightReader.setBottomPlaceholderHeight(height);
      }
    } catch {
      // Ignore errors
    }
  };

  const contextPaneToggleHandler = (event: any) => {
    const s = splitViewStore.stateMap.get(tabID);
    if (!s || s.isCleaningUp) return;
    const open = event.detail?.open ?? false;
    if (s.rightBrowser) {
      setContextPaneOpenForBrowser(s.rightBrowser, open);
    }
  };

  const tabSelectionChangeHandler = () => {};

  newContainer.addEventListener(
    "tab-bottom-placeholder-resize",
    bottomPlaceholderHandler,
  );
  newContainer.addEventListener(
    "tab-context-pane-toggle",
    contextPaneToggleHandler,
  );
  newContainer.addEventListener(
    "tab-selection-change",
    tabSelectionChangeHandler,
  );

  return {
    newContainer,
    mainHbox,
    leftBrowser,
    rightBrowser,
    resizer,
    leftPopupset,
    rightPopupset,
    bottomPlaceholderHandler,
    contextPaneToggleHandler,
    tabSelectionChangeHandler,
  };
}

export async function handleSplitView(reader: any): Promise<void> {
  const tabID = reader.tabID;
  try {
    const existingState = splitViewStore.stateMap.get(tabID);
    if (existingState && !existingState.isCleaningUp) {
      cleanupTab(tabID);
    }

    await new Promise((resolve) => setTimeout(resolve, 50));

    const currentItem = Zotero.Items.get(reader.itemID);
    const selectedPDF = await showItemPrompt(currentItem.libraryID);
    if (!selectedPDF) return;

    if (selectedPDF.id === reader.itemID) {
      await convertToSamePDFSplitView(reader);
    } else {
      await convertToSplitView(reader, selectedPDF);
    }
  } catch {
    const s = splitViewStore.stateMap.get(tabID);
    if (s && !s.isCleaningUp) {
      cleanupTab(tabID);
    }
  }
}

export async function convertToSplitView(
  currentReader: any,
  secondaryPDF: Zotero.Item,
): Promise<void> {
  const win = Zotero.getMainWindow();
  const Zotero_Tabs = (win as any).Zotero_Tabs;

  const tabID = currentReader.tabID;
  const leftItemID = currentReader.itemID;
  const leftItem = Zotero.Items.get(leftItemID);
  const container = win.document.getElementById(tabID);
  if (!container) {
    throw new Error("Tab container not found");
  }

  const leftViewState = await getViewStateFromReader(currentReader);
  const rightViewState = await getStoredViewState(secondaryPDF);

  await closeReaderWithoutClosingTab(currentReader);

  const layout = createSplitLayoutContainer(win, container, tabID);
  const leftParentItemID = leftItem.parentItemID || leftItem.id;
  const rightParentItemID = secondaryPDF.parentItemID || secondaryPDF.id;

  let originalTitle: string | undefined;
  try {
    const { tab } = Zotero_Tabs._getTab(tabID);
    originalTitle = tab?.title;
  } catch {
    originalTitle = undefined;
  }

  const defaultPrimary = getDefaultPrimarySide();
  const newState: SplitTabState = {
    tabID,
    container: layout.newContainer as unknown as XUL.Box,
    leftBrowser: layout.leftBrowser,
    rightBrowser: layout.rightBrowser,
    leftPopupset: layout.leftPopupset,
    rightPopupset: layout.rightPopupset,
    leftItemID,
    rightItemID: secondaryPDF.id,
    leftParentItemID,
    rightParentItemID,
    primarySide: defaultPrimary,
    lastPrimarySide: defaultPrimary ?? "left",
    activeSide: "left",
    readAloudSide: null,
    readAloudStatuses: { left: null, right: null },
    scrollHandler: null,
    scrollHandlerBrowser: null,
    syncPaused: false,
    sidebarToggleTimers: [],
    ctrlPressed: false,
    zoomingCount: 0,
    eventListeners: [],
    timeoutIds: [],
    toolbarCloseObservers: [],
    leftViewerContainer: null,
    rightViewerContainer: null,
    splitRatio: 0.5,
    leftViewState,
    rightViewState,
    isCleaningUp: false,
    isSamePDF: false,
    isSyncingSelection: false,
    annotationItemIDs: [],
    scrollSyncRAFPending: false,
    lastScrollSyncTime: 0,
    wheelZoomSyncPending: false,
    resizeTimerId: null,
    reconcileTimerId: null,
    reconcileDueAt: 0,
    pdfJsBusListeners: [],
    pdfJsBusActive: false,
    pageSyncRAFPending: false,
    syncModeOverride: null,
    pageSyncOffsetOverride: null,
    lastGestureSide: null,
    lastProgrammaticScrollAt: 0,
    secondaryGestureHandler: null,
    gestureHandlerBrowser: null,
    mainWindow: win,
    originalTitle,
  };
  splitViewStore.stateMap.set(tabID, newState);

  newState.eventListeners.push(
    {
      target: layout.newContainer,
      type: "tab-bottom-placeholder-resize",
      listener: layout.bottomPlaceholderHandler as EventListener,
    },
    {
      target: layout.newContainer,
      type: "tab-context-pane-toggle",
      listener: layout.contextPaneToggleHandler as EventListener,
    },
    {
      target: layout.newContainer,
      type: "tab-selection-change",
      listener: layout.tabSelectionChangeHandler as EventListener,
    },
  );

  setupResizerDrag(
    tabID,
    layout.resizer,
    layout.leftBrowser,
    layout.rightBrowser,
    layout.mainHbox,
    win,
  );
  updateBrowserFlex(
    layout.leftBrowser,
    layout.rightBrowser,
    newState.splitRatio,
  );
  ensureGlobalTabNotifier(win);
  setupContextPane(tabID, win);

  try {
    await Promise.all([
      initializeReader(
        tabID,
        layout.leftBrowser,
        leftItem,
        layout.leftPopupset,
        leftViewState,
        false,
      ),
      initializeReader(
        tabID,
        layout.rightBrowser,
        secondaryPDF,
        layout.rightPopupset,
        rightViewState,
        true,
      ),
    ]);

    const popup = new ztoolkit.ProgressWindow(addon.data.config.addonName, {
      closeOnClick: true,
    })
      .createLine({
        text: getString("splitview-loaded"),
        type: "default",
        icon: `chrome://${config.addonRef}/content/icons/svreader.svg`,
      })
      .show();
    popup.startCloseTimer(3000);

    const curState = splitViewStore.stateMap.get(tabID);
    if (curState) {
      curState.activeSide = "left";
      updateContextPane(tabID, win, curState.leftParentItemID);
    }

    setupFocusListeners(tabID, layout.leftBrowser, layout.rightBrowser, win);

    trackTimeout(
      newState,
      () => {
        const s = splitViewStore.stateMap.get(tabID);
        if (!s) return;
        setupResizeListener(tabID, win);
        setupCtrlKeyListener(tabID, layout.leftBrowser, "left");
        setupCtrlKeyListener(tabID, layout.rightBrowser, "right");
        setupMainWindowKeyboardListener(tabID, win);
        setupZoomSyncForBrowser(tabID, layout.leftBrowser, "left");
        setupZoomSyncForBrowser(tabID, layout.rightBrowser, "right");
        setupContextPaneObserver(tabID, win);
        if (s.primarySide) {
          cacheViewerContainers(tabID);
          initSyncState(tabID);
          startSyncPolling(tabID);
        }
        updateScrollbarColors(tabID);
      },
      500,
    );

    Zotero_Tabs.setTabData(tabID, {
      itemID: leftItemID,
      leftItemID,
      rightItemID: secondaryPDF.id,
      isSplitView: true,
      isSamePDF: false,
      splitRatio: newState.splitRatio,
    });
    await renameSplitViewTab(tabID);
  } catch (e) {
    cleanupTab(tabID);
    throw e;
  }
}

export async function convertToSamePDFSplitView(
  currentReader: any,
): Promise<void> {
  const win = Zotero.getMainWindow();
  const Zotero_Tabs = (win as any).Zotero_Tabs;

  const tabID = currentReader.tabID;
  const itemID = currentReader.itemID;
  const item = Zotero.Items.get(itemID);
  const container = win.document.getElementById(tabID);
  if (!container) {
    throw new Error("Tab container not found");
  }

  const leftViewState = await getViewStateFromReader(currentReader);
  await closeReaderWithoutClosingTab(currentReader);

  const layout = createSplitLayoutContainer(win, container, tabID);
  const parentItemID = item.parentItemID || item.id;

  let originalTitle: string | undefined;
  try {
    const { tab } = Zotero_Tabs._getTab(tabID);
    originalTitle = tab?.title;
  } catch {
    originalTitle = undefined;
  }

  const defaultPrimary = getDefaultPrimarySide();
  const newState: SplitTabState = {
    tabID,
    container: layout.newContainer as unknown as XUL.Box,
    leftBrowser: layout.leftBrowser,
    rightBrowser: layout.rightBrowser,
    leftPopupset: layout.leftPopupset,
    rightPopupset: layout.rightPopupset,
    leftItemID: itemID,
    rightItemID: itemID,
    leftParentItemID: parentItemID,
    rightParentItemID: parentItemID,
    primarySide: defaultPrimary,
    lastPrimarySide: defaultPrimary ?? "left",
    activeSide: "left",
    readAloudSide: null,
    readAloudStatuses: { left: null, right: null },
    scrollHandler: null,
    scrollHandlerBrowser: null,
    syncPaused: false,
    sidebarToggleTimers: [],
    ctrlPressed: false,
    zoomingCount: 0,
    eventListeners: [],
    timeoutIds: [],
    toolbarCloseObservers: [],
    leftViewerContainer: null,
    rightViewerContainer: null,
    splitRatio: 0.5,
    leftViewState,
    rightViewState: leftViewState,
    isCleaningUp: false,
    isSamePDF: true,
    isSyncingSelection: false,
    annotationItemIDs: item.getAnnotations().map((ann: any) => ann.id),
    scrollSyncRAFPending: false,
    lastScrollSyncTime: 0,
    wheelZoomSyncPending: false,
    resizeTimerId: null,
    reconcileTimerId: null,
    reconcileDueAt: 0,
    pdfJsBusListeners: [],
    pdfJsBusActive: false,
    pageSyncRAFPending: false,
    syncModeOverride: null,
    pageSyncOffsetOverride: null,
    lastGestureSide: null,
    lastProgrammaticScrollAt: 0,
    secondaryGestureHandler: null,
    gestureHandlerBrowser: null,
    mainWindow: win,
    originalTitle,
  };
  splitViewStore.stateMap.set(tabID, newState);

  newState.eventListeners.push(
    {
      target: layout.newContainer,
      type: "tab-bottom-placeholder-resize",
      listener: layout.bottomPlaceholderHandler as EventListener,
    },
    {
      target: layout.newContainer,
      type: "tab-context-pane-toggle",
      listener: layout.contextPaneToggleHandler as EventListener,
    },
    {
      target: layout.newContainer,
      type: "tab-selection-change",
      listener: layout.tabSelectionChangeHandler as EventListener,
    },
  );

  setupResizerDrag(
    tabID,
    layout.resizer,
    layout.leftBrowser,
    layout.rightBrowser,
    layout.mainHbox,
    win,
  );
  updateBrowserFlex(
    layout.leftBrowser,
    layout.rightBrowser,
    newState.splitRatio,
  );
  ensureGlobalTabNotifier(win);
  setupContextPane(tabID, win);

  try {
    await Promise.all([
      initializeReader(
        tabID,
        layout.leftBrowser,
        item,
        layout.leftPopupset,
        leftViewState,
        false,
      ),
      initializeReader(
        tabID,
        layout.rightBrowser,
        item,
        layout.rightPopupset,
        leftViewState,
        true,
      ),
    ]);

    const popup = new ztoolkit.ProgressWindow(addon.data.config.addonName, {
      closeOnClick: true,
    })
      .createLine({
        text: getString("splitview-same-pdf-loaded"),
        type: "default",
        icon: `chrome://${config.addonRef}/content/icons/svreader.svg`,
      })
      .show();
    popup.startCloseTimer(3000);

    const curState = splitViewStore.stateMap.get(tabID);
    if (curState) {
      curState.activeSide = "left";
      updateContextPane(tabID, win, curState.leftParentItemID);
    }

    setupFocusListeners(tabID, layout.leftBrowser, layout.rightBrowser, win);
    setupAnnotationManagerSync(tabID);
    setupSelectionSync(tabID);

    trackTimeout(
      newState,
      () => {
        const s = splitViewStore.stateMap.get(tabID);
        if (!s) return;
        setupResizeListener(tabID, win);
        setupCtrlKeyListener(tabID, layout.leftBrowser, "left");
        setupCtrlKeyListener(tabID, layout.rightBrowser, "right");
        setupMainWindowKeyboardListener(tabID, win);
        setupZoomSyncForBrowser(tabID, layout.leftBrowser, "left");
        setupZoomSyncForBrowser(tabID, layout.rightBrowser, "right");
        setupContextPaneObserver(tabID, win);
        if (s.primarySide) {
          cacheViewerContainers(tabID);
          initSyncState(tabID);
          startSyncPolling(tabID);
        }
        updateScrollbarColors(tabID);
      },
      500,
    );

    Zotero_Tabs.setTabData(tabID, {
      itemID,
      leftItemID: itemID,
      rightItemID: itemID,
      isSplitView: true,
      isSamePDF: true,
      splitRatio: newState.splitRatio,
    });
    await renameSplitViewTab(tabID);
  } catch (e) {
    cleanupTab(tabID);
    throw e;
  }
}

export async function separateViews(
  tabID: string,
  clickedSide: SplitSide,
): Promise<void> {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  state.isCleaningUp = true;

  const win = state.mainWindow || Zotero.getMainWindow();
  const Zotero_Tabs = (win as any).Zotero_Tabs;
  const { tabIndex } = Zotero_Tabs._getTab(tabID);

  const leftCurrentState =
    getCurrentViewStateFromBrowser(state.leftBrowser) || state.leftViewState;
  const rightCurrentState =
    getCurrentViewStateFromBrowser(state.rightBrowser) || state.rightViewState;

  try {
    if (state.isSamePDF) {
      const keepState =
        clickedSide === "left" ? leftCurrentState : rightCurrentState;
      await saveViewStateToDisk(state.leftItemID, keepState);
    } else {
      await Promise.all([
        saveViewStateToDisk(state.leftItemID, leftCurrentState),
        saveViewStateToDisk(state.rightItemID, rightCurrentState),
      ]);
    }
  } catch (e) {
    Zotero.debug(`Split view: separateViews save state failed: ${e}`);
  }

  await waitForSplitViewToSettle();

  const excludedTabIDs = new Set<string>([tabID]);
  const targets: SeparateViewTarget[] = state.isSamePDF
    ? [
        {
          itemID: state.leftItemID,
          tabID: findReusableReaderTabID(state.leftItemID, excludedTabIDs),
          viewState:
            clickedSide === "left" ? leftCurrentState : rightCurrentState,
          side: clickedSide,
        },
      ]
    : [
        {
          itemID: state.leftItemID,
          tabID: findReusableReaderTabID(state.leftItemID, excludedTabIDs),
          viewState: leftCurrentState,
          side: "left",
        },
        {
          itemID: state.rightItemID,
          tabID: findReusableReaderTabID(state.rightItemID, excludedTabIDs),
          viewState: rightCurrentState,
          side: "right",
        },
      ];

  const primaryTarget = state.isSamePDF
    ? targets[0]
    : targets.find((target) => target.side === clickedSide) || targets[0];
  const secondaryTargets = targets.filter((target) => target !== primaryTarget);

  const getFinalTargetIndex = (target: SeparateViewTarget) =>
    state.isSamePDF || target.side === "left" ? tabIndex : tabIndex + 1;

  const getPreCloseTargetIndex = (target: SeparateViewTarget) =>
    getFinalTargetIndex(target) + 1;

  for (const target of targets) {
    await prepareSeparateViewTarget(
      target,
      getPreCloseTargetIndex(target),
      false,
      true,
    );
  }

  if (primaryTarget?.tabID) {
    Zotero_Tabs.select(primaryTarget.tabID);
  }

  cleanupTabResources(tabID);
  Zotero_Tabs.close(tabID);

  await waitForTabClosed(tabID);

  if (primaryTarget) {
    if (primaryTarget.tabID) {
      await restoreSeparateViewTarget(
        primaryTarget.tabID,
        primaryTarget.viewState,
      );
    } else {
      await prepareSeparateViewTarget(
        primaryTarget,
        getFinalTargetIndex(primaryTarget),
        true,
        false,
      );
    }
  }

  for (const target of secondaryTargets) {
    if (target.tabID) {
      await restoreSeparateViewTarget(target.tabID, target.viewState);
      continue;
    }
    await prepareSeparateViewTarget(
      target,
      getFinalTargetIndex(target),
      false,
      false,
    );
  }

  const popup = new ztoolkit.ProgressWindow(addon.data.config.addonName, {
    closeOnClick: true,
  })
    .createLine({
      text: getString("splitview-closed"),
      type: "default",
      icon: `chrome://${config.addonRef}/content/icons/svreader.svg`,
    })
    .show();
  popup.startCloseTimer(2000);
}

export async function revertToSingleReader(
  tabID: string,
  sideToClose?: SplitSide,
): Promise<void> {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  state.isCleaningUp = true;

  const win = state.mainWindow || Zotero.getMainWindow();
  const Zotero_Tabs = (win as any).Zotero_Tabs;
  const { tabIndex } = Zotero_Tabs._getTab(tabID);

  let keepLeft = state.activeSide === "left";
  if (sideToClose) {
    keepLeft = sideToClose === "right";
  }
  const keepItemID = keepLeft ? state.leftItemID : state.rightItemID;
  const closedItemID = keepLeft ? state.rightItemID : state.leftItemID;

  let leftCurrentState: any = null;
  let rightCurrentState: any = null;
  try {
    leftCurrentState = getCurrentViewStateFromBrowser(state.leftBrowser);
    rightCurrentState = getCurrentViewStateFromBrowser(state.rightBrowser);

    await Promise.all([
      saveViewStateToDisk(
        state.leftItemID,
        leftCurrentState || state.leftViewState,
      ),
      saveViewStateToDisk(
        state.rightItemID,
        rightCurrentState || state.rightViewState,
      ),
    ]);
  } catch (e) {
    Zotero.debug("Split view: Error saving states: " + e);
  }

  await waitForSplitViewToSettle();

  cleanupTabResources(tabID);

  const keepTarget: SeparateViewTarget = {
    itemID: keepItemID,
    tabID: findReusableReaderTabID(keepItemID, new Set([tabID])),
    viewState: keepLeft
      ? leftCurrentState || state.leftViewState
      : rightCurrentState || state.rightViewState,
    side: keepLeft ? "left" : "right",
  };

  await prepareSeparateViewTarget(keepTarget, tabIndex + 1, false, true);

  if (keepTarget.tabID) {
    Zotero_Tabs.select(keepTarget.tabID);
  }

  prepareTabDataForSingleReaderClose(tabID, closedItemID);
  Zotero_Tabs.close(tabID);

  await waitForTabClosed(tabID);

  if (keepTarget.tabID) {
    await restoreSeparateViewTarget(keepTarget.tabID, keepTarget.viewState);
  } else {
    await prepareSeparateViewTarget(keepTarget, tabIndex, true, false);
  }

  const popup = new ztoolkit.ProgressWindow(addon.data.config.addonName, {
    closeOnClick: true,
  })
    .createLine({
      text: getString("splitview-closed"),
      type: "default",
      icon: `chrome://${config.addonRef}/content/icons/svreader.svg`,
    })
    .show();
  popup.startCloseTimer(2000);
}

export async function openSplitViewFromLibrary(): Promise<void> {
  const firstPDF = await showItemPrompt(
    undefined,
    getString("splitview-select-first-pdf"),
  );
  if (!firstPDF) return;

  const win = Zotero.getMainWindow();
  const Zotero_Tabs = (win as any).Zotero_Tabs;

  let existingTabID: string | null = null;
  let isAlreadySplitView = false;

  if (Zotero_Tabs) {
    const tabs =
      typeof Zotero_Tabs.getTabs === "function"
        ? Zotero_Tabs.getTabs()
        : Zotero_Tabs._tabs || [];

    for (const tab of tabs) {
      if (tab.data?.itemID === firstPDF.id) {
        existingTabID = tab.id;
        if (tab.data?.rightItemID) {
          isAlreadySplitView = true;
        }
        break;
      }
      if (tab.data?.rightItemID === firstPDF.id) {
        existingTabID = tab.id;
        isAlreadySplitView = true;
        break;
      }
    }
  }

  if (existingTabID && isAlreadySplitView) {
    Zotero_Tabs.select(existingTabID);
    return;
  }

  let reader: _ZoteroTypes.ReaderInstance | null = null;

  if (existingTabID) {
    Zotero_Tabs.select(existingTabID);
    await new Promise((resolve) => setTimeout(resolve, 300));
    reader = Zotero.Reader.getByTabID(existingTabID);
    if (!reader) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      reader = Zotero.Reader.getByTabID(existingTabID);
    }
  }

  if (!reader) {
    reader = (await Zotero.Reader.open(firstPDF.id)) || null;
  }

  if (!reader) return;
  if (splitViewStore.stateMap.has(reader.tabID)) return;

  await waitForReaderReady(reader);

  const secondPDF = await showItemPrompt(
    firstPDF.libraryID,
    getString("splitview-select-second-pdf"),
  );
  if (!secondPDF) return;

  if (secondPDF.id === reader.itemID) {
    await convertToSamePDFSplitView(reader);
  } else {
    await convertToSplitView(reader, secondPDF);
  }
}

export function cleanupTabResources(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return;

  state.isCleaningUp = true;

  const leftBrowser = state.leftBrowser;
  const rightBrowser = state.rightBrowser;

  // Stop sync polling BEFORE unloading browsers / clearing gesture refs
  stopSyncPolling(tabID);

  pauseReadAloudInBrowser(leftBrowser, true);
  pauseReadAloudInBrowser(rightBrowser, true);
  setSplitTabAudioStatus(tabID, { active: false, paused: false });

  unloadBrowser(leftBrowser);
  unloadBrowser(rightBrowser);

  const eventListeners = [...state.eventListeners];
  const timeoutIds = [...state.timeoutIds];
  const toolbarCloseObservers = [...state.toolbarCloseObservers];
  const sidebarToggleTimers = [...state.sidebarToggleTimers];
  const pdfJsBusListeners = [...state.pdfJsBusListeners];
  const resizeTimerId = state.resizeTimerId;
  const contextPaneObserver = state.contextPaneObserver;
  const dragOverlay = state.dragOverlay;

  state.eventListeners = [];
  state.timeoutIds = [];
  state.toolbarCloseObservers = [];
  state.sidebarToggleTimers = [];
  state.pdfJsBusListeners = [];
  state.pdfJsBusActive = false;
  state.leftViewerContainer = null;
  state.rightViewerContainer = null;
  state.resizeTimerId = null;
  state.dragOverlay = null;
  state.contextPaneObserver = null;

  splitViewStore.stateMap.delete(tabID);

  let win: Window | null = state.mainWindow;
  if (!win) {
    try {
      win = Zotero.getMainWindow();
    } catch (e) {
      Zotero.debug(`Split view: cleanup ${tabID} - getMainWindow failed: ${e}`);
    }
  }

  if (win) {
    try {
      const Zotero_Tabs = (win as any).Zotero_Tabs;
      const selectedTabID = Zotero_Tabs?.selectedID;
      if (!selectedTabID || !splitViewStore.stateMap.has(selectedTabID)) {
        win.document.documentElement?.classList.remove("split-view-active");
      }
    } catch (e) {
      Zotero.debug(`Split view: cleanup ${tabID} - remove class failed: ${e}`);
    }
  }

  for (const { target, type, listener, options } of eventListeners) {
    try {
      target.removeEventListener(type, listener, options);
    } catch (e) {
      Zotero.debug(
        `Split view: cleanup ${tabID} - removeEventListener(${type}) failed: ${e}`,
      );
    }
  }

  for (const { bus, scaleHandler, pageHandler } of pdfJsBusListeners) {
    try {
      bus.off("scalechange", scaleHandler);
      bus.off("pagechange", pageHandler);
    } catch {
      // Viewer may already be gone
    }
  }

  for (const { observer } of toolbarCloseObservers) {
    try {
      observer.disconnect();
    } catch (e) {
      Zotero.debug(
        `Split view: cleanup ${tabID} - toolbar observer disconnect failed: ${e}`,
      );
    }
  }

  if (dragOverlay && dragOverlay.parentNode) {
    try {
      dragOverlay.remove();
    } catch (e) {
      Zotero.debug(
        `Split view: cleanup ${tabID} - dragOverlay.remove failed: ${e}`,
      );
    }
  }

  if (win) {
    for (const id of timeoutIds) {
      try {
        win.clearTimeout(id);
      } catch (e) {
        Zotero.debug(
          `Split view: cleanup ${tabID} - clearTimeout failed: ${e}`,
        );
      }
    }

    for (const timerId of sidebarToggleTimers) {
      try {
        win.clearTimeout(timerId);
      } catch (e) {
        Zotero.debug(
          `Split view: cleanup ${tabID} - clearTimeout(sidebar) failed: ${e}`,
        );
      }
    }

    if (resizeTimerId !== null) {
      try {
        win.clearTimeout(resizeTimerId);
      } catch (e) {
        Zotero.debug(
          `Split view: cleanup ${tabID} - clearTimeout(resize) failed: ${e}`,
        );
      }
    }
  }

  if (contextPaneObserver) {
    try {
      contextPaneObserver.disconnect();
    } catch (e) {
      Zotero.debug(
        `Split view: cleanup ${tabID} - observer.disconnect failed: ${e}`,
      );
    }
  }

  if (
    splitViewStore.stateMap.size === 0 &&
    splitViewStore.globalTabNotifierID
  ) {
    try {
      Zotero.Notifier.unregisterObserver(splitViewStore.globalTabNotifierID);
    } catch (e) {
      Zotero.debug(
        `Split view: cleanup - unregisterObserver(globalTab) failed: ${e}`,
      );
    }
    splitViewStore.globalTabNotifierID = null;
  }
}

export function cleanupTab(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  try {
    const leftCurrentState = getCurrentViewStateFromBrowser(state.leftBrowser);
    const rightCurrentState = getCurrentViewStateFromBrowser(
      state.rightBrowser,
    );
    void Promise.all([
      saveViewStateToDisk(
        state.leftItemID,
        leftCurrentState || state.leftViewState,
      ),
      saveViewStateToDisk(
        state.rightItemID,
        rightCurrentState || state.rightViewState,
      ),
    ]).catch(() => {});
  } catch {
    // Ignore save errors during cleanup
  }

  cleanupTabResources(tabID);
}

// =========================================================================
// Global Notifiers, Session Restore & Window Lifecycle
// =========================================================================

function ensureGlobalTabNotifier(win: Window): void {
  if (splitViewStore.globalTabNotifierID) return;

  const notifierCallback = {
    notify: (
      action: string,
      type: string,
      ids: (string | number)[],
      _extraData: any,
    ) => {
      if (type !== "tab") return;

      if (action === "select") {
        const selectedTabID = String(ids[0]);
        const selectedState = splitViewStore.stateMap.get(selectedTabID);

        if (selectedState && !selectedState.isCleaningUp) {
          win.document.documentElement?.classList.add("split-view-active");
          showContextPaneForSplitView(win);
          const parentItemID = getActiveParentItemID(selectedState);
          updateContextPane(selectedTabID, win, parentItemID);
        } else {
          win.document.documentElement?.classList.remove("split-view-active");
        }
      } else if (action === "close") {
        const closedTabID = String(ids[0]);
        const closedState = splitViewStore.stateMap.get(closedTabID);
        if (closedState && !closedState.isCleaningUp) {
          const leftItemID = closedState.leftItemID;
          const rightItemID = closedState.rightItemID;
          const leftViewState = closedState.leftViewState;
          const rightViewState = closedState.rightViewState;

          let leftCurrentState: any = null;
          let rightCurrentState: any = null;
          try {
            leftCurrentState = getCurrentViewStateFromBrowser(
              closedState.leftBrowser,
            );
          } catch {
            // Browser may be dead
          }
          try {
            rightCurrentState = getCurrentViewStateFromBrowser(
              closedState.rightBrowser,
            );
          } catch {
            // Browser may be dead
          }

          void Promise.all([
            saveViewStateToDisk(leftItemID, leftCurrentState || leftViewState),
            saveViewStateToDisk(
              rightItemID,
              rightCurrentState || rightViewState,
            ),
          ]).catch(() => {});

          cleanupTabResources(closedTabID);
        }
      }
    },
  };

  splitViewStore.globalTabNotifierID = Zotero.Notifier.registerObserver(
    notifierCallback,
    ["tab"],
    "splitView",
    20,
  );
}

export function registerSessionRestore(): void {
  if (splitViewStore.sessionRestoreNotifierID) return;

  const notifierCallback = {
    notify: async (
      action: string,
      type: string,
      ids: (string | number)[],
      extraData: any,
    ) => {
      if (type !== "tab") return;

      if (action === "load") {
        const tabID = String(ids[0]);
        const tabData = extraData?.[tabID];

        if (tabData?.data?.isSplitView) {
          setTimeout(async () => {
            try {
              await restoreSplitViewFromSession(tabID, tabData.data);
            } catch (e) {
              Zotero.debug(
                `Split view: Failed to restore split view for tab ${tabID}: ${e}`,
              );
            }
          }, 500);
        }
      }
    },
  };

  splitViewStore.sessionRestoreNotifierID = Zotero.Notifier.registerObserver(
    notifierCallback,
    ["tab"],
    "splitViewSessionRestore",
    25,
  );

  setTimeout(() => {
    void checkAlreadyLoadedSplitViewTabs();
  }, 100);
}

async function checkAlreadyLoadedSplitViewTabs(
  targetWin?: Window,
): Promise<void> {
  try {
    const win = targetWin ?? Zotero.getMainWindow();
    const Zotero_Tabs = (win as any)?.Zotero_Tabs;
    if (!Zotero_Tabs?._tabs) return;

    for (const tab of Zotero_Tabs._tabs) {
      if (tab.type === "reader" && tab.data?.isSplitView) {
        if (splitViewStore.stateMap.has(tab.id)) continue;

        Zotero.debug(
          `Split view: Found already-loaded split view tab ${tab.id}, restoring...`,
        );

        try {
          await restoreSplitViewFromSession(tab.id, tab.data);
        } catch (e) {
          Zotero.debug(
            `Split view: Failed to restore split view for tab ${tab.id}: ${e}`,
          );
        }
      }
    }
  } catch (e) {
    Zotero.debug(`Split view: checkAlreadyLoadedSplitViewTabs failed: ${e}`);
  }
}

async function restoreSplitViewFromSession(
  tabID: string,
  savedData: any,
): Promise<void> {
  const reader = Zotero.Reader.getByTabID(tabID);
  if (!reader) {
    Zotero.debug(
      `Split view: Cannot restore - reader not found for tab ${tabID}`,
    );
    return;
  }

  if (reader._initPromise) {
    await reader._initPromise;
  }

  if (splitViewStore.stateMap.has(tabID)) {
    Zotero.debug(
      `Split view: Tab ${tabID} already has split view, skipping restore`,
    );
    return;
  }

  const {
    leftItemID,
    rightItemID,
    isSamePDF,
    splitRatio,
    syncEnabled: legacySyncEnabled,
    primarySide,
    lastPrimarySide,
    activeSide,
    syncModeOverride,
    pageSyncOffsetOverride,
  } = savedData;

  if (!Zotero.Items.exists(leftItemID) || !Zotero.Items.exists(rightItemID)) {
    Zotero.debug(
      `Split view: Cannot restore - one or both items no longer exist`,
    );
    return;
  }

  const leftItem = Zotero.Items.get(leftItemID);
  const rightItem = Zotero.Items.get(rightItemID);
  if (!leftItem || !rightItem) {
    Zotero.debug(`Split view: Cannot restore - failed to get items`);
    return;
  }

  if (isSamePDF) {
    await convertToSamePDFSplitView(reader);
  } else {
    await convertToSplitView(reader, rightItem);
  }

  const state = splitViewStore.stateMap.get(tabID);
  if (state) {
    if (typeof splitRatio === "number" && splitRatio > 0 && splitRatio < 1) {
      state.splitRatio = splitRatio;
      updateBrowserFlex(state.leftBrowser, state.rightBrowser, splitRatio);
    }

    let restoredPrimarySide: SplitSide | null | undefined;
    if (primarySide === "left" || primarySide === "right") {
      restoredPrimarySide = primarySide;
    } else if (
      Object.prototype.hasOwnProperty.call(savedData, "primarySide") &&
      primarySide === null
    ) {
      restoredPrimarySide = null;
    }

    if (legacySyncEnabled === false) {
      restoredPrimarySide = null;
    }
    if (restoredPrimarySide !== undefined) {
      state.primarySide = restoredPrimarySide;
      if (restoredPrimarySide === "left" || restoredPrimarySide === "right") {
        state.lastPrimarySide = restoredPrimarySide;
      }
    }
    if (lastPrimarySide === "left" || lastPrimarySide === "right") {
      state.lastPrimarySide = lastPrimarySide;
    }

    if (syncModeOverride === "scroll" || syncModeOverride === "page") {
      state.syncModeOverride = syncModeOverride;
    }
    if (
      typeof pageSyncOffsetOverride === "number" &&
      Number.isFinite(pageSyncOffsetOverride)
    ) {
      state.pageSyncOffsetOverride = Math.max(
        -999,
        Math.min(999, Math.trunc(pageSyncOffsetOverride)),
      );
    }

    if (activeSide === "left" || activeSide === "right") {
      state.activeSide = activeSide;
    }

    updateScrollbarColors(tabID);
    updateToolbarSyncButtons(tabID);
    updateTabDataForSession(tabID);
  }

  Zotero.debug(`Split view: Successfully restored split view for tab ${tabID}`);
}

export function registerPrefObservers(): void {
  const prefix = config.prefsPrefix;
  clearLegacySyncEnabledPref();

  const scrollbarPrefKeys: (keyof _ZoteroTypes.Prefs["PluginPrefsMap"])[] = [
    "primaryScrollbarR",
    "primaryScrollbarG",
    "primaryScrollbarB",
  ];
  const onScrollbarPrefChange = () => {
    for (const tabID of splitViewStore.stateMap.keys()) {
      updateScrollbarColors(tabID);
    }
  };
  scrollbarPrefKeys.forEach((key, i) => {
    splitViewStore.scrollbarPrefObserverIDs[i] = Zotero.Prefs.registerObserver(
      `${prefix}.${key}`,
      onScrollbarPrefChange,
      true,
    );
  });

  splitViewStore.splitTabsTitlePrefObserverID = Zotero.Prefs.registerObserver(
    `${prefix}.splitTabsTitle`,
    () => {
      refreshOpenSplitViewTabTitles();
    },
    true,
  );

  splitViewStore.readAloudVoicesPrefObserverID = Zotero.Prefs.registerObserver(
    "reader.readAloudVoices",
    () => {
      syncReadAloudVoicesToSplitReaders(getReadAloudVoices());
    },
  );
  installReadAloudEnabledVoicesWriteHook();

  const refreshAutoReconcilePrefs = () => {
    splitViewStore.autoReconcileEnabled = getPref("autoReconcile");
    splitViewStore.autoReconcileSettleMsCache = getReconcileSettleMs();
    applyAutoReconcileSettings();
  };
  refreshAutoReconcilePrefs();
  (["autoReconcile", "autoReconcileSettleMs"] as const).forEach((key, i) => {
    splitViewStore.autoReconcilePrefObserverIDs[i] =
      Zotero.Prefs.registerObserver(
        `${prefix}.${key}`,
        refreshAutoReconcilePrefs,
        true,
      );
  });

  const refreshSyncModePrefs = () => {
    applySyncModeSettings();
  };
  refreshSyncModePrefs();
  (["syncMode", "pageSyncOffset"] as const).forEach((key, i) => {
    splitViewStore.syncModePrefObserverIDs[i] = Zotero.Prefs.registerObserver(
      `${prefix}.${key}`,
      refreshSyncModePrefs,
      true,
    );
  });

  const refreshShortcutsPref = () => {
    splitViewStore.shortcutsEnabledCache = getShortcutsEnabled();
  };
  refreshShortcutsPref();
  splitViewStore.shortcutsPrefObserverID = Zotero.Prefs.registerObserver(
    `${prefix}.enableShortcuts`,
    refreshShortcutsPref,
    true,
  );
}

export function onMainWindowLoad(win: Window): void {
  registerTabLookup(win);
  void checkAlreadyLoadedSplitViewTabs(win);
}

export function onMainWindowUnload(win: Window): void {
  const tabIDsToClean: string[] = [];
  for (const [tabID, state] of splitViewStore.stateMap.entries()) {
    if (state.isCleaningUp) continue;
    const ownerWin = state.mainWindow;
    if (ownerWin === win || !ownerWin) {
      try {
        const leftCurrentState = getCurrentViewStateFromBrowser(
          state.leftBrowser,
        );
        const rightCurrentState = getCurrentViewStateFromBrowser(
          state.rightBrowser,
        );
        void Promise.all([
          saveViewStateToDisk(
            state.leftItemID,
            leftCurrentState || state.leftViewState,
          ),
          saveViewStateToDisk(
            state.rightItemID,
            rightCurrentState || state.rightViewState,
          ),
        ]).catch(() => {});
      } catch {
        // Ignore save errors during window unload
      }
      tabIDsToClean.push(tabID);
    }
  }

  for (const tabID of tabIDsToClean) {
    try {
      cleanupTabResources(tabID);
    } catch (e) {
      Zotero.debug(
        `Split view: onMainWindowUnload - cleanupTabResources(${tabID}) failed: ${e}`,
      );
    }
  }

  unregisterTabLookup(win);
}

export function unregisterAll(): void {
  for (const [_tabID, state] of splitViewStore.stateMap.entries()) {
    if (state.isCleaningUp) continue;
    try {
      let leftCurrentState: any = null;
      let rightCurrentState: any = null;
      try {
        leftCurrentState = getCurrentViewStateFromBrowser(state.leftBrowser);
      } catch {
        // Browser may be dead
      }
      try {
        rightCurrentState = getCurrentViewStateFromBrowser(state.rightBrowser);
      } catch {
        // Browser may be dead
      }
      void Promise.all([
        saveViewStateToDisk(
          state.leftItemID,
          leftCurrentState || state.leftViewState,
        ),
        saveViewStateToDisk(
          state.rightItemID,
          rightCurrentState || state.rightViewState,
        ),
      ]).catch(() => {});
    } catch {
      // Ignore errors during shutdown
    }
  }

  for (const tabID of splitViewStore.stateMap.keys()) {
    try {
      cleanupTabResources(tabID);
    } catch (e) {
      Zotero.debug(
        `Split view: unregisterAll - cleanupTabResources(${tabID}) failed: ${e}`,
      );
    }
  }
  splitViewStore.stateMap.clear();

  if (splitViewStore.sessionRestoreNotifierID) {
    try {
      Zotero.Notifier.unregisterObserver(
        splitViewStore.sessionRestoreNotifierID,
      );
    } catch (e) {
      Zotero.debug(
        `Split view: unregisterAll - unregisterObserver(session) failed: ${e}`,
      );
    }
    splitViewStore.sessionRestoreNotifierID = null;
  }

  if (splitViewStore.globalTabNotifierID) {
    try {
      Zotero.Notifier.unregisterObserver(splitViewStore.globalTabNotifierID);
    } catch (e) {
      Zotero.debug(
        `Split view: unregisterAll - unregisterObserver(globalTab) failed: ${e}`,
      );
    }
    splitViewStore.globalTabNotifierID = null;
  }

  splitViewStore.scrollbarPrefObserverIDs.forEach((id, i) => {
    if (id) {
      try {
        Zotero.Prefs.unregisterObserver(id);
      } catch (e) {
        Zotero.debug(
          `Split view: unregisterAll - unregisterObserver(scrollbarPref[${i}]) failed: ${e}`,
        );
      }
      splitViewStore.scrollbarPrefObserverIDs[i] = null;
    }
  });
  if (splitViewStore.splitTabsTitlePrefObserverID) {
    try {
      Zotero.Prefs.unregisterObserver(
        splitViewStore.splitTabsTitlePrefObserverID,
      );
    } catch (e) {
      Zotero.debug(
        `Split view: unregisterAll - unregisterObserver(splitTabsTitle) failed: ${e}`,
      );
    }
    splitViewStore.splitTabsTitlePrefObserverID = null;
  }
  if (splitViewStore.splitTabTitleItemNotifierID) {
    try {
      Zotero.Notifier.unregisterObserver(
        splitViewStore.splitTabTitleItemNotifierID,
      );
    } catch (e) {
      Zotero.debug(
        `Split view: unregisterAll - unregisterObserver(splitTabTitleItem) failed: ${e}`,
      );
    }
    splitViewStore.splitTabTitleItemNotifierID = null;
  }
  if (splitViewStore.readAloudVoicesPrefObserverID) {
    try {
      Zotero.Prefs.unregisterObserver(
        splitViewStore.readAloudVoicesPrefObserverID,
      );
    } catch (e) {
      Zotero.debug(
        `Split view: unregisterAll - unregisterObserver(readAloudVoices) failed: ${e}`,
      );
    }
    splitViewStore.readAloudVoicesPrefObserverID = null;
  }
  splitViewStore.autoReconcilePrefObserverIDs.forEach((id, i) => {
    if (id) {
      try {
        Zotero.Prefs.unregisterObserver(id);
      } catch (e) {
        Zotero.debug(
          `Split view: unregisterAll - unregisterObserver(autoReconcilePref[${i}]) failed: ${e}`,
        );
      }
      splitViewStore.autoReconcilePrefObserverIDs[i] = null;
    }
  });
  splitViewStore.syncModePrefObserverIDs.forEach((id, i) => {
    if (id) {
      try {
        Zotero.Prefs.unregisterObserver(id);
      } catch (e) {
        Zotero.debug(
          `Split view: unregisterAll - unregisterObserver(syncModePref[${i}]) failed: ${e}`,
        );
      }
      splitViewStore.syncModePrefObserverIDs[i] = null;
    }
  });
  if (splitViewStore.shortcutsPrefObserverID) {
    try {
      Zotero.Prefs.unregisterObserver(splitViewStore.shortcutsPrefObserverID);
    } catch (e) {
      Zotero.debug(
        `Split view: unregisterAll - unregisterObserver(shortcutsPref) failed: ${e}`,
      );
    }
    splitViewStore.shortcutsPrefObserverID = null;
  }
  uninstallReadAloudEnabledVoicesWriteHook();

  unregisterTabLookup();

  try {
    ztoolkit.Prompt.unregister(SPLIT_VIEW_PROMPT_COMMAND_ID);
  } catch (e) {
    Zotero.debug(`Split view: unregisterAll - Prompt.unregister failed: ${e}`);
  }
}

// Wire lifecycle hooks for ui.ts & sync.ts
splitViewHooks.swapPDFs = swapPDFs;
splitViewHooks.activateSide = activateSide;
splitViewHooks.handleSplitView = handleSplitView;
splitViewHooks.selectAndLoadPDF = selectAndLoadPDF;
splitViewHooks.separateViews = separateViews;
splitViewHooks.revertToSingleReader = revertToSingleReader;
splitViewHooks.openSplitViewFromLibrary = openSplitViewFromLibrary;
