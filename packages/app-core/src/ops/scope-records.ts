import {
  CAPTURE_STAGES,
  type ConversationScope,
  type ScopeRecordsFilter,
  type SessionRefKind,
  type SourceLocator,
} from "@manga/contracts";
import type { DrizzleStore } from "@manga/storage-drizzle";
import { formatRecordingDisplayName, formatResourceDisplayName } from "../domain/resource-label.ts";
import { readLayout } from "../domain/revision-layout.ts";
import { logicalUnitOfResource, resolveWorkFamily } from "../domain/virtual-entry.ts";
import { checkOpenable, inLibrarySql } from "../library-locations.ts";
import type { ScreenshotService } from "../screenshots.ts";
import { parseTagsJson, readRecentTagRank } from "../tags.ts";
import type { VoiceSessionLike } from "./stream-types.ts";

export type ScopeRecordVoiceSource = {
  startMs: number;
  locator: SourceLocator | null;
  resourceId: string | null;
};

export type ScopeRecordItem = {
  kind: "note" | "recording" | "screenshot" | "clip";
  id: string;
  title: string;
  preview: string;
  at: string;
  workId: string | null;
  workTitle: string | null;
  mediaKind: string | null;
  resourceId: string | null;
  resourceLabel: string | null;
  unitKind: "ordinal" | "sole" | null;
  unitType: string | null;
  unitNumber: number | null;
  unitLabel: string | null;
  tags: string[];
  stage: string | null;
  audioState: string | null;
  durationMs: number | null;
  positionMs: number | null;
  pageId: string | null;
  pageLabel: string | null;
  subtitleText: string | null;
  width: number | null;
  height: number | null;
  hasSource: boolean;
  /** Full note body or joined voice transcript (up to 4000 chars) for card display and inline editing. */
  text?: string | null;
  /** Quoted source text excerpt for notes. */
  quote?: string | null;
  /** Note revision number. */
  revision?: number | null;
  /** Primary anchor id for notes. */
  anchorId?: string | null;
  /** Source revision id for jumping notes, screenshots, or video clips. */
  resourceRevisionId?: string | null;
  /** Primary source locator for direct reader jump. */
  locator?: SourceLocator | null;
  /** 1-based comic page number when locator is an image locator. */
  pageNumber?: number | null;
  /** Whether a recording still has playable audio on disk. */
  playable?: boolean;
  /** Recording transcript segment progress counts. */
  segments?: { total: number; done: number; failed: number; pending: number } | null;
  /** Recording segment timestamp anchors for direct jump. */
  sources?: ScopeRecordVoiceSource[];
  /** Video clip start/end timestamps (ms), optional source duration, note text, and openability flag. */
  inMs?: number | null;
  outMs?: number | null;
  sourceDurationMs?: number | null;
  note?: string | null;
  available?: boolean;
};

export type ScopeRecordsResult = {
  scope: ConversationScope;
  items: ScopeRecordItem[];
  total: number;
  counts: { all: number; note: number; recording: number; screenshot: number; clip: number };
  availableTags: Array<{ tag: string; count: number }>;
};

export type MentionCandidate = {
  kind: SessionRefKind;
  targetId: string;
  label: string;
  detail: string;
  inScope: boolean;
  workId: string | null;
  unitKind: "ordinal" | "sole" | null;
  ordinalType: string | null;
  ordinalNumber: number | null;
  ordinalLabel: string | null;
};

const AUDIO_STATES = new Set(["staged", "retained", "cleaned", "none"]);

