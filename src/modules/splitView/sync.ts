import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import {
  getCurrentViewStateFromBrowser,
  getImmediateViewStateFromBrowser,
  updateTabDataForSession,
} from "./session";
import {
  cacheViewerContainers,
  getBrowserBySide,
  getDefaultPrimarySide,
  getEffectivePrimarySide,
  getInternalReaderFromBrowser,
  getPageSyncOffset,
  getPdfViewerFromReader,
  getReconcileSettleMs,
  getSyncMode,
  getTabPageOffset,
  getTabSyncMode,
  getTabWindow,
  getViewerContainerFromBrowser,
  isBrowserAlive,
  splitViewHooks,
  splitViewStore,
  trackEventListener,
  trackTimeout,
} from "./state";
import type { SplitSide, SplitTabState } from "./types";

const SYNC_THRESHOLD = 1;

function showSyncToast(text: string, durationMs = 1800): void {
  try {
    const popup = new ztoolkit.ProgressWindow(addon.data.config.addonName, {
      closeOnClick: true,
    })
      .createLine({
        text,
        type: "default",
        icon: `chrome://${config.addonRef}/content/icons/svreader.svg`,
      })
      .show();
    popup.startCloseTimer(durationMs);
  } catch {
    // Ignore toast errors in headless/mocked contexts
  }
}

export function initSyncState(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  cacheViewerContainers(tabID);
}

export function startSyncPolling(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  const primarySide = getEffectivePrimarySide(state);
  if (!primarySide) return;

  try {
    const primaryBrowser =
      primarySide === "left" ? state.leftBrowser : state.rightBrowser;

    const primaryContainer = getViewerContainerFromBrowser(primaryBrowser);
    if (!primaryContainer) return;

    const win = getTabWindow(state);
    const SCROLL_SYNC_MIN_INTERVAL = 16;

    state.scrollHandler = () => {
      const s = splitViewStore.stateMap.get(tabID);
      if (!s || s.isCleaningUp) return;
      s.lastGestureSide = primarySide;
      scheduleReconcile(tabID);
      if (s.scrollSyncRAFPending) return;

      const now = Date.now();
      if (now - s.lastScrollSyncTime < SCROLL_SYNC_MIN_INTERVAL) return;

      s.scrollSyncRAFPending = true;
      win.requestAnimationFrame(() => {
        const s2 = splitViewStore.stateMap.get(tabID);
        if (!s2 || s2.isCleaningUp) return;
        s2.scrollSyncRAFPending = false;
        s2.lastScrollSyncTime = Date.now();
        syncViews(tabID);
      });
    };
    primaryContainer.addEventListener("scroll", state.scrollHandler, {
      passive: true,
    });
    state.scrollHandlerBrowser = primaryBrowser;

    const secondarySide: SplitSide = primarySide === "left" ? "right" : "left";
    const secondaryBrowser =
      primarySide === "left" ? state.rightBrowser : state.leftBrowser;
    const secondaryContainer = getViewerContainerFromBrowser(secondaryBrowser);
    if (secondaryContainer) {
      state.secondaryGestureHandler = () => {
        const s2 = splitViewStore.stateMap.get(tabID);
        if (!s2 || s2.isCleaningUp) return;
        if (Date.now() - s2.lastProgrammaticScrollAt < 150) return;
        s2.lastGestureSide = secondarySide;
      };
      secondaryContainer.addEventListener(
        "scroll",
        state.secondaryGestureHandler,
        { passive: true },
      );
      state.gestureHandlerBrowser = secondaryBrowser;
    }
    scheduleReconcile(tabID);
  } catch (e) {
    Zotero.debug(
      `Split view: startSyncPolling error (browser may be dead): ${e}`,
    );
  }
}

export function stopSyncPolling(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return;

  if (state.scrollHandler) {
    try {
      const primaryContainer = state.scrollHandlerBrowser
        ? getViewerContainerFromBrowser(state.scrollHandlerBrowser)
        : null;
      if (primaryContainer) {
        primaryContainer.removeEventListener("scroll", state.scrollHandler);
      }
    } catch {
      // Browser may be dead
    }
    state.scrollHandler = null;
    state.scrollHandlerBrowser = null;
  }

  if (state.secondaryGestureHandler) {
    try {
      const secondaryContainer = state.gestureHandlerBrowser
        ? getViewerContainerFromBrowser(state.gestureHandlerBrowser)
        : null;
      if (secondaryContainer) {
        secondaryContainer.removeEventListener(
          "scroll",
          state.secondaryGestureHandler,
        );
      }
    } catch {
      // Browser may be dead
    }
    state.secondaryGestureHandler = null;
    state.gestureHandlerBrowser = null;
  }

  state.scrollSyncRAFPending = false;
  state.pageSyncRAFPending = false;
  cancelReconcile(tabID);
}

