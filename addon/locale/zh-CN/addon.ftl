prefs-title = Split-View Reader
splitview-menu-label = 分屏阅读器
splitview-dialog-title = 分屏视图
splitview-btn-open = 打开
splitview-btn-cancel = 取消
splitview-loaded = 已加载
splitview-no-open-pdf = 未找到已打开的 PDF
splitview-close-menu-label = 关闭此视图
splitview-searching = 搜索 PDF 中...
splitview-not-found = 未找到 PDF
splitview-set-primary =
    { $state ->
        [current] 取消主视图
        [none] 设为主视图
       *[other] 设为主视图
    }
splitview-primary-set = 已设为主视图
splitview-closed = 分屏视图已关闭
splitview-same-pdf-loaded = 同文件分屏已加载
splitview-sync-position =
    { $side ->
        [left] 使此视图与左侧视图一致
        [right] 使此视图与右侧视图一致
       *[other] 使视图位置和缩放一致
    }
splitview-position-synced = 位置和缩放已同步
splitview-last-page-reached =
    { $side ->
        [left] 左侧视图已到达最后一页
        [right] 右侧视图已到达最后一页
       *[other] 该视图已到达最后一页
    }
splitview-separate-views = 分离视图
splitview-open-another = 更换此视图中的 PDF
splitview-swap-pdf = 交换 PDF
splitview-command-label = 分屏阅读器
splitview-select-first-pdf = 选择已打开的 PDF 或输入文字搜索
splitview-select-second-pdf = 选择第二篇 PDF 或输入文字搜索，或按 Esc 退出
splitview-sync-toggle =
    { $state ->
        [primary] 主视图（同步已开启）：点击解除左右同步（自由滑动）
        [secondary] 副视图（跟随主视图）：点击解除左右同步（自由滑动）
        [on] 同步已开启：点击解除左右同步（自由滑动）
       *[off] 自由滑动中：点击恢复左右同步并立即对齐
    }
splitview-sync-mode-tooltip =
    { $mode ->
        [page] 页码同步（偏移 { $offset }）：点击切回滚动同步，Shift+点击以当前双侧页码差设为偏移
       *[scroll] 滚动同步：点击切换为页码同步，Shift+点击以当前双侧页码差设为偏移
    }
splitview-switch-to-page-mode = 本标签切换为页码同步
splitview-switch-to-scroll-mode = 本标签切换为滚动同步
splitview-align-page-offset = 以当前双侧页码差设为页码偏移
splitview-mode-switched-scroll = 本标签已切换为滚动同步
splitview-mode-switched-page = 本标签已切换为页码同步（偏移 { $offset }）
splitview-page-offset-aligned = 已按当前页码对齐（偏移 { $offset }）
