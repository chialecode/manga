import type Database from "better-sqlite3";

type SqliteDb = InstanceType<typeof Database>;

export type VirtualEntryBackfill = {
  backfilledAnchors: number;
  backfilledBookmarks: number;
  backfilledScreenshots: number;
  backfilledCaptureEvents: number;
  backfilledRoughCutClips: number;
};

export type VirtualEntryMigration = VirtualEntryBackfill & {
  deletedEmptyBoundSessions: number;
  convertedBoundSessions: number;
  seededSessionRefs: number;
};

type ColumnDef = readonly [name: string, ddl: string];

const V18_TABLE_COLUMNS: ReadonlyArray<readonly [table: string, columns: readonly ColumnDef[]]> = [
  ["anchors", [
    ["work_id", "TEXT"],
    ["unit_kind", "TEXT"],
    ["unit_type", "TEXT"],
    ["unit_number", "REAL"],
    ["unit_label", "TEXT"],
    ["source_duration_ms", "INTEGER"],
    ["source_page_index", "INTEGER"],
    ["source_page_count", "INTEGER"],
    ["source_page_hash", "TEXT"],
  ]],
  ["bookmarks", [
    ["work_id", "TEXT"],
    ["unit_kind", "TEXT"],
    ["unit_type", "TEXT"],
    ["unit_number", "REAL"],
    ["unit_label", "TEXT"],
    ["source_duration_ms", "INTEGER"],
    ["source_page_index", "INTEGER"],
    ["source_page_count", "INTEGER"],
  ]],
  ["screenshots", [
    ["unit_kind", "TEXT"],
    ["unit_type", "TEXT"],
    ["unit_number", "REAL"],
    ["unit_label", "TEXT"],
    ["source_duration_ms", "INTEGER"],
    ["source_page_index", "INTEGER"],
    ["source_page_count", "INTEGER"],
    ["source_page_hash", "TEXT"],
  ]],
  ["capture_events", [
    ["work_id", "TEXT"],
    ["unit_kind", "TEXT"],
    ["unit_type", "TEXT"],
    ["unit_number", "REAL"],
    ["unit_label", "TEXT"],
    ["source_duration_ms", "INTEGER"],
  ]],
  ["rough_cut_clips", [
    ["work_id", "TEXT"],
    ["unit_kind", "TEXT"],
    ["unit_type", "TEXT"],
    ["unit_number", "REAL"],
    ["unit_label", "TEXT"],
    ["source_duration_ms", "INTEGER"],
  ]],
];

