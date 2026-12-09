import {
  CLIP_NOTE_MAX,
  CLIP_TITLE_MAX,
  MangaError,
  createId,
  type ClipChangedNotice,
  type ClipDeleteResult,
  type ClipListResult,
  type VideoClipView,
} from "@manga/contracts";
import type { DrizzleStore } from "@manga/storage-drizzle";
import { formatResourceDisplayName } from "./domain/resource-label.ts";
import { resolveWorkFamily, virtualCoordsForResource } from "./domain/virtual-entry.ts";
import { assertOpenable, checkOpenable } from "./library-locations.ts";
import { buildUnitFilterSpec, coordsMatchUnit } from "./ops/scope-records.ts";
import { addedTagsOf, normalizeTags, parseTagsJson, recentTagsMutation } from "./tags.ts";

/** A mark made at the very end of a video may sit a little past the last frame's time (matches RoughcutService). */
export const END_SLACK_MS = 1000;

export type VideoClipCreateInput = {
  resourceId: string;
  resourceRevisionId?: string;
  inMs: number;
  outMs: number;
  title?: string;
  note?: string;
  tags?: string[];
};

export type VideoClipUpdateInput = {
  clipId: string;
  inMs?: number;
  outMs?: number;
  title?: string;
  note?: string;
  tags?: string[];
};

export type VideoClipListInput = {
  resourceId?: string;
  workId?: string;
  projectId?: string;
  matchLogicalUnit?: boolean;
  tag?: string;
  q?: string;
  limit?: number;
};

type ClipRow = {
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
  updated_at: string;
};

type ResourceLookup = {
  id: string;
  kind: string;
  title: string;
  workId: string | null;
  ordinalLabel: string | null;
};

/** Short human clock (`M:SS` or `H:MM:SS`) for auto-generated clip titles. */
export function formatClipClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Case-insensitive match against clip metadata for keyword search (`clip.list` / Agent spoiler-first filter). */
export function matchesClipQuery(clip: VideoClipView, rawQuery: string): boolean {
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) return true;
  const hay = `${clip.title}\n${clip.note}\n${clip.tags.join(" ")}\n${clip.workTitle ?? ""}\n${clip.resourceLabel}\n${clip.unitLabel ?? ""}`.toLowerCase();
  return hay.includes(needle);
}

/**
 * Standalone saved A-B video clips (Schema v21).
 * Clips live at work/resource scope (like screenshots and recordings), carry v18 virtual-entry logical
 * coordinates, participate in MRU tags, and emit `clip.changed` notices for live UI refreshes.
 */
export class VideoClipService {
  private readonly store: DrizzleStore;
  private readonly notify: (topic: string, payload: Record<string, unknown>) => void;

  constructor(store: DrizzleStore, notify: (topic: string, payload: Record<string, unknown>) => void = () => undefined) {
    this.store = store;
    this.notify = notify;
  }

  private get sqlite() {
    return this.store.sqlite;
  }

  private workTitleOf(workId: string | null): string | null {
    if (!workId) return null;
    const row = (this.sqlite.prepare("SELECT title FROM works WHERE id = ?").get(workId)
      ?? this.sqlite.prepare("SELECT title FROM removed_works WHERE id = ?").get(workId)) as { title: string } | undefined;
    return row?.title ?? null;
  }

  private resourceOf(resourceId: string): ResourceLookup | undefined {
    return this.sqlite.prepare(
      "SELECT id, kind, title, work_id AS workId, ordinal_label AS ordinalLabel FROM resources WHERE id = ?",
    ).get(resourceId) as ResourceLookup | undefined;
  }

