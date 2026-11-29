import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { PluginKey } from "@tiptap/pm/state";
import Text from "@tiptap/extension-text";
import {
  ChevronDown, Code2, Copy, FileCode2, GripVertical, Heading1, Heading2, Heading3, ImagePlus, Layers,
  Link2, List, ListOrdered, MoreHorizontal, Pilcrow, Plus, Quote, Redo2, Scissors, Trash2, Undo2, X,
} from "lucide-react";
import { type NoteBlock, type NoteDocument } from "@manga/contracts/reading";
import { Menu, type MenuItem } from "./components/menu.tsx";
import { Popup } from "./components/popup.tsx";
import { EmbedHostContext, MangaEmbed } from "./embed/embed-node.tsx";
import { EmbedPicker } from "./embed/embed-picker.tsx";
import { MangaScreenshot, ScreenshotHostContext, ScreenshotPicker, type ScreenshotHost } from "./embed/screenshot-node.tsx";
import type { EmbedAttr, EmbedHost, EmbedItem } from "./embed/embed-types.ts";
import { isImeEvent } from "./lib/ime.ts";
import type { NoteSourceMeta } from "./lib/types.ts";
import { buildSlashCommands, detectSlashQuery, filterSlashCommands, formatNoteSourceBadge, type SlashCommand } from "./note-commands.ts";
import { MangaBlock, MangaDoc, blocksFromEditor, caretLocation, contentFrom, localStorageDrafts, type DraftStore } from "./note-schema.ts";
import { SourceEditor } from "./note-source-editor.tsx";
import { registerTiptapEditor } from "./voice/editable-target.ts";
import { ContextMenu, type ContextItem } from "./workspace/context-menu.tsx";

export { blocksFromEditor, caretLocation, contentFrom, localStorageDrafts, type DraftStore };

/** How long consecutive keystrokes collapse into one undo step. */
const COALESCE_MS = 700;

const BUBBLE_MENU_OPTIONS = { placement: "top" as const, offset: 8 };

type HistoryEntry = { blocks: NoteBlock[]; coalesceKey?: string; at: number };
type BlockRect = { top: number; height: number };
type SlashState = { blockId: string; from: number; to: number; query: string; index: number };

