import { createHash } from "node:crypto";
import fs from "node:fs";
import {
  DEFAULT_SHELL_PREFERENCE,
  MangaError,
  ShellPreferenceSchema,
  applyRailPatch,
  createId,
  readShellPreference,
  type CommandEnvelope,
  type DockTab,
  type NoteDocument,
  type Ordinal,
  type WorkMediaKind,
  type SearchHit,
  type RailPatch,
  type RoughcutDockTab,
  type ShellPreference,
  type SourceLocator,
} from "@manga/contracts";
import type { DrizzleStore, Mutation } from "@manga/storage-drizzle";
import { findQuoteMatches, resolveTextLocator } from "./domain/anchors.ts";
import { projectedValue, type WorkProjection } from "./domain/metadata-projection.ts";
import { formatResourceDisplayName } from "./domain/resource-label.ts";
import { layoutFromPayload } from "./domain/revision-layout.ts";
import { virtualCoordsForResource } from "./domain/virtual-entry.ts";
import { relinkByFingerprint } from "./domain/relink.ts";
import { assertOpenable, insertLocation, keepInManagedLibrary, moveLocation, requireInLibrary, resolveLocation, resolveResourceLocations, type PlacedPath } from "./library-locations.ts";
import { resolveMediaLocator } from "./domain/media-anchors.ts";
import { ordinalLabel, sortKeyFor } from "./domain/ordinal.ts";
import type { ParsedAsset, ParsedDocument, PdfTextRun } from "./domain/formats.ts";
import { documentLength, slicePart } from "./domain/formats.ts";
import { elsewhereProgress, frontierConsumed, measureProgress, mergeConsumedRanges, type ConsumedRange } from "./progress-service.ts";
import { applyNoteOp, coerceNoteDocument, notePlainText, type NoteOp } from "./domain/note-document.ts";
import { createTextLocator, sliceCodePoints } from "./domain/text.ts";
import { mapLegacyBodyRange, migrateLegacyBodyConsumed } from "./domain/txt-chapters.ts";
import { addedTagsOf, normalizeTags, parseTagsJson, recentTagsMutation } from "./tags.ts";

const MAX_DOCUMENT_BYTES = 40 * 1024 * 1024;

export function readShell(store: DrizzleStore): ShellPreference {
  const row = store.sqlite.prepare("SELECT value_json FROM config WHERE key = 'shell.layout'").get() as { value_json: string } | undefined;
  if (!row) return structuredClone(DEFAULT_SHELL_PREFERENCE);
  return readShellPreference(JSON.parse(row.value_json)) ?? structuredClone(DEFAULT_SHELL_PREFERENCE);
}

export function writeShell(store: DrizzleStore, current: ShellPreference, patch: {
  spoilerGuard?: boolean;
  sidebar?: { visible?: boolean; width?: number };
  dock?: { visible?: boolean; width?: number; tab?: DockTab; roughcutTab?: RoughcutDockTab };
  lastContext?: string | null;
  rail?: RailPatch;
  window?: Partial<ShellPreference["window"]>;
  quickNote?: ShellPreference["quickNote"];
  popouts?: Partial<ShellPreference["popouts"]>;
  reading?: Partial<ShellPreference["reading"]>;
}, envelope: CommandEnvelope): ShellPreference {
  const rail = patch.rail;
  const next = ShellPreferenceSchema.parse({
    ...current,
    spoilerGuard: patch.spoilerGuard ?? current.spoilerGuard,
    sidebar: { ...current.sidebar, ...patch.sidebar },
    dock: { ...current.dock, ...patch.dock },
    lastContext: patch.lastContext === undefined ? current.lastContext : patch.lastContext,
    rail: applyRailPatch(current.rail, rail),
    window: { ...current.window, ...patch.window },
    quickNote: patch.quickNote === undefined ? current.quickNote : patch.quickNote,
    popouts: { ...current.popouts, ...patch.popouts },
    reading: { ...current.reading, ...patch.reading },
  });
  const row = store.sqlite.prepare("SELECT revision FROM config WHERE key = 'shell.layout'").get() as { revision: number } | undefined;
  store.commit({
    mutations: [{
      sql: "INSERT INTO config(key, revision, value_json) VALUES ('shell.layout', 1, ?) ON CONFLICT(key) DO UPDATE SET revision = revision + 1, value_json = excluded.value_json",
      params: [JSON.stringify(next)],
    }],
    events: [{ type: "shell.updated", payload: { revision: (row?.revision ?? 0) + 1 } }],
    idempotencyKey: envelope.idempotencyKey,
    commandId: envelope.commandId,
    result: next,
  });
  return next;
}

type StoredPlacement = { assetId: string; offset: number; width?: number; height?: number };
type StoredPart = { id: string; title?: string; normalized: string; kind?: "text" | "scan" | "image"; parserVersion?: string; images?: string[]; placements?: StoredPlacement[]; index?: number; sourceOffset?: number; sourceHref?: string; render?: { w: number; h: number; items: unknown[]; truncated?: boolean }; textRuns?: PdfTextRun[] };
type StoredPayload = {
  id?: string;
  format?: string;
  parserId?: string;
  normalized?: string;
  parserVersion?: string;
  parts?: StoredPart[];
  toc?: Array<{ label: string; partId: string }>;
  traits?: Record<string, unknown>;
  warnings?: string[];
  stylesheets?: Array<{ href: string; text: string }>;
  authorStyle?: Record<string, unknown>;
};

export function payloadParts(payload: StoredPayload): StoredPart[] {
  if (payload.parts?.length) return payload.parts.map((part) => ({ ...part, kind: part.kind ?? "text", normalized: part.normalized ?? "" }));
  return [{ id: "body", normalized: payload.normalized ?? "", kind: "text", parserVersion: payload.parserVersion }];
}

/** Assets are stored as rows so a fixed-layout page or illustration survives a restart without the original file. */
function assetMutations(store: DrizzleStore, input: {
  resourceId: string;
  revisionId: string;
  now: string;
  assets: ParsedAsset[];
}): Mutation[] {
  return input.assets.map((asset) => ({
    sql: "INSERT OR REPLACE INTO resource_assets(id, resource_id, resource_revision_id, part_id, name, media_type, hash, bytes, payload, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    params: [
      `${input.revisionId}:${asset.id}`,
      input.resourceId,
      input.revisionId,
      asset.partId,
      asset.name,
      asset.mediaType,
      createHash("sha256").update(asset.bytes).digest("hex"),
      asset.bytes.byteLength,
      Buffer.from(asset.bytes),
      input.now,
    ],
  }));
}

export function readAsset(store: DrizzleStore, revisionId: string, assetId: string): { mediaType: string; name: string; bytes: Buffer } | undefined {
  const row = store.sqlite.prepare("SELECT media_type AS mediaType, name, payload FROM resource_assets WHERE id = ?").get(`${revisionId}:${assetId}`) as { mediaType: string; name: string; payload: Buffer } | undefined;
  return row ? { mediaType: row.mediaType, name: row.name, bytes: row.payload } : undefined;
}

export function listAssets(store: DrizzleStore, revisionId: string, partId?: string): Array<{ id: string; partId: string; name: string; mediaType: string; bytes: number }> {
  const rows = store.sqlite.prepare("SELECT id, part_id AS partId, name, media_type AS mediaType, bytes FROM resource_assets WHERE resource_revision_id = ? ORDER BY rowid").all(revisionId);
  return (rows as Array<{ id: string; partId: string; name: string; mediaType: string; bytes: number }>)
    // An asset shared by several parts carries a comma-separated key, so a plain equality would hide it in the reader.
    .filter((row) => !partId || row.partId.split(",").includes(partId))
    .map((row) => ({
      ...row,
      id: row.id.startsWith(`${revisionId}:`) ? row.id.slice(revisionId.length + 1) : row.id,
    }));
}

/** Code points indexed in one turn so a large book does not hold the process for the whole file. */
const INDEX_TURN_CODE_POINTS = 4000 * 16;

function textChunkCount(text: string, size = 4000): number {
  let count = 0;
  let index = 0;
  while (index < text.length) {
    let taken = 0;
    let cursor = index;
    while (cursor < text.length && taken < size) {
      const code = text.codePointAt(cursor) ?? 0;
      cursor += code > 0xffff ? 2 : 1;
      taken += 1;
    }
    if (cursor === index) break;
    count += 1;
    index = cursor;
  }
  return count;
}

function takeCodePoints(text: string, start: number, count: number): { slice: string; next: number; taken: number } {
  let taken = 0;
  let cursor = start;
  while (cursor < text.length && taken < count) {
    const code = text.codePointAt(cursor) ?? 0;
    cursor += code > 0xffff ? 2 : 1;
    taken += 1;
  }
  return { slice: text.slice(start, cursor), next: cursor, taken };
}

