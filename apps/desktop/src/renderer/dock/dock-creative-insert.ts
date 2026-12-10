import type { SourceLocator, VideoClipView } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import { asArray, attempt } from "../lib/api.ts";
import { locatorLabel } from "../lib/chat-model.ts";
import {
  MINDMAP_MAX_REFS_PER_NODE,
  creativeRefKey,
  getDraftBridge,
  type CreativeInsertRecordKind,
  type DraftTabBridge,
  type MindmapBridgeAddResult,
  type MindmapBridgeNodeOption,
  type MindmapBridgeRefItem,
  type MindmapTabBridge,
  type WhiteboardBridgeAddResult,
  type WhiteboardBridgeRefItem,
  type WhiteboardTabBridge,
} from "../lib/creative-tab-bridge.ts";
import { formatClock } from "../readers/video-model.ts";
import type { ScopeRecordItemView } from "./use-scope-records.ts";

type T = Translator["t"];

export type DockCreativeMode = "whiteboard" | "mindmap" | "draft";

/** Normalized dock record metadata used for direct insertion into whiteboards, mind maps, and drafts. */
export type CreativeInsertRecord = {
  kind: CreativeInsertRecordKind;
  id: string;
  title: string;
  preview?: string;
  text?: string | null;
  quote?: string | null;
  note?: string | null;
  workTitle?: string | null;
  resourceLabel?: string | null;
  unitLabel?: string | null;
  locator?: SourceLocator | null;
  pageNumber?: number | null;
  pageLabel?: string | null;
  positionMs?: number | null;
  inMs?: number | null;
  outMs?: number | null;
  durationMs?: number | null;
  subtitleText?: string | null;
};

/** Contextual insert controller passed from `DockPanel` into asset tabs and `DockBatchBar`. */
export type DockCreativeInsert = {
  mode: DockCreativeMode;
  /** True when the live target is ready (draft requires a mounted ready `DraftTabBridge`). */
  ready: boolean;
  /** Keys (`creativeRefKey(kind, id)`) already attached to the current whiteboard or selected mind map node. */
  presentKeys: ReadonlySet<string>;
  /** Inserts a single record directly into the active whiteboard, mind map node, or draft. */
  insertOne: (record: CreativeInsertRecord) => Promise<boolean>;
  /** Inserts multiple selected records in a single undoable batch. */
  insertMany: (records: readonly CreativeInsertRecord[]) => Promise<boolean>;
};

export type CreativeToast = {
  kind: "notice" | "error";
  message: string;
};

export type RawMindmapNode = {
  id: string;
  parentId: string | null;
  sortKey: string;
  text: string;
  refs?: Array<{ kind: string; targetId: string }>;
};

const TRUNCATION_THRESHOLD = 3800;
const TEMPORAL_QUOTE_RE = /^\d+:\d{2}(?::\d{2})?(?:\s*[—–-]\s*\d+:\d{2}(?::\d{2})?)?$/;

function kindLabel(t: T, kind: CreativeInsertRecordKind): string {
  switch (kind) {
    case "note": return t("dock.refKind.note");
    case "screenshot": return t("dock.refKind.screenshot");
    case "recording": return t("dock.refKind.recording");
    case "clip": return t("dock.refKind.clip");
  }
}

function formatClipRange(inMs: number | null | undefined, outMs: number | null | undefined): string | null {
  if (typeof inMs === "number" && typeof outMs === "number") {
    return `${formatClock(inMs)}–${formatClock(outMs)}`;
  }
  return null;
}

/** Converts a `scope.records` row into a `CreativeInsertRecord`. */
export function creativeRecordFromScopeItem(t: T, item: ScopeRecordItemView): CreativeInsertRecord {
  const extraNote = (item as ScopeRecordItemView & { note?: string | null }).note;
  const fallbackTitle = item.title.trim()
    || (item.kind === "clip" ? (formatClipRange(item.inMs, item.outMs) ?? "") : "")
    || item.preview.trim()
    || (item.kind === "recording" ? `${kindLabel(t, "recording")} ${formatClock(item.durationMs ?? 0)}` : kindLabel(t, item.kind));
  return {
    kind: item.kind,
    id: item.id,
    title: fallbackTitle,
    preview: item.preview,
    text: item.text ?? null,
    quote: item.quote ?? null,
    note: extraNote ?? null,
    workTitle: item.workTitle,
    resourceLabel: item.resourceLabel,
    unitLabel: item.unitLabel,
    locator: item.locator ?? null,
    pageNumber: item.pageNumber ?? null,
    pageLabel: item.pageLabel,
    positionMs: item.positionMs,
    inMs: item.inMs ?? null,
    outMs: item.outMs ?? null,
    durationMs: item.durationMs,
    subtitleText: item.subtitleText,
  };
}

