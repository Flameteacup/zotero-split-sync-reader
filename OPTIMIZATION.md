# 体积与性能优化分析（zotero-split-sync-lite）

分析对象：`zotero-split-sync-lite`（从 `zotero-split-sync-z10` 复制而来，功能保持一致）。
数据均为实测：`du` / `stat` / `unzip -l` / `esbuild --metafile`，构建环境为 `NODE_ENV=production npm run build`（zotero-plugin-scaffold 0.8.2 + esbuild 0.25.12，目标 `firefox115`）。

## 1. 结果

| 指标                                                          | z10 基线  | lite 现状 | 变化   |
| ------------------------------------------------------------- | --------- | --------- | ------ |
| 源码目录体积                                                  | 216 MB    | 1.2 MB    | −99.4% |
| 发布包 `split-view-sync-reader.xpi`                           | 93,093 B  | 62,228 B  | −33.2% |
| 包内主脚本 `content/scripts/*.js`                             | 387,551 B | 176,333 B | −54.5% |
| xpi 解压后总字节                                              | 414,650 B | 203,432 B | −50.9% |
| TypeScript 源码行数（`find src -name '*.ts' \| xargs wc -l`） | 9,780     | 9,205     | −575   |
| 运行时测试用例                                                | 13 通过   | 21 通过   | +8     |

脚本体积分三步下降，每步都可单独复现：

| 步骤                                           | 打包脚本字节 | 说明                                                  |
| ---------------------------------------------- | ------------ | ----------------------------------------------------- |
| 基线                                           | 387,551      | 未压缩，含模板示例代码                                |
| 开启 esbuild `minify`                          | 186,143      | −52%，零代码改动（同一份源码的独立 esbuild 压缩实测） |
| 删除示例模块 + 精简 toolkit 实例               | 173,135      | −7%（相对上一步）                                     |
| 热路径改造（新增缓存与自检逻辑）               | 173,995      | +0.5%，用体积换事件成本                               |
| 补齐分屏批注复制回调                           | 175,162      | +0.7%，复制批注恢复 `zotero://open-pdf` 链接          |
| 复制载荷改为同步写入（"Markdown + Rich Text"） | 176,244      | +0.6%，翻译器异步回填丢失时链接仍然可用               |
| 同步写入同样覆盖纯 Note Markdown 格式          | 176,333      | +0.05%                                                |

## 2. 目录体积去向（为什么 z10 有 216 MB）

| 目录                   | 体积     | 是否进入发布包                        |
| ---------------------- | -------- | ------------------------------------- |
| `node_modules`         | 197 MB   | 否，仅构建期                          |
| `.scaffold/test`       | 17 MB    | 否，跑测试时生成的临时 Zotero profile |
| `doc`                  | 1.3 MB   | 否，README 截图 PNG                   |
| `src` + `addon` + 配置 | ≈ 600 KB | 是（源码侧）                          |

`node_modules` 内部：`@swc` 70 MB、`typescript` 23 MB、`@octokit` 12 MB、`es-toolkit` 12 MB、`@esbuild` 10 MB、`@typescript-eslint` 9 MB、`prettier` 8.4 MB。
运行时依赖只有一个：`zotero-plugin-toolkit`（其余全是 devDependencies）。也就是说 216 MB 里有约 214 MB 是构建工具与测试 profile，和插件本身无关。

lite 目录采取的做法：

- 不复制 `node_modules`，而是 `ln -sfn ../zotero-split-sync-z10/node_modules node_modules` 复用同一份安装（`du` 视为符号链接，不计体积）。
- 不复制 `doc`（截图）、`.scaffold`（构建产物 + 测试 profile）、`.git`、`*.zip`、`tsconfig.tsbuildinfo`。
- 需要清理时手动删除即可，scaffold CLI 没有 `clean` 子命令：`rm -rf .scaffold tsconfig.tsbuildinfo` 释放约 450 KB；测试一次会重新生成 17 MB 的 `.scaffold/test`。

另外父目录 `/home/ubuntu/桌面/Zotero_sametimecontrol` 还放着一个 67.5 MB 的 `zotero-split-sync-z10.zip`（另有 hjfy 2.4 MB、上游 1.4 MB 两个 zip）。这些是手工打包的副本，未被本次改动触碰，确认不需要后可直接删除。

## 3. 发布包构成（xpi 内部）

| 内容                                                                                                               | 字节    | 占解压后 |
| ------------------------------------------------------------------------------------------------------------------ | ------- | -------- |
| `content/scripts/split-view-sync-reader.js`                                                                        | 176,333 | 86.7%    |
| 其余全部（`preferences.xhtml`、9 个图标、4 个 ftl、`bootstrap.js`、`manifest.json`、`prefs.js`、`zoteroPane.css`） | 27,099  | 13.3%    |

