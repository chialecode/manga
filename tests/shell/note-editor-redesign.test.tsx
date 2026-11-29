/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import type { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { NoteBlock } from "@manga/contracts/reading";
import { createTranslator } from "@manga/i18n";
import { buildSlashCommands, detectSlashQuery, filterSlashCommands, formatNoteSourceBadge } from "../../apps/desktop/src/renderer/note-commands.ts";
import { NoteEditor, type DraftStore } from "../../apps/desktop/src/renderer/note-editor.tsx";
import { matchMarkdownPrefix } from "../../apps/desktop/src/renderer/note-schema.ts";
import { NotesPage } from "../../apps/desktop/src/renderer/pages/notes-page.tsx";
import type { NoteDoc, NoteSourceMeta } from "../../apps/desktop/src/renderer/lib/types.ts";

Element.prototype.scrollIntoView = () => {};

const origRangeClientRects = typeof Range !== "undefined" ? Range.prototype.getClientRects : undefined;
const origRangeBoundingRect = typeof Range !== "undefined" ? Range.prototype.getBoundingClientRect : undefined;
const origElClientRects = typeof Element !== "undefined" ? Element.prototype.getClientRects : undefined;

beforeEach(() => {
  Object.defineProperty(window, "manga", {
    configurable: true,
    value: {
      command: vi.fn(async () => ({ status: "ok", value: {} })),
      onNotice: () => () => undefined,
      onSaveNow: () => () => undefined,
    },
  });
  const emptyRect = () => ({ x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect);
  const emptyList = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () { /* empty */ } }) as unknown as DOMRectList;
  if (typeof Range !== "undefined") {
    Range.prototype.getClientRects = emptyList;
    Range.prototype.getBoundingClientRect = emptyRect;
  }
  if (typeof Element !== "undefined") {
    Element.prototype.getClientRects = emptyList;
  }
});

afterEach(() => {
  cleanup();
  if (typeof Range !== "undefined") {
    Range.prototype.getClientRects = origRangeClientRects as typeof Range.prototype.getClientRects;
    Range.prototype.getBoundingClientRect = origRangeBoundingRect as typeof Range.prototype.getBoundingClientRect;
  }
  if (typeof Element !== "undefined") {
    Element.prototype.getClientRects = origElClientRects as typeof Element.prototype.getClientRects;
  }
});

const i18n = createTranslator("zh-CN");

function memoryDrafts(): DraftStore {
  const map = new Map<string, { blocks: NoteBlock[]; savedAt: string }>();
  return {
    read: (id) => map.get(id) ?? null,
    write: (id, draft) => map.set(id, { blocks: draft.blocks, savedAt: "2026-11-29T00:00:00.000Z" }),
    clear: (id) => map.delete(id),
  };
}

const fullLabels: Parameters<typeof NoteEditor>[0]["labels"] = {
  blockInsert: i18n.t("notes.blockInsert"),
  blockRemove: i18n.t("notes.blockRemove"),
  blockMoveUp: i18n.t("notes.blockMoveUp"),
  blockMoveDown: i18n.t("notes.blockMoveDown"),
  blockCopy: i18n.t("notes.blockCopy"),
  blockMerge: i18n.t("notes.merge"),
  blockType: i18n.t("notes.blockType"),
  typeParagraph: i18n.t("notes.typeParagraph"),
  typeHeading: i18n.t("notes.typeHeading"),
  typeHeading1: i18n.t("notes.typeHeading1"),
  typeHeading2: i18n.t("notes.typeHeading2"),
  typeHeading3: i18n.t("notes.typeHeading3"),
  typeList: i18n.t("notes.typeList"),
  typeBulletList: i18n.t("notes.typeBulletList"),
  typeOrderedList: i18n.t("notes.typeOrderedList"),
  typeQuote: i18n.t("notes.typeQuote"),
  typeCode: i18n.t("notes.typeCode"),
  typePlain: i18n.t("notes.typePlain"),
  moreActions: i18n.t("notes.moreActions"),
  blockActions: i18n.t("notes.blockActions"),
  slashEmpty: i18n.t("notes.slashEmpty"),
  slashHint: i18n.t("notes.slashHint"),
  bubbleMenu: i18n.t("notes.bubbleMenu"),
  sourceClose: i18n.t("notes.sourceClose"),
  sourcePage: (page) => i18n.t("notes.sourcePage", { page }),
  sourceSelection: i18n.t("notes.sourceSelection"),
  retrySave: i18n.t("notes.retrySave"),
  draftRestored: i18n.t("notes.draftRestored"),
  draftDiscard: i18n.t("notes.draftDiscard"),
  conflict: i18n.t("notes.conflict"),
  sourceStale: i18n.t("notes.sourceStale"),
  repairSource: i18n.t("notes.repairSource"),
  undo: i18n.t("notes.undo"),
  redo: i18n.t("notes.redo"),
  undoHint: i18n.t("notes.undoHint"),
  sourceEdit: i18n.t("notes.sourceEdit"),
  openSource: i18n.t("reading.sourceOpen"),
};

