import type Database from "better-sqlite3";

type SqliteDb = InstanceType<typeof Database>;

export type OwnershipMigration = {
  convertedProjectSessions: number;
  convertedNoteSessions: number;
  annotatedSessionTitles: number;
  seededSessionRefs: number;
  clearedCurrentPointers: number;
};

type ResourceUnitInfo = {
  workId: string | null;
  title: string;
  unitKind: "ordinal" | "sole" | null;
  unitType: string | null;
  unitNumber: number | null;
  unitLabel: string | null;
};

/**
 * Schema v19 migration (A-152, A-157):
 * Unifies conversation ownership inside projects so a project's conversations belong to the whole project
 * rather than being split per work, resource, or note:
 * 1. Converts any project-scoped session (`project_id IS NOT NULL`) with `kind IN ('work', 'note', 'resource')`
 *    into `kind = 'project'`, `target_id = project_id`, preserving all runs/messages/tool events/proposals/model choices,
 *    idempotently annotating the title with the original work/note/resource name (`（原：…）`) when not already present,
 *    and seeding an idempotent `agent_session_refs` row for the original target.
 * 2. Converts any stray outside-project `kind = 'note'` session (or session referencing a deleted project) into
 *    its canonical `work` / `resource` / `shared` scope with `project_id = NULL` and seeds `agent_session_refs`.
 * 3. Clears any stale `schema_meta` `conversation.current.%` pointer pointing to a migrated session under its old scope.
 *
 * Runs inside `DrizzleStore`'s single migration transaction and is safe to retry after interruption.
 */
