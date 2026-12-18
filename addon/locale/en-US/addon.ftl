prefs-title = Split-View Reader
splitview-menu-label = Split-View Reader
splitview-dialog-title = Split View
splitview-btn-open = Open
splitview-btn-cancel = Cancel
splitview-loaded = Loaded
splitview-no-open-pdf = No open PDF found
splitview-close-menu-label = Close This View
splitview-searching = Searching PDFs...
splitview-not-found = No PDF found
splitview-set-primary =
    { $state ->
        [current] Unset Primary View
        [none] Set as Primary View
       *[other] Set as Primary View
    }
splitview-primary-set = Set as primary view
splitview-closed = Split view closed
splitview-same-pdf-loaded = Same PDF split view loaded
splitview-sync-position =
    { $side ->
        [left] Match This View to Left View
        [right] Match This View to Right View
       *[other] Match View Position & Zoom
    }
splitview-position-synced = Position and zoom synced
splitview-last-page-reached =
    { $side ->
        [left] Left view has reached the last page
        [right] Right view has reached the last page
       *[other] The view has reached the last page
    }
splitview-separate-views = Separate Views
splitview-open-another = Change PDF in This View
splitview-swap-pdf = Swap PDFs
splitview-command-label = Split View Reader
splitview-select-first-pdf = Select open PDF or type to search
splitview-select-second-pdf = Select second PDF or type to search, or Esc to exit
splitview-sync-toggle =
    { $state ->
        [primary] Primary View (Sync ON): Click to unlock free scrolling
        [secondary] Secondary View (Following Primary): Click to unlock free scrolling
        [on] Sync ON: Click to unlock free scrolling
       *[off] Free scrolling: Click to re-enable sync & align
    }
splitview-sync-mode-tooltip =
    { $mode ->
        [page] Page sync (offset { $offset }): Click to switch to Scroll sync, Shift+Click to align current pages
       *[scroll] Scroll sync: Click to switch to Page sync, Shift+Click to align current pages as offset
    }
splitview-switch-to-page-mode = Switch This Tab to Page Sync
splitview-switch-to-scroll-mode = Switch This Tab to Scroll Sync
splitview-align-page-offset = Align Current Pages as Page Offset
splitview-mode-switched-scroll = This tab switched to Scroll sync
splitview-mode-switched-page = This tab switched to Page sync (offset { $offset })
splitview-page-offset-aligned = Page sync aligned (offset { $offset })