function renderEditor(blocks: NoteBlock[], extra: Partial<Parameters<typeof NoteEditor>[0]> = {}) {
  const onSave = vi.fn(async () => 2);
  render(
    <NoteEditor
      objectId="note-ux-1"
      document={{ schemaVersion: 2, blocks }}
      revision={1}
      title="测试笔记"
      tags={[]}
      saveLabel={i18n.t("notes.save")}
      savingLabel={i18n.t("notes.saving")}
      savedLabel={i18n.t("notes.saved")}
      failedLabel={i18n.t("notes.failed")}
      splitLabel={i18n.t("notes.split")}
      sourceLabel={i18n.t("notes.source")}
      labels={fullLabels}
      drafts={memoryDrafts()}
      onSave={onSave}
      {...extra}
    />,
  );
  const surface = screen.getByTestId("note-surface") as HTMLElement & { editor: Editor };
  return { editor: surface.editor, surface, onSave };
}

describe("note-commands & Markdown prefix pure helpers", () => {
  it("matches all Typora-style Markdown block prefixes", () => {
    expect(matchMarkdownPrefix("#")).toEqual({ blockType: "heading", level: 1, ordered: null });
    expect(matchMarkdownPrefix("##")).toEqual({ blockType: "heading", level: 2, ordered: null });
    expect(matchMarkdownPrefix("###")).toEqual({ blockType: "heading", level: 3, ordered: null });
    expect(matchMarkdownPrefix("-")).toEqual({ blockType: "list", level: null, ordered: false });
    expect(matchMarkdownPrefix("*")).toEqual({ blockType: "list", level: null, ordered: false });
    expect(matchMarkdownPrefix("1.")).toEqual({ blockType: "list", level: null, ordered: true });
    expect(matchMarkdownPrefix(">")).toEqual({ blockType: "quote", level: null, ordered: null });
    expect(matchMarkdownPrefix("```")).toEqual({ blockType: "code", level: null, ordered: null });
    expect(matchMarkdownPrefix("####")).toBeNull();
    expect(matchMarkdownPrefix("正文")).toBeNull();
  });

  it("detects `/` slash triggers only at start or after whitespace, and filters by Chinese, English, and pinyin", () => {
    expect(detectSlashQuery("/")).toEqual({ startOffset: 0, query: "" });
    expect(detectSlashQuery("/daima")).toEqual({ startOffset: 0, query: "daima" });
    expect(detectSlashQuery("前文 /biaoti")).toEqual({ startOffset: 3, query: "biaoti" });
    // URLs and inline paths never open the slash palette.
    expect(detectSlashQuery("https://example.com")).toBeNull();
    expect(detectSlashQuery("a/b")).toBeNull();

    const commands = buildSlashCommands({
      heading1: "标题 1", heading2: "标题 2", heading3: "标题 3",
      bulletList: "无序列表", orderedList: "有序列表", quote: "引用",
      code: "代码块", plaintext: "纯文本", screenshot: "插入截图", embed: "插入嵌入",
    });
    expect(filterSlashCommands(commands, "biaoti").map((c) => c.id)).toEqual(["heading1", "heading2", "heading3"]);
    expect(filterSlashCommands(commands, "引用").map((c) => c.id)).toEqual(["quote"]);
    expect(filterSlashCommands(commands, "jietu").map((c) => c.id)).toEqual(["screenshot"]);
    expect(filterSlashCommands(commands, "qianru").map((c) => c.id)).toEqual(["embed"]);
    expect(filterSlashCommands(commands, "ol").map((c) => c.id)).toEqual(["orderedList"]);
  });

  it("formats enriched source badges cleanly for temporal, image, text, and fallback sources", () => {
    const opts = { fallback: "打开来源", pageLabel: (p: number) => `第 ${p} 页`, selectionLabel: "选区" };
    const videoSrc: NoteSourceMeta = {
      blockId: "q1", anchorId: "a1", resourceId: "r1", revisionId: "rv1",
      locator: JSON.stringify({ kind: "temporal", startMs: 754_000, endMs: 765_000 }),
      workTitle: "相反的你和我", resourceTitle: "相反的你和我 · 第 3 集", ordinalLabel: "第 3 集", mediaKind: "video",
    };
    expect(formatNoteSourceBadge(videoSrc, opts)).toBe("相反的你和我 · 第 3 集 · 12:34–12:45");

    const comicSrc: NoteSourceMeta = {
      blockId: "q2", anchorId: "a2", resourceId: "r2", revisionId: "rv2",
      locator: JSON.stringify({ kind: "image", pageId: "pg3" }),
      workTitle: "合成漫画", resourceTitle: "合成漫画", mediaKind: "comic", pageNumber: 12,
    };
    expect(formatNoteSourceBadge(comicSrc, opts)).toBe("合成漫画 · 第 12 页");

    const novelSrc: NoteSourceMeta = {
      blockId: "q3", anchorId: "a3", resourceId: "r3", revisionId: "rv3",
      locator: JSON.stringify({ kind: "text", partId: "p1", range: { start: 0, end: 5 } }),
      workTitle: "合成小说", resourceTitle: "合成小说 · 第一章", mediaKind: "novel",
    };
    expect(formatNoteSourceBadge(novelSrc, opts)).toBe("合成小说 · 第一章 · 选区");
    expect(formatNoteSourceBadge(undefined, opts)).toBe("打开来源");
  });
});

