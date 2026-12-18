import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import { getPref } from "../../utils/prefs";
import { updateTabDataForSession, waitForReaderReady } from "./session";
import {
  getEffectivePrimarySide,
  getInternalReaderFromBrowser,
  getReaderSide,
  getTabPageOffset,
  getTabSyncMode,
  isBrowserAlive,
  SPLIT_VIEW_PROMPT_COMMAND_ID,
  splitViewHooks,
  splitViewStore,
  trackEventListener,
  trackTimeout,
} from "./state";
import {
  alignCurrentPagesAsOffset,
  initSyncState,
  scheduleReconcile,
  setPrimarySide,
  syncPositionAndScale,
  toggleSync,
  toggleTabSyncMode,
} from "./sync";
import type {
  SplitSide,
  SplitTabState,
  SyncButtonRole,
  SyncMode,
} from "./types";

// =========================================================================
// Icons & Localized Labels
// =========================================================================

export function getIconURI(name: string): string {
  return `chrome://${addon.data.config.addonRef}/content/icons/${name}`;
}

export function setMenuItemIcon(menuitem: Element, iconURI: string): void {
  menuitem.classList.add("menuitem-iconic");
  menuitem.setAttribute("image", iconURI);
  menuitem.setAttribute(
    "style",
    `-moz-context-properties: fill; fill: currentColor; list-style-image: url("${iconURI}");`,
  );
}

export function getCloseViewMenuLabel(): string {
  return getString("splitview-close-menu-label");
}

export function getSyncToggleTooltip(
  stateOrSynced: boolean | SyncButtonRole,
): string {
  const role: SyncButtonRole =
    typeof stateOrSynced === "boolean"
      ? stateOrSynced
        ? ("on" as unknown as SyncButtonRole)
        : "off"
      : stateOrSynced;
  return getString("splitview-sync-toggle", {
    args: { state: role },
  });
}

export function getSyncModeButtonLabel(mode: SyncMode, offset: number): string {
  if (mode === "scroll") return "S";
  if (offset === 0) return "P";
  return offset > 0 ? `P+${offset}` : `P${offset}`;
}

export function getSyncModeButtonTooltip(
  mode: SyncMode,
  offset: number,
): string {
  const signedOffset = offset >= 0 ? `+${offset}` : `${offset}`;
  return getString("splitview-sync-mode-tooltip", {
    args: { mode, offset: signedOffset },
  });
}

export function getToggleSyncModeMenuLabel(mode: SyncMode): string {
  return mode === "page"
    ? getString("splitview-switch-to-scroll-mode")
    : getString("splitview-switch-to-page-mode");
}

export function getAlignPageOffsetMenuLabel(): string {
  return getString("splitview-align-page-offset");
}

export function getOpenAnotherPDFMenuLabel(): string {
  return getString("splitview-open-another");
}

export function getSyncPositionMenuLabel(
  currentSide: SplitSide | null,
): string {
  if (!currentSide) {
    return getString("splitview-sync-position");
  }
  return getString("splitview-sync-position", {
    args: {
      side: currentSide === "left" ? "right" : "left",
    },
  });
}

export function getSetPrimaryMenuLabel(
  state: "current" | "other" | "none",
): string {
  return getString("splitview-set-primary", {
    args: { state },
  });
}

export function getPrimaryMenuConfig(
  state: SplitTabState,
  side: SplitSide | null,
): {
  menuState: "current" | "other" | "none";
  disabled: boolean;
  isCurrentPrimary: boolean;
  targetPrimarySide: SplitSide | null;
} {
  const primarySide = getEffectivePrimarySide(state);
  const isCurrentPrimary = !!side && primarySide === side;
  const hasPrimary = !!primarySide;
  const menuState = !hasPrimary
    ? "none"
    : isCurrentPrimary
      ? "current"
      : "other";

  return {
    menuState,
    disabled: false,
    isCurrentPrimary,
    targetPrimarySide: menuState === "current" ? null : side,
  };
}

export function refreshPrimaryMenuItemElement(
  menuitem: Element,
  tabID: string,
  side: SplitSide | null,
) {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return null;

  const menuConfig = getPrimaryMenuConfig(state, side);
  menuitem.setAttribute("label", getSetPrimaryMenuLabel(menuConfig.menuState));
  if (menuConfig.disabled) {
    menuitem.setAttribute("disabled", "true");
  } else {
    menuitem.removeAttribute("disabled");
  }
  setMenuItemIcon(
    menuitem,
    getIconURI(
      menuConfig.isCurrentPrimary
        ? "primary_window_24dp.svg"
        : "standby_24dp.svg",
    ),
  );
  return menuConfig;
}

// =========================================================================
// Toolbar Sync / Mode / Close Buttons
// =========================================================================

function getSyncToggleIconSVG(isSynced: boolean): string {
  if (isSynced) {
    return `
      <svg class="split-view-sync-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M6.8 9.2L9.2 6.8M5.8 10.6L4.6 11.8a2.2 2.2 0 1 1-3.1-3.1l1.7-1.7a2.2 2.2 0 0 1 3.1 0M10.2 5.4l1.2-1.2a2.2 2.2 0 1 1 3.1 3.1l-1.7 1.7a2.2 2.2 0 0 1-3.1 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path>
      </svg>
    `;
  }
  return `
    <svg class="split-view-sync-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M5.8 10.6L4.6 11.8a2.2 2.2 0 1 1-3.1-3.1l1.7-1.7a2.2 2.2 0 0 1 2.6-.35M10.2 5.4l1.2-1.2a2.2 2.2 0 1 1 3.1 3.1l-1.7 1.7a2.2 2.2 0 0 1-2.6.35M2.5 2.5l11 11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path>
    </svg>
  `;
}

export function applySyncToggleButtonState(
  button: Element,
  roleOrSynced: boolean | SyncButtonRole,
): void {
  const role: SyncButtonRole =
    typeof roleOrSynced === "boolean"
      ? roleOrSynced
        ? "primary"
        : "off"
      : roleOrSynced;
  const isSynced = role !== "off";
  const prevVal = button.getAttribute("data-synced");
  const nextVal = isSynced ? "true" : "false";
  const tooltip = getSyncToggleTooltip(role);

  button.classList.toggle("is-synced", isSynced);
  button.classList.toggle("is-primary", role === "primary");
  button.classList.toggle("is-secondary", role === "secondary");
  button.setAttribute("aria-pressed", nextVal);
  button.setAttribute("data-synced", nextVal);
  button.setAttribute("data-sync-role", role);
  button.setAttribute("title", tooltip);
  button.setAttribute("aria-label", tooltip);

  if (prevVal !== nextVal || !button.firstElementChild) {
    button.innerHTML = getSyncToggleIconSVG(isSynced);
  }
}

export function applySyncModeButtonState(
  button: Element,
  mode: SyncMode,
  offset: number,
): void {
  const label = getSyncModeButtonLabel(mode, offset);
  const tooltip = getSyncModeButtonTooltip(mode, offset);

  button.classList.toggle("is-page-mode", mode === "page");
  button.setAttribute("data-sync-mode", mode);
  button.setAttribute("data-page-offset", String(offset));
  button.setAttribute("title", tooltip);
  button.setAttribute("aria-label", tooltip);
  if (button.textContent !== label) {
    button.textContent = label;
  }
}

function updateToolbarSyncButtonForBrowser(
  browser: XULBrowserElement,
  side: SplitSide,
  role: SyncButtonRole,
  mode: SyncMode,
  offset: number,
): void {
  if (!isBrowserAlive(browser)) return;
  try {
    const win = browser.contentWindow;
    if (!win) return;
    const wrappedWin = (win as any).wrappedJSObject || win;
    const doc = wrappedWin?.document as Document | undefined;
    const syncButton = doc?.getElementById(`split-view-sync-toggle-${side}`);
    if (syncButton) {
      applySyncToggleButtonState(syncButton, role);
    }
    const modeButton = doc?.getElementById(`split-view-mode-toggle-${side}`);
    if (modeButton) {
      applySyncModeButtonState(modeButton, mode, offset);
    }
  } catch {
    // Ignore unloaded browsers
  }
}