const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Write the body index in short commits so a save or a click can run between them. */
async function writeBodyIndex(store: DrizzleStore, input: { resourceId: string; revisionId: string; parts: Array<{ id?: string; normalized?: string; kind?: string }> }): Promise<void> {
  for (const part of input.parts) {
    if (part.kind !== "text") continue;
    const text = part.normalized ?? "";
    let utf16 = 0;
    let codePoints = 0;
    while (utf16 < text.length) {
      const window = takeCodePoints(text, utf16, INDEX_TURN_CODE_POINTS);
      const mutations = store.indexTextChunks({
        resourceId: input.resourceId,
        resourceRevisionId: input.revisionId,
        partId: part.id || "body",
        representationId: input.revisionId,
        kind: "body",
        text: window.slice,
        startOffset: codePoints,
      });
      if (mutations.length) store.commit({ mutations, events: [] });
      codePoints += window.taken;
      utf16 = window.next;
      if (utf16 < text.length) await yieldTurn();
    }
  }
}

/** A crash between the revision row and the last index batch must be able to finish the same text. */
async function ensureBodyIndex(store: DrizzleStore, input: { resourceId: string; revisionId: string; parts: Array<{ id?: string; normalized?: string; kind?: string }> }): Promise<void> {
  const expected = input.parts.filter((part) => part.kind === "text").reduce((sum, part) => sum + textChunkCount(part.normalized ?? ""), 0);
  const actual = (store.sqlite.prepare("SELECT COUNT(*) AS n FROM text_fragments WHERE resource_revision_id = ? AND object_id IS NULL AND kind = 'body'").get(input.revisionId) as { n: number }).n;
  if (actual === expected) return;
  store.commit({
    mutations: [
      { sql: "DELETE FROM search_idx WHERE fragment_id IN (SELECT id FROM text_fragments WHERE resource_revision_id = ? AND object_id IS NULL AND kind = 'body')", params: [input.revisionId] },
      { sql: "DELETE FROM text_fragments WHERE resource_revision_id = ? AND object_id IS NULL AND kind = 'body'", params: [input.revisionId] },
    ],
    events: [],
  });
  await writeBodyIndex(store, input);
}

/**
 * What a new book is called. An EPUB or MOBI names itself in its metadata; a TXT or PDF does not, and its first line is usually a
 * chapter heading ("第一章"), so the name it was given (the file's) is kept and the first line is only a fallback.
 */
function documentTitle(parsed: ParsedDocument, given: string): string {
  const embedded = parsed.format === "epub" || parsed.format === "mobi" ? parsed.title.trim() : "";
  return (embedded && embedded !== "untitled" ? embedded : given.trim()) || parsed.title;
}

export async function persistParsedDocument(store: DrizzleStore, input: {
  title: string;
  bytes: Uint8Array;
  parsed: ParsedDocument;
  sourcePath?: string;
  hosted: boolean;
  resourceId?: string;
  /** What the user chose to import this as. Defaults to a novel. */
  kind?: Extract<WorkMediaKind, "novel" | "comic">;
  /** Add the resource to this work instead of creating one. */
  workId?: string;
  ordinal?: Ordinal;
  idempotencyKey: string;
  commandId: string;
}): Promise<Record<string, unknown>> {
  if (!input.sourcePath && input.parsed.format === "pdf") input.hosted = true;
  if (input.bytes.byteLength > MAX_DOCUMENT_BYTES) throw new MangaError("UNSUPPORTED_FORMAT", "document is larger than the current read budget");
  const fingerprint = createHash("sha256").update(input.bytes).digest("hex");
  const now = new Date().toISOString();
  if (input.resourceId) {
    const existing = store.sqlite.prepare("SELECT id, fingerprint FROM resource_revisions WHERE resource_id = ? ORDER BY created_at DESC LIMIT 1").get(input.resourceId) as { id: string; fingerprint: string } | undefined;
    // A resource whose revision row is gone can still be repaired by re-reading the file the user picks.
    if (!existing) {
      const resource = store.sqlite.prepare("SELECT id FROM resources WHERE id = ?").get(input.resourceId);
      if (!resource) throw new MangaError("NOT_FOUND", "resource missing");
      return insertRevision(store, { ...input, fingerprint, now, resourceId: input.resourceId });
    }
    if (existing.fingerprint === fingerprint) {
      if (input.sourcePath && !input.hosted) {
        const placed = requireInLibrary(store, input.sourcePath);
        if (!moveLocation(store, { revisionId: existing.id, placed, fingerprint })) {
          const insert = insertLocation({ revisionId: existing.id, placed, fingerprint });
          store.sqlite.prepare(insert.sql).run(...(insert.params ?? []));
        }
      }
      await ensureBodyIndex(store, { resourceId: input.resourceId, revisionId: existing.id, parts: input.parsed.parts });
      const result = { resourceId: input.resourceId, revisionId: existing.id, replaced: false, duplicate: true };
      store.commit({ mutations: [], events: [], idempotencyKey: input.idempotencyKey, commandId: input.commandId, result });
      return result;
    }
    return insertRevision(store, { ...input, fingerprint, now, resourceId: input.resourceId });
  }
  if (input.sourcePath && !input.hosted) {
    // A file is only ever read through a library path (A-80): one outside every library path is refused before anything is parsed into the library.
    const placed = requireInLibrary(store, input.sourcePath);
    const existing = store.sqlite.prepare(`SELECT r.id AS resourceId, v.id AS revisionId, v.fingerprint AS fingerprint
      FROM file_locations fl
      JOIN resource_revisions v ON v.id = fl.resource_revision_id
      JOIN resources r ON r.id = v.resource_id
      WHERE fl.library_path_id = ? AND fl.relative_path = ?
      ORDER BY v.created_at DESC LIMIT 1`).get(placed.libraryPathId, placed.relativePath) as { resourceId: string; revisionId: string; fingerprint: string } | undefined;
    if (existing && existing.fingerprint === fingerprint) {
      await ensureBodyIndex(store, { resourceId: existing.resourceId, revisionId: existing.revisionId, parts: input.parsed.parts });
      const result = { resourceId: existing.resourceId, revisionId: existing.revisionId, replaced: false, duplicate: true, format: input.parsed.format };
      store.commit({ mutations: [], events: [], idempotencyKey: input.idempotencyKey, commandId: input.commandId, result });
      return result;
    }
    if (existing) return insertRevision(store, { ...input, fingerprint, now, resourceId: existing.resourceId });
    // The same content as a resource whose file is gone: that resource's file, put back or moved (A-67).
    {
      const moved = relinkByFingerprint(store, { fingerprint, placed });
      if (moved) {
        await ensureBodyIndex(store, { resourceId: moved.resourceId, revisionId: moved.revisionId, parts: input.parsed.parts });
        const result = { resourceId: moved.resourceId, revisionId: moved.revisionId, replaced: false, duplicate: true, relinked: true, format: input.parsed.format };
        store.commit({ mutations: [], events: [], idempotencyKey: input.idempotencyKey, commandId: input.commandId, result });
        return result;
      }
    }
  }
  return insertRevision(store, { ...input, fingerprint, now, resourceId: createId("res"), createWork: true });
}

/** A work takes the kind of its first resource in series order; recomputed whenever a resource joins, leaves or changes kind. */
export function workKindMutation(workId: string, now: string): Mutation {
  return {
    sql: `UPDATE works SET updated_at = ?, media_kind = COALESCE((SELECT r.kind FROM resources r WHERE r.work_id = works.id ORDER BY r.sort_key, r.created_at, r.id LIMIT 1), media_kind) WHERE id = ?`,
    params: [now, workId],
  };
}

/**
 * A resource can be re-read onto a new revision while the old revision row is gone. Every stored pointer
 * of that resource then names a revision nothing can resolve, so the re-read moves it onto the new text.
 * A pointer only moves when its recorded quote has exactly one home in the new text; anything else stays
 * where it is, which keeps the note in the "source needs repair" state instead of jumping to a different
 * sentence and presenting the guess as fact.
 */
