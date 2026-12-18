# <img src="addon/content/icons/svreader.svg" height="32" align="center" /> Split-View Sync Reader

[![zotero target version](https://img.shields.io/badge/Zotero-8%2F9%2F10-green?style=flat-square&logo=zotero&logoColor=CC2936)](https://www.zotero.org)
[![Using Zotero Plugin Template](https://img.shields.io/badge/Using-Zotero%20Plugin%20Template-blue?style=flat-square&logo=github)](https://github.com/windingwind/zotero-plugin-template)

---

**Split-View Sync Reader** is a plugin for [Zotero 8/9/10](https://www.zotero.org/) that enables split-view reading same or different PDFs with optional primary-view action sync.

## 本 fork 说明

分叉自 [zerolfl/zotero-split-view-reader](https://github.com/zerolfl/zotero-split-view-reader) v1.3.0，改动如下：

### 1.5.0 架构重构、稳定性修复与交互增强

- **模块化拆分**：将原 `src/modules/splitView.ts`（8,993 行单类）按职责拆分为 `src/modules/splitView/` 下的 7 个子模块（`types` / `state` / `bridge` / `session` / `sync` / `ui` / `lifecycle`）加静态门面 `splitView.ts`，并建立本地 Git 版本控制与规范化的 `.gitignore`。
- **生命周期与热路径修复**：修复 `hooks.ts` 在窗口重载/多窗口下覆盖 `ztoolkit` 与全局注销不对称的问题；将工具栏 `MutationObserver` 收窄到 `.toolbar` 并在按钮就绪后早退；`replaceBrowser` 按 `side` 彻底清理旧 iframe 监听器与 PDF.js `eventBus`；消除页码同步时的缩放抖动（`syncPagePositionNow` 不再传递字符串化 `scale`）；移除 `preferenceScript.ts` 中与偏好观察者重复的 `apply*Settings()` 调用；兼容 macOS `Cmd+=/−` 缩放回退路径。
- **分标签页同步模式与一键对齐页码偏移**：工具栏新增同步模式徽标按钮（`S` 滚动 / `P` 页码 / `P+N` 偏移），点击可仅针对当前分屏标签切换滚动或页码同步，`Shift+点击`（或右键菜单「以当前双侧页码差设为页码偏移」）自动计算 `副窗格页码 - 主窗格页码` 并激活页码同步，状态随标签会话持久化。
- **主视图工具栏指示与快捷键**：工具栏同步按钮区分主视图（蓝底加右下角圆点）与副视图（空心蓝框）；新增可开关的快捷键（设置 → 同步设置 → 启用分屏快捷操作）：`Alt+Shift+S` 切换同步/自由滑动、`Alt+Shift+X` 交换左右 PDF、`Alt+Shift+M` 切换本标签滚动/页码同步、`Alt+Shift+A` 以当前双侧页码差设为偏移。

### 1.4.1 功能增强

- **窗格顶部工具栏「左右同步解除 / 恢复」开关**：在左右窗格顶部工具栏（搜索按钮与关闭按钮之间）新增一键同步开关。点击可完全解除左右联动（滚动、翻页、缩放均独立，切换窗格焦点也不会自动恢复同步），进入自由滑动模式；再次点击即恢复先前的主视图同步，并立即将副视图的缩放与位置（支持滚动比例与页码偏移模式）对齐到主视图。该开关与主视图滚动条高亮及右键菜单「设为主视图 / 取消主视图」双向实时同步。

### 1.4.0 功能增强（本副本 lite2，从 lite 复制）

- **缩放同步改由 PDF.js eventBus 驱动**：每个窗格订阅 `PDFViewerApplication.eventBus` 的 `scalechange` 事件并镜像数值 `currentScale`。该事件覆盖所有缩放来源——工具栏按钮、缩放下拉的"适合页宽/适合页面"、Ctrl+=/−、Ctrl+0 和 Ctrl+滚轮——此前后两者（尤其 fit 模式）没有挂钩，只能等自检 400ms 后纠正；"适合页面"类缩放重置在新路径下也不再重放 `zoomReset()`（那会按各自文档页幅取不同值），而是镜像同一个数值。原工具栏按钮与主窗口 Ctrl+=/− 监听保留为 eventBus 不可用时的回退（挂载带 300ms×10 次重试），一旦 bus 生效即在事件里自动退位。`pagechange` 事件同时接入，用于下一条的页码同步。
- **新增"页码"同步方式（设置 → 同步设置 → 同步方式）**：默认仍是"滚动位置"（按滚动比例映射）；选"页码"后主窗格跨页时副窗格跳到相同页码加可配置偏移（"页码偏移"，默认 0，可负），页内保留 top/left。适合页数不同的原文/译文对照——比例映射只能首尾对齐，中间页对不上；页码模式按页跟。跳转走 reader 自己的 `_setState`，越界页码自动钳到最后一页；rAF 合并连续跨页。页码模式下比例滚动映射与滚动纠正自动停用（两者语义冲突），缩放镜像与页码模式无关地继续工作。
- **自检改为手势方向感知**：状态新增 `lastGestureSide`，由主窗格滚动监听、副窗格的被动手势记录器（忽略插件自己 scrollTo 引起的滚动）、Ctrl+滚轮、点击/焦点（`activateSide`）共同维护。最后一次手势在副窗格时，自检跳过纠正——此前在副窗格 Ctrl+滚轮缩放会在 400ms 后被拉回主视图的缩放值，现在可以保持到主视图下次动作；主视图动作（滚动/缩放）会把 `lastGestureSide` 写回主侧，恢复跟随。"副窗格无法长期保持自己的位置"的限制由此放宽为"主视图动作后归位"。

（以下为 lite 及更早 fork 的改动记录）

- `strict_max_version` 由 `9.*` 放宽到 `10.*`，并在 Zotero 10.0.1 上验证通过（上游所需的 `createReader`、`Zotero.Reader._readers`、`#viewerContainer`、`Zotero_Tabs` / `ZoteroContextPane` 私有接口在 10 中均未变动）。
- 从 [Infinity4B/zotero-hjfy-split-reader](https://github.com/Infinity4B/zotero-hjfy-split-reader) 移植 `src/utils/readerEventBridge.ts`，让分屏内嵌 reader 也能触发 Zotero.Reader 的划词事件（Translate 等阅读器扩展可用）。`createViewContextMenu` 被排除在转发之外：分屏窗格的菜单由插件自身的 `openContextMenu` 渲染，转发会让菜单项重复出现。
- **Ctrl/Cmd+滚轮缩放现在会同步**（上游 README 明确排除该手势）。实现方式是在每个窗格的 PDF.js window 上以捕获阶段监听 `wheel`，下一帧把主窗格的数值 `currentScale` 镜像给另一侧 —— 而不是重放 `zoomIn()/zoomOut()` 的离散步进，否则页幅不同的原文/译文会越缩越偏；缩放结束后重新 `initSyncState` 以免滚动位置跳变。
- **滚动同步改为绝对位置映射**（上游按帧累加 delta，并依赖 `lastPrimaryScroll` 基线）。累加式基线在缩放、Ctrl 按住或被跳过的帧之后不会重新校准，表现为"缩放一次后上下滑动就不再同步"；绝对映射每帧把主窗格的滚动比例写入另一侧，同页幅文档比例恒为 1:1，任何被跳过的帧都会在下一帧自动归位。同时 `Ctrl` 的 `keyup` 补挂在 reader 窗口上，并在滚轮缩放时清除 `ctrlPressed`，避免标志卡死导致同步长期被抑制。
- **动作结束后自检（新增，默认开启）**：每次滚动、Ctrl+滚轮缩放、工具栏/键盘缩放、拖动分隔条、开合侧栏、同步位置等动作**静止后**（默认 400ms 无活动，可调 100–5000ms）比较副窗格与主视图：缩放不一致就镜像主视图的 `currentScale`，滚动位置偏差超过 2% 视口高度就把副窗格纠正到主视图的绝对位置。连续手势会被防抖合并成一次自检。它是事件驱动同步之外的兜底：漏掉的滚动事件、重载后失效的容器引用、未经插件路径施加的缩放都会在动作结束时被修复。代价是启用期间副窗格无法长期保持自己的位置（想自由浏览请取消主视图或关掉该选项）。
- 独立插件身份：`split-view-sync-reader@local.fork` / 偏好前缀 `extensions.zotero.split-view-sync-reader`，且不含 HJFY 译文下载功能。
- **菜单图标修复**：Zotero 10（Firefox 140）的菜单图标由自动生成的 `<image class="menu-icon">` 子元素绘制，其可见图像取自 `list-style-image`（Zotero 自己的勾选项和 `.zotero-custom-menu-item` 都是这么做的），仅设 `image` 属性在分屏窗格的右键菜单里不再画出图标。`setMenuItemIcon` 现在同时写 `image`（兼容 8/9）与内联 `list-style-image`；已用应用内探针确认子元素的计算样式变为该 chrome URI。
- **分屏内复制批注保留跳转链接（修复）**：从分屏窗格复制/拖出批注时，正文后面会带上 `([pdf](zotero://open-pdf/library/items/…?page=N&annotation=…))`，与单独打开文件时的结果一致，Obsidian 等外部工具粘贴后可以直接跳回该批注。原因是插件自建 reader 时把 `onSetDataTransferAnnotations` 留空了，而这个回调正是 Zotero 用来把批注喂给 Note Markdown / Note HTML 翻译器（链接就在翻译器里生成）的唯一入口；现在按 `xpcom/reader.js` 的原实现补齐：写入 `zotero/annotation`、用当前附件的 `attachmentItemID` 构造临时笔记，再按 Quick Copy 的笔记导出格式回填 `text/plain` 与 `text/html`。**链接同时按 Note Markdown 的格式同步写进 `text/plain`**（`“正文” ([pdf](…)) 评论`），因为翻译器是异步回答的，事件之后再写剪贴板并不保证落到系统剪贴板；同步载荷保证跳转始终可用，翻译器返回后再用完整结果覆盖（`text/html` 仍由翻译器提供）；设置页"笔记的快捷复制"选 Markdown + Rich Text 或纯 Note Markdown 都会走这条同步写入。

请勿与 HJFY Split Reader 同时启用：两者分屏核心同源，会争抢同一个 reader 标签。

构建产物为 `.scaffold/build/split-view-sync-reader.xpi`（`npm install && npm run build`）。目录根上另放了一份可直接安装的副本 `split-view-sync-reader-1.5.0.xpi`（已加入 `.gitignore`）：在 Zotero 里"工具 → 插件 → 从文件安装插件"选它。插件 ID 保持 `split-view-sync-reader@local.fork`，版本 **1.5.0** 会原地升级已装的旧版本，设置项保留。

### 轻量副本（本目录）说明

本目录（lite2）在保留体积/性能优化的基础上完成 1.4.x–1.5.0 演进：

- 构建开启 esbuild `minify`：打包脚本为 `176,518 B`，`.xpi` 为 `64,610 B`（26 个文件，已清理模板残留的 `zoteroPane.css`、`mainWindow.ftl` 与无用 FTL 词条）。
- 删除模板示例模块 `src/modules/examples.ts`，保留其在用的两项注册并移入 `src/modules/register.ts`。
- `new ZoteroToolkit()` 换成只挂 `UI / Prompt / ProgressWindow` 的本地 `MyToolkit`，其余 12 个从未注册的工具不再进包。
- 热路径：自检去抖采用"移动截止时间"模型、按标签缓存主窗口引用、`autoReconcile(SettleMs)` / `syncMode` / `pageSyncOffset` / `enableShortcuts` 走偏好观察者镜像、滚动几何单趟读取、`onNotify` 的调试日志只在非 production 输出。
- 测试覆盖：`test/toolkitSurface.test.ts`、`test/annotationCopy.test.ts`、`test/syncMode.test.ts`（含分标签模式与页码偏移对齐）、`test/splitViewIntegration.test.ts`（双 PDF 真实分屏集成测试）、`test/splitTabTitle.test.ts`、`test/readerEventBridge.test.ts` 与 `test/startup.test.ts`。
- 本目录当前使用独立安装的 `node_modules`（不再使用符号链接）并已初始化 Git 仓库；分析与实测数据见 [OPTIMIZATION.md](OPTIMIZATION.md)。

## Features

- **Split-View Mode**: View the same or different PDFs side by side in a single Zotero tab
- **Synchronized Scroll/Zoom**: When a primary view is set, the other pane follows it during scrolling and zooming. Zoom sync is driven by the PDF.js event bus, so toolbar buttons, the zoom dropdown's fit modes, `Ctrl+=/−/0` and `Ctrl+mouse wheel` all propagate
- **Page-Locked Sync (optional)**: Instead of mapping scroll offsets, the secondary pane follows the primary's page number (plus a configurable offset) — for documents whose page counts differ, such as an original and its translation
- **Gesture-Aware Self-Check**: After each settled action the secondary pane is corrected toward the primary view, unless your latest gesture was on the secondary pane itself — browse it freely until the primary acts again
- **Independent Navigation**: Clear the primary view to turn sync off and navigate both panes independently
- **Seamless Integration**: Works naturally within Zotero's reader interface

## Installation

1. Download the latest `.xpi` file from [Releases](https://github.com/zerolfl/zotero-split-view-reader/releases)
2. In Zotero, go to `Tools` → `Plugins`
3. Click the gear icon and select `Install Plugin From File...`
4. Select the downloaded `.xpi` file

## Usage

### Quick Start with Command Palette

Press `Shift + P` to open Zotero's command palette, then select **Split View Reader** to start split-view mode.

### Right-Click Context Menu

Right-click in either pane to access these options in an open split-view reader tab:

| Option                                       | Description                                                  |
| -------------------------------------------- | ------------------------------------------------------------ |
| **Swap PDFs**                                | Swap the PDFs between left and right panes                   |
| **Separate Views**                           | Restore the split readers as regular Zotero tabs             |
| **Close This View**                          | Close the right-clicked pane                                 |
| **Set as Primary View / Unset Primary View** | Set or clear primary control for the right-clicked pane      |
| **Change PDF in This View**                  | Replace the PDF in the right-clicked pane                    |
| **Match This View to Left/Right View**       | Sync the right-clicked pane's position and zoom to the other |

Some notes:

- Zooming with `Ctrl + mouse wheel` syncs to the other pane while a primary view is set. A wheel-zoom on the _secondary_ pane is kept until the next primary-side action.
- Action sync is active only while a primary view exists. Use **Unset Primary View** from the right-click menu to turn sync off.

### Settings

Go to `Edit` → `Settings` → Click Split-View Reader to configure:

- **Follow mouse focus to switch primary view**: When enabled, focus changes can move the primary view between panes that already have an active primary view.
  > If no primary view is set, focus changes do not recreate one; use **Set as Primary View** to enable sync again.
- **Show Split Tabs as**: Choose how split-view tab titles are displayed without affecting normal Zotero tabs.
- **Self-check after every scroll/zoom action**: Post-action correction of the secondary pane, with a configurable settle delay (100–5000 ms). Suspended while your latest gesture was on the secondary pane.
- **Sync mode**: `Scroll position` (default) maps the primary pane's scroll offset onto the other pane; `Page` jumps the other pane to the primary's current page.
- **Page offset**: Only used by the `Page` sync mode — the secondary pane shows the primary's page number plus this offset (e.g. `2` means secondary page = primary page + 2).
- **Enable split-view keyboard shortcuts**: `Alt+Shift+S` (toggle sync), `Alt+Shift+X` (swap PDFs), `Alt+Shift+M` (toggle this tab's scroll/page mode), `Alt+Shift+A` (align current pages as page offset).