/** Converts a standalone `VideoClipView` into a `CreativeInsertRecord`. */
export function creativeRecordFromClip(clip: VideoClipView): CreativeInsertRecord {
  const unit = clip.unitLabel || clip.resourceLabel;
  const range = formatClipRange(clip.inMs, clip.outMs);
  const title = clip.title.trim() || [unit, range].filter(Boolean).join(" ") || clip.id;
  return {
    kind: "clip",
    id: clip.id,
    title,
    preview: clip.note,
    note: clip.note,
    workTitle: clip.workTitle,
    resourceLabel: clip.resourceLabel,
    unitLabel: clip.unitLabel,
    positionMs: clip.inMs,
    inMs: clip.inMs,
    outMs: clip.outMs,
    durationMs: clip.durationMs,
  };
}

function blockquoteLines(raw: string): string[] {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const trimmed = line.trimEnd();
      return trimmed ? `> ${trimmed}` : ">";
    });
}

function originSuffix(record: CreativeInsertRecord): string {
  const parts = [record.workTitle?.trim(), (record.unitLabel || record.resourceLabel)?.trim()].filter(Boolean);
  return parts.length > 0 ? ` (${parts.join(" · ")})` : "";
}

/** Formats one record as a clean Markdown citation block ready for insertion into a Draft. */
export function formatCreativeRecordMarkdown(t: T, record: CreativeInsertRecord): string {
  const title = record.title.trim();
  const origin = originSuffix(record);

  if (record.kind === "note") {
    const anchor = record.locator
      ? locatorLabel(t, record.locator, record.pageNumber ?? null)
      : (typeof record.positionMs === "number" ? formatClock(record.positionMs) : (record.pageLabel?.trim() || null));
    const tag = `[${kindLabel(t, "note")}${anchor ? ` ${anchor}` : ""}]`;
    const header = `> ${tag}${title ? ` ${title}` : ""}${origin}`;
    const body = (record.text ?? record.preview ?? "").trim();
    const quote = (record.quote ?? "").trim();
    const lines = [header];
    const skipTemporalQuote = record.locator?.kind === "temporal" && TEMPORAL_QUOTE_RE.test(quote);
    if (quote && !skipTemporalQuote && quote !== anchor && quote !== title && quote !== body) {
      lines.push(...blockquoteLines(`"${quote}"`));
    }
    if (body && body !== title) {
      lines.push(...blockquoteLines(body));
    }
    return lines.join("\n");
  }

  if (record.kind === "screenshot") {
    const loc = typeof record.positionMs === "number"
      ? formatClock(record.positionMs)
      : (record.pageLabel?.trim()
        || (typeof record.pageNumber === "number" ? t("chat.source.page", { page: record.pageNumber }) : null));
    const tag = `[${kindLabel(t, "screenshot")}${loc ? ` ${loc}` : ""}]`;
    const header = `> ${tag}${title ? ` ${title}` : ""}${origin}`;
    const subtitle = (record.subtitleText ?? "").trim();
    const lines = [header];
    if (subtitle) {
      lines.push(`> ${t("dock.creative.draft.subtitle", { text: subtitle })}`);
    }
    return lines.join("\n");
  }

  if (record.kind === "recording") {
    const dur = typeof record.durationMs === "number" && record.durationMs > 0 ? formatClock(record.durationMs) : null;
    const tag = `[${kindLabel(t, "recording")}${dur ? ` ${dur}` : ""}]`;
    const header = `> ${tag}${title ? ` ${title}` : ""}${origin}`;
    const transcript = (record.text ?? record.preview ?? "").trim();
    const lines = [header];
    if (transcript && transcript !== title) {
      lines.push(...blockquoteLines(transcript));
    }
    return lines.join("\n");
  }

  // clip
  const range = formatClipRange(record.inMs, record.outMs)
    ?? (typeof record.positionMs === "number" ? formatClock(record.positionMs) : null);
  const tag = `[${kindLabel(t, "clip")}${range ? ` ${range}` : ""}]`;
  const header = `> ${tag}${title ? ` ${title}` : ""}${origin}`;
  const noteText = (record.note ?? record.preview ?? "").trim();
  const lines = [header];
  if (noteText && noteText !== title) {
    lines.push(...blockquoteLines(noteText));
  }
  return lines.join("\n");
}