export function scheduleReconcile(
  tabID: string,
  gestureSide?: SplitSide,
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  if (!splitViewStore.autoReconcileEnabled) return;
  if (!getEffectivePrimarySide(state)) return;

  if (gestureSide) {
    state.lastGestureSide = gestureSide;
  }
  state.reconcileDueAt = Date.now() + splitViewStore.autoReconcileSettleMsCache;
  armReconcileTimer(tabID);
}

function armReconcileTimer(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  if (state.reconcileTimerId !== null) return;

  const win = getTabWindow(state);
  const delay = Math.max(0, state.reconcileDueAt - Date.now());
  state.reconcileTimerId = win.setTimeout(() => {
    const s = splitViewStore.stateMap.get(tabID);
    if (!s) return;
    s.reconcileTimerId = null;
    if (s.isCleaningUp) return;
    if (Date.now() < s.reconcileDueAt) {
      armReconcileTimer(tabID);
      return;
    }
    s.reconcileDueAt = 0;
    reconcileNow(tabID);
  }, delay);
}

export function cancelReconcile(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return;
  if (state.reconcileTimerId === null) return;
  try {
    const win = state.mainWindow ?? Zotero.getMainWindow();
    win.clearTimeout(state.reconcileTimerId);
  } catch {
    // Main window may be gone during shutdown
  }
  state.reconcileTimerId = null;
  state.reconcileDueAt = 0;
}

export function applyAutoReconcileSettings(): void {
  splitViewStore.autoReconcileEnabled =
    getReconcileSettleMs() > 0 &&
    Zotero.Prefs.get(`${config.prefsPrefix}.autoReconcile`, true) !== false;
  splitViewStore.autoReconcileSettleMsCache = getReconcileSettleMs();
  for (const [tabID, state] of splitViewStore.stateMap.entries()) {
    if (state.isCleaningUp) continue;
    if (splitViewStore.autoReconcileEnabled) {
      reconcileNow(tabID);
    } else {
      cancelReconcile(tabID);
    }
  }
}

export function reconcileNow(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  const primarySide = getEffectivePrimarySide(state);
  if (!primarySide) return;
  if (state.syncPaused || state.ctrlPressed || state.zoomingCount > 0) return;
  if (state.lastGestureSide && state.lastGestureSide !== primarySide) return;

  try {
    cacheViewerContainers(tabID);

    const primaryBrowser =
      primarySide === "left" ? state.leftBrowser : state.rightBrowser;
    const secondaryBrowser =
      primarySide === "left" ? state.rightBrowser : state.leftBrowser;
    const primaryViewer = getPdfViewerFromReader(
      getInternalReaderFromBrowser(primaryBrowser),
    );
    const secondaryViewer = getPdfViewerFromReader(
      getInternalReaderFromBrowser(secondaryBrowser),
    );

    const primaryScale = primaryViewer?.currentScale;
    const secondaryScale = secondaryViewer?.currentScale;
    if (
      Number.isFinite(primaryScale) &&
      Number.isFinite(secondaryScale) &&
      Math.abs(secondaryScale - primaryScale) >= 0.001
    ) {
      secondaryViewer.currentScale = primaryScale;
      Zotero.debug(
        `Split view: reconcile set scale to ${primaryScale} on the secondary pane`,
      );
    }

    if (getTabSyncMode(state) === "page") {
      syncPagePositionNow(tabID);
    } else {
      reconcileScrollPosition(tabID);
    }
  } catch (e) {
    Zotero.debug(`Split view: reconcileNow error: ${e}`);
  }
}

function reconcileScrollPosition(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  const primarySide = getEffectivePrimarySide(state);
  if (!primarySide) return;
  if (getTabSyncMode(state) === "page") return;

  const primaryContainer =
    primarySide === "left"
      ? state.leftViewerContainer
      : state.rightViewerContainer;
  const secondaryContainer =
    primarySide === "left"
      ? state.rightViewerContainer
      : state.leftViewerContainer;
  if (!primaryContainer || !secondaryContainer) return;

  const sync = computeSyncTargets(primaryContainer, secondaryContainer);
  const tolerance = Math.max(SYNC_THRESHOLD, sync.secondaryClientHeight * 0.02);

  if (
    Math.abs(sync.secondaryTop - sync.top) <= tolerance &&
    Math.abs(sync.secondaryLeft - sync.left) <= tolerance
  ) {
    return;
  }

  state.lastProgrammaticScrollAt = Date.now();
  secondaryContainer.scrollTo(sync.left, sync.top);
  Zotero.debug(
    `Split view: reconcile corrected secondary scroll to top=${Math.round(
      sync.top,
    )}, left=${Math.round(sync.left)}`,
  );
}

