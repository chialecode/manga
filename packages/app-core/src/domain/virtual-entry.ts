import fs from "node:fs";
import path from "node:path";
import type { SourceLocator, TextLocator } from "@manga/contracts";
import type { DrizzleStore } from "@manga/storage-drizzle";
import { checkOpenable, libraryRoots, resolveLocation, resolveResourceLocations, type OpenFailure } from "../library-locations.ts";
import { bangumiEntrySql } from "../works-versions.ts";
import { codePointLength, codePoints, findQuoteMatches, sliceCodePoints } from "./text.ts";

export type EntryIdentity =
  | { kind: "bangumi"; key: string; mediaKind: string; externalId: string; familyWorkIds: string[] }
  | { kind: "work"; key: string; mediaKind: string | null; workId: string; familyWorkIds: string[] }
  | { kind: "solo"; key: string; resourceId: string; familyWorkIds: [] };

export type LogicalUnit =
  | { kind: "ordinal"; type?: string | null; number?: number | null; label?: string | null }
  | { kind: "sole"; label?: string | null };

export type VirtualCoords = {
  workId: string | null;
  unitKind: "ordinal" | "sole" | null;
  unitType: string | null;
  unitNumber: number | null;
  unitLabel: string | null;
  sourceDurationMs: number | null;
  sourcePageIndex: number | null;
  sourcePageCount: number | null;
  sourcePageHash: string | null;
};

export type VirtualMediaTargetInput = {
  resourceId?: string | null;
  resourceRevisionId?: string | null;
  workId?: string | null;
  unit?: LogicalUnit | null;
  locator?: SourceLocator | null;
  sourceDurationMs?: number | null;
  sourcePageIndex?: number | null;
  sourcePageCount?: number | null;
  sourcePageHash?: string | null;
};

export type ResolveVirtualCandidate = {
  resourceId: string;
  revisionId: string;
  workId: string | null;
  title: string;
  workTitle: string | null;
  preferred: boolean;
  unitMatch: "ordinal_number" | "ordinal_label" | "sole";
};

export type ResolveVirtualResult = {
  status:
    | "resolved_exact"
    | "resolved_virtual"
    | "resolved_virtual_offset"
    | "resolved_virtual_approx"
    | "needs_review"
    | "unavailable";
  resourceId: string | null;
  revisionId: string | null;
  workId: string | null;
  locator: SourceLocator | null;
  virtualIdentity: EntryIdentity | null;
  unit: LogicalUnit | null;
  durationDeltaMs?: number | null;
  appliedOffsetMs?: number | null;
  candidates?: ResolveVirtualCandidate[];
  matches?: Array<{ partId: string; start: number; end: number; preview: string }>;
  openBlock?: OpenFailure | null;
  reason?: string;
};

type SelfWork = { id: string; kind: string; entry: string | null };

const VIDEO_DURATION_TOLERANCE_MS = 3000;

function readWorkEntry(store: DrizzleStore, workId: string): SelfWork | null {
  const row = store.sqlite.prepare(
    `SELECT w.id AS id, w.media_kind AS kind, ${bangumiEntrySql("w")} AS entry FROM works w WHERE w.id = ?`,
  ).get(workId) as SelfWork | undefined;
  if (row) return row;
  // A deleted/removed work that kept a Bangumi link stays identifiable for legacy notes/recordings/sessions.
  const removed = store.sqlite.prepare(
    `SELECT rw.id AS id, rw.media_kind AS kind, ${bangumiEntrySql("rw")} AS entry FROM removed_works rw WHERE rw.id = ?`,
  ).get(workId) as SelfWork | undefined;
  return removed ?? null;
}

/**
 * All sibling `work_id`s sharing the same virtual Bangumi entry (`media_kind` + latest confirmed `external_id`).
 * Intentionally does NOT require `EXISTS (SELECT 1 FROM resources ...)` so an empty legacy work that still anchors
 * user content (notes, recordings, conversations, or project links) stays in the family. Unlinked or unknown works return `[workId]`.
 */
export function resolveWorkFamily(store: DrizzleStore, workId: string): string[] {
  const self = readWorkEntry(store, workId);
  if (!self || !self.entry) return [workId];
  const rows = store.sqlite.prepare(
    `SELECT w.id AS id
     FROM work_links l JOIN works w ON w.id = l.work_id
     WHERE l.provider_id = 'bangumi' AND l.link_state = 'linked' AND l.external_id = ? AND w.media_kind = ?
       AND l.rowid = (
         SELECT gl.rowid FROM work_links gl
         WHERE gl.work_id = w.id AND gl.provider_id = 'bangumi' AND gl.link_state = 'linked'
         ORDER BY gl.confirmed_at DESC, gl.rowid DESC LIMIT 1
       )
     ORDER BY COALESCE(w.last_opened_at, '') DESC, w.created_at, w.id`,
  ).all(self.entry, self.kind) as Array<{ id: string }>;
  const removedRows = store.sqlite.prepare(
    `SELECT rw.id AS id
     FROM work_links l JOIN removed_works rw ON rw.id = l.work_id
     WHERE l.provider_id = 'bangumi' AND l.link_state = 'linked' AND l.external_id = ? AND rw.media_kind = ?
       AND l.rowid = (
         SELECT gl.rowid FROM work_links gl
         WHERE gl.work_id = rw.id AND gl.provider_id = 'bangumi' AND gl.link_state = 'linked'
         ORDER BY gl.confirmed_at DESC, gl.rowid DESC LIMIT 1
       )`,
  ).all(self.entry, self.kind) as Array<{ id: string }>;
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of [...rows, ...removedRows]) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      ids.push(item.id);
    }
  }
  if (!seen.has(workId)) ids.push(workId);
  return ids;
}

