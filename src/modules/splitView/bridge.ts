import {
  getActiveSplitReaderInfoByBrowser,
  getBrowserBySide,
  getInternalReaderFromBrowser,
  getReaderSideByBrowser,
  splitViewStore,
} from "./state";
import type { SplitSide, SplitTabState } from "./types";

const wrappedAnnotationManagers = new WeakSet<object>();
const wrappedSelectionReaders = new WeakSet<object>();

// =========================================================================
// Annotation Copy & Same-PDF Sync
// =========================================================================

export function setDataTransferAnnotations(
  dataTransfer: any,
  annotations: any[],
  fromText: boolean,
  attachmentItemID: number,
): void {
  try {
    const raw = annotations ?? [];
    const list: any[] = JSON.parse(
      JSON.stringify(Array.isArray(raw) ? raw : [raw]),
    );
    for (const annotation of list) {
      annotation.attachmentItemID = attachmentItemID;
    }
    dataTransfer.setData("zotero/annotation", JSON.stringify(list));
    if (fromText) return;
    const items = [(Zotero as any).QuickCopy.annotationsToNote(list)] as any[];
    let format = (Zotero as any).QuickCopy.getNoteFormat();
    format = (Zotero as any).QuickCopy.unserializeSetting(format);
    if (format.mode !== "export") return;

    const setPlain = (str: string) =>
      dataTransfer.setData("text/plain", str.replace(/\r\n/g, "\n"));

    const isMarkdownAndRichText =
      format.id ===
      (Zotero as any).Translators.TRANSLATOR_ID_MARKDOWN_AND_RICH_TEXT;
    const isNoteMarkdown =
      format.id === (Zotero as any).Translators.TRANSLATOR_ID_NOTE_MARKDOWN;

    if (isMarkdownAndRichText || isNoteMarkdown) {
      const options = isMarkdownAndRichText
        ? format.markdownOptions
        : format.options;
      setPlain(
        getAnnotationCopyText(
          list,
          attachmentItemID,
          options?.includeAppLinks !== false,
        ),
      );
    }

    if (isMarkdownAndRichText) {
      const markdownFormat = {
        mode: "export",
        id: (Zotero as any).Translators.TRANSLATOR_ID_NOTE_MARKDOWN,
        options: format.markdownOptions,
      };
      const htmlFormat = {
        mode: "export",
        id: (Zotero as any).Translators.TRANSLATOR_ID_NOTE_HTML,
        options: format.htmlOptions,
      };
      (Zotero as any).QuickCopy.getContentFromItems(
        items,
        markdownFormat,
        (obj: any, worked: boolean) => {
          if (!worked) return;
          setPlain(obj.string);
          (Zotero as any).QuickCopy.getContentFromItems(
            items,
            htmlFormat,
            (obj2: any, worked2: boolean) => {
              if (!worked2) return;
              dataTransfer.setData(
                "text/html",
                obj2.string.replace(/\r\n/g, "\n"),
              );
            },
          );
        },
      );
      return;
    }

    (Zotero as any).QuickCopy.getContentFromItems(
      items,
      format,
      (obj: any, worked: boolean) => {
        if (!worked) return;
        let text = obj.string.replace(/\r\n/g, "\n");
        if (format.id === (Zotero as any).Translators.TRANSLATOR_ID_NOTE_HTML) {
          const Parser = (Zotero.getMainWindow() as any).DOMParser;
          const doc = new Parser().parseFromString(text, "text/html");
          text = doc.body.innerHTML;
        }
        dataTransfer.setData("text/plain", text);
      },
    );
  } catch (e) {
    Zotero.logError(e as Error);
  }
}

export function getAnnotationCopyText(
  annotations: any[],
  attachmentItemID: number,
  includeAppLinks: boolean,
): string {
  return annotations
    .map((annotation) => {
      let text = annotation.text?.trim() ? `“${annotation.text.trim()}”` : "";
      if (includeAppLinks) {
        const link = getAnnotationAppLink(
          attachmentItemID,
          annotation.position,
          annotation.id,
        );
        if (link) text += text ? ` (${link})` : `(${link})`;
      }
      const comment = annotation.comment?.trim();
      if (comment) {
        if (text) text += comment.includes("\n") ? "\n" : " ";
        text += comment;
      }
      return text;
    })
    .filter(Boolean)
    .join("\n\n");
}