export function syncViews(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  const primarySide = getEffectivePrimarySide(state);
  if (!primarySide) return;
  if (state.syncPaused || state.ctrlPressed || state.zoomingCount > 0) return;
  if (getTabSyncMode(state) === "page") return;

  try {
    const primaryContainer =
      primarySide === "left"
        ? state.leftViewerContainer
        : state.rightViewerContainer;
    const secondaryContainer =
      primarySide === "left"
        ? state.rightViewerContainer
        : state.leftViewerContainer;

    if (!primaryContainer || !secondaryContainer) return;

    const sync = computeSyncTargets(primaryContainer, secondaryContainer);

    if (
      Math.abs(sync.secondaryTop - sync.top) < SYNC_THRESHOLD &&
      Math.abs(sync.secondaryLeft - sync.left) < SYNC_THRESHOLD
    ) {
      return;
    }

    state.lastProgrammaticScrollAt = Date.now();
    secondaryContainer.scrollTo(sync.left, sync.top);
  } catch (e) {
    Zotero.debug(`Split view: syncViews error: ${e}`);
  }
}

function computeSyncTargets(
  primary: Element,
  secondary: Element,
): {
  top: number;
  left: number;
  secondaryTop: number;
  secondaryLeft: number;
  secondaryClientHeight: number;
} {
  const primaryTop = primary.scrollTop;
  const primaryLeft = primary.scrollLeft;
  const primaryTopRange = primary.scrollHeight - primary.clientHeight;
  const primaryLeftRange = primary.scrollWidth - primary.clientWidth;
  const secondaryTop = secondary.scrollTop;
  const secondaryLeft = secondary.scrollLeft;
  const secondaryClientHeight = secondary.clientHeight;
  const secondaryTopRange = secondary.scrollHeight - secondaryClientHeight;
  const secondaryLeftRange = secondary.scrollWidth - secondary.clientWidth;

  return {
    top: mapScrollRange(primaryTop, primaryTopRange, secondaryTopRange),
    left: mapScrollRange(primaryLeft, primaryLeftRange, secondaryLeftRange),
    secondaryTop,
    secondaryLeft,
    secondaryClientHeight,
  };
}

function mapScrollRange(
  primaryOffset: number,
  primaryRange: number,
  secondaryRange: number,
): number {
  if (primaryRange <= 0 || secondaryRange <= 0) {
    return Math.max(0, Math.min(primaryOffset, secondaryRange));
  }
  return (primaryOffset / primaryRange) * secondaryRange;
}

export function setPrimarySide(tabID: string, side: SplitSide | null): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  stopSyncPolling(tabID);

  if (side) {
    state.lastPrimarySide = side;
  } else if (state.primarySide) {
    state.lastPrimarySide = state.primarySide;
  }

  state.primarySide = side;

  splitViewHooks.updateScrollbarColors(tabID);
  splitViewHooks.updateToolbarSyncButtons(tabID);

  if (side) {
    initSyncState(tabID);
    startSyncPolling(tabID);
  }

  updateTabDataForSession(tabID);
}

export function toggleSync(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  if (state.primarySide !== null) {
    state.lastPrimarySide = state.primarySide;
    setPrimarySide(tabID, null);
    return;
  }

  const targetPrimary: SplitSide =
    state.lastPrimarySide ||
    state.activeSide ||
    getDefaultPrimarySide() ||
    "left";
  state.lastGestureSide = targetPrimary;
  setPrimarySide(tabID, targetPrimary);
  alignSecondaryToPrimaryNow(tabID);
}

export function toggleTabSyncMode(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  const nextMode = getTabSyncMode(state) === "page" ? "scroll" : "page";
  state.syncModeOverride = nextMode;
  splitViewHooks.updateToolbarSyncButtons(tabID);
  updateTabDataForSession(tabID);

  if (getEffectivePrimarySide(state) !== null) {
    const primarySide = getEffectivePrimarySide(state)!;
    state.lastGestureSide = primarySide;
    if (nextMode === "page") {
      syncPagePositionNow(tabID);
    } else {
      cacheViewerContainers(tabID);
      syncViews(tabID);
    }
  }

  const offset = getTabPageOffset(state);
  const signedOffset = offset >= 0 ? `+${offset}` : `${offset}`;
  const toastText =
    nextMode === "page"
      ? getString("splitview-mode-switched-page", {
          args: { offset: signedOffset },
        })
      : getString("splitview-mode-switched-scroll");
  showSyncToast(toastText, 1800);
}