/** Idempotently ensures all Schema v18 virtual-coordinate columns exist on the 5 target tables. */
export function ensureV18Columns(sqlite: SqliteDb): void {
  for (const [table, columns] of V18_TABLE_COLUMNS) {
    const existing = new Set(
      (sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((col) => col.name),
    );
    for (const [name, ddl] of columns) {
      if (!existing.has(name)) {
        sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
      }
    }
  }
}

type ResourceUnitInfo = {
  workId: string | null;
  kind: string;
  unitKind: "ordinal" | "sole" | null;
  unitType: string | null;
  unitNumber: number | null;
  unitLabel: string | null;
};

type ComicPageMeta = {
  index: number;
  count: number;
  hash: string | null;
};

type ComicRevisionCacheEntry = {
  count: number;
  byId: Map<string, { index: number; hash: string | null }>;
};

function createBackfillHelpers(sqlite: SqliteDb) {
  const workCounts = new Map<string, number>();
  for (const row of sqlite.prepare("SELECT work_id, COUNT(*) AS n FROM resources WHERE work_id IS NOT NULL GROUP BY work_id").all() as Array<{ work_id: string; n: number }>) {
    workCounts.set(row.work_id, row.n);
  }
  const resourceMap = new Map<string, ResourceUnitInfo>();
  for (const row of sqlite.prepare("SELECT id, work_id, kind, ordinal_type, ordinal_number, ordinal_label FROM resources").all() as Array<{
    id: string;
    work_id: string | null;
    kind: string;
    ordinal_type: string | null;
    ordinal_number: number | null;
    ordinal_label: string | null;
  }>) {
    const hasOrdinal = Boolean(row.ordinal_type || row.ordinal_number !== null || (row.ordinal_label && row.ordinal_label.trim().length > 0));
    let unitKind: "ordinal" | "sole" | null = null;
    if (hasOrdinal) unitKind = "ordinal";
    else if (row.work_id && workCounts.get(row.work_id) === 1) unitKind = "sole";
    resourceMap.set(row.id, {
      workId: row.work_id ?? null,
      kind: row.kind,
      unitKind,
      unitType: hasOrdinal ? (row.ordinal_type ?? null) : null,
      unitNumber: hasOrdinal && typeof row.ordinal_number === "number" && Number.isFinite(row.ordinal_number) ? row.ordinal_number : null,
      unitLabel: hasOrdinal ? (row.ordinal_label ?? null) : null,
    });
  }

  const probeDurationStmt = sqlite.prepare("SELECT probe_json FROM media_probes WHERE resource_revision_id = ?");
  const revisionStmt = sqlite.prepare("SELECT layout_json, payload_json FROM resource_revisions WHERE id = ?");
  const durationCache = new Map<string, number | null>();
  const comicCache = new Map<string, ComicRevisionCacheEntry | null>();

  const durationForRevision = (revisionId: string | null): number | null => {
    if (!revisionId) return null;
    if (durationCache.has(revisionId)) return durationCache.get(revisionId)!;
    let duration: number | null = null;
    const probe = probeDurationStmt.get(revisionId) as { probe_json: string } | undefined;
    if (probe) {
      try {
        const parsed = JSON.parse(probe.probe_json) as { durationMs?: unknown };
        if (typeof parsed.durationMs === "number" && Number.isFinite(parsed.durationMs) && parsed.durationMs >= 0) {
          duration = Math.round(parsed.durationMs);
        }
      } catch { /* ignore malformed json */ }
    }
    if (duration === null) {
      const rev = revisionStmt.get(revisionId) as { layout_json: string | null; payload_json: string } | undefined;
      if (rev?.layout_json) {
        try {
          const layout = JSON.parse(rev.layout_json) as { unit?: string; total?: unknown };
          if (layout.unit === "ms" && typeof layout.total === "number" && Number.isFinite(layout.total) && layout.total >= 0) {
            duration = Math.round(layout.total);
          }
        } catch { /* ignore */ }
      }
      if (duration === null && rev?.payload_json) {
        try {
          const payload = JSON.parse(rev.payload_json) as { video?: { durationMs?: unknown } };
          if (typeof payload.video?.durationMs === "number" && Number.isFinite(payload.video.durationMs) && payload.video.durationMs >= 0) {
            duration = Math.round(payload.video.durationMs);
          }
        } catch { /* ignore */ }
      }
    }
    durationCache.set(revisionId, duration);
    return duration;
  };

  const comicMetaForRevision = (revisionId: string | null): ComicRevisionCacheEntry | null => {
    if (!revisionId) return null;
    if (comicCache.has(revisionId)) return comicCache.get(revisionId)!;
    const rev = revisionStmt.get(revisionId) as { layout_json: string | null; payload_json: string } | undefined;
    if (!rev) {
      comicCache.set(revisionId, null);
      return null;
    }
    let entry: ComicRevisionCacheEntry | null = null;
    try {
      const payload = JSON.parse(rev.payload_json) as { comic?: { pages?: Array<{ id?: string; hash?: string }> } };
      if (Array.isArray(payload.comic?.pages) && payload.comic.pages.length > 0) {
        const byId = new Map<string, { index: number; hash: string | null }>();
        payload.comic.pages.forEach((page, idx) => {
          if (typeof page.id === "string" && page.id.length > 0) {
            byId.set(page.id, { index: idx, hash: typeof page.hash === "string" && page.hash.length > 0 ? page.hash : null });
          }
        });
        entry = { count: payload.comic.pages.length, byId };
      }
    } catch { /* ignore */ }
    if (!entry && rev.layout_json) {
      try {
        const layout = JSON.parse(rev.layout_json) as { unit?: string; total?: number; pages?: string[] };
        if (layout.unit === "pages" && Array.isArray(layout.pages) && layout.pages.length > 0) {
          const byId = new Map<string, { index: number; hash: string | null }>();
          layout.pages.forEach((pageId, idx) => {
            if (typeof pageId === "string" && pageId.length > 0) byId.set(pageId, { index: idx, hash: null });
          });
          entry = { count: typeof layout.total === "number" ? layout.total : layout.pages.length, byId };
        }
      } catch { /* ignore */ }
    }
    comicCache.set(revisionId, entry);
    return entry;
  };

  const pageMetaFor = (revisionId: string | null, pageId: string | null): ComicPageMeta | null => {
    if (!revisionId || !pageId) return null;
    const comic = comicMetaForRevision(revisionId);
    if (!comic) return null;
    const hit = comic.byId.get(pageId);
    if (!hit) return null;
    return { index: hit.index, count: comic.count, hash: hit.hash };
  };

  const parseLocatorMeta = (revisionId: string | null, locatorJson: string | null): { durationMs: number | null; page: ComicPageMeta | null } => {
    if (!locatorJson) return { durationMs: null, page: null };
    try {
      const locator = JSON.parse(locatorJson) as { kind?: string; pageId?: string };
      if (locator.kind === "temporal") {
        return { durationMs: durationForRevision(revisionId), page: null };
      }
      if (locator.kind === "image" && typeof locator.pageId === "string") {
        return { durationMs: null, page: pageMetaFor(revisionId, locator.pageId) };
      }
    } catch { /* ignore */ }
    return { durationMs: null, page: null };
  };

  return { resourceMap, durationForRevision, pageMetaFor, parseLocatorMeta };
}

const needsFill = (pairs: ReadonlyArray<readonly [existing: unknown, derived: unknown]>): boolean =>
  pairs.some(([existing, derived]) => existing === null && derived !== null);

/**
 * Idempotently fills any NULL virtual-coordinate columns on anchors, bookmarks, screenshots, capture_events,
 * and rough_cut_clips from `resources`, `resource_revisions`, and `media_probes`.
 * Reused by both Schema v18 migration and legacy library/project package imports.
 */
export function backfillV18VirtualColumns(sqlite: SqliteDb): VirtualEntryBackfill {
  const result: VirtualEntryBackfill = {
    backfilledAnchors: 0,
    backfilledBookmarks: 0,
    backfilledScreenshots: 0,
    backfilledCaptureEvents: 0,
    backfilledRoughCutClips: 0,
  };
  const { resourceMap, durationForRevision, pageMetaFor, parseLocatorMeta } = createBackfillHelpers(sqlite);

  // 1. anchors
  const anchorUpdate = sqlite.prepare(`
    UPDATE anchors SET
      work_id = COALESCE(work_id, ?),
      unit_kind = COALESCE(unit_kind, ?),
      unit_type = COALESCE(unit_type, ?),
      unit_number = COALESCE(unit_number, ?),
      unit_label = COALESCE(unit_label, ?),
      source_duration_ms = COALESCE(source_duration_ms, ?),
      source_page_index = COALESCE(source_page_index, ?),
      source_page_count = COALESCE(source_page_count, ?),
      source_page_hash = COALESCE(source_page_hash, ?)
    WHERE id = ?
  `);
  for (const row of sqlite.prepare(
    "SELECT id, resource_id, resource_revision_id, locator_json, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms, source_page_index, source_page_count, source_page_hash FROM anchors",
  ).all() as Array<{
    id: string;
    resource_id: string;
    resource_revision_id: string;
    locator_json: string;
    work_id: string | null;
    unit_kind: string | null;
    unit_type: string | null;
    unit_number: number | null;
    unit_label: string | null;
    source_duration_ms: number | null;
    source_page_index: number | null;
    source_page_count: number | null;
    source_page_hash: string | null;
  }>) {
    const unit = resourceMap.get(row.resource_id);
    const loc = parseLocatorMeta(row.resource_revision_id, row.locator_json);
    const duration = loc.durationMs ?? (unit?.kind === "video" ? durationForRevision(row.resource_revision_id) : null);
    const workId = unit?.workId ?? null;
    const unitKind = unit?.unitKind ?? null;
    const unitType = unit?.unitType ?? null;
    const unitNumber = unit?.unitNumber ?? null;
    const unitLabel = unit?.unitLabel ?? null;
    const pageIndex = loc.page?.index ?? null;
    const pageCount = loc.page?.count ?? null;
    const pageHash = loc.page?.hash ?? null;
    if (!needsFill([
      [row.work_id, workId],
      [row.unit_kind, unitKind],
      [row.unit_type, unitType],
      [row.unit_number, unitNumber],
      [row.unit_label, unitLabel],
      [row.source_duration_ms, duration],
      [row.source_page_index, pageIndex],
      [row.source_page_count, pageCount],
      [row.source_page_hash, pageHash],
    ])) continue;
    anchorUpdate.run(workId, unitKind, unitType, unitNumber, unitLabel, duration, pageIndex, pageCount, pageHash, row.id);
    result.backfilledAnchors += 1;
  }

  // 2. bookmarks
  const bookmarkUpdate = sqlite.prepare(`
    UPDATE bookmarks SET
      work_id = COALESCE(work_id, ?),
      unit_kind = COALESCE(unit_kind, ?),
      unit_type = COALESCE(unit_type, ?),
      unit_number = COALESCE(unit_number, ?),
      unit_label = COALESCE(unit_label, ?),
      source_duration_ms = COALESCE(source_duration_ms, ?),
      source_page_index = COALESCE(source_page_index, ?),
      source_page_count = COALESCE(source_page_count, ?)
    WHERE id = ?
  `);
  for (const row of sqlite.prepare(
    "SELECT id, resource_id, resource_revision_id, locator_json, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms, source_page_index, source_page_count FROM bookmarks",
  ).all() as Array<{
    id: string;
    resource_id: string;
    resource_revision_id: string;
    locator_json: string;
    work_id: string | null;
    unit_kind: string | null;
    unit_type: string | null;
    unit_number: number | null;
    unit_label: string | null;
    source_duration_ms: number | null;
    source_page_index: number | null;
    source_page_count: number | null;
  }>) {
    const unit = resourceMap.get(row.resource_id);
    const loc = parseLocatorMeta(row.resource_revision_id, row.locator_json);
    const duration = loc.durationMs ?? (unit?.kind === "video" ? durationForRevision(row.resource_revision_id) : null);
    const workId = unit?.workId ?? null;
    const unitKind = unit?.unitKind ?? null;
    const unitType = unit?.unitType ?? null;
    const unitNumber = unit?.unitNumber ?? null;
    const unitLabel = unit?.unitLabel ?? null;
    const pageIndex = loc.page?.index ?? null;
    const pageCount = loc.page?.count ?? null;
    if (!needsFill([
      [row.work_id, workId],
      [row.unit_kind, unitKind],
      [row.unit_type, unitType],
      [row.unit_number, unitNumber],
      [row.unit_label, unitLabel],
      [row.source_duration_ms, duration],
      [row.source_page_index, pageIndex],
      [row.source_page_count, pageCount],
    ])) continue;
    bookmarkUpdate.run(workId, unitKind, unitType, unitNumber, unitLabel, duration, pageIndex, pageCount, row.id);
    result.backfilledBookmarks += 1;
  }

  // 3. screenshots (already has work_id)
  const screenshotUpdate = sqlite.prepare(`
    UPDATE screenshots SET
      work_id = COALESCE(work_id, ?),
      unit_kind = COALESCE(unit_kind, ?),
      unit_type = COALESCE(unit_type, ?),
      unit_number = COALESCE(unit_number, ?),
      unit_label = COALESCE(unit_label, ?),
      source_duration_ms = COALESCE(source_duration_ms, ?),
      source_page_index = COALESCE(source_page_index, ?),
      source_page_count = COALESCE(source_page_count, ?),
      source_page_hash = COALESCE(source_page_hash, ?)
    WHERE id = ?
  `);
  for (const row of sqlite.prepare(
    "SELECT id, resource_id, resource_revision_id, media_kind, page_id, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms, source_page_index, source_page_count, source_page_hash FROM screenshots",
  ).all() as Array<{
    id: string;
    resource_id: string;
    resource_revision_id: string;
    media_kind: string;
    page_id: string | null;
    work_id: string | null;
    unit_kind: string | null;
    unit_type: string | null;
    unit_number: number | null;
    unit_label: string | null;
    source_duration_ms: number | null;
    source_page_index: number | null;
    source_page_count: number | null;
    source_page_hash: string | null;
  }>) {
    const unit = resourceMap.get(row.resource_id);
    const duration = row.media_kind === "video" ? durationForRevision(row.resource_revision_id) : null;
    const page = row.page_id ? pageMetaFor(row.resource_revision_id, row.page_id) : null;
    const workId = unit?.workId ?? null;
    const unitKind = unit?.unitKind ?? null;
    const unitType = unit?.unitType ?? null;
    const unitNumber = unit?.unitNumber ?? null;
    const unitLabel = unit?.unitLabel ?? null;
    const pageIndex = page?.index ?? null;
    const pageCount = page?.count ?? null;
    const pageHash = page?.hash ?? null;
    if (!needsFill([
      [row.work_id, workId],
      [row.unit_kind, unitKind],
      [row.unit_type, unitType],
      [row.unit_number, unitNumber],
      [row.unit_label, unitLabel],
      [row.source_duration_ms, duration],
      [row.source_page_index, pageIndex],
      [row.source_page_count, pageCount],
      [row.source_page_hash, pageHash],
    ])) continue;
    screenshotUpdate.run(workId, unitKind, unitType, unitNumber, unitLabel, duration, pageIndex, pageCount, pageHash, row.id);
    result.backfilledScreenshots += 1;
  }

  // 4. capture_events
  const sessionWorkMap = new Map<string, string | null>(
    (sqlite.prepare("SELECT id, work_id FROM capture_sessions").all() as Array<{ id: string; work_id: string | null }>).map((row) => [row.id, row.work_id ?? null]),
  );
  const captureEventUpdate = sqlite.prepare(`
    UPDATE capture_events SET
      work_id = COALESCE(work_id, ?),
      unit_kind = COALESCE(unit_kind, ?),
      unit_type = COALESCE(unit_type, ?),
      unit_number = COALESCE(unit_number, ?),
      unit_label = COALESCE(unit_label, ?),
      source_duration_ms = COALESCE(source_duration_ms, ?)
    WHERE id = ?
  `);
  for (const row of sqlite.prepare(
    "SELECT id, session_id, resource_id, resource_revision_id, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms FROM capture_events",
  ).all() as Array<{
    id: number;
    session_id: string;
    resource_id: string | null;
    resource_revision_id: string | null;
    work_id: string | null;
    unit_kind: string | null;
    unit_type: string | null;
    unit_number: number | null;
    unit_label: string | null;
    source_duration_ms: number | null;
  }>) {
    const unit = row.resource_id ? resourceMap.get(row.resource_id) : undefined;
    const workId = unit?.workId ?? sessionWorkMap.get(row.session_id) ?? null;
    const duration = unit?.kind === "video" || row.resource_revision_id ? durationForRevision(row.resource_revision_id) : null;
    const unitKind = unit?.unitKind ?? null;
    const unitType = unit?.unitType ?? null;
    const unitNumber = unit?.unitNumber ?? null;
    const unitLabel = unit?.unitLabel ?? null;
    if (!needsFill([
      [row.work_id, workId],
      [row.unit_kind, unitKind],
      [row.unit_type, unitType],
      [row.unit_number, unitNumber],
      [row.unit_label, unitLabel],
      [row.source_duration_ms, duration],
    ])) continue;
    captureEventUpdate.run(workId, unitKind, unitType, unitNumber, unitLabel, duration, row.id);
    result.backfilledCaptureEvents += 1;
  }

  // 5. rough_cut_clips
  const clipUpdate = sqlite.prepare(`
    UPDATE rough_cut_clips SET
      work_id = COALESCE(work_id, ?),
      unit_kind = COALESCE(unit_kind, ?),
      unit_type = COALESCE(unit_type, ?),
      unit_number = COALESCE(unit_number, ?),
      unit_label = COALESCE(unit_label, ?),
      source_duration_ms = COALESCE(source_duration_ms, ?)
    WHERE id = ?
  `);
  for (const row of sqlite.prepare(
    "SELECT id, resource_id, resource_revision_id, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms FROM rough_cut_clips",
  ).all() as Array<{
    id: string;
    resource_id: string;
    resource_revision_id: string;
    work_id: string | null;
    unit_kind: string | null;
    unit_type: string | null;
    unit_number: number | null;
    unit_label: string | null;
    source_duration_ms: number | null;
  }>) {
    const unit = resourceMap.get(row.resource_id);
    const duration = durationForRevision(row.resource_revision_id);
    const workId = unit?.workId ?? null;
    const unitKind = unit?.unitKind ?? null;
    const unitType = unit?.unitType ?? null;
    const unitNumber = unit?.unitNumber ?? null;
    const unitLabel = unit?.unitLabel ?? null;
    if (!needsFill([
      [row.work_id, workId],
      [row.unit_kind, unitKind],
      [row.unit_type, unitType],
      [row.unit_number, unitNumber],
      [row.unit_label, unitLabel],
      [row.source_duration_ms, duration],
    ])) continue;
    clipUpdate.run(workId, unitKind, unitType, unitNumber, unitLabel, duration, row.id);
    result.backfilledRoughCutClips += 1;
  }

  return result;
}

/**
 * Schema v18 migration:
 * 1. Backfills virtual coordinate columns on anchors, bookmarks, screenshots, capture_events, rough_cut_clips.
 * 2. Cleans 0-run legacy bound sessions (`kind IN ('resource','work','note')`) and converts non-empty legacy bound
 *    sessions into canonical scopes (`project`, `work`, `resource`, or `shared`) while seeding `agent_session_refs`.
 *
 * Runs inside the migration transaction after `ensureV18Columns` and `V18_TABLES_SQL`.
 * Safe to retry on interruption (every update uses COALESCE or deterministic INSERT OR IGNORE).
 */
export function migrateV18(sqlite: SqliteDb, convertLegacySessions: boolean): VirtualEntryMigration {
  const backfill = backfillV18VirtualColumns(sqlite);
  const result: VirtualEntryMigration = {
    ...backfill,
    deletedEmptyBoundSessions: 0,
    convertedBoundSessions: 0,
    seededSessionRefs: 0,
  };

  if (convertLegacySessions) {
    const { resourceMap } = createBackfillHelpers(sqlite);
    const projectIds = new Set(
      (sqlite.prepare("SELECT id FROM projects").all() as Array<{ id: string }>).map((row) => row.id),
    );
    const runCountStmt = sqlite.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE session_id = ?");
    const noteWorkStmt = sqlite.prepare("SELECT work_id, json_extract(scope_json, '$.resourceId') AS scope_resource_id FROM content_objects WHERE id = ?");
    const deleteProposalsStmt = sqlite.prepare("DELETE FROM agent_proposals WHERE session_id = ?");
    const deleteSessionStmt = sqlite.prepare("DELETE FROM agent_sessions WHERE id = ?");
    const updateSessionStmt = sqlite.prepare("UPDATE agent_sessions SET kind = ?, target_id = ?, project_id = ? WHERE id = ?");
    const insertRefStmt = sqlite.prepare(`
      INSERT OR IGNORE INTO agent_session_refs(id, session_id, kind, target_id, work_id, unit_kind, ordinal_type, ordinal_number, ordinal_label, added_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const legacyBound = sqlite.prepare("SELECT id, title, kind, target_id, project_id, created_at, updated_at FROM agent_sessions WHERE kind IN ('resource', 'work', 'note')").all() as Array<{
      id: string;
      title: string;
      kind: "resource" | "work" | "note";
      target_id: string | null;
      project_id: string | null;
      created_at: string;
      updated_at: string;
    }>;

    for (const row of legacyBound) {
      const runs = (runCountStmt.get(row.id) as { n: number }).n;
      if (runs === 0) {
        deleteProposalsStmt.run(row.id);
        deleteSessionStmt.run(row.id);
        result.deletedEmptyBoundSessions += 1;
        continue;
      }

      const resInfo = row.kind === "resource" && row.target_id ? resourceMap.get(row.target_id) : undefined;
      let resolvedWorkId: string | null = null;
      if (row.kind === "work") {
        resolvedWorkId = row.target_id;
      } else if (row.kind === "resource") {
        resolvedWorkId = resInfo?.workId ?? null;
      } else if (row.kind === "note" && row.target_id) {
        const note = noteWorkStmt.get(row.target_id) as { work_id: string | null; scope_resource_id: string | null } | undefined;
        resolvedWorkId = note?.work_id ?? (note?.scope_resource_id ? (resourceMap.get(note.scope_resource_id)?.workId ?? null) : null);
      }

      let newKind: "project" | "work" | "resource" | "shared";
      let newTargetId: string | null;
      let newProjectId: string | null;

      if (row.project_id && projectIds.has(row.project_id)) {
        newKind = "project";
        newTargetId = row.project_id;
        newProjectId = row.project_id;
      } else if (resolvedWorkId) {
        newKind = "work";
        newTargetId = resolvedWorkId;
        newProjectId = null;
      } else if (row.kind === "resource" && row.target_id) {
        newKind = "resource";
        newTargetId = row.target_id;
        newProjectId = null;
      } else {
        newKind = "shared";
        newTargetId = null;
        newProjectId = null;
      }

      updateSessionStmt.run(newKind, newTargetId, newProjectId, row.id);
      result.convertedBoundSessions += 1;

      if (row.target_id) {
        const refId = `ref_mig_${row.id}`;
        let info: { changes: number };
        if (row.kind === "resource") {
          if (resInfo?.workId) {
            info = insertRefStmt.run(
              refId,
              row.id,
              "unit",
              row.target_id,
              resInfo.workId,
              resInfo.unitKind,
              resInfo.unitType,
              resInfo.unitNumber,
              resInfo.unitLabel,
              row.created_at,
            );
          } else {
            info = insertRefStmt.run(refId, row.id, "resource", row.target_id, null, null, null, null, null, row.created_at);
          }
        } else if (row.kind === "work") {
          info = insertRefStmt.run(refId, row.id, "work", row.target_id, row.target_id, null, null, null, null, row.created_at);
        } else {
          info = insertRefStmt.run(refId, row.id, "note", row.target_id, resolvedWorkId, null, null, null, null, row.created_at);
        }
        if (info.changes > 0) result.seededSessionRefs += 1;
      }
    }
  }

  return result;
}
