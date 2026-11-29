import type { DrizzleStore } from "@manga/storage-drizzle";
import { bangumiEntrySql } from "../works-versions.ts";

type SelfWork = { id: string; kind: string; entry: string | null };

function readWorkEntry(store: DrizzleStore, workId: string): SelfWork | null {
  const row = store.sqlite.prepare(
    `SELECT w.id AS id, w.media_kind AS kind, ${bangumiEntrySql("w")} AS entry FROM works w WHERE w.id = ?`,
  ).get(workId) as SelfWork | undefined;
  return row ?? null;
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
  const ids = rows.map((row) => row.id);
  if (!ids.includes(workId)) ids.push(workId);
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