export function getAnnotationAppLink(
  attachmentItemID: number,
  position: any,
  annotationKey: string,
): string {
  if (!position || typeof position !== "object") return "";
  const item = Zotero.Items.get(attachmentItemID);
  if (!item) return "";
  let uri: string;
  let label: string;
  if (position.type === "FragmentSelector") {
    uri = `zotero://open-pdf/${getItemLibraryPath(item)}?cfi=${encodeURIComponent(position.value)}`;
    label = "epub";
  } else if (position.type === "CssSelector") {
    uri = `zotero://open-pdf/${getItemLibraryPath(item)}?sel=${encodeURIComponent(position.value)}`;
    label = "snapshot";
  } else {
    uri = `zotero://open-pdf/${getItemLibraryPath(item)}?page=${(position.pageIndex ?? 0) + 1}`;
    label = "pdf";
  }
  if (annotationKey) uri += `&annotation=${annotationKey}`;
  return `[${label}](${uri})`;
}

function getItemLibraryPath(item: Zotero.Item): string {
  if (item.libraryID === Zotero.Libraries.userLibraryID) {
    return `library/items/${item.key}`;
  }
  const groupID = (Zotero.Libraries as any).get(item.libraryID)?.groupID;
  return `groups/${groupID}/items/${item.key}`;
}

export function setupAnnotationManagerSync(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || !state.isSamePDF) return;

  const leftReader = getInternalReaderFromBrowser(state.leftBrowser);
  const rightReader = getInternalReaderFromBrowser(state.rightBrowser);
  if (!leftReader || !rightReader) return;

  const leftAM = leftReader._annotationManager;
  const rightAM = rightReader._annotationManager;
  if (!leftAM || !rightAM) return;
  if (
    wrappedAnnotationManagers.has(leftAM) &&
    wrappedAnnotationManagers.has(rightAM)
  ) {
    return;
  }

  let isSyncing = false;
  const origLeftRender = leftAM.render;
  const origRightRender = rightAM.render;

  if (!wrappedAnnotationManagers.has(leftAM)) {
    wrappedAnnotationManagers.add(leftAM);
    leftAM.render = () => {
      origLeftRender();
      const s = splitViewStore.stateMap.get(tabID);
      if (!isSyncing && s?.isSamePDF && !s.isCleaningUp) {
        isSyncing = true;
        try {
          const serialized = JSON.stringify(leftAM._annotations);
          const parsed = JSON.parse(serialized);
          const rightWin = s.rightBrowser.contentWindow;
          rightAM._annotations = rightWin
            ? Components.utils.cloneInto(parsed, rightWin, {
                wrapReflectors: true,
              })
            : parsed;
          origRightRender();
        } catch (e) {
          Zotero.debug(`Split view: annotation sync left→right error: ${e}`);
        } finally {
          isSyncing = false;
        }
      }
    };
  }

  if (!wrappedAnnotationManagers.has(rightAM)) {
    wrappedAnnotationManagers.add(rightAM);
    rightAM.render = () => {
      origRightRender();
      const s = splitViewStore.stateMap.get(tabID);
      if (!isSyncing && s?.isSamePDF && !s.isCleaningUp) {
        isSyncing = true;
        try {
          const serialized = JSON.stringify(rightAM._annotations);
          const parsed = JSON.parse(serialized);
          const leftWin = s.leftBrowser.contentWindow;
          leftAM._annotations = leftWin
            ? Components.utils.cloneInto(parsed, leftWin, {
                wrapReflectors: true,
              })
            : parsed;
          origLeftRender();
        } catch (e) {
          Zotero.debug(`Split view: annotation sync right→left error: ${e}`);
        } finally {
          isSyncing = false;
        }
      }
    };
  }

  Zotero.debug("Split view: annotation manager sync hooks installed");
}

