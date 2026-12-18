import { getPref } from "../../utils/prefs";
import {
  getSplitViewTabTitleForItems,
  type SplitTabsTitleMode,
} from "../../utils/splitTabTitle";
import {
  getAttachmentLastReadAloudPosition,
  pauseAllSplitReadAloud,
  toggleActiveReadAloud,
} from "./bridge";
import {
  getActiveItemID,
  getInternalReaderFromBrowser,
  getPdfViewerFromReader,
  hasActiveSplitState,
  splitViewStore,
} from "./state";
import type { SeparateViewTarget } from "./types";

// =========================================================================
// Tab Lookup & Per-Window "Show in Library" Handling
// =========================================================================

export function installTabShowInLibraryHandler(win: Window): void {
  if (splitViewStore.tabShowInLibraryMap.has(win)) return;

  const document = win.document;
  const showInLibraryLabel = Zotero.getString("general.showInLibrary");
  const moveTabLabel = Zotero.getString("tabs.move");

  const entry = {
    context: null as {
      tabID: string;
      openedAt: number;
      popup?: Element;
    } | null,
    handlers: {} as {
      contextmenu: EventListener;
      popupshowing: EventListener;
      popuphidden: EventListener;
    },
  };

  const contextmenu = ((event: Event) => {
    const target = event.target as Element | null;
    const tab = target?.closest?.(
      "#tab-bar-container .tab[data-id]",
    ) as Element | null;
    const tabID = tab?.getAttribute("data-id");
    entry.context = tabID ? { tabID, openedAt: Date.now() } : null;
  }) as EventListener;

  const popupshowing = ((event: Event) => {
    const popup = event.target as Element | null;
    if (!popup || popup.localName !== "menupopup") return;

    try {
      const context = entry.context;
      if (!context || Date.now() - context.openedAt >= 5000) return;

      const state = splitViewStore.stateMap.get(context.tabID);
      if (!state || state.isCleaningUp) return;
      const tab = (win as any).Zotero_Tabs?._getTab?.(context.tabID)?.tab;
      if (!tab?.data?.isSplitView) return;

      const popupset = document.querySelector("popupset");
      if (popup.parentElement !== popupset) return;

      const children = Array.from(popup.children) as Element[];
      const showInLibraryItem = children.find(
        (child) =>
          child.localName === "menuitem" &&
          child.getAttribute("label") === showInLibraryLabel,
      );
      const hasMoveTabMenu = children.some(
        (child) =>
          child.localName === "menu" &&
          child.getAttribute("label") === moveTabLabel,
      );
      if (!showInLibraryItem || !hasMoveTabMenu) return;

      const contextTabID = context.tabID;
      context.popup = popup;

      const replacement = showInLibraryItem.cloneNode(true) as Element;
      replacement.addEventListener("command", (commandEvent: Event) => {
        commandEvent.preventDefault();
        commandEvent.stopPropagation();
        commandEvent.stopImmediatePropagation();

        const currentState = splitViewStore.stateMap.get(contextTabID);
        if (!currentState || currentState.isCleaningUp) return;
        const currentTab = (win as any).Zotero_Tabs?._getTab?.(
          contextTabID,
        )?.tab;
        if (!currentTab?.data?.isSplitView) return;

        let itemID = getActiveItemID(currentState);
        const item = Zotero.Items.get(itemID);
        if (item?.parentItemID) {
          itemID = item.parentItemID;
        }
        const pane = (win as any).ZoteroPane_Local || (win as any).ZoteroPane;
        if (typeof pane?.selectItem === "function") {
          void pane.selectItem(itemID);
        }
      });
      showInLibraryItem.replaceWith(replacement);
    } catch {
      // Ignore popup decoration errors
    }
  }) as EventListener;

  const popuphidden = ((event: Event) => {
    const target = event.target as Element | null;
    const context = entry.context;
    if (target?.localName === "menupopup" && context?.popup === target) {
      entry.context = null;
    }
  }) as EventListener;

  document.addEventListener("contextmenu", contextmenu, true);
  document.addEventListener("popupshowing", popupshowing, true);
  document.addEventListener("popuphidden", popuphidden, true);
  entry.handlers = {
    contextmenu,
    popupshowing,
    popuphidden,
  };
  splitViewStore.tabShowInLibraryMap.set(win, entry);
}