export function NoteEditor(props: {
  objectId: string;
  document: NoteDocument;
  revision: number;
  title: string;
  tags: string[];
  saveLabel: string;
  savingLabel: string;
  savedLabel: string;
  failedLabel: string;
  splitLabel: string;
  sourceLabel: string;
  labels: {
    blockInsert: string;
    blockRemove: string;
    blockMoveUp: string;
    blockMoveDown: string;
    blockCopy: string;
    blockMerge: string;
    blockType: string;
    typeParagraph: string;
    typeHeading: string;
    typeHeading1?: string;
    typeHeading2?: string;
    typeHeading3?: string;
    typeList: string;
    typeBulletList?: string;
    typeOrderedList?: string;
    typeQuote: string;
    typeCode: string;
    typePlain: string;
    draftRestored: string;
    draftDiscard: string;
    conflict: string;
    sourceStale: string;
    repairSource: string;
    undo: string;
    redo: string;
    undoHint: string;
    sourceEdit: string;
    sourceClose?: string;
    openSource?: string;
    moreActions?: string;
    blockActions?: string;
    slashEmpty?: string;
    slashHint?: string;
    bubbleMenu?: string;
    sourcePage?: (page: number) => string;
    sourceSelection?: string;
    retrySave?: string;
  };
  /** Enriched per-block source metadata returned by `notes.get` for inline source/timestamp badges. */
  sources?: NoteSourceMeta[];
  drafts?: DraftStore;
  /** Present when the embeds module is on: what this note's embed blocks show, and how to open or switch on what they point at. */
  embeds?: {
    t: EmbedHost["t"];
    formatDate: EmbedHost["formatDate"];
    items: Record<string, EmbedItem>;
    onOpen: EmbedHost["onOpen"];
    onEnable: EmbedHost["onEnable"];
    onRefresh: EmbedHost["onRefresh"];
  };
  /** Present when the library is on: the note can hold screenshots, which open the video or the page they were taken from. */
  screenshots?: { t: ScreenshotHost["t"]; onOpen: ScreenshotHost["onOpen"] };
  /** Set when the note's stored source no longer resolves, so the UI can offer the repair entry. */
  sourceStale?: boolean;
  /** Block the reader returned to, so the editor scrolls it into view instead of opening at the top. */
  focusBlockId?: string;
  onSave: (blocks: NoteBlock[], expectedRevision: number) => Promise<number | void>;
  onOpenSource?: (blockId: string) => void;
  onSourceStale?: () => void;
  onDraftRestored?: (blocks: NoteBlock[]) => void;
}) {
  const drafts = props.drafts ?? localStorageDrafts;
  const rootRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const slashAnchorRef = useRef<HTMLDivElement>(null);
  const bubblePluginKey = useRef(new PluginKey("noteBubbleMenu")).current;
  const [blocks, setBlocks] = useState(props.document.blocks);
  // The open document already matches its stored revision, so the editor starts at "已保存" instead of
  // claiming there is unsaved work the moment a note is recorded or reopened.
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("saved");
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(props.document.blocks[0]?.id ?? null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [blockRects, setBlockRects] = useState<Record<string, BlockRect>>({});
  const [gutterMenu, setGutterMenu] = useState<{ x: number; y: number; blockId: string } | null>(null);
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [draftNotice, setDraftNotice] = useState<{ blocks: NoteBlock[]; savedAt: string } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickingShot, setPickingShot] = useState(false);
  const [historyDepth, setHistoryDepth] = useState({ past: 0, future: 0 });
  const composing = useRef(false);
  const applying = useRef(false);
  const revision = useRef(props.revision);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef(props.document.blocks);
  const current = useRef(props.document.blocks);
  const draftOwner = useRef(props.objectId);
  const history = useRef<{ past: HistoryEntry[]; future: NoteBlock[][] }>({ past: [], future: [] });
  const breakNextHistory = useRef(false);
  const dirty = useRef(false);
  const inFlightPromise = useRef<Promise<void> | null>(null);
  const save = useRef(props.onSave);
  save.current = props.onSave;
  const metaRef = useRef({ drafts, title: props.title, tags: props.tags });
  metaRef.current = { drafts, title: props.title, tags: props.tags };
  const recordRef = useRef<(next: NoteBlock[], coalesceKey?: string, options?: { mirror?: boolean }) => void>(() => undefined);
  const initialised = useRef(false);
  useEffect(() => { revision.current = props.revision; }, [props.revision]);

  const labels = useMemo(() => ({
    ...props.labels,
    typeHeading1: props.labels.typeHeading1 ?? `${props.labels.typeHeading} 1`,
    typeHeading2: props.labels.typeHeading2 ?? `${props.labels.typeHeading} 2`,
    typeHeading3: props.labels.typeHeading3 ?? `${props.labels.typeHeading} 3`,
    typeBulletList: props.labels.typeBulletList ?? props.labels.typeList,
    typeOrderedList: props.labels.typeOrderedList ?? props.labels.typeList,
    moreActions: props.labels.moreActions ?? props.labels.blockType,
    blockActions: props.labels.blockActions ?? props.labels.blockType,
    slashEmpty: props.labels.slashEmpty ?? props.labels.blockInsert,
    slashHint: props.labels.slashHint ?? "",
    bubbleMenu: props.labels.bubbleMenu ?? props.labels.blockType,
    sourceClose: props.labels.sourceClose ?? props.sourceLabel,
    sourcePage: props.labels.sourcePage ?? ((page: number) => `P.${page}`),
    sourceSelection: props.labels.sourceSelection ?? "",
    retrySave: props.labels.retrySave ?? props.saveLabel,
  }), [props.labels, props.saveLabel, props.sourceLabel]);

  const slashCatalog = useMemo(() => buildSlashCommands({
    heading1: labels.typeHeading1,
    heading2: labels.typeHeading2,
    heading3: labels.typeHeading3,
    bulletList: labels.typeBulletList,
    orderedList: labels.typeOrderedList,
    quote: labels.typeQuote,
    code: labels.typeCode,
    plaintext: labels.typePlain,
    screenshot: props.screenshots?.t("screenshot.block.insert"),
    embed: props.embeds?.t("embed.insert"),
  }), [labels, props.embeds, props.screenshots]);

  const filteredSlash = useMemo(() => (slash ? filterSlashCommands(slashCatalog, slash.query) : []), [slash, slashCatalog]);

  const sourceByBlock = useMemo(() => {
    const map = new Map<string, NoteSourceMeta>();
    for (const item of props.sources ?? []) {
      if (item.blockId) map.set(item.blockId, item);
    }
    return map;
  }, [props.sources]);

  /** Drafts are only offered while the stored revision is the one the draft was written against. */
  useEffect(() => {
    if (initialised.current) return;
    initialised.current = true;
    const stored = drafts.read(props.objectId);
    if (stored?.blocks?.length && JSON.stringify(stored.blocks) !== JSON.stringify(props.document.blocks)) {
      setDraftNotice({ blocks: stored.blocks, savedAt: stored.savedAt });
    } else if (stored) {
      drafts.clear(props.objectId);
    }
  }, [drafts, props.document.blocks, props.objectId]);

  const syncSlashFromEditor = useCallback((instance: NonNullable<ReturnType<typeof useEditor>>) => {
    if (composing.current || instance.view.composing) {
      setSlash(null);
      return;
    }
    const { selection } = instance.state;
    if (!selection.empty) {
      setSlash(null);
      return;
    }
    const { $from } = selection;
    const parent = $from.parent;
    if (parent.type.name !== "mangaBlock" || parent.attrs.blockType === "code" || parent.attrs.blockType === "plaintext") {
      setSlash(null);
      return;
    }
    const before = parent.textBetween(0, $from.parentOffset, "\n", "\n");
    const detected = detectSlashQuery(before);
    if (!detected) {
      setSlash(null);
      return;
    }
    const blockStart = $from.start($from.depth);
    const from = blockStart + detected.startOffset;
    const to = selection.from;
    const blockId = String(parent.attrs.blockId ?? "");
    setSlash((prev) => ({
      blockId,
      from,
      to,
      query: detected.query,
      index: prev && prev.blockId === blockId && prev.query === detected.query ? prev.index : 0,
    }));
  }, []);

  const editor = useEditor({
    // History is kept at document level so both views share one stack; see pushHistory/undo/redo.
    extensions: [MangaDoc, MangaBlock, MangaEmbed, MangaScreenshot, Text],
    content: contentFrom(props.document.blocks),
    editorProps: { attributes: { "data-testid": "note-surface" } },
    onUpdate: ({ editor: instance }) => {
      if (applying.current) return;
      const next = blocksFromEditor(instance);
      const caret = caretLocation(instance);
      if (caret?.blockId) setSelectedId(caret.blockId);
      // The change came from Tiptap, so it must not be written back into it.
      recordRef.current(next, caret ? `text:${caret.blockId}` : "text:doc", { mirror: false });
      syncSlashFromEditor(instance);
    },
    onSelectionUpdate: ({ editor: instance }) => {
      if (applying.current) return;
      const caret = caretLocation(instance);
      if (caret?.blockId) setSelectedId(caret.blockId);
      syncSlashFromEditor(instance);
    },
  });

  useEffect(() => registerTiptapEditor(() => editor, {
    kind: "note",
    onBeforeStep: () => { breakNextHistory.current = true; },
  }), [editor]);

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    if (inFlightPromise.current) {
      await inFlightPromise.current;
      if (composing.current || !dirty.current) return;
    }
    if (composing.current || !dirty.current) return;
    const run = (async () => {
      while (dirty.current && !composing.current) {
        dirty.current = false;
        setState("saving");
        try {
          const savedRevision = await save.current(pending.current, revision.current);
          if (savedRevision !== undefined) revision.current = savedRevision;
          setConflict(false);
          if (!dirty.current) {
            metaRef.current.drafts.clear(draftOwner.current);
            setState("saved");
          }
        } catch (error) {
          dirty.current = true;
          setConflict(String((error as Error)?.message ?? "").includes("revision"));
          // The draft stays in storage so a failed save is never presented as saved.
          metaRef.current.drafts.write(draftOwner.current, { blocks: pending.current, title: metaRef.current.title, tags: metaRef.current.tags });
          setState("error");
          break;
        }
      }
    })();
    inFlightPromise.current = run;
    try {
      await run;
    } finally {
      if (inFlightPromise.current === run) inFlightPromise.current = null;
    }
  }, []);

  const schedule = useCallback((next: NoteBlock[]) => {
    pending.current = next;
    dirty.current = true;
    metaRef.current.drafts.write(draftOwner.current, { blocks: next, title: metaRef.current.title, tags: metaRef.current.tags });
    setState(composing.current ? "idle" : "saving");
    window.clearTimeout(timer.current);
    if (!composing.current) timer.current = window.setTimeout(() => { void flush(); }, 400);
  }, [flush]);

  useEffect(() => {
    const dom = editor?.view.dom;
    if (!dom) return;
    const start = () => {
      composing.current = true;
      setSlash(null);
      setState("idle");
      window.clearTimeout(timer.current);
      if (!editor.isDestroyed) {
        editor.view.dispatch(editor.state.tr.setMeta(bubblePluginKey, "hide"));
      }
    };
    const end = () => {
      composing.current = false;
      // Some IMEs commit before compositionend and emit no later input event.
      queueMicrotask(() => {
        if (!editor || editor.isDestroyed) return;
        const next = blocksFromEditor(editor);
        if (JSON.stringify(next) === JSON.stringify(current.current)) {
          // Nothing new since the last keystroke, but the committed text still has to be saved.
          if (dirty.current) schedule(next);
          return;
        }
        recordRef.current(next, "text:ime", { mirror: false });
      });
    };
    dom.addEventListener("compositionstart", start);
    dom.addEventListener("compositionend", end);
    return () => {
      dom.removeEventListener("compositionstart", start);
      dom.removeEventListener("compositionend", end);
      window.clearTimeout(timer.current);
      void flush();
    };
  }, [bubblePluginKey, editor, flush, schedule]);

  // Closing the window or leaving the page flushes synchronously enough to keep the draft and await any in-flight/dirty save.
  useEffect(() => {
    const saveNow = async () => {
      if (dirty.current) metaRef.current.drafts.write(draftOwner.current, { blocks: pending.current, title: metaRef.current.title, tags: metaRef.current.tags });
      await flush();
    };
    const onUnload = () => { void saveNow(); };
    const onVisibility = () => { if (document.visibilityState === "hidden") void saveNow(); };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("visibilitychange", onVisibility);
    const stopSaveNow = typeof window !== "undefined" ? window.manga?.onSaveNow?.(saveNow) : undefined;
    return () => {
      stopSaveNow?.();
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flush]);

  // Measure `.tiptap [data-block-id]` geometry relative to `.note-canvas-wrap` for left hover gutter, inline source pills, and code source buttons.
  const measureBlocks = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const base = canvas.getBoundingClientRect();
    const next: Record<string, BlockRect> = {};
    for (const node of canvas.querySelectorAll<HTMLElement>(".tiptap [data-block-id]")) {
      const id = node.getAttribute("data-block-id");
      if (!id) continue;
      const rect = node.getBoundingClientRect();
      next[id] = { top: Math.round(rect.top - base.top), height: Math.round(rect.height) };
    }
    setBlockRects((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, []);

  useLayoutEffect(() => {
    measureBlocks();
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measureBlocks());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [blocks, measureBlocks]);

  /** Push the in-memory blocks into Tiptap, so a source edit and the rich view never diverge. */
  function applyToEditor(next: NoteBlock[], focusBlockId?: string) {
    setSlash(null);
    if (!editor || editor.isDestroyed) return;
    applying.current = true;
    try {
      // The whole document is replaced, so the caret is restored into the target (or same) block afterwards.
      const caretBlock = focusBlockId ?? (editor ? caretLocation(editor)?.blockId : undefined);
      editor.commands.setContent(contentFrom(next), { emitUpdate: false });
      if (caretBlock) {
        let target: number | null = null;
        editor.state.doc.forEach((node, pos) => {
          if (String(node.attrs.blockId ?? "") === caretBlock && target === null) target = pos + 1;
        });
        if (target !== null) editor.commands.setTextSelection(Math.min(target, editor.state.doc.content.size));
      }
    } finally {
      applying.current = false;
    }
  }

  /**
   * One authoritative change path for both views: it records undo history, updates the block list and
   * mirrors the result into Tiptap. Consecutive typing on the same block collapses into one step.
   */
  function record(next: NoteBlock[], coalesceKey?: string, options: { mirror?: boolean; focusBlockId?: string } = {}) {
    const previous = current.current;
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    const forceBreak = breakNextHistory.current;
    breakNextHistory.current = false;
    const effectiveKey = forceBreak ? undefined : coalesceKey;
    const top = history.current.past[history.current.past.length - 1];
    const now = Date.now();
    const coalesce = Boolean(!forceBreak && effectiveKey && top && top.coalesceKey === effectiveKey && now - top.at < COALESCE_MS);
    if (!coalesce) history.current.past.push({ blocks: previous, coalesceKey: effectiveKey, at: now });
    else top!.at = now;
    if (history.current.past.length > 200) history.current.past.shift();
    history.current.future = [];
    current.current = next;
    setBlocks(next);
    setHistoryDepth({ past: history.current.past.length, future: 0 });
    if (options.mirror !== false) applyToEditor(next, options.focusBlockId);
    schedule(next);
  }
  recordRef.current = record;

  function undo() {
    setSlash(null);
    const entry = history.current.past.pop();
    if (!entry) return;
    history.current.future.push(current.current);
    current.current = entry.blocks;
    pending.current = entry.blocks;
    setBlocks(entry.blocks);
    setHistoryDepth({ past: history.current.past.length, future: history.current.future.length });
    applyToEditor(entry.blocks);
    schedule(entry.blocks);
  }

  function redo() {
    setSlash(null);
    const next = history.current.future.pop();
    if (!next) return;
    history.current.past.push({ blocks: current.current, at: Date.now() });
    current.current = next;
    setBlocks(next);
    setHistoryDepth({ past: history.current.past.length, future: history.current.future.length });
    applyToEditor(next);
    schedule(next);
  }

  // Returning from a source jump lands on the block the note was opened from.
  useEffect(() => {
    if (!props.focusBlockId) return;
    const esc = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(props.focusBlockId) : props.focusBlockId.replace(/["\\]/g, "\\$&");
    const target = rootRef.current?.querySelector(`[data-testid="block-${esc}"]`);
    target?.scrollIntoView({ block: "center" });
  }, [props.focusBlockId, props.objectId]);

  /** Toolbar operations act on the block the user is actually editing: source panel first, then caret, then last selected. */
  function activeIndex(): number {
    if (sourceId) {
      const index = blocks.findIndex((block) => block.id === sourceId);
      if (index >= 0) return index;
    }
    const location = editor ? caretLocation(editor) : null;
    const fromCaret = location ? blocks.findIndex((block) => block.id === location.blockId) : -1;
    if (fromCaret >= 0) return fromCaret;
    const fromSelected = blocks.findIndex((block) => block.id === selectedId);
    return fromSelected < 0 ? 0 : fromSelected;
  }

  const indexOf = (blockId?: string): number => {
    if (!blockId) return activeIndex();
    const found = blocks.findIndex((block) => block.id === blockId);
    return found >= 0 ? found : activeIndex();
  };

  /** An embed or screenshot block is put in, taken out or changed whole; it has no text to type into, split or merge. */
  const isAtomAt = (index: number) => blocks[index]?.type === "embed" || blocks[index]?.type === "screenshot";

  function splitAtCursor(blockId?: string) {
    if (composing.current || editor?.view.composing) return;
    const index = indexOf(blockId);
    const block = blocks[index];
    if (!block || isAtomAt(index)) return;
    const caret = editor ? caretLocation(editor) : null;
    const offset = sourceId === block.id
      ? [...block.text].length
      : caret && caret.blockId === block.id ? caret.offset : [...block.text].length;
    if (offset <= 0 || offset >= [...block.text].length) {
      if (sourceId === block.id) return;
      editor?.chain().focus().splitBlock().run();
      return;
    }
    // Split at the caret offset inside the block, keeping the block and anchor identity of the first half.
    const text = [...block.text];
    const created: NoteBlock = { id: `b_${crypto.randomUUID().slice(0, 8)}`, type: block.type, text: text.slice(offset).join("") };
    const next = blocks.map((item, position) => position === index ? { ...item, text: text.slice(0, offset).join("") } : item);
    next.splice(index + 1, 0, created);
    record(next, undefined, { focusBlockId: created.id });
    setSelectedId(created.id);
  }

  function insertBlock(type: string, options: { level?: number; ordered?: boolean; afterBlockId?: string } = {}) {
    const index = indexOf(options.afterBlockId);
    const next = [...blocks];
    const created: NoteBlock = {
      id: `b_${crypto.randomUUID().slice(0, 8)}`,
      type,
      text: "",
      ...(type === "heading" ? { level: options.level ?? 2 } : {}),
      ...(type === "list" ? { ordered: options.ordered ?? false } : {}),
    };
    next.splice(index + 1, 0, created);
    record(next, undefined, { focusBlockId: created.id });
    setSelectedId(created.id);
  }

  function insertScreenshot(screenshotId: string) {
    const index = activeIndex();
    const next = [...blocks];
    const created: NoteBlock = { id: `b_${crypto.randomUUID().slice(0, 8)}`, type: "screenshot", text: "", attrs: { screenshotId } };
    next.splice(index + 1, 0, created);
    setPickingShot(false);
    record(next);
    setSelectedId(created.id);
  }

  function insertEmbed(embed: EmbedAttr) {
    const index = activeIndex();
    const next = [...blocks];
    const created: NoteBlock = { id: `b_${crypto.randomUUID().slice(0, 8)}`, type: "embed", text: "", attrs: { embed } };
    next.splice(index + 1, 0, created);
    setPicking(false);
    record(next);
    setSelectedId(created.id);
  }

  function removeEmbed(blockId: string) {
    const next = current.current.filter((block) => block.id !== blockId);
    // A note always keeps at least one block to type into.
    record(next.length ? next : [{ id: `b_${crypto.randomUUID().slice(0, 8)}`, type: "paragraph", text: "" }]);
  }

  /** The target is gone: what the embed showed stays as an ordinary quote block, and the embed itself is dropped. */
  function keepSnapshot(blockId: string, item: EmbedItem) {
    const text = item.summary ? `${item.title}：${item.summary}` : item.title;
    record(current.current.map((block) => block.id === blockId ? { id: block.id, type: "quote", text } : block));
  }

  function openSourceBlock(id: string | null) {
    if (id) setSlash(null);
    setSourceId(id);
  }

  function removeBlock(blockId?: string) {
    if (blocks.length <= 1) return;
    const index = indexOf(blockId);
    const removed = blocks[index];
    const next = blocks.filter((_, position) => position !== index);
    const fallbackId = next[Math.min(index, next.length - 1)]?.id ?? null;
    if (removed) {
      if (sourceId === removed.id) setSourceId(null);
      if (hoveredId === removed.id) setHoveredId(null);
      if (selectedId === removed.id) setSelectedId(fallbackId);
      if (gutterMenu?.blockId === removed.id) setGutterMenu(null);
    }
    record(next, undefined, { focusBlockId: fallbackId ?? undefined });
  }

  /** Merging keeps the first block's identity (and its source anchor) and drops the second one. */
  function mergeBlock(blockId?: string) {
    const index = indexOf(blockId);
    const following = blocks[index + 1];
    const block = blocks[index];
    if (!block || !following || isAtomAt(index) || isAtomAt(index + 1)) return;
    const next = blocks
      .map((item, position) => position === index ? { ...item, text: item.text + following.text } : item)
      .filter((_, position) => position !== index + 1);
    if (sourceId === following.id) setSourceId(block.id);
    if (hoveredId === following.id) setHoveredId(block.id);
    if (selectedId === following.id) setSelectedId(block.id);
    if (gutterMenu?.blockId === following.id) setGutterMenu(null);
    record(next);
  }

  function moveBlock(direction: -1 | 1, blockId?: string) {
    const index = indexOf(blockId);
    const target = index + direction;
    if (target < 0 || target >= blocks.length) return;
    const next = [...blocks];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item!);
    record(next);
  }

  function copyBlock(blockId?: string) {
    const index = indexOf(blockId);
    const source = blocks[index];
    if (!source) return;
    // A copy is a new block with a new identity and no inherited source anchor.
    const next = [...blocks];
    next.splice(index + 1, 0, { ...source, id: `b_${crypto.randomUUID().slice(0, 8)}`, anchorId: undefined });
    record(next);
  }

  function setBlockType(type: string, options: { level?: number; ordered?: boolean; blockId?: string } = {}) {
    const index = indexOf(options.blockId);
    if (isAtomAt(index)) return;
    const next = blocks.map((block, position) => {
      if (position !== index) return block;
      const updated: NoteBlock = { ...block, type };
      if (type === "heading") updated.level = options.level ?? block.level ?? 2;
      else delete updated.level;
      if (type === "list") updated.ordered = options.ordered ?? block.ordered ?? false;
      else delete updated.ordered;
      return updated;
    });
    record(next, undefined, { focusBlockId: blocks[index]?.id });
  }

  function applySlashCommand(cmd: SlashCommand) {
    if (!editor || editor.isDestroyed || !slash) return;
    const { from, to, blockId } = slash;
    setSlash(null);
    const maxPos = editor.state.doc.content.size;
    if (from < 0 || to < from || to > maxPos) return;
    // Remove the `/query` trigger text first through ProseMirror, then apply the chosen block command.
    applying.current = true;
    try {
      editor.view.dispatch(editor.state.tr.delete(from, to));
    } finally {
      applying.current = false;
    }
    const cleaned = blocksFromEditor(editor);
    const targetIdx = cleaned.findIndex((b) => b.id === blockId);
    const target = cleaned[targetIdx];

    if (cmd.id === "screenshot") {
      record(cleaned, undefined, { mirror: false });
      setPickingShot(true);
      return;
    }
    if (cmd.id === "embed") {
      record(cleaned, undefined, { mirror: false });
      setPicking(true);
      return;
    }

    const spec: { type: string; level?: number; ordered?: boolean } = cmd.id === "heading1" ? { type: "heading", level: 1 }
      : cmd.id === "heading2" ? { type: "heading", level: 2 }
        : cmd.id === "heading3" ? { type: "heading", level: 3 }
          : cmd.id === "bulletList" ? { type: "list", ordered: false }
            : cmd.id === "orderedList" ? { type: "list", ordered: true }
              : cmd.id === "quote" ? { type: "quote" }
                : cmd.id === "code" ? { type: "code" }
                  : { type: "plaintext" };

    if (target && !target.text.trim()) {
      const next = cleaned.map((block, idx) => {
        if (idx !== targetIdx) return block;
        const updated: NoteBlock = { ...block, type: spec.type };
        if (spec.type === "heading") updated.level = spec.level ?? 2;
        else delete updated.level;
        if (spec.type === "list") updated.ordered = spec.ordered ?? false;
        else delete updated.ordered;
        return updated;
      });
      record(next, undefined, { focusBlockId: target.id });
    } else {
      const insertAt = targetIdx >= 0 ? targetIdx + 1 : cleaned.length;
      const created: NoteBlock = {
        id: `b_${crypto.randomUUID().slice(0, 8)}`,
        type: spec.type,
        text: "",
        ...(spec.type === "heading" ? { level: spec.level ?? 2 } : {}),
        ...(spec.type === "list" ? { ordered: spec.ordered ?? false } : {}),
      };
      const next = [...cleaned];
      next.splice(insertAt, 0, created);
      record(next, undefined, { focusBlockId: created.id });
      setSelectedId(created.id);
    }
    editor.commands.focus();
  }

  function restoreDraft() {
    if (!draftNotice) return;
    pending.current = draftNotice.blocks;
    dirty.current = true;
    record(draftNotice.blocks);
    props.onDraftRestored?.(draftNotice.blocks);
    setDraftNotice(null);
    void flush();
  }

  function discardDraft() {
    drafts.clear(props.objectId);
    setDraftNotice(null);
  }

  const shouldShowBubble = useCallback(({ editor: inst, state: edState }: { editor: NonNullable<ReturnType<typeof useEditor>>; state: NonNullable<ReturnType<typeof useEditor>>["state"] }) => {
    if (composing.current || inst.view.composing) return false;
    if (edState.selection.empty) return false;
    const { $from, $to } = edState.selection;
    return $from.parent.type.name === "mangaBlock" && $to.parent.type.name === "mangaBlock";
  }, []);

  const screenshotHost: ScreenshotHost | null = props.screenshots ? { t: props.screenshots.t, onOpen: props.screenshots.onOpen, onRemove: removeEmbed } : null;
  const embedHost: EmbedHost | null = props.embeds ? {
    t: props.embeds.t, formatDate: props.embeds.formatDate, items: props.embeds.items,
    onOpen: props.embeds.onOpen, onEnable: props.embeds.onEnable, onRefresh: props.embeds.onRefresh,
    onRemove: removeEmbed, onKeepSnapshot: keepSnapshot,
  } : null;

  const currentIdx = activeIndex();
  const activeBlock = blocks[currentIdx];
  const source = blocks.find((block) => block.id === sourceId);

  const activeBlockLabel = (() => {
    if (!activeBlock) return labels.typeParagraph;
    if (activeBlock.type === "heading") {
      return activeBlock.level === 1 ? labels.typeHeading1 : activeBlock.level === 3 ? labels.typeHeading3 : labels.typeHeading2;
    }
    if (activeBlock.type === "list") return activeBlock.ordered ? labels.typeOrderedList : labels.typeBulletList;
    if (activeBlock.type === "quote") return labels.typeQuote;
    if (activeBlock.type === "code") return labels.typeCode;
    if (activeBlock.type === "plaintext") return labels.typePlain;
    return labels.typeParagraph;
  })();

  const typeMenuItems: MenuItem[] = [
    { id: "paragraph", testId: "note-set-paragraph", label: labels.typeParagraph, checked: activeBlock?.type === "paragraph", onSelect: () => setBlockType("paragraph") },
    { id: "heading-1", testId: "note-set-heading-1", label: labels.typeHeading1, checked: activeBlock?.type === "heading" && activeBlock.level === 1, onSelect: () => setBlockType("heading", { level: 1 }) },
    { id: "heading", testId: "note-set-heading", label: labels.typeHeading2, checked: activeBlock?.type === "heading" && (activeBlock.level ?? 2) === 2, onSelect: () => setBlockType("heading", { level: 2 }) },
    { id: "heading-3", testId: "note-set-heading-3", label: labels.typeHeading3, checked: activeBlock?.type === "heading" && activeBlock.level === 3, onSelect: () => setBlockType("heading", { level: 3 }) },
    { id: "list", testId: "note-set-list", label: labels.typeBulletList, checked: activeBlock?.type === "list" && !activeBlock.ordered, onSelect: () => setBlockType("list", { ordered: false }) },
    { id: "ordered-list", testId: "note-set-ordered-list", label: labels.typeOrderedList, checked: activeBlock?.type === "list" && Boolean(activeBlock.ordered), onSelect: () => setBlockType("list", { ordered: true }) },
    { id: "quote", testId: "note-set-quote", label: labels.typeQuote, checked: activeBlock?.type === "quote", onSelect: () => setBlockType("quote") },
    { id: "code", testId: "note-set-code", label: labels.typeCode, checked: activeBlock?.type === "code", onSelect: () => setBlockType("code") },
    { id: "plaintext", testId: "note-set-plaintext", label: labels.typePlain, checked: activeBlock?.type === "plaintext", onSelect: () => setBlockType("plaintext") },
  ];

  const insertMenuItems: MenuItem[] = [
    { id: "paragraph", testId: "note-insert-paragraph", label: labels.typeParagraph, onSelect: () => insertBlock("paragraph") },
    { id: "heading", testId: "note-insert-heading", label: labels.typeHeading, onSelect: () => insertBlock("heading", { level: 2 }) },
    { id: "list", testId: "note-insert-list", label: labels.typeBulletList, onSelect: () => insertBlock("list", { ordered: false }) },
    { id: "ordered-list", testId: "note-insert-ordered-list", label: labels.typeOrderedList, onSelect: () => insertBlock("list", { ordered: true }) },
    { id: "quote", testId: "note-insert-quote", label: labels.typeQuote, onSelect: () => insertBlock("quote") },
    { id: "code", testId: "note-insert-code", label: labels.typeCode, onSelect: () => insertBlock("code") },
    { id: "plaintext", testId: "note-insert-plaintext", label: labels.typePlain, onSelect: () => insertBlock("plaintext") },
  ];

  const moreMenuItems: MenuItem[] = [
    { id: "split", testId: "note-split", label: props.splitLabel, disabled: isAtomAt(currentIdx), onSelect: () => splitAtCursor() },
    { id: "merge", testId: "note-block-merge", label: labels.blockMerge, disabled: blocks.length <= 1, onSelect: () => mergeBlock() },
    { id: "up", testId: "note-block-up", label: labels.blockMoveUp, disabled: currentIdx <= 0, onSelect: () => moveBlock(-1) },
    { id: "down", testId: "note-block-down", label: labels.blockMoveDown, disabled: currentIdx >= blocks.length - 1, onSelect: () => moveBlock(1) },
    { id: "copy", testId: "note-block-copy", label: labels.blockCopy, onSelect: () => copyBlock() },
    { id: "remove", testId: "note-block-remove", label: labels.blockRemove, danger: true, disabled: blocks.length <= 1, onSelect: () => removeBlock() },
  ];

  const liveIds = useMemo(() => new Set(blocks.map((block) => block.id)), [blocks]);
  const gutterBlockId = (hoveredId && liveIds.has(hoveredId) ? hoveredId : null)
    ?? (selectedId && liveIds.has(selectedId) ? selectedId : null)
    ?? blocks[0]?.id ?? null;
  const gutterTop = gutterBlockId && blockRects[gutterBlockId] ? blockRects[gutterBlockId]!.top : 0;
  const slashTop = slash && blockRects[slash.blockId] ? blockRects[slash.blockId]!.top + (blockRects[slash.blockId]!.height || 28) : 28;

  const gutterContextItems = (targetId: string): ContextItem[] => {
    const idx = blocks.findIndex((b) => b.id === targetId);
    const atom = idx >= 0 && isAtomAt(idx);
    return [
      { id: "to-paragraph", label: labels.typeParagraph, disabled: atom, onSelect: () => setBlockType("paragraph", { blockId: targetId }) },
      { id: "to-heading", label: labels.typeHeading2, disabled: atom, onSelect: () => setBlockType("heading", { level: 2, blockId: targetId }) },
      { id: "to-list", label: labels.typeBulletList, disabled: atom, onSelect: () => setBlockType("list", { ordered: false, blockId: targetId }) },
      { id: "to-quote", label: labels.typeQuote, disabled: atom, onSelect: () => setBlockType("quote", { blockId: targetId }) },
      { id: "to-code", label: labels.typeCode, disabled: atom, onSelect: () => setBlockType("code", { blockId: targetId }) },
      { id: "up", label: labels.blockMoveUp, separatorBefore: true, disabled: idx <= 0, onSelect: () => moveBlock(-1, targetId) },
      { id: "down", label: labels.blockMoveDown, disabled: idx < 0 || idx >= blocks.length - 1, onSelect: () => moveBlock(1, targetId) },
      { id: "split", label: props.splitLabel, disabled: atom, onSelect: () => splitAtCursor(targetId) },
      { id: "merge", label: labels.blockMerge, disabled: blocks.length <= 1 || atom, onSelect: () => mergeBlock(targetId) },
      { id: "copy", label: labels.blockCopy, onSelect: () => copyBlock(targetId) },
      { id: "source", label: labels.sourceEdit, disabled: atom, onSelect: () => openSourceBlock(targetId) },
      { id: "remove", label: labels.blockRemove, danger: true, separatorBefore: true, disabled: blocks.length <= 1, onSelect: () => removeBlock(targetId) },
    ];
  };

  const anchoredBlocks = blocks.filter((block) => block.anchorId);
  const codeBlocks = blocks.filter((block) => block.type === "code" || block.type === "plaintext");

  const statusText = state === "saving" ? props.savingLabel : state === "saved" ? props.savedLabel : state === "error" ? props.failedLabel : props.saveLabel;

  return (
    <section
      ref={rootRef}
      className="note-editor-root"
      data-testid="note-editor"
      data-save-state={state}
      data-conflict={conflict ? "true" : "false"}
      // One shared undo stack for both views, so the same shortcut works wherever the caret is.
      onKeyDown={(event) => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey || isImeEvent(event, composing.current)) return;
        if (document.querySelector('[role="dialog"]')) return;
        const pressed = event.key.toLowerCase();
        if (pressed === "z" && !event.shiftKey) { event.preventDefault(); undo(); }
        else if (pressed === "y" || (pressed === "z" && event.shiftKey)) { event.preventDefault(); redo(); }
      }}
    >
      {/* Single compact sticky icon toolbar */}
      <div className="note-toolbar" role="toolbar" aria-label={labels.blockType} data-testid="note-toolbar">
        <button type="button" className="note-tb-btn" data-testid="note-undo" aria-label={labels.undo} title={labels.undoHint} onMouseDown={(e) => e.preventDefault()} onClick={undo} disabled={!historyDepth.past}><Undo2 size={15} aria-hidden="true" /></button>
        <button type="button" className="note-tb-btn" data-testid="note-redo" aria-label={labels.redo} title={labels.redo} onMouseDown={(e) => e.preventDefault()} onClick={redo} disabled={!historyDepth.future}><Redo2 size={15} aria-hidden="true" /></button>
        <span className="note-tb-sep" aria-hidden="true" />
        <Menu
          testId="note-type-menu"
          label={labels.blockType}
          className="note-tb-menu"
          items={typeMenuItems}
          trigger={<span className="note-tb-picker"><span>{activeBlockLabel}</span><ChevronDown size={13} aria-hidden="true" /></span>}
        />
        <span className="note-tb-sep" aria-hidden="true" />
        <button type="button" className="note-tb-btn" data-testid="note-quick-heading" aria-label={labels.typeHeading2} title={labels.typeHeading2} aria-pressed={activeBlock?.type === "heading"} onMouseDown={(e) => e.preventDefault()} onClick={() => setBlockType(activeBlock?.type === "heading" ? "paragraph" : "heading", { level: 2 })}><Heading2 size={15} aria-hidden="true" /></button>
        <button type="button" className="note-tb-btn" data-testid="note-quick-list" aria-label={labels.typeBulletList} title={labels.typeBulletList} aria-pressed={activeBlock?.type === "list" && !activeBlock.ordered} onMouseDown={(e) => e.preventDefault()} onClick={() => setBlockType(activeBlock?.type === "list" && !activeBlock.ordered ? "paragraph" : "list", { ordered: false })}><List size={15} aria-hidden="true" /></button>
        <button type="button" className="note-tb-btn" data-testid="note-quick-ordered-list" aria-label={labels.typeOrderedList} title={labels.typeOrderedList} aria-pressed={activeBlock?.type === "list" && Boolean(activeBlock.ordered)} onMouseDown={(e) => e.preventDefault()} onClick={() => setBlockType(activeBlock?.type === "list" && activeBlock.ordered ? "paragraph" : "list", { ordered: true })}><ListOrdered size={15} aria-hidden="true" /></button>
        <button type="button" className="note-tb-btn" data-testid="note-quick-quote" aria-label={labels.typeQuote} title={labels.typeQuote} aria-pressed={activeBlock?.type === "quote"} onMouseDown={(e) => e.preventDefault()} onClick={() => setBlockType(activeBlock?.type === "quote" ? "paragraph" : "quote")}><Quote size={15} aria-hidden="true" /></button>
        <button type="button" className="note-tb-btn" data-testid="note-quick-code" aria-label={labels.typeCode} title={labels.typeCode} aria-pressed={activeBlock?.type === "code"} onMouseDown={(e) => e.preventDefault()} onClick={() => setBlockType(activeBlock?.type === "code" ? "paragraph" : "code")}><Code2 size={15} aria-hidden="true" /></button>
        <span className="note-tb-sep" aria-hidden="true" />
        <Menu
          testId="note-insert-menu"
          label={labels.blockInsert}
          className="note-tb-menu"
          items={insertMenuItems}
          trigger={<Plus size={15} aria-hidden="true" />}
        />
        {props.screenshots ? <button type="button" className="note-tb-btn" data-testid="note-insert-screenshot" aria-label={props.screenshots.t("screenshot.block.insert")} title={props.screenshots.t("screenshot.block.insert")} onMouseDown={(e) => e.preventDefault()} onClick={() => setPickingShot(true)}><ImagePlus size={15} aria-hidden="true" /></button> : null}
        {props.embeds ? <button type="button" className="note-tb-btn" data-testid="note-insert-embed" aria-label={props.embeds.t("embed.insert")} title={props.embeds.t("embed.insert")} onMouseDown={(e) => e.preventDefault()} onClick={() => setPicking(true)}><Layers size={15} aria-hidden="true" /></button> : null}
        <span className="note-tb-sep" aria-hidden="true" />
        <button type="button" className="note-tb-btn" data-testid="note-source-toggle" aria-label={labels.sourceEdit} title={labels.sourceEdit} aria-pressed={Boolean(sourceId)} onMouseDown={(e) => e.preventDefault()} onClick={() => openSourceBlock(sourceId || isAtomAt(currentIdx) ? null : blocks[currentIdx]?.id ?? null)}><FileCode2 size={15} aria-hidden="true" /></button>
        <Menu
          testId="note-more-menu"
          label={labels.moreActions}
          className="note-tb-menu"
          align="end"
          items={moreMenuItems}
          trigger={<MoreHorizontal size={15} aria-hidden="true" />}
        />
        <span className="note-tb-spacer" />
        <span className="note-save-status" data-state={state} data-testid="note-save-status">{statusText}</span>
        {state === "error" ? <button type="button" className="note-retry-btn" data-testid="note-retry-save" onClick={() => void flush()}>{labels.retrySave}</button> : null}
      </div>

      {conflict ? <p role="alert" className="note-banner note-banner-danger" data-testid="note-conflict">{labels.conflict}</p> : null}
      {draftNotice ? (
        <div role="status" className="note-banner note-banner-warn" data-testid="note-draft-notice">
          <span>{labels.draftRestored} · {draftNotice.savedAt}</span>
          <div className="note-banner-actions">
            <button type="button" className="secondary-button" data-testid="note-draft-restore" onClick={restoreDraft}>{labels.draftRestored}</button>
            <button type="button" className="link-button" data-testid="note-draft-discard" onClick={discardDraft}>{labels.draftDiscard}</button>
          </div>
        </div>
      ) : null}
      {props.sourceStale ? (
        <div className="note-banner note-banner-warn" data-testid="note-source-stale">
          <span>{labels.sourceStale}</span>
          {props.onSourceStale || props.onOpenSource ? <button type="button" className="secondary-button" data-testid="note-source-repair" onClick={() => {
            const active = blocks[activeIndex()];
            if (active?.anchorId && props.onOpenSource) props.onOpenSource(active.id);
            else props.onSourceStale?.();
          }}>{labels.repairSource}</button> : null}
        </div>
      ) : null}

      {/* Distraction-free canvas with lightweight DOM-rect left hover gutter, inline source pills, slash menu, and BubbleMenu */}
      <div
        ref={canvasRef}
        className="note-canvas-wrap"
        onMouseMove={(event) => {
          const hit = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-block-id]");
          const id = hit?.getAttribute("data-block-id") ?? null;
          if (id && id !== hoveredId) setHoveredId(id);
        }}
        onMouseLeave={() => setHoveredId(null)}
        onKeyDownCapture={(event) => {
          if (!slash || isImeEvent(event, composing.current)) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setSlash(null);
            return;
          }
          if (!filteredSlash.length) return;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            event.stopPropagation();
            setSlash((prev) => prev ? { ...prev, index: (prev.index + 1) % filteredSlash.length } : null);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            setSlash((prev) => prev ? { ...prev, index: (prev.index - 1 + filteredSlash.length) % filteredSlash.length } : null);
          } else if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            const chosen = filteredSlash[slash.index] ?? filteredSlash[0];
            if (chosen) applySlashCommand(chosen);
          }
        }}
      >
        {gutterBlockId ? (
          <div className="note-gutter" data-testid="note-gutter" data-gutter-block-id={gutterBlockId} style={{ top: gutterTop }}>
            <button
              type="button"
              className="note-gutter-btn"
              data-testid="note-gutter-add"
              aria-label={labels.blockInsert}
              title={labels.blockInsert}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insertBlock("paragraph", { afterBlockId: gutterBlockId })}
            ><Plus size={14} aria-hidden="true" /></button>
            <button
              type="button"
              className="note-gutter-btn"
              data-testid="note-gutter-menu"
              aria-label={labels.blockActions}
              title={labels.blockActions}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setGutterMenu({ x: Math.round(rect.left), y: Math.round(rect.bottom + 4), blockId: gutterBlockId });
              }}
            ><GripVertical size={14} aria-hidden="true" /></button>
          </div>
        ) : null}

        <EmbedHostContext.Provider value={embedHost}>
          <ScreenshotHostContext.Provider value={screenshotHost}>
            <EditorContent editor={editor} />
          </ScreenshotHostContext.Provider>
        </EmbedHostContext.Provider>

        {/* Per-block inline clickable source/timestamp pills and code-block inline source-edit buttons */}
        {props.onOpenSource && anchoredBlocks.length > 0 ? (
          <div className="note-block-overlays" aria-label={labels.openSource ?? labels.sourceEdit}>
            {anchoredBlocks.map((block) => {
              const rect = blockRects[block.id];
              const badgeText = formatNoteSourceBadge(sourceByBlock.get(block.id), {
                fallback: labels.openSource ?? labels.sourceEdit,
                pageLabel: labels.sourcePage,
                selectionLabel: labels.sourceSelection,
              });
              return (
                <button
                  key={`source-${block.id}`}
                  type="button"
                  className="note-source-pill"
                  data-testid={`note-block-source-${block.id}`}
                  style={rect ? { top: rect.top } : undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => props.onOpenSource?.(block.id)}
                >
                  <Link2 size={12} aria-hidden="true" />
                  <span className="truncate">{badgeText}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {codeBlocks.length > 0 ? (
          <div className="note-code-overlays">
            {codeBlocks.map((block) => {
              const rect = blockRects[block.id];
              return (
                <button
                  key={`code-src-${block.id}`}
                  type="button"
                  className="note-code-source-btn"
                  data-testid={`source-${block.id}`}
                  style={rect ? { top: rect.top + 6 } : undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => openSourceBlock(block.id)}
                >
                  <FileCode2 size={12} aria-hidden="true" />
                  <span>{props.sourceLabel}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Invisible anchor aligned to the active block for the `/` slash command Popup */}
        <div ref={slashAnchorRef} className="note-slash-anchor" style={{ top: slashTop }} aria-hidden="true" />
        {slash ? (
          <Popup
            anchor={slashAnchorRef}
            onClose={() => setSlash(null)}
            role="listbox"
            label={labels.blockInsert}
            testId="note-slash-menu"
            className="note-slash-menu"
          >
            {filteredSlash.length === 0 ? (
              <div className="note-slash-empty" data-testid="note-slash-empty">{labels.slashEmpty}</div>
            ) : filteredSlash.map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={idx === slash.index}
                className="note-slash-item"
                data-testid={`note-slash-${cmd.id}`}
                data-active={idx === slash.index ? "true" : undefined}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setSlash((prev) => prev ? { ...prev, index: idx } : null)}
                onClick={() => applySlashCommand(cmd)}
              >
                {cmd.id === "heading1" ? <Heading1 size={14} aria-hidden="true" />
                  : cmd.id === "heading2" ? <Heading2 size={14} aria-hidden="true" />
                    : cmd.id === "heading3" ? <Heading3 size={14} aria-hidden="true" />
                      : cmd.id === "bulletList" ? <List size={14} aria-hidden="true" />
                        : cmd.id === "orderedList" ? <ListOrdered size={14} aria-hidden="true" />
                          : cmd.id === "quote" ? <Quote size={14} aria-hidden="true" />
                            : cmd.id === "code" ? <Code2 size={14} aria-hidden="true" />
                              : cmd.id === "screenshot" ? <ImagePlus size={14} aria-hidden="true" />
                                : cmd.id === "embed" ? <Layers size={14} aria-hidden="true" />
                                  : <Pilcrow size={14} aria-hidden="true" />}
                <span>{cmd.label}</span>
              </button>
            ))}
          </Popup>
        ) : null}

        {editor ? (
          <BubbleMenu
            editor={editor}
            pluginKey={bubblePluginKey}
            updateDelay={80}
            shouldShow={shouldShowBubble}
            options={BUBBLE_MENU_OPTIONS}
            className="selection-bubble note-bubble-menu"
            role="toolbar"
            aria-label={labels.bubbleMenu}
            data-testid="note-bubble-menu"
          >
            <button type="button" className={`selection-bubble-btn${activeBlock?.type === "paragraph" ? " selection-bubble-btn-accent" : ""}`} data-testid="note-bubble-paragraph" aria-label={labels.typeParagraph} aria-pressed={activeBlock?.type === "paragraph"} title={labels.typeParagraph} onMouseDown={(e) => e.preventDefault()} onClick={() => setBlockType("paragraph")}><Pilcrow size={14} aria-hidden="true" /></button>
            <button type="button" className={`selection-bubble-btn${activeBlock?.type === "heading" ? " selection-bubble-btn-accent" : ""}`} data-testid="note-bubble-heading" aria-label={labels.typeHeading2} aria-pressed={activeBlock?.type === "heading"} title={labels.typeHeading2} onMouseDown={(e) => e.preventDefault()} onClick={() => setBlockType("heading", { level: 2 })}><Heading2 size={14} aria-hidden="true" /></button>
            <button type="button" className={`selection-bubble-btn${activeBlock?.type === "list" ? " selection-bubble-btn-accent" : ""}`} data-testid="note-bubble-list" aria-label={labels.typeBulletList} aria-pressed={activeBlock?.type === "list" && !activeBlock.ordered} title={labels.typeBulletList} onMouseDown={(e) => e.preventDefault()} onClick={() => setBlockType("list", { ordered: false })}><List size={14} aria-hidden="true" /></button>
            <button type="button" className={`selection-bubble-btn${activeBlock?.type === "quote" ? " selection-bubble-btn-accent" : ""}`} data-testid="note-bubble-quote" aria-label={labels.typeQuote} aria-pressed={activeBlock?.type === "quote"} title={labels.typeQuote} onMouseDown={(e) => e.preventDefault()} onClick={() => setBlockType("quote")}><Quote size={14} aria-hidden="true" /></button>
            <button type="button" className={`selection-bubble-btn${activeBlock?.type === "code" ? " selection-bubble-btn-accent" : ""}`} data-testid="note-bubble-code" aria-label={labels.typeCode} aria-pressed={activeBlock?.type === "code"} title={labels.typeCode} onMouseDown={(e) => e.preventDefault()} onClick={() => setBlockType("code")}><Code2 size={14} aria-hidden="true" /></button>
            <span className="note-tb-sep" aria-hidden="true" />
            <button type="button" className="selection-bubble-btn" data-testid="note-bubble-split" aria-label={props.splitLabel} title={props.splitLabel} onMouseDown={(e) => e.preventDefault()} onClick={() => splitAtCursor()}><Scissors size={14} aria-hidden="true" /></button>
            <button type="button" className="selection-bubble-btn" data-testid="note-bubble-copy" aria-label={labels.blockCopy} title={labels.blockCopy} onMouseDown={(e) => e.preventDefault()} onClick={() => copyBlock()}><Copy size={14} aria-hidden="true" /></button>
            {activeBlock && (activeBlock.type === "code" || activeBlock.type === "plaintext") ? (
              <button type="button" className="selection-bubble-btn" data-testid="note-bubble-source" aria-label={labels.sourceEdit} title={labels.sourceEdit} onMouseDown={(e) => e.preventDefault()} onClick={() => openSourceBlock(activeBlock.id)}><FileCode2 size={14} aria-hidden="true" /></button>
            ) : null}
            {blocks.length > 1 ? (
              <button type="button" className="selection-bubble-btn" data-testid="note-bubble-remove" aria-label={labels.blockRemove} title={labels.blockRemove} onMouseDown={(e) => e.preventDefault()} onClick={() => removeBlock()}><Trash2 size={14} aria-hidden="true" /></button>
            ) : null}
          </BubbleMenu>
        ) : null}
      </div>

      {gutterMenu ? (
        <ContextMenu
          x={gutterMenu.x}
          y={gutterMenu.y}
          label={labels.blockActions}
          items={gutterContextItems(gutterMenu.blockId)}
          onClose={() => setGutterMenu(null)}
          testId="note-block-menu"
        />
      ) : null}

      {pickingShot && props.screenshots ? <ScreenshotPicker t={props.screenshots.t} onPick={insertScreenshot} onClose={() => setPickingShot(false)} /> : null}
      {picking && props.embeds ? <EmbedPicker t={props.embeds.t} noteId={props.objectId} onPick={insertEmbed} onClose={() => setPicking(false)} /> : null}

      {source ? (
        <div className="note-source-panel">
          <div className="note-source-head">
            <span className="note-source-label"><FileCode2 size={13} aria-hidden="true" />{props.sourceLabel}</span>
            <button type="button" className="note-tb-btn" data-testid="note-source-close" aria-label={labels.sourceClose} title={labels.sourceClose} onClick={() => setSourceId(null)}><X size={14} aria-hidden="true" /></button>
          </div>
          <SourceEditor
            blockId={source.id}
            text={source.text}
            onBeforeStep={() => { breakNextHistory.current = true; }}
            onChange={(text) => {
              // Source edits go through the same authoritative path, so the rich view cannot overwrite them.
              const next = current.current.map((block) => block.id === source.id ? { ...block, text } : block);
              record(next, `text:${source.id}`);
            }}
            onComposition={(active) => {
              composing.current = active;
              if (active) { setState("idle"); window.clearTimeout(timer.current); return; }
              // The committed source text must still be saved even if no later input event arrives.
              queueMicrotask(() => { if (!composing.current && dirty.current) schedule(pending.current); });
            }}
          />
        </div>
      ) : null}

      {labels.slashHint && blocks.length === 1 && !blocks[0]?.text && blocks[0]?.type === "paragraph" ? (
        <p className="note-canvas-hint" aria-hidden="true">{labels.slashHint}</p>
      ) : null}
    </section>
  );
}
