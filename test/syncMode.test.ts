import { assert } from "chai";
import { SplitViewFactory } from "../src/modules/splitView";
import { getPref } from "../src/utils/prefs";

/**
 * The 1.4.0 sync-mode surface: the page-locked mode ships with safe defaults
 * ("scroll" mapping, zero page offset), the pref observers have mirrored them
 * into the static cache the hot path reads, and the settings applier the
 * preference pane calls is exposed on the factory. The gesture-side fields of
 * the self-check are pinned so a refactor cannot drop them silently.
 */
describe("sync mode", function () {
  it("defaults to scroll mapping with a zero page offset", function () {
    assert.equal(getPref("syncMode"), "scroll");
    assert.equal(getPref("pageSyncOffset"), 0);
  });

  it("mirrors the sync-mode prefs into the static cache", function () {
    // registerPrefObservers() refreshes the cache at startup, so the values
    // read here prove the observers ran for the new keys.
    const factory = SplitViewFactory as any;
    assert.equal(factory.syncModeCache, "scroll");
    assert.equal(factory.pageSyncOffsetCache, 0);
  });

  it("exposes the settings applier used by the preference pane", function () {
    assert.isFunction(SplitViewFactory.applySyncModeSettings);
    assert.doesNotThrow(() => SplitViewFactory.applySyncModeSettings());
  });

  it("keeps the event-bus and gesture-side surfaces on the state", function () {
    const factory = SplitViewFactory as any;
    assert.isFunction(factory.setupZoomSyncForBrowser);
    assert.isFunction(factory.setupPdfJsEventListeners);
    assert.isFunction(factory.handlePrimaryPageChange);
    assert.isFunction(factory.syncPagePositionNow);
    assert.isFunction(factory.scheduleReconcile);
    assert.strictEqual(
      factory.scheduleReconcile.length,
      2,
      "gestureSide parameter",
    );
  });

  describe("toolbar sync toggle", function () {
    it("exposes toolbar sync toggle helpers on SplitViewFactory", function () {
      const factory = SplitViewFactory as any;
      assert.isFunction(factory.toggleSync);
      assert.isFunction(factory.alignSecondaryToPrimaryNow);
      assert.isFunction(factory.updateToolbarSyncButtons);
      assert.isFunction(factory.getSyncToggleTooltip);
    });

    it("returns distinct localized tooltips for synced and unlocked states", function () {
      const factory = SplitViewFactory as any;
      const onTip = factory.getSyncToggleTooltip(true);
      const offTip = factory.getSyncToggleTooltip(false);
      assert.isString(onTip);
      assert.isString(offTip);
      assert.isNotEmpty(onTip);
      assert.isNotEmpty(offTip);
      assert.notEqual(onTip, offTip);
    });

    it("toggles sync off for free scrolling and aligns immediately when toggled back on", function () {
      const factory = SplitViewFactory as any;
      const mainWin = Zotero.getMainWindow();
      const doc = mainWin.document;
      const tabID = "__test_toolbar_sync_toggle_tab__";

      const createMockButton = (id: string) => {
        const btn = doc.createElement("button");
        btn.id = id;
        btn.className = "toolbar-button split-view-sync-button is-synced";
        btn.setAttribute("aria-pressed", "true");
        btn.setAttribute("data-synced", "true");
        return btn;
      };

      const leftBtn = createMockButton("split-view-sync-toggle-left");
      const rightBtn = createMockButton("split-view-sync-toggle-right");

      const createMockBrowser = (
        side: "left" | "right",
        button: Element,
        container: any,
        viewer: any,
      ) => ({
        isConnected: true,
        contentWindow: {
          document: {
            getElementById: (id: string) =>
              id === `split-view-sync-toggle-${side}` ? button : null,
            querySelector: (selector: string) =>
              selector === "#viewerContainer" ? container : null,
          },
        },
        _reader: {
          _internalReader: {
            _primaryView: {
              _iframeWindow: {
                PDFViewerApplication: {
                  pdfViewer: viewer,
                },
              },
            },
          },
        },
      });

      const leftContainer = {
        scrollTop: 500,
        scrollLeft: 0,
        scrollHeight: 2000,
        clientHeight: 1000,
        scrollWidth: 800,
        clientWidth: 800,
        scrollTo: (left: number, top: number) => {
          leftContainer.scrollLeft = left;
          leftContainer.scrollTop = top;
        },
        removeEventListener: () => undefined,
      };

      const rightContainer = {
        scrollTop: 100,
        scrollLeft: 0,
        scrollHeight: 2000,
        clientHeight: 1000,
        scrollWidth: 800,
        clientWidth: 800,
        scrollTo: (left: number, top: number) => {
          rightContainer.scrollLeft = left;
          rightContainer.scrollTop = top;
        },
        removeEventListener: () => undefined,
      };

      const leftViewer = { currentScale: 1.5 };
      const rightViewer = { currentScale: 1.0 };

      const leftBrowser = createMockBrowser(
        "left",
        leftBtn,
        leftContainer,
        leftViewer,
      );
      const rightBrowser = createMockBrowser(
        "right",
        rightBtn,
        rightContainer,
        rightViewer,
      );

      const origSyncMode = factory.syncModeCache;
      factory.syncModeCache = "scroll";

      factory.stateMap.set(tabID, {
        tabID,
        leftBrowser,
        rightBrowser,
        leftItemID: 1,
        rightItemID: 2,
        leftParentItemID: 10,
        rightParentItemID: 10,
        primarySide: "left",
        lastPrimarySide: "left",
        activeSide: "left",
        scrollHandler: null,
        scrollHandlerBrowser: null,
        secondaryGestureHandler: null,
        gestureHandlerBrowser: null,
        syncPaused: false,
        ctrlPressed: false,
        zoomingCount: 0,
        eventListeners: [],
        timeoutIds: [],
        toolbarCloseObservers: [],
        leftViewerContainer: leftContainer,
        rightViewerContainer: rightContainer,
        splitRatio: 0.5,
        isCleaningUp: false,
        isSamePDF: false,
        scrollSyncRAFPending: false,
        lastScrollSyncTime: 0,
        wheelZoomSyncPending: false,
        resizeTimerId: null,
        reconcileTimerId: null,
        reconcileDueAt: 0,
        pdfJsBusListeners: [],
        pdfJsBusActive: false,
        pageSyncRAFPending: false,
        lastGestureSide: "left",
        lastProgrammaticScrollAt: 0,
        mainWindow: mainWin,
      });

      try {
        // 1. Toggle sync OFF -> primarySide becomes null, lastPrimarySide preserved
        factory.toggleSync(tabID);
        const state = factory.stateMap.get(tabID);
        assert.isNull(state.primarySide);
        assert.equal(state.lastPrimarySide, "left");
        assert.equal(leftBtn.getAttribute("data-synced"), "false");
        assert.equal(rightBtn.getAttribute("data-synced"), "false");
        assert.equal(leftBtn.getAttribute("aria-pressed"), "false");
        assert.isFalse(leftBtn.classList.contains("is-synced"));
        assert.isFalse(rightBtn.classList.contains("is-synced"));

        // 2. Clicking/focusing a pane while unlocked must not re-enable sync
        factory.activateSide(tabID, "right", mainWin);
        assert.isNull(state.primarySide);

        // 3. Toggle sync back ON -> restores primarySide and aligns secondary immediately
        factory.toggleSync(tabID);
        assert.equal(state.primarySide, "left");
        assert.equal(state.lastGestureSide, "left");
        assert.equal(leftBtn.getAttribute("data-synced"), "true");
        assert.equal(rightBtn.getAttribute("data-synced"), "true");
        assert.equal(leftBtn.getAttribute("aria-pressed"), "true");
        assert.isTrue(leftBtn.classList.contains("is-synced"));
        assert.isTrue(rightBtn.classList.contains("is-synced"));
        assert.equal(rightViewer.currentScale, 1.5);
        assert.equal(rightContainer.scrollTop, 500);

        // 4. setPrimarySide (context menu path) keeps toolbar buttons synchronized
        factory.setPrimarySide(tabID, null);
        assert.equal(leftBtn.getAttribute("data-synced"), "false");
        assert.equal(rightBtn.getAttribute("data-synced"), "false");

        factory.setPrimarySide(tabID, "right");
        assert.equal(state.lastPrimarySide, "right");
        assert.equal(leftBtn.getAttribute("data-synced"), "true");
        assert.equal(rightBtn.getAttribute("data-synced"), "true");
      } finally {
        factory.syncModeCache = origSyncMode;
        const state = factory.stateMap.get(tabID);
        if (state) {
          for (const id of state.timeoutIds) {
            try {
              mainWin.clearTimeout(id);
            } catch {
              // ignore
            }
          }
          factory.cancelReconcile(tabID);
          factory.stateMap.delete(tabID);
        }
      }
    });
  });
});
