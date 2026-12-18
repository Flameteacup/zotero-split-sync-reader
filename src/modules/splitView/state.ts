import { clearPref, getPref } from "../../utils/prefs";
import type {
  SplitSide,
  SplitTabState,
  SyncMode,
  TabShowInLibraryEntry,
} from "./types";

export const SPLIT_VIEW_PROMPT_COMMAND_ID = "split-view-reader";
export const SELF_HANDLED_READER_EVENTS = new Set(["createViewContextMenu"]);

export const splitViewStore = {
  stateMap: new Map<string, SplitTabState>(),
  globalTabNotifierID: null as string | null,
  sessionRestoreNotifierID: null as string | null,
  scrollbarPrefObserverIDs: [null, null, null] as (symbol | null)[],
  splitTabsTitlePrefObserverID: null as symbol | null,
  autoReconcileEnabled: true,
  autoReconcileSettleMsCache: 400,
  autoReconcilePrefObserverIDs: [null, null] as (symbol | null)[],
  syncModeCache: "scroll" as SyncMode,
  pageSyncOffsetCache: 0,
  syncModePrefObserverIDs: [null, null] as (symbol | null)[],
  shortcutsEnabledCache: true,
  shortcutsPrefObserverID: null as symbol | null,
  splitTabTitleItemNotifierID: null as string | null,
  readAloudVoicesPrefObserverID: null as symbol | null,
  originalIOUtilsWriteJSON: null as any,
  readAloudFirstRunDialogLangs: new Set<string>(),
  tabShowInLibraryMap: new WeakMap<Window, TabShowInLibraryEntry>(),
};

export const splitViewHooks = {
  updateScrollbarColors: (_tabID: string): void => {},
  updateToolbarSyncButtons: (_tabID: string): void => {},
  swapPDFs: async (_tabID: string): Promise<void> => {},
  activateSide: (_tabID: string, _side: SplitSide, _win: Window): void => {},
  handleSplitView: async (_reader: any): Promise<void> => {},
  selectAndLoadPDF: async (
    _tabID: string,
    _targetSide: SplitSide,
  ): Promise<void> => {},
  separateViews: async (
    _tabID: string,
    _clickedSide: SplitSide,
  ): Promise<void> => {},
  revertToSingleReader: async (
    _tabID: string,
    _sideToClose?: SplitSide,
  ): Promise<void> => {},
  openSplitViewFromLibrary: async (): Promise<void> => {},
};

export function getTabWindow(state: SplitTabState): Window {
  if (state.mainWindow) return state.mainWindow;
  const win = Zotero.getMainWindow();
  state.mainWindow = win;
  return win;
}

export function getEffectivePrimarySide(
  state: Pick<SplitTabState, "primarySide">,
): SplitSide | null {
  return state.primarySide;
}

export function getDefaultPrimarySide(): SplitSide | null {
  return "left";
}

export function clearLegacySyncEnabledPref(): void {
  clearPref("syncEnabled");
}

export function getSyncMode(): SyncMode {
  return getPref("syncMode") === "page" ? "page" : "scroll";
}

export function getPageSyncOffset(): number {
  const raw = Number(getPref("pageSyncOffset"));
  if (!Number.isFinite(raw)) return 0;
  return Math.max(-999, Math.min(999, Math.trunc(raw)));
}

export function getReconcileSettleMs(): number {
  const raw = Number(getPref("autoReconcileSettleMs"));
  return Number.isFinite(raw) ? Math.min(5000, Math.max(100, raw)) : 400;
}

export function getShortcutsEnabled(): boolean {
  return getPref("enableShortcuts") !== false;
}

export function getTabSyncMode(
  state: Pick<SplitTabState, "syncModeOverride">,
): SyncMode {
  return state.syncModeOverride ?? splitViewStore.syncModeCache;
}

export function getTabPageOffset(
  state: Pick<SplitTabState, "pageSyncOffsetOverride">,
): number {
  return state.pageSyncOffsetOverride ?? splitViewStore.pageSyncOffsetCache;
}

export function hasActiveSplitState(tabID: string | null | undefined): boolean {
  if (!tabID) return false;
  const state = splitViewStore.stateMap.get(tabID);
  return !!state && !state.isCleaningUp;
}

export function getActiveParentItemID(state: SplitTabState): number {
  return state.activeSide === "left"
    ? state.leftParentItemID
    : state.rightParentItemID;
}

export function getActiveItemID(state: SplitTabState): number {
  return state.activeSide === "left" ? state.leftItemID : state.rightItemID;
}

export function getBrowserBySide(
  state: SplitTabState,
  side: SplitSide,
): XULBrowserElement {
  return side === "left" ? state.leftBrowser : state.rightBrowser;
}

