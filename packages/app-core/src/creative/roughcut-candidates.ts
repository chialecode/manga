import {
  MangaError,
  type CaptureEventReason,
  type RoughcutCandidate,
  type RoughcutCandidateSource,
  type RoughcutCandidatesResult,
  type SegmentAnchor,
  type SourceLocator,
} from "@manga/contracts";
import type { DrizzleStore } from "@manga/storage-drizzle";
import { formatRecordingDisplayName, formatResourceDisplayName } from "../domain/resource-label.ts";
import { resolveWorkFamily } from "../domain/virtual-entry.ts";
import { checkOpenable, inLibrarySql } from "../library-locations.ts";
import { parseTagsJson, readRecentTagRank } from "../tags.ts";
import { mapInterval, type PositionEvent } from "../voice/position-map.ts";

export type RoughcutCandidatesInput = {
  cutId: string;
  source?: "all" | RoughcutCandidateSource;
  workId?: string;
  resourceId?: string;
  tag?: string;
  q?: string;
  limit?: number;
};

type VideoResourceInfo = {
  id: string;
  workId: string | null;
  workTitle: string | null;
  title: string;
  resourceLabel: string;
  unitLabel: string | null;
  sortKey: string;
  createdAt: string;
  latestRevisionId: string | null;
  durationMs: number | null;
  available: boolean;
};

const POINT_BEFORE_MS = 3000;
const POINT_AFTER_MS = 7000;
const FALLBACK_EPISODE_MS = 60_000;

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function durationForRevision(store: DrizzleStore, revisionId: string | null): number | null {
  if (!revisionId) return null;
  const probe = store.sqlite.prepare("SELECT probe_json FROM media_probes WHERE resource_revision_id = ?").get(revisionId) as { probe_json: string } | undefined;
  const probeParsed = parseJson<{ durationMs?: unknown }>(probe?.probe_json);
  if (typeof probeParsed?.durationMs === "number" && Number.isFinite(probeParsed.durationMs) && probeParsed.durationMs > 0) {
    return Math.round(probeParsed.durationMs);
  }
  const rev = store.sqlite.prepare("SELECT layout_json, payload_json FROM resource_revisions WHERE id = ?").get(revisionId) as
    { layout_json: string | null; payload_json: string } | undefined;
  if (!rev) return null;
  const layout = parseJson<{ unit?: string; total?: unknown }>(rev.layout_json);
  if (layout?.unit === "ms" && typeof layout.total === "number" && Number.isFinite(layout.total) && layout.total > 0) {
    return Math.round(layout.total);
  }
  const payload = parseJson<{ video?: { durationMs?: unknown } }>(rev.payload_json);
  if (typeof payload?.video?.durationMs === "number" && Number.isFinite(payload.video.durationMs) && payload.video.durationMs > 0) {
    return Math.round(payload.video.durationMs);
  }
  return null;
}

/** Converts a point timestamp into the default `[max(0, t-3000), min(dur, t+7000)]` candidate window. */
function pointWindow(tMs: number, sourceDurationMs: number | null): { inMs: number; outMs: number } {
  const t = Math.max(0, Math.round(tMs));
  let inMs = Math.max(0, t - POINT_BEFORE_MS);
  let outMs = t + POINT_AFTER_MS;
  if (sourceDurationMs !== null && sourceDurationMs > 0) {
    outMs = Math.min(sourceDurationMs, outMs);
    if (outMs <= inMs) {
      inMs = Math.max(0, outMs - 1000);
    }
    if (outMs <= inMs) {
      return { inMs: 0, outMs: Math.max(1, sourceDurationMs) };
    }
  } else if (outMs <= inMs) {
    outMs = inMs + 1000;
  }
  return { inMs, outMs };
}

function clampRange(startMs: number, endMs: number, sourceDurationMs: number | null): { inMs: number; outMs: number } | null {
  const inMs = Math.max(0, Math.round(startMs));
  let outMs = Math.round(endMs);
  if (sourceDurationMs !== null && sourceDurationMs > 0 && outMs > sourceDurationMs) {
    outMs = sourceDurationMs;
  }
  if (outMs <= inMs) return null;
  return { inMs, outMs };
}

