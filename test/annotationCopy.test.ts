import { assert } from "chai";
import { SplitViewFactory } from "../src/modules/splitView";

/**
 * Copying an annotation out of a split-view reader has to produce the same
 * payload Zotero's own reader produces, including the `zotero://open-pdf` link
 * the Note Markdown translator appends. External tools (Obsidian and friends)
 * rely on that link to jump to the annotation, so the whole
 * `onSetDataTransferAnnotations` path is pinned here.
 */
describe("annotation copy", function () {
  this.timeout(60000);

  const RECTS = [[72, 72, 300, 90]];
  let attachmentID: number;
  let attachmentKey: string;
  let annotationKey: string;

  async function createFixture() {
    const attachment = new Zotero.Item("attachment");
    attachment.libraryID = Zotero.Libraries.userLibraryID;
    attachment.attachmentLinkMode = Zotero.Attachments.LINK_MODE_IMPORTED_URL;
    attachment.attachmentContentType = "application/pdf";
    attachment.setField("title", "split-copy-reader");
    attachment.setField("url", "https://example.org/split-copy.pdf");
    attachmentID = (await attachment.saveTx()) as number;
    attachmentKey = Zotero.Items.get(attachmentID).key;

    const annotation = new Zotero.Item("annotation");
    annotation.libraryID = Zotero.Libraries.userLibraryID;
    annotation.parentID = attachmentID;
    annotation.annotationType = "highlight";
    annotation.annotationText = "copied annotation text";
    // Zotero's Annotation class normally derives this; the generic Item path
    // used here has to provide a valid PDF sortIndex ("page|y|x").
    annotation.annotationSortIndex = "00001|000072|00000" as never;
    annotation.annotationPosition = JSON.stringify({
      pageIndex: 0,
      rects: RECTS,
    });
    const savedID = (await annotation.saveTx()) as number;
    annotationKey = Zotero.Items.get(savedID).key;
  }

  function readerAnnotationJSON() {
    return {
      id: annotationKey,
      type: "highlight",
      text: "copied annotation text",
      color: "#ffd400",
      comment: "",
      image: "",
      position: { pageIndex: 0, rects: RECTS },
      pageLabel: "1",
      tags: [],
    };
  }

  // Quick Copy exports run with Translate.noWait, so they only succeed once the
  // Note translators' code is cached — which Zotero does during startup. Tests
  // can start before that finishes, so preload the same way here.
  async function preloadNoteTranslators() {
    const translators = Zotero.Translators as unknown as {
      init: () => Promise<void>;
      get: (id: string) => any;
      getCodeForTranslator: (translator: any) => Promise<void>;
      TRANSLATOR_ID_NOTE_MARKDOWN: string;
      TRANSLATOR_ID_NOTE_HTML: string;
    };
    await translators.init();
    for (const id of [
      translators.TRANSLATOR_ID_NOTE_MARKDOWN,
      translators.TRANSLATOR_ID_NOTE_HTML,
    ]) {
      const translator = translators.get(id);
      translator.cacheCode = true;
      await translators.getCodeForTranslator(translator);
    }
  }

  before(async function () {
    await createFixture();
    await preloadNoteTranslators();
  });

  after(async function () {
    if (attachmentID) {
      await Zotero.Items.erase(attachmentID);
    }
  });

  it("writes Quick Copy payload with an app link for copied annotations", async function () {
    const payload: Record<string, string> = {};
    const dataTransfer = {
      setData: (flavor: string, value: string) => {
        payload[flavor] = value;
      },
    };

    (SplitViewFactory as any).setDataTransferAnnotations(
      dataTransfer,
      [readerAnnotationJSON()],
      false,
      attachmentID,
    );

    const stored = JSON.parse(payload["zotero/annotation"]);
    assert.equal(
      stored[0].attachmentItemID,
      attachmentID,
      "attachment item id",
    );

    // Zotero's translators answer asynchronously, and a clipboard write that
    // lands after the copy event is not guaranteed to reach the system
    // clipboard, so the payload has to be there synchronously too.
    assert.equal(
      payload["text/plain"],
      `“copied annotation text” ([pdf](zotero://open-pdf/library/items/${attachmentKey}?page=1&annotation=${annotationKey}))`,
      "synchronous payload carries the app link",
    );

    // The Markdown/HTML translators run asynchronously.
    const deadline = Date.now() + 30000;
    while (!payload["text/html"] && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    const markdown = payload["text/plain"];
    assert.isDefined(markdown, "text/plain was never set");
    assert.include(markdown, "copied annotation text", "annotation text");
    assert.include(
      markdown,
      `zotero://open-pdf/library/items/${attachmentKey}`,
      "open-pdf link",
    );
    assert.include(markdown, "?page=1", "page target");
    assert.include(
      markdown,
      `&annotation=${annotationKey}`,
      "annotation target",
    );
    assert.isDefined(payload["text/html"], "text/html payload");
  });

  it("keeps plain-text selection copies free of an exported body", async function () {
    const payload: Record<string, string> = {};
    const dataTransfer = {
      setData: (flavor: string, value: string) => {
        payload[flavor] = value;
      },
    };

    (SplitViewFactory as any).setDataTransferAnnotations(
      dataTransfer,
      [readerAnnotationJSON()],
      true,
      attachmentID,
    );

    assert.equal(
      Object.keys(payload).join(","),
      "zotero/annotation",
      "only the annotation flavor is set when copying selected text",
    );
  });

  it("places the app link between the quoted text and the comment", async function () {
    const payload: Record<string, string> = {};
    const dataTransfer = {
      setData: (flavor: string, value: string) => {
        payload[flavor] = value;
      },
    };
    const annotation = readerAnnotationJSON();
    annotation.comment = "Sample comment with 中文";

    (SplitViewFactory as any).setDataTransferAnnotations(
      dataTransfer,
      [annotation],
      false,
      attachmentID,
    );

    assert.equal(
      payload["text/plain"],
      `“copied annotation text” ([pdf](zotero://open-pdf/library/items/${attachmentKey}?page=1&annotation=${annotationKey})) Sample comment with 中文`,
      "payload matches what Zotero copies from a single-file reader",
    );
  });

  // The synchronous payload must not depend on which markdown flavour the user
  // picked in 设置 → 导出 → 笔记的快捷复制: "Markdown + Rich Text" is the
  // default, but plain "Note Markdown" is selectable and only ever filled in
  // asynchronously.
  it("writes the synchronous payload for the plain Note Markdown note format", async function () {
    const pref = "export.noteQuickCopy.setting";
    let previous: string | undefined;
    try {
      previous = Zotero.Prefs.get(pref) as string;
    } catch {
      previous = undefined;
    }

    const payload: Record<string, string> = {};
    const dataTransfer = {
      setData: (flavor: string, value: string) => {
        payload[flavor] = value;
      },
    };

    try {
      Zotero.Prefs.set(
        pref,
        JSON.stringify({
          mode: "export",
          id: (Zotero as any).Translators.TRANSLATOR_ID_NOTE_MARKDOWN,
          options: { includeAppLinks: true },
        }),
      );
      (SplitViewFactory as any).setDataTransferAnnotations(
        dataTransfer,
        [readerAnnotationJSON()],
        false,
        attachmentID,
      );

      assert.equal(
        payload["text/plain"],
        `“copied annotation text” ([pdf](zotero://open-pdf/library/items/${attachmentKey}?page=1&annotation=${annotationKey}))`,
        "link present without waiting for the translator",
      );
    } finally {
      if (previous === undefined) {
        Zotero.Prefs.reset(pref);
      } else {
        Zotero.Prefs.set(pref, previous);
      }
    }
  });
});
