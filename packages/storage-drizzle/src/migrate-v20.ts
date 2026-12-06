import type Database from "better-sqlite3";

type SqliteDb = InstanceType<typeof Database>;

export type MediaTagsMigration = {
  addedColumns: number;
};

const V20_TABLE_COLUMNS: ReadonlyArray<readonly [table: string, column: string, ddl: string]> = [
  ["screenshots", "tags_json", "TEXT NOT NULL DEFAULT '[]'"],
  ["capture_sessions", "tags_json", "TEXT NOT NULL DEFAULT '[]'"],
];

/**
 * Adds schema v20 media tag columns (`screenshots.tags_json` and `capture_sessions.tags_json`) idempotently (A-154, #192).
 * Invoked for both fresh databases (`existingVersion === 0`) and upgrades (`existingVersion < 20`) inside the migration transaction
 * so freshly initialized and upgraded databases always share identical table shapes.
 */
export function ensureV20Columns(sqlite: SqliteDb): MediaTagsMigration {
  let addedColumns = 0;
  for (const [table, column, ddl] of V20_TABLE_COLUMNS) {
    const existing = new Set(
      (sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name),
    );
    if (!existing.has(column)) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      addedColumns += 1;
    }
  }
  return { addedColumns };
}