function getPanePageIndex(
  browser: XULBrowserElement,
  fallbackViewState: any,
): number | null {
  const immediate = getImmediateViewStateFromBrowser(browser);
  if (immediate && Number.isFinite(immediate.pageIndex)) {
    return Math.trunc(immediate.pageIndex);
  }
  const viewer = getPdfViewerFromReader(getInternalReaderFromBrowser(browser));
  if (viewer && Number.isFinite(viewer.currentPageNumber)) {
    return Math.max(0, Math.trunc(viewer.currentPageNumber - 1));
  }
  if (fallbackViewState && Number.isFinite(fallbackViewState.pageIndex)) {
    return Math.trunc(fallbackViewState.pageIndex);
  }
  return null;
}

export function alignCurrentPagesAsOffset(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  const primarySide: SplitSide =
    getEffectivePrimarySide(state) ??
    state.lastPrimarySide ??
    state.activeSide ??
    "left";
  const primaryBrowser =
    primarySide === "left" ? state.leftBrowser : state.rightBrowser;
  const secondaryBrowser =
    primarySide === "left" ? state.rightBrowser : state.leftBrowser;
  const primaryFallback =
    primarySide === "left" ? state.leftViewState : state.rightViewState;
  const secondaryFallback =
    primarySide === "left" ? state.rightViewState : state.leftViewState;

  const primaryPageIndex = getPanePageIndex(primaryBrowser, primaryFallback);
  const secondaryPageIndex = getPanePageIndex(
    secondaryBrowser,
    secondaryFallback,
  );
  if (primaryPageIndex === null || secondaryPageIndex === null) return;

  const offset = Math.max(
    -999,
    Math.min(999, Math.trunc(secondaryPageIndex - primaryPageIndex)),
  );
  state.syncModeOverride = "page";
  state.pageSyncOffsetOverride = offset;
  state.lastGestureSide = primarySide;

  if (state.primarySide === null) {
    setPrimarySide(tabID, primarySide);
  } else {
    splitViewHooks.updateToolbarSyncButtons(tabID);
    updateTabDataForSession(tabID);
  }

  const signedOffset = offset >= 0 ? `+${offset}` : `${offset}`;
  showSyncToast(
    getString("splitview-page-offset-aligned", {
      args: { offset: signedOffset },
    }),
    2000,
  );
}

export function alignSecondaryToPrimaryNow(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  const primarySide = getEffectivePrimarySide(state);
  if (!primarySide || state.syncPaused) return;

  state.lastGestureSide = primarySide;

  try {
    cacheViewerContainers(tabID);

    const primaryBrowser =
      primarySide === "left" ? state.leftBrowser : state.rightBrowser;
    const secondaryBrowser =
      primarySide === "left" ? state.rightBrowser : state.leftBrowser;
    const primaryViewer = getPdfViewerFromReader(
      getInternalReaderFromBrowser(primaryBrowser),
    );
    const secondaryViewer = getPdfViewerFromReader(
      getInternalReaderFromBrowser(secondaryBrowser),
    );

    const primaryScale = primaryViewer?.currentScale;
    const secondaryScale = secondaryViewer?.currentScale;
    let scaleChanged = false;
    if (
      Number.isFinite(primaryScale) &&
      Number.isFinite(secondaryScale) &&
      Math.abs(secondaryScale - primaryScale) >= 0.001
    ) {
      secondaryViewer.currentScale = primaryScale;
      scaleChanged = true;
    }

    if (getTabSyncMode(state) === "page") {
      syncPagePositionNow(tabID);
    } else {
      syncViews(tabID);
      if (scaleChanged) {
        trackTimeout(
          state,
          () => {
            const s = splitViewStore.stateMap.get(tabID);
            if (!s || s.isCleaningUp || !getEffectivePrimarySide(s)) {
              return;
            }
            cacheViewerContainers(tabID);
            syncViews(tabID);
          },
          120,
        );
      }
    }
  } catch (e) {
    Zotero.debug(`Split view: alignSecondaryToPrimaryNow error: ${e}`);
  }
}