/**
 * Stable family key for a work's virtual entry: `bgm:<mediaKind>:<externalId>` when linked to Bangumi,
 * otherwise `work:<workId>`.
 */
export function workFamilyKey(store: DrizzleStore, workId: string): string {
  const self = readWorkEntry(store, workId);
  if (!self || !self.entry) return `work:${workId}`;
  return `bgm:${self.kind}:${self.entry}`;
}

/** Resolves a work or resource into its canonical virtual entry identity (`bgm:...`, `work:...`, or `solo:...`). */
export function resolveEntryIdentity(
  store: DrizzleStore,
  ref: { workId?: string | null; resourceId?: string | null },
): EntryIdentity | null {
  let workId = ref.workId ?? null;
  if (!workId && ref.resourceId) {
    const row = store.sqlite.prepare("SELECT work_id FROM resources WHERE id = ?").get(ref.resourceId) as { work_id: string | null } | undefined;
    workId = row?.work_id ?? null;
  }
  if (workId) {
    const self = readWorkEntry(store, workId);
    const familyWorkIds = resolveWorkFamily(store, workId);
    if (self?.entry) {
      return {
        kind: "bangumi",
        key: `bgm:${self.kind}:${self.entry}`,
        mediaKind: self.kind,
        externalId: self.entry,
        familyWorkIds,
      };
    }
    return {
      kind: "work",
      key: `work:${workId}`,
      mediaKind: self?.kind ?? null,
      workId,
      familyWorkIds,
    };
  }
  if (ref.resourceId) {
    return { kind: "solo", key: `solo:${ref.resourceId}`, resourceId: ref.resourceId, familyWorkIds: [] };
  }
  return null;
}

/** Derives the logical unit (`ordinal` or single-file `sole`) of a resource row. */
export function logicalUnitOfResource(store: DrizzleStore, resourceId: string): LogicalUnit | null {
  const row = store.sqlite.prepare(
    "SELECT work_id, ordinal_type, ordinal_number, ordinal_label FROM resources WHERE id = ?",
  ).get(resourceId) as {
    work_id: string | null;
    ordinal_type: string | null;
    ordinal_number: number | null;
    ordinal_label: string | null;
  } | undefined;
  if (!row) return null;
  const hasOrdinal = Boolean(row.ordinal_type || row.ordinal_number !== null || (row.ordinal_label && row.ordinal_label.trim().length > 0));
  if (hasOrdinal) {
    return {
      kind: "ordinal",
      type: row.ordinal_type ?? null,
      number: typeof row.ordinal_number === "number" && Number.isFinite(row.ordinal_number) ? row.ordinal_number : null,
      label: row.ordinal_label ?? null,
    };
  }
  if (row.work_id) {
    const count = (store.sqlite.prepare("SELECT COUNT(*) AS n FROM resources WHERE work_id = ?").get(row.work_id) as { n: number }).n;
    if (count === 1) return { kind: "sole", label: null };
  }
  return null;
}

function durationForRevision(store: DrizzleStore, revisionId: string | null | undefined): number | null {
  if (!revisionId) return null;
  const probe = store.sqlite.prepare("SELECT probe_json FROM media_probes WHERE resource_revision_id = ?").get(revisionId) as { probe_json: string } | undefined;
  if (probe) {
    try {
      const parsed = JSON.parse(probe.probe_json) as { durationMs?: unknown };
      if (typeof parsed.durationMs === "number" && Number.isFinite(parsed.durationMs) && parsed.durationMs >= 0) {
        return Math.round(parsed.durationMs);
      }
    } catch { /* ignore */ }
  }
  const rev = store.sqlite.prepare("SELECT layout_json, payload_json FROM resource_revisions WHERE id = ?").get(revisionId) as {
    layout_json: string | null;
    payload_json: string;
  } | undefined;
  if (!rev) return null;
  if (rev.layout_json) {
    try {
      const layout = JSON.parse(rev.layout_json) as { unit?: string; total?: unknown };
      if (layout.unit === "ms" && typeof layout.total === "number" && Number.isFinite(layout.total) && layout.total >= 0) {
        return Math.round(layout.total);
      }
    } catch { /* ignore */ }
  }
  try {
    const payload = JSON.parse(rev.payload_json) as { video?: { durationMs?: unknown } };
    if (typeof payload.video?.durationMs === "number" && Number.isFinite(payload.video.durationMs) && payload.video.durationMs >= 0) {
      return Math.round(payload.video.durationMs);
    }
  } catch { /* ignore */ }
  return null;
}