/** Joins multiple formatted record citations with a blank line (`\n\n`). */
export function formatCreativeBatchMarkdown(t: T, records: readonly CreativeInsertRecord[]): string {
  return records
    .map((record) => formatCreativeRecordMarkdown(t, record).trim())
    .filter(Boolean)
    .join("\n\n");
}

function needsFullBodyFetch(text: string | null | undefined): boolean {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return true;
  if (trimmed.length >= TRUNCATION_THRESHOLD) return true;
  return trimmed.endsWith("…") || trimmed.endsWith("...");
}

/**
 * Fetches full body/transcript from backend RPC when a `scope.records` entry is missing or truncated:
 * - `note`: `notes.get`
 * - `recording`: `capture.review` (transcript segments fallback)
 * - `clip`: `clip.get` when timestamps are absent
 */
export async function resolveFullCreativeRecord(record: CreativeInsertRecord): Promise<CreativeInsertRecord> {
  if (record.kind === "note" && needsFullBodyFetch(record.text)) {
    const res = await attempt<{
      title?: string;
      document?: { blocks?: Array<{ text?: string }> };
    }>("notes.get", { objectId: record.id });
    if (res.ok) {
      const blocks = asArray<{ text?: string }>(res.value.document?.blocks);
      const fullText = blocks
        .map((block) => (typeof block.text === "string" ? block.text.trim() : ""))
        .filter(Boolean)
        .join("\n\n");
      if (fullText) {
        return {
          ...record,
          title: record.title || (typeof res.value.title === "string" ? res.value.title : record.title),
          text: fullText,
        };
      }
    }
    return record;
  }

  if (record.kind === "recording" && needsFullBodyFetch(record.text)) {
    const res = await attempt<{
      segments?: Array<{ text?: string; originalText?: string }>;
      drafts?: Array<{ editedText?: string | null; text?: string }>;
    }>("capture.review", { sessionId: record.id });
    if (res.ok) {
      const segs = asArray<{ text?: string; originalText?: string }>(res.value.segments);
      const joined = segs
        .map((seg) => (seg.text || seg.originalText || "").trim())
        .filter(Boolean)
        .join("\n");
      if (joined) {
        return { ...record, text: joined };
      }
      const drafts = asArray<{ editedText?: string | null; text?: string }>(res.value.drafts);
      const draftText = (drafts[0]?.editedText || drafts[0]?.text || "").trim();
      if (draftText) {
        return { ...record, text: draftText };
      }
    }
    return record;
  }

  if (record.kind === "clip" && (typeof record.inMs !== "number" || typeof record.outMs !== "number")) {
    const res = await attempt<{ clip?: Partial<VideoClipView> }>("clip.get", { clipId: record.id });
    if (res.ok && res.value.clip) {
      const clip = res.value.clip;
      return {
        ...record,
        title: record.title || clip.title || record.title,
        note: record.note ?? clip.note ?? null,
        inMs: typeof clip.inMs === "number" ? clip.inMs : record.inMs,
        outMs: typeof clip.outMs === "number" ? clip.outMs : record.outMs,
        durationMs: typeof clip.durationMs === "number" ? clip.durationMs : record.durationMs,
        workTitle: record.workTitle ?? clip.workTitle ?? null,
        unitLabel: record.unitLabel ?? clip.unitLabel ?? null,
        resourceLabel: record.resourceLabel ?? clip.resourceLabel ?? null,
      };
    }
  }

  return record;
}

/** Resolves full bodies/transcripts for all records and formats them as a joined Markdown block. */
export async function buildDraftInsertMarkdown(t: T, records: readonly CreativeInsertRecord[]): Promise<string> {
  const resolved = await Promise.all(records.map((record) => resolveFullCreativeRecord(record)));
  return formatCreativeBatchMarkdown(t, resolved);
}