export async function syncPositionAndScale(
  tabID: string,
  currentSide: SplitSide,
): Promise<void> {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  state.syncPaused = true;

  try {
    const targetSide: SplitSide = currentSide === "left" ? "right" : "left";
    const sourceBrowser =
      targetSide === "left" ? state.leftBrowser : state.rightBrowser;
    const currentBrowser =
      currentSide === "left" ? state.leftBrowser : state.rightBrowser;
    const currentReader = getInternalReaderFromBrowser(currentBrowser);
    if (!currentReader) {
      Zotero.debug(
        "Split view: syncPositionAndScale - current reader not found",
      );
      return;
    }

    const fallbackViewState =
      targetSide === "left" ? state.leftViewState : state.rightViewState;
    const viewState =
      getImmediateViewStateFromBrowser(sourceBrowser) ||
      getCurrentViewStateFromBrowser(sourceBrowser) ||
      (fallbackViewState
        ? JSON.parse(JSON.stringify(fallbackViewState))
        : null);
    if (!viewState) {
      Zotero.debug("Split view: syncPositionAndScale - viewState not found");
      return;
    }

    const { applyViewStateToReader } = await import("./session");
    const applyResult = await applyViewStateToReader(currentReader, viewState);

    showSyncToast(
      applyResult?.pageIndexClamped
        ? getString("splitview-last-page-reached", {
            args: { side: currentSide },
          })
        : getString("splitview-position-synced"),
      2000,
    );
  } catch (e) {
    Zotero.debug(`Split view: syncPositionAndScale error: ${e}`);
  } finally {
    trackTimeout(
      state,
      () => {
        const s = splitViewStore.stateMap.get(tabID);
        if (s) {
          s.syncPaused = false;
          initSyncState(tabID);
          scheduleReconcile(tabID, currentSide);
        }
      },
      400,
    );
  }
}

export function applySyncModeSettings(): void {
  splitViewStore.syncModeCache = getSyncMode();
  splitViewStore.pageSyncOffsetCache = getPageSyncOffset();
  for (const [tabID, state] of splitViewStore.stateMap.entries()) {
    if (state.isCleaningUp) continue;
    splitViewHooks.updateToolbarSyncButtons(tabID);
    if (getTabSyncMode(state) === "page") {
      syncPagePositionNow(tabID);
    }
  }
}

export function handlePrimaryPageChange(
  tabID: string,
  sourceSide: SplitSide,
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  if (getTabSyncMode(state) !== "page") return;
  const primarySide = getEffectivePrimarySide(state);
  if (!primarySide || primarySide !== sourceSide) return;
  if (state.syncPaused || state.ctrlPressed || state.zoomingCount > 0) return;
  if (state.pageSyncRAFPending) return;

  state.pageSyncRAFPending = true;
  const win = getTabWindow(state);
  win.requestAnimationFrame(() => {
    const s = splitViewStore.stateMap.get(tabID);
    if (!s || s.isCleaningUp) return;
    s.pageSyncRAFPending = false;
    syncPagePositionNow(tabID);
  });
}

export function syncPagePositionNow(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  if (getTabSyncMode(state) !== "page") return;
  const primarySide = getEffectivePrimarySide(state);
  if (!primarySide) return;
  if (state.syncPaused || state.ctrlPressed || state.zoomingCount > 0) return;

  const primaryBrowser =
    primarySide === "left" ? state.leftBrowser : state.rightBrowser;
  const secondaryBrowser =
    primarySide === "left" ? state.rightBrowser : state.leftBrowser;

  const viewState = getImmediateViewStateFromBrowser(primaryBrowser);
  if (!viewState || !Number.isFinite(viewState.pageIndex)) return;

  const secondaryReader = getInternalReaderFromBrowser(secondaryBrowser);
  if (!secondaryReader) return;

  const requestedPageIndex = Math.max(
    0,
    (viewState.pageIndex as number) + getTabPageOffset(state),
  );

  state.lastProgrammaticScrollAt = Date.now();

  void import("./session")
    .then(({ applyViewStateToReader }) =>
      applyViewStateToReader(secondaryReader, {
        pageIndex: requestedPageIndex,
        top: viewState.top,
        left: viewState.left,
      }),
    )
    .then((result) => {
      if (result?.pageIndexClamped) {
        Zotero.debug(
          `Split view: page sync clamped pageIndex ${requestedPageIndex} to ${result.appliedPageIndex}`,
        );
      }
    })
    .catch(() => {
      // The secondary reader may be mid-load; the next pagechange re-syncs
    });
}

export function syncScaleFromSide(tabID: string, sourceSide: SplitSide): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  if (getEffectivePrimarySide(state) !== sourceSide) return;

  const targetSide: SplitSide = sourceSide === "left" ? "right" : "left";
  const sourceViewer = getPdfViewerFromReader(
    getInternalReaderFromBrowser(getBrowserBySide(state, sourceSide)),
  );
  const targetViewer = getPdfViewerFromReader(
    getInternalReaderFromBrowser(getBrowserBySide(state, targetSide)),
  );

  const scale = sourceViewer?.currentScale;
  if (!Number.isFinite(scale) || !targetViewer) return;
  if (Math.abs(targetViewer.currentScale - scale) < 0.001) return;

  state.zoomingCount++;
  try {
    targetViewer.currentScale = scale;
  } catch (e) {
    Zotero.debug(`Split view: syncScaleFromSide error: ${e}`);
  }

  trackTimeout(
    state,
    () => {
      const s = splitViewStore.stateMap.get(tabID);
      if (s) {
        s.zoomingCount = Math.max(0, s.zoomingCount - 1);
        if (s.zoomingCount === 0) {
          initSyncState(tabID);
        }
        scheduleReconcile(tabID, sourceSide);
      }
    },
    150,
  );
}