export function updateToolbarSyncButtons(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  const primarySide = getEffectivePrimarySide(state);
  const leftRole: SyncButtonRole =
    primarySide === null
      ? "off"
      : primarySide === "left"
        ? "primary"
        : "secondary";
  const rightRole: SyncButtonRole =
    primarySide === null
      ? "off"
      : primarySide === "right"
        ? "primary"
        : "secondary";
  const mode = getTabSyncMode(state);
  const offset = getTabPageOffset(state);

  updateToolbarSyncButtonForBrowser(
    state.leftBrowser,
    "left",
    leftRole,
    mode,
    offset,
  );
  updateToolbarSyncButtonForBrowser(
    state.rightBrowser,
    "right",
    rightRole,
    mode,
    offset,
  );
}

export function installToolbarCloseButton(
  tabID: string,
  browser: XULBrowserElement,
  side: SplitSide,
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp || !isBrowserAlive(browser)) return;

  try {
    state.toolbarCloseObservers = state.toolbarCloseObservers.filter(
      (entry) => {
        if (entry.side !== side) return true;
        try {
          entry.observer.disconnect();
        } catch {
          // Ignore observers from an already-unloaded browser
        }
        return false;
      },
    );

    const win = browser.contentWindow;
    if (!win) return;
    const wrappedWin = (win as any).wrappedJSObject || win;
    const doc = wrappedWin.document as Document | undefined;
    if (!doc) return;

    const syncButtonID = `split-view-sync-toggle-${side}`;
    const modeButtonID = `split-view-mode-toggle-${side}`;
    const buttonID = `split-view-close-${side}`;
    let observingToolbar = false;
    const observer = new win.MutationObserver(() => addButton());

    const addButton = () => {
      const currentState = splitViewStore.stateMap.get(tabID);
      if (!currentState || currentState.isCleaningUp) return;

      const existingSync = doc.getElementById(syncButtonID);
      const existingMode = doc.getElementById(modeButtonID);
      const existingClose = doc.getElementById(buttonID);
      if (
        existingSync?.isConnected &&
        existingMode?.isConnected &&
        existingClose?.isConnected
      ) {
        if (!observingToolbar && observer) {
          const toolbar = doc.querySelector(".toolbar");
          if (toolbar) {
            observer.disconnect();
            observer.observe(toolbar, { childList: true, subtree: true });
            observingToolbar = true;
          }
        }
        return;
      }

      const findButton = doc.querySelector(
        ".toolbar .end .toolbar-button.find",
      );
      if (!findButton?.parentNode) return;

      let syncButton = existingSync;
      if (!syncButton) {
        const createdSyncButton = doc.createElement("button");
        createdSyncButton.id = syncButtonID;
        createdSyncButton.className = "toolbar-button split-view-sync-button";
        createdSyncButton.setAttribute("type", "button");
        createdSyncButton.setAttribute("tabindex", "-1");

        createdSyncButton.addEventListener("mousedown", (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        createdSyncButton.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          toggleSync(tabID);
        });

        findButton.after(createdSyncButton);
        syncButton = createdSyncButton;
      }

      const primarySide = getEffectivePrimarySide(currentState);
      const role: SyncButtonRole =
        primarySide === null
          ? "off"
          : primarySide === side
            ? "primary"
            : "secondary";
      applySyncToggleButtonState(syncButton, role);

      let modeButton = existingMode;
      if (!modeButton) {
        const createdModeButton = doc.createElement("button");
        createdModeButton.id = modeButtonID;
        createdModeButton.className = "toolbar-button split-view-mode-button";
        createdModeButton.setAttribute("type", "button");
        createdModeButton.setAttribute("tabindex", "-1");

        createdModeButton.addEventListener("mousedown", (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        createdModeButton.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          if ((event as MouseEvent).shiftKey) {
            alignCurrentPagesAsOffset(tabID);
          } else {
            toggleTabSyncMode(tabID);
          }
        });

        syncButton.after(createdModeButton);
        modeButton = createdModeButton;
      }
      applySyncModeButtonState(
        modeButton,
        getTabSyncMode(currentState),
        getTabPageOffset(currentState),
      );

      if (!existingClose) {
        const button = doc.createElement("button");
        button.id = buttonID;
        button.className = "toolbar-button split-view-close-button";
        button.setAttribute("type", "button");
        button.setAttribute("tabindex", "-1");
        button.setAttribute("title", getCloseViewMenuLabel());
        button.setAttribute("aria-label", getCloseViewMenuLabel());

        button.innerHTML = `
          <svg class="split-view-close-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M11.2923 12L12 11.292L8.70711 7.99999L12 4.70796L11.2922 4L8.00011 7.29299L4.70798 4L4 4.70774L7.29311 7.99999L4 11.2922L4.70796 12L8.00011 8.70699L11.2923 12Z" fill="currentColor"></path>
          </svg>
        `;

        button.addEventListener("mousedown", (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          void splitViewHooks.revertToSingleReader(tabID, side);
        });

        modeButton.after(button);
      }

      if (!observingToolbar && observer) {
        const toolbar = doc.querySelector(".toolbar");
        if (toolbar) {
          observer.disconnect();
          observer.observe(toolbar, { childList: true, subtree: true });
          observingToolbar = true;
        }
      }
    };

    const injectStyle = () => {
      if (doc.getElementById("split-view-close-button-style")) return;
      const style = doc.createElement("style");
      style.id = "split-view-close-button-style";
      style.textContent = `
        .toolbar-button.split-view-sync-button {
          position: relative;
          flex: 0 0 28px;
          border-radius: 4px;
          color: var(--fill-secondary);
          opacity: 0.72;
          transition: background-color 120ms ease, color 120ms ease, opacity 120ms ease;
        }

        .toolbar-button.split-view-sync-button:hover {
          opacity: 1;
        }

        .toolbar-button.split-view-sync-button.is-synced {
          color: var(--accent-blue, #0a84ff);
          background: var(--material-toolbar-button-active, rgba(10, 132, 255, 0.16));
          opacity: 1;
        }

        .toolbar-button.split-view-sync-button.is-synced.is-secondary {
          background: transparent;
          box-shadow: inset 0 0 0 1px rgba(10, 132, 255, 0.35);
          opacity: 0.85;
        }

        .toolbar-button.split-view-sync-button.is-synced.is-primary::after {
          content: "";
          position: absolute;
          right: 3px;
          bottom: 3px;
          width: 5px;
          height: 5px;
          border-radius: 50%;
          background: var(--accent-blue, #0a84ff);
        }

        .toolbar-button.split-view-sync-button .split-view-sync-icon {
          width: 16px;
          height: 16px;
          display: block;
          pointer-events: none;
        }

        .toolbar-button.split-view-mode-button {
          flex: 0 0 auto;
          min-width: 28px;
          padding: 0 4px;
          border-radius: 4px;
          font-size: 11px;
          font-weight: 600;
          line-height: 20px;
          color: var(--fill-secondary);
          opacity: 0.82;
          transition: background-color 120ms ease, color 120ms ease, opacity 120ms ease;
        }

        .toolbar-button.split-view-mode-button:hover {
          opacity: 1;
        }

        .toolbar-button.split-view-mode-button.is-page-mode {
          color: var(--accent-blue, #0a84ff);
          background: var(--material-toolbar-button-active, rgba(10, 132, 255, 0.14));
          opacity: 1;
        }

        .toolbar-button.split-view-close-button {
          flex: 0 0 28px;
          color: var(--fill-secondary);
        }

        .toolbar-button.split-view-close-button .split-view-close-icon {
          width: 16px;
          height: 16px;
          display: block;
          pointer-events: none;
        }
      `;
      doc.head?.appendChild(style);
    };

    injectStyle();
    const initialToolbar = doc.querySelector(".toolbar");
    const observerTarget =
      initialToolbar || doc.getElementById("reader-ui") || doc.documentElement;
    observingToolbar = !!initialToolbar;
    if (observerTarget) {
      observer.observe(observerTarget, {
        childList: true,
        subtree: true,
      });
      state.toolbarCloseObservers.push({ side, observer });
    }
    addButton();
  } catch (e) {
    Zotero.debug(`Split view: installToolbarCloseButton failed: ${e}`);
  }
}

