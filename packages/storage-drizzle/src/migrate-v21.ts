import type Database from "better-sqlite3";
import { V21_TABLES_SQL } from "./sql.ts";

type SqliteDb = InstanceType<typeof Database>;

export type VideoClipsMigration = {
  createdTable: boolean;
  createdIndexes: number;
};

const V21_INDEX_NAMES = [
  "idx_video_clips_work_unit",
  "idx_video_clips_resource_created",
  "idx_video_clips_updated",
] as const;

/**
 * Creates the schema v21 `video_clips` table and indexes idempotently.
 * Invoked inside the migration transaction for both fresh databases (`existingVersion === 0`) and upgrades (`existingVersion < 21`)
 * so freshly initialized and upgraded databases always share identical table and index shapes.
 */
export function ensureV21VideoClips(sqlite: SqliteDb): VideoClipsMigration {
  const hadTable = Boolean(
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'video_clips'").get(),
  );
  const existingIndexes = new Set(
    (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'video_clips'").all() as Array<{ name: string }>)
      .map((row) => row.name),
  );
  sqlite.exec(V21_TABLES_SQL);
  let createdIndexes = 0;
  for (const name of V21_INDEX_NAMES) {
    if (!existingIndexes.has(name)) createdIndexes += 1;
  }
  return { createdTable: !hadTable, createdIndexes };
}