export function detachPdfJsEventListenersForSide(
  state: SplitTabState,
  side: SplitSide,
): void {
  const remaining: SplitTabState["pdfJsBusListeners"] = [];
  for (const record of state.pdfJsBusListeners) {
    if (record.side !== side) {
      remaining.push(record);
      continue;
    }
    try {
      record.bus.off("scalechange", record.scaleHandler);
      record.bus.off("pagechange", record.pageHandler);
    } catch {
      // Viewer may already be gone
    }
  }
  state.pdfJsBusListeners = remaining;
  const sides = new Set(state.pdfJsBusListeners.map((r) => r.side));
  state.pdfJsBusActive = sides.has("left") && sides.has("right");
}

export function setupPdfJsEventListeners(
  tabID: string,
  browser: XULBrowserElement,
  side: SplitSide,
): boolean {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return true;
  if (!isBrowserAlive(browser)) return true;
  try {
    const internalReader = getInternalReaderFromBrowser(browser);
    const primaryView = internalReader?._primaryView;
    const iframeWin =
      primaryView?._iframeWindow || primaryView?._iframe?.contentWindow;
    const wrappedWin = iframeWin
      ? (iframeWin as any).wrappedJSObject || iframeWin
      : null;
    const bus = wrappedWin?.PDFViewerApplication?.eventBus;
    if (!bus || typeof bus.on !== "function") return false;

    const scaleHandler = () => {
      const s = splitViewStore.stateMap.get(tabID);
      if (!s || s.isCleaningUp) return;
      syncScaleFromSide(tabID, side);
    };
    const pageHandler = () => {
      const s = splitViewStore.stateMap.get(tabID);
      if (!s || s.isCleaningUp) return;
      handlePrimaryPageChange(tabID, side);
    };
    detachPdfJsEventListenersForSide(state, side);
    bus.on("scalechange", scaleHandler);
    bus.on("pagechange", pageHandler);
    state.pdfJsBusListeners.push({ bus, side, scaleHandler, pageHandler });
    const sides = new Set(state.pdfJsBusListeners.map((r) => r.side));
    state.pdfJsBusActive = sides.has("left") && sides.has("right");
    return true;
  } catch {
    return false;
  }
}

export function setupZoomSyncForBrowser(
  tabID: string,
  browser: XULBrowserElement,
  side: SplitSide,
  attempt = 0,
): void {
  if (setupPdfJsEventListeners(tabID, browser, side)) return;

  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  if (attempt < 10) {
    trackTimeout(
      state,
      () => {
        const s = splitViewStore.stateMap.get(tabID);
        if (!s || s.isCleaningUp) return;
        setupZoomSyncForBrowser(tabID, browser, side, attempt + 1);
      },
      300,
    );
    return;
  }
  setupZoomButtonListeners(tabID, browser, side);
}

function zoomActionForBrowser(
  browser: XULBrowserElement,
  action: "zoomIn" | "zoomOut" | "zoomReset",
): void {
  if (!isBrowserAlive(browser)) return;
  try {
    const internalReader = getInternalReaderFromBrowser(browser);
    if (internalReader && typeof internalReader[action] === "function") {
      internalReader[action]();
    }
  } catch (e) {
    Zotero.debug(`Split view: ${action} error: ${e}`);
  }
}