export function setupSelectionSync(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || !state.isSamePDF) return;

  const cloneForBrowser = (browser: XULBrowserElement, data: any) => {
    try {
      const win = browser.contentWindow;
      if (!win) return data;
      return Components.utils.cloneInto(data, win, { wrapReflectors: true });
    } catch {
      return data;
    }
  };

  const setupObserver = (browser: XULBrowserElement, isLeft: boolean) => {
    try {
      const internalReader = getInternalReaderFromBrowser(browser);
      if (!internalReader || wrappedSelectionReaders.has(internalReader)) {
        return;
      }

      const originalSetSelectedAnnotationIDs =
        internalReader.setSelectedAnnotationIDs?.bind(internalReader);
      if (originalSetSelectedAnnotationIDs) {
        wrappedSelectionReaders.add(internalReader);
        internalReader.setSelectedAnnotationIDs = (ids: string[]) => {
          originalSetSelectedAnnotationIDs(ids);

          const s = splitViewStore.stateMap.get(tabID);
          if (s?.isSamePDF && !s.isSyncingSelection && !s.isCleaningUp) {
            s.isSyncingSelection = true;
            try {
              const otherBrowser = isLeft ? s.rightBrowser : s.leftBrowser;
              const otherReader = getInternalReaderFromBrowser(otherBrowser);
              if (otherReader?.setSelectedAnnotationIDs) {
                const clonedIds = cloneForBrowser(
                  otherBrowser,
                  Array.from(ids),
                );
                otherReader.setSelectedAnnotationIDs(clonedIds);
              }
            } finally {
              const s2 = splitViewStore.stateMap.get(tabID);
              if (s2) {
                s2.isSyncingSelection = false;
              }
            }
          }
        };
      }
    } catch {
      // Ignore errors
    }
  };

  setupObserver(state.leftBrowser, true);
  setupObserver(state.rightBrowser, false);
}

export function addAnnotationsToActiveNote(
  item: Zotero.Item,
  annotations: any[],
): void {
  try {
    const contextPane = (Zotero.getMainWindow() as any).ZoteroContextPane;
    const editorInstance = contextPane?.activeEditor?.getCurrentInstance?.();
    if (!editorInstance) return;

    const prepared = annotations.map((annotation) => ({
      ...annotation,
      attachmentItemID: item.id,
    }));
    editorInstance.focus();
    editorInstance.insertAnnotations(prepared);
  } catch (e) {
    Zotero.debug(`Split view: add annotation to note failed: ${e}`);
  }
}

export async function handleAnnotationSave(
  item: Zotero.Item,
  annotations: any[],
): Promise<void> {
  const attachment = Zotero.Items.get(item.id);
  try {
    for (const annotation of annotations) {
      annotation.key = annotation.id;
      delete annotation.authorName;
      await Zotero.Annotations.saveFromJSON(attachment, annotation);
    }
  } catch {
    // Ignore annotation save errors
  }
}

export async function handleAnnotationDelete(
  item: Zotero.Item,
  ids: string[],
): Promise<void> {
  const attachment = Zotero.Items.get(item.id);
  const libraryID = attachment.libraryID;
  try {
    for (const key of ids) {
      const annotation = Zotero.Items.getByLibraryAndKey(libraryID, key);
      if (
        annotation &&
        annotation.isAnnotation() &&
        annotation.parentID === item.id
      ) {
        await annotation.eraseTx();
      }
    }
  } catch {
    // Ignore annotation delete errors
  }
}

// =========================================================================
// Read Aloud Subsystem
// =========================================================================

export function getReadAloudEnabledVoicesPath(): string | null {
  try {
    return PathUtils.join(
      (Zotero as any).Profile.dir,
      "readAloudEnabledVoices.json",
    );
  } catch {
    return null;
  }
}

export function isReadAloudAvailable(): boolean {
  try {
    return (
      !!(Zotero as any).Profile?.dir &&
      !!(Zotero.Sync as any)?.Runner &&
      typeof (Zotero.Sync as any)?.Runner.getAPIClient === "function" &&
      typeof Zotero.getMainWindow()?.openDialog === "function"
    );
  } catch {
    return false;
  }
}

export function getReadAloudVoices(): any {
  try {
    return JSON.parse(String(Zotero.Prefs.get("reader.readAloudVoices")));
  } catch {
    return {};
  }
}