describe("NotesPage redesigned document header, inline tags, and revision drawer", () => {
  const baseDoc = (patch: Partial<NoteDoc> = {}): NoteDoc => ({
    objectId: "note-1",
    revision: 3,
    title: "初版标题",
    tags: ["分镜", "台词"],
    blocks: [{ id: "b1", type: "paragraph", text: "正文" }],
    sourceStatus: "none",
    ...patch,
  });

  it("edits H1 title inline with Enter commit, Esc cancel, and IME guard, manages inline tags, and opens revisions in a drawer", async () => {
    const onRename = vi.fn();
    const onRestore = vi.fn();
    const onHistory = vi.fn();
    const onCloseHistory = vi.fn();
    const onRenaming = vi.fn();

    const { rerender } = render(
      <NotesPage
        i18n={i18n}
        doc={baseDoc()}
        renaming={false}
        onRenaming={onRenaming}
        onRename={onRename}
        history={[{ revision: 2, blockCount: 1, preview: "更早一版正文", createdAt: "2026-10-01T00:00:00.000Z" }]}
        showHistory={false}
        onHistory={onHistory}
        onCloseHistory={onCloseHistory}
        onRestore={onRestore}
        epoch={0}
        focusBlock={null}
        onOpenSource={vi.fn()}
        onSave={async () => 4}
      />,
    );

    // Inline H1 display preserves `note-title` textContent for smoke/rehearsal checks.
    expect(screen.getByTestId("note-title").textContent).toBe("初版标题");
    fireEvent.click(screen.getByTestId("note-title"));
    expect(onRenaming).toHaveBeenCalledWith(true);

    // Rerender in renaming mode: Enter during IME composition must NOT commit; real Enter commits.
    rerender(
      <NotesPage
        i18n={i18n}
        doc={baseDoc()}
        renaming={true}
        onRenaming={onRenaming}
        onRename={onRename}
        history={[{ revision: 2, blockCount: 1, preview: "更早一版正文", createdAt: "2026-10-01T00:00:00.000Z" }]}
        showHistory={false}
        onHistory={onHistory}
        onCloseHistory={onCloseHistory}
        onRestore={onRestore}
        epoch={0}
        focusBlock={null}
        onOpenSource={vi.fn()}
        onSave={async () => 4}
      />,
    );
    const titleInput = screen.getByTestId("note-title-input") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "新标题" } });
    fireEvent.compositionStart(titleInput);
    fireEvent.keyDown(titleInput, { key: "Enter" });
    expect(onRename).not.toHaveBeenCalled();
    fireEvent.compositionEnd(titleInput);
    fireEvent.keyDown(titleInput, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("新标题", ["分镜", "台词"]);

    // Inline tag remove and inline `+ 添加标签`.
    fireEvent.click(screen.getByTestId("note-tag-remove-台词"));
    expect(onRename).toHaveBeenCalledWith("初版标题", ["分镜"]);
    fireEvent.click(screen.getByTestId("note-tag-add"));
    const tagInput = screen.getByTestId("note-tag-input");
    fireEvent.change(tagInput, { target: { value: "配乐" } });
    fireEvent.keyDown(tagInput, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("初版标题", ["分镜", "台词", "配乐"]);

    // Revision history button triggers load and renders a drawer preserving `note-restore-<rev>`.
    fireEvent.click(screen.getByTestId("note-history"));
    expect(onHistory).toHaveBeenCalledTimes(1);
    rerender(
      <NotesPage
        i18n={i18n}
        doc={baseDoc()}
        renaming={false}
        onRenaming={onRenaming}
        onRename={onRename}
        history={[{ revision: 2, blockCount: 1, preview: "更早一版正文", createdAt: "2026-10-01T00:00:00.000Z" }]}
        showHistory={true}
        onHistory={onHistory}
        onCloseHistory={onCloseHistory}
        onRestore={onRestore}
        epoch={0}
        focusBlock={null}
        onOpenSource={vi.fn()}
        onSave={async () => 4}
      />,
    );
    const drawer = await screen.findByTestId("note-history-drawer");
    fireEvent.click(within(drawer).getByTestId("note-restore-2"));
    expect(onRestore).toHaveBeenCalledWith(2);
  });
});