function relocationMutations(store: DrizzleStore, input: { resourceId: string; revisionId: string; parts: StoredPart[] }): { mutations: Mutation[]; moved: number; kept: number } {
  const pointers = store.sqlite.prepare(`SELECT resource_revision_id AS revisionId FROM anchors WHERE resource_id = ?
    UNION SELECT resource_revision_id FROM bookmarks WHERE resource_id = ?
    UNION SELECT resource_revision_id FROM progress WHERE resource_id = ?`).all(input.resourceId, input.resourceId, input.resourceId) as Array<{ revisionId: string }>;
  const orphans = [...new Set(pointers.map((row) => row.revisionId))]
    .filter((id) => id !== input.revisionId && !store.sqlite.prepare("SELECT id FROM resource_revisions WHERE id = ?").get(id));
  if (!orphans.length) return { mutations: [], moved: 0, kept: 0 };
  const placeholders = orphans.map(() => "?").join(",");
  const textParts = input.parts.filter((item) => item.kind === "text");
  const move = (locator: SourceLocator, allowBodyOffsetFallback = false): SourceLocator | null => {
    // A page locator keeps its page id: the page tree is the only identity evidence available, and the
    // row's revision column is what the source card reads.
    if (locator.kind === "image") return locator;
    // Playback locators belong to a later milestone, so they are left untouched rather than guessed.
    if (locator.kind !== "text") return null;
    const direct = input.parts.find((item) => item.id === locator.partId && item.kind === "text")
      ?? (input.parts.length === 1 && input.parts[0]?.kind === "text" ? input.parts[0] : undefined);
    if (direct) {
      const exact = locator.quote?.exact;
      const matches = exact ? findQuoteMatches(direct.normalized, exact) : [];
      if (matches.length === 1) return { ...locator, representationId: input.revisionId, partId: direct.id, range: matches[0]! };
      // The quote moved ambiguously or is gone. The pointer follows the new revision with its old range,
      // and the resolver reports needs_review/unresolved instead of a link nobody verified.
      return { ...locator, representationId: input.revisionId, partId: direct.id };
    }
    // Cross-part relocation (e.g., legacy single-part "body" -> chapter-split TXT parts).
    if (!textParts.length) return null;
    const exact = locator.quote?.exact;
    if (exact) {
      const hits: Array<{ partId: string; range: { start: number; end: number } }> = [];
      for (const candidate of textParts) {
        for (const match of findQuoteMatches(candidate.normalized, exact)) {
          hits.push({ partId: candidate.id, range: match });
        }
      }
      if (hits.length === 1) {
        return { ...locator, representationId: input.revisionId, partId: hits[0]!.partId, range: hits[0]!.range };
      }
      // Ambiguous (>1) or missing (0): keep the old pointer so the note stays in "needs repair" instead of guessing a chapter.
      return null;
    }
    // Reading progress saved without a quote can map deterministically from legacy single-part "body" offsets.
    if (allowBodyOffsetFallback && locator.partId === "body") {
      const mapped = mapLegacyBodyRange(textParts, locator.range);
      if (mapped) {
        return { ...locator, representationId: input.revisionId, partId: mapped.partId, range: mapped.range };
      }
    }
    return null;
  };
  const mutations: Mutation[] = [];
  let moved = 0;
  let kept = 0;
  for (const table of ["anchors", "bookmarks"] as const) {
    const rows = store.sqlite.prepare(`SELECT id, locator_json AS locator FROM ${table} WHERE resource_id = ? AND resource_revision_id IN (${placeholders})`).all(input.resourceId, ...orphans) as Array<{ id: string; locator: string }>;
    for (const row of rows) {
      const next = move(JSON.parse(row.locator) as SourceLocator, false);
      if (!next) { kept += 1; continue; }
      moved += 1;
      mutations.push({ sql: `UPDATE ${table} SET resource_revision_id = ?, locator_json = ? WHERE id = ?`, params: [input.revisionId, JSON.stringify(next), row.id] });
    }
  }
  const progress = store.sqlite.prepare(`SELECT context_id AS contextId, resource_revision_id AS revisionId, last_locator_json AS locator, consumed_ranges_json AS consumed, completion_state AS completion, percent
    FROM progress WHERE resource_id = ? AND resource_revision_id IN (${placeholders}) ORDER BY last_interaction_at DESC`).all(input.resourceId, ...orphans) as Array<{ contextId: string; revisionId: string; locator: string | null; consumed: string; completion: string; percent: number }>;
  const layout = layoutFromPayload({ parts: input.parts });
  const migratedContexts = new Set<string>();
  for (const row of progress) {
    if (migratedContexts.has(row.contextId)) { kept += 1; continue; }
    const next = row.locator ? move(JSON.parse(row.locator) as SourceLocator, true) : null;
    if (row.locator && !next) { kept += 1; continue; }
    migratedContexts.add(row.contextId);
    moved += 1;
    const parsedConsumed = JSON.parse(row.consumed || "[]") as ConsumedRange[];
    const nextConsumed = mergeConsumedRanges(migrateLegacyBodyConsumed(parsedConsumed, input.parts));
    const nextPercent = next?.kind === "text" ? measureProgress(layout, next, nextConsumed, row.completion).percent : row.percent;
    mutations.push({
      sql: "UPDATE progress SET resource_revision_id = ?, last_locator_json = ?, consumed_ranges_json = ?, percent = ? WHERE context_id = ? AND resource_id = ? AND resource_revision_id = ?",
      params: [input.revisionId, next ? JSON.stringify(next) : null, JSON.stringify(nextConsumed), nextPercent, row.contextId, input.resourceId, row.revisionId],
    });
  }
  return { mutations, moved, kept };
}

async function insertRevision(store: DrizzleStore, input: {
  title: string;
  bytes: Uint8Array;
  parsed: ParsedDocument;
  sourcePath?: string;
  hosted: boolean;
  idempotencyKey: string;
  commandId: string;
  fingerprint: string;
  now: string;
  resourceId: string;
  createWork?: boolean;
  kind?: Extract<WorkMediaKind, "novel" | "comic">;
  workId?: string;
  ordinal?: Ordinal;
}): Promise<Record<string, unknown>> {
  if (input.workId && input.createWork && !store.sqlite.prepare("SELECT id FROM works WHERE id = ?").get(input.workId)) {
    throw new MangaError("NOT_FOUND", "work missing");
  }
  const workId = input.workId ?? createId("work");
  const revisionId = createId("rev");
  const locationId = createId("loc");
  let placed: Pick<PlacedPath, "libraryPathId" | "relativePath" | "managed"> | undefined;
  if (input.hosted) placed = keepInManagedLibrary(store, `${revisionId}.bin`, input.bytes);
  else if (input.sourcePath) placed = requireInLibrary(store, input.sourcePath);
  const payload = {
    id: revisionId,
    format: input.parsed.format,
    parserId: input.parsed.parserId,
    parts: input.parsed.parts,
    toc: input.parsed.toc,
    traits: input.parsed.traits,
    warnings: input.parsed.warnings,
    stylesheets: input.parsed.stylesheets ?? [],
    authorStyle: input.parsed.authorStyle ?? undefined,
    normalized: input.parsed.parts.length === 1 ? input.parsed.parts[0]?.normalized ?? "" : undefined,
    parserVersion: input.parsed.parts[0]?.parserVersion,
  };
  const mutations: Mutation[] = [];
  if (input.createWork) {
    const kind = input.kind ?? "novel";
    const title = documentTitle(input.parsed, input.title);
    const ordinal = input.ordinal ? { ...input.ordinal, label: ordinalLabel(input.ordinal) } : undefined;
    if (!input.workId) {
      mutations.push({ sql: "INSERT INTO works(id,title,created_at,media_kind,updated_at) VALUES (?,?,?,?,?)", params: [workId, title, input.now, kind, input.now] });
    }
    mutations.push({
      sql: "INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at, ordinal_label, ordinal_number, ordinal_type, sort_key) VALUES (?,?,?,?,?,?,?,?,?,?)",
      params: [input.resourceId, workId, kind, title, JSON.stringify([title]), input.now, ordinal?.label ?? null, ordinal?.number ?? null, ordinal?.type ?? null, sortKeyFor(ordinal, title)],
    });
    if (input.workId) mutations.push(workKindMutation(workId, input.now));
  }
  mutations.push({
    sql: "INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at, layout_json) VALUES (?,?,?,?,?,?,?)",
    params: [revisionId, input.resourceId, input.fingerprint, input.parsed.parserId, JSON.stringify(payload), input.now, JSON.stringify(layoutFromPayload(payload))],
  });
  if (placed) mutations.push(insertLocation({ id: locationId, revisionId, placed, fingerprint: input.fingerprint }));
  if (input.createWork) mutations.push(...store.indexFragment({ id: createId("frag"), resourceId: input.resourceId, kind: "title", text: documentTitle(input.parsed, input.title) }));
  mutations.push(...assetMutations(store, { resourceId: input.resourceId, revisionId, now: input.now, assets: input.parsed.assets ?? [] }));
  // Reader pointers and notes left over from a revision nothing can resolve follow the new text.
  const relocation = input.createWork ? { mutations: [], moved: 0, kept: 0 } : relocationMutations(store, { resourceId: input.resourceId, revisionId, parts: payloadParts(payload) });
  mutations.push(...relocation.mutations);
  // The revision is readable before its index finishes. The command receipt is written only after the
  // index, so a crash in between resumes indexing instead of replaying a book that cannot be searched.
  store.commit({ mutations, events: [] });
  await writeBodyIndex(store, { resourceId: input.resourceId, revisionId, parts: input.parsed.parts });
  const result = { resourceId: input.resourceId, revisionId, format: input.parsed.format, parts: input.parsed.parts.length, relocated: relocation.moved, pointersKept: relocation.kept };
  store.commit({
    mutations: [],
    events: [{ type: "resource.imported", payload: { resourceId: input.resourceId, revisionId, format: input.parsed.format } }],
    idempotencyKey: input.idempotencyKey,
    commandId: input.commandId,
    result,
  });
  return {
    resourceId: input.resourceId,
    workId: input.createWork ? workId : undefined,
    revisionId,
    format: input.parsed.format,
    parserId: input.parsed.parserId,
    traits: input.parsed.traits,
    parts: input.parsed.parts.length,
    relocated: relocation.moved,
    pointersKept: relocation.kept,
    hosted: input.hosted,
    indexedOriginal: Boolean(input.sourcePath) && !input.hosted,
    replaced: !input.createWork,
  };
}