export function forEachSplitReadAloudReader(
  callback: (
    reader: any,
    targetWindow: Window,
    browser: XULBrowserElement,
  ) => void,
): void {
  for (const state of splitViewStore.stateMap.values()) {
    if (state.isCleaningUp) continue;
    for (const browser of [state.leftBrowser, state.rightBrowser]) {
      try {
        const reader = getInternalReaderFromBrowser(browser);
        const targetWindow = browser.contentWindow;
        if (reader && targetWindow) {
          callback(reader, targetWindow, browser);
        }
      } catch {
        // Reader may be gone during cleanup
      }
    }
  }
}

export function syncReadAloudVoicesToSplitReaders(voices: any): void {
  forEachSplitReadAloudReader((reader, targetWindow) => {
    try {
      reader?.setReadAloudVoices?.(
        Components.utils.cloneInto(voices, targetWindow),
      );
    } catch {
      // Ignore split readers that are unloading
    }
  });
}

export function syncReadAloudEnabledVoicesToNormalReaders(voices: any): void {
  try {
    const readers = (Zotero.Reader as any)._readers || [];
    for (const reader of readers) {
      try {
        reader?._handleReadAloudEnabledVoicesChange?.(voices);
      } catch (e) {
        Zotero.logError(e as Error);
      }
    }
  } catch {
    // Ignore if Zotero.Reader internals are unavailable
  }
}

export function syncReadAloudEnabledVoicesToSplitReaders(voices: any): void {
  forEachSplitReadAloudReader((reader, targetWindow) => {
    if (reader?.setReadAloudEnabledVoices) {
      reader.setReadAloudEnabledVoices(
        Components.utils.cloneInto(voices, targetWindow),
      );
    }
  });
}

export function installReadAloudEnabledVoicesWriteHook(): void {
  if (splitViewStore.originalIOUtilsWriteJSON) return;

  const originalWriteJSON = IOUtils.writeJSON;
  splitViewStore.originalIOUtilsWriteJSON = originalWriteJSON;

  (IOUtils as any).writeJSON = async function (
    path: string,
    data: any,
    ...args: any[]
  ) {
    const result = await originalWriteJSON.call(this, path, data, ...args);
    try {
      const enabledVoicesPath = getReadAloudEnabledVoicesPath();
      if (enabledVoicesPath && String(path) === enabledVoicesPath) {
        syncReadAloudEnabledVoicesToNormalReaders(data);
        syncReadAloudEnabledVoicesToSplitReaders(data);
      }
    } catch (e) {
      Zotero.debug(
        `Split view: readAloudEnabledVoices write hook failed: ${e}`,
      );
    }
    return result;
  };
}

export function uninstallReadAloudEnabledVoicesWriteHook(): void {
  if (!splitViewStore.originalIOUtilsWriteJSON) return;
  (IOUtils as any).writeJSON = splitViewStore.originalIOUtilsWriteJSON;
  splitViewStore.originalIOUtilsWriteJSON = null;
}

export function setReadAloudVoice({
  lang,
  region,
  voice,
  speed,
  tier,
}: any): void {
  const existing = getReadAloudVoices()[lang] || {};
  const tierVoices = { ...(existing.tierVoices || {}) };
  if (tier) {
    delete tierVoices[tier];
    tierVoices[tier] = voice;
  }
  const voices = {
    ...getReadAloudVoices(),
    [lang]: { region, voice, speed, tierVoices },
  };
  Zotero.Prefs.set("reader.readAloudVoices", JSON.stringify(voices));
  syncReadAloudVoicesToSplitReaders(voices);
  splitViewStore.readAloudFirstRunDialogLangs.delete(lang);
}

export function hasReadAloudVoice(lang: string): boolean {
  const voiceData = getReadAloudVoices()[lang];
  return !!voiceData?.voice;
}

export async function getReadAloudEnabledVoices(): Promise<any> {
  const path = getReadAloudEnabledVoicesPath();
  if (!path) return {};
  try {
    return await IOUtils.readJSON(path);
  } catch {
    return {};
  }
}

export async function setReadAloudEnabledVoices(
  enabledVoicesByLang: Record<string, any>,
): Promise<void> {
  const path = getReadAloudEnabledVoicesPath();
  if (!path) return;

  const existing = await getReadAloudEnabledVoices();
  for (const [lang, enabledByTier] of Object.entries(enabledVoicesByLang)) {
    existing[lang] = { ...(existing[lang] || {}), ...enabledByTier };
  }
  await IOUtils.writeJSON(path, existing);

  syncReadAloudEnabledVoicesToNormalReaders(existing);
  syncReadAloudEnabledVoicesToSplitReaders(existing);
}