type ComicPageInfo = { id: string; index: number; hash: string | null };

function comicPagesOfRevision(store: DrizzleStore, revisionId: string | null | undefined): ComicPageInfo[] {
  if (!revisionId) return [];
  const rev = store.sqlite.prepare("SELECT layout_json, payload_json FROM resource_revisions WHERE id = ?").get(revisionId) as {
    layout_json: string | null;
    payload_json: string;
  } | undefined;
  if (!rev) return [];
  try {
    const payload = JSON.parse(rev.payload_json) as { comic?: { pages?: Array<{ id?: string; hash?: string }> } };
    if (Array.isArray(payload.comic?.pages) && payload.comic.pages.length > 0) {
      return payload.comic.pages
        .map((page, index) => ({
          id: typeof page.id === "string" ? page.id : "",
          index,
          hash: typeof page.hash === "string" && page.hash.length > 0 ? page.hash : null,
        }))
        .filter((page) => page.id.length > 0);
    }
  } catch { /* ignore */ }
  if (rev.layout_json) {
    try {
      const layout = JSON.parse(rev.layout_json) as { unit?: string; pages?: string[] };
      if (layout.unit === "pages" && Array.isArray(layout.pages) && layout.pages.length > 0) {
        return layout.pages.map((id, index) => ({ id, index, hash: null }));
      }
    } catch { /* ignore */ }
  }
  return [];
}

/** Computes virtual coordinate columns to dual-write when creating anchors, bookmarks, screenshots, capture_events, or rough_cut_clips. */
export function virtualCoordsForResource(
  store: DrizzleStore,
  input: { resourceId?: string | null; resourceRevisionId?: string | null; locator?: SourceLocator | null; pageId?: string | null },
): VirtualCoords {
  const empty: VirtualCoords = {
    workId: null,
    unitKind: null,
    unitType: null,
    unitNumber: null,
    unitLabel: null,
    sourceDurationMs: null,
    sourcePageIndex: null,
    sourcePageCount: null,
    sourcePageHash: null,
  };
  if (!input.resourceId) return empty;
  const res = store.sqlite.prepare("SELECT work_id, kind FROM resources WHERE id = ?").get(input.resourceId) as { work_id: string | null; kind: string } | undefined;
  if (!res) return empty;
  const unit = logicalUnitOfResource(store, input.resourceId);
  const revisionId = input.resourceRevisionId ?? latestRevisionId(store, input.resourceId);
  const isTemporal = input.locator?.kind === "temporal" || res.kind === "video";
  const sourceDurationMs = isTemporal ? durationForRevision(store, revisionId) : null;
  const pageId = input.pageId ?? (input.locator?.kind === "image" ? input.locator.pageId : null);
  let sourcePageIndex: number | null = null;
  let sourcePageCount: number | null = null;
  let sourcePageHash: string | null = null;
  if (pageId && revisionId) {
    const pages = comicPagesOfRevision(store, revisionId);
    const found = pages.find((page) => page.id === pageId);
    if (found) {
      sourcePageIndex = found.index;
      sourcePageCount = pages.length;
      sourcePageHash = found.hash;
    }
  }
  return {
    workId: res.work_id ?? null,
    unitKind: unit?.kind ?? null,
    unitType: unit?.kind === "ordinal" ? (unit.type ?? null) : null,
    unitNumber: unit?.kind === "ordinal" ? (unit.number ?? null) : null,
    unitLabel: unit?.label ?? null,
    sourceDurationMs,
    sourcePageIndex,
    sourcePageCount,
    sourcePageHash,
  };
}

// ---------------------------------------------------------------------------------------------------- preferences & offsets

export function getPreferredWork(store: DrizzleStore, entryKey: string): string | null {
  const row = store.sqlite.prepare("SELECT preferred_work_id FROM entry_preferences WHERE entry_key = ?").get(entryKey) as { preferred_work_id: string } | undefined;
  return row?.preferred_work_id ?? null;
}

export function setPreferredWork(store: DrizzleStore, entryKey: string, workId: string, now = new Date().toISOString()): void {
  store.sqlite.prepare(
    "INSERT INTO entry_preferences(entry_key, preferred_work_id, updated_at) VALUES (?, ?, ?) ON CONFLICT(entry_key) DO UPDATE SET preferred_work_id = excluded.preferred_work_id, updated_at = excluded.updated_at",
  ).run(entryKey, workId, now);
}

/** Returns the calibrated time offset (`targetMs = sourceMs + offsetMs`) if recorded directly or in reverse. */
export function getVersionTimeOffset(store: DrizzleStore, fromKey: string, toKey: string): number | null {
  const direct = store.sqlite.prepare("SELECT offset_ms FROM version_time_offsets WHERE from_key = ? AND to_key = ?").get(fromKey, toKey) as { offset_ms: number } | undefined;
  if (direct) return direct.offset_ms;
  const reverse = store.sqlite.prepare("SELECT offset_ms FROM version_time_offsets WHERE from_key = ? AND to_key = ?").get(toKey, fromKey) as { offset_ms: number } | undefined;
  if (reverse) return -reverse.offset_ms;
  return null;
}