export function uninstallTabShowInLibraryHandler(win?: Window): void {
  const targetWin = win ?? Zotero.getMainWindow();
  if (!targetWin) return;
  const entry = splitViewStore.tabShowInLibraryMap.get(targetWin);
  if (!entry) return;
  try {
    const document = targetWin.document;
    if (document) {
      document.removeEventListener(
        "contextmenu",
        entry.handlers.contextmenu,
        true,
      );
      document.removeEventListener(
        "popupshowing",
        entry.handlers.popupshowing,
        true,
      );
      document.removeEventListener(
        "popuphidden",
        entry.handlers.popuphidden,
        true,
      );
    }
  } catch (e) {
    Zotero.debug(`Split view: uninstallTabShowInLibraryHandler failed: ${e}`);
  } finally {
    splitViewStore.tabShowInLibraryMap.delete(targetWin);
  }
}

export function registerTabLookup(targetWin?: Window): void {
  const win = targetWin ?? Zotero.getMainWindow();
  const Zotero_Tabs = (win as any)?.Zotero_Tabs;

  if (!Zotero_Tabs) return;

  if (!(Zotero_Tabs as any)._originalGetTabIDByItemID) {
    (Zotero_Tabs as any)._originalGetTabIDByItemID =
      Zotero_Tabs.getTabIDByItemID;
  }
  if (!(Zotero_Tabs as any)._originalReaderGetTitleHook) {
    (Zotero_Tabs as any)._originalReaderGetTitleHook =
      Zotero_Tabs.tabHooks?.getTitle?.reader;
  }
  if (!(Zotero_Tabs as any)._originalReaderToggleAudioHook) {
    (Zotero_Tabs as any)._originalReaderToggleAudioHook =
      Zotero_Tabs.tabHooks?.toggleAudio?.reader;
  }
  if (
    !(Zotero_Tabs as any)._originalSetAudioStatusForSplitView &&
    typeof Zotero_Tabs.setAudioStatus === "function"
  ) {
    (Zotero_Tabs as any)._originalSetAudioStatusForSplitView =
      Zotero_Tabs.setAudioStatus;
  }
  installTabShowInLibraryHandler(win);

  const originalSetAudioStatus = (Zotero_Tabs as any)
    ._originalSetAudioStatusForSplitView;
  if (typeof originalSetAudioStatus === "function") {
    Zotero_Tabs.setAudioStatus = function (id: string, status: any) {
      if (status?.active && !status.paused) {
        try {
          const { tab } = this._getTab(id);
          if (!tab?.data?.isSplitView || !hasActiveSplitState(tab.id)) {
            pauseAllSplitReadAloud();
          }
        } catch (e) {
          Zotero.debug(
            `Split view: pausing split Read Aloud from normal reader failed: ${e}`,
          );
        }
      }
      return originalSetAudioStatus.call(this, id, status);
    };
  }

  Zotero_Tabs.getTabIDByItemID = function (itemID: number) {
    const tabID = this._originalGetTabIDByItemID.call(this, itemID);
    if (tabID) return tabID;

    for (const state of splitViewStore.stateMap.values()) {
      if (state.rightItemID === itemID && !state.isCleaningUp) {
        const { tab } = this._getTab(state.tabID);
        if (tab) {
          return state.tabID;
        }
      }
    }

    return null;
  };

  if (Zotero_Tabs.tabHooks?.getTitle?.reader) {
    Zotero_Tabs.tabHooks.getTitle.reader = async function (tab: any) {
      if (tab?.data?.isSplitView && hasActiveSplitState(tab.id)) {
        return getSplitViewTitleForTab(tab);
      }

      const original = (Zotero_Tabs as any)._originalReaderGetTitleHook;
      return typeof original === "function" ? original.call(this, tab) : "";
    };
  }

  if (Zotero_Tabs.tabHooks?.toggleAudio?.reader) {
    Zotero_Tabs.tabHooks.toggleAudio.reader = function (tab: any) {
      if (tab?.data?.isSplitView && hasActiveSplitState(tab.id)) {
        toggleActiveReadAloud(tab.id);
        return;
      }

      const original = (Zotero_Tabs as any)._originalReaderToggleAudioHook;
      if (typeof original === "function") {
        return original.call(this, tab);
      }
    };
  }
}