export function getReadAloudRemoteInterface(targetWindow: Window): any {
  try {
    const mainWindow = Zotero.getMainWindow() as any;
    if (!mainWindow?.caches || !(Zotero.Sync as any)?.Runner) return null;

    const audioCache = mainWindow.caches.open("read-aloud");
    return {
      getVoices: () => {
        return new (targetWindow as any).Promise(async (resolve: any) => {
          const apiKey = await (Zotero.Sync as any).Data.Local.getAPIKey();
          const client = (Zotero.Sync as any).Runner.getAPIClient({ apiKey });
          const result = await client.getReadAloudVoices();
          resolve(Components.utils.cloneInto(result, targetWindow));
        });
      },
      getAudio: (segment: any, voice: any) => {
        return new (targetWindow as any).Promise(async (resolve: any) => {
          const cacheURL =
            "https://read-aloud.zotero.invalid/audio?" +
            new URLSearchParams({ voice: voice.id, text: segment.text });
          let cache: Cache | null = null;
          try {
            cache = await audioCache;
            if (!cache) return;
            const cached = await cache.match(cacheURL);
            if (cached) {
              resolve(
                Components.utils.cloneInto(
                  { audio: await cached.blob() },
                  targetWindow,
                ),
              );
              return;
            }
          } catch (e) {
            Zotero.logError(e as Error);
          }

          const apiKey =
            segment === "sample"
              ? null
              : await (Zotero.Sync as any).Data.Local.getAPIKey();
          const client = (Zotero.Sync as any).Runner.getAPIClient({ apiKey });
          const result = await client.getReadAloudAudio(segment, voice.id);
          if (result.audio && cache) {
            try {
              await cache.put(cacheURL, new Response(result.audio));
            } catch (e) {
              Zotero.logError(e as Error);
            }
          }
          resolve(Components.utils.cloneInto(result, targetWindow));
        });
      },
      getCreditsRemaining: () => {
        return new (targetWindow as any).Promise(async (resolve: any) => {
          const apiKey = await (Zotero.Sync as any).Data.Local.getAPIKey();
          const client = (Zotero.Sync as any).Runner.getAPIClient({ apiKey });
          resolve(
            Components.utils.cloneInto(
              await client.getReadAloudCreditsRemaining(),
              targetWindow,
            ),
          );
        });
      },
      resetCredits: () => {
        return new (targetWindow as any).Promise(async (resolve: any) => {
          const apiKey = await (Zotero.Sync as any).Data.Local.getAPIKey();
          const client = (Zotero.Sync as any).Runner.getAPIClient({ apiKey });
          resolve(
            Components.utils.cloneInto(
              await client.resetReadAloudCredits(),
              targetWindow,
            ),
          );
        });
      },
    };
  } catch {
    return null;
  }
}

export function openReadAloudFirstRunDialog(
  browser: XULBrowserElement,
  lang: string,
  ftl: string[],
): void {
  if (
    !getActiveSplitReaderInfoByBrowser(browser) ||
    hasReadAloudVoice(lang) ||
    splitViewStore.readAloudFirstRunDialogLangs.has(lang)
  ) {
    return;
  }
  splitViewStore.readAloudFirstRunDialogLangs.add(lang);

  setTimeout(async () => {
    try {
      if (!getActiveSplitReaderInfoByBrowser(browser)) return;
      const win = browser.contentWindow;
      if (!win || hasReadAloudVoice(lang)) return;
      const io: any = {
        dataIn: {
          lang,
          readAloudEnabledVoices: await getReadAloudEnabledVoices(),
          ftl,
          getReadAloudRemoteInterface: (targetWindow: Window) =>
            getReadAloudRemoteInterface(targetWindow),
        },
        dataOut: null,
        openVoicesDialog: ({ tier }: any) => {
          setTimeout(async () => {
            if (!getActiveSplitReaderInfoByBrowser(browser)) return;
            await openReadAloudVoicesDialog(browser, lang, tier, ftl);
            if (!getActiveSplitReaderInfoByBrowser(browser)) return;
            io.updateEnabledVoices?.(await getReadAloudEnabledVoices());
          });
        },
      };
      Zotero.getMainWindow().openDialog(
        "chrome://zotero/content/readAloudFirstRunDialog.xhtml",
        "",
        "chrome,modal,centerscreen,resizable=no",
        io,
      );
      if (io.dataOut) {
        if (!getActiveSplitReaderInfoByBrowser(browser)) return;
        setReadAloudVoice(io.dataOut);
        getInternalReaderFromBrowser(browser)?.toggleReadAloudPopup?.(true);
      }
    } finally {
      splitViewStore.readAloudFirstRunDialogLangs.delete(lang);
    }
  });
}