export function getReaderSide(tabID: string, reader: any): SplitSide | null {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return null;

  try {
    if (state.leftItemID === state.rightItemID) {
      return null;
    }
    if (reader.itemID === state.leftItemID) {
      return "left";
    }
    if (reader.itemID === state.rightItemID) {
      return "right";
    }
  } catch (e) {
    Zotero.debug(`Split view: getReaderSide error: ${e}`);
    return null;
  }

  return null;
}

export function getReaderSideByBrowser(
  tabID: string,
  browser: XULBrowserElement,
): SplitSide | null {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return null;
  if (browser === state.leftBrowser) return "left";
  if (browser === state.rightBrowser) return "right";
  return null;
}

export function getActiveSplitReaderInfoByBrowser(
  browser: XULBrowserElement,
): { state: SplitTabState; side: SplitSide } | null {
  for (const state of splitViewStore.stateMap.values()) {
    if (state.isCleaningUp) continue;
    if (browser === state.leftBrowser) {
      return { state, side: "left" };
    }
    if (browser === state.rightBrowser) {
      return { state, side: "right" };
    }
  }
  return null;
}

export function getReaderForBrowser(browser: XULBrowserElement): any {
  try {
    const readers = (Zotero.Reader as any)._readers;
    if (!readers || !Array.isArray(readers)) return null;
    return readers.find((r: any) => r._iframe === browser) || null;
  } catch {
    return null;
  }
}

export function isBrowserAlive(browser: XULBrowserElement): boolean {
  try {
    const _test = browser.contentWindow;
    return true;
  } catch {
    return false;
  }
}

export function getInternalReaderFromBrowser(browser: XULBrowserElement): any {
  if (!isBrowserAlive(browser)) return null;
  try {
    const win = browser.contentWindow;
    if (!win) return null;
    const wrappedWin = (win as any).wrappedJSObject || win;
    return wrappedWin._reader || null;
  } catch (e) {
    Zotero.debug(`Split view: getInternalReaderFromBrowser error: ${e}`);
    return null;
  }
}

export function getPdfViewerFromReader(internalReader: any): any {
  try {
    const primaryView = internalReader?._primaryView;
    if (!primaryView) return null;

    const iframe = primaryView._iframe;
    if (!iframe) return null;

    const iframeWin = iframe.contentWindow;
    if (!iframeWin) return null;

    const wrappedWin = (iframeWin as any).wrappedJSObject || iframeWin;
    return wrappedWin.PDFViewerApplication?.pdfViewer || null;
  } catch (e) {
    Zotero.debug(`Split view: getPdfViewerFromReader error: ${e}`);
    return null;
  }
}

export function getViewerContainerFromBrowser(
  browser: XULBrowserElement,
): Element | null {
  try {
    const internalReader = getInternalReaderFromBrowser(browser);
    if (!internalReader) return null;

    const primaryView = internalReader._primaryView;
    if (!primaryView) return null;

    const iframe = primaryView._iframe;
    if (!iframe) return null;

    const iframeWin = iframe.contentWindow;
    if (!iframeWin) return null;

    const wrappedWin = (iframeWin as any).wrappedJSObject || iframeWin;
    return wrappedWin.document?.getElementById("viewerContainer") || null;
  } catch (e) {
    Zotero.debug(`Split view: getViewerContainerFromBrowser error: ${e}`);
    return null;
  }
}

export function cacheViewerContainers(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  try {
    state.leftViewerContainer = getViewerContainerFromBrowser(
      state.leftBrowser,
    );
    state.rightViewerContainer = getViewerContainerFromBrowser(
      state.rightBrowser,
    );
  } catch (e) {
    Zotero.debug(
      `Split view: cacheViewerContainers error (browsers may be dead): ${e}`,
    );
  }
}

export function trackEventListener(
  state: SplitTabState,
  target: EventTarget,
  type: string,
  listener: EventListener,
  options?: boolean | AddEventListenerOptions,
  side?: SplitSide,
): void {
  target.addEventListener(type, listener, options);
  state.eventListeners.push({ target, type, listener, options, side });
}

export function removeTrackedListenersForSide(
  state: SplitTabState,
  side: SplitSide,
  browser?: XULBrowserElement,
): void {
  state.eventListeners = state.eventListeners.filter((entry) => {
    const matchesSide = entry.side === side;
    const matchesBrowser = !!browser && entry.target === browser;
    if (!matchesSide && !matchesBrowser) {
      return true;
    }
    try {
      entry.target.removeEventListener(
        entry.type,
        entry.listener,
        entry.options,
      );
    } catch {
      // Old browser or iframe may already be dead
    }
    return false;
  });
}

export function trackTimeout(
  state: SplitTabState,
  callback: () => void,
  delay: number,
): number {
  const win = getTabWindow(state);
  const id = win.setTimeout(callback, delay);
  state.timeoutIds.push(id);
  return id;
}