export function unregisterTabLookup(targetWin?: Window): void {
  const win = targetWin ?? Zotero.getMainWindow();
  try {
    const Zotero_Tabs = (win as any)?.Zotero_Tabs;
    if (!Zotero_Tabs) return;
    const original = (Zotero_Tabs as any)._originalGetTabIDByItemID;
    if (typeof original === "function") {
      Zotero_Tabs.getTabIDByItemID = original;
      (Zotero_Tabs as any)._originalGetTabIDByItemID = undefined;
    }
    const originalGetTitle = (Zotero_Tabs as any)._originalReaderGetTitleHook;
    if (
      typeof originalGetTitle === "function" &&
      Zotero_Tabs.tabHooks?.getTitle
    ) {
      Zotero_Tabs.tabHooks.getTitle.reader = originalGetTitle;
      (Zotero_Tabs as any)._originalReaderGetTitleHook = undefined;
    }
    const originalToggleAudio = (Zotero_Tabs as any)
      ._originalReaderToggleAudioHook;
    if (
      typeof originalToggleAudio === "function" &&
      Zotero_Tabs.tabHooks?.toggleAudio
    ) {
      Zotero_Tabs.tabHooks.toggleAudio.reader = originalToggleAudio;
      (Zotero_Tabs as any)._originalReaderToggleAudioHook = undefined;
    }
    const originalSetAudioStatus = (Zotero_Tabs as any)
      ._originalSetAudioStatusForSplitView;
    if (typeof originalSetAudioStatus === "function") {
      Zotero_Tabs.setAudioStatus = originalSetAudioStatus;
      (Zotero_Tabs as any)._originalSetAudioStatusForSplitView = undefined;
    }
  } catch (e) {
    Zotero.debug(`Split view: unregisterTabLookup failed: ${e}`);
  } finally {
    uninstallTabShowInLibraryHandler(win);
  }
}

// =========================================================================
// Split Tab Titles
// =========================================================================

export function getSplitTabsTitleMode(): SplitTabsTitleMode {
  const mode = getPref("splitTabsTitle");
  if (
    mode === "titleCreatorYear" ||
    mode === "creatorYearTitle" ||
    mode === "attachmentTitle" ||
    mode === "filename"
  ) {
    return mode;
  }
  return "filename";
}

export async function renameSplitViewTab(tabID: string): Promise<void> {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  try {
    const leftItem = Zotero.Items.get(state.leftItemID);
    const rightItem = Zotero.Items.get(state.rightItemID);
    if (!leftItem || !rightItem) return;

    const title = await getSplitViewTabTitleForItems(
      leftItem,
      rightItem,
      getSplitTabsTitleMode(),
    );
    const win = state.mainWindow || Zotero.getMainWindow();
    const Zotero_Tabs = (win as any).Zotero_Tabs;
    await Zotero_Tabs.rename(tabID, title);
  } catch (e) {
    Zotero.debug(`Split view: renameSplitViewTab failed: ${e}`);
  }
}

export async function renameAllSplitViewTabs(): Promise<void> {
  for (const tabID of splitViewStore.stateMap.keys()) {
    await renameSplitViewTab(tabID);
  }
}

export async function getSplitViewTitleForTab(tab: any): Promise<string> {
  const leftItemID = tab?.data?.leftItemID ?? tab?.data?.itemID;
  const rightItemID =
    tab?.data?.rightItemID ?? tab?.data?.leftItemID ?? tab?.data?.itemID;
  const leftItem = leftItemID ? Zotero.Items.get(leftItemID) : null;
  const rightItem = rightItemID ? Zotero.Items.get(rightItemID) : null;
  if (!leftItem || !rightItem) {
    return "";
  }

  return getSplitViewTabTitleForItems(
    leftItem,
    rightItem,
    getSplitTabsTitleMode(),
  );
}

