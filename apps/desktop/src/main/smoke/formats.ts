import fs from "node:fs";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { buildEpubFixture, buildMobiFixture, buildPdfFixture, type MangaProductApp } from "@manga/app-core";
import { testHooks } from "../test-hooks.ts";
import { clickTestId, openDockKind, openFromShelf, pressKey, setField, setSelect, tabsOf, waitDrawn, waitForTestId, waitUntil } from "./driver.ts";
import { caller, ensureDock, js, openSettingsPage, toRail, type FlowResult } from "./common.ts";

/**
 * Open txt, epub, pdf and mobi in the real window, then a switch of context and a bad file. Every book is opened the way a person opens it
 * now: the library tab's shelf, the card, the work's page, "read". The PDF's text is selected and taken to a note from the dock.
 */

/** What the text layer of the open PDF page was doing when a selection was made or failed (LOOP-06). */
type PdfLayerState = { epoch: number; spans: number; connected: boolean; selected: string };

/** The page's render count, read from the page itself: it goes up every time the PDF is painted again and its text layer replaced. */
const PDF_STATE = `(() => {
  const root = document.querySelector('[data-testid="reading-page-render"]');
  const epoch = Number(root?.getAttribute("data-pdf-epoch") ?? "0");
  const width = Number(root?.getAttribute("data-pdf-width") ?? "0");
  const spans = document.querySelectorAll('[data-testid="reading-pdf-text"] span').length;
  return { epoch, width, spans };
})()`;