export async function openReadAloudVoicesDialog(
  browser: XULBrowserElement,
  lang: string,
  tier: string,
  ftl: string[],
): Promise<void> {
  if (!getActiveSplitReaderInfoByBrowser(browser)) return;
  const io: any = {
    dataIn: {
      lang,
      tier,
      readAloudEnabledVoices: await getReadAloudEnabledVoices(),
      ftl,
      getReadAloudRemoteInterface: (targetWindow: Window) =>
        getReadAloudRemoteInterface(targetWindow),
    },
    dataOut: null,
  };
  Zotero.getMainWindow().openDialog(
    "chrome://zotero/content/readAloudVoicesDialog.xhtml",
    "",
    "chrome,modal,centerscreen,resizable=no",
    io,
  );
  if (io.dataOut) {
    if (!getActiveSplitReaderInfoByBrowser(browser)) return;
    await setReadAloudEnabledVoices(io.dataOut);
  }
}

export function setSplitTabAudioStatus(tabID: string, status: any): void {
  try {
    const win = Zotero.getMainWindow();
    const Zotero_Tabs = (win as any).Zotero_Tabs;
    if (typeof Zotero_Tabs?.setAudioStatus === "function") {
      Zotero_Tabs.setAudioStatus(tabID, status);
    }
  } catch (e) {
    Zotero.debug(`Split view: setSplitTabAudioStatus failed: ${e}`);
  }
}

export function pauseReadAloudInBrowser(
  browser: XULBrowserElement,
  paused = true,
): void {
  try {
    const reader = getInternalReaderFromBrowser(browser);
    reader?.toggleReadAloudPaused?.(paused);
  } catch (e) {
    Zotero.debug(`Split view: pauseReadAloudInBrowser failed: ${e}`);
  }
}

export function pauseAllSplitReadAloud(): void {
  for (const state of splitViewStore.stateMap.values()) {
    if (state.isCleaningUp) continue;
    for (const browser of [state.leftBrowser, state.rightBrowser]) {
      pauseReadAloudInBrowser(browser, true);
    }
  }
}

export function pauseReadAloudExcept(
  tabID: string,
  activeBrowser: XULBrowserElement,
): void {
  const activeState = splitViewStore.stateMap.get(tabID);
  if (!activeState || activeState.isCleaningUp) return;

  for (const state of splitViewStore.stateMap.values()) {
    if (state.isCleaningUp) continue;
    for (const browser of [state.leftBrowser, state.rightBrowser]) {
      if (browser !== activeBrowser) {
        pauseReadAloudInBrowser(browser, true);
      }
    }
  }

  try {
    const readers = (Zotero.Reader as any)._readers || [];
    for (const reader of readers) {
      try {
        reader?.toggleReadAloudPaused?.(true);
      } catch (e) {
        Zotero.logError(e as Error);
      }
    }
  } catch {
    // Ignore if Zotero.Reader internals are unavailable
  }
}

export function handleReadAloudStatus(
  tabID: string,
  browser: XULBrowserElement,
  status: any,
): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  const side = getReaderSideByBrowser(tabID, browser);
  if (side) {
    state.readAloudStatuses[side] = status || null;

    const otherSide = side === "left" ? "right" : "left";
    const otherStatus = state.readAloudStatuses[otherSide];
    const sidePlaying = !!status?.active && !status.paused;
    const otherPlaying = !!otherStatus?.active && !otherStatus.paused;

    if (sidePlaying) {
      state.readAloudSide = side;
    } else if (!status?.active) {
      if (state.readAloudSide === side) {
        state.readAloudSide = otherStatus?.active ? otherSide : null;
      }
    } else if (!otherPlaying && !state.readAloudSide) {
      state.readAloudSide = side;
    } else if (otherPlaying && state.readAloudSide === side) {
      state.readAloudSide = otherSide;
    }
  }

  if (status?.active && !status.paused) {
    try {
      browser.docShellIsActive = true;
    } catch {
      // Ignore browser activation errors
    }
    pauseReadAloudExcept(tabID, browser);
  }

  setSplitTabAudioStatus(tabID, getSplitTabReadAloudStatus(state, status));
}