function loadRevision(store: DrizzleStore, resourceId: string, revisionId?: string): { revisionId: string; payload: StoredPayload; title: string } {
  const row = revisionId
    ? store.sqlite.prepare("SELECT r.title, v.id AS revisionId, v.payload_json FROM resources r JOIN resource_revisions v ON v.id = ? AND v.resource_id = r.id WHERE r.id = ?").get(revisionId, resourceId) as { title: string; revisionId: string; payload_json: string } | undefined
    : store.sqlite.prepare("SELECT r.title, v.id AS revisionId, v.payload_json FROM resources r JOIN resource_revisions v ON v.resource_id = r.id WHERE r.id = ? ORDER BY v.created_at DESC LIMIT 1").get(resourceId) as { title: string; revisionId: string; payload_json: string } | undefined;
  if (!row) throw new MangaError("NOT_FOUND", "resource missing");
  return { revisionId: row.revisionId, title: row.title, payload: JSON.parse(row.payload_json) as StoredPayload };
}

/**
 * Owner-only bytes of the revision's original file. A missing or changed file returns no bytes,
 * so a later revision cannot be shown in its place.
 */
export function readOriginal(store: DrizzleStore, resourceId: string, revisionId?: string): { available: false; reason: string } | { available: true; bytes: Uint8Array; fingerprint: string; revisionId: string } {
  assertOpenable(store, resourceId);
  const loaded = loadRevision(store, resourceId, revisionId);
  const revision = store.sqlite.prepare("SELECT fingerprint FROM resource_revisions WHERE id = ?").get(loaded.revisionId) as { fingerprint: string } | undefined;
  const location = resolveLocation(store, loaded.revisionId);
  if (!revision || !location || !location.available || location.path === null || !fs.existsSync(location.path)) {
    return { available: false, reason: "original is not available" };
  }
  const bytes = new Uint8Array(fs.readFileSync(location.path));
  const fingerprint = createHash("sha256").update(bytes).digest("hex");
  if (fingerprint !== revision.fingerprint || fingerprint !== location.fingerprint) {
    return { available: false, reason: "original no longer matches this revision" };
  }
  return { available: true, bytes, fingerprint, revisionId: loaded.revisionId };
}

/**
 * Whether the resource still has a usable original file outside one revision. A superseded revision keeps
 * its stored text, so once the user re-picks the file for the resource the reader must stop asking for it.
 */
/** Whether a location's file is there now: the stored flag says what the last scan found, and a file that moved since is not there (A-86). */
function fileIsThere(location: { available: boolean; path: string | null }): boolean {
  return location.available && location.path !== null && fs.existsSync(location.path);
}

function resourceFileElsewhere(store: DrizzleStore, resourceId: string, exceptRevisionId: string): boolean {
  return resolveResourceLocations(store, resourceId).some((item) => item.revisionId !== exceptRevisionId && item.available && item.path !== null && fs.existsSync(item.path));
}

/**
 * The text of a revision with the place to open it at. `contextId` is the context the person is reading in (A-96): the position and the read ranges
 * restored are that context's own, and `elsewhere` says where another context has been when this one has not started.
 */
export function readDocument(store: DrizzleStore, resourceId: string, revisionId?: string, contextId = ""): Record<string, unknown> {
  const loaded = loadRevision(store, resourceId, revisionId);
  const parts = payloadParts(loaded.payload);
  const location = resolveLocation(store, loaded.revisionId);
  let available = location ? location.available : true;
  if (location && (location.path === null || !fs.existsSync(location.path))) {
    available = false;
    store.sqlite.prepare("UPDATE file_locations SET available = 0 WHERE resource_revision_id = ?").run(loaded.revisionId);
  }
  // This revision keeps its text even when its own file is gone, so the resource counts as readable when
  // another revision holds a file the user already picked.
  const revisionFileMissing = !available && location !== undefined;
  const supersededFile = revisionFileMissing && resourceFileElsewhere(store, resourceId, loaded.revisionId);
  const progressRow = store.sqlite.prepare("SELECT last_locator_json, consumed_ranges_json, completion_state FROM progress WHERE context_id = ? AND resource_id = ? AND resource_revision_id = ?").get(contextId, resourceId, loaded.revisionId) as { last_locator_json: string | null; consumed_ranges_json: string; completion_state: string } | undefined;
  const progress = progressRow
    ? { locator: progressRow.last_locator_json ? JSON.parse(progressRow.last_locator_json) as Record<string, unknown> : null, consumed: JSON.parse(progressRow.consumed_ranges_json), completion: progressRow.completion_state }
    : null;
  const assets = listAssets(store, loaded.revisionId);
  // Restore the stored reading position when it still resolves inside this revision. The window starts
  // just before the stored offset so reopening lands where the reader stopped instead of at the top.
  const storedLocator = progress?.locator as { kind?: string; partId?: string; range?: { start: number; end: number } } | null;
  const restoredPart = storedLocator?.kind === "text" && storedLocator.partId
    ? parts.find((part) => part.id === storedLocator.partId)
    : undefined;
  const first = restoredPart ?? parts[0];
  const storedRange = restoredPart && storedLocator?.range ? storedLocator.range : undefined;
  const sliceStart = storedRange ? Math.max(0, storedRange.start - 200) : 0;
  const sliceLimit = storedRange ? Math.min(4000, Math.max(1200, storedRange.end - sliceStart)) : 1200;
  const slice = first
    ? first.kind === "image"
      ? { text: "", start: 0, end: 0 }
      : slicePart(first, sliceStart, sliceLimit)
    : { text: "", start: 0, end: 0 };
  return {
    resourceId,
    revisionId: loaded.revisionId,
    title: loaded.title,
    format: loaded.payload.format ?? "txt",
    parserId: loaded.payload.parserId ?? loaded.payload.parserVersion,
    traits: loaded.payload.traits ?? {},
    warnings: loaded.payload.warnings ?? [],
    stylesheets: loaded.payload.stylesheets ?? [],
    authorStyle: loaded.payload.authorStyle ?? null,
    toc: loaded.payload.toc ?? parts.map((part) => ({ label: part.title || part.id, partId: part.id })),
    parts: parts.map((part) => ({
      id: part.id,
      title: part.title,
      kind: part.kind ?? "text",
      length: documentLength(part),
      textLayer: part.kind === "text",
      imageCount: part.images?.length ?? 0,
      index: part.index,
      hasRender: Boolean(part.render) || Boolean(part.textRuns?.length),
    })),
    slice: first
      ? {
        partId: first.id,
        ...slice,
        kind: first.kind ?? "text",
        textLayer: first.kind === "text",
        images: assets.filter((asset) => assetMatchesPart(asset.partId, first.id) && asset.mediaType.startsWith("image/")),
        placements: placementsInWindow(first, slice.start, slice.end),
        ...(first.render ? { render: first.render } : {}),
      }
      : null,
    progress: progress
      ? {
        ...progress,
        restoredPartId: first?.id ?? null,
        // Only a locator that resolved inside this revision counts as restored; otherwise the reader starts at the top.
        restoredFrom: restoredPart ? "progress" : "start",
        restoredRange: storedRange ?? null,
      }
      : { locator: null, consumed: [], completion: "new", restoredPartId: first?.id ?? null, restoredFrom: "start", restoredRange: null },
    // The read range the reader may show without widening consumed progress.
    readRanges: progress?.consumed ?? [],
    // Where another context has been, when this one has not started: the reader offers to jump there (Q-33 item 3).
    elsewhere: elsewhereProgress(store, contextId, resourceId, loaded.revisionId),
    assets,
    source: location
      ? { path: location.path ?? location.legacyPath ?? undefined, available: available || supersededFile, hosted: location.managed, outside: location.outside, revisionFileMissing, supersededFile }
      : { available: true, hosted: false, revisionFileMissing: false, supersededFile: false },
  };
}

/** One asset row may be shared by several parts, which are stored as a comma-separated key. */
function assetMatchesPart(assetPartId: string, partId: string): boolean {
  return assetPartId.split(",").includes(partId);
}