export async function runFormatsSmoke(appService: MangaProductApp, grant: string, view: BrowserWindow, logsDir: string): Promise<FlowResult> {
  const call = caller(appService, grant);
  await call("settings.skipAi", {});
  const dir = path.join(logsDir, "formats");
  fs.mkdirSync(dir, { recursive: true });
  // A file is read from a library path and nowhere else, so the folder the books are written to is added as one (no scan: each book is imported by hand below).
  // It is a folder of its own: the damaged file further down goes in a sibling, because a library path cannot lie inside another.
  const booksDir = path.join(dir, "books");
  fs.mkdirSync(booksDir, { recursive: true });
  const location = await call("library.paths.add", { pathHandle: appService.registerPath("directory", booksDir), mediaKind: "novel", autoScan: false });
  if (location.status !== "ok") return { ok: false, reason: "the library path for the books could not be added", detail: location.error };
  const scanPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const books = [
    { name: "sample.txt", format: "txt", marker: "FORMAT-TXT-MARK", bytes: Buffer.from("FORMAT-TXT-MARK. four format window.") },
    { name: "sample.epub", format: "epub", marker: "FORMAT-EPUB-MARK", bytes: Buffer.from(buildEpubFixture({ title: "format book", chapters: [{ id: "c1", title: "chapter", html: "<p>FORMAT-EPUB-MARK</p>" }] })) },
    { name: "sample.pdf", format: "pdf", marker: "FORMAT-PDF-MARK", bytes: Buffer.from(buildPdfFixture([{ text: "FORMAT-PDF-MARK" }, { scan: true, imageBytes: scanPng }])) },
    { name: "sample.mobi", format: "mobi", marker: "FORMAT-MOBI-MARK", bytes: Buffer.from(buildMobiFixture("FORMAT-MOBI-MARK")) },
  ];
  const opened: Record<string, boolean> = {};
  const misses: Record<string, unknown> = {};
  let pdfDebug: Record<string, unknown> = {};
  let pdfLayer = "";
  let pdfSpans = 0;
  let pdfError = "";
  let pdfReview = false;
  let loop06: Record<string, unknown> = {};
  let drawnMs = -1;
  const ids: Record<string, string> = {};
  for (const book of books) {
    const file = path.join(booksDir, book.name);
    fs.writeFileSync(file, book.bytes);
    const handle = appService.registerPath("file", file);
    const imported = await call("library.importDocument", { title: book.name, pathHandle: handle, format: book.format });
    if (imported.status !== "ok") return { ok: false, reason: `${book.format} import failed`, detail: imported.error };
    ids[book.format] = String((imported.value as { resourceId?: string }).resourceId ?? "");
  }
  await view.webContents.reload();
  await waitForTestId(view, "nav-home");
  for (const book of books) {
    const resourceId = ids[book.format] ?? "";
    const clicked = await openFromShelf(view, "novel", resourceId);
    // The focused tab's own panel: a reader restored from an earlier start stays mounted in a hidden panel, and its body comes first in the page.
    const visible = await waitUntil(view, `(() => {
      const panel = document.querySelector('[data-testid="tab-panel"][data-focused="true"]');
      const text = panel?.querySelector('[data-testid="reading-body"]')?.textContent ?? "";
      const image = [...(panel?.querySelectorAll('[data-testid="reading-page"] img') ?? [])].some((item) => item.complete && item.naturalWidth > 0);
      const tab = document.querySelector('[data-testid="tab"][data-focused="true"]');
      return tab && (text.includes(${JSON.stringify(book.marker)}) || (${JSON.stringify(book.format)} === "pdf" && image));
    })()`, 8000);
    if (book.format === "pdf" && visible) {
      const painted = await waitUntil(view, `(() => { const canvas = document.querySelector('[data-testid="reading-pdf-canvas"]'); return canvas && canvas.width > 0 && canvas.height > 0; })()`, 8000);
      await ensureDock(view);
      // LOOP-06: a selection made while the page is still being painted again is lost with the text layer it was made in. The page is
      // given the time to settle (its render count unchanged for a while) before the text is selected; nothing is retried. The count and
      // whether the chosen node is still in the document are recorded at the selection and again at the end, so a failure can be placed.
      const settled = await js<{ stable: boolean; epoch: number; changes: number; timeline: Array<{ ms: number; epoch: number; width: number }> }>(view, `new Promise((resolve) => {
        const started = Date.now();
        let last = -1;
        let since = Date.now();
        let changes = 0;
        const timeline = [];
        const tick = () => {
          const state = ${PDF_STATE};
          if (state.epoch !== last) { if (last >= 0) changes += 1; last = state.epoch; since = Date.now(); timeline.push({ ms: Date.now() - started, epoch: state.epoch, width: state.width }); }
          const hasMark = [...document.querySelectorAll('[data-testid="reading-pdf-text"] span')].some((item) => (item.textContent || "").includes("FORMAT-PDF-MARK"));
          if (state.epoch > 0 && hasMark && Date.now() - since >= 700) resolve({ stable: true, epoch: state.epoch, changes, timeline });
          else if (Date.now() - started > 10000) resolve({ stable: false, epoch: state.epoch, changes, timeline });
          else setTimeout(tick, 50);
        };
        tick();
      })`);
      const atSelect = await js<(PdfLayerState & { ok: boolean }) | { ok: false; missing: true }>(view, `(() => {
        const node = [...document.querySelectorAll('[data-testid="reading-pdf-text"] span')].find((item) => (item.textContent || "").includes("FORMAT-PDF-MARK"));
        if (!node) return { ok: false, missing: true };
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        window.__smokePdfNode = node;
        const state = ${PDF_STATE};
        return { ok: true, epoch: state.epoch, spans: state.spans, connected: node.isConnected, selected: String(selection) };
      })()`);
      // Plan D: selecting a passage surfaces the floating bubble; choosing "问 Agent" tags the right-dock input.
      const bubbled = atSelect.ok && await clickTestId(view, "selection-bubble-ask", 4000);
      const tagged = bubbled && await waitUntil(view, `document.querySelector('[data-testid="chat-tag-selection"]')`, 4000);
      const atEnd = await js<{ epoch: number; spans: number; nodeConnected: boolean; layer: string; error: string; review: boolean }>(view, `(() => {
        const state = ${PDF_STATE};
        return {
          epoch: state.epoch,
          spans: state.spans,
          nodeConnected: Boolean(window.__smokePdfNode && window.__smokePdfNode.isConnected),
          layer: document.querySelector('[data-testid="reading-pdf-text"]')?.innerText ?? "",
          error: document.querySelector('[data-testid="reading-pdf-error"]')?.textContent ?? "",
          review: Boolean(document.querySelector('[data-testid="reading-pdf-needs-review"]')),
        };
      })()`);
      loop06 = { settled, atSelect, tagged, atEnd, repainted: atSelect.ok ? atEnd.epoch !== atSelect.epoch : null };
      let noted = false;
      let excerpt = false;
      if (tagged) {
        await openDockKind(view, "note");
        await setField(view, "dock-note-input", "格式样本笔记");
        await waitUntil(view, `(document.querySelector('[data-testid="dock-note-input"]')?.value ?? "") === "格式样本笔记"`, 3000);
        noted = await clickTestId(view, "dock-note-save");
        excerpt = noted && await waitUntil(view, `(document.querySelector('[data-testid="dock-notes-list"]')?.textContent ?? "").includes("FORMAT-PDF-MARK")`, 8000);
      }
      // The second page is an image page: reading it again from the shelf, then forward.
      await openFromShelf(view, "novel", resourceId);
      // The part is chosen by its number: the position is a button that turns into a field (AT-83); Enter goes there. The reader is in a tab that
      // comes to the front a moment after it is mounted, and a field turned on while its tab is out of sight cannot take the keyboard.
      const drawnAt = Date.now();
      const drawn = await waitDrawn(view, "reading-part-position");
      drawnMs = Date.now() - drawnAt;
      await clickTestId(view, "reading-part-position");
      await waitDrawn(view, "reading-part-input", 4000);
      await setField(view, "reading-part-input", "2");
      await pressKey(view, "Enter");
      const image = await waitUntil(view, `(() => {
        const canvas = document.querySelector('[data-testid="reading-pdf-canvas"]');
        const position = document.querySelector('[data-testid="reading-part-position"]')?.textContent ?? "";
        const decoded = [...document.querySelectorAll('[data-testid="reading-page"] img')].some((item) => item.complete && item.naturalWidth > 0);
        return position.includes("第 2 /") && ((canvas && canvas.width > 0) || decoded);
      })()`, 8000);
      opened[book.format] = clicked && painted && excerpt && image;
      pdfDebug = { painted, selected: Boolean(tagged), noted, excerpt, image, drawn, drawnMs };
      pdfLayer = atEnd.layer;
      pdfSpans = atEnd.spans;
      pdfError = atEnd.error;
      pdfReview = atEnd.review;
    } else opened[book.format] = clicked && visible;
    // A book that did not show is described (the click, the focused tab, the start of what the reading body holds), so a failure can be placed.
    if (!opened[book.format]) misses[book.format] = { clicked, visible, state: await js<Record<string, unknown>>(view, `(() => { const tab = document.querySelector('[data-testid="tab"][data-focused="true"]'); return { tab: tab?.getAttribute("data-kind") ?? null, title: (tab?.textContent ?? "").slice(0, 40), body: (document.querySelector('[data-testid="tab-panel"][data-focused="true"] [data-testid="reading-body"]')?.textContent ?? null)?.slice(0, 80) ?? null, bodies: document.querySelectorAll('[data-testid="reading-body"]').length }; })()`).catch(() => null) };
  }
  // Context switch: "最近" and a project each keep their own draft and their own tabs. The readers above are tabs of "最近"; a project made in the sidebar becomes the
  // window's context, shows none of them and none of the draft, and going back brings both back as they were.
  // The dock's own input: a conversation tab of the context draws an input with the same test id, and the first one in the page may be that.
  const dockComposer = `document.querySelector('[data-testid="shell-dock"] [data-testid="agent-composer"]')`;
  await ensureDock(view);
  const drafted = await js<boolean>(view, `(() => {
    const el = ${dockComposer};
    const set = el ? Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set : undefined;
    if (!el || !set) return false;
    set.call(el, "formats recent draft");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`).catch(() => false);
  // What the dock showed: the focused tab, the dock's open page and the conversation's title (the draft belongs to that conversation).
  const dockState = () => js<Record<string, unknown>>(view, `(() => ({
    focused: document.querySelector('[data-testid="tab"][data-focused="true"]')?.getAttribute("data-kind") ?? null,
    dockTab: document.querySelector('[data-testid="shell-dock"] [data-testid^="dock-tab-"][aria-selected="true"]')?.getAttribute("data-testid") ?? null,
    title: (document.querySelector('[data-testid="shell-dock"] [data-testid="conversation-title"]')?.textContent ?? null)?.slice(0, 40) ?? null,
  }))()`).catch(() => null);
  const dockBefore = await dockState();
  const recentTabs = (await tabsOf(view)).length;
  const created = await clickTestId(view, "sidebar-new-project")
    && await setField(view, "project-name", "格式烟测项目")
    && await clickTestId(view, "project-create-submit");
  const inProject = created && await waitUntil(view, `document.querySelector('[data-testid^="context-"][data-current="true"]')?.getAttribute("data-testid") !== "context-recent" && document.querySelector('[data-testid="context-host"][data-active="true"]')?.getAttribute("data-context")`, 10_000);
  const projectTabs = await tabsOf(view);
  const switched = Boolean(inProject) && projectTabs.length > 0 && projectTabs.every((tab) => tab.kind !== "reader")
    && await waitUntil(view, `(${dockComposer}?.value ?? "") !== "formats recent draft"`, 8000);
  const composerNow = () => js<string | null>(view, `${dockComposer}?.value ?? null`).catch(() => null);
  const composers = () => js<Array<{ dock: boolean; shown: boolean; value: string }>>(view, `[...document.querySelectorAll('[data-testid="agent-composer"]')].map((el) => ({ dock: Boolean(el.closest('[data-testid="shell-dock"]')), shown: el.getClientRects().length > 0, value: el.value }))`).catch(() => []);
  const inProjectComposer = await composerNow();
  const back = await clickTestId(view, "context-open-recent");
  const draftBack = back && await waitUntil(view, `(${dockComposer}?.value ?? "") === "formats recent draft"`, 8000);
  const tabsBack = await tabsOf(view);
  const returned = draftBack && tabsBack.length === recentTabs;
  // Where the switch went wrong, when it did: each step and what the composer and the tabs held.
  const contextDebug = { drafted, recentTabs, created, inProject: Boolean(inProject), projectTabs: projectTabs.map((tab) => tab.kind), inProjectComposer, back, draftBack, composerBack: await composerNow(), composersBack: await composers(), dockBefore, dockBack: await dockState(), tabsBack: tabsBack.map((tab) => tab.kind) };
  // A damaged file inside a library path is reported by the scan, on the library page (the interface has no import dialog).
  const badFolder = path.join(dir, "bad-library");
  fs.mkdirSync(badFolder, { recursive: true });
  fs.writeFileSync(path.join(badFolder, "broken.pdf"), Buffer.from("%PDF-1.4\nnot-a-page"));
  let failureVisible = false;
  testHooks.pick = () => badFolder;
  try {
    await toRail(view);
    await openSettingsPage(view, "library");
    await setSelect(view, "library-path-new-kind", "novel");
    await clickTestId(view, "library-path-add");
    failureVisible = await waitUntil(view, `[...document.querySelectorAll('[data-testid^="library-path-last-"]')].some((el) => /失败 [1-9]/.test(el.textContent || ""))`, 20000);
  } finally {
    testHooks.pick = undefined;
  }
  const pages = books.every((book) => opened[book.format]);
  return { ok: drafted && pages && switched && returned && failureVisible, pages, contexts: switched && returned, contextDebug, failureVisible, opened, ...(Object.keys(misses).length ? { misses } : {}), pdfDebug, pdfLayer, pdfSpans, pdfError, pdfReview, loop06 };
}