function loadSessionEvents(store: DrizzleStore, sessionId: string): PositionEvent[] {
  const rows = store.sqlite.prepare(
    "SELECT id, offset_ms, reason, resource_id, resource_revision_id, payload_json FROM capture_events WHERE session_id = ? ORDER BY offset_ms, id",
  ).all(sessionId) as Array<{
    id: number;
    offset_ms: number;
    reason: string;
    resource_id: string | null;
    resource_revision_id: string | null;
    payload_json: string;
  }>;
  return rows.map((row) => {
    const payload = parseJson<{ locator?: SourceLocator; playing?: boolean; playbackRate?: number }>(row.payload_json) ?? {};
    return {
      offsetMs: row.offset_ms,
      reason: row.reason as CaptureEventReason,
      seq: row.id,
      ...(row.resource_id ? { resourceId: row.resource_id } : {}),
      ...(row.resource_revision_id ? { resourceRevisionId: row.resource_revision_id } : {}),
      ...(payload.locator ? { locator: payload.locator } : {}),
      ...(payload.playing !== undefined ? { playing: payload.playing } : {}),
      ...(payload.playbackRate !== undefined ? { playbackRate: payload.playbackRate } : {}),
    };
  });
}

/**
 * Aggregates 7 sources of video clip candidates for a Rough Cut's right-dock Clip Bin in priority order:
 * 1. `clip` (standalone `video_clips`)
 * 2. `note_range` (notes with temporal range anchors)
 * 3. `voice_segment` (done transcript segments mapped to video timelines via `voice/position-map.ts`)
 * 4. `sibling_cut` (`rough_cut_clips` from other cuts in the same project)
 * 5. `note_point` (point-in-time temporal notes -> `[max(0, t-3000), min(dur, t+7000)]`)
 * 6. `screenshot` (video screenshots -> `[max(0, t-3000), min(dur, t+7000)]`)
 * 7. `episode` (project video resources as fallback jump/mark targets)
 *
 * Expands Bangumi sibling families via `resolveWorkFamily`, flags `alreadyInCut`, and supports
 * `source`, `workId`, `resourceId`, `tag`, `q`, and `limit` filters.
 */
