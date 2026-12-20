# 体积与性能优化分析

分析对象：`zotero-split-view-reader`（`split-view-sync-reader` v1.5.0）。
数据均为实测：`du` / `stat` / `unzip -l` / `esbuild --metafile`，构建环境为 `NODE_ENV=production npm run build`（zotero-plugin-scaffold 0.8.2 + esbuild 0.25.12，目标 `firefox115`）。

## 1. 结果对比

| 指标                                | 优化前基线 | v1.3.2    | v1.5.0    |
| ----------------------------------- | ---------- | --------- | --------- |
| 发布包 `split-view-sync-reader.xpi` | 93,093 B   | 62,228 B  | 64,610 B  |
| 包内主脚本 `content/scripts/*.js`   | 387,551 B  | 176,333 B | 176,518 B |
| xpi 解压后总字节                    | 414,650 B  | 203,432 B | 207,510 B |
| 包内文件数                          | 29         | 29        | 26        |

脚本体积变化步骤：

| 步骤                                           | 打包脚本字节 | 说明                                                 |
| ---------------------------------------------- | ------------ | ---------------------------------------------------- |
| 基线                                           | 387,551      | 未压缩，含模板示例代码                               |
| 开启 esbuild `minify`                          | 186,143      | −52%，零代码改动                                     |
| 删除示例模块 + 精简 toolkit 实例               | 173,135      | −7%（相对上一步）                                    |
| 热路径改造（新增缓存与自检逻辑）               | 173,995      | +0.5%，用体积换事件成本                              |
| 补齐分屏批注复制回调                           | 175,162      | +0.7%，复制批注恢复 `zotero://open-pdf` 链接         |
| 复制载荷改为同步写入（"Markdown + Rich Text"） | 176,244      | +0.6%，翻译器异步回填丢失时链接仍然可用              |
| 同步写入同样覆盖纯 Note Markdown 格式          | 176,333      | +0.05%                                               |
| v1.4.x–v1.5.0 模块化与交互增强                 | 176,518      | 新增 eventBus 缩放、页码同步、单标签偏移与快捷键控制 |

## 2. 发布包构成（v1.5.0 xpi 内部，共 26 个文件）

| 内容                                                                                              | 字节    | 占解压后 |
| ------------------------------------------------------------------------------------------------- | ------- | -------- |
| `content/scripts/split-view-sync-reader.js`                                                       | 176,518 | 85.1%    |
| 其余全部（`preferences.xhtml`、11 个图标、4 个 ftl、`bootstrap.js`、`manifest.json`、`prefs.js`） | 30,992  | 14.9%    |

注：v1.5.0 已移除未使用的模板残留 `zoteroPane.css` 与 `mainWindow.ftl`，并清理了 `addon.ftl` 中的模板示例词条。

## 3. 打包脚本来源归因（历史基线 `esbuild --metafile`）

| 来源                                                                                   | 字节    | 占比  |
| -------------------------------------------------------------------------------------- | ------- | ----- |
| 分屏核心（现拆分为 `src/modules/splitView/*.ts`）                                      | 102,981 | 59.2% |
| `node_modules/zotero-plugin-toolkit/dist/index.js`                                     | 63,093  | 36.3% |
| `preferenceScript.ts`                                                                  | 2,152   | 1.2%  |
| `splitTabTitle.ts`                                                                     | 1,375   | 0.8%  |
| `hooks.ts`                                                                             | 1,099   | 0.6%  |
| `ztoolkit.ts`                                                                          | 894     | 0.5%  |
| 其余（`locale` `register` `readerEventBridge` `index` `prefs` `addon` `package.json`） | 2,417   | 1.4%  |

## 4. 架构分层（v1.5.0）