export function refreshOpenSplitViewTabTitles(): void {
  void renameAllSplitViewTabs();
}

export async function renameSplitViewTabsForChangedItems(
  ids: (string | number)[],
): Promise<void> {
  const changedItemIDs = new Set(
    ids.map((id) => Number(id)).filter((id) => Number.isInteger(id)),
  );
  if (!changedItemIDs.size) return;

  for (const [tabID, state] of splitViewStore.stateMap.entries()) {
    if (state.isCleaningUp) continue;
    if (
      changedItemIDs.has(state.leftItemID) ||
      changedItemIDs.has(state.rightItemID) ||
      changedItemIDs.has(state.leftParentItemID) ||
      changedItemIDs.has(state.rightParentItemID)
    ) {
      await renameSplitViewTab(tabID);
    }
  }
}

export function registerSplitTabTitleItemNotifier(): void {
  if (splitViewStore.splitTabTitleItemNotifierID) return;

  const notifierCallback = {
    notify: (
      action: string,
      type: string,
      ids: (string | number)[],
      _extraData: any,
    ) => {
      if (type !== "item") return;
      if (action !== "modify" && action !== "refresh") return;

      void renameSplitViewTabsForChangedItems(ids);
    },
  };

  splitViewStore.splitTabTitleItemNotifierID = Zotero.Notifier.registerObserver(
    notifierCallback,
    ["item"],
    "splitViewTabTitle",
    30,
  );
}

// =========================================================================
// Session Data & ViewState Persistence
// =========================================================================

export function updateTabDataForSession(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  try {
    const win = state.mainWindow || Zotero.getMainWindow();
    const Zotero_Tabs = (win as any).Zotero_Tabs;
    const currentTab = Zotero_Tabs._getTab(tabID)?.tab;

    if (currentTab?.data && "syncEnabled" in currentTab.data) {
      delete currentTab.data.syncEnabled;
    }

    Zotero_Tabs.setTabData(tabID, {
      itemID: state.leftItemID,
      leftItemID: state.leftItemID,
      rightItemID: state.rightItemID,
      isSplitView: true,
      isSamePDF: state.isSamePDF,
      splitRatio: state.splitRatio,
      primarySide: state.primarySide,
      lastPrimarySide: state.lastPrimarySide,
      activeSide: state.activeSide,
      syncModeOverride: state.syncModeOverride,
      pageSyncOffsetOverride: state.pageSyncOffsetOverride,
    });
  } catch (e) {
    Zotero.debug(`Split view: Failed to update tab data: ${e}`);
  }
}

export function prepareTabDataForSingleReaderClose(
  tabID: string,
  itemID: number,
): void {
  try {
    const win = Zotero.getMainWindow();
    const Zotero_Tabs = (win as any).Zotero_Tabs;
    const currentTab = Zotero_Tabs._getTab(tabID)?.tab;

    if (currentTab?.data) {
      delete currentTab.data.leftItemID;
      delete currentTab.data.rightItemID;
      delete currentTab.data.isSplitView;
      delete currentTab.data.isSamePDF;
      delete currentTab.data.splitRatio;
      delete currentTab.data.primarySide;
      delete currentTab.data.lastPrimarySide;
      delete currentTab.data.activeSide;
      delete currentTab.data.syncEnabled;
      delete currentTab.data.syncModeOverride;
      delete currentTab.data.pageSyncOffsetOverride;
    }

    Zotero_Tabs.setTabData(tabID, {
      itemID,
    });
  } catch (e) {
    Zotero.debug(
      `Split view: Failed to prepare normal reader tab data for close: ${e}`,
    );
  }
}

export async function getViewStateFromReader(reader: any): Promise<any> {
  try {
    if (typeof reader._getState === "function") {
      return await reader._getState();
    }
    const internalReader = reader._internalReader;
    if (internalReader?._state?.primaryViewState) {
      return internalReader._state.primaryViewState;
    }
  } catch {
    // Ignore errors
  }
  return null;
}