export function readSlice(store: DrizzleStore, input: { resourceId: string; revisionId?: string; partId: string; start?: number; limit?: number }): Record<string, unknown> {
  const loaded = loadRevision(store, input.resourceId, input.revisionId);
  const part = payloadParts(loaded.payload).find((item) => item.id === input.partId);
  if (!part) throw new MangaError("NOT_FOUND", "resource part missing");
  const assets = listAssets(store, loaded.revisionId, part.id);
  if (part.kind === "image") {
    return { resourceId: input.resourceId, revisionId: loaded.revisionId, partId: part.id, kind: "image", textLayer: false, ocr: false, text: "", start: 0, end: 0, images: assets.filter((asset) => asset.mediaType.startsWith("image/")), placements: part.placements ?? [], ...(part.render ? { render: part.render } : {}) };
  }
  const slice = slicePart(part, input.start ?? 0, input.limit ?? 1200);
  return { resourceId: input.resourceId, revisionId: loaded.revisionId, partId: part.id, kind: "text", textLayer: true, ...slice, images: assets.filter((asset) => asset.mediaType.startsWith("image/")), placements: placementsInWindow(part, slice.start, slice.end), ...(part.render ? { render: part.render } : {}) };
}

function placementsInWindow(part: StoredPart, start: number, end: number): StoredPlacement[] {
  return (part.placements ?? []).filter((item) => item.offset >= start && item.offset <= end);
}

export function resolveAnchor(store: DrizzleStore, revisionId: string, locator: SourceLocator): Record<string, unknown> {
  const row = store.sqlite.prepare("SELECT id, resource_id, payload_json FROM resource_revisions WHERE id = ?").get(revisionId) as { id: string; resource_id: string; payload_json: string } | undefined;
  if (!row) return { status: "missing_revision" };
  if (locator.kind !== "text") {
    return { ...resolveMediaLocator(store, revisionId, locator), resourceId: row.resource_id, resourceRevisionId: row.id };
  }
  const payload = JSON.parse(row.payload_json) as StoredPayload;
  const parts = payloadParts(payload);
  const direct = parts.find((item) => item.id === locator.partId);
  if (direct) {
    const result = resolveTextLocator(locator, { id: row.id, normalized: direct.normalized, available: true, kind: direct.kind });
    return { ...result, resourceId: row.resource_id, resourceRevisionId: row.id, partId: direct.id, kind: direct.kind };
  }
  if (parts.length === 1 && parts[0]) {
    const only = parts[0];
    const result = resolveTextLocator(locator, { id: row.id, normalized: only.normalized, available: true, kind: only.kind });
    return { ...result, resourceId: row.resource_id, resourceRevisionId: row.id, partId: only.id, kind: only.kind };
  }
  // When the stored part id no longer exists in a multi-part revision (e.g. legacy single-part "body" vs chaptered TXT),
  // resolve only by a unique quote across text parts; ambiguous or missing quotes report needs_review / unresolved.
  const exact = locator.quote?.exact;
  if (!exact) return { status: "unresolved", reason: "part missing", resourceId: row.resource_id, resourceRevisionId: row.id };
  const textParts = parts.filter((item) => item.kind === "text");
  const hits: Array<{ part: StoredPart; start: number; end: number; text: string }> = [];
  for (const candidate of textParts) {
    for (const match of findQuoteMatches(candidate.normalized, exact)) {
      hits.push({ part: candidate, start: match.start, end: match.end, text: sliceCodePoints(candidate.normalized, match.start, match.end) });
    }
  }
  if (hits.length === 1) {
    const hit = hits[0]!;
    const resolved = resolveTextLocator(
      { ...locator, partId: hit.part.id, representationId: row.id, range: { start: hit.start, end: hit.end } },
      { id: row.id, normalized: hit.part.normalized, available: true, kind: hit.part.kind },
    );
    return { ...resolved, resourceId: row.resource_id, resourceRevisionId: row.id, partId: hit.part.id, kind: hit.part.kind };
  }
  if (hits.length > 1) {
    return {
      status: "needs_review",
      reason: "ambiguous duplicate sentence",
      candidates: hits.map(({ start, end, text }) => ({ start, end, text })),
      resourceId: row.resource_id,
      resourceRevisionId: row.id,
    };
  }
  return { status: "unresolved", reason: "quote not found", resourceId: row.resource_id, resourceRevisionId: row.id };
}

/** The note's own locator plus its resolved position, so a jump can place the reader exactly. */
export function openNoteSourceDetail(store: DrizzleStore, objectId: string, blockId?: string): Record<string, unknown> {
  const note = readNote(store, objectId);
  const sources = note.sources as Array<{ blockId: string | null; anchorId: string; resourceId: string; revisionId: string; locator: string }>;
  // A jump names one block; falling back to another block's source would open the wrong excerpt.
  const source = blockId ? sources.find((item) => item.blockId === blockId) : sources[0];
  if (!source) {
    return {
      status: "unresolved",
      reason: sources.length ? "block has no source" : "note has no source",
      card: { status: "unresolved" as const, reason: sources.length ? "block has no source" : "note has no source" },
      returnTo: { objectId, blockId: blockId ?? null },
    };
  }
  const locator = JSON.parse(source.locator) as SourceLocator;
  const resolution = resolveAnchor(store, source.revisionId, locator);
  const range = (resolution.codePointRange as { start: number; end: number } | undefined) ?? (locator.kind === "text" ? locator.range : undefined);
  const partId = typeof resolution.partId === "string" ? resolution.partId : (locator.kind === "text" ? locator.partId : undefined);
  const card = sourceCard(store, {
    resourceId: source.resourceId,
    resourceRevisionId: source.revisionId,
    partId,
    start: range?.start,
    end: range?.end,
    anchorId: source.anchorId,
    resolution: String(resolution.status),
    locator,
  });
  return {
    ...resolution,
    anchorId: source.anchorId,
    locator,
    card,
    returnTo: { objectId, blockId: source.blockId },
  };
}

function loadNote(store: DrizzleStore, objectId: string): { revision: number; title: string; payload: string; schemaVersion: number } {
  const row = store.sqlite.prepare("SELECT revision, title, payload_json, schema_version AS schemaVersion FROM content_objects WHERE id = ? AND deleted_at IS NULL").get(objectId) as { revision: number; title: string; payload_json: string; schemaVersion: number } | undefined;
  if (!row) throw new MangaError("NOT_FOUND", "note missing");
  return { revision: row.revision, title: row.title, payload: row.payload_json, schemaVersion: row.schemaVersion };
}

/** The resource a note belongs to (anchored resource first, else scope_json.resourceId, else legacy text_fragments). */
export function noteResourceId(store: DrizzleStore, objectId: string): string | undefined {
  const anchored = store.sqlite.prepare("SELECT a.resource_id AS rid FROM refs r JOIN anchors a ON a.id = r.to_id WHERE r.from_object_id = ? AND r.to_kind = 'anchor' ORDER BY r.id LIMIT 1").get(objectId) as { rid: string } | undefined;
  if (anchored?.rid) return anchored.rid;
  const scoped = store.sqlite.prepare("SELECT json_extract(scope_json, '$.resourceId') AS rid FROM content_objects WHERE id = ?").get(objectId) as { rid: string | null } | undefined;
  if (typeof scoped?.rid === "string" && scoped.rid) return scoped.rid;
  const frag = store.sqlite.prepare("SELECT resource_id AS rid FROM text_fragments WHERE object_id = ? AND resource_id IS NOT NULL LIMIT 1").get(objectId) as { rid: string } | undefined;
  return frag?.rid;
}

/**
 * Keep `refs` in step with the note's blocks. A block that no longer exists must not keep a live
 * source link, and a block restored by a revision rollback must not lose the anchor it still names.
 */
export function noteRefMutations(store: DrizzleStore, objectId: string, blocks: Array<{ id: string; anchorId?: string }>): Mutation[] {
  const mutations: Mutation[] = [];
  const blockIds = new Set(blocks.map((block) => block.id));
  const existing = store.sqlite.prepare("SELECT id, to_id AS anchorId, from_block_id AS blockId FROM refs WHERE from_object_id = ? AND to_kind = 'anchor'").all(objectId) as Array<{ id: string; anchorId: string; blockId: string | null }>;
  for (const ref of existing) {
    if (ref.blockId && blockIds.has(ref.blockId)) continue;
    // Only the live link is dropped. The anchor row stays because the note's own revision history still
    // names it, so rolling the note back has to be able to restore the very same link.
    mutations.push({ sql: "DELETE FROM refs WHERE id = ?", params: [ref.id] });
  }
  const linked = new Set(existing.filter((ref) => ref.blockId && blockIds.has(ref.blockId)).map((ref) => ref.blockId!));
  const now = new Date().toISOString();
  for (const block of blocks) {
    if (!block.anchorId || linked.has(block.id)) continue;
    const anchor = store.sqlite.prepare("SELECT id FROM anchors WHERE id = ?").get(block.anchorId);
    if (!anchor) continue;
    mutations.push({ sql: "INSERT INTO refs(id, from_object_id, from_block_id, to_kind, to_id, mode, instance_layout_json, created_at) VALUES (?,?,?,?,?,?,?,?)", params: [createId("ref"), objectId, block.id, "anchor", block.anchorId, "live", null, now] });
  }
  return mutations;
}