静态资源没有可压缩空间（最大的是 3.1 KB 的 `svreader.svg` 和 5.5 KB 的 `preferences.xhtml`）。体积优化只能作用在那一个 JS 上。

打包脚本的按来源归因（`esbuild --metafile` 的 `bytesInOutput`，已压缩）：

| 来源                                                                                   | 字节    | 占比  |
| -------------------------------------------------------------------------------------- | ------- | ----- |
| `src/modules/splitView.ts`                                                             | 102,981 | 59.2% |
| `node_modules/zotero-plugin-toolkit/dist/index.js`                                     | 63,093  | 36.3% |
| `preferenceScript.ts`                                                                  | 2,152   | 1.2%  |
| `splitTabTitle.ts`                                                                     | 1,375   | 0.8%  |
| `hooks.ts`                                                                             | 1,099   | 0.6%  |
| `ztoolkit.ts`                                                                          | 894     | 0.5%  |
| 其余（`locale` `register` `readerEventBridge` `index` `prefs` `addon` `package.json`） | 2,417   | 1.4%  |

这份归因是在"热路径改造"阶段（173,995 B）测的；其后三步（补齐批注复制回调 +1,167 B、复制载荷同步化 +1,082 B、覆盖纯 Note Markdown 格式 +89 B）只改动了 `src/modules/splitView.ts`，可直接加到它那一行。

## 4. 架构分层（现状）

```
addon/                     打包期静态资源，原样进 xpi
  manifest.json            MLEE 声明，strict_max_version 10.*
  bootstrap.js             registerChrome 把 content/ 挂到 chrome://<addonRef>/
  prefs.js                 默认值，构建时加 extensions.zotero.<addonRef>. 前缀
  content/preferences.xhtml, content/icons/*, locale/*
src/
  index.ts                 引导：建 BasicTool、把 window/ztoolkit/addon 定义成懒全局
  addon.ts                 Addon 实例（data.config / data.ztoolkit / hooks / api）
  hooks.ts                 生命周期分发（startup / window load / shutdown / notify / prefs）
  modules/splitView.ts     全部实际功能：分屏、滚动/缩放同步、右键菜单、Read Aloud、会话恢复
  modules/preferenceScript.ts  设置页控件绑定
  modules/register.ts      偏好面板注册 + Zotero.Notifier 观察者（新增，替代 examples.ts）
  utils/                   prefs / locale / ztoolkit / readerEventBridge / splitTabTitle / window
```

唯一需要留意的耦合：`splitView.ts` 是一个 8,100 行的静态类，同步、缩放、菜单、标注、朗读、会话恢复都在里面。它同时是包体内最大的单一来源（59%）。

## 5. 本次做的改动（功能保持不变）

体积侧：

1. **`zotero-plugin.config.ts` 打开 `minify` + `legalComments: "none"`**。这一项贡献了绝大部分收益（−52%）。日志字符串、DOM 结构、算法都未改动，`Zotero.debug` 输出仍然可读。
2. **`src/modules/examples.ts`（866 行模板示例）→ `src/modules/register.ts`（56 行）**。原文件里只有 `registerPrefs`（注册偏好面板）和 `registerNotifier` 真正被 `hooks.ts` 调用；快捷键、右键菜单项、额外列、条目面板区块、Prompt 示例、对话框/剪贴板/文件选择器示例都在 `onStartup` 里被注释掉了，但 `@example` 装饰器让 esbuild 无法把它们摇掉（实测占包体 13.4 KB 压缩后 / 26.7 KB 未压缩）。
3. **`new ZoteroToolkit()` → 自定义 `MyToolkit`**：只挂 `UI`、`Prompt`、`ProgressWindow` 三个实际用到的工具，去掉 `Reader / ExtraField / FieldHooks / Keyboard / Menu / Clipboard / FilePicker / Patch / VirtualizedTable / Dialog / LargePrefObject / Guide`。这正是 toolkit 自己文档建议的做法。
4. **删除三个从未被引用的私有方法**（`getState`、`getActiveTabState`、`closeSplitTab`；真正关闭标签的路径是 `Zotero_Tabs.close`，在另外两处调用）。
5. `charset: "utf8"` 之类进一步压缩的机会已核查过：包内只有 42 处 `\uXXXX` 转义（约 210 B），收益太小且涉及编码风险，未采纳。

性能侧（都在滚动/缩放热路径上）：