export async function getStoredViewState(item: Zotero.Item): Promise<any> {
  let state: any = null;
  try {
    const dir = Zotero.Attachments.getStorageDirectory(item);
    const stateFile = PathUtils.join(dir.path, ".zotero-reader-state");
    if (await IOUtils.exists(stateFile)) {
      state = await IOUtils.readJSON(stateFile);
    }
  } catch {
    // Ignore errors
  }

  const lastReadAloudPosition = getAttachmentLastReadAloudPosition(item);
  if (state) {
    state.lastReadAloudPosition = lastReadAloudPosition;
  } else if (lastReadAloudPosition !== null) {
    state = { lastReadAloudPosition };
  }
  return state;
}

export async function saveViewStateToDisk(
  itemID: number,
  viewState: any,
): Promise<void> {
  if (!viewState) return;
  try {
    const item = Zotero.Items.get(itemID);
    if (!item) return;

    if (viewState.pageIndex !== undefined) {
      item.setAttachmentLastPageIndex(viewState.pageIndex);
    }

    const dir = Zotero.Attachments.getStorageDirectory(item);
    if (!dir.exists()) {
      await Zotero.Attachments.createDirectoryForItem(item);
    }
    const stateFile = PathUtils.join(dir.path, ".zotero-reader-state");

    Zotero.debug("Split view: Writing reader state to " + stateFile);
    await IOUtils.writeJSON(stateFile, viewState);
  } catch (e) {
    Zotero.debug("Split view: Failed to save view state: " + e);
  }
}

export function getImmediateViewStateFromBrowser(
  browser: XULBrowserElement,
): any {
  try {
    const internalReader = getInternalReaderFromBrowser(browser);
    return getImmediateViewStateFromReader(internalReader);
  } catch {
    // Ignore errors
  }
  return null;
}

export function getImmediateViewStateFromReader(reader: any): any {
  try {
    const internalReader = reader?._internalReader || reader;
    const primaryView = internalReader?._primaryView;
    const iframeWindow = primaryView?._iframeWindow;
    const pdfViewer = iframeWindow?.PDFViewerApplication?.pdfViewer;
    if (!pdfViewer) return null;

    const location = pdfViewer._location;
    if (!location) {
      if (Number.isFinite(pdfViewer.currentPageNumber)) {
        return {
          pageIndex: Math.max(0, pdfViewer.currentPageNumber - 1),
          scale: pdfViewer.currentScaleValue,
          scrollMode: pdfViewer.scrollMode,
          spreadMode: pdfViewer.spreadMode,
        };
      }
      return null;
    }

    const viewState: Record<string, any> = {
      pageIndex: Math.max(0, (location.pageNumber || 1) - 1),
      scale:
        location.scale !== undefined
          ? location.scale
          : pdfViewer.currentScaleValue,
      scrollMode: pdfViewer.scrollMode,
      spreadMode: pdfViewer.spreadMode,
    };
    if (location.top !== undefined) {
      viewState.top = location.top;
    }
    if (location.left !== undefined) {
      viewState.left = location.left;
    }
    return viewState;
  } catch {
    // Ignore errors
  }
  return null;
}

export function getCurrentViewStateFromBrowser(
  browser: XULBrowserElement,
): any {
  try {
    const internalReader = getInternalReaderFromBrowser(browser);
    if (internalReader?._state?.primaryViewState) {
      return JSON.parse(JSON.stringify(internalReader._state.primaryViewState));
    }
  } catch {
    // Ignore errors
  }
  return null;
}

export function findReusableReaderTabID(
  itemID: number,
  excludedTabIDs: Set<string> = new Set(),
): string | null {
  try {
    const win = Zotero.getMainWindow();
    const Zotero_Tabs = (win as any).Zotero_Tabs;
    const tabs =
      typeof Zotero_Tabs?.getTabs === "function"
        ? Zotero_Tabs.getTabs()
        : Zotero_Tabs?._tabs || [];

    for (const tab of tabs) {
      if (!tab?.id || excludedTabIDs.has(tab.id)) continue;
      if (tab.data?.isSplitView) continue;
      const isReaderTab =
        tab.type === "reader" ||
        tab.type === "reader-unloaded" ||
        tab.type === "reader-loading" ||
        tab.type?.startsWith("reader") ||
        tab.mode === "reader";
      if (isReaderTab && tab.data?.itemID === itemID) {
        return tab.id;
      }
    }
  } catch (e) {
    Zotero.debug(`Split view: findReusableReaderTabID error: ${e}`);
  }
  return null;
}

