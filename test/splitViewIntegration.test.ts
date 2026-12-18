import { assert } from "chai";
import { SplitViewFactory } from "../src/modules/splitView";

/**
 * End-to-end integration test in real Zotero with two minimal multi-page PDFs.
 * Verifies split view creation, toolbar buttons, sync unlock/re-lock, per-tab
 * page-offset alignment, PDF swapping without listener leaks, and clean revert
 * back to a single reader tab.
 */
describe("split view integration", function () {
  this.timeout(120000);

  let leftAttachmentID: number | undefined;
  let rightAttachmentID: number | undefined;
  let openedTabID: string | undefined;

  function buildMinimalPdfBytes(pageCount: number): Uint8Array {
    const objects: string[] = [];
    const pageObjIds: number[] = [];

    // 1: Catalog, 2: Pages
    for (let i = 0; i < pageCount; i++) {
      pageObjIds.push(3 + i);
    }

    objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    objects.push(
      `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>\nendobj\n`,
    );

    for (const id of pageObjIds) {
      objects.push(
        `${id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n`,
      );
    }

    let body = "%PDF-1.4\n";
    const offsets: number[] = [0];
    for (const obj of objects) {
      offsets.push(body.length);
      body += obj;
    }

    const xrefStart = body.length;
    body += `xref\n0 ${objects.length + 1}\n`;
    body += "0000000000 65535 f \n";
    for (let i = 1; i <= objects.length; i++) {
      body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    }
    body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

    return new TextEncoder().encode(body);
  }

  async function importTempPdf(name: string, pages: number): Promise<number> {
    const tmpPath = PathUtils.join(
      PathUtils.tempDir,
      `${name}-${Date.now()}.pdf`,
    );
    await IOUtils.write(tmpPath, buildMinimalPdfBytes(pages));
    try {
      const item = await Zotero.Attachments.importFromFile({
        file: tmpPath,
        libraryID: Zotero.Libraries.userLibraryID,
      });
      return item.id;
    } finally {
      try {
        await IOUtils.remove(tmpPath);
      } catch {
        // ignore cleanup failure
      }
    }
  }

  before(async function () {
    leftAttachmentID = await importTempPdf("split-left", 3);
    rightAttachmentID = await importTempPdf("split-right", 4);
  });

  after(async function () {
    const win = Zotero.getMainWindow();
    const Zotero_Tabs = (win as any)?.Zotero_Tabs;
    if (openedTabID) {
      try {
        Zotero_Tabs?.close(openedTabID);
      } catch {
        // ignore
      }
    }
    for (const id of [leftAttachmentID, rightAttachmentID]) {
      if (id) {
        try {
          await Zotero.Items.erase(id);
        } catch {
          // ignore
        }
      }
    }
  });

  it("opens two real PDFs in split view, syncs/unlocks, aligns pages, swaps, and reverts cleanly", async function () {
    assert.isDefined(leftAttachmentID);
    assert.isDefined(rightAttachmentID);

    const reader = await Zotero.Reader.open(leftAttachmentID!);
    assert.isDefined(reader);
    openedTabID = reader!.tabID;
    await (reader as any)._initPromise;

    const rightItem = Zotero.Items.get(rightAttachmentID!);
    await (SplitViewFactory as any).convertToSplitView(reader, rightItem);

    const state = SplitViewFactory.stateMap.get(openedTabID);
    assert.isDefined(state);
    assert.equal(state!.leftItemID, leftAttachmentID);
    assert.equal(state!.rightItemID, rightAttachmentID);

    // Wait briefly for toolbar buttons and eventBus wiring
    await new Promise((resolve) => setTimeout(resolve, 600));

    const leftDoc = (state!.leftBrowser.contentWindow as any)?.wrappedJSObject
      ?.document;
    assert.isNotNull(leftDoc?.getElementById("split-view-sync-toggle-left"));
    assert.isNotNull(leftDoc?.getElementById("split-view-mode-toggle-left"));
    assert.isNotNull(leftDoc?.getElementById("split-view-close-left"));

    // Toggle sync off and back on
    (SplitViewFactory as any).toggleSync(openedTabID);
    assert.isNull(state!.primarySide);
    (SplitViewFactory as any).toggleSync(openedTabID);
    assert.equal(state!.primarySide, "left");

    // Toggle per-tab sync mode and align current pages as offset
    (SplitViewFactory as any).toggleTabSyncMode(openedTabID);
    assert.equal(state!.syncModeOverride, "page");
    (SplitViewFactory as any).alignCurrentPagesAsOffset(openedTabID);
    assert.equal(state!.pageSyncOffsetOverride, 0);

    // Swap PDFs and confirm old browser listeners were replaced cleanly
    const listenerCountBeforeSwap = state!.eventListeners.length;
    await (SplitViewFactory as any).swapPDFs(openedTabID);
    const swappedState = SplitViewFactory.stateMap.get(openedTabID);
    assert.equal(swappedState!.leftItemID, rightAttachmentID);
    assert.equal(swappedState!.rightItemID, leftAttachmentID);
    assert.isAtMost(
      swappedState!.eventListeners.length,
      listenerCountBeforeSwap + 4,
    );

    // Revert back to single reader
    await (SplitViewFactory as any).revertToSingleReader(openedTabID, "right");
    assert.isUndefined(SplitViewFactory.stateMap.get(openedTabID));
    openedTabID = undefined;
  });
});