/** Flattens a `mindmap.get` node list into a depth-indented outline matching `MindmapBridgeNodeOption`. */
export function flattenMindmapOutline(nodes: readonly RawMindmapNode[]): MindmapBridgeNodeOption[] {
  const byParent = new Map<string | null, RawMindmapNode[]>();
  for (const node of nodes) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : 1));
  }
  const out: MindmapBridgeNodeOption[] = [];
  const visited = new Set<string>();
  const walk = (node: RawMindmapNode, depth: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    out.push({
      id: node.id,
      text: node.text,
      depth,
      refCount: Array.isArray(node.refs) ? node.refs.length : 0,
    });
    for (const child of byParent.get(node.id) ?? []) {
      walk(child, depth + 1);
    }
  };
  for (const root of byParent.get(null) ?? []) walk(root, 0);
  for (const node of nodes) {
    if (!visited.has(node.id)) walk(node, 0);
  }
  return out;
}

function dedupeRecords(records: readonly CreativeInsertRecord[]): CreativeInsertRecord[] {
  const seen = new Set<string>();
  const out: CreativeInsertRecord[] = [];
  for (const record of records) {
    const key = creativeRefKey(record.kind, record.id);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(record);
  }
  return out;
}

/**
 * Inserts one or more records onto a whiteboard: prefers the live mounted `WhiteboardTabBridge`
 * (viewport-centered placement + op queue) and falls back cleanly to direct `whiteboard.get` + `whiteboard.edit` RPC
 * when the tab bridge is momentarily unmounted.
 */
export async function insertIntoWhiteboard(
  t: T,
  boardId: string,
  fallbackTitle: string,
  records: readonly CreativeInsertRecord[],
  bridge: WhiteboardTabBridge | null,
): Promise<{ result: WhiteboardBridgeAddResult; title: string; addedKeys: string[] }> {
  const unique = dedupeRecords(records);
  if (unique.length === 0) {
    return { result: { added: 0, skipped: 0, createdNodeIds: [] }, title: bridge?.title || fallbackTitle, addedKeys: [] };
  }

  const refItems: WhiteboardBridgeRefItem[] = unique.map((record) => ({
    kind: record.kind,
    targetId: record.id,
    label: (record.title || kindLabel(t, record.kind)).slice(0, 200),
    mode: "live",
  }));

  if (bridge && bridge.boardId === boardId) {
    const result = await bridge.addRefs(refItems);
    const addedKeys = result.error
      ? []
      : refItems
        .filter((item) => !bridge.refKeys.has(creativeRefKey(item.kind, item.targetId)))
        .map((item) => creativeRefKey(item.kind, item.targetId));
    return { result, title: bridge.title || fallbackTitle, addedKeys };
  }

  const board = await attempt<{
    board?: { title?: string };
    nodes?: Array<{ x: number; y: number; w?: number; kind: string; data?: Record<string, unknown> }>;
  }>("whiteboard.get", { boardId });
  if (!board.ok) {
    return {
      result: { added: 0, skipped: 0, createdNodeIds: [], error: board.error.message },
      title: fallbackTitle,
      addedKeys: [],
    };
  }

  const title = board.value.board?.title || fallbackTitle;
  const nodes = asArray<{ x: number; y: number; w?: number; kind: string; data?: Record<string, unknown> }>(board.value.nodes);
  const existingKeys = new Set<string>();
  for (const node of nodes) {
    if (node.kind === "ref" && node.data && typeof node.data.refKind === "string" && typeof node.data.targetId === "string") {
      existingKeys.add(creativeRefKey(node.data.refKind, node.data.targetId));
    }
  }

  const toAdd = refItems.filter((item) => !existingKeys.has(creativeRefKey(item.kind, item.targetId)));
  const skipped = refItems.length - toAdd.length;
  if (toAdd.length === 0) {
    return { result: { added: 0, skipped, createdNodeIds: [] }, title, addedKeys: [] };
  }

  const cols = Math.min(3, toAdd.length);
  const baseX = nodes.length ? Math.max(...nodes.map((node) => node.x + (node.w ?? 240))) + 40 : 0;
  const baseY = nodes.length ? Math.min(...nodes.map((node) => node.y)) : 0;
  const actions = toAdd.map((item, idx) => ({
    type: "addNode" as const,
    kind: "ref" as const,
    x: baseX + (idx % cols) * 280,
    y: baseY + Math.floor(idx / cols) * 160,
    data: {
      refKind: item.kind,
      targetId: item.targetId,
      label: item.label,
      mode: item.mode ?? "live",
    },
  }));

  const edited = await attempt<{ created?: string[] }>("whiteboard.edit", {
    boardId,
    label: "addRef",
    actions,
  });
  if (!edited.ok) {
    return {
      result: { added: 0, skipped, createdNodeIds: [], error: edited.error.message },
      title,
      addedKeys: [],
    };
  }
  return {
    result: {
      added: toAdd.length,
      skipped,
      createdNodeIds: asArray<string>(edited.value.created),
    },
    title,
    addedKeys: toAdd.map((item) => creativeRefKey(item.kind, item.targetId)),
  };
}