// =========================================================================
// Scrollbar CSS
// =========================================================================

export function injectScrollbarCSS(
  browser: XULBrowserElement,
  isPrimary: boolean,
): void {
  try {
    if (!browser || !browser.contentWindow) return;

    if (
      Components.utils.isDeadWrapper(browser) ||
      Components.utils.isDeadWrapper(browser.contentWindow)
    ) {
      return;
    }

    const internalReader = getInternalReaderFromBrowser(browser);
    if (!internalReader) return;

    const primaryView = internalReader._primaryView;
    if (!primaryView) return;

    const iframe = primaryView._iframe;
    if (!iframe || Components.utils.isDeadWrapper(iframe)) return;

    const iframeWin = iframe.contentWindow;
    if (!iframeWin || Components.utils.isDeadWrapper(iframeWin)) return;

    const wrappedWin = (iframeWin as any).wrappedJSObject || iframeWin;
    if (Components.utils.isDeadWrapper(wrappedWin)) return;

    const doc = wrappedWin.document;
    if (!doc || Components.utils.isDeadWrapper(doc)) return;

    const existingStyle = doc.getElementById("split-view-scrollbar-style");

    if (!isPrimary) {
      if (existingStyle && !Components.utils.isDeadWrapper(existingStyle)) {
        existingStyle.remove();
      }
      return;
    }

    const r = getPref("primaryScrollbarR") ?? 255;
    const g = getPref("primaryScrollbarG") ?? 0;
    const b = getPref("primaryScrollbarB") ?? 0;
    const cssContent = `
      #viewerContainer {
        scrollbar-color: rgba(${r}, ${g}, ${b}, 0.6) #f0f0f0 !important;
      }
    `;

    if (
      existingStyle &&
      !Components.utils.isDeadWrapper(existingStyle) &&
      existingStyle.textContent === cssContent
    ) {
      return;
    }

    if (existingStyle && !Components.utils.isDeadWrapper(existingStyle)) {
      existingStyle.remove();
    }

    const style = doc.createElement("style");
    style.id = "split-view-scrollbar-style";
    style.textContent = cssContent;

    if (doc.head && !Components.utils.isDeadWrapper(doc.head)) {
      doc.head.appendChild(style);
    } else if (
      doc.documentElement &&
      !Components.utils.isDeadWrapper(doc.documentElement)
    ) {
      doc.documentElement.appendChild(style);
    }
  } catch (e) {
    Zotero.debug(`Split view: injectScrollbarCSS error: ${e}`);
  }
}

export function updateScrollbarColors(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  const primarySide = getEffectivePrimarySide(state);

  try {
    injectScrollbarCSS(state.leftBrowser, primarySide === "left");
    injectScrollbarCSS(state.rightBrowser, primarySide === "right");
  } catch (e) {
    Zotero.debug(`Split view: updateScrollbarColors error: ${e}`);
  }
}

// =========================================================================
// Browser Layout & Resizer
// =========================================================================

export function createReaderBrowser(win: Window): XULBrowserElement {
  const browser = win.document.createXULElement("browser");
  browser.setAttribute("type", "content");
  browser.setAttribute("transparent", "true");
  browser.setAttribute("src", "resource://zotero/reader/reader.html");
  (browser as any).style.flex = "1 1 0";
  (browser as any).style.minWidth = "200px";
  (browser as any).style.maxWidth = "none";
  (browser as any).style.overflow = "hidden";
  (browser as any).style.boxSizing = "border-box";
  return browser;
}

export function updateBrowserFlex(
  leftBrowser: XULBrowserElement,
  rightBrowser: XULBrowserElement,
  splitRatio: number,
): void {
  const leftFlex = Math.round(splitRatio * 1000);
  const rightFlex = Math.round((1 - splitRatio) * 1000);
  (leftBrowser as any).style.flex = `${leftFlex} 1 0`;
  (rightBrowser as any).style.flex = `${rightFlex} 1 0`;
}