function setupZoomButtonListeners(
  tabID: string,
  browser: XULBrowserElement,
  side: SplitSide,
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return;

  try {
    const win = browser.contentWindow;
    if (!win) return;

    const wrappedWin = (win as any).wrappedJSObject || win;
    const doc = wrappedWin.document;
    if (!doc) return;

    const findButton = (type: "in" | "out" | "reset"): Element | null => {
      const selectors =
        type === "in"
          ? [
              '[data-l10n-id="pdfjs-zoom-in-button"]',
              "#zoomIn",
              ".zoomIn",
              'button[class*="zoomIn"]',
              'button[class*="zoom-in"]',
              '[title*="Zoom In"]',
              '[aria-label*="Zoom In"]',
            ]
          : type === "out"
            ? [
                '[data-l10n-id="pdfjs-zoom-out-button"]',
                "#zoomOut",
                ".zoomOut",
                'button[class*="zoomOut"]',
                'button[class*="zoom-out"]',
                '[title*="Zoom Out"]',
                '[aria-label*="Zoom Out"]',
              ]
            : [
                "#zoomAuto",
                ".zoomAuto",
                'button[class*="zoomAuto"]',
                'button[class*="zoom-auto"]',
                '[title*="Zoom Reset"]',
                '[title*="Reset Zoom"]',
              ];

      for (const selector of selectors) {
        try {
          const btn = doc.querySelector(selector);
          if (btn) return btn;
        } catch {
          // skip
        }
      }
      return null;
    };

    const isLeft = side === "left";
    const bindings: Array<[Element | null, "in" | "out" | "reset"]> = [
      [findButton("in"), "in"],
      [findButton("out"), "out"],
      [findButton("reset"), "reset"],
    ];

    for (const [btn, dir] of bindings) {
      if (!btn) continue;
      trackEventListener(
        state,
        btn,
        "click",
        (() => handleZoomButtonClick(tabID, isLeft, dir)) as EventListener,
        true,
        side,
      );
    }
  } catch {
    // Ignore errors
  }
}

function handleZoomButtonClick(
  tabID: string,
  isLeft: boolean,
  direction: "in" | "out" | "reset",
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  if (state.pdfJsBusActive) return;
  const primarySide = getEffectivePrimarySide(state);
  if (!primarySide) return;

  const isPrimary =
    (isLeft && primarySide === "left") || (!isLeft && primarySide === "right");
  if (!isPrimary || state.ctrlPressed) return;

  const secondaryBrowser =
    primarySide === "left" ? state.rightBrowser : state.leftBrowser;

  state.zoomingCount++;
  const action =
    direction === "in"
      ? "zoomIn"
      : direction === "out"
        ? "zoomOut"
        : "zoomReset";
  zoomActionForBrowser(secondaryBrowser, action);

  trackTimeout(
    state,
    () => {
      const s = splitViewStore.stateMap.get(tabID);
      if (s) {
        s.zoomingCount = Math.max(0, s.zoomingCount - 1);
        if (s.zoomingCount === 0) {
          initSyncState(tabID);
        }
        scheduleReconcile(tabID, primarySide);
      }
    },
    150,
  );
}

export function setupCtrlKeyListener(
  tabID: string,
  browser: XULBrowserElement,
  side?: SplitSide,
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return;

  const resolvedSide: SplitSide =
    side ?? (state.leftBrowser === browser ? "left" : "right");

  try {
    const internalReader = getInternalReaderFromBrowser(browser);
    const primaryView = internalReader?._primaryView;
    const iframe = primaryView?._iframe;
    const iframeWin = iframe?.contentWindow;
    if (!iframeWin) return;

    const wrappedWin = (iframeWin as any).wrappedJSObject || iframeWin;
    const doc = wrappedWin.document;
    if (!doc) return;

    const readerWin = browser.contentWindow;
    const wrappedReaderWin = readerWin
      ? (readerWin as any).wrappedJSObject || readerWin
      : null;

    const keydownHandler = (e: KeyboardEvent) => {
      const s = splitViewStore.stateMap.get(tabID);
      if (!s) return;
      if (e.key === "Control") {
        s.ctrlPressed = true;
      }
    };
    trackEventListener(
      state,
      doc,
      "keydown",
      keydownHandler as EventListener,
      true,
      resolvedSide,
    );
    if (wrappedReaderWin?.document) {
      trackEventListener(
        state,
        wrappedReaderWin.document,
        "keydown",
        keydownHandler as EventListener,
        true,
        resolvedSide,
      );
    }

    const keyupHandler = (e: KeyboardEvent) => {
      const s = splitViewStore.stateMap.get(tabID);
      if (e.key === "Control" && s) {
        s.ctrlPressed = false;
      }
    };
    trackEventListener(
      state,
      doc,
      "keyup",
      keyupHandler as EventListener,
      undefined,
      resolvedSide,
    );
    if (wrappedReaderWin?.document) {
      trackEventListener(
        state,
        wrappedReaderWin.document,
        "keyup",
        keyupHandler as EventListener,
        undefined,
        resolvedSide,
      );
    }

    const blurHandler = () => {
      const s = splitViewStore.stateMap.get(tabID);
      if (s) {
        s.ctrlPressed = false;
      }
    };
    trackEventListener(
      state,
      wrappedWin,
      "blur",
      blurHandler as EventListener,
      undefined,
      resolvedSide,
    );

    const wheelHandler = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      const s = splitViewStore.stateMap.get(tabID);
      if (!s || s.isCleaningUp || s.wheelZoomSyncPending) return;
      s.wheelZoomSyncPending = true;
      s.lastGestureSide = resolvedSide;
      s.ctrlPressed = false;
      const mainWin = getTabWindow(s);
      mainWin.requestAnimationFrame(() => {
        const settled = splitViewStore.stateMap.get(tabID);
        if (!settled || settled.isCleaningUp) return;
        settled.wheelZoomSyncPending = false;
        syncScaleFromSide(tabID, resolvedSide);
        scheduleReconcile(tabID, resolvedSide);
      });
    };
    trackEventListener(
      state,
      wrappedWin,
      "wheel",
      wheelHandler as EventListener,
      { capture: true, passive: true },
      resolvedSide,
    );
  } catch {
    // Ignore errors
  }
}

