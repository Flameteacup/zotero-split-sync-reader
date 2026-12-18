import { assert } from "chai";
import { config } from "../package.json";

/**
 * The plugin ships a trimmed toolkit (`src/utils/ztoolkit.ts`) instead of the
 * full `ZoteroToolkit`, and its lifecycle registrations live in
 * `src/modules/register.ts`. Both are size-driven refactors, so this test pins
 * down every surface the split view actually calls at runtime.
 */
describe("toolkit surface", function () {
  function getToolkit() {
    return (Zotero as any)[config.addonInstance].data.ztoolkit;
  }

  it("provides the tools the split view uses", function () {
    const toolkit = getToolkit();
    assert.isFunction(toolkit.UI.createElement, "UI.createElement");
    assert.isFunction(toolkit.Prompt.register, "Prompt.register");
    assert.isFunction(toolkit.Prompt.unregister, "Prompt.unregister");
    assert.isFunction(toolkit.getGlobal, "getGlobal");
    assert.isFunction(toolkit.log, "log");
    assert.isFunction(toolkit.unregisterAll, "unregisterAll");
  });

  it("keeps the wrapped ProgressWindow constructor", function () {
    const toolkit = getToolkit();
    assert.isFunction(toolkit.ProgressWindow, "ProgressWindow");
    assert.isFunction(
      toolkit.ProgressWindow.setIconURI,
      "ProgressWindow.setIconURI",
    );
    const popup = new toolkit.ProgressWindow("surface check");
    assert.isFunction(popup.createLine, "createLine");
    assert.isFunction(popup.changeHeadline, "changeHeadline");
  });

  it("drops the tools this plugin never registers", function () {
    const toolkit = getToolkit();
    for (const unused of [
      "Reader",
      "ExtraField",
      "FieldHooks",
      "Keyboard",
      "Menu",
      "Clipboard",
      "FilePicker",
      "Patch",
      "VirtualizedTable",
      "Dialog",
      "LargePrefObject",
      "Guide",
    ]) {
      assert.notProperty(toolkit, unused);
    }
  });

  it("registers the preferences pane", function () {
    const panes = Zotero.PreferencePanes.pluginPanes as any[];
    assert.isArray(panes, "Zotero.PreferencePanes.pluginPanes");
    assert(
      panes.some((pane) => pane.pluginID === config.addonID),
      `preference pane for ${config.addonID} is registered`,
    );
  });
});