```
addon/                     打包期静态资源，原样进 xpi
  manifest.json            Manifest V2，strict_min_version 8.0.0，strict_max_version 10.*
  bootstrap.js             registerChrome 把 content/ 挂到 chrome://<addonRef>/
  prefs.js                 默认值，构建时加 extensions.zotero.<addonRef>. 前缀
  content/preferences.xhtml, content/icons/*, locale/*
src/
  index.ts                 引导：建 BasicTool、把 window/ztoolkit/addon 定义成懒全局
  addon.ts                 Addon 实例（data.config / data.ztoolkit / hooks / api）
  hooks.ts                 生命周期分发（startup / window load & unload / shutdown / notify / prefs）
  modules/
    splitView.ts                静态门面（105 行），保持对外接口兼容
    splitView/
      types.ts                  共享类型与 SplitTabState（123 行）
      state.ts                  集中状态 store、容器/监听器追踪（314 行）
      bridge.ts                 批注复制载荷、同 PDF 批注/选区同步、Read Aloud（934 行）
      session.ts                tab lookup、tab 标题、会话数据与 viewState I/O（917 行）
      sync.ts                   滚动/缩放/页码同步、单标签模式切换、手势自检、快捷键（1,269 行）
      ui.ts                     工具栏按钮与主视图指示、右键菜单、分隔条、Shift+P（2,166 行）
      lifecycle.ts              创建/切换/交换/分离/回退、会话恢复、窗口与全局生命周期（2,452 行）
    preferenceScript.ts         设置页控件绑定
    register.ts                 偏好面板注册 + Zotero.Notifier 观察者
  utils/                        prefs / locale / ztoolkit / readerEventBridge / splitTabTitle / window
```

`splitView` 子模块保持严格单向依赖（`types` → `state` → `bridge` → `session` → `sync` → `ui` → `lifecycle` → `splitView.ts`），无循环导入。

## 5. 主要优化项

体积侧：

1. **`zotero-plugin.config.ts` 打开 `minify` + `legalComments: "none"`**：这一项贡献了约 −52% 的主脚本缩减；日志字符串与运行语义不变。
2. **模板示例模块精简为 `src/modules/register.ts`**：移除 866 行未使用的 `examples.ts`，仅保留 `registerPreferencePane` 与 `registerNotifier`。
3. **精简 `MyToolkit`**：仅挂载 `UI`、`Prompt`、`ProgressWindow` 三个实际用到的工具，移除其余 12 个未注册工具。
4. **移除模板残留**：删除 `addon/content/zoteroPane.css`、`mainWindow.ftl` 与 `addon.ftl` 中的示例词条。

性能与稳定性侧：

5. **自检去抖改为"移动截止时间"模型**：滚动事件只更新 `reconcileDueAt`，避免每次事件 `clearTimeout` + `setTimeout`。
6. **主窗口引用按标签缓存**：`SplitTabState.mainWindow` 避免在滚动/缩放热路径上反复枚举窗口。
7. **偏好值观察者镜像**：`autoReconcile`、`autoReconcileSettleMs`、`syncMode`、`pageSyncOffset`、`enableShortcuts` 镜像到 `splitViewStore`，热路径不查 `Zotero.Prefs`。
8. **滚动几何单趟读取**：`computeSyncTargets` 每帧仅读取一次滚动属性，减少跨 compartment layout flush。
9. **工具栏 `MutationObserver` 收窄与早退**：按钮就绪后仅观察 `.toolbar`，已挂载时立即早退避免无意义 Fluent 查询。
10. **按 `side` 精准清理监听器**：`replaceBrowser` 同时卸载旧 iframe/window 监听器及 PDF.js `eventBus` 订阅。
11. **`onNotify` 调试日志限制在非 production**：减少后台同步期间的 debug 输出开销。

## 6. 未采纳的可选项

- **彻底移除 `zotero-plugin-toolkit` 依赖**：其 ESM 产物因 `__export()` 重导出不可 tree-shaking（单独导入 `BasicTool` 仍占 ~63 KB）。替换 `Prompt` 风险较高，暂不优先处理。
- **滚动范围缓存**：`scrollHeight/clientHeight` 随缩放、页面模式、面板尺寸变化，失效点难以穷举，采用单趟读取更稳妥。

## 7. 验证方式

- 纯 Node 单元测试：`npm run test:unit`（`splitTabTitle` + `readerEventBridge`，共 12 项通过）。
- 构建与静态检查：`npm run lint:check`、`NODE_ENV=production npm run build`（含 `tsc --noEmit`）。
- 真实 Zotero 集成测试（需本机安装 Zotero 与显示环境）：`DISPLAY=:1 ZOTERO_PLUGIN_ZOTERO_BIN_PATH=/opt/zotero/zotero npm test -- --no-watch`（覆盖 `startup`、`toolkitSurface`、`annotationCopy`、`syncMode` 与 `splitViewIntegration`）。