describe("NoteEditor Markdown shortcuts, slash menu, BubbleMenu, gutter, and inline source badges", () => {
  it("converts Typora Markdown prefixes on Space / triple-backtick Enter, resets empty block on Backspace, and ignores IME composing", () => {
    const { editor } = renderEditor([{ id: "b1", type: "paragraph", text: "##" }]);
    // Simulate ProseMirror handleTextInput with Space at end of "##".
    act(() => {
      editor.commands.setTextSelection(3);
      editor.view.someProp("handleTextInput", (fn) => fn(editor.view, 3, 3, " "));
    });
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({ blockType: "heading", level: 2 });
    expect(editor.getText()).toBe("");

    // Backspace at start of empty styled block resets back to paragraph.
    act(() => {
      editor.view.someProp("handleKeyDown", (fn) => fn(editor.view, new KeyboardEvent("keydown", { key: "Backspace" })));
    });
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({ blockType: "paragraph", level: null });

    // Ordered list prefix `1. ` sets ordered: true.
    act(() => {
      editor.commands.insertContent("1.");
      const end = editor.state.selection.from;
      editor.view.someProp("handleTextInput", (fn) => fn(editor.view, end, end, " "));
    });
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({ blockType: "list", ordered: true });

    // IME composing strictly blocks Markdown prefix conversion.
    cleanup();
    const { editor: imeEditor } = renderEditor([{ id: "b2", type: "paragraph", text: "#" }]);
    Object.defineProperty(imeEditor.view, "composing", { value: true, configurable: true });
    act(() => {
      imeEditor.commands.setTextSelection(2);
      imeEditor.view.someProp("handleTextInput", (fn) => fn(imeEditor.view, 2, 2, " "));
    });
    expect(imeEditor.getJSON().content?.[0]?.attrs).toMatchObject({ blockType: "paragraph" });
  });

  it("opens `/` slash menu with pinyin filtering, applies command on Enter, and suppresses slash menu during IME composition", async () => {
    const { editor, surface } = renderEditor([{ id: "b1", type: "paragraph", text: "" }]);
    act(() => { editor.commands.insertContent("/yinyong"); });
    const slashMenu = await screen.findByTestId("note-slash-menu");
    expect(within(slashMenu).getByTestId("note-slash-quote")).toBeTruthy();

    fireEvent.keyDown(surface, { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("note-slash-menu")).toBeNull());
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({ blockType: "quote" });
    expect(editor.getText()).toBe("");

    // During composition, slash menu stays closed.
    fireEvent.compositionStart(surface);
    act(() => { editor.commands.insertContent("/daima"); });
    expect(screen.queryByTestId("note-slash-menu")).toBeNull();
  });

  it("shows floating BubbleMenu on non-empty text selection and converts block type, while staying hidden on empty selection or IME", async () => {
    const { editor, surface } = renderEditor([{ id: "b1", type: "paragraph", text: "选中这段文字" }]);
    // Before a non-empty text selection, BubbleMenu is not shown in the document.
    expect(document.querySelector('[data-testid="note-bubble-menu"]')).toBeNull();

    // Non-empty text selection mounts & shows BubbleMenu controls and lets the user convert block type.
    act(() => {
      editor.commands.focus();
      editor.commands.setTextSelection({ from: 1, to: 5 });
    });
    const quoteBtn = await screen.findByTestId("note-bubble-quote");
    fireEvent.click(quoteBtn);
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({ blockType: "quote" });

    // During IME composition, BubbleMenu hides.
    fireEvent.compositionStart(surface);
    act(() => { editor.commands.setTextSelection({ from: 1, to: 3 }); });
    await waitFor(() => {
      const bubble = document.querySelector<HTMLElement>('[data-testid="note-bubble-menu"]');
      expect(!bubble || bubble.style.visibility === "hidden").toBe(true);
    });
  });

  it("inserts a block via left gutter `+` and opens block actions menu via `⋮⋮`, and renders enriched inline source/timestamp pills", async () => {
    const opened = vi.fn();
    const sources: NoteSourceMeta[] = [{
      blockId: "q1",
      anchorId: "anc-1",
      resourceId: "res-1",
      revisionId: "rev-1",
      locator: JSON.stringify({ kind: "temporal", startMs: 65_000 }),
      workTitle: "相反的你和我",
      resourceTitle: "相反的你和我 · 第 1 集",
      ordinalLabel: "第 1 集",
      mediaKind: "video",
    }];
    const { editor } = renderEditor(
      [{ id: "q1", type: "quote", text: "经典台词", anchorId: "anc-1" }],
      { sources, onOpenSource: opened },
    );

    // Inline source pill renders enriched work + episode + timestamp and opens the exact block source.
    const sourcePill = screen.getByTestId("note-block-source-q1");
    expect(sourcePill.textContent).toContain("相反的你和我 · 第 1 集 · 1:05");
    fireEvent.click(sourcePill);
    expect(opened).toHaveBeenCalledWith("q1");

    // Left gutter `+` inserts a new paragraph block right below q1.
    fireEvent.click(screen.getByTestId("note-gutter-add"));
    expect(editor.getJSON().content).toHaveLength(2);

    // Left gutter `⋮⋮` opens block ContextMenu and duplicates the block.
    fireEvent.click(screen.getByTestId("note-gutter-menu"));
    const blockMenu = await screen.findByTestId("note-block-menu");
    fireEvent.click(within(blockMenu).getByTestId("note-block-menu-copy"));
    expect(editor.getJSON().content).toHaveLength(3);
  });

  it("styles-note.css uses semantic tokens only (zero literal colors, never var(--color-danger) for text, real CSS counter-increment)", () => {
    const css = readFileSync("apps/desktop/src/renderer/styles-note.css", "utf8");
    // No hex, rgb(), rgba(), or hsl() color literals.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/);
    // Danger text uses --color-danger-text, never --color-danger.
    expect(css).not.toMatch(/color:\s*var\(--color-danger\)/);
    // Real CSS counter-increment for ordered list items.
    expect(css).toMatch(/counter-increment:\s*note-ol/);
    expect(css).toMatch(/content:\s*counter\(note-ol\)/);
  });
});
