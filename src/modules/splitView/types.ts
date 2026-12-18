export type SplitSide = "left" | "right";
export type SyncMode = "scroll" | "page";
export type SyncButtonRole = "primary" | "secondary" | "off";

export interface TrackedEventListener {
  target: EventTarget;
  type: string;
  listener: EventListener;
  options?: boolean | AddEventListenerOptions;
  side?: SplitSide;
}

export interface ToolbarCloseObserver {
  side: SplitSide;
  observer: MutationObserver;
}

export interface PdfJsBusListenerRecord {
  bus: any;
  side: SplitSide;
  scaleHandler: () => void;
  pageHandler: () => void;
}

export interface SplitTabState {
  tabID: string;
  container: XUL.Box;
  leftBrowser: XULBrowserElement;
  rightBrowser: XULBrowserElement;
  leftPopupset: XULElement;
  rightPopupset: XULElement;
  leftItemID: number;
  rightItemID: number;
  leftParentItemID: number;
  rightParentItemID: number;
  primarySide: SplitSide | null;
  lastPrimarySide: SplitSide;
  activeSide: SplitSide;
  readAloudSide: SplitSide | null;
  readAloudStatuses: {
    left: any | null;
    right: any | null;
  };
  scrollHandler: (() => void) | null;
  scrollHandlerBrowser: XULBrowserElement | null;
  syncPaused: boolean;
  sidebarToggleTimers: number[];
  ctrlPressed: boolean;
  zoomingCount: number;
  // Resource tracking for proper cleanup
  eventListeners: TrackedEventListener[];
  timeoutIds: number[];
  toolbarCloseObservers: ToolbarCloseObserver[];
  // Cached viewer containers to avoid repeated DOM queries
  leftViewerContainer: Element | null;
  rightViewerContainer: Element | null;
  // Split ratio for proportional resizing (0-1, left side proportion)
  splitRatio: number;
  // Track view states for saving to disk
  leftViewState: any;
  rightViewState: any;
  // Original tab title before enabling split view (for future extensions)
  originalTitle?: string;
  // Track if cleanup is in progress to avoid dead object errors
  isCleaningUp: boolean;
  // Same PDF split view specific fields
  isSamePDF: boolean;
  isSyncingSelection: boolean;
  annotationItemIDs: number[];
  // requestAnimationFrame pending flag for scroll sync batching
  scrollSyncRAFPending: boolean;
  // Last scroll sync timestamp for throttling (ms)
  lastScrollSyncTime: number;
  // requestAnimationFrame pending flag for wheel-zoom scale sync
  wheelZoomSyncPending: boolean;
  // Resize debounce timer ID for cleanup
  resizeTimerId: number | null;
  // Post-action self-check: id of the pending settle timer, or null
  reconcileTimerId: number | null;
  // Wall-clock ms at which the pending self-check should run
  reconcileDueAt: number;
  // PDF.js eventBus listeners, one record per pane (scalechange/pagechange).
  pdfJsBusListeners: PdfJsBusListenerRecord[];
  pdfJsBusActive: boolean;
  // Page-locked sync: coalescing flag for pagechange events
  pageSyncRAFPending: boolean;
  // Per-tab sync mode and page offset overrides (null = inherit global pref)
  syncModeOverride: SyncMode | null;
  pageSyncOffsetOverride: number | null;
  // Side of the most recent user gesture.
  lastGestureSide: SplitSide | null;
  // Wall-clock ms of the last sync-written scroll
  lastProgrammaticScrollAt: number;
  // Passive gesture recorder on the secondary viewer container
  secondaryGestureHandler: (() => void) | null;
  gestureHandlerBrowser: XULBrowserElement | null;
  // Main window cached per tab
  mainWindow: Window | null;
  // Context pane collapsed attribute observer
  contextPaneObserver?: MutationObserver | null;
  // Full-screen overlay during resizer drag
  dragOverlay?: HTMLElement | null;
}

export interface SeparateViewTarget {
  itemID: number;
  tabID: string | null;
  viewState: any;
  side: SplitSide;
}

export interface TabShowInLibraryEntry {
  context: {
    tabID: string;
    openedAt: number;
    popup?: Element;
  } | null;
  handlers: {
    contextmenu: EventListener;
    popupshowing: EventListener;
    popuphidden: EventListener;
  };
}