6. **自检去抖改为"移动截止时间"模型**：旧实现每个 scroll 事件都 `clearTimeout` + `setTimeout`（一次快速滚动约 100 次/秒 ⇒ 每秒 200 次定时器调用）。现在事件只写一个 `reconcileDueAt` 字段，唯一的定时器醒来时若发现手势还没停，就按剩余时间重新计时。触发时刻与真正的去抖一致，定时器创建次数从"每事件一次"降到"每次手势一两次"。
7. **主窗口引用按标签缓存**（`getTabWindow`，缓存在 `SplitTabState.mainWindow`）。`Zotero.getMainWindow()` 要遍历窗口枚举器，旧代码在 Ctrl+滚轮和每次 `scheduleReconcile` 里都会调用。状态对象随主窗口卸载一起销毁（`unregisterAll` 会 `stateMap.clear()`），不会出现缓存窗口失效。
8. **自检开关与间隔读缓存**：新增 `autoReconcile` / `autoReconcileSettleMs` 的 `Zotero.Prefs` 观察者，把值镜像到静态字段，热路径不再查偏好；`applyAutoReconcileSettings()` 同时刷新镜像，所以即使窗口重载导致观察者被上游逻辑注销，从设置页改开关依旧立即生效。
9. **滚动几何单趟读取**（`computeSyncTargets` 取代两次 `mapScrollOffset`）：同步一帧原本要摸 12 个可能触发 reflow 的滚动属性（其中 `secondary.scrollTop/scrollLeft` 被读了两次），现在每个属性只读一次并把副窗格偏移随快照返回。
10. **`onNotify` 的调试日志限制在非 production**：所有 Zotero 通知（tab/item/file，后台同步期间会大量触发）原本都会经 `ztoolkit.log` 写一行 Zotero debug。观察者本身保留，`hooks.onNotify` 通路不变。

功能修复侧（不属于体积/性能优化，但改动落在这份副本里）：

20. **补齐 `onSetDataTransferAnnotations`**：插件自建 reader 时把该回调留空（注释写着"Drag-drop not implemented"），而这个回调正是 Zotero 生成"复制批注"文本的唯一入口 —— `xpcom/reader.js` 在回调里把批注喂给 Note Markdown / Note HTML 翻译器，`([pdf](zotero://open-pdf/…?page=N&annotation=KEY))` 这段链接由 `translators/Note Markdown.js` 依据 `data-annotation` 里的 `attachmentURI` + `position` + `annotationKey` 拼出。回调为空 ⇒ 分屏里复制批注只剩 reader 自己的纯文本，Obsidian 等外部工具失去跳转链接。现在按原实现补齐（写入 `zotero/annotation`、以当前附件 ID 构造临时笔记、按 Quick Copy 的笔记导出格式回填 `text/plain` / `text/html`），代价 +1,167 B 打包脚本。
21. **复制载荷改为在 copy 事件里同步写入**：只靠翻译器回填是不够的 —— `Reader._handleSetDataTransferAnnotations` 先在事件内同步写一份纯文本，再异步调用 `Zotero.QuickCopy.getContentFromItems()`；而异步回调触达时剪贴板写入已不保证落盘（实测在分屏里粘到外部工具就是只剩 reader 的裸文本，链接丢失）。现在在事件内先按 Note Markdown 的格式 `“正文” ([pdf](zotero://open-pdf/…?page=N&annotation=KEY)) 评论` 同步写 `text/plain`（链接拼法与 `getItemLibraryPath` 的 library/group 分支照抄翻译器），翻译器返回后再用完整结果覆盖并补 `text/html`；`fromText`（划词而非批注）仍然只写 `zotero/annotation`。设置页里"笔记的快捷复制"既可能是虚拟的 Markdown + Rich Text，也可能是纯 Note Markdown，两种都会先同步落一份链接，代价共 +1,171 B。

## 6. 未采纳的可选项（需要用户拍板）

- **彻底去掉 `zotero-plugin-toolkit` 依赖**：实测这份 ESM 产物不可 tree-shaking —— 单独 `import { BasicTool }` 打包结果也是 63,176 B，和全量 `ZoteroToolkit` 完全相同（原因是产物里的 `__export()` 重导出被当作有副作用）。也就是说那 36% 的包体无法靠配置削减，只能自己替代 `UI.createElement`（5 处，简单）、`ProgressWindow`（11 处，可用 `Zotero.ProgressWindow` 重写但要复刻 favicon/标题逻辑）和 `Prompt`（注册 Shift+P 命令，重写风险最高）。收益约 63 KB 原始 / 估计 15–20 KB 压缩后 xpi，代价是动到用户可见的提示气泡和命令面板，因此本次没做。
- **拆分 `splitView.ts`**：按职责切成 sync / zoom / menu / readaloud / session 等模块能显著改善可维护性，但对包体（同一份代码，只是分文件）和运行性能都没有直接收益，且改动面大，建议单独安排。
- **滚动范围缓存**：`scrollHeight/clientHeight` 随缩放、页面模式、面板尺寸变化，缓存失效点难穷举；一旦漏掉就会重现"位置漂移"这类用户明确反感的问题，所以改用第 9 条的单趟读取而不是缓存。