export async function waitForReaderReady(
  reader: any,
  maxWaitMs = 10000,
): Promise<void> {
  const timeoutPromise = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error("timeout")), maxWaitMs),
  );

  try {
    if (reader._initPromise) {
      await Promise.race([reader._initPromise, timeoutPromise]);
    }

    const pollInterval = 10;
    let attempts = 0;
    const maxAttempts = maxWaitMs / pollInterval;

    while (!reader._internalReader?._primaryView?._iframeWindow) {
      if (attempts >= maxAttempts) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, pollInterval));
      attempts++;
    }

    if (reader._internalReader?._primaryView?.initializedPromise) {
      await Promise.race([
        reader._internalReader._primaryView.initializedPromise,
        timeoutPromise,
      ]);
    }
  } catch {
    // Timeout or error - reader may still be usable
  }
}

export async function waitForReaderByTabID(
  tabID: string,
  maxWaitMs = 10000,
): Promise<any | null> {
  const start = Date.now();
  let reader = Zotero.Reader.getByTabID(tabID);
  while (!reader && Date.now() - start < maxWaitMs) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    reader = Zotero.Reader.getByTabID(tabID);
  }
  if (!reader) return null;
  await waitForReaderReady(reader, maxWaitMs);
  return reader;
}

export async function waitForTabClosed(
  tabID: string,
  maxWaitMs = 3000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const win = Zotero.getMainWindow();
    const Zotero_Tabs = (win as any)?.Zotero_Tabs;
    const reader = Zotero.Reader.getByTabID(tabID);
    let tab: any = null;
    try {
      tab = Zotero_Tabs?._getTab(tabID)?.tab || null;
    } catch {
      tab = null;
    }
    if (!reader && !tab) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export async function waitForSplitViewToSettle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 350));
}

export async function applyViewStateToReader(
  reader: any,
  viewState: any,
): Promise<{
  pageIndexClamped: boolean;
  requestedPageIndex: number;
  appliedPageIndex: number;
} | null> {
  if (!reader || !viewState) return null;

  try {
    const internalReader = reader._internalReader || reader;
    const targetPrimaryView = internalReader?._primaryView;
    if (!targetPrimaryView?._setState) return null;

    const pdfViewer = getPdfViewerFromReader(internalReader);
    const statsPagesCount =
      internalReader?._state?.primaryViewStats?.pagesCount;
    const requestedPageIndex = Math.max(0, viewState.pageIndex ?? 0);
    let pageIndex = requestedPageIndex;
    let pageIndexClamped = false;

    const pagesCount = pdfViewer?.pagesCount ?? statsPagesCount;
    if (Number.isInteger(pagesCount) && pagesCount > 0) {
      const maxPageIndex = pagesCount - 1;
      if (pageIndex > maxPageIndex) {
        pageIndex = maxPageIndex;
        pageIndexClamped = true;
      }
    }

    const stateToApply: Record<string, any> = {
      pageIndex,
    };
    if (viewState.scale !== undefined) {
      stateToApply.scale = viewState.scale;
    }
    if (!pageIndexClamped && viewState.top !== undefined) {
      stateToApply.top = viewState.top;
    }
    if (!pageIndexClamped && viewState.left !== undefined) {
      stateToApply.left = viewState.left;
    }
    if (Number.isInteger(viewState.scrollMode)) {
      stateToApply.scrollMode = viewState.scrollMode;
    }
    if (Number.isInteger(viewState.spreadMode)) {
      stateToApply.spreadMode = viewState.spreadMode;
    }

    let clonedState = stateToApply;
    try {
      const targetWin =
        targetPrimaryView._iframeWindow ||
        internalReader?._iframeWindow ||
        reader._iframeWindow ||
        null;
      if (targetWin) {
        clonedState = Components.utils.cloneInto(stateToApply, targetWin, {
          wrapReflectors: true,
        });
      }
    } catch (e) {
      Zotero.debug(`Split view: applyViewStateToReader cloneInto failed: ${e}`);
    }

    if (pageIndexClamped) {
      Zotero.debug(
        `Split view: clamped pageIndex ${requestedPageIndex} to ${pageIndex}`,
      );
    }

    await targetPrimaryView._setState(clonedState);
    const appliedViewState = getImmediateViewStateFromReader(internalReader);
    const appliedPageIndex = Math.max(
      0,
      appliedViewState?.pageIndex ?? pageIndex,
    );
    return {
      pageIndexClamped:
        pageIndexClamped || appliedPageIndex !== requestedPageIndex,
      requestedPageIndex,
      appliedPageIndex,
    };
  } catch (e) {
    Zotero.debug(`Split view: applyViewStateToReader failed: ${e}`);
  }
  return null;
}

