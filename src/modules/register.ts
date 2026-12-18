import { getString } from "../utils/locale";

/**
 * Register the addon pane inside Zotero's native preferences window.
 *
 * Extracted from the upstream plugin template's `examples.ts`, which also
 * carried a set of demo registrations (shortcuts, extra columns, item-pane
 * sections, prompt commands, dialogs) that this addon never calls.
 */
export function registerPreferencePane() {
  Zotero.PreferencePanes.register({
    pluginID: addon.data.config.addonID,
    src: rootURI + "content/preferences.xhtml",
    label: getString("prefs-title"),
    image: `chrome://${addon.data.config.addonRef}/content/icons/svreader.svg`,
  });
}

function unregisterNotifier(notifierID: string) {
  Zotero.Notifier.unregisterObserver(notifierID);
}

/**
 * Forward Zotero notifier events (tab / item / file) to `addon.hooks.onNotify`
 * and make sure the observer is released when the addon shuts down.
 */
export function registerNotifier() {
  const callback = {
    notify: async (
      event: string,
      type: string,
      ids: number[] | string[],
      extraData: { [key: string]: any },
    ) => {
      if (!addon?.data.alive) {
        unregisterNotifier(notifierID);
        return;
      }
      addon.hooks.onNotify(event, type, ids, extraData);
    },
  };

  // Register the callback in Zotero as an item observer
  const notifierID = Zotero.Notifier.registerObserver(callback, [
    "tab",
    "item",
    "file",
  ]);

  Zotero.Plugins.addObserver({
    shutdown: ({ id }) => {
      if (id === addon.data.config.addonID) unregisterNotifier(notifierID);
    },
  });
}