const normalizeLabel = (value: string | null | undefined): string =>
  (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");

type ResourceMeta = {
  id: string;
  workId: string | null;
  kind: string;
  title: string;
  label: string;
  unitKind: "ordinal" | "sole" | null;
  unitType: string | null;
  unitNumber: number | null;
  unitLabel: string | null;
};

export type UnitFilterSpec = {
  resourceId: string | null;
  familySet: Set<string>;
  unitKind: "ordinal" | "sole" | null;
  ordinalType: string | null;
  ordinalNumber: number | null;
  ordinalLabel: string | null;
};

function loadWorkTitleMap(store: DrizzleStore): Map<string, { title: string; mediaKind: string }> {
  const map = new Map<string, { title: string; mediaKind: string }>();
  for (const row of store.sqlite.prepare("SELECT id, title, media_kind FROM works").all() as Array<{ id: string; title: string; media_kind: string }>) {
    map.set(row.id, { title: row.title, mediaKind: row.media_kind });
  }
  for (const row of store.sqlite.prepare("SELECT id, title, media_kind FROM removed_works").all() as Array<{ id: string; title: string; media_kind: string }>) {
    if (!map.has(row.id)) map.set(row.id, { title: row.title, mediaKind: row.media_kind });
  }
  return map;
}

function loadResourceMetaMap(store: DrizzleStore): Map<string, ResourceMeta> {
  const workCounts = new Map<string, number>();
  for (const row of store.sqlite.prepare("SELECT work_id, COUNT(*) AS n FROM resources WHERE work_id IS NOT NULL GROUP BY work_id").all() as Array<{ work_id: string; n: number }>) {
    workCounts.set(row.work_id, row.n);
  }
  const map = new Map<string, ResourceMeta>();
  for (const row of store.sqlite.prepare("SELECT id, work_id, kind, title, ordinal_type, ordinal_number, ordinal_label FROM resources").all() as Array<{
    id: string;
    work_id: string | null;
    kind: string;
    title: string;
    ordinal_type: string | null;
    ordinal_number: number | null;
    ordinal_label: string | null;
  }>) {
    const hasOrdinal = Boolean(row.ordinal_type || row.ordinal_number !== null || (row.ordinal_label && row.ordinal_label.trim().length > 0));
    const unitKind: "ordinal" | "sole" | null = hasOrdinal ? "ordinal" : (row.work_id && workCounts.get(row.work_id) === 1 ? "sole" : null);
    map.set(row.id, {
      id: row.id,
      workId: row.work_id ?? null,
      kind: row.kind,
      title: row.title,
      label: formatResourceDisplayName({
        resourceTitle: row.title,
        ordinalLabel: row.ordinal_label,
        includeWorkTitle: false,
      }),
      unitKind,
      unitType: hasOrdinal ? (row.ordinal_type ?? null) : null,
      unitNumber: hasOrdinal && typeof row.ordinal_number === "number" ? row.ordinal_number : null,
      unitLabel: hasOrdinal ? (row.ordinal_label ?? null) : null,
    });
  }
  return map;
}

export function coordsMatchUnit(
  coords: { resourceId: string | null; workId: string | null; unitKind: string | null; unitType: string | null; unitNumber: number | null; unitLabel: string | null },
  spec: UnitFilterSpec,
): boolean {
  if (spec.resourceId && coords.resourceId === spec.resourceId) return true;
  if (spec.familySet.size > 0 && (!coords.workId || !spec.familySet.has(coords.workId))) return false;
  if (spec.unitKind === "ordinal") {
    const typesCompatible = !spec.ordinalType || !coords.unitType || spec.ordinalType === coords.unitType;
    if (spec.ordinalNumber !== null && coords.unitNumber !== null && coords.unitNumber === spec.ordinalNumber && typesCompatible) {
      return true;
    }
    if (spec.ordinalLabel && coords.unitLabel && normalizeLabel(coords.unitLabel) === normalizeLabel(spec.ordinalLabel) && typesCompatible) {
      return true;
    }
    return false;
  }
  if (spec.unitKind === "sole") {
    return coords.unitKind === "sole";
  }
  return false;
}

export function buildUnitFilterSpec(store: DrizzleStore, scope: ConversationScope, filter: ScopeRecordsFilter): UnitFilterSpec {
  let workId = filter.workId ?? (scope.kind === "work" ? scope.id : null);
  let unitKind = filter.unitKind ?? null;
  let ordinalType = filter.ordinalType ?? null;
  let ordinalNumber = filter.ordinalNumber ?? null;
  let ordinalLabel = filter.ordinalLabel ?? null;

  if (filter.resourceId) {
    const res = store.sqlite.prepare("SELECT work_id FROM resources WHERE id = ?").get(filter.resourceId) as { work_id: string | null } | undefined;
    if (!workId && res?.work_id) workId = res.work_id;
    if (!unitKind && ordinalNumber === null && !ordinalLabel) {
      const derived = logicalUnitOfResource(store, filter.resourceId);
      if (derived) {
        unitKind = derived.kind;
        if (derived.kind === "ordinal") {
          ordinalType ??= derived.type ?? null;
          ordinalNumber ??= derived.number ?? null;
          ordinalLabel ??= derived.label ?? null;
        } else {
          ordinalLabel ??= derived.label ?? null;
        }
      }
    }
  }
  if (!unitKind && (ordinalType || ordinalNumber !== null || ordinalLabel)) {
    unitKind = "ordinal";
  }
  const familySet = new Set<string>(workId ? resolveWorkFamily(store, workId) : []);
  return {
    resourceId: filter.resourceId ?? null,
    familySet,
    unitKind,
    ordinalType,
    ordinalNumber,
    ordinalLabel,
  };
}

type ScopeSets = {
  isGlobal: boolean;
  workIds: Set<string>;
  resourceIds: Set<string>;
  noteIds: Set<string>;
  recordingIds: Set<string>;
  screenshotIds: Set<string>;
  clipIds: Set<string>;
};

function expandScopeSets(store: DrizzleStore, scope: ConversationScope): ScopeSets {
  const sets: ScopeSets = {
    isGlobal: scope.kind === "global",
    workIds: new Set<string>(),
    resourceIds: new Set<string>(),
    noteIds: new Set<string>(),
    recordingIds: new Set<string>(),
    screenshotIds: new Set<string>(),
    clipIds: new Set<string>(),
  };
  if (scope.kind === "global") return sets;
  if (scope.kind === "work") {
    for (const id of resolveWorkFamily(store, scope.id)) sets.workIds.add(id);
  } else if (scope.kind === "resource") {
    sets.resourceIds.add(scope.id);
  } else if (scope.kind === "project") {
    const mats = store.sqlite.prepare("SELECT kind, target_id FROM project_materials WHERE project_id = ?").all(scope.id) as Array<{ kind: string; target_id: string }>;
    for (const mat of mats) {
      if (mat.kind === "work") {
        for (const id of resolveWorkFamily(store, mat.target_id)) sets.workIds.add(id);
      } else if (mat.kind === "resource") {
        sets.resourceIds.add(mat.target_id);
      } else if (mat.kind === "note") {
        sets.noteIds.add(mat.target_id);
      } else if (mat.kind === "recording") {
        sets.recordingIds.add(mat.target_id);
      } else if (mat.kind === "screenshot") {
        sets.screenshotIds.add(mat.target_id);
      } else if (mat.kind === "clip") {
        sets.clipIds.add(mat.target_id);
      }
    }
  }
  if (sets.workIds.size > 0) {
    const ids = [...sets.workIds];
    const marks = ids.map(() => "?").join(",");
    for (const row of store.sqlite.prepare(`SELECT id FROM resources WHERE work_id IN (${marks})`).all(...ids) as Array<{ id: string }>) {
      sets.resourceIds.add(row.id);
    }
  }
  return sets;
}

/**
 * Queries notes, recordings, screenshots, and standalone video clips in a conversation scope (`project`, `work`, `resource`, `global`),
 * expanding virtual work families via `resolveWorkFamily` and supporting logical `all | work | unit | resource` filtering
 * across fansub swaps and Bangumi sibling versions.
 */
export function scopeRecords(
  store: DrizzleStore,
  voice: VoiceSessionLike | null,
  _screenshots: ScreenshotService | null,
  input: { scope: ConversationScope; filter?: ScopeRecordsFilter },
  options: { includeClips?: boolean } = {},
): ScopeRecordsResult {
  const filter: ScopeRecordsFilter = input.filter ?? { mode: "all" };
  const mode = filter.mode ?? "all";
  const scopeSets = expandScopeSets(store, input.scope);
  const works = loadWorkTitleMap(store);
  const resources = loadResourceMetaMap(store);

  const filterWorkFamily = mode === "work" && filter.workId ? new Set(resolveWorkFamily(store, filter.workId)) : null;
  const unitSpec = mode === "unit" ? buildUnitFilterSpec(store, input.scope, filter) : null;
  const filterResourceId = mode === "resource" ? (filter.resourceId ?? (input.scope.kind === "resource" ? input.scope.id : null)) : null;
  const needle = filter.q?.trim().toLowerCase() ?? "";

  const items: ScopeRecordItem[] = [];

  // 1. Notes + anchor virtual coordinates
  const layouts = new Map<string, string[] | null>();
  const pageOf = (revisionId: string | null, locator: SourceLocator | null): number | null => {
    if (!revisionId || locator?.kind !== "image") return null;
    if (!layouts.has(revisionId)) layouts.set(revisionId, (readLayout(store, revisionId) as { pages?: string[] } | undefined)?.pages ?? null);
    const index = layouts.get(revisionId)?.indexOf(locator.pageId) ?? -1;
    return index >= 0 ? index + 1 : null;
  };
  const anchorsByNote = new Map<string, Array<{
    id: string;
    resourceId: string;
    resourceRevisionId: string | null;
    locator: SourceLocator | null;
    workId: string | null;
    unitKind: string | null;
    unitType: string | null;
    unitNumber: number | null;
    unitLabel: string | null;
  }>>();
  for (const row of store.sqlite.prepare(
    `SELECT f.from_object_id AS note_id, a.id AS anchor_id, a.resource_id, a.resource_revision_id, a.locator_json, a.work_id, a.unit_kind, a.unit_type, a.unit_number, a.unit_label
     FROM refs f JOIN anchors a ON a.id = f.to_id
     WHERE f.to_kind = 'anchor'`,
  ).all() as Array<{
    note_id: string;
    anchor_id: string;
    resource_id: string;
    resource_revision_id: string | null;
    locator_json: string | null;
    work_id: string | null;
    unit_kind: string | null;
    unit_type: string | null;
    unit_number: number | null;
    unit_label: string | null;
  }>) {
    let list = anchorsByNote.get(row.note_id);
    if (!list) anchorsByNote.set(row.note_id, list = []);
    let locator: SourceLocator | null = null;
    if (row.locator_json) {
      try { locator = JSON.parse(row.locator_json) as SourceLocator; } catch { locator = null; }
    }
    list.push({
      id: row.anchor_id,
      resourceId: row.resource_id,
      resourceRevisionId: row.resource_revision_id,
      locator,
      workId: row.work_id,
      unitKind: row.unit_kind,
      unitType: row.unit_type,
      unitNumber: row.unit_number,
      unitLabel: row.unit_label,
    });
  }

  for (const row of store.sqlite.prepare(
    `SELECT id, title, revision, preview_json, payload_json, tags_json, work_id, scope_json, updated_at
     FROM content_objects
     WHERE type = 'notes.document' AND deleted_at IS NULL
     ORDER BY updated_at DESC, id DESC`,
  ).all() as Array<{
    id: string;
    title: string;
    revision: number;
    preview_json: string;
    payload_json: string;
    tags_json: string;
    work_id: string | null;
    scope_json: string;
    updated_at: string;
  }>) {
    const anchors = anchorsByNote.get(row.id) ?? [];
    let scopeResourceId: string | null = null;
    try {
      const parsed = JSON.parse(row.scope_json) as { resourceId?: string | null };
      scopeResourceId = typeof parsed.resourceId === "string" ? parsed.resourceId : null;
    } catch { /* ignore */ }
    const primaryResId = anchors[0]?.resourceId ?? scopeResourceId;
    const resMeta = primaryResId ? resources.get(primaryResId) : undefined;
    const primaryWorkId = row.work_id ?? anchors[0]?.workId ?? resMeta?.workId ?? null;

    // Scope inclusion
    if (!scopeSets.isGlobal) {
      const inScope = scopeSets.noteIds.has(row.id)
        || (primaryWorkId !== null && scopeSets.workIds.has(primaryWorkId))
        || (primaryResId !== null && scopeSets.resourceIds.has(primaryResId))
        || anchors.some((a) => (a.workId !== null && scopeSets.workIds.has(a.workId)) || scopeSets.resourceIds.has(a.resourceId));
      if (!inScope) continue;
    }

    // Filter mode
    if (filterWorkFamily) {
      const matchesWork = (primaryWorkId !== null && filterWorkFamily.has(primaryWorkId))
        || anchors.some((a) => a.workId !== null && filterWorkFamily.has(a.workId));
      if (!matchesWork) continue;
    } else if (filterResourceId) {
      const matchesRes = primaryResId === filterResourceId || anchors.some((a) => a.resourceId === filterResourceId);
      if (!matchesRes) continue;
    } else if (unitSpec) {
      const candidates = anchors.length > 0
        ? anchors
        : (resMeta
          ? [{
            resourceId: resMeta.id,
            workId: resMeta.workId,
            unitKind: resMeta.unitKind,
            unitType: resMeta.unitType,
            unitNumber: resMeta.unitNumber,
            unitLabel: resMeta.unitLabel,
          }]
          : []);
      if (!candidates.some((c) => coordsMatchUnit(c, unitSpec))) continue;
    }

    if (filter.state) continue; // state filter applies to recordings only

    let preview = "";
    try { preview = (JSON.parse(row.preview_json) as { text?: string }).text ?? ""; } catch { preview = ""; }
    const tags = parseTagsJson(row.tags_json);
    const workInfo = primaryWorkId ? works.get(primaryWorkId) : undefined;

    if (needle) {
      const hay = `${row.title}\n${preview}\n${row.payload_json}\n${tags.join(" ")}\n${workInfo?.title ?? ""}\n${resMeta?.label ?? ""}`.toLowerCase();
      if (!hay.includes(needle)) continue;
    }

    let blocks: Array<{ id?: string; type: string; text: string; anchorId?: string }> = [];
    try { blocks = (JSON.parse(row.payload_json) as { blocks?: typeof blocks }).blocks ?? []; } catch { blocks = []; }
    const quoteBlock = blocks.find((block) => block.type === "quote");
    const fullText = blocks.filter((block) => block.type !== "quote").map((block) => block.text).join("\n").slice(0, 4000);
    const firstAnchor = anchors[0];
    const unitKindRaw = firstAnchor?.unitKind ?? resMeta?.unitKind ?? null;
    items.push({
      kind: "note",
      id: row.id,
      title: row.title,
      preview: preview.slice(0, 160),
      at: row.updated_at,
      workId: primaryWorkId,
      workTitle: workInfo?.title ?? null,
      mediaKind: workInfo?.mediaKind ?? resMeta?.kind ?? null,
      resourceId: primaryResId,
      resourceLabel: resMeta?.label ?? (firstAnchor?.unitLabel ?? null),
      unitKind: unitKindRaw === "ordinal" || unitKindRaw === "sole" ? unitKindRaw : null,
      unitType: firstAnchor?.unitType ?? resMeta?.unitType ?? null,
      unitNumber: firstAnchor?.unitNumber ?? resMeta?.unitNumber ?? null,
      unitLabel: firstAnchor?.unitLabel ?? resMeta?.unitLabel ?? null,
      tags,
      stage: null,
      audioState: null,
      durationMs: null,
      positionMs: null,
      pageId: null,
      pageLabel: null,
      subtitleText: null,
      width: null,
      height: null,
      hasSource: anchors.length > 0,
      text: fullText,
      quote: (quoteBlock?.text ?? "").slice(0, 600) || null,
      revision: row.revision,
      anchorId: firstAnchor?.id ?? null,
      resourceRevisionId: firstAnchor?.resourceRevisionId ?? null,
      locator: firstAnchor?.locator ?? null,
      pageNumber: pageOf(firstAnchor?.resourceRevisionId ?? null, firstAnchor?.locator ?? null),
    });
  }

  // 2. Recordings (capture_sessions + capture_events virtual coords; gated on active voice module)
  if (voice) {
    const eventsBySession = new Map<string, Array<{
      resourceId: string | null;
      workId: string | null;
      unitKind: string | null;
      unitType: string | null;
      unitNumber: number | null;
      unitLabel: string | null;
    }>>();
    for (const row of store.sqlite.prepare(
      "SELECT session_id, resource_id, work_id, unit_kind, unit_type, unit_number, unit_label FROM capture_events ORDER BY offset_ms, id",
    ).all() as Array<{
      session_id: string;
      resource_id: string | null;
      work_id: string | null;
      unit_kind: string | null;
      unit_type: string | null;
      unit_number: number | null;
      unit_label: string | null;
    }>) {
      let list = eventsBySession.get(row.session_id);
      if (!list) eventsBySession.set(row.session_id, list = []);
      list.push({
        resourceId: row.resource_id,
        workId: row.work_id,
        unitKind: row.unit_kind,
        unitType: row.unit_type,
        unitNumber: row.unit_number,
        unitLabel: row.unit_label,
      });
    }

    const segmentStatsBySession = new Map<string, { total: number; done: number; failed: number; pending: number }>();
    const doneSegmentsBySession = new Map<string, Array<{ startMs: number; text: string; anchorsJson: string | null }>>();
    for (const seg of store.sqlite.prepare(
      "SELECT session_id, state, start_ms, COALESCE(revised_text, text) AS text, anchors_json FROM transcript_segments ORDER BY session_id, start_ms, seq",
    ).all() as Array<{ session_id: string; state: string; start_ms: number; text: string; anchors_json: string | null }>) {
      let stat = segmentStatsBySession.get(seg.session_id);
      if (!stat) segmentStatsBySession.set(seg.session_id, stat = { total: 0, done: 0, failed: 0, pending: 0 });
      stat.total += 1;
      if (seg.state === "done") {
        stat.done += 1;
        let list = doneSegmentsBySession.get(seg.session_id);
        if (!list) doneSegmentsBySession.set(seg.session_id, list = []);
        list.push({ startMs: seg.start_ms, text: seg.text, anchorsJson: seg.anchors_json });
      } else if (seg.state === "failed") {
        stat.failed += 1;
      } else if (seg.state !== "no_speech") {
        stat.pending += 1;
      }
    }

    for (const row of store.sqlite.prepare(
      "SELECT id, work_id, stage, audio_state, duration_ms, tags_json, created_at FROM capture_sessions ORDER BY created_at DESC, rowid DESC",
    ).all() as Array<{
      id: string;
      work_id: string | null;
      stage: string;
      audio_state: string;
      duration_ms: number;
      tags_json?: string;
      created_at: string;
    }>) {
      const evs = eventsBySession.get(row.id) ?? [];
      const primaryEv = evs.find((e) => e.resourceId !== null) ?? evs[0];
      const primaryResId = primaryEv?.resourceId ?? null;
      const resMeta = primaryResId ? resources.get(primaryResId) : undefined;
      const primaryWorkId = row.work_id ?? primaryEv?.workId ?? resMeta?.workId ?? null;

      if (!scopeSets.isGlobal) {
        const inScope = scopeSets.recordingIds.has(row.id)
          || (primaryWorkId !== null && scopeSets.workIds.has(primaryWorkId))
          || (primaryResId !== null && scopeSets.resourceIds.has(primaryResId))
          || evs.some((e) => (e.workId !== null && scopeSets.workIds.has(e.workId)) || (e.resourceId !== null && scopeSets.resourceIds.has(e.resourceId)));
        if (!inScope) continue;
      }

      if (filterWorkFamily) {
        const matchesWork = (primaryWorkId !== null && filterWorkFamily.has(primaryWorkId))
          || evs.some((e) => e.workId !== null && filterWorkFamily.has(e.workId));
        if (!matchesWork) continue;
      } else if (filterResourceId) {
        const matchesRes = primaryResId === filterResourceId || evs.some((e) => e.resourceId === filterResourceId);
        if (!matchesRes) continue;
      } else if (unitSpec) {
        if (!evs.some((e) => coordsMatchUnit(e, unitSpec))) continue;
      }

      if (filter.state) {
        if ((CAPTURE_STAGES as readonly string[]).includes(filter.state)) {
          if (row.stage !== filter.state) continue;
        } else if (AUDIO_STATES.has(filter.state)) {
          if (row.audio_state !== filter.state) continue;
        }
      }

      const doneSegs = doneSegmentsBySession.get(row.id) ?? [];
      const fullTranscript = doneSegs.map((s) => s.text).join("").trim();
      const preview = (doneSegs[0]?.text ?? fullTranscript).trim();
      const workInfo = primaryWorkId ? works.get(primaryWorkId) : undefined;
      const resourceLabel = resMeta?.label || primaryEv?.unitLabel || null;
      const title = formatRecordingDisplayName({
        workTitle: workInfo?.title,
        resourceLabel,
        createdAt: row.created_at,
      });

      const tags = parseTagsJson(row.tags_json);
      if (needle) {
        const hay = `${title}\n${fullTranscript}\n${tags.join(" ")}\n${workInfo?.title ?? ""}\n${resourceLabel ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }

      const sources: ScopeRecordVoiceSource[] = doneSegs.slice(0, 20).map((seg) => {
        let anchors: Array<{ locator?: SourceLocator; resourceId?: string }> = [];
        if (seg.anchorsJson) {
          try { anchors = JSON.parse(seg.anchorsJson) as typeof anchors; } catch { anchors = []; }
        }
        return { startMs: seg.startMs, locator: anchors[0]?.locator ?? null, resourceId: anchors[0]?.resourceId ?? primaryResId };
      });
      const unitKindRaw = primaryEv?.unitKind ?? resMeta?.unitKind ?? null;
      items.push({
        kind: "recording",
        id: row.id,
        title,
        preview: preview.slice(0, 160),
        at: row.created_at,
        workId: primaryWorkId,
        workTitle: workInfo?.title ?? null,
        mediaKind: workInfo?.mediaKind ?? resMeta?.kind ?? null,
        resourceId: primaryResId,
        resourceLabel,
        unitKind: unitKindRaw === "ordinal" || unitKindRaw === "sole" ? unitKindRaw : null,
        unitType: primaryEv?.unitType ?? resMeta?.unitType ?? null,
        unitNumber: primaryEv?.unitNumber ?? resMeta?.unitNumber ?? null,
        unitLabel: primaryEv?.unitLabel ?? resMeta?.unitLabel ?? null,
        tags,
        stage: row.stage,
        audioState: row.audio_state,
        durationMs: row.duration_ms,
        positionMs: null,
        pageId: null,
        pageLabel: null,
        subtitleText: null,
        width: null,
        height: null,
        hasSource: primaryResId !== null,
        text: fullTranscript.slice(0, 4000) || null,
        playable: row.audio_state === "retained",
        segments: segmentStatsBySession.get(row.id) ?? { total: 0, done: 0, failed: 0, pending: 0 },
        sources,
      });
    }
  }

  // 3. Screenshots
  for (const row of store.sqlite.prepare(
    `SELECT id, title, resource_id, resource_revision_id, work_id, media_kind, position_ms, page_id, page_label, width, height, subtitle_text, tags_json, captured_at,
            unit_kind, unit_type, unit_number, unit_label
     FROM screenshots
     ORDER BY captured_at DESC, id DESC`,
  ).all() as Array<{
    id: string;
    title: string;
    resource_id: string;
    resource_revision_id: string | null;
    work_id: string | null;
    media_kind: string;
    position_ms: number | null;
    page_id: string | null;
    page_label: string | null;
    width: number;
    height: number;
    subtitle_text: string | null;
    tags_json?: string;
    captured_at: string;
    unit_kind: string | null;
    unit_type: string | null;
    unit_number: number | null;
    unit_label: string | null;
  }>) {
    const resMeta = resources.get(row.resource_id);
    const primaryWorkId = row.work_id ?? resMeta?.workId ?? null;

    if (!scopeSets.isGlobal) {
      const inScope = scopeSets.screenshotIds.has(row.id)
        || (primaryWorkId !== null && scopeSets.workIds.has(primaryWorkId))
        || scopeSets.resourceIds.has(row.resource_id);
      if (!inScope) continue;
    }

    if (filterWorkFamily) {
      if (!primaryWorkId || !filterWorkFamily.has(primaryWorkId)) continue;
    } else if (filterResourceId) {
      if (row.resource_id !== filterResourceId) continue;
    } else if (unitSpec) {
      const coords = {
        resourceId: row.resource_id,
        workId: primaryWorkId,
        unitKind: row.unit_kind ?? resMeta?.unitKind ?? null,
        unitType: row.unit_type ?? resMeta?.unitType ?? null,
        unitNumber: row.unit_number ?? resMeta?.unitNumber ?? null,
        unitLabel: row.unit_label ?? resMeta?.unitLabel ?? null,
      };
      if (!coordsMatchUnit(coords, unitSpec)) continue;
    }

    if (filter.state) continue;

    const workInfo = primaryWorkId ? works.get(primaryWorkId) : undefined;
    const resourceLabel = resMeta?.label ?? row.unit_label ?? null;
    const preview = (row.subtitle_text ?? "").trim();
    const tags = parseTagsJson(row.tags_json);

    if (needle) {
      const hay = `${row.title}\n${preview}\n${tags.join(" ")}\n${workInfo?.title ?? ""}\n${resourceLabel ?? ""}`.toLowerCase();
      if (!hay.includes(needle)) continue;
    }

    const unitKindRaw = row.unit_kind ?? resMeta?.unitKind ?? null;
    items.push({
      kind: "screenshot",
      id: row.id,
      title: row.title,
      preview: preview.slice(0, 160),
      at: row.captured_at,
      workId: primaryWorkId,
      workTitle: workInfo?.title ?? null,
      mediaKind: row.media_kind,
      resourceId: row.resource_id,
      resourceLabel,
      unitKind: unitKindRaw === "ordinal" || unitKindRaw === "sole" ? unitKindRaw : null,
      unitType: row.unit_type ?? resMeta?.unitType ?? null,
      unitNumber: row.unit_number ?? resMeta?.unitNumber ?? null,
      unitLabel: row.unit_label ?? resMeta?.unitLabel ?? null,
      tags,
      stage: null,
      audioState: null,
      durationMs: null,
      positionMs: row.position_ms,
      pageId: row.page_id,
      pageLabel: row.page_label,
      subtitleText: row.subtitle_text,
      width: row.width,
      height: row.height,
      hasSource: true,
      resourceRevisionId: row.resource_revision_id,
    });
  }

  // 4. Standalone video clips (gated on active video module)
  if (options.includeClips !== false) {
    const openableCache = new Map<string, boolean>();
    const isResourceOpen = (resourceId: string): boolean => {
      let open = openableCache.get(resourceId);
      if (open === undefined) {
        open = resources.has(resourceId) && checkOpenable(store, resourceId).state === "open";
        openableCache.set(resourceId, open);
      }
      return open;
    };
    for (const row of store.sqlite.prepare(
      `SELECT id, work_id, resource_id, resource_revision_id, in_ms, out_ms, title, note, tags_json,
              unit_kind, unit_type, unit_number, unit_label, source_duration_ms, created_at
       FROM video_clips
       ORDER BY created_at DESC, id DESC`,
    ).all() as Array<{
      id: string;
      work_id: string | null;
      resource_id: string;
      resource_revision_id: string;
      in_ms: number;
      out_ms: number;
      title: string;
      note: string;
      tags_json?: string;
      unit_kind: string | null;
      unit_type: string | null;
      unit_number: number | null;
      unit_label: string | null;
      source_duration_ms: number | null;
      created_at: string;
    }>) {
      const resMeta = resources.get(row.resource_id);
      const primaryWorkId = row.work_id ?? resMeta?.workId ?? null;

      if (!scopeSets.isGlobal) {
        const inScope = scopeSets.clipIds.has(row.id)
          || (primaryWorkId !== null && scopeSets.workIds.has(primaryWorkId))
          || scopeSets.resourceIds.has(row.resource_id);
        if (!inScope) continue;
      }

      if (filterWorkFamily) {
        if (!primaryWorkId || !filterWorkFamily.has(primaryWorkId)) continue;
      } else if (filterResourceId) {
        if (row.resource_id !== filterResourceId) continue;
      } else if (unitSpec) {
        const coords = {
          resourceId: row.resource_id,
          workId: primaryWorkId,
          unitKind: row.unit_kind ?? resMeta?.unitKind ?? null,
          unitType: row.unit_type ?? resMeta?.unitType ?? null,
          unitNumber: row.unit_number ?? resMeta?.unitNumber ?? null,
          unitLabel: row.unit_label ?? resMeta?.unitLabel ?? null,
        };
        if (!coordsMatchUnit(coords, unitSpec)) continue;
      }

      if (filter.state) continue;

      const workInfo = primaryWorkId ? works.get(primaryWorkId) : undefined;
      const resourceLabel = resMeta?.label ?? row.unit_label ?? null;
      const preview = (row.note ?? "").trim();
      const tags = parseTagsJson(row.tags_json);

      if (needle) {
        const hay = `${row.title}\n${preview}\n${tags.join(" ")}\n${workInfo?.title ?? ""}\n${resourceLabel ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }

      const unitKindRaw = row.unit_kind ?? resMeta?.unitKind ?? null;
      items.push({
        kind: "clip",
        id: row.id,
        title: row.title,
        preview: preview.slice(0, 160),
        at: row.created_at,
        workId: primaryWorkId,
        workTitle: workInfo?.title ?? null,
        mediaKind: "video",
        resourceId: row.resource_id,
        resourceLabel,
        unitKind: unitKindRaw === "ordinal" || unitKindRaw === "sole" ? unitKindRaw : null,
        unitType: row.unit_type ?? resMeta?.unitType ?? null,
        unitNumber: row.unit_number ?? resMeta?.unitNumber ?? null,
        unitLabel: row.unit_label ?? resMeta?.unitLabel ?? null,
        tags,
        stage: null,
        audioState: null,
        durationMs: Math.max(1, row.out_ms - row.in_ms),
        positionMs: row.in_ms,
        pageId: null,
        pageLabel: null,
        subtitleText: null,
        width: null,
        height: null,
        hasSource: true,
        resourceRevisionId: row.resource_revision_id,
        locator: { kind: "temporal", startMs: row.in_ms, endMs: row.out_ms },
        inMs: row.in_ms,
        outMs: row.out_ms,
        sourceDurationMs: row.source_duration_ms,
        note: row.note,
        available: isResourceOpen(row.resource_id),
      });
    }
  }

  items.sort((a, b) => (a.at > b.at ? -1 : a.at < b.at ? 1 : a.id.localeCompare(b.id)));
  const tagCounts = new Map<string, number>();
  for (const item of items) {
    for (const tag of item.tags) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }
  const recentRank = readRecentTagRank(store);
  const availableTags = [...tagCounts.entries()]
    .sort((a, b) => {
      const ra = recentRank.get(a[0]);
      const rb = recentRank.get(b[0]);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return (b[1] - a[1]) || a[0].localeCompare(b[0], "zh-Hans-CN");
    })
    .map(([tag, count]) => ({ tag, count }));

  const selectedTag = filter.tag?.trim() || "";
  const filtered = selectedTag ? items.filter((item) => item.tags.includes(selectedTag)) : items;
  const counts = {
    all: filtered.length,
    note: filtered.filter((item) => item.kind === "note").length,
    recording: filtered.filter((item) => item.kind === "recording").length,
    screenshot: filtered.filter((item) => item.kind === "screenshot").length,
    clip: filtered.filter((item) => item.kind === "clip").length,
  };
  const type = filter.type ?? "all";
  const typed = type === "all" ? filtered : filtered.filter((item) => item.kind === type);
  const limit = Math.max(1, Math.min(200, filter.limit ?? 100));
  return {
    scope: input.scope,
    items: typed.slice(0, limit),
    total: typed.length,
    counts,
    availableTags,
  };
}

/**
 * Returns `@`-mentionable assets for the composer autocomplete: in-scope works, logical units, notes, recordings,
 * screenshots, and creative objects ranked first, followed by library-wide matches (for cross-project read-only `@` refs).
 */
export function scopeMentionCandidates(
  store: DrizzleStore,
  voice: VoiceSessionLike | null,
  screenshots: ScreenshotService | null,
  input: { scope: ConversationScope; q?: string; limit?: number },
  options: { includeClips?: boolean } = {},
): { scope: ConversationScope; items: MentionCandidate[] } {
  const limit = Math.max(1, Math.min(100, input.limit ?? 30));
  const needle = input.q?.trim().toLowerCase() ?? "";
  const scopeSets = expandScopeSets(store, input.scope);
  const works = loadWorkTitleMap(store);
  const resources = loadResourceMetaMap(store);

  const candidates: MentionCandidate[] = [];
  const seen = new Set<string>();
  const push = (item: MentionCandidate) => {
    const key = `${item.kind}:${item.targetId}`;
    if (seen.has(key)) return;
    if (needle) {
      const hay = `${item.label}\n${item.detail}`.toLowerCase();
      if (!hay.includes(needle)) return;
    }
    seen.add(key);
    candidates.push(item);
  };

  // In-scope records first (notes, recordings, screenshots, video clips)
  const scopedRecs = scopeRecords(store, voice, screenshots, { scope: input.scope, filter: { mode: "all", q: input.q, limit: 60 } }, options);
  for (const rec of scopedRecs.items) {
    push({
      kind: rec.kind,
      targetId: rec.id,
      label: rec.title,
      detail: [rec.workTitle, rec.resourceLabel].filter(Boolean).join(" · ") || (rec.kind === "note" ? "笔记" : rec.kind === "recording" ? "录音" : rec.kind === "clip" ? "片段" : "截图"),
      inScope: true,
      workId: rec.workId,
      unitKind: rec.unitKind,
      ordinalType: rec.unitType,
      ordinalNumber: rec.unitNumber,
      ordinalLabel: rec.unitLabel,
    });
  }

  // Works with at least one in-library resource (A-113: never surface outside-only works in @ candidates)
  const allWorks = store.sqlite.prepare(
    `SELECT w.id, w.title, w.media_kind
     FROM works w
     WHERE EXISTS (SELECT 1 FROM resources rr WHERE rr.work_id = w.id AND ${inLibrarySql("rr")})
     ORDER BY COALESCE(w.last_opened_at, '') DESC, w.updated_at DESC, w.id LIMIT 100`,
  ).all() as Array<{
    id: string;
    title: string;
    media_kind: string;
  }>;
  for (const work of allWorks) {
    const inScope = scopeSets.isGlobal || scopeSets.workIds.has(work.id);
    push({
      kind: "work",
      targetId: work.id,
      label: work.title,
      detail: work.media_kind === "video" ? "动画/视频作品" : work.media_kind === "comic" ? "漫画作品" : "小说作品",
      inScope,
      workId: work.id,
      unitKind: null,
      ordinalType: null,
      ordinalNumber: null,
      ordinalLabel: null,
    });
  }

  // Logical units / resources of in-library resources only (A-113)
  const inLibraryResourceIds = new Set(
    (store.sqlite.prepare(`SELECT r.id FROM resources r WHERE ${inLibrarySql("r")}`).all() as Array<{ id: string }>).map((row) => row.id),
  );
  const unitDedupe = new Set<string>();
  for (const res of resources.values()) {
    if (!inLibraryResourceIds.has(res.id)) continue;
    const inScope = scopeSets.isGlobal || scopeSets.resourceIds.has(res.id) || (res.workId !== null && scopeSets.workIds.has(res.workId));
    if (!inScope && !needle) continue;
    const workTitle = res.workId ? (works.get(res.workId)?.title ?? null) : null;
    if (res.workId && res.unitKind) {
      const unitSig = `${res.workId}:${res.unitKind}:${res.unitType ?? ""}:${res.unitNumber ?? ""}:${normalizeLabel(res.unitLabel)}`;
      if (unitDedupe.has(unitSig)) continue;
      unitDedupe.add(unitSig);
      push({
        kind: "unit",
        targetId: res.id,
        label: workTitle ? `${workTitle} · ${res.label}` : res.label,
        detail: res.label,
        inScope,
        workId: res.workId,
        unitKind: res.unitKind,
        ordinalType: res.unitType,
        ordinalNumber: res.unitNumber,
        ordinalLabel: res.unitLabel,
      });
    } else {
      push({
        kind: "resource",
        targetId: res.id,
        label: workTitle ? `${workTitle} · ${res.label}` : res.label,
        detail: "单文件资源",
        inScope,
        workId: res.workId,
        unitKind: null,
        ordinalType: null,
        ordinalNumber: null,
        ordinalLabel: null,
      });
    }
  }

  // Creative objects (in current project = inScope: true; other projects = inScope: false)
  const currentProjectId = input.scope.kind === "project" ? input.scope.id : null;
  const projectNames = new Map(
    (store.sqlite.prepare("SELECT id, name FROM projects").all() as Array<{ id: string; name: string }>).map((row) => [row.id, row.name]),
  );
  const creativeTables: ReadonlyArray<{ kind: SessionRefKind; table: string; label: string; kindName: string }> = [
    { kind: "whiteboard", table: "whiteboards", label: "title", kindName: "白板" },
    { kind: "mindmap", table: "mindmaps", label: "title", kindName: "导图" },
    { kind: "draft", table: "drafts", label: "title", kindName: "文稿" },
    { kind: "roughcut", table: "rough_cuts", label: "title", kindName: "粗剪" },
    { kind: "excerpt", table: "excerpts", label: "COALESCE(NULLIF(title, ''), substr(text, 1, 40))", kindName: "摘录" },
  ];
  for (const spec of creativeTables) {
    const rows = store.sqlite.prepare(`SELECT id, project_id, ${spec.label} AS label FROM ${spec.table} ORDER BY rowid DESC LIMIT 60`).all() as Array<{
      id: string;
      project_id: string | null;
      label: string;
    }>;
    for (const row of rows) {
      const inScope = Boolean(currentProjectId && row.project_id === currentProjectId);
      if (!inScope && !needle) continue;
      const projName = row.project_id ? projectNames.get(row.project_id) : null;
      push({
        kind: spec.kind,
        targetId: row.id,
        label: row.label || spec.kindName,
        detail: projName ? `${spec.kindName} · ${projName}` : spec.kindName,
        inScope,
        workId: null,
        unitKind: null,
        ordinalType: null,
        ordinalNumber: null,
        ordinalLabel: null,
      });
    }
  }

  // Cross-scope notes/screenshots/clips when user searches with q
  if (needle) {
    const globalRecs = scopeRecords(store, voice, screenshots, { scope: { kind: "global" }, filter: { mode: "all", q: input.q, limit: 40 } }, options);
    for (const rec of globalRecs.items) {
      push({
        kind: rec.kind,
        targetId: rec.id,
        label: rec.title,
        detail: [rec.workTitle, rec.resourceLabel].filter(Boolean).join(" · ") || rec.kind,
        inScope: false,
        workId: rec.workId,
        unitKind: rec.unitKind,
        ordinalType: rec.unitType,
        ordinalNumber: rec.unitNumber,
        ordinalLabel: rec.unitLabel,
      });
    }
  }

  candidates.sort((a, b) => (a.inScope === b.inScope ? 0 : a.inScope ? -1 : 1));
  return { scope: input.scope, items: candidates.slice(0, limit) };
}