export function clearReadAloudStateForSide(
  state: SplitTabState,
  side: SplitSide,
): void {
  state.readAloudStatuses[side] = null;

  if (state.readAloudSide === side) {
    const otherSide = side === "left" ? "right" : "left";
    state.readAloudSide = state.readAloudStatuses[otherSide]?.active
      ? otherSide
      : null;
  }

  setSplitTabAudioStatus(
    state.tabID,
    getSplitTabReadAloudStatus(state, {
      active: false,
      paused: false,
    }),
  );
}

export function getSplitTabReadAloudStatus(
  state: SplitTabState,
  fallbackStatus: any,
): any {
  const sides: SplitSide[] = ["left", "right"];
  const playingSide = sides.find((side) => {
    const status = state.readAloudStatuses[side];
    return !!status?.active && !status.paused;
  });
  if (playingSide) return state.readAloudStatuses[playingSide];

  if (state.readAloudSide) {
    const status = state.readAloudStatuses[state.readAloudSide];
    if (status?.active) return status;
  }

  const activeReadAloudSide = sides.find((side) => {
    const status = state.readAloudStatuses[side];
    return !!status?.active;
  });
  if (activeReadAloudSide) {
    return state.readAloudStatuses[activeReadAloudSide];
  }

  return fallbackStatus ?? { active: false, paused: false };
}

export function getReadAloudTargetSide(state: SplitTabState): SplitSide {
  const sides: SplitSide[] = ["left", "right"];
  const playingSide = sides.find((side) => {
    const status = state.readAloudStatuses[side];
    return !!status?.active && !status.paused;
  });
  if (playingSide) return playingSide;
  if (state.readAloudSide) return state.readAloudSide;

  const activeReadAloudSide = sides.find((side) => {
    const status = state.readAloudStatuses[side];
    return !!status?.active;
  });
  return activeReadAloudSide ?? state.activeSide;
}

export function toggleActiveReadAloud(tabID: string): void {
  const state = splitViewStore.stateMap.get(tabID);
  if (!state || state.isCleaningUp) return;

  const browser = getBrowserBySide(state, getReadAloudTargetSide(state));
  try {
    getInternalReaderFromBrowser(browser)?.toggleReadAloudPaused?.();
  } catch (e) {
    Zotero.debug(`Split view: toggleActiveReadAloud failed: ${e}`);
  }
}

export function getAttachmentLastReadAloudPosition(item: Zotero.Item): any {
  try {
    return (item as any).getAttachmentLastReadAloudPosition?.() ?? null;
  } catch {
    return null;
  }
}

export function syncLastReadAloudPositionToItem(
  item: Zotero.Item,
  viewState: any,
): void {
  if (!viewState || !("lastReadAloudPosition" in viewState)) return;

  try {
    const newPosition = viewState.lastReadAloudPosition ?? null;
    const currentPosition = getAttachmentLastReadAloudPosition(item);
    if (JSON.stringify(newPosition) !== JSON.stringify(currentPosition)) {
      (item as any).setAttachmentLastReadAloudPosition?.(newPosition);
    }
  } catch (e) {
    Zotero.debug(`Split view: Failed to save Read Aloud position: ${e}`);
  }
}

export function shouldSyncLastReadAloudPositionFromBrowser(
  state: SplitTabState,
  browser: XULBrowserElement,
  viewState: any,
): boolean {
  if (!viewState || !("lastReadAloudPosition" in viewState)) return false;

  const side = getReaderSideByBrowser(state.tabID, browser);
  if (!side) return false;

  const status = state.readAloudStatuses[side];
  return state.readAloudSide === side && !!status?.active && !status.paused;
}
