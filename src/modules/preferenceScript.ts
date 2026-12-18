import { config } from "../../package.json";
import { SplitViewFactory } from "./splitView";
import { getPref, setPref } from "../utils/prefs";
import type { SplitTabsTitleMode } from "../utils/splitTabTitle";

function isSplitTabsTitleMode(value: string): value is SplitTabsTitleMode {
  return (
    value === "titleCreatorYear" ||
    value === "creatorYearTitle" ||
    value === "attachmentTitle" ||
    value === "filename"
  );
}

function isSyncMode(value: string): value is "scroll" | "page" {
  return value === "scroll" || value === "page";
}

function syncSyncModeMenulist(doc: Document, mode: "scroll" | "page") {
  const menulist = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-sync-mode`,
  ) as
    | (Element & {
        value: string;
        selectedItem?: Element | null;
        setAttribute(name: string, value: string): void;
      })
    | null;
  if (!menulist) return;

  menulist.value = mode;
  const selectedItem = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-sync-mode menuitem[value="${mode}"]`,
  ) as Element | null;
  if (selectedItem) {
    menulist.selectedItem = selectedItem;
    const label = selectedItem.getAttribute("label");
    if (label) {
      menulist.setAttribute("label", label);
    }
  }
}

function syncSplitTabsTitleMenulist(doc: Document, mode: SplitTabsTitleMode) {
  const menulist = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-split-tabs-title`,
  ) as
    | (Element & {
        value: string;
        selectedItem?: Element | null;
        setAttribute(name: string, value: string): void;
      })
    | null;
  if (!menulist) return;

  menulist.value = mode;
  const selectedItem = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-split-tabs-title menuitem[value="${mode}"]`,
  ) as Element | null;
  if (selectedItem) {
    menulist.selectedItem = selectedItem;
    const label = selectedItem.getAttribute("label");
    if (label) {
      menulist.setAttribute("label", label);
    }
  }
}

export async function registerPrefsScripts(_window: Window) {
  // This function is called when the prefs window is opened
  // See addon/content/preferences.xhtml onpaneload
  if (!addon.data.prefs) {
    addon.data.prefs = {
      window: _window,
    };
  } else {
    addon.data.prefs.window = _window;
  }
  updatePrefsUI();
  bindPrefEvents();
}

function updatePrefsUI() {
  if (!addon.data.prefs?.window) return;
  const doc = addon.data.prefs.window.document;

  const mode = getPref("splitTabsTitle");
  syncSplitTabsTitleMenulist(
    doc,
    isSplitTabsTitleMode(mode) ? mode : "filename",
  );

  // Sync mode menulist + page offset input
  const syncMode = getPref("syncMode");
  syncSyncModeMenulist(doc, isSyncMode(syncMode) ? syncMode : "scroll");
  const offsetInput = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-page-sync-offset`,
  ) as HTMLInputElement | null;
  if (offsetInput) {
    offsetInput.value = String(getPref("pageSyncOffset") ?? 0);
  }

  // Initialize color preview with current pref values
  updateColorPreview(doc);
}

function bindPrefEvents() {
  if (!addon.data.prefs?.window) return;
  const doc = addon.data.prefs.window.document;

  // Checkbox: Follow mouse focus to switch primary window
  const followFocusCheckbox = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-follow-focus`,
  ) as HTMLInputElement | null;
  followFocusCheckbox?.addEventListener("command", (e: Event) => {
    const target = e.target as HTMLInputElement;
    setPref("followFocusPrimary", target.checked);
  });

  // Checkbox: Self-check after each settled action
  const autoReconcileCheckbox = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-auto-reconcile`,
  ) as HTMLInputElement | null;
  autoReconcileCheckbox?.addEventListener("command", (e: Event) => {
    const target = e.target as HTMLInputElement;
    setPref("autoReconcile", target.checked);
  });

  const reconcileSettleInput = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-auto-reconcile-settle`,
  ) as HTMLInputElement | null;
  reconcileSettleInput?.addEventListener("change", () => {
    let val = parseInt(reconcileSettleInput.value, 10);
    if (isNaN(val)) val = 400;
    val = Math.max(100, Math.min(5000, val));
    reconcileSettleInput.value = String(val);
    setPref("autoReconcileSettleMs", val);
  });

  const splitTabsTitleMenulist = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-split-tabs-title`,
  ) as (Element & { value: SplitTabsTitleMode }) | null;
  splitTabsTitleMenulist?.addEventListener("command", (e: Event) => {
    const target = e.target as Element & { value: string };
    const mode = isSplitTabsTitleMode(target.value) ? target.value : "filename";
    setPref("splitTabsTitle", mode);
    syncSplitTabsTitleMenulist(doc, mode);
    SplitViewFactory.refreshOpenSplitViewTabTitles();
  });

  // Menulist: Scroll-position vs page-locked sync
  const syncModeMenulist = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-sync-mode`,
  ) as (Element & { value: string }) | null;
  syncModeMenulist?.addEventListener("command", (e: Event) => {
    const target = e.target as Element & { value: string };
    const mode = isSyncMode(target.value) ? target.value : "scroll";
    setPref("syncMode", mode);
    syncSyncModeMenulist(doc, mode);
  });

  // Number input: page offset for the page-locked sync mode
  const pageSyncOffsetInput = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-page-sync-offset`,
  ) as HTMLInputElement | null;
  pageSyncOffsetInput?.addEventListener("change", () => {
    let val = parseInt(pageSyncOffsetInput.value, 10);
    if (isNaN(val)) val = 0;
    val = Math.max(-999, Math.min(999, val));
    pageSyncOffsetInput.value = String(val);
    setPref("pageSyncOffset", val);
  });

  // Checkbox: Enable split-view keyboard shortcuts
  const enableShortcutsCheckbox = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-enable-shortcuts`,
  ) as HTMLInputElement | null;
  enableShortcutsCheckbox?.addEventListener("command", (e: Event) => {
    const target = e.target as HTMLInputElement;
    setPref("enableShortcuts", target.checked);
  });

  // RGB inputs: Primary scrollbar color
  const rInput = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-scrollbar-r`,
  ) as HTMLInputElement | null;
  const gInput = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-scrollbar-g`,
  ) as HTMLInputElement | null;
  const bInput = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-scrollbar-b`,
  ) as HTMLInputElement | null;

  const handleColorChange = (
    input: HTMLInputElement | null,
    prefKey: "primaryScrollbarR" | "primaryScrollbarG" | "primaryScrollbarB",
  ) => {
    if (!input) return;
    input.addEventListener("change", () => {
      let val = parseInt(input.value, 10);
      if (isNaN(val)) val = 0;
      // Clamp to 0-255
      val = Math.max(0, Math.min(255, val));
      input.value = String(val);
      setPref(prefKey, val);
      updateColorPreview(doc);
    });
  };

  handleColorChange(rInput, "primaryScrollbarR");
  handleColorChange(gInput, "primaryScrollbarG");
  handleColorChange(bInput, "primaryScrollbarB");
}

function updateColorPreview(doc: Document) {
  const r = getPref("primaryScrollbarR") ?? 255;
  const g = getPref("primaryScrollbarG") ?? 0;
  const b = getPref("primaryScrollbarB") ?? 0;

  const preview = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-color-preview`,
  ) as HTMLElement | null;
  if (preview) {
    preview.style.backgroundColor = `rgb(${r}, ${g}, ${b})`;
  }
}