export function commitNoteOp(store: DrizzleStore, input: {
  objectId: string;
  expectedRevision: number;
  op: NoteOp;
  title?: string;
  tags?: string[];
  idempotencyKey: string;
  commandId: string;
  candidate?: unknown;
}): { objectId: string; revision: number; document: NoteDocument } {
  const row = loadNote(store, input.objectId);
  if (row.revision !== input.expectedRevision) {
    throw new MangaError("REVISION_CONFLICT", "note revision changed", {
      details: { expected: input.expectedRevision, actual: row.revision, candidate: input.candidate ?? input.op },
    });
  }
  const document = applyNoteOp(coerceNoteDocument(JSON.parse(row.payload)), input.op, () => createId("blk"));
  const next = row.revision + 1;
  const now = new Date().toISOString();
  const fullText = notePlainText(document);
  const existingTags = store.sqlite.prepare("SELECT tags_json FROM content_objects WHERE id = ?").get(input.objectId) as { tags_json?: string } | undefined;
  const prevTags = parseTagsJson(existingTags?.tags_json);
  const tags = input.tags
    ? normalizeTags(input.tags)
    : document.tags ?? prevTags;
  const added = input.tags ? addedTagsOf(prevTags, tags) : [];
  const recentMut = added.length ? recentTagsMutation(store, added, now) : null;
  const resourceId = noteResourceId(store, input.objectId);
  const mutations: Mutation[] = [
    { sql: "UPDATE content_objects SET revision = ?, schema_version = 2, title = ?, payload_json = ?, tags_json = ?, preview_json = ?, updated_at = ? WHERE id = ?", params: [next, input.title ?? row.title, JSON.stringify(document), JSON.stringify(tags), JSON.stringify({ text: fullText.slice(0, 80) }), now, input.objectId] },
    { sql: "INSERT INTO object_revisions(object_id, revision, payload_json, created_at) VALUES (?,?,?,?)", params: [input.objectId, next, JSON.stringify(document), now] },
    { sql: "DELETE FROM search_idx WHERE fragment_id IN (SELECT id FROM text_fragments WHERE object_id = ?)", params: [input.objectId] },
    { sql: "DELETE FROM text_fragments WHERE object_id = ?", params: [input.objectId] },
    ...noteRefMutations(store, input.objectId, document.blocks),
    ...(recentMut ? [recentMut] : []),
  ];
  for (const block of document.blocks) {
    mutations.push(...store.indexTextChunks({
      objectId: input.objectId,
      resourceId,
      partId: block.id,
      representationId: input.objectId,
      kind: "note",
      text: block.text,
    }));
  }
  store.commit({
    mutations,
    events: [{ type: "note.updated", payload: { objectId: input.objectId, revision: next, op: input.op.type } }],
    idempotencyKey: input.idempotencyKey,
    commandId: input.commandId,
    result: { objectId: input.objectId, revision: next },
  });
  return { objectId: input.objectId, revision: next, document };
}

function pageNumberOf(store: DrizzleStore, revisionId: string, locatorJson: string): number | null {
  try {
    const parsed = JSON.parse(locatorJson) as { kind?: string; pageId?: string };
    if (parsed.kind !== "image" || typeof parsed.pageId !== "string") return null;
    const rev = store.sqlite.prepare("SELECT layout_json, payload_json FROM resource_revisions WHERE id = ?").get(revisionId) as
      { layout_json: string | null; payload_json: string } | undefined;
    if (!rev) return null;
    const layout = rev.layout_json ? (JSON.parse(rev.layout_json) as { pages?: string[] }) : layoutFromPayload(JSON.parse(rev.payload_json));
    const index = layout.pages?.indexOf(parsed.pageId) ?? -1;
    return index >= 0 ? index + 1 : null;
  } catch {
    return null;
  }
}

export function readNote(store: DrizzleStore, objectId: string): Record<string, unknown> {
  const row = loadNote(store, objectId);
  const document = coerceNoteDocument(JSON.parse(row.payload));
  const rawSources = store.sqlite.prepare(
    `SELECT r.from_block_id AS blockId, r.to_id AS anchorId, a.resource_id AS resourceId, a.resource_revision_id AS revisionId,
            a.locator_json AS locator, a.created_at AS createdAt,
            res.title AS rawResourceTitle, res.ordinal_label AS ordinalLabel, res.work_id AS workId,
            COALESCE(w.title, remw.title) AS rawWorkTitle, w.projection_json AS workProjection,
            COALESCE(w.media_kind, remw.media_kind, res.kind) AS mediaKind
     FROM refs r
     JOIN anchors a ON a.id = r.to_id
     LEFT JOIN resources res ON res.id = a.resource_id
     LEFT JOIN works w ON w.id = res.work_id
     LEFT JOIN removed_works remw ON remw.id = res.work_id
     WHERE r.from_object_id = ? AND r.to_kind = 'anchor'`,
  ).all(objectId) as Array<{
    blockId: string | null;
    anchorId: string;
    resourceId: string;
    revisionId: string;
    locator: string;
    createdAt: string | null;
    rawResourceTitle: string | null;
    ordinalLabel: string | null;
    workId: string | null;
    rawWorkTitle: string | null;
    workProjection: string | null;
    mediaKind: string | null;
  }>;
  const sources = rawSources.map((src) => {
    let projection: WorkProjection = {};
    if (src.workProjection) {
      try { projection = JSON.parse(src.workProjection) as WorkProjection; } catch { projection = {}; }
    }
    const projected = src.rawWorkTitle ? projectedValue(projection, "title") : null;
    const workTitle = typeof projected === "string" && projected.trim() ? projected : src.rawWorkTitle;
    const ordinalLabel = src.ordinalLabel?.trim() ? src.ordinalLabel : null;
    const resourceTitle = src.rawResourceTitle
      ? formatResourceDisplayName({ resourceTitle: src.rawResourceTitle, workTitle, ordinalLabel })
      : null;
    return {
      blockId: src.blockId,
      anchorId: src.anchorId,
      resourceId: src.resourceId,
      revisionId: src.revisionId,
      locator: src.locator,
      workId: src.workId ?? null,
      workTitle: workTitle ?? null,
      resourceTitle,
      ordinalLabel,
      mediaKind: src.mediaKind ?? null,
      pageNumber: pageNumberOf(store, src.revisionId, src.locator),
      createdAt: src.createdAt ?? null,
    };
  });
  const meta = store.sqlite.prepare("SELECT tags_json AS tagsJson, work_id AS workId, scope_json AS scopeJson FROM content_objects WHERE id = ?").get(objectId) as { tagsJson?: string; workId?: string | null; scopeJson?: string | null } | undefined;
  let scopeResourceId: string | null = null;
  if (meta?.scopeJson) {
    try {
      const parsed = JSON.parse(meta.scopeJson) as { resourceId?: unknown };
      if (typeof parsed.resourceId === "string" && parsed.resourceId) scopeResourceId = parsed.resourceId;
    } catch { /* ignore malformed scope_json */ }
  }
  const scopeResourceRow = scopeResourceId
    ? (store.sqlite.prepare("SELECT work_id AS workId, kind FROM resources WHERE id = ?").get(scopeResourceId) as { workId: string | null; kind: string } | undefined)
    : undefined;
  const scopeWorkId = scopeResourceRow?.workId ?? null;
  const primaryWorkId = meta?.workId ?? sources.find((src) => src.workId)?.workId ?? scopeWorkId ?? null;
  let primaryWorkTitle = primaryWorkId ? (sources.find((src) => src.workId === primaryWorkId && src.workTitle)?.workTitle ?? null) : null;
  let primaryMediaKind = sources.find((src) => src.mediaKind)?.mediaKind ?? null;
  if (primaryWorkId && (!primaryWorkTitle || !primaryMediaKind)) {
    const workRow = store.sqlite.prepare(
      "SELECT COALESCE(w.title, remw.title) AS title, COALESCE(w.media_kind, remw.media_kind) AS mediaKind, w.projection_json AS projection FROM (SELECT ? AS id) target LEFT JOIN works w ON w.id = target.id LEFT JOIN removed_works remw ON remw.id = target.id",
    ).get(primaryWorkId) as { title: string | null; mediaKind: string | null; projection: string | null } | undefined;
    if (!primaryWorkTitle && workRow?.title) {
      let projection: WorkProjection = {};
      if (workRow.projection) {
        try { projection = JSON.parse(workRow.projection) as WorkProjection; } catch { projection = {}; }
      }
      const projected = projectedValue(projection, "title");
      primaryWorkTitle = typeof projected === "string" && projected.trim() ? projected : workRow.title;
    }
    if (!primaryMediaKind && workRow?.mediaKind) primaryMediaKind = workRow.mediaKind;
  }
  if (!primaryMediaKind && scopeResourceRow?.kind) primaryMediaKind = scopeResourceRow.kind;
  return {
    objectId,
    revision: row.revision,
    title: row.title,
    schemaVersion: row.schemaVersion,
    tags: meta?.tagsJson ? JSON.parse(meta.tagsJson) as string[] : [],
    workId: primaryWorkId,
    workTitle: primaryWorkTitle,
    workMediaKind: primaryMediaKind,
    document,
    sources,
    sourceStatus: describeNoteSource(store, sources),
  };
}

