import { registerNotifier, registerPreferencePane } from "./modules/register";
import { SplitViewFactory } from "./modules/splitView";
import { initLocale } from "./utils/locale";
import { registerPrefsScripts } from "./modules/preferenceScript";

async function onStartup() {
  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);

  initLocale();

  SplitViewFactory.registerContextMenu();
  SplitViewFactory.registerSessionRestore();
  SplitViewFactory.registerPrefObservers();
  SplitViewFactory.registerSplitTabTitleItemNotifier();
  SplitViewFactory.registerPromptCommands();

  registerPreferencePane();

  registerNotifier();

  await Promise.all(
    Zotero.getMainWindows().map((win) => onMainWindowLoad(win)),
  );

  // Mark initialized as true to confirm plugin loading status
  // outside of the plugin (e.g. scaffold testing process)
  addon.data.initialized = true;
}

async function onMainWindowLoad(win: _ZoteroTypes.MainWindow): Promise<void> {
  SplitViewFactory.onMainWindowLoad(win);
}

async function onMainWindowUnload(win: Window): Promise<void> {
  // Clean up only split views and tab hooks owned by this main window,
  // keeping global observers/commands alive for future windows.
  SplitViewFactory.onMainWindowUnload(win);
}

function onShutdown(): void {
  SplitViewFactory.unregisterAll();
  ztoolkit.unregisterAll();
  addon.data.dialog?.window?.close();
  // Remove addon object
  addon.data.alive = false;
  // @ts-expect-error - Plugin instance is not typed
  delete Zotero[addon.data.config.addonInstance];
}

/**
 * Dispatcher for Notify events.
 *
 * Only a debug trace today: split view registers its own item notifier
 * (`SplitViewFactory.registerSplitTabTitleItemNotifier`), so this hook stays
 * as the general-purpose entry point for future Zotero notifier events.
 * Logging is limited to non-production builds because Zotero fires notifier
 * events for every tab / item / file change, including background sync.
 */
async function onNotify(
  event: string,
  type: string,
  ids: Array<string | number>,
  extraData: { [key: string]: any },
) {
  if (addon.data.env !== "production") {
    ztoolkit.log("notify", event, type, ids, extraData);
  }
}

/**
 * Dispatcher for Preference UI events.
 * @param type event type
 * @param data event data
 */
async function onPrefsEvent(type: string, data: { [key: string]: any }) {
  switch (type) {
    case "load":
      registerPrefsScripts(data.window);
      break;
    default:
      return;
  }
}

// Hook targets the toolkit calls back into (keyboard manager, dialog helper).
// This addon registers no shortcuts and opens no toolkit dialogs, so they
// remain no-ops; keeping them preserves the documented hooks contract.
function onShortcuts(_type: string) {}
function onDialogEvents(_type: string) {}

// Add your hooks here. For element click, etc.
// Keep in mind hooks only do dispatch. Don't add code that does real jobs in hooks.
// Otherwise the code would be hard to read and maintain.

export default {
  onStartup,
  onShutdown,
  onMainWindowLoad,
  onMainWindowUnload,
  onNotify,
  onPrefsEvent,
  onShortcuts,
  onDialogEvents,
};