export function setupResizerDrag(
  tabID: string,
  resizer: XULElement | HTMLElement,
  leftBrowser: XULBrowserElement,
  rightBrowser: XULBrowserElement,
  mainHbox: XULElement,
  win: Window,
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return;

  let isDragging = false;
  let startRatio = 0;
  let overlay: HTMLElement | null = null;
  let rafPending = false;
  let onKeyDown: ((e: KeyboardEvent) => void) | null = null;

  const removeOverlay = () => {
    isDragging = false;
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
    const s = splitViewStore.stateMap.get(tabID);
    if (s) s.dragOverlay = null;
    win.removeEventListener("mouseup", onMouseUp);
    win.removeEventListener("blur", onMouseUp);
    win.document.removeEventListener("mouseleave", onMouseUp);
    if (onKeyDown) {
      win.removeEventListener("keydown", onKeyDown);
      onKeyDown = null;
    }
  };

  const createOverlay = () => {
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
    state.dragOverlay = null;
    win.removeEventListener("mouseup", onMouseUp);
    win.removeEventListener("blur", onMouseUp);
    win.document.removeEventListener("mouseleave", onMouseUp);
    if (onKeyDown) {
      win.removeEventListener("keydown", onKeyDown);
    }

    overlay = win.document.createElement("div");
    overlay.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 99999;
      cursor: ew-resize;
      background: transparent;
    `;
    const target = win.document.documentElement || win.document.body;
    if (target) target.appendChild(overlay);
    state.dragOverlay = overlay;
    overlay.addEventListener("mousemove", onMouseMove);
    overlay.addEventListener("mouseup", onMouseUp);
    state.eventListeners.push(
      {
        target: overlay,
        type: "mousemove",
        listener: onMouseMove as EventListener,
      },
      {
        target: overlay,
        type: "mouseup",
        listener: onMouseUp as EventListener,
      },
    );

    win.addEventListener("mouseup", onMouseUp);
    win.addEventListener("blur", onMouseUp);
    win.document.addEventListener("mouseleave", onMouseUp);
    state.eventListeners.push(
      { target: win, type: "mouseup", listener: onMouseUp as EventListener },
      { target: win, type: "blur", listener: onMouseUp as EventListener },
      {
        target: win.document,
        type: "mouseleave",
        listener: onMouseUp as EventListener,
      },
    );

    onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const s = splitViewStore.stateMap.get(tabID);
        if (s) {
          s.splitRatio = startRatio;
          updateBrowserFlex(leftBrowser, rightBrowser, startRatio);
        }
        removeOverlay();
      }
    };
    win.addEventListener("keydown", onKeyDown);
    state.eventListeners.push({
      target: win,
      type: "keydown",
      listener: onKeyDown as EventListener,
      options: true,
    });
  };

  const onMouseDown = (e: MouseEvent) => {
    isDragging = true;
    const s = splitViewStore.stateMap.get(tabID);
    startRatio = s?.splitRatio ?? 0.5;

    createOverlay();
    e.preventDefault();
    e.stopPropagation();
  };

  const onWindowMouseDown = (e: MouseEvent) => {
    if (isDragging) return;
    const s = splitViewStore.stateMap.get(tabID);
    if (!s) return;

    const resizerRect = resizer.getBoundingClientRect();
    if (resizerRect.width === 0 || resizerRect.height === 0) return;

    const leftBrowserRect = leftBrowser.getBoundingClientRect();
    const edgeX = leftBrowserRect.right;
    const isNearEdge =
      Math.abs(e.clientX - edgeX) <= 15 &&
      e.clientY >= resizerRect.top &&
      e.clientY <= resizerRect.bottom;

    if (isNearEdge) {
      onMouseDown(e);
    }
  };

  const onMouseMove = (e: MouseEvent) => {
    const s = splitViewStore.stateMap.get(tabID);
    if (!isDragging || !s) return;
    if (rafPending) return;

    rafPending = true;
    win.requestAnimationFrame(() => {
      rafPending = false;
      const s2 = splitViewStore.stateMap.get(tabID);
      if (!isDragging || !s2) return;

      const containerRect = mainHbox.getBoundingClientRect();
      const availableWidth = containerRect.width - 1;
      const relativeX = e.clientX - containerRect.left;

      let percent = Math.floor((relativeX / availableWidth) * 100);
      const minPercent = Math.ceil((200 / availableWidth) * 100);
      const maxPercent = 100 - minPercent;
      percent = Math.max(minPercent, Math.min(maxPercent, percent));

      s2.splitRatio = percent / 100;
      updateBrowserFlex(leftBrowser, rightBrowser, s2.splitRatio);
    });
  };

  const onMouseUp = () => {
    const s = splitViewStore.stateMap.get(tabID);
    if (s && !s.isCleaningUp) {
      updateTabDataForSession(tabID);
    }
    removeOverlay();
  };

  resizer.addEventListener("mousedown", onMouseDown);
  state.eventListeners.push({
    target: resizer,
    type: "mousedown",
    listener: onMouseDown as EventListener,
    options: undefined,
  });

  trackEventListener(
    state,
    win,
    "mousedown",
    onWindowMouseDown as EventListener,
    true,
  );
}

// =========================================================================
// Context Pane & Reader Sidebar
// =========================================================================

export function injectContextPaneHandler(browser: XULBrowserElement): void {
  try {
    const win = browser.contentWindow;
    if (!win) return;
    const wrappedWin = (win as any).wrappedJSObject || win;
    const doc = wrappedWin.document;
    if (!doc) return;

    const script = doc.createElement("script");
    script.textContent = `
      document.addEventListener('__splitview_context_pane', function(e) {
        if (window._reader && window._reader.setContextPaneOpen) {
          window._reader.setContextPaneOpen(e.detail.open);
        }
      });
    `;
    doc.head.appendChild(script);
    script.remove();
  } catch (e) {
    Zotero.debug(`Split view: injectContextPaneHandler error: ${e}`);
  }
}

export function setContextPaneOpenForBrowser(
  browser: XULBrowserElement,
  open: boolean,
): void {
  if (!isBrowserAlive(browser)) return;
  try {
    const win = browser.contentWindow;
    if (!win) return;
    const wrappedWin = (win as any).wrappedJSObject || win;
    const doc = wrappedWin.document;
    if (!doc) return;

    const eventInit = Components.utils.cloneInto({ detail: { open } }, win);
    doc.dispatchEvent(
      new wrappedWin.CustomEvent("__splitview_context_pane", eventInit),
    );
  } catch (e) {
    Zotero.debug(`Split view: setContextPaneOpenForBrowser error: ${e}`);
    try {
      const internalReader = getInternalReaderFromBrowser(browser);
      const fallbackWin = browser.contentWindow;
      if (internalReader?._updateState && fallbackWin) {
        const stateUpdate = Components.utils.cloneInto(
          { contextPaneOpen: open },
          fallbackWin,
        );
        internalReader._updateState(stateUpdate);
      }
    } catch {
      // Ignore fallback errors
    }
  }
}

export function setupContextPaneObserver(tabID: string, win: Window): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return;

  try {
    const contextPane = win.document.getElementById("zotero-context-pane");
    if (!contextPane) return;

    const observer = new win.MutationObserver((mutations: MutationRecord[]) => {
      for (const mutation of mutations) {
        if (
          mutation.type === "attributes" &&
          mutation.attributeName === "collapsed"
        ) {
          const isOpen = contextPane.getAttribute("collapsed") !== "true";
          const s = splitViewStore.stateMap.get(tabID);
          if (s?.rightBrowser) {
            setContextPaneOpenForBrowser(s.rightBrowser, isOpen);
          }
        }
      }
    });

    observer.observe(contextPane, {
      attributes: true,
      attributeFilter: ["collapsed"],
    });

    state.contextPaneObserver = observer;
  } catch {
    // Ignore errors
  }
}

export function updateContextPane(
  tabID: string,
  win: Window,
  parentItemID: number,
): void {
  try {
    const state = splitViewStore.stateMap.get(tabID);
    if (!state || state.isCleaningUp) return;

    const document = win.document;
    const item = Zotero.Items.get(parentItemID);
    if (!item) return;

    const contextPaneElement = document.querySelector("context-pane") as any;
    if (!contextPaneElement) return;

    const itemPaneDeck = contextPaneElement._itemPaneDeck;
    if (!itemPaneDeck) return;

    let itemDetails = itemPaneDeck.querySelector(
      `[data-tab-id="${tabID}"]`,
    ) as any;

    if (itemDetails) {
      itemDetails.item = item;
      if (typeof itemDetails.render === "function") {
        itemDetails.render();
      }
    } else {
      itemDetails = document.createXULElement("item-details");
      itemDetails.id = tabID + "-context";
      itemDetails.dataset.tabId = tabID;
      itemDetails.className = "zotero-item-pane-content";
      itemPaneDeck.appendChild(itemDetails);

      const libraryID = item.libraryID;
      const library = Zotero.Libraries.get(libraryID);
      const editable = library && library.editable && !item.deleted;

      itemDetails.editable = editable;
      itemDetails.tabID = tabID;
      itemDetails.tabType = "reader";
      itemDetails.item = item;

      if (contextPaneElement._sidenav) {
        itemDetails.sidenav = contextPaneElement._sidenav;
      }
    }

    itemPaneDeck.selectedPanel = itemDetails;
  } catch {
    // Ignore context pane errors
  }
}

export function showContextPaneForSplitView(win: Window): void {
  const document = win.document;
  const ZoteroContextPane = (win as any).ZoteroContextPane;
  if (!ZoteroContextPane) return;

  const splitter = ZoteroContextPane.splitter;
  if (splitter) {
    splitter.setAttribute("hidden", "false");
  }

  const sidenav = ZoteroContextPane.sidenav;
  if (sidenav) {
    sidenav.hidden = false;
    sidenav.removeAttribute("hidden");
    sidenav.style.display = "";
    sidenav.style.visibility = "visible";
  }

  const sidenavById = document.getElementById(
    "zotero-context-pane-sidenav",
  ) as HTMLElement | null;
  if (sidenavById) {
    (sidenavById as any).hidden = false;
    sidenavById.removeAttribute("hidden");
  }

  const contextPaneBox = document.getElementById("zotero-context-pane");
  if (contextPaneBox) {
    contextPaneBox.removeAttribute("hidden");
  }

  injectSidenavCSS(document);
}

function injectSidenavCSS(document: Document): void {
  const styleId = "split-view-sidenav-style";
  if (document.getElementById(styleId)) {
    document.documentElement?.classList.add("split-view-active");
    return;
  }

  const style = document.createElement("style");
  style.id = styleId;
  style.textContent = `
    :root.split-view-active #zotero-context-pane:not([collapsed="true"]) {
      display: flex !important;
      flex-direction: row !important;
      flex-grow: 0 !important;
      flex-shrink: 0 !important;
    }
    :root.split-view-active #zotero-context-pane:not([collapsed="true"]) #zotero-context-pane-sidenav {
      display: flex !important;
      flex-direction: column !important;
      visibility: visible !important;
      pointer-events: auto !important;
      width: 37px !important;
      min-width: 37px !important;
      flex-shrink: 0 !important;
    }
    :root.split-view-active #zotero-context-pane:not([collapsed="true"]) #zotero-context-pane-sidenav[hidden] {
      display: flex !important;
      visibility: visible !important;
    }
    :root.split-view-active #zotero-context-splitter[state="open"] {
      display: flex !important;
      visibility: visible !important;
    }
    body.split-view-dragging,
    body.split-view-dragging * {
      cursor: ew-resize !important;
      user-select: none !important;
    }
  `;
  const target = document.head || document.documentElement;
  if (target) {
    target.appendChild(style);
  }

  document.documentElement?.classList.add("split-view-active");
}

export function hideReaderSidenav(browser: XULBrowserElement): void {
  try {
    const win = browser.contentWindow;
    if (!win) return;

    const wrappedWin = (win as any).wrappedJSObject || win;
    const doc = wrappedWin.document;
    if (!doc) return;

    const sidenav = doc.querySelector(
      ".sidenav, reader-sidenav, #sidenav, [class*='sidenav']",
    );
    if (sidenav) {
      sidenav.style.display = "none";
    }

    const toggleBtns = doc.querySelectorAll(
      "[class*='context-pane'], [data-action='toggle-pane']",
    );
    toggleBtns.forEach((btn: any) => {
      btn.style.display = "none";
    });

    const internalReader = getInternalReaderFromBrowser(browser);
    if (internalReader) {
      if (internalReader._sidenav) {
        internalReader._sidenav.style.display = "none";
      }
      if (internalReader._toolbarRight) {
        const contextItems = internalReader._toolbarRight.querySelectorAll?.(
          "[class*='context'], [data-action='toggle-pane']",
        );
        contextItems?.forEach((item: any) => {
          item.style.display = "none";
        });
      }
    }
  } catch {
    // Ignore errors
  }
}

export function setupContextPane(tabID: string, win: Window): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state) return;

  showContextPaneForSplitView(win);
  trackTimeout(state, () => showContextPaneForSplitView(win), 300);
}

export function handleSidebarToggle(
  tabID: string,
  sourceBrowser: XULBrowserElement,
  open: boolean,
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;
  const primarySide = getEffectivePrimarySide(state);
  if (!primarySide) return;

  const isLeft = sourceBrowser === state.leftBrowser;
  const isPrimary =
    (isLeft && primarySide === "left") || (!isLeft && primarySide === "right");
  if (!isPrimary) return;

  const win = Zotero.getMainWindow();
  for (const timerId of state.sidebarToggleTimers) {
    win.clearTimeout(timerId);
  }
  state.sidebarToggleTimers = [];
  state.syncPaused = true;

  const secondaryBrowser = isLeft ? state.rightBrowser : state.leftBrowser;
  try {
    const internalReader = getInternalReaderFromBrowser(secondaryBrowser);
    if (internalReader && typeof internalReader.toggleSidebar === "function") {
      internalReader.toggleSidebar(open);
    } else if (internalReader && internalReader._primaryView) {
      const primaryView = internalReader._primaryView;
      if (primaryView && typeof primaryView.setSidebarOpen === "function") {
        primaryView.setSidebarOpen(open);
      }
    }
  } catch {
    // Ignore errors
  }

  const timerId = win.setTimeout(() => {
    const s = splitViewStore.stateMap.get(tabID);
    if (!s) return;
    initSyncState(tabID);
    s.syncPaused = false;
    s.sidebarToggleTimers = [];
    scheduleReconcile(tabID, primarySide);
  }, 200);

  state.sidebarToggleTimers.push(timerId);
}

// =========================================================================
// Context Menu (Main Reader & Split Embedded Readers)
// =========================================================================

export function registerContextMenu(): void {
  Zotero.Reader.registerEventListener(
    "createViewContextMenu",
    (event) => {
      if (!addon.data.alive) return;

      const { reader, append } = event;
      const mainWindow = Zotero.getMainWindow();
      const readerTabID = reader.tabID;

      const tabState = splitViewStore.stateMap.get(readerTabID);
      const isInSplitView = !!tabState && !tabState.isCleaningUp;
      const getContextMenuSide = () => {
        const s = splitViewStore.stateMap.get(readerTabID);
        if (!s || s.isCleaningUp) return null;
        const readerSide = getReaderSide(readerTabID, reader as any);
        return readerSide || s.activeSide || null;
      };
      const contextMenuSide = isInSplitView ? getContextMenuSide() : null;

      const splitViewIcon = isInSplitView
        ? getIconURI("do_not_splitscreen_vertical_24dp.svg")
        : getIconURI("splitscreen_vertical_add_24dp.svg");

      const menuLabel = isInSplitView
        ? getCloseViewMenuLabel()
        : getString("splitview-menu-label");
      const iconMap: Record<string, string> = {
        [menuLabel]: splitViewIcon,
      };

      if (contextMenuSide && tabState) {
        const { menuState, isCurrentPrimary } = getPrimaryMenuConfig(
          tabState,
          contextMenuSide,
        );
        const primaryLabel = getSetPrimaryMenuLabel(menuState);
        iconMap[primaryLabel] = isCurrentPrimary
          ? getIconURI("primary_window_24dp.svg")
          : getIconURI("standby_24dp.svg");
      } else if (isInSplitView) {
        iconMap[getSetPrimaryMenuLabel("none")] =
          getIconURI("standby_24dp.svg");
      }

      const menuItems: any[] = [];

      if (isInSplitView && tabState) {
        const getClickedSide = () => {
          const s = splitViewStore.stateMap.get(readerTabID);
          if (!s || s.isCleaningUp) return null;
          return getReaderSide(readerTabID, reader as any) || s.activeSide;
        };

        menuItems.push({
          label: getString("splitview-swap-pdf"),
          onCommand: async () => {
            await splitViewHooks.swapPDFs(readerTabID);
          },
        });
        iconMap[getString("splitview-swap-pdf")] = getIconURI(
          "swap_horiz_24dp.svg",
        );

        menuItems.push({
          label: getString("splitview-separate-views"),
          onCommand: () => {
            const clickedSide = getClickedSide();
            if (clickedSide) {
              void splitViewHooks.separateViews(readerTabID, clickedSide);
            }
          },
        });
        iconMap[getString("splitview-separate-views")] =
          getIconURI("separate_24dp.svg");

        menuItems.push({
          label: menuLabel,
          onCommand: () => {
            const currentTabState = splitViewStore.stateMap.get(readerTabID);
            const currentlyInSplitView =
              !!currentTabState && !currentTabState.isCleaningUp;

            if (currentlyInSplitView) {
              const clickedSide =
                getReaderSide(readerTabID, reader as any) ||
                currentTabState?.activeSide ||
                "right";
              void splitViewHooks.revertToSingleReader(
                readerTabID,
                clickedSide,
              );
            } else {
              void splitViewHooks.handleSplitView(reader);
            }
          },
        });

        const primaryMenuConfig = getPrimaryMenuConfig(
          tabState,
          contextMenuSide,
        );
        menuItems.push({
          label: getSetPrimaryMenuLabel(primaryMenuConfig.menuState),
          disabled: primaryMenuConfig.disabled,
          onCommand: () => {
            const s = splitViewStore.stateMap.get(readerTabID);
            const clickedSide = getClickedSide();
            if (s && !s.isCleaningUp && clickedSide) {
              const currentConfig = getPrimaryMenuConfig(s, clickedSide);
              setPrimarySide(readerTabID, currentConfig.targetPrimarySide);
            }
          },
        });

        menuItems.push({
          label: getString("splitview-open-another"),
          onCommand: async () => {
            const clickedSide = getClickedSide();
            if (clickedSide) {
              await splitViewHooks.selectAndLoadPDF(readerTabID, clickedSide);
            }
          },
        });
        iconMap[getString("splitview-open-another")] =
          getIconURI("file_open_24dp.svg");

        menuItems.push({
          label: getString("splitview-sync-position"),
          onCommand: () => {
            const clickedSide = getClickedSide();
            if (clickedSide) {
              void syncPositionAndScale(readerTabID, clickedSide);
            }
          },
        });
        iconMap[getString("splitview-sync-position")] =
          getIconURI("sync_24dp.svg");

        const toggleModeLabel = getToggleSyncModeMenuLabel(
          getTabSyncMode(tabState),
        );
        menuItems.push({
          label: toggleModeLabel,
          onCommand: () => {
            toggleTabSyncMode(readerTabID);
          },
        });
        iconMap[toggleModeLabel] = getIconURI("sync_24dp.svg");

        const alignOffsetLabel = getAlignPageOffsetMenuLabel();
        menuItems.push({
          label: alignOffsetLabel,
          onCommand: () => {
            alignCurrentPagesAsOffset(readerTabID);
          },
        });
        iconMap[alignOffsetLabel] = getIconURI("sync_24dp.svg");
      } else {
        menuItems.push({
          label: menuLabel,
          onCommand: () => {
            void splitViewHooks.handleSplitView(reader);
          },
        });
      }

      (append as any)(...menuItems);

      if (mainWindow) {
        const onPopupShowing = (e: Event) => {
          const popup = e.target as Element;
          if (!popup || popup.tagName?.toLowerCase() !== "menupopup") return;
          const items = popup.querySelectorAll("menuitem");
          let found = false;
          let primaryItem: Element | null = null;
          for (const item of items) {
            const label = item.getAttribute("label");
            if (label && iconMap[label]) {
              found = true;
              item.removeAttribute("type");
              item.removeAttribute("checked");
              setMenuItemIcon(item, iconMap[label]);
            }
            if (
              label &&
              [
                getSetPrimaryMenuLabel("current"),
                getSetPrimaryMenuLabel("none"),
                getSetPrimaryMenuLabel("other"),
              ].includes(label)
            ) {
              primaryItem = item;
            }
          }
          if (primaryItem && contextMenuSide) {
            popup.addEventListener(
              "popupshown",
              () => {
                mainWindow.setTimeout(() => {
                  const s = splitViewStore.stateMap.get(readerTabID);
                  if (!s || s.isCleaningUp) return;
                  splitViewHooks.activateSide(
                    readerTabID,
                    contextMenuSide,
                    mainWindow,
                  );
                  refreshPrimaryMenuItemElement(
                    primaryItem as Element,
                    readerTabID,
                    contextMenuSide,
                  );
                }, 0);
              },
              { once: true },
            );
          }
          if (!found) {
            mainWindow.document.addEventListener(
              "popupshowing",
              onPopupShowing,
              { once: true },
            );
          }
        };
        mainWindow.document.addEventListener("popupshowing", onPopupShowing, {
          once: true,
        });
      }
    },
    addon.data.config.addonID,
  );
}

export function openContextMenu(
  browser: XULBrowserElement,
  popupset: XULElement,
  params: { x: number; y: number; itemGroups: any[][] },
): void {
  if (!isBrowserAlive(browser)) return;

  const mainWindow = Zotero.getMainWindow();
  const { x, y, itemGroups } = params;

  const popup = mainWindow.document.createXULElement("menupopup");
  popupset.appendChild(popup);

  popup.addEventListener("popuphidden", function () {
    popup.remove();
  });

  const appendItems = (parentNode: Element, groups: any[][]) => {
    for (let i = 0; i < groups.length; i++) {
      const itemGroup = groups[i];
      for (const item of itemGroup) {
        if (item.groups) {
          const menu = mainWindow.document.createXULElement("menu");
          menu.setAttribute("label", item.label);
          const menupopup = mainWindow.document.createXULElement("menupopup");
          menu.appendChild(menupopup);
          appendItems(menupopup, item.groups);
          parentNode.appendChild(menu);
        } else {
          const menuitem = mainWindow.document.createXULElement("menuitem");
          menuitem.setAttribute("label", item.label);
          if (item.disabled) {
            menuitem.setAttribute("disabled", "true");
          }
          if (item.checked) {
            menuitem.setAttribute("type", "checkbox");
            menuitem.setAttribute("checked", "true");
          }
          menuitem.addEventListener("command", () => {
            if (item.onCommand) item.onCommand();
          });
          parentNode.appendChild(menuitem);
        }
      }
      if (i < groups.length - 1) {
        const separator = mainWindow.document.createXULElement("menuseparator");
        parentNode.appendChild(separator);
      }
    }
  };

  appendItems(popup, itemGroups);

  let ownerTabID: string | null = null;
  for (const [tid, s] of splitViewStore.stateMap) {
    if (s.leftBrowser === browser || s.rightBrowser === browser) {
      ownerTabID = tid;
      break;
    }
  }
  const ownerState = ownerTabID
    ? splitViewStore.stateMap.get(ownerTabID)
    : null;
  if (ownerState && ownerTabID) {
    const separator = mainWindow.document.createXULElement("menuseparator");
    popup.appendChild(separator);

    const isLeft = browser === ownerState.leftBrowser;
    const currentSide: SplitSide = isLeft ? "left" : "right";
    const capturedTabID = ownerTabID;

    const swapItem = mainWindow.document.createXULElement("menuitem");
    swapItem.setAttribute("label", getString("splitview-swap-pdf"));
    setMenuItemIcon(swapItem, getIconURI("swap_horiz_24dp.svg"));
    swapItem.addEventListener("command", async () => {
      await splitViewHooks.swapPDFs(capturedTabID);
    });
    popup.appendChild(swapItem);

    const separateItem = mainWindow.document.createXULElement("menuitem");
    separateItem.setAttribute("label", getString("splitview-separate-views"));
    setMenuItemIcon(separateItem, getIconURI("separate_24dp.svg"));
    separateItem.addEventListener("command", () => {
      void splitViewHooks.separateViews(capturedTabID, currentSide);
    });
    popup.appendChild(separateItem);

    const closeItem = mainWindow.document.createXULElement("menuitem");
    closeItem.setAttribute("label", getCloseViewMenuLabel());
    setMenuItemIcon(
      closeItem,
      getIconURI("do_not_splitscreen_vertical_24dp.svg"),
    );
    closeItem.addEventListener("command", () => {
      void splitViewHooks.revertToSingleReader(capturedTabID, currentSide);
    });
    popup.appendChild(closeItem);

    const primaryItem = mainWindow.document.createXULElement("menuitem");
    const primaryMenuConfig = getPrimaryMenuConfig(ownerState, currentSide);
    primaryItem.setAttribute(
      "label",
      getSetPrimaryMenuLabel(primaryMenuConfig.menuState),
    );
    if (primaryMenuConfig.disabled) {
      primaryItem.setAttribute("disabled", "true");
    }
    setMenuItemIcon(
      primaryItem,
      getIconURI(
        primaryMenuConfig.isCurrentPrimary
          ? "primary_window_24dp.svg"
          : "standby_24dp.svg",
      ),
    );
    primaryItem.addEventListener("command", () => {
      const s = splitViewStore.stateMap.get(capturedTabID);
      if (!s || s.isCleaningUp) return;
      const currentConfig = getPrimaryMenuConfig(s, currentSide);
      setPrimarySide(capturedTabID, currentConfig.targetPrimarySide);
    });
    popup.appendChild(primaryItem);

    const openAnotherItem = mainWindow.document.createXULElement("menuitem");
    openAnotherItem.setAttribute("label", getOpenAnotherPDFMenuLabel());
    setMenuItemIcon(openAnotherItem, getIconURI("file_open_24dp.svg"));
    openAnotherItem.addEventListener("command", async () => {
      await splitViewHooks.selectAndLoadPDF(capturedTabID, currentSide);
    });
    popup.appendChild(openAnotherItem);

    const syncPositionItem = mainWindow.document.createXULElement("menuitem");
    syncPositionItem.setAttribute(
      "label",
      getSyncPositionMenuLabel(currentSide),
    );
    setMenuItemIcon(syncPositionItem, getIconURI("sync_24dp.svg"));
    syncPositionItem.addEventListener("command", () => {
      void syncPositionAndScale(capturedTabID, currentSide);
    });
    popup.appendChild(syncPositionItem);

    const toggleModeItem = mainWindow.document.createXULElement("menuitem");
    toggleModeItem.setAttribute(
      "label",
      getToggleSyncModeMenuLabel(getTabSyncMode(ownerState)),
    );
    setMenuItemIcon(toggleModeItem, getIconURI("sync_24dp.svg"));
    toggleModeItem.addEventListener("command", () => {
      toggleTabSyncMode(capturedTabID);
    });
    popup.appendChild(toggleModeItem);

    const alignOffsetItem = mainWindow.document.createXULElement("menuitem");
    alignOffsetItem.setAttribute("label", getAlignPageOffsetMenuLabel());
    setMenuItemIcon(alignOffsetItem, getIconURI("sync_24dp.svg"));
    alignOffsetItem.addEventListener("command", () => {
      alignCurrentPagesAsOffset(capturedTabID);
    });
    popup.appendChild(alignOffsetItem);

    popup.addEventListener(
      "popupshown",
      () => {
        mainWindow.setTimeout(() => {
          const s = splitViewStore.stateMap.get(capturedTabID);
          if (!s || s.isCleaningUp) return;
          splitViewHooks.activateSide(capturedTabID, currentSide, mainWindow);
          refreshPrimaryMenuItemElement(
            primaryItem,
            capturedTabID,
            currentSide,
          );
        }, 0);
      },
      { once: true },
    );
  }

  const browserRect = browser.getBoundingClientRect();
  const screenX = browserRect.left + x;
  const screenY = browserRect.top + y;

  const windowUtils = (mainWindow as any).windowUtils;
  if (windowUtils && windowUtils.toScreenRectInCSSUnits) {
    const rect = windowUtils.toScreenRectInCSSUnits(screenX, screenY, 0, 0);
    setTimeout(() => (popup as any).openPopupAtScreen(rect.x, rect.y, true));
  } else {
    setTimeout(() => (popup as any).openPopupAtScreen(screenX, screenY, true));
  }
}

// =========================================================================
// Command Palette (Shift + P) & PDF Picker Prompt
// =========================================================================

export function registerPromptCommands(): void {
  ztoolkit.Prompt.register([
    {
      id: SPLIT_VIEW_PROMPT_COMMAND_ID,
      name: getString("splitview-command-label"),
      label: "Split-View Reader",
      callback: async (prompt) => {
        const win = Zotero.getMainWindow();
        const Zotero_Tabs = (win as any).Zotero_Tabs;
        const selectedTabID = Zotero_Tabs?.selectedID;
        const reader = selectedTabID
          ? Zotero.Reader.getByTabID(selectedTabID)
          : null;

        prompt.promptNode.style.display = "none";

        if (reader) {
          await splitViewHooks.handleSplitView(reader);
        } else {
          await splitViewHooks.openSplitViewFromLibrary();
        }
      },
    },
  ]);
}

function getPDFAttachments(item: Zotero.Item): Zotero.Item[] {
  const attachmentIDs = item.getAttachments();
  const pdfs: Zotero.Item[] = [];
  for (const aid of attachmentIDs) {
    const att = Zotero.Items.get(aid);
    if (
      att &&
      att.isFileAttachment() &&
      att.attachmentContentType === "application/pdf"
    ) {
      pdfs.push(att);
    }
  }
  return pdfs;
}

function getItemDescription(item: Zotero.Item): string {
  const parts: string[] = [];
  if (item.firstCreator) {
    parts.push(item.firstCreator);
  }
  const date = item.getField("date", true, true) as string;
  if (date) {
    const year = date.substring(0, 4);
    if (year !== "0000") {
      parts.push(`(${parseInt(year)})`);
    }
  }
  const pubTitle = item.getField("publicationTitle", false, true);
  if (pubTitle) {
    parts.push(String(pubTitle));
  }
  return parts.join(", ");
}

export function showItemPrompt(
  libraryID?: number,
  placeholder?: string,
): Promise<Zotero.Item | null> {
  return new Promise((resolve) => {
    let resolved = false;
    let searchTimer: number | null = null;
    let currentPDFs: Zotero.Item[] | null = null;
    let currentParentItem: Zotero.Item | null = null;

    const win = Zotero.getMainWindow();
    const promptInstance = ztoolkit.Prompt.prompt;
    const { promptNode } = promptInstance;

    const origShowSuggestions = (promptInstance as any).showSuggestions.bind(
      promptInstance,
    );
    const origExit = (promptInstance as any).exit.bind(promptInstance);

    const observer = new win.MutationObserver(() => {
      if (promptNode.style.display === "none") {
        finish(null);
      }
    });

    const getContainers = () =>
      promptNode.querySelectorAll(".commands-containers .commands-container");

    const removeContainersAboveBase = () => {
      const all = getContainers();
      for (let i = all.length - 1; i >= 1; i--) {
        all[i].remove();
      }
    };

    const finish = (item: Zotero.Item | null) => {
      if (resolved) return;
      resolved = true;

      (promptInstance as any).showSuggestions = origShowSuggestions;
      (promptInstance as any).exit = origExit;

      observer.disconnect();
      if (searchTimer != null) {
        win.clearTimeout(searchTimer);
        searchTimer = null;
      }

      promptNode
        .querySelectorAll(".commands-container")
        .forEach((e: Element) => e.remove());
      promptInstance.createCommandsContainer();

      promptInstance.inputNode.value = "";
      (promptInstance as any).lastInputText = "";
      currentPDFs = null;
      currentParentItem = null;

      if (promptNode.style.display !== "none") {
        promptNode.style.display = "none";
      }
      resolve(item);
    };

    const doSearch = async (text: string) => {
      if (resolved) return;

      if (!text.trim()) {
        const itemsWithPDF: Zotero.Item[] = [];
        const seenAttachmentIDs = new Set<number>();
        const seenParentIDs = new Set<number>();

        const readers = (Zotero.Reader as any)._readers || [];
        for (const reader of readers) {
          if (reader && reader.itemID) seenAttachmentIDs.add(reader.itemID);
        }

        const mainWin = Zotero.getMainWindow();
        const Zotero_Tabs = (mainWin as any).Zotero_Tabs;
        if (Zotero_Tabs) {
          const tabs =
            typeof Zotero_Tabs.getTabs === "function"
              ? Zotero_Tabs.getTabs()
              : Zotero_Tabs._tabs || [];

          for (const tab of tabs) {
            const isReaderTab =
              tab.type === "reader" ||
              tab.type === "reader-unloaded" ||
              tab.type === "reader-loading" ||
              tab.type?.startsWith("reader") ||
              tab.mode === "reader";

            if (isReaderTab && tab.data && tab.data.itemID) {
              seenAttachmentIDs.add(tab.data.itemID);
            } else if (isReaderTab) {
              const r = Zotero.Reader.getByTabID(tab.id);
              if (r && r.itemID) seenAttachmentIDs.add(r.itemID);
            }
          }
        }

        for (const attachmentID of seenAttachmentIDs) {
          const attachment = Zotero.Items.get(attachmentID);
          if (attachment && attachment.parentID) {
            if (!seenParentIDs.has(attachment.parentID)) {
              const parent = Zotero.Items.get(attachment.parentID);
              if (parent) {
                itemsWithPDF.push(parent);
                seenParentIDs.add(attachment.parentID);
              }
            }
          }
        }

        removeContainersAboveBase();

        if (itemsWithPDF.length === 0) {
          const container = promptInstance.createCommandsContainer();
          container.classList.add("suggestions");
          const ele = ztoolkit.UI.createElement(win.document, "div", {
            namespace: "html",
            classList: ["command"],
            styles: {
              opacity: "0.5",
              padding: "8px",
              textAlign: "center",
              cursor: "default",
            },
            children: [
              {
                tag: "span",
                properties: { innerText: getString("splitview-no-open-pdf") },
              },
            ],
          });
          container.appendChild(ele);
          return;
        }

        buildItemList(promptInstance, itemsWithPDF);
        return;
      }

      const s = new Zotero.Search();
      if (libraryID !== undefined) {
        s.addCondition("libraryID", "is", String(libraryID));
      }
      s.addCondition("itemType", "isNot", "attachment");
      s.addCondition("itemType", "isNot", "note");
      if (text.trim()) {
        s.addCondition("quicksearch-titleCreatorYear", "contains", text);
      }
      const ids = await s.search();
      if (resolved) return;
      const itemsWithPDF: Zotero.Item[] = [];
      for (const id of ids) {
        const item = Zotero.Items.get(id);
        if (!item || !item.isRegularItem()) continue;
        if (getPDFAttachments(item).length > 0) {
          itemsWithPDF.push(item);
        }
        if (itemsWithPDF.length >= 30) break;
      }

      removeContainersAboveBase();
      buildItemList(promptInstance, itemsWithPDF);
    };

    const doPDFSearch = (text: string) => {
      if (resolved || !currentPDFs || !currentParentItem) return;

      const filtered = text.trim()
        ? currentPDFs.filter((pdf: Zotero.Item) => {
            const title = String(
              pdf.getField("title") || (pdf as any).attachmentFilename || "",
            );
            return title.toLowerCase().includes(text.toLowerCase());
          })
        : currentPDFs;

      const all = getContainers();
      if (all.length >= 3) {
        all[all.length - 1].remove();
      }

      buildPDFList(promptInstance, filtered, currentParentItem);
    };

    (promptInstance as any).showSuggestions = async (inputText: string) => {
      if (resolved) return origShowSuggestions(inputText);

      if (searchTimer) win.clearTimeout(searchTimer);

      if (currentPDFs !== null) {
        if (inputText.trim() === "") {
          doPDFSearch("");
          return;
        }
        searchTimer = win.setTimeout(() => {
          if (!resolved) doPDFSearch(inputText);
        }, 200) as unknown as number;
      } else {
        if (inputText.trim() === "") {
          void doSearch("");
          return;
        }
        searchTimer = win.setTimeout(() => {
          if (!resolved) void doSearch(inputText);
        }, 300) as unknown as number;
      }
    };

    (promptInstance as any).exit = () => {
      if (resolved) return origExit();

      const containers = getContainers();

      if (currentPDFs !== null) {
        if (containers.length >= 3) {
          origExit();
        }
        currentPDFs = null;
        currentParentItem = null;
        promptInstance.inputNode.value = "";
        (promptInstance as any).lastInputText = "";
        promptInstance.inputNode.placeholder =
          placeholder || getString("splitview-select-second-pdf");
        promptInstance.inputNode.focus();
        return;
      }

      if (containers.length >= 2) {
        origExit();
        promptInstance.showCommands(promptInstance.commands, true);
        promptInstance.inputNode.value = "";
        (promptInstance as any).lastInputText = "";
        promptInstance.inputNode.focus();
        return;
      }

      finish(null);
    };

    const buildItemList = (prompt: any, items: Zotero.Item[]) => {
      if (resolved) return;

      const container = prompt.createCommandsContainer();
      container.classList.add("suggestions");

      if (items.length === 0) {
        const ele = ztoolkit.UI.createElement(win.document, "div", {
          namespace: "html",
          classList: ["command"],
          styles: {
            opacity: "0.5",
            padding: "8px",
            textAlign: "center",
            cursor: "default",
          },
          children: [
            {
              tag: "span",
              properties: {
                innerText: getString("splitview-not-found"),
              },
            },
          ],
        });
        container.appendChild(ele);
        return;
      }

      items.slice(0, 30).forEach((item: Zotero.Item) => {
        const title = String(item.getField("title") || "Untitled");
        const description = getItemDescription(item);
        const pdfs = getPDFAttachments(item);
        const pdfCount = pdfs.length;

        const ele = ztoolkit.UI.createElement(win.document, "div", {
          namespace: "html",
          classList: ["command"],
          listeners: [
            {
              type: "mousemove",
              listener: function () {
                prompt.selectItem(this as unknown as HTMLDivElement);
              },
            },
            {
              type: "click",
              listener: () => {
                if (pdfCount === 0) {
                  prompt.showTip(getString("splitview-not-found"));
                  return;
                }
                if (pdfCount === 1) {
                  finish(pdfs[0]);
                } else {
                  currentPDFs = pdfs;
                  currentParentItem = item;
                  promptInstance.inputNode.value = "";
                  (promptInstance as any).lastInputText = "";
                  buildPDFList(prompt, pdfs, item);
                }
              },
            },
          ],
          styles: {
            display: "flex",
            flexDirection: "column",
            justifyContent: "start",
          },
          children: [
            {
              tag: "span",
              styles: {
                fontWeight: "bold",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              },
              properties: {
                innerText: title + (pdfCount > 1 ? ` [${pdfCount} PDFs]` : ""),
              },
            },
            {
              tag: "span",
              styles: {
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                opacity: "0.7",
                fontSize: "0.9em",
              },
              properties: {
                innerText: description,
              },
            },
          ],
        });
        container.appendChild(ele);
      });

      const first = container.querySelector(".command");
      if (first) (first as HTMLElement).classList.add("selected");
    };

    const buildPDFList = (
      prompt: any,
      pdfs: Zotero.Item[],
      parentItem: Zotero.Item,
    ) => {
      if (resolved) return;

      const container = prompt.createCommandsContainer();
      container.classList.add("suggestions");

      if (pdfs.length === 0) {
        const ele = ztoolkit.UI.createElement(win.document, "div", {
          namespace: "html",
          classList: ["command"],
          styles: {
            opacity: "0.5",
            padding: "8px",
            textAlign: "center",
            cursor: "default",
          },
          children: [
            {
              tag: "span",
              properties: {
                innerText: getString("splitview-not-found"),
              },
            },
          ],
        });
        container.appendChild(ele);
        return;
      }

      pdfs.forEach((pdf: Zotero.Item) => {
        const pdfTitle = String(
          pdf.getField("title") || (pdf as any).attachmentFilename || "PDF",
        );

        const ele = ztoolkit.UI.createElement(win.document, "div", {
          namespace: "html",
          classList: ["command"],
          listeners: [
            {
              type: "mousemove",
              listener: function () {
                prompt.selectItem(this as unknown as HTMLDivElement);
              },
            },
            {
              type: "click",
              listener: () => {
                finish(pdf);
              },
            },
          ],
          styles: {
            display: "flex",
            flexDirection: "column",
            justifyContent: "start",
          },
          children: [
            {
              tag: "span",
              styles: {
                fontWeight: "bold",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              },
              properties: {
                innerText: pdfTitle,
              },
            },
            {
              tag: "span",
              styles: {
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                opacity: "0.7",
                fontSize: "0.9em",
              },
              properties: {
                innerText: String(parentItem.getField("title") || ""),
              },
            },
          ],
        });
        container.appendChild(ele);
      });

      const first = container.querySelector(".command");
      if (first) (first as HTMLElement).classList.add("selected");
    };

    promptNode.style.display = "flex";
    promptNode
      .querySelectorAll(".commands-container")
      .forEach((e: Element) => e.remove());
    promptInstance.createCommandsContainer();
    promptInstance.inputNode.value = "";
    (promptInstance as any).lastInputText = "";
    promptInstance.inputNode.placeholder =
      placeholder || getString("splitview-select-second-pdf");
    promptInstance.inputNode.focus();

    void doSearch("");

    observer.observe(promptNode, {
      attributes: true,
      attributeFilter: ["style"],
    });
  });
}

// Wire UI hooks for sync.ts
splitViewHooks.updateScrollbarColors = updateScrollbarColors;
splitViewHooks.updateToolbarSyncButtons = updateToolbarSyncButtons;