export function setupResizeListener(tabID: string, win: Window): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return;

  const resizeHandler = () => {
    const s = splitViewStore.stateMap.get(tabID);
    if (!s) return;

    s.syncPaused = true;
    if (s.resizeTimerId !== null) {
      win.clearTimeout(s.resizeTimerId);
    }

    s.resizeTimerId = win.setTimeout(() => {
      const s2 = splitViewStore.stateMap.get(tabID);
      if (s2) {
        initSyncState(tabID);
        s2.syncPaused = false;
        s2.resizeTimerId = null;
        scheduleReconcile(tabID);
      }
    }, 200);
  };

  trackEventListener(state, win, "resize", resizeHandler as EventListener);
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return !!(el as HTMLElement).isContentEditable;
}

export function setupMainWindowKeyboardListener(
  tabID: string,
  win: Window,
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return;

  const keydownHandler = (e: KeyboardEvent) => {
    const s = splitViewStore.stateMap.get(tabID);
    if (!s || s.isCleaningUp) return;

    // 1. Plugin shortcuts (Alt+Shift+S / X / M / A) on the active split tab
    if (
      splitViewStore.shortcutsEnabledCache &&
      e.altKey &&
      e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !isEditableTarget(e.target)
    ) {
      const selectedTabID = (win as any).Zotero_Tabs?.selectedID;
      if (selectedTabID === tabID) {
        if (e.code === "KeyS") {
          e.preventDefault();
          e.stopPropagation();
          toggleSync(tabID);
          return;
        }
        if (e.code === "KeyX") {
          e.preventDefault();
          e.stopPropagation();
          void splitViewHooks.swapPDFs(tabID);
          return;
        }
        if (e.code === "KeyM") {
          e.preventDefault();
          e.stopPropagation();
          toggleTabSyncMode(tabID);
          return;
        }
        if (e.code === "KeyA") {
          e.preventDefault();
          e.stopPropagation();
          alignCurrentPagesAsOffset(tabID);
          return;
        }
      }
    }

    // 2. Legacy Ctrl/Cmd+=/− fallback when PDF.js eventBus is unavailable
    if (s.pdfJsBusActive) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;

    const isZoomIn =
      e.key === "+" ||
      e.key === "=" ||
      e.code === "Equal" ||
      e.code === "NumpadAdd";
    const isZoomOut =
      e.key === "-" ||
      e.key === "_" ||
      e.code === "Minus" ||
      e.code === "NumpadSubtract";
    if (!isZoomIn && !isZoomOut) return;

    const activeElement = win.document.activeElement;
    const leftBrowserFocused =
      s.leftBrowser.contains(activeElement) || s.leftBrowser === activeElement;
    const rightBrowserFocused =
      s.rightBrowser.contains(activeElement) ||
      s.rightBrowser === activeElement;

    const isLeft = leftBrowserFocused
      ? true
      : rightBrowserFocused
        ? false
        : s.activeSide === "left";

    const primarySide = getEffectivePrimarySide(s);
    if (!primarySide) return;
    const isPrimary =
      (isLeft && primarySide === "left") ||
      (!isLeft && primarySide === "right");
    if (!isPrimary) return;

    const secondaryBrowser =
      primarySide === "left" ? s.rightBrowser : s.leftBrowser;
    s.lastGestureSide = primarySide;
    s.zoomingCount++;
    zoomActionForBrowser(secondaryBrowser, isZoomIn ? "zoomIn" : "zoomOut");
    trackTimeout(
      s,
      () => {
        const s2 = splitViewStore.stateMap.get(tabID);
        if (s2) {
          s2.zoomingCount = Math.max(0, s2.zoomingCount - 1);
          if (s2.zoomingCount === 0) {
            initSyncState(tabID);
          }
          scheduleReconcile(tabID, primarySide);
        }
      },
      150,
    );
  };

  trackEventListener(
    state,
    win,
    "keydown",
    keydownHandler as EventListener,
    true,
  );
}