export function setVersionTimeOffset(store: DrizzleStore, fromKey: string, toKey: string, offsetMs: number, now = new Date().toISOString()): void {
  store.sqlite.prepare(
    "INSERT INTO version_time_offsets(from_key, to_key, offset_ms, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(from_key, to_key) DO UPDATE SET offset_ms = excluded.offset_ms, updated_at = excluded.updated_at",
  ).run(fromKey, toKey, Math.round(offsetMs), now);
}

// ---------------------------------------------------------------------------------------------------- openability & matching

function latestRevisionId(store: DrizzleStore, resourceId: string): string | null {
  const row = store.sqlite.prepare("SELECT id FROM resource_revisions WHERE resource_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(resourceId) as { id: string } | undefined;
  return row?.id ?? null;
}

function checkResourceAvailable(store: DrizzleStore, resourceId: string): { open: boolean; block: OpenFailure | null } {
  const exists = store.sqlite.prepare("SELECT 1 FROM resources WHERE id = ?").get(resourceId);
  if (!exists) return { open: false, block: null };
  const newest = resolveResourceLocations(store, resourceId)[0];
  if (newest && !newest.available) {
    if (newest.outside) {
      return { open: false, block: { state: "outside", folder: newest.legacyPath ? path.dirname(newest.legacyPath) : null } };
    }
    const root = libraryRoots(store).find((item) => item.id === newest.libraryPathId);
    return {
      open: false,
      block: {
        state: "missing",
        libraryPathId: newest.libraryPathId ?? "",
        libraryPath: root?.root ?? "",
        relativePath: newest.relativePath,
        rootReachable: Boolean(root && fs.existsSync(root.root)),
      },
    };
  }
  const checked = checkOpenable(store, resourceId);
  if (checked.state === "open") return { open: true, block: null };
  return { open: false, block: checked };
}

function checkRevisionAvailable(store: DrizzleStore, resourceId: string, revisionId: string): { open: boolean; block: OpenFailure | null } {
  const rev = store.sqlite.prepare("SELECT id FROM resource_revisions WHERE id = ? AND resource_id = ?").get(revisionId, resourceId);
  if (!rev) return { open: false, block: null };
  const loc = resolveLocation(store, revisionId);
  // A revision with no file location (pasted text / synthetic resource) is openable directly.
  if (!loc) return { open: true, block: null };
  if (loc.outside) {
    return {
      open: false,
      block: { state: "outside", folder: loc.legacyPath ? path.dirname(loc.legacyPath) : null },
    };
  }
  if (loc.available && loc.path !== null && fs.existsSync(loc.path)) {
    return { open: true, block: null };
  }
  const root = libraryRoots(store).find((item) => item.id === loc.libraryPathId);
  return {
    open: false,
    block: {
      state: "missing",
      libraryPathId: loc.libraryPathId ?? "",
      libraryPath: root?.root ?? "",
      relativePath: loc.relativePath,
      rootReachable: Boolean(root && fs.existsSync(root.root)),
    },
  };
}

const normalizeLabel = (value: string | null | undefined): string =>
  (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");

type CandidateRow = {
  id: string;
  work_id: string | null;
  title: string;
  ordinal_type: string | null;
  ordinal_number: number | null;
  ordinal_label: string | null;
  created_at: string;
  work_title: string | null;
  last_opened_at: string | null;
};

function findUnitCandidates(
  store: DrizzleStore,
  identity: EntryIdentity | null,
  unit: LogicalUnit | null,
  preferredWorkId: string | null,
  originalWorkId: string | null,
  excludeResourceId?: string | null,
): ResolveVirtualCandidate[] {
  if (!identity || identity.familyWorkIds.length === 0 || !unit) return [];
  const marks = identity.familyWorkIds.map(() => "?").join(",");
  const rows = store.sqlite.prepare(
    `SELECT r.id, r.work_id, r.title, r.ordinal_type, r.ordinal_number, r.ordinal_label, r.created_at,
            w.title AS work_title, w.last_opened_at AS last_opened_at
     FROM resources r LEFT JOIN works w ON w.id = r.work_id
     WHERE r.work_id IN (${marks})`,
  ).all(...identity.familyWorkIds) as CandidateRow[];

  const openRows: Array<CandidateRow & { revisionId: string }> = [];
  const openCountByWork = new Map<string, number>();
  for (const row of rows) {
    const revId = latestRevisionId(store, row.id);
    if (!revId) continue;
    if (!checkResourceAvailable(store, row.id).open) continue;
    openRows.push({ ...row, revisionId: revId });
    if (row.work_id) openCountByWork.set(row.work_id, (openCountByWork.get(row.work_id) ?? 0) + 1);
  }

  const targetLabel = normalizeLabel(unit.label);
  const scored: Array<{ candidate: ResolveVirtualCandidate; matchRank: number; sameWork: boolean; lastOpened: string; createdAt: string }> = [];

  for (const row of openRows) {
    if (excludeResourceId && row.id === excludeResourceId) continue;
    let unitMatch: ResolveVirtualCandidate["unitMatch"] | null = null;
    let matchRank = 99;
    const rowHasOrdinal = Boolean(row.ordinal_type || row.ordinal_number !== null || (row.ordinal_label && row.ordinal_label.trim().length > 0));

    if (unit.kind === "ordinal") {
      const typesCompatible = !unit.type || !row.ordinal_type || unit.type === row.ordinal_type;
      if (unit.number !== null && unit.number !== undefined && row.ordinal_number !== null && row.ordinal_number === unit.number && typesCompatible) {
        unitMatch = "ordinal_number";
        matchRank = 0;
      } else if (targetLabel.length > 0 && normalizeLabel(row.ordinal_label) === targetLabel && typesCompatible) {
        unitMatch = "ordinal_label";
        matchRank = 1;
      }
    } else if (unit.kind === "sole") {
      // Single-file works match sole <-> sole only when the candidate work has exactly one openable un-numbered resource.
      if (!rowHasOrdinal && row.work_id && openCountByWork.get(row.work_id) === 1) {
        unitMatch = "sole";
        matchRank = 2;
      }
    }

    if (!unitMatch) continue;
    const preferred = Boolean(preferredWorkId && row.work_id === preferredWorkId);
    scored.push({
      candidate: {
        resourceId: row.id,
        revisionId: row.revisionId,
        workId: row.work_id,
        title: row.title,
        workTitle: row.work_title,
        preferred,
        unitMatch,
      },
      matchRank,
      sameWork: Boolean(originalWorkId && row.work_id === originalWorkId),
      lastOpened: row.last_opened_at ?? "",
      createdAt: row.created_at,
    });
  }

  scored.sort((a, b) => {
    if (a.matchRank !== b.matchRank) return a.matchRank - b.matchRank;
    if (a.candidate.preferred !== b.candidate.preferred) return a.candidate.preferred ? -1 : 1;
    if (a.sameWork !== b.sameWork) return a.sameWork ? -1 : 1;
    if (a.lastOpened !== b.lastOpened) return b.lastOpened.localeCompare(a.lastOpened);
    if (a.createdAt !== b.createdAt) return b.createdAt.localeCompare(a.createdAt);
    return a.candidate.resourceId.localeCompare(b.candidate.resourceId);
  });

  return scored.map((item) => item.candidate);
}

// ---------------------------------------------------------------------------------------------------- locator projection

const clamp = (value: number, min: number, max: number | null): number => {
  const floored = Math.max(min, Math.round(value));
  return max !== null ? Math.min(floored, Math.max(min, Math.round(max))) : floored;
};

type TextPart = { id: string; normalized: string };

function textPartsOfRevision(store: DrizzleStore, revisionId: string): TextPart[] {
  const rev = store.sqlite.prepare("SELECT payload_json FROM resource_revisions WHERE id = ?").get(revisionId) as { payload_json: string } | undefined;
  if (!rev) return [];
  try {
    const payload = JSON.parse(rev.payload_json) as { normalized?: string; parts?: Array<{ id?: string; normalized?: string; kind?: string }> };
    if (Array.isArray(payload.parts) && payload.parts.length > 0) {
      return payload.parts
        .filter((part) => part.kind !== "image")
        .map((part) => ({ id: part.id || "body", normalized: part.normalized ?? "" }));
    }
    return [{ id: "body", normalized: payload.normalized ?? "" }];
  } catch {
    return [];
  }
}

function disambiguateTextMatches(
  hits: Array<{ partId: string; start: number; end: number; normalized: string }>,
  prefix?: string,
  suffix?: string,
): { unique: { partId: string; start: number; end: number } | null; previews: Array<{ partId: string; start: number; end: number; preview: string }> } {
  const previews = hits.map((hit) => {
    const ctxStart = Math.max(0, hit.start - 16);
    const ctxEnd = hit.end + 16;
    return { partId: hit.partId, start: hit.start, end: hit.end, preview: sliceCodePoints(hit.normalized, ctxStart, ctxEnd) };
  });
  if (hits.length === 1) return { unique: { partId: hits[0]!.partId, start: hits[0]!.start, end: hits[0]!.end }, previews };
  if (hits.length === 0 || (!prefix && !suffix)) return { unique: null, previews };

  const prefixCps = prefix ? codePoints(prefix) : [];
  const suffixCps = suffix ? codePoints(suffix) : [];

  let bestScore = 0;
  let bestHit: { partId: string; start: number; end: number } | null = null;
  let tied = false;

  for (const hit of hits) {
    const cps = codePoints(hit.normalized);
    let score = 0;
    if (prefixCps.length > 0) {
      let matched = 0;
      for (let i = 1; i <= prefixCps.length && hit.start - i >= 0; i += 1) {
        if (cps[hit.start - i] === prefixCps[prefixCps.length - i]) matched += 1;
        else break;
      }
      score += matched;
    }
    if (suffixCps.length > 0) {
      let matched = 0;
      for (let i = 0; i < suffixCps.length && hit.end + i < cps.length; i += 1) {
        if (cps[hit.end + i] === suffixCps[i]) matched += 1;
        else break;
      }
      score += matched;
    }
    if (score > bestScore) {
      bestScore = score;
      bestHit = { partId: hit.partId, start: hit.start, end: hit.end };
      tied = false;
    } else if (score > 0 && score === bestScore) {
      tied = true;
    }
  }

  return { unique: bestScore > 0 && !tied ? bestHit : null, previews };
}

function projectLocator(
  store: DrizzleStore,
  input: {
    locator: SourceLocator;
    sourceResourceId: string | null;
    sourceWorkId: string | null;
    sourceDurationMs: number | null;
    sourcePageIndex: number | null;
    sourcePageCount: number | null;
    sourcePageHash: string | null;
    targetResourceId: string;
    targetRevisionId: string;
    targetWorkId: string | null;
    virtualIdentity: EntryIdentity | null;
    unit: LogicalUnit | null;
    candidates: ResolveVirtualCandidate[];
  },
): ResolveVirtualResult {
  const base = {
    resourceId: input.targetResourceId,
    revisionId: input.targetRevisionId,
    workId: input.targetWorkId,
    virtualIdentity: input.virtualIdentity,
    unit: input.unit,
    candidates: input.candidates,
  };

  if (input.locator.kind === "temporal") {
    const targetDurationMs = durationForRevision(store, input.targetRevisionId);
    const durationDeltaMs = targetDurationMs !== null && input.sourceDurationMs !== null
      ? targetDurationMs - input.sourceDurationMs
      : null;

    let offsetMs: number | null = null;
    if (input.sourceResourceId && input.sourceResourceId !== input.targetResourceId) {
      offsetMs = getVersionTimeOffset(store, `res:${input.sourceResourceId}`, `res:${input.targetResourceId}`);
    }
    if (offsetMs === null && input.sourceWorkId && input.targetWorkId && input.sourceWorkId !== input.targetWorkId) {
      offsetMs = getVersionTimeOffset(store, `work:${input.sourceWorkId}`, `work:${input.targetWorkId}`);
    }

    if (offsetMs !== null) {
      const startMs = clamp(input.locator.startMs + offsetMs, 0, targetDurationMs);
      const endMs = input.locator.endMs !== undefined
        ? Math.max(startMs, clamp(input.locator.endMs + offsetMs, startMs, targetDurationMs))
        : undefined;
      return {
        ...base,
        status: "resolved_virtual",
        locator: {
          kind: "temporal",
          startMs,
          ...(endMs !== undefined ? { endMs } : {}),
          ...(input.locator.trackId ? { trackId: input.locator.trackId } : {}),
        },
        durationDeltaMs,
        appliedOffsetMs: offsetMs,
      };
    }

    // Never linearly scale video timestamps; clamp raw timestamps and report duration delta when > 3s.
    const startMs = clamp(input.locator.startMs, 0, targetDurationMs);
    const endMs = input.locator.endMs !== undefined
      ? Math.max(startMs, clamp(input.locator.endMs, startMs, targetDurationMs))
      : undefined;
    const status = durationDeltaMs !== null && Math.abs(durationDeltaMs) > VIDEO_DURATION_TOLERANCE_MS
      ? "resolved_virtual_offset"
      : "resolved_virtual";
    return {
      ...base,
      status,
      locator: {
        kind: "temporal",
        startMs,
        ...(endMs !== undefined ? { endMs } : {}),
        ...(input.locator.trackId ? { trackId: input.locator.trackId } : {}),
      },
      durationDeltaMs,
      appliedOffsetMs: null,
    };
  }

  if (input.locator.kind === "image") {
    const imageLocator = input.locator;
    const pages = comicPagesOfRevision(store, input.targetRevisionId);
    if (input.sourcePageHash) {
      const byHash = pages.find((page) => page.hash === input.sourcePageHash);
      if (byHash) {
        return { ...base, status: "resolved_virtual", locator: { ...imageLocator, pageId: byHash.id } };
      }
    }
    const pageCountDiffers = input.sourcePageCount !== null && pages.length > 0 && input.sourcePageCount !== pages.length;
    if (!pageCountDiffers) {
      const exactId = pages.find((page) => page.id === imageLocator.pageId);
      if (exactId) {
        return { ...base, status: "resolved_virtual", locator: { ...imageLocator, pageId: exactId.id } };
      }
    }
    if (input.sourcePageIndex !== null && pages.length > 0) {
      let targetIdx: number;
      let approx = true;
      if (input.sourcePageCount !== null && input.sourcePageCount > 1 && input.sourcePageCount !== pages.length) {
        targetIdx = Math.min(pages.length - 1, Math.max(0, Math.round((input.sourcePageIndex / (input.sourcePageCount - 1)) * (pages.length - 1))));
      } else {
        targetIdx = Math.min(pages.length - 1, Math.max(0, input.sourcePageIndex));
        approx = input.sourcePageCount !== pages.length;
      }
      return {
        ...base,
        status: approx ? "resolved_virtual_approx" : "resolved_virtual",
        locator: { ...imageLocator, pageId: pages[targetIdx]!.id },
      };
    }
    const fallbackId = pages.find((page) => page.id === imageLocator.pageId);
    if (fallbackId) {
      return { ...base, status: "resolved_virtual_approx", locator: { ...imageLocator, pageId: fallbackId.id } };
    }
    return { ...base, status: "needs_review", locator: null, reason: "comic_page_unmapped" };
  }

  // Novel / text locator projection: same-part quote -> full-book quote + prefix/suffix disambiguation -> needs_review.
  const textLocator = input.locator as TextLocator;
  const parts = textPartsOfRevision(store, input.targetRevisionId);
  const exactQuote = textLocator.quote?.exact ?? "";
  if (!exactQuote) {
    const samePart = parts.find((part) => part.id === textLocator.partId);
    if (samePart && textLocator.range.end <= codePointLength(samePart.normalized)) {
      return {
        ...base,
        status: "resolved_virtual_approx",
        locator: { ...textLocator, representationId: input.targetRevisionId },
      };
    }
    return { ...base, status: "needs_review", locator: null, reason: "text_quote_missing" };
  }

  const prefix = textLocator.quote?.prefix;
  const suffix = textLocator.quote?.suffix;
  const samePart = parts.find((part) => part.id === textLocator.partId);
  if (samePart) {
    const localHits = findQuoteMatches(samePart.normalized, exactQuote).map((hit) => ({
      partId: samePart.id,
      start: hit.start,
      end: hit.end,
      normalized: samePart.normalized,
    }));
    if (localHits.length > 0) {
      const resolved = disambiguateTextMatches(localHits, prefix, suffix);
      if (resolved.unique) {
        return {
          ...base,
          status: "resolved_virtual",
          locator: {
            ...textLocator,
            partId: resolved.unique.partId,
            representationId: input.targetRevisionId,
            range: { start: resolved.unique.start, end: resolved.unique.end },
          },
        };
      }
      return {
        ...base,
        status: "needs_review",
        locator: null,
        matches: resolved.previews,
        reason: "text_quote_ambiguous",
      };
    }
  }

  const allHits: Array<{ partId: string; start: number; end: number; normalized: string }> = [];
  for (const part of parts) {
    for (const hit of findQuoteMatches(part.normalized, exactQuote)) {
      allHits.push({ partId: part.id, start: hit.start, end: hit.end, normalized: part.normalized });
    }
  }
  if (allHits.length === 0) {
    return { ...base, status: "needs_review", locator: null, matches: [], reason: "text_quote_not_found" };
  }
  const resolved = disambiguateTextMatches(allHits, prefix, suffix);
  if (resolved.unique) {
    return {
      ...base,
      status: "resolved_virtual",
      locator: {
        ...textLocator,
        partId: resolved.unique.partId,
        representationId: input.targetRevisionId,
        range: { start: resolved.unique.start, end: resolved.unique.end },
      },
    };
  }
  return {
    ...base,
    status: "needs_review",
    locator: null,
    matches: resolved.previews,
    reason: "text_quote_ambiguous",
  };
}

/**
 * Unified virtual-entry resolver.
 * - `mode: "exact"` (for roughcut export / exact file binding): never silently substitutes; returns `candidates` for relink UX.
 * - `mode: "logical"` (default): resolves across fansub swaps, Bangumi sibling versions, deleted legacy works, and single-file `sole` works,
 *   projecting video/comic/novel locators cleanly without ever linearly scaling video time or silently picking ambiguous novel matches.
 */
export function resolveVirtualMediaTarget(
  store: DrizzleStore,
  target: VirtualMediaTargetInput,
  opts: { mode?: "logical" | "exact" } = {},
): ResolveVirtualResult {
  const mode = opts.mode ?? "logical";
  const origRes = target.resourceId
    ? (store.sqlite.prepare("SELECT id, work_id FROM resources WHERE id = ?").get(target.resourceId) as { id: string; work_id: string | null } | undefined)
    : undefined;
  const workId = target.workId ?? origRes?.work_id ?? null;
  const virtualIdentity = resolveEntryIdentity(store, { workId, resourceId: target.resourceId });
  const unit = target.unit ?? (target.resourceId ? logicalUnitOfResource(store, target.resourceId) : null);
  const preferredWorkId = virtualIdentity ? getPreferredWork(store, virtualIdentity.key) : null;

  const sourceDurationMs = target.sourceDurationMs ?? durationForRevision(store, target.resourceRevisionId ?? (target.resourceId ? latestRevisionId(store, target.resourceId) : null));
  let sourcePageIndex = target.sourcePageIndex ?? null;
  let sourcePageCount = target.sourcePageCount ?? null;
  let sourcePageHash = target.sourcePageHash ?? null;
  if (target.locator?.kind === "image" && (sourcePageIndex === null || sourcePageHash === null)) {
    const imageLocator = target.locator;
    const revId = target.resourceRevisionId ?? (target.resourceId ? latestRevisionId(store, target.resourceId) : null);
    if (revId) {
      const pages = comicPagesOfRevision(store, revId);
      const hit = pages.find((page) => page.id === imageLocator.pageId);
      if (hit) {
        sourcePageIndex ??= hit.index;
        sourcePageCount ??= pages.length;
        sourcePageHash ??= hit.hash;
      }
    }
  }

  if (mode === "exact") {
    const candidates = findUnitCandidates(store, virtualIdentity, unit, preferredWorkId, workId, target.resourceId);
    if (!target.resourceId) {
      return {
        status: "unavailable",
        resourceId: null,
        revisionId: null,
        workId,
        locator: target.locator ?? null,
        virtualIdentity,
        unit,
        candidates,
        openBlock: null,
        reason: "exact_resource_missing",
      };
    }
    const revisionId = target.resourceRevisionId ?? latestRevisionId(store, target.resourceId);
    const check = revisionId
      ? checkRevisionAvailable(store, target.resourceId, revisionId)
      : { open: false, block: null as OpenFailure | null };
    if (check.open && revisionId) {
      return {
        status: "resolved_exact",
        resourceId: target.resourceId,
        revisionId,
        workId: origRes?.work_id ?? workId,
        locator: target.locator ?? null,
        virtualIdentity,
        unit,
        candidates,
      };
    }
    return {
      status: "unavailable",
      resourceId: target.resourceId,
      revisionId: revisionId ?? null,
      workId: origRes?.work_id ?? workId,
      locator: target.locator ?? null,
      virtualIdentity,
      unit,
      candidates,
      openBlock: check.block,
      reason: "exact_target_unavailable",
    };
  }

  // Logical mode:
  const origCheck = target.resourceId ? checkResourceAvailable(store, target.resourceId) : { open: false, block: null as OpenFailure | null };
  const preferDifferentWork = Boolean(preferredWorkId && origRes?.work_id && preferredWorkId !== origRes.work_id);

  // Fast path: original resource is openable and user preference doesn't steer to another work.
  if (origCheck.open && target.resourceId && !preferDifferentWork) {
    const latestRev = latestRevisionId(store, target.resourceId);
    const exactRevAvailable = target.resourceRevisionId ? checkRevisionAvailable(store, target.resourceId, target.resourceRevisionId).open : false;
    if (target.resourceRevisionId && exactRevAvailable) {
      return {
        status: "resolved_exact",
        resourceId: target.resourceId,
        revisionId: target.resourceRevisionId,
        workId: origRes?.work_id ?? workId,
        locator: target.locator ?? null,
        virtualIdentity,
        unit,
      };
    }
    if (!target.resourceRevisionId && latestRev) {
      return {
        status: "resolved_exact",
        resourceId: target.resourceId,
        revisionId: latestRev,
        workId: origRes?.work_id ?? workId,
        locator: target.locator ?? null,
        virtualIdentity,
        unit,
      };
    }
    if (latestRev && target.locator) {
      return projectLocator(store, {
        locator: target.locator,
        sourceResourceId: target.resourceId,
        sourceWorkId: origRes?.work_id ?? workId,
        sourceDurationMs,
        sourcePageIndex,
        sourcePageCount,
        sourcePageHash,
        targetResourceId: target.resourceId,
        targetRevisionId: latestRev,
        targetWorkId: origRes?.work_id ?? workId,
        virtualIdentity,
        unit,
        candidates: [],
      });
    }
  }

  // Candidate waterfall across work / Bangumi family.
  const candidates = findUnitCandidates(store, virtualIdentity, unit, preferredWorkId, workId);
  const chosen = candidates[0];
  if (!chosen) {
    // If preferredWork didn't have this unit but the original resource is still openable, keep the original!
    if (origCheck.open && target.resourceId) {
      const revId = target.resourceRevisionId && checkRevisionAvailable(store, target.resourceId, target.resourceRevisionId).open
        ? target.resourceRevisionId
        : latestRevisionId(store, target.resourceId);
      if (revId) {
        return {
          status: "resolved_exact",
          resourceId: target.resourceId,
          revisionId: revId,
          workId: origRes?.work_id ?? workId,
          locator: target.locator ?? null,
          virtualIdentity,
          unit,
          candidates: [],
        };
      }
    }
    return {
      status: "unavailable",
      resourceId: null,
      revisionId: null,
      workId,
      locator: target.locator ?? null,
      virtualIdentity,
      unit,
      candidates: [],
      openBlock: origCheck.block,
      reason: "no_available_candidate",
    };
  }

  if (chosen.resourceId === target.resourceId && (!target.resourceRevisionId || chosen.revisionId === target.resourceRevisionId)) {
    return {
      status: "resolved_exact",
      resourceId: chosen.resourceId,
      revisionId: chosen.revisionId,
      workId: chosen.workId,
      locator: target.locator ?? null,
      virtualIdentity,
      unit,
      candidates,
    };
  }

  if (!target.locator) {
    return {
      status: "resolved_virtual",
      resourceId: chosen.resourceId,
      revisionId: chosen.revisionId,
      workId: chosen.workId,
      locator: null,
      virtualIdentity,
      unit,
      candidates,
    };
  }

  return projectLocator(store, {
    locator: target.locator,
    sourceResourceId: target.resourceId ?? null,
    sourceWorkId: workId,
    sourceDurationMs,
    sourcePageIndex,
    sourcePageCount,
    sourcePageHash,
    targetResourceId: chosen.resourceId,
    targetRevisionId: chosen.revisionId,
    targetWorkId: chosen.workId,
    virtualIdentity,
    unit,
    candidates,
  });
}