/** Maps a whiteboard insertion outcome to its localized toast message. */
export function whiteboardInsertToast(t: T, result: WhiteboardBridgeAddResult, title: string): CreativeToast {
  if (result.error) return { kind: "error", message: result.error };
  const safeTitle = title || t("embed.untitled");
  if (result.added === 0 && result.skipped > 0) {
    return { kind: "notice", message: t("dock.creative.whiteboard.alreadyIn") };
  }
  if (result.added > 0 && result.skipped > 0) {
    return { kind: "notice", message: t("dock.creative.whiteboard.addedSkipped", { added: result.added, skipped: result.skipped, title: safeTitle }) };
  }
  return { kind: "notice", message: t("dock.creative.whiteboard.added", { count: result.added, title: safeTitle }) };
}

/**
 * Attaches one or more records directly to a mind map node: prefers the live mounted `MindmapTabBridge`
 * and falls back cleanly to direct `mindmap.get` + `mindmap.edit` RPC when the bridge is momentarily unmounted.
 */
export async function insertIntoMindmap(
  t: T,
  mapId: string,
  fallbackTitle: string,
  records: readonly CreativeInsertRecord[],
  bridge: MindmapTabBridge | null,
  nodeId?: string,
): Promise<{ result: MindmapBridgeAddResult; title: string; maxRefs: number; addedKeys: string[] }> {
  const unique = dedupeRecords(records);
  const maxRefs = bridge?.maxRefsPerNode || MINDMAP_MAX_REFS_PER_NODE;
  if (unique.length === 0) {
    return {
      result: { added: 0, skipped: 0, nodeId: nodeId ?? bridge?.selectedNodeId ?? null, nodeText: bridge?.selectedNodeText ?? "" },
      title: bridge?.title || fallbackTitle,
      maxRefs,
      addedKeys: [],
    };
  }

  const refItems: MindmapBridgeRefItem[] = unique.map((record) => ({
    kind: record.kind,
    targetId: record.id,
    label: (record.title || kindLabel(t, record.kind)).slice(0, 200),
  }));

  if (bridge && bridge.mapId === mapId) {
    const result = await bridge.addRefs(refItems, nodeId);
    const addedKeys = result.error || result.added === 0
      ? []
      : refItems
        .filter((item) => !bridge.selectedNodeRefKeys.has(creativeRefKey(item.kind, item.targetId)))
        .slice(0, result.added)
        .map((item) => creativeRefKey(item.kind, item.targetId));
    return { result, title: bridge.title || fallbackTitle, maxRefs, addedKeys };
  }

  const doc = await attempt<{
    map?: { title?: string };
    nodes?: RawMindmapNode[];
  }>("mindmap.get", { mapId });
  if (!doc.ok) {
    return {
      result: { added: 0, skipped: 0, nodeId: nodeId ?? null, nodeText: "", error: doc.error.message },
      title: fallbackTitle,
      maxRefs,
      addedKeys: [],
    };
  }

  const title = doc.value.map?.title || fallbackTitle;
  const nodes = asArray<RawMindmapNode>(doc.value.nodes);
  const target = (nodeId ? nodes.find((node) => node.id === nodeId) : undefined)
    ?? nodes.find((node) => node.parentId === null)
    ?? nodes[0];
  if (!target) {
    return {
      result: { added: 0, skipped: 0, nodeId: null, nodeText: "", error: t("mindmap.selectNode") },
      title,
      maxRefs,
      addedKeys: [],
    };
  }

  const existingRefs = Array.isArray(target.refs) ? target.refs : [];
  const existingKeys = new Set(existingRefs.map((ref) => creativeRefKey(ref.kind, ref.targetId)));
  const candidates = refItems.filter((item) => !existingKeys.has(creativeRefKey(item.kind, item.targetId)));
  const skipped = refItems.length - candidates.length;
  if (candidates.length === 0) {
    return {
      result: { added: 0, skipped, nodeId: target.id, nodeText: target.text },
      title,
      maxRefs,
      addedKeys: [],
    };
  }

  if (existingRefs.length + candidates.length > maxRefs) {
    return {
      result: { added: 0, skipped, nodeId: target.id, nodeText: target.text, limitReached: true },
      title,
      maxRefs,
      addedKeys: [],
    };
  }

  const edited = await attempt("mindmap.edit", {
    mapId,
    label: "addRef",
    actions: candidates.map((item) => ({
      type: "addRef" as const,
      nodeId: target.id,
      kind: item.kind,
      targetId: item.targetId,
      label: item.label,
    })),
  });
  if (!edited.ok) {
    return {
      result: { added: 0, skipped, nodeId: target.id, nodeText: target.text, error: edited.error.message },
      title,
      maxRefs,
      addedKeys: [],
    };
  }
  return {
    result: { added: candidates.length, skipped, nodeId: target.id, nodeText: target.text },
    title,
    maxRefs,
    addedKeys: candidates.map((item) => creativeRefKey(item.kind, item.targetId)),
  };
}

