import type Database from "better-sqlite3";

type SqliteDb = InstanceType<typeof Database>;

export type AcquisitionV22Migration = {
  addedColumns: number;
  createdIndexes: number;
};

const V22_ACQUISITION_COLUMNS: ReadonlyArray<readonly [column: string, ddl: string]> = [
  ["work_id", "TEXT"],
  ["source_id", "TEXT"],
  ["external_ref", "TEXT"],
  ["external_url", "TEXT"],
  ["queue_position", "INTEGER"],
];

const V22_INDEXES: ReadonlyArray<readonly [name: string, ddl: string]> = [
  ["idx_acquisition_jobs_work", "CREATE INDEX IF NOT EXISTS idx_acquisition_jobs_work ON acquisition_jobs(work_id)"],
  ["idx_acquisition_jobs_queue", "CREATE INDEX IF NOT EXISTS idx_acquisition_jobs_queue ON acquisition_jobs(state, queue_position)"],
];

/**
 * Adds schema v22 acquisition columns (`work_id`, `source_id`, `external_ref`, `external_url`, `queue_position`)
 * and indexes on `acquisition_jobs` idempotently (#253).
 * Invoked inside the migration transaction for both fresh databases (`existingVersion === 0`) and upgrades (`existingVersion < 22`)
 * so freshly initialized and upgraded databases always share identical table and index shapes.
 */
export function ensureV22AcquisitionColumns(sqlite: SqliteDb): AcquisitionV22Migration {
  const existingColumns = new Set(
    (sqlite.prepare("PRAGMA table_info(acquisition_jobs)").all() as Array<{ name: string }>).map((row) => row.name),
  );
  let addedColumns = 0;
  for (const [column, ddl] of V22_ACQUISITION_COLUMNS) {
    if (!existingColumns.has(column)) {
      sqlite.exec(`ALTER TABLE acquisition_jobs ADD COLUMN ${column} ${ddl}`);
      addedColumns += 1;
    }
  }
  const existingIndexes = new Set(
    (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'acquisition_jobs'").all() as Array<{ name: string }>)
      .map((row) => row.name),
  );
  let createdIndexes = 0;
  for (const [name, ddl] of V22_INDEXES) {
    sqlite.exec(ddl);
    if (!existingIndexes.has(name)) createdIndexes += 1;
  }
  return { addedColumns, createdIndexes };
}
