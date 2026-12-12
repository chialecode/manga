import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { BUILD_SCHEMA_VERSION, MangaError } from "@manga/contracts";
import { DrizzleStore, PRODUCT_SCHEMA_VERSION, ensureV22AcquisitionColumns } from "@manga/storage-drizzle";
import { PROJECT_PACKAGE_DATA_VERSION } from "../../packages/app-core/src/creative/project-package.ts";
import { testTempRoot } from "../helpers/global-temp.ts";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(testTempRoot(), `v22-${prefix}-`));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const tablesOf = (db: Database.Database) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);

const columnsOf = (db: Database.Database, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((r) => r.name).sort();

const indexesOf = (db: Database.Database, table: string) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY name").all(table) as Array<{ name: string }>)
    .map((r) => r.name);

/** Seeds a realistic Schema v21 database (acquisition_jobs without v22 columns, existing jobs/works & sensitive rows). */
function seedV21(dir: string): string {
  new DrizzleStore({ profileDir: dir, hostId: "seed-v21-bootstrap" }).close();
  for (const name of fs.readdirSync(dir)) if (name.includes(".premigrate-")) fs.rmSync(path.join(dir, name), { force: true });
  const now = new Date(Date.now() - 60_000).toISOString();
  const db = new Database(path.join(dir, "manga.sqlite"));
  try {
    // Recreate acquisition_jobs with the exact v21 schema from sql.ts (without work_id, source_id, external_ref, external_url, queue_position).
    db.exec(`
      DROP TABLE IF EXISTS acquisition_entries;
      DROP TABLE IF EXISTS acquisition_jobs;
      CREATE TABLE acquisition_jobs (
        id TEXT PRIMARY KEY,
        engine TEXT NOT NULL,
        resume_format TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        source_ref TEXT NOT NULL DEFAULT '',
        info_hash TEXT,
        name TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL,
        paused_from TEXT,
        paused_reason TEXT,
        stage TEXT,
        error_json TEXT,
        path_id TEXT NOT NULL,
        subdir TEXT NOT NULL DEFAULT '',
        budget_json TEXT NOT NULL DEFAULT '{}',
        total_bytes INTEGER NOT NULL DEFAULT 0,
        selected_bytes INTEGER NOT NULL DEFAULT 0,
        downloaded_bytes INTEGER NOT NULL DEFAULT 0,
        uploaded_bytes INTEGER NOT NULL DEFAULT 0,
        seeding INTEGER NOT NULL DEFAULT 0,
        seed_ratio REAL NOT NULL DEFAULT 0,
        seed_up_kbps INTEGER NOT NULL DEFAULT 0,
        epoch INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX acquisition_jobs_state ON acquisition_jobs(state);
      CREATE INDEX acquisition_jobs_hash ON acquisition_jobs(info_hash);
      CREATE TABLE acquisition_entries (
        job_id TEXT NOT NULL,
        idx INTEGER NOT NULL,
        path TEXT NOT NULL,
        length INTEGER NOT NULL,
        selected INTEGER NOT NULL DEFAULT 0,
        verified INTEGER NOT NULL DEFAULT 0,
        fingerprint TEXT,
        publish_state TEXT NOT NULL DEFAULT 'none',
        target_rel TEXT,
        import_state TEXT NOT NULL DEFAULT 'pending',
        resource_id TEXT,
        revision_id TEXT,
        note TEXT,
        PRIMARY KEY (job_id, idx)
      );
    `);

    db.prepare("INSERT INTO works(id, title, media_kind, created_at, updated_at) VALUES (?,?,?,?,?)").run("w_v21", "番剧测试作品", "video", now, now);
    db.prepare(
      `INSERT INTO acquisition_jobs(id, engine, resume_format, source_kind, source_ref, info_hash, name, state, path_id, subdir, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run("acq_v21", "builtin:rqbit", "rqbit-v1", "magnet", "", "a".repeat(40), "旧版下载任务", "done", "lp_1", "下载", now, now);
    db.prepare(
      `INSERT INTO acquisition_entries(job_id, idx, path, length, selected, verified, publish_state, import_state)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run("acq_v21", 0, "EP01.mkv", 1024, 1, 1, "published", "imported");

    // Sensitive local-only rows that premigrate-v21 backup must scrub.
    db.prepare("INSERT INTO agent_requests(id, run_id, step, kind, status, started_at) VALUES (?,?,?,?,?,?)")
      .run("req_secret", "run_1", 1, "model", "ok", now);
    db.prepare("INSERT INTO dictation_history(id, work_id, engine_kind, engine_id, model_id, polish_mode, raw_text, corrected_text, final_text, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run("dict_secret", "w_v21", "local", "sherpa", "m", "off", "secret raw", "secret", "secret", now);

    db.prepare("UPDATE schema_meta SET value = '21' WHERE key = 'schemaVersion'").run();
  } finally {
    db.close();
  }
  return now;
}

describe("schema v22 migration (acquisition_jobs work link, source metadata & queue)", () => {
  it("keeps PRODUCT_SCHEMA_VERSION, BUILD_SCHEMA_VERSION, and PROJECT_PACKAGE_DATA_VERSION in sync at 22", () => {
    expect(PRODUCT_SCHEMA_VERSION).toBe(22);
    expect(BUILD_SCHEMA_VERSION).toBe(22);
    expect(PROJECT_PACKAGE_DATA_VERSION).toBe(22);
  });

  it("backs up v21 with sensitive tables scrubbed, adds v22 columns and indexes, preserves existing jobs, and is idempotent", () => {
    const dir = tempDir("migrate");
    seedV21(dir);

    const store = new DrizzleStore({ profileDir: dir, hostId: "open-v22" });
    try {
      expect(store.migration).toMatchObject({
        from: 21,
        to: 22,
        acquisitionV22: {
          addedColumns: 5,
          createdIndexes: 2,
        },
      });
      expect(store.getMeta("schemaVersion")).toBe("22");

      // Pre-migration backup exists at v21 with sensitive tables scrubbed and without v22 columns.
      const backupPath = path.join(dir, "manga.sqlite.premigrate-v21");
      expect(fs.existsSync(backupPath)).toBe(true);
      const backup = new Database(backupPath, { readonly: true });
      try {
        expect((backup.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("21");
        expect(backup.prepare("SELECT COUNT(*) AS n FROM agent_requests").get()).toEqual({ n: 0 });
        expect(backup.prepare("SELECT COUNT(*) AS n FROM dictation_history").get()).toEqual({ n: 0 });
        expect(columnsOf(backup, "acquisition_jobs")).not.toContain("work_id");
        expect(columnsOf(backup, "acquisition_jobs")).not.toContain("queue_position");
      } finally {
        backup.close();
      }

      // Existing v21 job row and entries remain intact, with null defaults on new columns.
      expect(store.sqlite.prepare("SELECT id, name, state, work_id, source_id, external_ref, external_url, queue_position FROM acquisition_jobs WHERE id = 'acq_v21'").get()).toEqual({
        id: "acq_v21",
        name: "旧版下载任务",
        state: "done",
        work_id: null,
        source_id: null,
        external_ref: null,
        external_url: null,
        queue_position: null,
      });
      expect(store.sqlite.prepare("SELECT COUNT(*) AS n FROM acquisition_entries WHERE job_id = 'acq_v21'").get()).toEqual({ n: 1 });

      // New indexes exist alongside v21 indexes.
      expect(indexesOf(store.sqlite, "acquisition_jobs")).toEqual([
        "acquisition_jobs_hash",
        "acquisition_jobs_state",
        "idx_acquisition_jobs_queue",
        "idx_acquisition_jobs_work",
      ]);

      // Updating new columns works cleanly.
      store.sqlite.prepare("UPDATE acquisition_jobs SET work_id = ?, source_id = ?, external_ref = ?, external_url = ?, queue_position = ? WHERE id = 'acq_v21'")
        .run("w_v21", "dmhy", "ref-1", "https://example.invalid/topic/1", 1);
      expect(store.sqlite.prepare("SELECT work_id, source_id, external_ref, external_url, queue_position FROM acquisition_jobs WHERE id = 'acq_v21'").get()).toEqual({
        work_id: "w_v21",
        source_id: "dmhy",
        external_ref: "ref-1",
        external_url: "https://example.invalid/topic/1",
        queue_position: 1,
      });

      // Helper is idempotent.
      expect(ensureV22AcquisitionColumns(store.sqlite)).toEqual({ addedColumns: 0, createdIndexes: 0 });
    } finally {
      store.close();
    }

    // Re-opening does not re-migrate.
    const again = new DrizzleStore({ profileDir: dir, hostId: "reopen-v22" });
    try {
      expect(again.migration).toBeNull();
      expect(again.getMeta("schemaVersion")).toBe("22");
    } finally {
      again.close();
    }
  });

  it("recovers after interruption before schemaVersion write, rolls back on failure, matches fresh v22 shape, and refuses v23", () => {
    // 1. Interruption before schemaVersion write rolls back cleanly and completes on retry.
    const crashDir = tempDir("crash");
    seedV21(crashDir);
    expect(() => new DrizzleStore({ profileDir: crashDir, hostId: "crash-v22", crashAt: "migration-before-version" })).toThrow();
    const mid = new Database(path.join(crashDir, "manga.sqlite"), { readonly: true });
    try {
      expect((mid.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("21");
      expect(columnsOf(mid, "acquisition_jobs")).not.toContain("work_id");
    } finally {
      mid.close();
    }
    const recovered = new DrizzleStore({ profileDir: crashDir, hostId: "recover-v22" });
    try {
      expect(recovered.migration).toMatchObject({
        from: 21,
        to: 22,
        acquisitionV22: { addedColumns: 5, createdIndexes: 2 },
      });
      expect(recovered.getMeta("schemaVersion")).toBe("22");
      expect(columnsOf(recovered.sqlite, "acquisition_jobs")).toContain("work_id");
    } finally {
      recovered.close();
    }

    // 2. Mid-migration failure rolls back the entire transaction; subsequent open succeeds.
    const failDir = tempDir("rollback");
    seedV21(failDir);
    const db = new Database(path.join(failDir, "manga.sqlite"));
    db.exec("CREATE TRIGGER fail_v22 BEFORE UPDATE ON schema_meta WHEN NEW.key = 'schemaVersion' AND NEW.value = '22' BEGIN SELECT RAISE(ABORT, 'simulated v22 failure'); END;");
    db.close();
    expect(() => new DrizzleStore({ profileDir: failDir, hostId: "fail-v22" })).toThrow(/simulated v22 failure/);
    const afterFail = new Database(path.join(failDir, "manga.sqlite"));
    try {
      expect((afterFail.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("21");
      expect(columnsOf(afterFail, "acquisition_jobs")).not.toContain("work_id");
      afterFail.exec("DROP TRIGGER fail_v22");
    } finally {
      afterFail.close();
    }
    const retried = new DrizzleStore({ profileDir: failDir, hostId: "retry-v22" });
    try {
      expect(retried.getMeta("schemaVersion")).toBe("22");
      expect(columnsOf(retried.sqlite, "acquisition_jobs")).toContain("work_id");
    } finally {
      retried.close();
    }

    // 3. Fresh v22 database has identical table/column/index shape.
    const freshDir = tempDir("fresh");
    const fresh = new DrizzleStore({ profileDir: freshDir, hostId: "fresh-v22" });
    const migrated = new DrizzleStore({ profileDir: failDir, hostId: "shape-v22" });
    try {
      expect(fresh.migration).toBeNull();
      expect(fresh.getMeta("schemaVersion")).toBe("22");
      expect(tablesOf(fresh.sqlite)).toEqual(tablesOf(migrated.sqlite));
      expect(columnsOf(fresh.sqlite, "acquisition_jobs")).toEqual(columnsOf(migrated.sqlite, "acquisition_jobs"));
      expect(indexesOf(fresh.sqlite, "acquisition_jobs")).toEqual(indexesOf(migrated.sqlite, "acquisition_jobs"));
    } finally {
      fresh.close();
      migrated.close();
    }

    // 4. Older app build refuses a newer database schema (v23) with API_INCOMPATIBLE without mutating it.
    const future = new Database(path.join(failDir, "manga.sqlite"));
    future.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schemaVersion'").run(String(PRODUCT_SCHEMA_VERSION + 1));
    future.close();
    try {
      new DrizzleStore({ profileDir: failDir, hostId: "future-v23" });
      expect.unreachable("v23 schema must be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(MangaError);
      expect((error as MangaError).code).toBe("API_INCOMPATIBLE");
    }
    const checkUnchanged = new Database(path.join(failDir, "manga.sqlite"), { readonly: true });
    try {
      expect(checkUnchanged.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get()).toEqual({ value: String(PRODUCT_SCHEMA_VERSION + 1) });
    } finally {
      checkUnchanged.close();
    }
  });
});