  private viewOf(row: ClipRow): VideoClipView {
    const res = this.resourceOf(row.resource_id);
    const workId = row.work_id ?? res?.workId ?? null;
    const workTitle = this.workTitleOf(workId);
    const resourceLabel = res
      ? formatResourceDisplayName({
        resourceTitle: res.title,
        ordinalLabel: res.ordinalLabel,
        includeWorkTitle: false,
      })
      : (row.unit_label ?? row.resource_id);
    const available = Boolean(res) && checkOpenable(this.store, row.resource_id).state === "open";
    const unitKind = row.unit_kind === "ordinal" || row.unit_kind === "sole" ? row.unit_kind : null;
    return {
      id: row.id,
      workId,
      workTitle,
      resourceId: row.resource_id,
      resourceRevisionId: row.resource_revision_id,
      resourceLabel,
      inMs: row.in_ms,
      outMs: row.out_ms,
      durationMs: Math.max(1, row.out_ms - row.in_ms),
      title: row.title,
      note: row.note,
      tags: parseTagsJson(row.tags_json),
      unitKind,
      unitType: row.unit_type,
      unitNumber: row.unit_number,
      unitLabel: row.unit_label,
      sourceDurationMs: row.source_duration_ms,
      available,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private assertRange(inMs: number, outMs: number, sourceDurationMs: number | null): void {
    if (!(Number.isInteger(inMs) && Number.isInteger(outMs) && inMs >= 0 && outMs > inMs)) {
      throw new MangaError("VALIDATION_ERROR", "a clip must start at or after zero and end after it starts", { details: { reason: "range" } });
    }
    if (sourceDurationMs !== null && sourceDurationMs > 0 && outMs > sourceDurationMs + END_SLACK_MS) {
      throw new MangaError("VALIDATION_ERROR", "the clip ends after the video does", { details: { reason: "range", durationMs: sourceDurationMs } });
    }
  }

  create(input: VideoClipCreateInput): VideoClipView {
    const resource = this.resourceOf(input.resourceId);
    if (!resource) throw new MangaError("NOT_FOUND", "resource missing");
    if (resource.kind !== "video") {
      throw new MangaError("VALIDATION_ERROR", "only a video can have saved clips", { details: { reason: "kind" } });
    }
    assertOpenable(this.store, input.resourceId);
    const revision = (input.resourceRevisionId
      ? this.sqlite.prepare("SELECT id FROM resource_revisions WHERE id = ? AND resource_id = ?").get(input.resourceRevisionId, input.resourceId)
      : this.sqlite.prepare("SELECT id FROM resource_revisions WHERE resource_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(input.resourceId)) as { id: string } | undefined;
    if (!revision) throw new MangaError("NOT_FOUND", "resource revision missing");

    const coords = virtualCoordsForResource(this.store, {
      resourceId: resource.id,
      resourceRevisionId: revision.id,
    });
    this.assertRange(input.inMs, input.outMs, coords.sourceDurationMs);

    const resourceLabel = formatResourceDisplayName({
      resourceTitle: resource.title,
      ordinalLabel: resource.ordinalLabel,
      includeWorkTitle: false,
    });
    const rawTitle = input.title?.trim() ?? "";
    const title = (rawTitle || `${resourceLabel} ${formatClipClock(input.inMs)}–${formatClipClock(input.outMs)}`).slice(0, CLIP_TITLE_MAX);
    const note = (input.note ?? "").trim().slice(0, CLIP_NOTE_MAX);
    const tags = normalizeTags(input.tags);
    const id = createId("vclip");
    const now = new Date().toISOString();
    const recentMut = tags.length ? recentTagsMutation(this.store, [...tags].reverse(), now) : null;

    this.store.commit({
      mutations: [
        {
          sql: `INSERT INTO video_clips(
            id, work_id, resource_id, resource_revision_id, in_ms, out_ms, title, note, tags_json,
            unit_kind, unit_type, unit_number, unit_label, source_duration_ms, created_at, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          params: [
            id,
            resource.workId,
            resource.id,
            revision.id,
            input.inMs,
            input.outMs,
            title,
            note,
            JSON.stringify(tags),
            coords.unitKind,
            coords.unitType,
            coords.unitNumber,
            coords.unitLabel,
            coords.sourceDurationMs,
            now,
            now,
          ],
        },
        ...(recentMut ? [recentMut] : []),
      ],
      events: [{ type: "clip.created", payload: { clipId: id, resourceId: resource.id, workId: resource.workId } }],
    });
    const notice: ClipChangedNotice = { clipId: id, resourceId: resource.id, workId: resource.workId, action: "created" };
    this.notify("clip.changed", notice);
    return this.get(id)!;
  }

  update(input: VideoClipUpdateInput): VideoClipView {
    const row = this.sqlite.prepare("SELECT * FROM video_clips WHERE id = ?").get(input.clipId) as ClipRow | undefined;
    if (!row) throw new MangaError("NOT_FOUND", "video clip missing");

    const nextIn = input.inMs ?? row.in_ms;
    const nextOut = input.outMs ?? row.out_ms;
    if (input.inMs !== undefined || input.outMs !== undefined) {
      const durationMs = row.source_duration_ms
        ?? virtualCoordsForResource(this.store, { resourceId: row.resource_id, resourceRevisionId: row.resource_revision_id }).sourceDurationMs;
      this.assertRange(nextIn, nextOut, durationMs);
    }

    const nextTitle = input.title !== undefined ? input.title.trim().slice(0, CLIP_TITLE_MAX) : row.title;
    const nextNote = input.note !== undefined ? input.note.trim().slice(0, CLIP_NOTE_MAX) : row.note;
    const prevTags = parseTagsJson(row.tags_json);
    const nextTags = input.tags !== undefined ? normalizeTags(input.tags) : prevTags;
    const added = input.tags !== undefined ? addedTagsOf(prevTags, nextTags) : [];
    const now = new Date().toISOString();
    const recentMut = added.length ? recentTagsMutation(this.store, added, now) : null;

    this.store.commit({
      mutations: [
        {
          sql: "UPDATE video_clips SET in_ms = ?, out_ms = ?, title = ?, note = ?, tags_json = ?, updated_at = ? WHERE id = ?",
          params: [nextIn, nextOut, nextTitle, nextNote, JSON.stringify(nextTags), now, row.id],
        },
        ...(recentMut ? [recentMut] : []),
      ],
      events: [{ type: "clip.updated", payload: { clipId: row.id, resourceId: row.resource_id, workId: row.work_id } }],
    });
    const notice: ClipChangedNotice = { clipId: row.id, resourceId: row.resource_id, workId: row.work_id, action: "updated" };
    this.notify("clip.changed", notice);
    return this.get(row.id)!;
  }

  setTags(clipId: string, rawTags: readonly string[]): VideoClipView {
    const row = this.sqlite.prepare("SELECT id, resource_id, work_id, tags_json FROM video_clips WHERE id = ?").get(clipId) as
      { id: string; resource_id: string; work_id: string | null; tags_json?: string } | undefined;
    if (!row) throw new MangaError("NOT_FOUND", "video clip missing");

    const prev = parseTagsJson(row.tags_json);
    const tags = normalizeTags(rawTags);
    const added = addedTagsOf(prev, tags);
    const now = new Date().toISOString();
    const recentMut = added.length ? recentTagsMutation(this.store, added, now) : null;

    this.store.commit({
      mutations: [
        { sql: "UPDATE video_clips SET tags_json = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(tags), now, clipId] },
        ...(recentMut ? [recentMut] : []),
      ],
      events: [{ type: "clip.tagged", payload: { clipId, resourceId: row.resource_id, workId: row.work_id, tags } }],
    });
    const notice: ClipChangedNotice = { clipId, resourceId: row.resource_id, workId: row.work_id, action: "tagged" };
    this.notify("clip.changed", notice);
    return this.get(clipId)!;
  }

  delete(clipId: string): ClipDeleteResult {
    const row = this.sqlite.prepare("SELECT id, resource_id, work_id FROM video_clips WHERE id = ?").get(clipId) as
      { id: string; resource_id: string; work_id: string | null } | undefined;
    if (!row) return { deleted: false, clipId };

    this.store.commit({
      mutations: [{ sql: "DELETE FROM video_clips WHERE id = ?", params: [clipId] }],
      events: [{ type: "clip.deleted", payload: { clipId, resourceId: row.resource_id, workId: row.work_id } }],
    });
    const notice: ClipChangedNotice = { clipId, resourceId: row.resource_id, workId: row.work_id, action: "deleted" };
    this.notify("clip.changed", notice);
    return { deleted: true, clipId };
  }

  get(clipId: string): VideoClipView | null {
    const row = this.sqlite.prepare("SELECT * FROM video_clips WHERE id = ?").get(clipId) as ClipRow | undefined;
    return row ? this.viewOf(row) : null;
  }

  list(input: VideoClipListInput = {}): ClipListResult {
    const rows = this.sqlite.prepare("SELECT * FROM video_clips ORDER BY created_at DESC, id DESC").all() as ClipRow[];
    const workFamily = input.workId ? new Set(resolveWorkFamily(this.store, input.workId)) : null;
    const unitSpec = input.matchLogicalUnit && input.resourceId
      ? buildUnitFilterSpec(
        this.store,
        input.workId ? { kind: "work", id: input.workId } : { kind: "resource", id: input.resourceId },
        { mode: "unit", resourceId: input.resourceId, ...(input.workId ? { workId: input.workId } : {}) },
      )
      : null;

    let projectWorks: Set<string> | null = null;
    let projectResources: Set<string> | null = null;
    let projectClips: Set<string> | null = null;
    if (input.projectId) {
      projectWorks = new Set<string>();
      projectResources = new Set<string>();
      projectClips = new Set<string>();
      const mats = this.sqlite.prepare("SELECT kind, target_id FROM project_materials WHERE project_id = ?").all(input.projectId) as Array<{ kind: string; target_id: string }>;
      for (const mat of mats) {
        if (mat.kind === "work") {
          for (const id of resolveWorkFamily(this.store, mat.target_id)) projectWorks.add(id);
        } else if (mat.kind === "resource") {
          projectResources.add(mat.target_id);
        } else if (mat.kind === "clip") {
          projectClips.add(mat.target_id);
        }
      }
      if (projectWorks.size > 0) {
        const ids = [...projectWorks];
        const marks = ids.map(() => "?").join(",");
        for (const row of this.sqlite.prepare(`SELECT id FROM resources WHERE work_id IN (${marks})`).all(...ids) as Array<{ id: string }>) {
          projectResources.add(row.id);
        }
      }
    }

    const tag = input.tag?.trim() || "";
    const q = input.q?.trim() || "";
    const matched: VideoClipView[] = [];
    for (const row of rows) {
      if (input.resourceId && !unitSpec && row.resource_id !== input.resourceId) continue;
      const view = this.viewOf(row);
      if (unitSpec) {
        const resFallback = !row.unit_kind && row.unit_number === null && !row.unit_label
          ? virtualCoordsForResource(this.store, { resourceId: row.resource_id })
          : null;
        const coords = {
          resourceId: row.resource_id,
          workId: view.workId,
          unitKind: row.unit_kind ?? resFallback?.unitKind ?? null,
          unitType: row.unit_type ?? resFallback?.unitType ?? null,
          unitNumber: row.unit_number ?? resFallback?.unitNumber ?? null,
          unitLabel: row.unit_label ?? resFallback?.unitLabel ?? null,
        };
        if (!coordsMatchUnit(coords, unitSpec)) continue;
      } else if (workFamily && (!view.workId || !workFamily.has(view.workId))) {
        continue;
      }
      if (projectWorks && projectResources && projectClips) {
        const inProject = projectClips.has(view.id)
          || (view.workId !== null && projectWorks.has(view.workId))
          || projectResources.has(view.resourceId);
        if (!inProject) continue;
      }
      if (tag && !view.tags.includes(tag)) continue;
      if (q && !matchesClipQuery(view, q)) continue;
      matched.push(view);
    }

    const limit = Math.max(1, Math.min(200, input.limit ?? 50));
    return { items: matched.slice(0, limit), total: matched.length };
  }

  /** Lists all clips of a resource without tag/q pre-filtering or limit truncation (for spoiler-first Agent filtering). */
  listForResource(resourceId: string, workId?: string): VideoClipView[] {
    const rows = this.sqlite.prepare(
      "SELECT * FROM video_clips WHERE resource_id = ? ORDER BY created_at DESC, id DESC",
    ).all(resourceId) as ClipRow[];
    const family = workId ? new Set(resolveWorkFamily(this.store, workId)) : null;
    const views = rows.map((row) => this.viewOf(row));
    return family ? views.filter((view) => view.workId !== null && family.has(view.workId)) : views;
  }
}