## 7. 验证记录

已实际执行并通过：

- `npx tsc --noEmit`：无错误。
- `npx prettier --check`（改写后复查）+ `npx eslint .`：无问题。
- `NODE_ENV=production npm run build`：产物见上表，29 个文件。
- 真实 Zotero 10 里跑 scaffold 测试：`DISPLAY=:1 ZOTERO_PLUGIN_ZOTERO_BIN_PATH=/opt/zotero/zotero npm test -- --no-watch` → **21 passed**（原有 13 条 + `test/toolkitSurface.test.ts` 4 条 + `test/annotationCopy.test.ts` 4 条：精简后的 toolkit 仍提供 `UI.createElement / Prompt.register / Prompt.unregister / getGlobal / log / unregisterAll`、被包装的 `ProgressWindow` 仍可 `createLine / changeHeadline / setIconURI`、12 个未使用工具确实不在实例上、偏好面板已注册）。`annotationCopy.test.ts` 在真实 Zotero 里建一个 PDF 附件 + 高亮批注，用假 DataTransfer 调用复制回调，四条断言分别是：(1) **事件返回时**（不等待翻译器）`text/plain` 已经等于 Note Markdown 的完整载荷，含 `zotero://open-pdf/library/items/<key>`、`?page=1`、`&annotation=<key>`，并轮询确认异步 `text/html` 到位；(2) 划词复制（`fromText`）只写 `zotero/annotation`，不导出正文；(3) 有评论时顺序是 `“正文” (链接) 评论`，与单独打开文件时 Zotero 复制出的字节完全一致；(4) 把偏好 `export.noteQuickCopy.setting` 改成纯 Note Markdown 后再复制，同步载荷里照样有链接。插件能完成 `addon.data.initialized`，说明 `register.ts` 的两处注册工作正常。
- 应用内探针（跑完即删）确认了接线本身没问题：分屏 reader 的 `internal._onSetDataTransferAnnotations` 是函数、我们的回调收到的是真实批注对象与正确的 `attachmentItemID`、分屏能加载批注且没有异常写进 Zotero debug。反过来说，用合成 `ClipboardEvent` + 假 `DataTransfer` 在测试单元里模拟 Ctrl+C 时，插件侧 `setData` 无法 surfaced（同一位置测试单元自己写就能读到），这条路径不可信，因此才把修复方向定为"事件内同步写载荷"而不是继续调异步回填。另外对照 `resource/reader/reader.js` 核对过分屏里所有会把批注交出来的入口 —— 批注右键菜单复制、拖拽、`pdf_view_PDFView._handleCopy`（Ctrl+C）—— 都经过 `Reader._handleSetDataTransferAnnotations` 再调本插件的回调，所以一处补齐即可覆盖"复制"和"拖出"两种用法。
- 解包 xpi 校验：`autoReconcileSettleMs` 4 处、`Split view: reconcile` 1 处、`prefs-title` 1 处，示例代码字符串 `Open Tab Detected` 0 处（确认删掉的是死代码而非在用功能）。

未覆盖、需要在 Zotero 10.0.1 里手工确认的（与 task #5 相同）：

- 缩放后（工具栏按钮 / Ctrl+滚轮 / Ctrl+=−）继续上下滚动是否仍同步；
- 手势停下后副窗格是否被自动纠正，以及设置页里"自检间隔(ms)"改动是否生效；
- 分屏窗格右键菜单的图标 —— 用户重装 1.3.1 后确认已恢复正常。
- Shift+P 命令面板里的 Split-View 命令、Toast 提示的标题与图标、划词翻译（readerEventBridge）。
- 分屏里右键批注“复制”后粘到 Obsidian：正文后应带 `([pdf](zotero://open-pdf/…))`，点击能跳到该批注（链接是否出现还取决于 Zotero 设置 → 导出格式 → “笔记的快捷复制”里勾选了“添加应用链接”）。**必须先装目录根上的 `split-view-sync-reader-1.3.2.xpi`**，并在工具 → 插件里核对版本号是 1.3.2 —— 之前安装不生效的原因是构建产物一直在隐藏的 `.scaffold/build/` 里，可见路径上没有 `.xpi`，重装时装到的是不含该修复的旧包。

原始目录 `zotero-split-sync-z10`、上游两个插件目录以及 Zotero 配置均未改动；lite 目录只是复用 z10 的 `node_modules`（符号链接，不写入）。