export function migrateV19(sqlite: SqliteDb): OwnershipMigration {
  const result: OwnershipMigration = {
    convertedProjectSessions: 0,
    convertedNoteSessions: 0,
    annotatedSessionTitles: 0,
    seededSessionRefs: 0,
    clearedCurrentPointers: 0,
  };

  const candidates = sqlite.prepare(
    `SELECT id, title, kind, target_id, project_id, created_at
     FROM agent_sessions
     WHERE (project_id IS NOT NULL AND kind IN ('work', 'note', 'resource'))
        OR kind = 'note'`,
  ).all() as Array<{
    id: string;
    title: string;
    kind: "work" | "note" | "resource";
    target_id: string | null;
    project_id: string | null;
    created_at: string;
  }>;

  if (candidates.length === 0) return result;

  const projectIds = new Set(
    (sqlite.prepare("SELECT id FROM projects").all() as Array<{ id: string }>).map((row) => row.id),
  );
  const workCounts = new Map<string, number>();
  for (const row of sqlite.prepare("SELECT work_id, COUNT(*) AS n FROM resources WHERE work_id IS NOT NULL GROUP BY work_id").all() as Array<{ work_id: string; n: number }>) {
    workCounts.set(row.work_id, row.n);
  }
  const resourceMap = new Map<string, ResourceUnitInfo>();
  for (const row of sqlite.prepare("SELECT id, work_id, title, ordinal_type, ordinal_number, ordinal_label FROM resources").all() as Array<{
    id: string;
    work_id: string | null;
    title: string;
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
      title: row.title,
      unitKind,
      unitType: hasOrdinal ? (row.ordinal_type ?? null) : null,
      unitNumber: hasOrdinal && typeof row.ordinal_number === "number" && Number.isFinite(row.ordinal_number) ? row.ordinal_number : null,
      unitLabel: hasOrdinal ? (row.ordinal_label ?? null) : null,
    });
  }

  const workTitleStmt = sqlite.prepare("SELECT title FROM works WHERE id = ?");
  const removedWorkTitleStmt = sqlite.prepare("SELECT title FROM removed_works WHERE id = ?");
  const noteStmt = sqlite.prepare(
    `SELECT title, work_id,
            CASE WHEN json_valid(scope_json) THEN json_extract(scope_json, '$.resourceId') END AS scope_resource_id
     FROM content_objects
     WHERE id = ?`,
  );
  const noteAnchorStmt = sqlite.prepare(
    `SELECT a.work_id AS work_id, a.resource_id AS resource_id
     FROM refs f JOIN anchors a ON a.id = f.to_id
     WHERE f.from_object_id = ? AND f.to_kind = 'anchor'
     ORDER BY f.rowid LIMIT 1`,
  );
  const updateSessionStmt = sqlite.prepare("UPDATE agent_sessions SET kind = ?, target_id = ?, project_id = ?, title = ? WHERE id = ?");
  const refExistsStmt = sqlite.prepare("SELECT 1 FROM agent_session_refs WHERE session_id = ? AND kind = ? AND target_id = ? LIMIT 1");
  const insertRefStmt = sqlite.prepare(`
    INSERT OR IGNORE INTO agent_session_refs(id, session_id, kind, target_id, work_id, unit_kind, ordinal_type, ordinal_number, ordinal_label, added_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const pointerStmt = sqlite.prepare("SELECT key FROM schema_meta WHERE key LIKE 'conversation.current.%' AND value = ?");
  const clearPointerStmt = sqlite.prepare("UPDATE schema_meta SET value = '' WHERE key = ?");

  const lookupWorkTitle = (workId: string | null): string | null => {
    if (!workId) return null;
    const live = workTitleStmt.get(workId) as { title: string } | undefined;
    if (live?.title?.trim()) return live.title.trim();
    const removed = removedWorkTitleStmt.get(workId) as { title: string } | undefined;
    return removed?.title?.trim() || null;
  };

  for (const row of candidates) {
    const resInfo = row.kind === "resource" && row.target_id ? resourceMap.get(row.target_id) : undefined;
    let resolvedWorkId: string | null = null;
    let originTitle: string | null = null;

    if (row.kind === "work") {
      resolvedWorkId = row.target_id;
      originTitle = lookupWorkTitle(row.target_id);
    } else if (row.kind === "resource") {
      resolvedWorkId = resInfo?.workId ?? null;
      originTitle = lookupWorkTitle(resolvedWorkId) ?? (resInfo?.title?.trim() || null);
    } else if (row.kind === "note" && row.target_id) {
      const note = noteStmt.get(row.target_id) as { title: string | null; work_id: string | null; scope_resource_id: string | null } | undefined;
      const anchor = noteAnchorStmt.get(row.target_id) as { work_id: string | null; resource_id: string | null } | undefined;
      const noteResId = anchor?.resource_id ?? note?.scope_resource_id ?? null;
      resolvedWorkId = note?.work_id ?? anchor?.work_id ?? (noteResId ? (resourceMap.get(noteResId)?.workId ?? null) : null);
      originTitle = note?.title?.trim() || lookupWorkTitle(resolvedWorkId);
    }

    let newKind: "project" | "work" | "resource" | "shared";
    let newTargetId: string | null;
    let newProjectId: string | null;
    let newTitle = row.title;

    if (row.project_id && projectIds.has(row.project_id)) {
      newKind = "project";
      newTargetId = row.project_id;
      newProjectId = row.project_id;
      result.convertedProjectSessions += 1;
      if (originTitle && !row.title.includes(originTitle)) {
        newTitle = row.title.trim() ? `${row.title}（原：${originTitle}）` : originTitle;
        result.annotatedSessionTitles += 1;
      }
    } else {
      if (resolvedWorkId) {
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
      if (row.kind === "note") result.convertedNoteSessions += 1;
      else result.convertedProjectSessions += 1;
    }

    updateSessionStmt.run(newKind, newTargetId, newProjectId, newTitle, row.id);

    if (row.target_id) {
      let refKind: "unit" | "resource" | "work" | "note";
      let refWorkId: string | null = null;
      let unitKind: "ordinal" | "sole" | null = null;
      let ordinalType: string | null = null;
      let ordinalNumber: number | null = null;
      let ordinalLabel: string | null = null;

      if (row.kind === "resource") {
        if (resInfo?.workId) {
          refKind = "unit";
          refWorkId = resInfo.workId;
          unitKind = resInfo.unitKind;
          ordinalType = resInfo.unitType;
          ordinalNumber = resInfo.unitNumber;
          ordinalLabel = resInfo.unitLabel;
        } else {
          refKind = "resource";
        }
      } else if (row.kind === "work") {
        refKind = "work";
        refWorkId = row.target_id;
      } else {
        refKind = "note";
        refWorkId = resolvedWorkId;
      }

      if (!refExistsStmt.get(row.id, refKind, row.target_id)) {
        const info = insertRefStmt.run(
          `ref_v19_${row.id}`,
          row.id,
          refKind,
          row.target_id,
          refWorkId,
          unitKind,
          ordinalType,
          ordinalNumber,
          ordinalLabel,
          row.created_at,
        );
        if (info.changes > 0) result.seededSessionRefs += 1;
      }
    }

    // Clear stale `conversation.current.%` pointers that still point to this session under a mismatched scope.
    for (const meta of pointerStmt.all(row.id) as Array<{ key: string }>) {
      const valid = newKind === "project"
        ? meta.key === `conversation.current.project.${newProjectId}`
        : newKind === "shared"
          ? meta.key === "conversation.current.recent"
          : newKind === "resource"
            ? meta.key === `conversation.current.resource.${newTargetId}`
            : meta.key.startsWith("conversation.current.entry.");
      if (!valid) {
        clearPointerStmt.run(meta.key);
        result.clearedCurrentPointers += 1;
      }
    }
  }

  return result;
}