/** Whether every source of a note still resolves; drives the "stale source" repair entry. */
export function describeNoteSource(store: DrizzleStore, sources: Array<{ resourceId: string; revisionId: string }>): "none" | "linked" | "missing_resource" | "missing_revision" {
  if (!sources.length) return "none";
  for (const source of sources) {
    const resource = store.sqlite.prepare("SELECT id FROM resources WHERE id = ?").get(source.resourceId);
    if (!resource) return "missing_resource";
    const revision = store.sqlite.prepare("SELECT id FROM resource_revisions WHERE id = ?").get(source.revisionId);
    if (!revision) return "missing_revision";
  }
  return "linked";
}

export function listNotes(store: DrizzleStore, input: { text?: string; tag?: string; resourceId?: string; limit?: number }): Array<Record<string, unknown>> {
  const limit = Math.min(input.limit ?? 200, 500);
  const rows = store.sqlite.prepare("SELECT id, revision, title, tags_json, preview_json, scope_json, updated_at FROM content_objects WHERE type = 'notes.document' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT ?").all(limit * 4) as Array<{
    id: string;
    revision: number;
    title: string;
    tags_json: string;
    preview_json: string;
    scope_json: string;
    updated_at: string;
  }>;
  const refs = store.sqlite.prepare(`SELECT r.from_object_id AS objectId, r.from_block_id AS blockId, r.to_id AS anchorId, a.resource_id AS resourceId, a.resource_revision_id AS revisionId
    FROM refs r JOIN anchors a ON a.id = r.to_id WHERE r.to_kind = 'anchor'`).all() as Array<{ objectId: string; blockId: string | null; anchorId: string; resourceId: string; revisionId: string }>;
  const refsByObject = new Map<string, typeof refs>();
  for (const ref of refs) {
    const list = refsByObject.get(ref.objectId);
    if (list) list.push(ref);
    else refsByObject.set(ref.objectId, [ref]);
  }
  const needle = input.text?.trim() || undefined;
  const results: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const tags = row.tags_json ? JSON.parse(row.tags_json) as string[] : [];
    if (input.tag && !tags.includes(input.tag)) continue;
    const own = refsByObject.get(row.id) ?? [];
    const resourceId = own[0]?.resourceId ?? (JSON.parse(row.scope_json) as { resourceId?: string | null }).resourceId ?? null;
    if (input.resourceId && resourceId !== input.resourceId) continue;
    const preview = (JSON.parse(row.preview_json) as { text?: string }).text ?? "";
    if (needle) {
      // Search the full block text, not just the truncated preview, so a match deep in a note is found.
      const blocks = store.sqlite.prepare("SELECT payload_json FROM content_objects WHERE id = ?").get(row.id) as { payload_json: string } | undefined;
      const haystack = `${row.title}\n${tags.join(" ")}\n${notePlainText(coerceNoteDocument(JSON.parse(blocks?.payload_json ?? "{}")))}`;
      if (!haystack.includes(needle)) continue;
    }
    results.push({
      objectId: row.id,
      revision: row.revision,
      title: row.title,
      tags,
      preview,
      resourceId: resourceId ?? null,
      anchorId: own[0]?.anchorId ?? null,
      sourceStatus: describeNoteSource(store, own),
      updatedAt: row.updated_at,
    });
    if (results.length >= limit) break;
  }
  return results;
}

export function noteHistory(store: DrizzleStore, objectId: string, limit = 50): Array<Record<string, unknown>> {
  loadNote(store, objectId);
  const rows = store.sqlite.prepare("SELECT revision, payload_json, created_at FROM object_revisions WHERE object_id = ? ORDER BY revision DESC LIMIT ?").all(objectId, Math.min(limit, 100)) as Array<{ revision: number; payload_json: string; created_at: string }>;
  return rows.map((row) => {
    let blocks: Array<{ text?: string }> = [];
    try { blocks = (JSON.parse(row.payload_json) as { blocks?: Array<{ text?: string }> }).blocks ?? []; } catch { blocks = []; }
    const text = blocks.map((block) => block.text ?? "").join("\n");
    return { revision: row.revision, createdAt: row.created_at, blockCount: blocks.length, preview: text.slice(0, 120) };
  });
}

export function setNoteTags(store: DrizzleStore, input: { objectId: string; expectedRevision: number; tags: string[]; idempotencyKey: string; commandId: string }): { objectId: string; revision: number; tags: string[]; document: NoteDocument } {
  const row = loadNote(store, input.objectId);
  if (row.revision !== input.expectedRevision) throw new MangaError("REVISION_CONFLICT", "note revision changed", { details: { expected: input.expectedRevision, actual: row.revision } });
  const existing = store.sqlite.prepare("SELECT tags_json FROM content_objects WHERE id = ?").get(input.objectId) as { tags_json?: string } | undefined;
  const prevTags = parseTagsJson(existing?.tags_json);
  const tags = normalizeTags(input.tags);
  const added = addedTagsOf(prevTags, tags);
  const next = row.revision + 1;
  const now = new Date().toISOString();
  const recentMut = added.length ? recentTagsMutation(store, added, now) : null;
  const document = coerceNoteDocument(JSON.parse(row.payload));
  store.commit({
    mutations: [
      { sql: "UPDATE content_objects SET revision = ?, tags_json = ?, updated_at = ? WHERE id = ?", params: [next, JSON.stringify(tags), now, input.objectId] },
      ...(recentMut ? [recentMut] : []),
    ],
    events: [{ type: "note.tagged", payload: { objectId: input.objectId, revision: next, tags } }],
    idempotencyKey: input.idempotencyKey,
    commandId: input.commandId,
    result: { objectId: input.objectId, revision: next, tags },
  });
  return { objectId: input.objectId, revision: next, tags, document };
}

export function restoreNoteRevision(store: DrizzleStore, input: { objectId: string; expectedRevision: number; revision: number; idempotencyKey: string; commandId: string }): { objectId: string; revision: number; restoredFrom: number; document: NoteDocument } {
  const row = loadNote(store, input.objectId);
  if (row.revision !== input.expectedRevision) throw new MangaError("REVISION_CONFLICT", "note revision changed", { details: { expected: input.expectedRevision, actual: row.revision } });
  const previous = store.sqlite.prepare("SELECT payload_json FROM object_revisions WHERE object_id = ? AND revision = ?").get(input.objectId, input.revision) as { payload_json: string } | undefined;
  if (!previous) throw new MangaError("NOT_FOUND", "note revision to restore is missing");
  // Restoring keeps history: it appends a new revision instead of rewriting the sequence.
  const document = coerceNoteDocument(JSON.parse(previous.payload_json));
  const next = row.revision + 1;
  const now = new Date().toISOString();
  const resourceId = noteResourceId(store, input.objectId);
  const mutations: Mutation[] = [
    { sql: "UPDATE content_objects SET revision = ?, schema_version = 2, payload_json = ?, preview_json = ?, updated_at = ? WHERE id = ?", params: [next, JSON.stringify(document), JSON.stringify({ text: notePlainText(document).slice(0, 80) }), now, input.objectId] },
    { sql: "INSERT INTO object_revisions(object_id, revision, payload_json, created_at) VALUES (?,?,?,?)", params: [input.objectId, next, JSON.stringify(document), now] },
    { sql: "DELETE FROM search_idx WHERE fragment_id IN (SELECT id FROM text_fragments WHERE object_id = ?)", params: [input.objectId] },
    { sql: "DELETE FROM text_fragments WHERE object_id = ?", params: [input.objectId] },
    // A restored block that still names an anchor must get its source link back.
    ...noteRefMutations(store, input.objectId, document.blocks),
  ];
  for (const block of document.blocks) {
    mutations.push(...store.indexTextChunks({
      objectId: input.objectId,
      resourceId,
      partId: block.id,
      representationId: input.objectId,
      kind: "note",
      text: block.text,
    }));
  }
  store.commit({
    mutations,
    events: [{ type: "note.restored", payload: { objectId: input.objectId, revision: next, restoredFrom: input.revision } }],
    idempotencyKey: input.idempotencyKey,
    commandId: input.commandId,
    result: { objectId: input.objectId, revision: next, restoredFrom: input.revision },
  });
  return { objectId: input.objectId, revision: next, restoredFrom: input.revision, document };
}

