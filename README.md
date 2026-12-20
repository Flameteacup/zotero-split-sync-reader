# <img src="addon/content/icons/svreader.svg" height="32" align="center" /> Split-View Sync Reader

[![zotero target version](https://img.shields.io/badge/Zotero-8%2F9%2F10-green?style=flat-square&logo=zotero&logoColor=CC2936)](https://www.zotero.org)
[![license](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue?style=flat-square)](LICENSE)
[![Using Zotero Plugin Template](https://img.shields.io/badge/Using-Zotero%20Plugin%20Template-blue?style=flat-square&logo=github)](https://github.com/windingwind/zotero-plugin-template)

---

**Split-View Sync Reader** is a plugin for [Zotero 8/9/10](https://www.zotero.org/) that enables split-view reading of the same or different PDFs in a single tab with optional primary-view scroll, zoom, and page-locked synchronization.

本仓库分叉自 [zerolfl/zotero-split-view-reader](https://github.com/zerolfl/zotero-split-view-reader) v1.3.0，并集成了来自 [Infinity4B/zotero-hjfy-split-reader](https://github.com/Infinity4B/zotero-hjfy-split-reader) 的 `readerEventBridge.ts`，在 Zotero 10 兼容性、同步稳定性、分标签页页码偏移控制、批注复制链接与模块化架构上做了完整增强。

## Features

- **Split-View Mode**: View the same or different PDFs side by side in a single Zotero tab.
- **Synchronized Scroll & Zoom**: Driven by the PDF.js `eventBus` (`scalechange`), propagating toolbar buttons, zoom dropdown fit modes, `Ctrl/Cmd+=/−/0`, and `Ctrl/Cmd+mouse wheel` across panes.
- **Page-Locked Sync & Per-Tab Controls**: Switch between `Scroll` and `Page` sync globally or per tab (`S` / `P` / `P+N` toolbar badge). **Shift+Click** the badge (or use the context menu / `Alt+Shift+A`) to lock the current page difference as the tab's page offset — ideal for originals and translations with different page counts.
- **Toolbar Sync Toggle & Primary Indicator**: Toggle free scrolling / re-locked sync with one click on the pane toolbar. The active primary pane shows a filled dot indicator so it stays clearly distinguishable in both light and dark themes.
- **Gesture-Aware Self-Check**: After each settled action (default 400 ms, configurable 100–5000 ms), the secondary pane aligns to the primary unless your latest gesture was on the secondary pane itself.
- **Annotation Copy App Links & Extension Bridge**: Preserves `zotero://open-pdf/...` jump links synchronously when copying/dragging annotations out of a split pane, and forwards reader `customEvent`s so extensions like Translate for Zotero continue working inside split panes.
- **Keyboard Shortcuts**: Configurable `Alt+Shift+S` (toggle sync), `Alt+Shift+X` (swap PDFs), `Alt+Shift+M` (toggle this tab's scroll/page mode), `Alt+Shift+A` (align current pages as page offset).

## Installation

1. Download the latest `.xpi` file from [Releases](https://github.com/Flameteacup/zotero-split-view-reader/releases).
2. In Zotero, go to `Tools` → `Plugins`.
3. Click the gear icon and select `Install Plugin From File...`.
4. Select the downloaded `.xpi` file.

- **Plugin ID**: `split-view-sync-reader@flameteacup.github.io`
- **Auto-updates**: Enabled via GitHub Releases (`update.json`).
- **Migration note**: If you previously installed an early development build with the `@local.fork` ID, uninstall that old package once before installing `1.5.0` to avoid running two copies side by side.
- **Compatibility note**: Do not enable simultaneously with HJFY Split Reader, as both share the same split-view core and contend for the same reader tab.

## Usage

### Quick Start with Command Palette

Press `Shift + P` to open Zotero's command palette, then select **Split View Reader** to start split-view mode.

### Toolbar Controls

Each split pane's top toolbar (between the Find and Close buttons) provides:

- **Sync toggle button**: Click to unlock free scrolling or re-lock and immediately align the secondary pane to the primary. The primary pane displays a small indicator dot.
- **Mode badge (`S` / `P` / `P+N`)**: Click to toggle **this tab** between Scroll and Page sync; **Shift+Click** to set the current page difference as this tab's page offset.
- **Close pane button**: Close this pane and revert to a single reader tab.

### Right-Click Context Menu

Right-click in either pane to access:

| Option                                       | Description                                                      |
| -------------------------------------------- | ---------------------------------------------------------------- |
| **Swap PDFs**                                | Swap the PDFs between left and right panes                       |
| **Separate Views**                           | Restore the split readers as regular Zotero tabs                 |
| **Close This View**                          | Close the right-clicked pane                                     |
| **Set as Primary View / Unset Primary View** | Set or clear primary control for the right-clicked pane          |
| **Change PDF in This View**                  | Replace the PDF in the right-clicked pane                        |
| **Match This View to Left/Right View**       | Sync the right-clicked pane's position and zoom to the other     |
| **Switch This Tab to Page/Scroll Sync**      | Toggle sync mode for the current split tab only                  |
| **Align Current Pages as Page Offset**       | Set `secondaryPage - primaryPage` as this tab's page sync offset |

### Keyboard Shortcuts

When enabled in settings (default on):

| Shortcut      | Action                                       |
| ------------- | -------------------------------------------- |
| `Alt+Shift+S` | Toggle sync / free scrolling                 |
| `Alt+Shift+X` | Swap left and right PDFs                     |
| `Alt+Shift+M` | Toggle this tab between scroll and page sync |
| `Alt+Shift+A` | Align current pages as page offset           |

### Settings

Go to `Edit` → `Settings` → **Split-View Reader** to configure:

- **Follow mouse focus to switch primary view**: When enabled, focus changes move the primary view between panes while sync is active. If no primary view is set, focus changes do not re-enable sync.
- **Show split tabs as**: Choose how split-view tab titles are displayed without affecting normal Zotero tabs.
- **Self-check after every scroll/zoom action**: Post-action correction of the secondary pane, with a configurable settle delay (100–5000 ms). Suspended while your latest gesture was on the secondary pane.
- **Sync mode**: Default sync mode (`Scroll position` or `Page`).
- **Page offset**: Default page offset used by `Page` sync mode.
- **Enable split-view keyboard shortcuts**: Toggle `Alt+Shift+S / X / M / A`.
- **Primary view scrollbar color (RGB)**: Highlight color for the primary view scrollbar.

## Changelog Highlights

### 1.5.0

- **Modular architecture**: Refactored the former 8,993-line single-file `splitView.ts` into 7 focused submodules under `src/modules/splitView/` (`types`, `state`, `bridge`, `session`, `sync`, `ui`, `lifecycle`) behind a thin facade.
- **Stability & lifecycle fixes**: Fixed `hooks.ts` window reload/unload asymmetry (no longer overwrites `ztoolkit` or tears down global observers on window close); narrowed the toolbar `MutationObserver` to `.toolbar` with early return; cleaned old iframe/eventBus listeners per `side` on `replaceBrowser`; ensured `setupSelectionSync` runs after switching to same-PDF split; eliminated duplicate pref-apply calls in `preferenceScript.ts`; fixed macOS `Cmd+=/−` fallback zoom shortcut; removed `scale` string overwrite during page-mode jumps.
- **Per-tab sync controls & shortcuts**: Added the `S`/`P`/`P+N` mode badge, Shift+Click / context-menu page-offset alignment, primary/secondary toolbar role indicator, and configurable `Alt+Shift+S/X/M/A` shortcuts.
- **Open-source release prep**: Switched to public addon ID `split-view-sync-reader@flameteacup.github.io`, added `update_url` for automatic updates, removed unused template leftovers (`zoteroPane.css`, `mainWindow.ftl`), added `test:unit`, and fixed GitHub Actions CI.

### 1.4.1

- Added the pane toolbar sync unlock / re-lock toggle synchronized with scrollbar highlighting and context menu actions.

### 1.4.0

- Switched zoom sync to PDF.js `eventBus` (`scalechange`), added `Page` sync mode with configurable offset, and made self-check gesture-direction aware (`lastGestureSide`).

### 1.3.x & earlier fork improvements

- Relaxed `strict_max_version` to `10.*` for Zotero 10.
- Ported `src/utils/readerEventBridge.ts` for reader extension compatibility (excluding `createViewContextMenu`).
- Added `Ctrl/Cmd+mouse wheel` numeric scale sync and switched scroll sync to absolute ratio mapping.
- Added post-action self-check debounce, Zotero 10 menu icon rendering fix (`list-style-image`), and synchronous `zotero://open-pdf` app links in `onSetDataTransferAnnotations`.
- Enabled esbuild minification and trimmed unused toolkit modules; see [OPTIMIZATION.md](OPTIMIZATION.md) for measured data.

## Development

```bash
npm install
npm run lint:check       # Prettier + ESLint
npm run build            # Build .scaffold/build/split-view-sync-reader.xpi + tsc --noEmit
npm run test:unit        # Run pure Node unit tests (no Zotero GUI required)
```

To run the full Zotero integration test suite locally (requires Zotero installed and a display):

```bash
DISPLAY=:1 ZOTERO_PLUGIN_ZOTERO_BIN_PATH=/opt/zotero/zotero npm test -- --no-watch
```

## License & Attribution

Licensed under [AGPL-3.0-or-later](LICENSE).

- Forked from [zerolfl/zotero-split-view-reader](https://github.com/zerolfl/zotero-split-view-reader) by Fuling Lin (AGPL-3.0-or-later).
- `src/utils/readerEventBridge.ts` ported from [Infinity4B/zotero-hjfy-split-reader](https://github.com/Infinity4B/zotero-hjfy-split-reader).
- Built with [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template) and [zotero-plugin-toolkit](https://github.com/windingwind/zotero-plugin-toolkit).