export function listRoughcutCandidates(store: DrizzleStore, input: RoughcutCandidatesInput): RoughcutCandidatesResult {
  const sqlite = store.sqlite;
  const cut = sqlite.prepare("SELECT id, project_id FROM rough_cuts WHERE id = ?").get(input.cutId) as
    { id: string; project_id: string | null } | undefined;
  if (!cut) throw new MangaError("NOT_FOUND", "the sequence does not exist");

  const existingClips = sqlite.prepare(
    "SELECT resource_id, in_ms, out_ms FROM rough_cut_clips WHERE cut_id = ?",
  ).all(cut.id) as Array<{ resource_id: string; in_ms: number; out_ms: number }>;
  const inCutKeys = new Set(existingClips.map((c) => `${c.resource_id}:${c.in_ms}:${c.out_ms}`));
  const isAlreadyInCut = (resourceId: string, inMs: number, outMs: number): boolean =>
    inCutKeys.has(`${resourceId}:${inMs}:${outMs}`);

  // 1. Collect project video scope (works + Bangumi sibling families + resources + existing cut clips + directly pinned video items)
  const projectWorkIds = new Set<string>();
  const projectResourceIds = new Set<string>();
  const projectClipIds = new Set<string>();
  const projectNoteIds = new Set<string>();
  const projectRecordingIds = new Set<string>();
  const projectScreenshotIds = new Set<string>();

  for (const clip of existingClips) projectResourceIds.add(clip.resource_id);

  if (cut.project_id) {
    const mats = sqlite.prepare("SELECT kind, target_id FROM project_materials WHERE project_id = ?").all(cut.project_id) as
      Array<{ kind: string; target_id: string }>;
    for (const mat of mats) {
      if (mat.kind === "work") {
        for (const id of resolveWorkFamily(store, mat.target_id)) projectWorkIds.add(id);
      } else if (mat.kind === "resource") {
        projectResourceIds.add(mat.target_id);
      } else if (mat.kind === "clip") {
        projectClipIds.add(mat.target_id);
        const row = sqlite.prepare("SELECT resource_id FROM video_clips WHERE id = ?").get(mat.target_id) as { resource_id: string } | undefined;
        if (row) projectResourceIds.add(row.resource_id);
      } else if (mat.kind === "note") {
        projectNoteIds.add(mat.target_id);
        const rows = sqlite.prepare(
          "SELECT DISTINCT a.resource_id FROM refs f JOIN anchors a ON a.id = f.to_id WHERE f.from_object_id = ? AND f.to_kind = 'anchor'",
        ).all(mat.target_id) as Array<{ resource_id: string }>;
        for (const row of rows) projectResourceIds.add(row.resource_id);
      } else if (mat.kind === "recording") {
        projectRecordingIds.add(mat.target_id);
        const rows = sqlite.prepare(
          "SELECT DISTINCT resource_id FROM capture_events WHERE session_id = ? AND resource_id IS NOT NULL",
        ).all(mat.target_id) as Array<{ resource_id: string }>;
        for (const row of rows) projectResourceIds.add(row.resource_id);
      } else if (mat.kind === "screenshot") {
        projectScreenshotIds.add(mat.target_id);
        const row = sqlite.prepare("SELECT resource_id FROM screenshots WHERE id = ?").get(mat.target_id) as { resource_id: string } | undefined;
        if (row) projectResourceIds.add(row.resource_id);
      }
    }

    for (const row of sqlite.prepare(
      "SELECT DISTINCT rcc.resource_id FROM rough_cut_clips rcc JOIN rough_cuts rc ON rc.id = rcc.cut_id WHERE rc.project_id = ?",
    ).all(cut.project_id) as Array<{ resource_id: string }>) {
      projectResourceIds.add(row.resource_id);
    }
  }

  if (projectWorkIds.size > 0) {
    const workList = [...projectWorkIds];
    const marks = workList.map(() => "?").join(",");
    for (const row of sqlite.prepare(
      `SELECT r.id FROM resources r WHERE r.work_id IN (${marks}) AND r.kind = 'video' AND ${inLibrarySql("r")}`,
    ).all(...workList) as Array<{ id: string }>) {
      projectResourceIds.add(row.id);
    }
  }

  // Preload metadata for all video resources in scope.
  const workTitles = new Map<string, string>();
  for (const row of sqlite.prepare("SELECT id, title FROM works").all() as Array<{ id: string; title: string }>) {
    workTitles.set(row.id, row.title);
  }
  for (const row of sqlite.prepare("SELECT id, title FROM removed_works").all() as Array<{ id: string; title: string }>) {
    if (!workTitles.has(row.id)) workTitles.set(row.id, row.title);
  }

  const videoResources = new Map<string, VideoResourceInfo>();
  if (projectResourceIds.size > 0) {
    const resList = [...projectResourceIds];
    const marks = resList.map(() => "?").join(",");
    const rows = sqlite.prepare(
      `SELECT id, work_id, kind, title, ordinal_label, sort_key, created_at
       FROM resources
       WHERE id IN (${marks}) AND kind = 'video'`,
    ).all(...resList) as Array<{
      id: string;
      work_id: string | null;
      kind: string;
      title: string;
      ordinal_label: string | null;
      sort_key: string;
      created_at: string;
    }>;
    for (const row of rows) {
      const rev = sqlite.prepare(
        "SELECT id FROM resource_revisions WHERE resource_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      ).get(row.id) as { id: string } | undefined;
      const latestRevisionId = rev?.id ?? null;
      const durationMs = durationForRevision(store, latestRevisionId);
      const resourceLabel = formatResourceDisplayName({
        resourceTitle: row.title,
        ordinalLabel: row.ordinal_label,
        includeWorkTitle: false,
      });
      videoResources.set(row.id, {
        id: row.id,
        workId: row.work_id,
        workTitle: row.work_id ? (workTitles.get(row.work_id) ?? null) : null,
        title: row.title,
        resourceLabel,
        unitLabel: row.ordinal_label,
        sortKey: row.sort_key ?? "",
        createdAt: row.created_at,
        latestRevisionId,
        durationMs,
        available: checkOpenable(store, row.id).state === "open",
      });
    }
  }

  // Buckets per priority tier
  const clipItems: RoughcutCandidate[] = [];
  const noteRangeItems: RoughcutCandidate[] = [];
  const voiceSegmentItems: RoughcutCandidate[] = [];
  const siblingCutItems: RoughcutCandidate[] = [];
  const notePointItems: RoughcutCandidate[] = [];
  const screenshotItems: RoughcutCandidate[] = [];
  const episodeItems: RoughcutCandidate[] = [];

  if (videoResources.size > 0) {
    // Source 1: Standalone saved video clips (`video_clips`)
    for (const row of sqlite.prepare(
      `SELECT id, work_id, resource_id, resource_revision_id, in_ms, out_ms, title, note, tags_json, unit_label, source_duration_ms, created_at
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
      unit_label: string | null;
      source_duration_ms: number | null;
      created_at: string;
    }>) {
      const res = videoResources.get(row.resource_id);
      if (!res) continue;
      if (!projectClipIds.has(row.id) && !videoResources.has(row.resource_id)) continue;
      const workId = row.work_id ?? res.workId;
      clipItems.push({
        id: `clip:${row.id}`,
        source: "clip",
        sourceRecordId: row.id,
        resourceId: row.resource_id,
        resourceRevisionId: row.resource_revision_id || res.latestRevisionId || "",
        workId,
        workTitle: workId ? (workTitles.get(workId) ?? res.workTitle) : null,
        resourceLabel: res.resourceLabel,
        unitLabel: row.unit_label ?? res.unitLabel,
        inMs: row.in_ms,
        outMs: row.out_ms,
        durationMs: Math.max(1, row.out_ms - row.in_ms),
        sourceDurationMs: row.source_duration_ms ?? res.durationMs,
        isPointDefault: false,
        title: row.title || res.resourceLabel,
        preview: row.note.trim().slice(0, 200),
        tags: parseTagsJson(row.tags_json),
        alreadyInCut: isAlreadyInCut(row.resource_id, row.in_ms, row.out_ms),
        available: res.available,
        createdAt: row.created_at,
      });
    }

    // Source 2 (`note_range`) & Source 5 (`note_point`): Temporal anchored notes
    const seenNoteAnchors = new Set<string>();
    for (const row of sqlite.prepare(
      `SELECT o.id AS note_id, o.title, o.preview_json, o.tags_json, o.updated_at,
              a.id AS anchor_id, a.resource_id, a.resource_revision_id, a.locator_json, a.unit_label, a.source_duration_ms
       FROM content_objects o
       JOIN refs f ON f.from_object_id = o.id AND f.to_kind = 'anchor'
       JOIN anchors a ON a.id = f.to_id
       WHERE o.type = 'notes.document' AND o.deleted_at IS NULL
       ORDER BY o.updated_at DESC, o.id DESC, a.id ASC`,
    ).all() as Array<{
      note_id: string;
      title: string;
      preview_json: string;
      tags_json?: string;
      updated_at: string;
      anchor_id: string;
      resource_id: string;
      resource_revision_id: string;
      locator_json: string;
      unit_label: string | null;
      source_duration_ms: number | null;
    }>) {
      const res = videoResources.get(row.resource_id);
      if (!res) continue;
      const dedupeKey = `${row.note_id}:${row.anchor_id}`;
      if (seenNoteAnchors.has(dedupeKey)) continue;
      seenNoteAnchors.add(dedupeKey);

      const locator = parseJson<SourceLocator>(row.locator_json);
      if (!locator || locator.kind !== "temporal") continue;
      const sourceDurationMs = row.source_duration_ms ?? res.durationMs;
      const preview = (parseJson<{ text?: string }>(row.preview_json)?.text ?? "").trim().slice(0, 200);
      const tags = parseTagsJson(row.tags_json);
      const revId = row.resource_revision_id || res.latestRevisionId || "";
      if (!revId) continue;

      if (typeof locator.endMs === "number" && locator.endMs > locator.startMs) {
        const range = clampRange(locator.startMs, locator.endMs, sourceDurationMs);
        if (!range) continue;
        noteRangeItems.push({
          id: `note_range:${row.note_id}:${row.anchor_id}`,
          source: "note_range",
          sourceRecordId: row.note_id,
          resourceId: row.resource_id,
          resourceRevisionId: revId,
          workId: res.workId,
          workTitle: res.workTitle,
          resourceLabel: res.resourceLabel,
          unitLabel: row.unit_label ?? res.unitLabel,
          inMs: range.inMs,
          outMs: range.outMs,
          durationMs: Math.max(1, range.outMs - range.inMs),
          sourceDurationMs,
          isPointDefault: false,
          title: row.title || res.resourceLabel,
          preview,
          tags,
          alreadyInCut: isAlreadyInCut(row.resource_id, range.inMs, range.outMs),
          available: res.available,
          createdAt: row.updated_at,
        });
      } else {
        const win = pointWindow(locator.startMs, sourceDurationMs);
        notePointItems.push({
          id: `note_point:${row.note_id}:${row.anchor_id}`,
          source: "note_point",
          sourceRecordId: row.note_id,
          resourceId: row.resource_id,
          resourceRevisionId: revId,
          workId: res.workId,
          workTitle: res.workTitle,
          resourceLabel: res.resourceLabel,
          unitLabel: row.unit_label ?? res.unitLabel,
          inMs: win.inMs,
          outMs: win.outMs,
          durationMs: Math.max(1, win.outMs - win.inMs),
          sourceDurationMs,
          isPointDefault: true,
          title: row.title || res.resourceLabel,
          preview,
          tags,
          alreadyInCut: isAlreadyInCut(row.resource_id, win.inMs, win.outMs),
          available: res.available,
          createdAt: row.updated_at,
        });
      }
    }

    // Source 3: Done voice transcript segments mapped onto project video timelines (`voice/position-map.ts`)
    const sessionMeta = new Map<string, { workId: string | null; tags: string[]; createdAt: string }>();
    for (const row of sqlite.prepare("SELECT id, work_id, tags_json, created_at FROM capture_sessions").all() as Array<{
      id: string;
      work_id: string | null;
      tags_json?: string;
      created_at: string;
    }>) {
      sessionMeta.set(row.id, { workId: row.work_id, tags: parseTagsJson(row.tags_json), createdAt: row.created_at });
    }
    const eventsCache = new Map<string, PositionEvent[]>();
    const eventsForSession = (sessionId: string): PositionEvent[] => {
      let cached = eventsCache.get(sessionId);
      if (!cached) {
        cached = loadSessionEvents(store, sessionId);
        eventsCache.set(sessionId, cached);
      }
      return cached;
    };

    for (const seg of sqlite.prepare(
      `SELECT id, session_id, seq, start_ms, end_ms, COALESCE(NULLIF(revised_text, ''), text) AS text, anchors_json, created_at
       FROM transcript_segments
       WHERE state = 'done'
       ORDER BY created_at DESC, session_id DESC, start_ms ASC, seq ASC`,
    ).all() as Array<{
      id: string;
      session_id: string;
      seq: number;
      start_ms: number;
      end_ms: number;
      text: string;
      anchors_json: string | null;
      created_at: string;
    }>) {
      const session = sessionMeta.get(seg.session_id);
      if (!session) continue;
      let anchors = parseJson<SegmentAnchor[]>(seg.anchors_json) ?? [];
      if (!anchors.length) {
        const events = eventsForSession(seg.session_id);
        if (events.length) anchors = mapInterval(events, seg.start_ms, seg.end_ms);
      }
      const cleanText = (seg.text ?? "").trim();
      anchors.forEach((anchor, anchorIndex) => {
        if (!anchor.resourceId || anchor.locator?.kind !== "temporal") return;
        const res = videoResources.get(anchor.resourceId);
        if (!res) return;
        const revId = anchor.resourceRevisionId || res.latestRevisionId || "";
        if (!revId) return;

        let inMs: number;
        let outMs: number;
        let isPointDefault = false;
        if (typeof anchor.locator.endMs === "number" && anchor.locator.endMs > anchor.locator.startMs) {
          const range = clampRange(anchor.locator.startMs, anchor.locator.endMs, res.durationMs);
          if (!range) return;
          inMs = range.inMs;
          outMs = range.outMs;
        } else {
          const win = pointWindow(anchor.locator.startMs, res.durationMs);
          inMs = win.inMs;
          outMs = win.outMs;
          isPointDefault = true;
        }
        const fallbackTitle = formatRecordingDisplayName({
          workTitle: res.workTitle,
          resourceLabel: res.resourceLabel,
          createdAt: session.createdAt,
        });
        voiceSegmentItems.push({
          id: `voice_segment:${seg.id}:${anchorIndex}`,
          source: "voice_segment",
          sourceRecordId: seg.id,
          resourceId: res.id,
          resourceRevisionId: revId,
          workId: res.workId,
          workTitle: res.workTitle,
          resourceLabel: res.resourceLabel,
          unitLabel: res.unitLabel,
          inMs,
          outMs,
          durationMs: Math.max(1, outMs - inMs),
          sourceDurationMs: res.durationMs,
          isPointDefault,
          title: (cleanText || fallbackTitle).slice(0, 80),
          preview: cleanText.slice(0, 200),
          tags: session.tags,
          alreadyInCut: isAlreadyInCut(res.id, inMs, outMs),
          available: res.available,
          createdAt: seg.created_at,
        });
      });
    }

    // Source 4: Clips from sibling rough cuts in the same project
    if (cut.project_id) {
      for (const row of sqlite.prepare(
        `SELECT rcc.id, rcc.cut_id, rcc.resource_id, rcc.resource_revision_id, rcc.in_ms, rcc.out_ms, rcc.label,
                rcc.unit_label, rcc.source_duration_ms, rcc.created_at, rc.title AS cut_title
         FROM rough_cut_clips rcc
         JOIN rough_cuts rc ON rc.id = rcc.cut_id
         WHERE rc.project_id = ? AND rcc.cut_id <> ?
         ORDER BY rc.updated_at DESC, rcc.sort_key ASC, rcc.id ASC`,
      ).all(cut.project_id, cut.id) as Array<{
        id: string;
        cut_id: string;
        resource_id: string;
        resource_revision_id: string;
        in_ms: number;
        out_ms: number;
        label: string;
        unit_label: string | null;
        source_duration_ms: number | null;
        created_at: string;
        cut_title: string;
      }>) {
        const res = videoResources.get(row.resource_id);
        if (!res || row.out_ms <= row.in_ms) continue;
        siblingCutItems.push({
          id: `sibling_cut:${row.id}`,
          source: "sibling_cut",
          sourceRecordId: row.id,
          resourceId: row.resource_id,
          resourceRevisionId: row.resource_revision_id || res.latestRevisionId || "",
          workId: res.workId,
          workTitle: res.workTitle,
          resourceLabel: res.resourceLabel,
          unitLabel: row.unit_label ?? res.unitLabel,
          inMs: row.in_ms,
          outMs: row.out_ms,
          durationMs: Math.max(1, row.out_ms - row.in_ms),
          sourceDurationMs: row.source_duration_ms ?? res.durationMs,
          isPointDefault: false,
          title: row.label.trim() || row.cut_title || res.resourceLabel,
          preview: row.label.trim() ? `${row.cut_title} · ${row.label.trim()}` : row.cut_title,
          tags: [],
          alreadyInCut: isAlreadyInCut(row.resource_id, row.in_ms, row.out_ms),
          available: res.available,
          createdAt: row.created_at,
        });
      }
    }

    // Source 6: Video screenshots (`position_ms IS NOT NULL`)
    for (const row of sqlite.prepare(
      `SELECT id, title, resource_id, resource_revision_id, position_ms, subtitle_text, tags_json, unit_label, source_duration_ms, captured_at
       FROM screenshots
       WHERE media_kind = 'video' AND position_ms IS NOT NULL
       ORDER BY captured_at DESC, id DESC`,
    ).all() as Array<{
      id: string;
      title: string;
      resource_id: string;
      resource_revision_id: string;
      position_ms: number;
      subtitle_text: string | null;
      tags_json?: string;
      unit_label: string | null;
      source_duration_ms: number | null;
      captured_at: string;
    }>) {
      const res = videoResources.get(row.resource_id);
      if (!res) continue;
      const sourceDurationMs = row.source_duration_ms ?? res.durationMs;
      const win = pointWindow(row.position_ms, sourceDurationMs);
      screenshotItems.push({
        id: `screenshot:${row.id}`,
        source: "screenshot",
        sourceRecordId: row.id,
        resourceId: row.resource_id,
        resourceRevisionId: row.resource_revision_id || res.latestRevisionId || "",
        workId: res.workId,
        workTitle: res.workTitle,
        resourceLabel: res.resourceLabel,
        unitLabel: row.unit_label ?? res.unitLabel,
        inMs: win.inMs,
        outMs: win.outMs,
        durationMs: Math.max(1, win.outMs - win.inMs),
        sourceDurationMs,
        isPointDefault: true,
        title: row.title || res.resourceLabel,
        preview: (row.subtitle_text ?? "").trim().slice(0, 200),
        tags: parseTagsJson(row.tags_json),
        alreadyInCut: isAlreadyInCut(row.resource_id, win.inMs, win.outMs),
        available: res.available,
        createdAt: row.captured_at,
      });
    }

    // Source 7: Project video episodes (fallback to jump to video and mark A-B)
    const orderedEpisodes = [...videoResources.values()]
      .filter((res) => Boolean(res.latestRevisionId))
      .sort((a, b) =>
        (a.workTitle ?? "").localeCompare(b.workTitle ?? "", "zh-Hans-CN")
        || a.sortKey.localeCompare(b.sortKey)
        || a.createdAt.localeCompare(b.createdAt)
        || a.id.localeCompare(b.id));
    for (const res of orderedEpisodes) {
      const outMs = res.durationMs && res.durationMs > 0 ? res.durationMs : FALLBACK_EPISODE_MS;
      episodeItems.push({
        id: `episode:${res.id}`,
        source: "episode",
        sourceRecordId: res.id,
        resourceId: res.id,
        resourceRevisionId: res.latestRevisionId!,
        workId: res.workId,
        workTitle: res.workTitle,
        resourceLabel: res.resourceLabel,
        unitLabel: res.unitLabel,
        inMs: 0,
        outMs,
        durationMs: Math.max(1, outMs),
        sourceDurationMs: res.durationMs,
        isPointDefault: false,
        title: res.resourceLabel || res.title,
        preview: res.workTitle ?? "",
        tags: [],
        alreadyInCut: isAlreadyInCut(res.id, 0, outMs),
        available: res.available,
        createdAt: res.createdAt,
      });
    }
  }

  // Merge in strict priority order
  const allCandidates: RoughcutCandidate[] = [
    ...clipItems,
    ...noteRangeItems,
    ...voiceSegmentItems,
    ...siblingCutItems,
    ...notePointItems,
    ...screenshotItems,
    ...episodeItems,
  ];

  const filterWorkFamily = input.workId ? new Set(resolveWorkFamily(store, input.workId)) : null;
  const needle = input.q?.trim().toLowerCase() ?? "";

  const baseItems = allCandidates.filter((item) => {
    if (filterWorkFamily && (!item.workId || !filterWorkFamily.has(item.workId))) return false;
    if (input.resourceId && item.resourceId !== input.resourceId) return false;
    if (needle) {
      const hay = `${item.title}\n${item.preview}\n${item.tags.join(" ")}\n${item.workTitle ?? ""}\n${item.resourceLabel}\n${item.unitLabel ?? ""}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  // Available tags computed before `tag` filter so switching tags keeps sibling tag chips visible.
  const tagCounts = new Map<string, number>();
  for (const item of baseItems) {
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

  const selectedTag = input.tag?.trim() || "";
  const taggedItems = selectedTag ? baseItems.filter((item) => item.tags.includes(selectedTag)) : baseItems;

  const counts: Record<RoughcutCandidateSource | "all", number> = {
    all: taggedItems.length,
    clip: 0,
    note_range: 0,
    voice_segment: 0,
    sibling_cut: 0,
    note_point: 0,
    screenshot: 0,
    episode: 0,
  };
  for (const item of taggedItems) counts[item.source] += 1;

  const sourceFilter = input.source ?? "all";
  const finalItems = sourceFilter === "all" ? taggedItems : taggedItems.filter((item) => item.source === sourceFilter);
  const limit = Math.max(1, Math.min(200, input.limit ?? 100));

  return {
    cutId: cut.id,
    projectId: cut.project_id,
    counts,
    availableTags,
    items: finalItems.slice(0, limit),
  };
}