export function setBookmark(store: DrizzleStore, input: { bookmarkId?: string; resourceId: string; resourceRevisionId: string; label: string; locator: SourceLocator; idempotencyKey: string; commandId: string }): Record<string, unknown> {
  const revision = store.sqlite.prepare("SELECT id FROM resource_revisions WHERE id = ? AND resource_id = ?").get(input.resourceRevisionId, input.resourceId);
  if (!revision) throw new MangaError("NOT_FOUND", "resource revision does not belong to this resource");
  const id = input.bookmarkId ?? createId("bm");
  const now = new Date().toISOString();
  const coords = virtualCoordsForResource(store, { resourceId: input.resourceId, resourceRevisionId: input.resourceRevisionId, locator: input.locator });
  store.commit({
    mutations: [{
      sql: `INSERT INTO bookmarks(id, resource_id, resource_revision_id, label, locator_json, created_at, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms, source_page_index, source_page_count)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
              label = excluded.label,
              locator_json = excluded.locator_json,
              work_id = excluded.work_id,
              unit_kind = excluded.unit_kind,
              unit_type = excluded.unit_type,
              unit_number = excluded.unit_number,
              unit_label = excluded.unit_label,
              source_duration_ms = excluded.source_duration_ms,
              source_page_index = excluded.source_page_index,
              source_page_count = excluded.source_page_count`,
      params: [id, input.resourceId, input.resourceRevisionId, input.label, JSON.stringify(input.locator), now, coords.workId, coords.unitKind, coords.unitType, coords.unitNumber, coords.unitLabel, coords.sourceDurationMs, coords.sourcePageIndex, coords.sourcePageCount],
    }],
    events: [{ type: "reading.bookmarkSet", payload: { bookmarkId: id, resourceId: input.resourceId } }],
    idempotencyKey: input.idempotencyKey,
    commandId: input.commandId,
    result: { bookmarkId: id },
  });
  return { bookmarkId: id, resourceId: input.resourceId, resourceRevisionId: input.resourceRevisionId, label: input.label };
}

export function listBookmarks(store: DrizzleStore, resourceId?: string): Array<Record<string, unknown>> {
  const rows = resourceId
    ? store.sqlite.prepare("SELECT id, resource_id AS resourceId, resource_revision_id AS resourceRevisionId, label, locator_json AS locator, created_at AS createdAt FROM bookmarks WHERE resource_id = ? ORDER BY created_at DESC").all(resourceId)
    : store.sqlite.prepare("SELECT id, resource_id AS resourceId, resource_revision_id AS resourceRevisionId, label, locator_json AS locator, created_at AS createdAt FROM bookmarks ORDER BY created_at DESC").all();
  return (rows as Array<Record<string, unknown>>).map((row) => ({ ...row, locator: JSON.parse(String(row.locator)) }));
}

export function removeBookmark(store: DrizzleStore, input: { bookmarkId: string; idempotencyKey: string; commandId: string }): Record<string, unknown> {
  const row = store.sqlite.prepare("SELECT id FROM bookmarks WHERE id = ?").get(input.bookmarkId);
  if (!row) throw new MangaError("NOT_FOUND", "bookmark missing");
  store.commit({
    mutations: [{ sql: "DELETE FROM bookmarks WHERE id = ?", params: [input.bookmarkId] }],
    events: [{ type: "reading.bookmarkRemoved", payload: { bookmarkId: input.bookmarkId } }],
    idempotencyKey: input.idempotencyKey,
    commandId: input.commandId,
    result: { bookmarkId: input.bookmarkId, removed: true },
  });
  return { bookmarkId: input.bookmarkId, removed: true };
}

/** Concrete source card for a note or a reading surface: title, revision, availability and the resolve outcome. */
export function sourceCard(store: DrizzleStore, input: { resourceId: string; resourceRevisionId?: string; partId?: string; start?: number; end?: number; anchorId?: string; resolution?: string; locator?: SourceLocator }): Record<string, unknown> {
  const resource = store.sqlite.prepare("SELECT id, title FROM resources WHERE id = ?").get(input.resourceId) as { id: string; title: string } | undefined;
  if (!resource) return { status: "missing_resource" as const, resourceId: input.resourceId, anchorId: input.anchorId };
  const revision = input.resourceRevisionId
    ? store.sqlite.prepare("SELECT id, payload_json FROM resource_revisions WHERE id = ? AND resource_id = ?").get(input.resourceRevisionId, input.resourceId) as { id: string; payload_json: string } | undefined
    : store.sqlite.prepare("SELECT id, payload_json FROM resource_revisions WHERE resource_id = ? ORDER BY created_at DESC LIMIT 1").get(input.resourceId) as { id: string; payload_json: string } | undefined;
  if (!revision) return { status: "missing_revision" as const, resourceId: input.resourceId, title: resource.title, anchorId: input.anchorId };
  const location = resolveLocation(store, revision.id);
  const parts = payloadParts(JSON.parse(revision.payload_json) as StoredPayload);
  const part = input.partId ? parts.find((item) => item.id === input.partId) : parts[0];
  const quote = part && input.start !== undefined && input.end !== undefined && part.kind === "text"
    ? sliceCodePoints(part.normalized, input.start, input.end)
    : undefined;
  // The card carries how the anchor resolved, so a duplicate sentence or a scan page is not shown as linked.
  const status = input.resolution && input.resolution !== "resolved" ? input.resolution : "resolved";
  // A page or time source carries its own position instead of a text range.
  const media = input.locator && input.locator.kind !== "text" ? resolveMediaLocator(store, revision.id, input.locator) : undefined;
  if (media) {
    return {
      status,
      resolution: input.resolution,
      anchorId: input.anchorId,
      resourceId: resource.id,
      title: resource.title,
      resourceRevisionId: revision.id,
      kind: media.kind,
      media,
      locator: input.locator,
      available: location ? fileIsThere(location) || resourceFileElsewhere(store, resource.id, revision.id) : true,
      revisionAvailable: location ? fileIsThere(location) : true,
      hosted: location ? location.managed : false,
      outside: location ? location.outside : false,
      path: location ? (location.path ?? location.legacyPath ?? undefined) : undefined,
    };
  }
  return {
    status,
    resolution: input.resolution,
    anchorId: input.anchorId,
    resourceId: resource.id,
    title: resource.title,
    resourceRevisionId: revision.id,
    partId: part?.id,
    partTitle: part?.title,
    kind: part?.kind,
    range: input.start !== undefined && input.end !== undefined ? { start: input.start, end: input.end } : undefined,
    quote,
    // A note whose own revision file is gone is still readable once the resource holds a picked file, so
    // the repair entry disappears instead of asking again for a file the user already supplied.
    available: location ? fileIsThere(location) || resourceFileElsewhere(store, resource.id, revision.id) : true,
    revisionAvailable: location ? fileIsThere(location) : true,
    hosted: location ? location.managed : false,
    outside: location ? location.outside : false,
    path: location ? (location.path ?? location.legacyPath ?? undefined) : undefined,
  };
}

export function selectionQuote(store: DrizzleStore, input: { resourceId: string; resourceRevisionId: string; partId?: string; start: number; end: number }, spoilerGuard: boolean): Record<string, unknown> | { blocked: string } {
  const loaded = loadRevision(store, input.resourceId, input.resourceRevisionId);
  const parts = payloadParts(loaded.payload);
  const part = input.partId ? parts.find((item) => item.id === input.partId) : parts[0];
  if (!part) throw new MangaError("NOT_FOUND", "resource part missing");
  if (input.end < input.start || input.end - input.start > 4096) throw new MangaError("VALIDATION_ERROR", "context range is invalid");
  if (spoilerGuard && !rangeConsumed(store, input.resourceId, loaded.revisionId, part.id, input.start, input.end)) {
    return { blocked: "spoiler" };
  }
  const quote = sliceCodePoints(part.normalized, input.start, input.end);
  const locator = createTextLocator({ partId: part.id, representationId: loaded.revisionId, normalized: part.normalized, start: input.start, end: input.end });
  return { resourceId: input.resourceId, resourceRevisionId: loaded.revisionId, partId: part.id, range: { start: input.start, end: input.end }, quote, locator };
}

export function rangeConsumed(store: DrizzleStore, resourceId: string, revisionId: string, partId: string, start: number, end: number): boolean {
  // What the spoiler guard lets through is what has been read in any context (A-96, Q-33 item 4).
  const ranges = frontierConsumed(store, resourceId, revisionId);
  return ranges.some((range) => (range.partId ?? partId) === partId && start >= range.start && end <= range.end);
}

export function filterUnread(store: DrizzleStore, hits: SearchHit[]): SearchHit[] {
  return hits.filter((hit) => {
    if (hit.kind !== "body" || !hit.resourceId || !hit.revisionId || !hit.locator) return hit.kind !== "body";
    return rangeConsumed(store, hit.resourceId, hit.revisionId, hit.locator.partId, hit.locator.range.start, hit.locator.range.end);
  });
}