/** Maps a mind map insertion outcome to its localized toast message. */
export function mindmapInsertToast(t: T, result: MindmapBridgeAddResult, mapTitle: string, maxRefs = MINDMAP_MAX_REFS_PER_NODE): CreativeToast {
  if (result.error) return { kind: "error", message: result.error };
  if (result.limitReached) {
    return { kind: "error", message: t("dock.creative.mindmap.limitReached", { max: maxRefs }) };
  }
  const safeMap = mapTitle || t("embed.untitled");
  const safeNode = result.nodeText || t("embed.untitled");
  if (result.added === 0 && result.skipped > 0) {
    return { kind: "notice", message: t("mindmap.insert.alreadyExists") };
  }
  if (result.added > 0 && result.skipped > 0) {
    return { kind: "notice", message: t("mindmap.insert.doneSkipped", { added: result.added, skipped: result.skipped, map: safeMap, node: safeNode }) };
  }
  return { kind: "notice", message: t("mindmap.insert.done", { count: result.added, map: safeMap, node: safeNode }) };
}

/**
 * Formats one or more records as Markdown citations (fetching full bodies/transcripts if truncated)
 * and inserts them into the live `DraftEditor` via `DraftTabBridge`.
 */
export async function insertIntoDraft(
  t: T,
  records: readonly CreativeInsertRecord[],
  bridge: DraftTabBridge | null,
): Promise<{ ok: boolean; toast: CreativeToast }> {
  if (!bridge || !bridge.ready) {
    return { ok: false, toast: { kind: "error", message: t("dock.creative.draft.notReady") } };
  }
  if (records.length === 0) {
    return { ok: false, toast: { kind: "notice", message: t("dock.creative.draft.notReady") } };
  }
  const targetDraftId = bridge.draftId;
  const trackedInStore = getDraftBridge(targetDraftId) !== null;
  const markdown = await buildDraftInsertMarkdown(t, records);
  const liveBridge = trackedInStore ? getDraftBridge(targetDraftId) : bridge;
  if (!liveBridge || !liveBridge.ready) {
    return { ok: false, toast: { kind: "error", message: t("dock.creative.draft.notReady") } };
  }
  const result = await liveBridge.insertText(markdown);
  if (!result.ok) {
    return { ok: false, toast: { kind: "error", message: result.error || t("dock.creative.draft.notReady") } };
  }
  return {
    ok: true,
    toast: {
      kind: "notice",
      message: records.length > 1
        ? t("dock.creative.draft.insertedMany", { count: records.length })
        : t("dock.creative.draft.inserted"),
    },
  };
}
