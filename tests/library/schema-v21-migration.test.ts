import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { BUILD_SCHEMA_VERSION, MangaError } from "@manga/contracts";
import { DrizzleStore, PRODUCT_SCHEMA_VERSION, ensureV21VideoClips } from "@manga/storage-drizzle";
import { testTempRoot } from "../helpers/global-temp.ts";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(testTempRoot(), `v21-${prefix}-`));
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

/** Seeds a realistic synthetic Schema v20 database (no `video_clips` table, with existing v20 works/screenshots/recordings/notes & sensitive tables). */
function seedV20(dir: string): string {
  new DrizzleStore({ profileDir: dir, hostId: "seed-v20-bootstrap" }).close();
  for (const name of fs.readdirSync(dir)) if (name.includes(".premigrate-")) fs.rmSync(path.join(dir, name), { force: true });
  const now = new Date(Date.now() - 60_000).toISOString();
  const db = new Database(path.join(dir, "manga.sqlite"));
  try {
    db.exec("DROP TABLE IF EXISTS video_clips");

    db.prepare("INSERT INTO works(id, title, media_kind, created_at, updated_at) VALUES (?,?,?,?,?)").run("w_1", "迁移测试动画", "video", now, now);
    db.prepare("INSERT INTO projects(id, name, goal, status, created_at, updated_at) VALUES (?,?,?,?,?,?)").run("prj_1", "迁移测试项目", "验证视频片段池升级", "active", now, now);
    db.prepare("INSERT INTO project_materials(id, project_id, kind, target_id, label, sort_order, added_at, origin) VALUES (?,?,?,?,?,?,?,?)")
      .run("pm_w1", "prj_1", "work", "w_1", "迁移测试动画", 0, now, "manual");
    db.prepare("INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at, ordinal_label, ordinal_number, ordinal_type) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("res_1", "w_1", "video", "第 1 话.mp4", "[]", now, "第 1 话", 1, "episode");
    db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("rev_1", "res_1", "fp-1", "v1", JSON.stringify({ durationMs: 120_000 }), now);

    db.prepare("INSERT INTO work_folders(id, owner_kind, owner_id, media_kind, rel_dir, title, created_at) VALUES (?,?,?,?,?,?,?)")
      .run("wf_dir_1", "resource", "res_1", "video", "未分类/迁移测试动画", "迁移测试动画", now);
    db.prepare("INSERT INTO work_files(id, folder_id, work_id, resource_id, kind, sub_dir, file_name, ref_kind, ref_id, bytes, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run("wf_1", "wf_dir_1", "w_1", "res_1", "screenshot", "截图", "shot-1.png", "screenshot", "shot_v20", 128, now);
    db.prepare(
      `INSERT INTO screenshots(id, title, file_id, resource_id, resource_revision_id, work_id, media_kind, position_ms, width, height, format, subtitle_text, tags_json, meta_json, captured_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run("shot_v20", "第 1 话 · 00:12", "wf_1", "res_1", "rev_1", "w_1", "video", 12_000, 1280, 720, "png", "台词", JSON.stringify(["作画"]), JSON.stringify({ work: "迁移测试动画" }), now);

    db.prepare(
      `INSERT INTO capture_sessions(id, clock_json, status, created_at, mode, retention, audio_state, stage, duration_ms, work_id, updated_at, tags_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run("cap_v20", JSON.stringify({ domainId: "clk_1", startedAtMs: 0, sampleRate: 16000 }), "stopped", now, "toggle", "discard", "cleaned", "done", 8000, "w_1", now, JSON.stringify(["配乐"]));

    db.prepare(
      `INSERT INTO content_objects(id, type, owner_module_id, scope_json, schema_version, revision, title, payload_json, tags_json, attachment_ids_json, preview_json, created_at, updated_at, work_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run("note_v20", "notes.document", "manga.notes", JSON.stringify({ kind: "library", resourceId: "res_1" }), 1, 1, "旧版笔记", JSON.stringify({ blocks: [{ id: "b1", type: "paragraph", text: "老笔记正文" }] }), JSON.stringify(["伏笔"]), "[]", JSON.stringify({ text: "老笔记正文" }), now, now, "w_1");

    // Sensitive local-only rows that premigrate-v20 backup must scrub.
    db.prepare("INSERT INTO agent_requests(id, run_id, step, kind, status, started_at) VALUES (?,?,?,?,?,?)")
      .run("req_secret", "run_1", 1, "model", "ok", now);
    db.prepare("INSERT INTO dictation_history(id, work_id, engine_kind, engine_id, model_id, polish_mode, raw_text, corrected_text, final_text, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run("dict_secret", "w_1", "local", "sherpa", "m", "off", "secret raw", "secret", "secret", now);

    db.prepare("UPDATE schema_meta SET value = '20' WHERE key = 'schemaVersion'").run();
  } finally {
    db.close();
  }
  return now;
}

describe("schema v21 migration (standalone video_clips)", () => {
  it("keeps PRODUCT_SCHEMA_VERSION and BUILD_SCHEMA_VERSION in sync at 21", () => {
    expect(PRODUCT_SCHEMA_VERSION).toBe(22);
    expect(BUILD_SCHEMA_VERSION).toBe(22);
  });

  it("backs up v20 with sensitive tables scrubbed, creates video_clips and indexes, preserves existing data, enforces constraints, and is idempotent", () => {
    const dir = tempDir("migrate");
    const seededAt = seedV20(dir);

    const store = new DrizzleStore({ profileDir: dir, hostId: "open-v21" });
    try {
      expect(store.migration).toMatchObject({
        from: 20,
        to: 22,
        videoClips: {
          createdTable: true,
          createdIndexes: 3,
        },
      });
      expect(store.getMeta("schemaVersion")).toBe("22");

      // Pre-migration backup exists at v20 with sensitive tables scrubbed and no video_clips table.
      const backupPath = path.join(dir, "manga.sqlite.premigrate-v20");
      expect(fs.existsSync(backupPath)).toBe(true);
      const backup = new Database(backupPath, { readonly: true });
      try {
        expect((backup.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("20");
        expect(backup.prepare("SELECT COUNT(*) AS n FROM agent_requests").get()).toEqual({ n: 0 });
        expect(backup.prepare("SELECT COUNT(*) AS n FROM dictation_history").get()).toEqual({ n: 0 });
        expect(tablesOf(backup)).not.toContain("video_clips");
      } finally {
        backup.close();
      }

      // Existing v20 records remain intact.
      expect(store.sqlite.prepare("SELECT id, tags_json FROM screenshots WHERE id = 'shot_v20'").get()).toEqual({ id: "shot_v20", tags_json: JSON.stringify(["作画"]) });
      expect(store.sqlite.prepare("SELECT id, tags_json FROM capture_sessions WHERE id = 'cap_v20'").get()).toEqual({ id: "cap_v20", tags_json: JSON.stringify(["配乐"]) });
      expect(store.sqlite.prepare("SELECT id, tags_json FROM content_objects WHERE id = 'note_v20'").get()).toEqual({ id: "note_v20", tags_json: JSON.stringify(["伏笔"]) });

      // New video_clips table shape, indexes, and CHECK constraint.
      expect(tablesOf(store.sqlite)).toContain("video_clips");
      expect(columnsOf(store.sqlite, "video_clips")).toEqual([
        "created_at",
        "id",
        "in_ms",
        "note",
        "out_ms",
        "resource_id",
        "resource_revision_id",
        "source_duration_ms",
        "tags_json",
        "title",
        "unit_kind",
        "unit_label",
        "unit_number",
        "unit_type",
        "updated_at",
        "work_id",
      ]);
      expect(indexesOf(store.sqlite, "video_clips")).toEqual([
        "idx_video_clips_resource_created",
        "idx_video_clips_updated",
        "idx_video_clips_work_unit",
      ]);

      // Valid insert works and defaults title/note/tags_json cleanly.
      const insertedAt = new Date(Date.parse(seededAt) + 10_000).toISOString();
      store.sqlite.prepare(
        `INSERT INTO video_clips(id, work_id, resource_id, resource_revision_id, in_ms, out_ms, unit_kind, unit_type, unit_number, unit_label, source_duration_ms, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run("vclip_1", "w_1", "res_1", "rev_1", 10_000, 25_000, "ordinal", "episode", 1, "第 1 话", 120_000, insertedAt, insertedAt);
      expect(store.sqlite.prepare("SELECT id, title, note, tags_json, in_ms, out_ms FROM video_clips WHERE id = 'vclip_1'").get()).toEqual({
        id: "vclip_1",
        title: "",
        note: "",
        tags_json: "[]",
        in_ms: 10_000,
        out_ms: 25_000,
      });

      // CHECK constraint rejects invalid time intervals.
      expect(() => store.sqlite.prepare(
        "INSERT INTO video_clips(id, resource_id, resource_revision_id, in_ms, out_ms, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      ).run("vclip_eq", "res_1", "rev_1", 5000, 5000, insertedAt, insertedAt)).toThrow(/CHECK constraint/);
      expect(() => store.sqlite.prepare(
        "INSERT INTO video_clips(id, resource_id, resource_revision_id, in_ms, out_ms, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      ).run("vclip_neg", "res_1", "rev_1", -1, 5000, insertedAt, insertedAt)).toThrow(/CHECK constraint/);

      // Helper itself is idempotent on an already-v21 database.
      expect(ensureV21VideoClips(store.sqlite)).toEqual({ createdTable: false, createdIndexes: 0 });
    } finally {
      store.close();
    }

    // Re-opening does not re-migrate and preserves inserted clips.
    const again = new DrizzleStore({ profileDir: dir, hostId: "reopen-v21" });
    try {
      expect(again.migration).toBeNull();
      expect(again.getMeta("schemaVersion")).toBe("22");
      expect(again.sqlite.prepare("SELECT id, in_ms, out_ms FROM video_clips WHERE id = 'vclip_1'").get()).toEqual({
        id: "vclip_1",
        in_ms: 10_000,
        out_ms: 25_000,
      });
    } finally {
      again.close();
    }
  });

  it("recovers after interruption before schemaVersion write, rolls back on mid-migration failure, matches fresh v21 empty profile shape, and refuses v22", () => {
    // 1. Interruption before schemaVersion write rolls back cleanly and completes on retry.
    const crashDir = tempDir("crash");
    seedV20(crashDir);
    expect(() => new DrizzleStore({ profileDir: crashDir, hostId: "crash-v21", crashAt: "migration-before-version" })).toThrow();
    const mid = new Database(path.join(crashDir, "manga.sqlite"), { readonly: true });
    try {
      expect((mid.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("20");
      expect(tablesOf(mid)).not.toContain("video_clips");
    } finally {
      mid.close();
    }
    const recovered = new DrizzleStore({ profileDir: crashDir, hostId: "recover-v21" });
    try {
      expect(recovered.migration).toMatchObject({ from: 20, to: 22, videoClips: { createdTable: true, createdIndexes: 3 } });
      expect(recovered.getMeta("schemaVersion")).toBe("22");
      expect(tablesOf(recovered.sqlite)).toContain("video_clips");
    } finally {
      recovered.close();
    }

    // 2. Mid-migration failure rolls back the entire transaction; subsequent open succeeds.
    const failDir = tempDir("rollback");
    seedV20(failDir);
    const db = new Database(path.join(failDir, "manga.sqlite"));
    db.exec("CREATE TRIGGER fail_v21 BEFORE UPDATE ON schema_meta WHEN NEW.key = 'schemaVersion' AND NEW.value = '22' BEGIN SELECT RAISE(ABORT, 'simulated v21 failure'); END;");
    db.close();
    expect(() => new DrizzleStore({ profileDir: failDir, hostId: "fail-v21" })).toThrow(/simulated v21 failure/);
    const afterFail = new Database(path.join(failDir, "manga.sqlite"));
    try {
      expect((afterFail.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("20");
      expect(tablesOf(afterFail)).not.toContain("video_clips");
      afterFail.exec("DROP TRIGGER fail_v21");
    } finally {
      afterFail.close();
    }
    const retried = new DrizzleStore({ profileDir: failDir, hostId: "retry-v21" });
    try {
      expect(retried.getMeta("schemaVersion")).toBe("22");
      expect(tablesOf(retried.sqlite)).toContain("video_clips");
    } finally {
      retried.close();
    }

    // 3. Fresh v21 database has identical table/column/index shape and starts with 0 clips.
    const freshDir = tempDir("fresh");
    const fresh = new DrizzleStore({ profileDir: freshDir, hostId: "fresh-v21" });
    const migrated = new DrizzleStore({ profileDir: failDir, hostId: "shape-v21" });
    try {
      expect(fresh.migration).toBeNull();
      expect(fresh.getMeta("schemaVersion")).toBe("22");
      expect(fresh.sqlite.prepare("SELECT COUNT(*) AS n FROM video_clips").get()).toEqual({ n: 0 });
      expect(tablesOf(fresh.sqlite)).toEqual(tablesOf(migrated.sqlite));
      expect(columnsOf(fresh.sqlite, "video_clips")).toEqual(columnsOf(migrated.sqlite, "video_clips"));
      expect(indexesOf(fresh.sqlite, "video_clips")).toEqual(indexesOf(migrated.sqlite, "video_clips"));
    } finally {
      fresh.close();
      migrated.close();
    }

    // 4. Older app build refuses a newer database schema (v22) with API_INCOMPATIBLE without mutating it.
    const future = new Database(path.join(failDir, "manga.sqlite"));
    future.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schemaVersion'").run(String(PRODUCT_SCHEMA_VERSION + 1));
    future.close();
    try {
      new DrizzleStore({ profileDir: failDir, hostId: "future-v22" });
      expect.unreachable("v22 schema must be refused");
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