export async function restoreSeparateViewTarget(
  tabID: string,
  viewState: any,
): Promise<void> {
  try {
    const reader = await waitForReaderByTabID(tabID);
    if (!reader) return;
    await applyViewStateToReader(reader, viewState);
  } catch (e) {
    Zotero.debug(`Split view: restoreSeparateViewTarget failed: ${e}`);
  }
}

export async function prepareSeparateViewTarget(
  target: SeparateViewTarget,
  tabIndex: number,
  activate = false,
  deferRestore = false,
): Promise<void> {
  const win = Zotero.getMainWindow();
  const Zotero_Tabs = (win as any).Zotero_Tabs;

  const selectTargetIfNeeded = () => {
    if (!activate || !target.tabID) return;
    if (Zotero_Tabs.selectedID !== target.tabID) {
      Zotero_Tabs.select(target.tabID);
    }
  };

  const openTarget = async (title?: string): Promise<void> => {
    const reader = await Zotero.Reader.open(target.itemID, undefined, {
      title,
      tabIndex,
      openInBackground: !activate,
      allowDuplicate: true,
    });
    target.tabID = reader?.tabID || null;
    if (!target.tabID) return;
    selectTargetIfNeeded();
    if (deferRestore) return;
    await restoreSeparateViewTarget(target.tabID, target.viewState);
  };

  if (!target.tabID) {
    await openTarget();
    return;
  }

  let tab: any = null;
  try {
    ({ tab } = Zotero_Tabs._getTab(target.tabID));
  } catch (e) {
    Zotero.debug(`Split view: prepareSeparateViewTarget get tab failed: ${e}`);
  }

  if (!tab) {
    target.tabID = null;
    await openTarget();
    return;
  }

  const existingTabID = target.tabID;
  const existingTitle = tab.title;

  try {
    Zotero_Tabs.move(existingTabID, tabIndex);
  } catch (e) {
    Zotero.debug(`Split view: separateViews move tab failed: ${e}`);
  }

  const liveReader = Zotero.Reader.getByTabID(existingTabID);
  if (liveReader) {
    target.tabID = existingTabID;
    selectTargetIfNeeded();
    if (deferRestore) return;
    await waitForReaderReady(liveReader);
    await applyViewStateToReader(liveReader, target.viewState);
    return;
  }

  let refreshedTab = tab;
  try {
    refreshedTab = Zotero_Tabs._getTab(existingTabID).tab || tab;
  } catch (e) {
    Zotero.debug(
      `Split view: prepareSeparateViewTarget refresh tab failed: ${e}`,
    );
  }

  if (refreshedTab?.type === "reader-unloaded") {
    try {
      Zotero_Tabs.close(existingTabID);
      await waitForTabClosed(existingTabID);
    } catch (e) {
      Zotero.debug(
        `Split view: prepareSeparateViewTarget close unloaded tab failed: ${e}`,
      );
    }
    target.tabID = null;
    await openTarget(refreshedTab.title || existingTitle);
    return;
  }

  if (refreshedTab?.type === "reader-loading") {
    target.tabID = existingTabID;
    selectTargetIfNeeded();
    if (deferRestore) return;
    const loadingReader = await waitForReaderByTabID(existingTabID);
    if (!loadingReader) return;
    await applyViewStateToReader(loadingReader, target.viewState);
    return;
  }

  target.tabID = null;
  await openTarget(existingTitle);
}
