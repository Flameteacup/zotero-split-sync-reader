import { setDataTransferAnnotations } from "./splitView/bridge";
import {
  activateSide,
  convertToSamePDFSplitView,
  convertToSplitView,
  onMainWindowLoad,
  onMainWindowUnload,
  registerPrefObservers,
  registerSessionRestore,
  revertToSingleReader,
  swapPDFs,
  unregisterAll,
} from "./splitView/lifecycle";
import {
  refreshOpenSplitViewTabTitles,
  registerSplitTabTitleItemNotifier,
  registerTabLookup,
} from "./splitView/session";
import { splitViewStore } from "./splitView/state";
import {
  alignCurrentPagesAsOffset,
  alignSecondaryToPrimaryNow,
  applyAutoReconcileSettings,
  applySyncModeSettings,
  cancelReconcile,
  handlePrimaryPageChange,
  scheduleReconcile,
  setPrimarySide,
  setupPdfJsEventListeners,
  setupZoomSyncForBrowser,
  syncPagePositionNow,
  toggleSync,
  toggleTabSyncMode,
} from "./splitView/sync";
import type { SplitSide, SyncButtonRole, SyncMode } from "./splitView/types";
import {
  getSyncToggleTooltip,
  registerContextMenu,
  registerPromptCommands,
  updateToolbarSyncButtons,
} from "./splitView/ui";

/**
 * Thin facade preserving the `SplitViewFactory` surface for `hooks.ts`,
 * `preferenceScript.ts`, and the test suite while delegating to the focused
 * submodules under `src/modules/splitView/`.
 */
export class SplitViewFactory {
  static get stateMap() {
    return splitViewStore.stateMap;
  }

  static get syncModeCache(): SyncMode {
    return splitViewStore.syncModeCache;
  }
  static set syncModeCache(value: SyncMode) {
    splitViewStore.syncModeCache = value;
  }

  static get pageSyncOffsetCache(): number {
    return splitViewStore.pageSyncOffsetCache;
  }
  static set pageSyncOffsetCache(value: number) {
    splitViewStore.pageSyncOffsetCache = value;
  }

  static registerContextMenu = registerContextMenu;
  static registerSessionRestore = registerSessionRestore;
  static registerTabLookup = registerTabLookup;
  static registerPrefObservers = registerPrefObservers;
  static registerSplitTabTitleItemNotifier = registerSplitTabTitleItemNotifier;
  static registerPromptCommands = registerPromptCommands;
  static onMainWindowLoad = onMainWindowLoad;
  static onMainWindowUnload = onMainWindowUnload;
  static unregisterAll = unregisterAll;

  static refreshOpenSplitViewTabTitles = refreshOpenSplitViewTabTitles;
  static applyAutoReconcileSettings = applyAutoReconcileSettings;
  static applySyncModeSettings = applySyncModeSettings;

  // Methods accessed by tests and internal callers
  static setDataTransferAnnotations = setDataTransferAnnotations;
  static setupZoomSyncForBrowser = setupZoomSyncForBrowser;
  static setupPdfJsEventListeners = setupPdfJsEventListeners;
  static handlePrimaryPageChange = handlePrimaryPageChange;
  static syncPagePositionNow = syncPagePositionNow;
  static scheduleReconcile(tabID: string, gestureSide?: SplitSide): void {
    scheduleReconcile(tabID, gestureSide);
  }
  static toggleSync = toggleSync;
  static toggleTabSyncMode = toggleTabSyncMode;
  static alignCurrentPagesAsOffset = alignCurrentPagesAsOffset;
  static alignSecondaryToPrimaryNow = alignSecondaryToPrimaryNow;
  static updateToolbarSyncButtons = updateToolbarSyncButtons;
  static getSyncToggleTooltip(stateOrSynced: boolean | SyncButtonRole): string {
    return getSyncToggleTooltip(stateOrSynced);
  }
  static activateSide = activateSide;
  static setPrimarySide = setPrimarySide;
  static cancelReconcile = cancelReconcile;
  static convertToSplitView = convertToSplitView;
  static convertToSamePDFSplitView = convertToSamePDFSplitView;
  static swapPDFs = swapPDFs;
  static revertToSingleReader = revertToSingleReader;
}
