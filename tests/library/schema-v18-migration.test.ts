import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { exportLibraryPackage, importLibraryPackage } from "@manga/app-core";
import { BUILD_SCHEMA_VERSION, MangaError } from "@manga/contracts";
import { DrizzleStore, PRODUCT_SCHEMA_VERSION } from "@manga/storage-drizzle";
import { buildProjectPackage, importProjectPackage } from "../../packages/app-core/src/creative/project-package.ts";
import { testTempRoot } from "../helpers/global-temp.ts";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(testTempRoot(), `v18-${prefix}-`));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const columnsOf = (db: Database.Database, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
const tablesOf = (db: Database.Database) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);

const V18_ADDED_COLUMNS: Record<string, string[]> = {
  anchors: ["work_id", "unit_kind", "unit_type", "unit_number", "unit_label", "source_duration_ms", "source_page_index", "source_page_count", "source_page_hash"],
  bookmarks: ["work_id", "unit_kind", "unit_type", "unit_number", "unit_label", "source_duration_ms", "source_page_index", "source_page_count"],
  screenshots: ["unit_kind", "unit_type", "unit_number", "unit_label", "source_duration_ms", "source_page_index", "source_page_count", "source_page_hash"],
  capture_events: ["work_id", "unit_kind", "unit_type", "unit_number", "unit_label", "source_duration_ms"],
  rough_cut_clips: ["work_id", "unit_kind", "unit_type", "unit_number", "unit_label", "source_duration_ms"],
};

/** Seeds a realistic synthetic v17 database with media rows, all 5 target tables, sensitive tables, and legacy bound sessions. */
function seedV17(dir: string): void {
  new DrizzleStore({ profileDir: dir, hostId: "seed-v18-bootstrap" }).close();
  for (const name of fs.readdirSync(dir)) if (name.includes(".premigrate-")) fs.rmSync(path.join(dir, name), { force: true });
  const db = new Database(path.join(dir, "manga.sqlite"));
  try {
    db.exec(`
      DROP INDEX IF EXISTS idx_agent_session_refs_session;
      DROP INDEX IF EXISTS idx_anchors_work_unit;
      DROP INDEX IF EXISTS idx_bookmarks_work_unit;
      DROP INDEX IF EXISTS idx_screenshots_work_unit;
      DROP INDEX IF EXISTS idx_capture_events_work_unit;
      DROP INDEX IF EXISTS idx_rough_cut_clips_work_unit;
      DROP TABLE IF EXISTS agent_session_refs;
      DROP TABLE IF EXISTS version_time_offsets;
      DROP TABLE IF EXISTS entry_preferences;
    `);
    for (const [table, cols] of Object.entries(V18_ADDED_COLUMNS)) {
      for (const col of cols) {
        db.exec(`ALTER TABLE ${table} DROP COLUMN ${col}`);
      }
    }

    const now = "2026-11-28T10:00:00.000Z";
    // Works: anime (2 episodes), comic (single volume -> sole), solo resource (no work)
    db.prepare("INSERT INTO works(id, title, media_kind, created_at, updated_at) VALUES (?,?,?,?,?)").run("w_anime", "测试番剧", "video", now, now);
    db.prepare("INSERT INTO works(id, title, media_kind, created_at, updated_at) VALUES (?,?,?,?,?)").run("w_comic", "测试单卷漫画", "comic", now, now);
    db.prepare("INSERT INTO projects(id, name, goal, status, created_at, updated_at) VALUES (?,?,?,?,?,?)").run("prj_1", "解说项目", "写脚本", "active", now, now);

    // Resources
    db.prepare("INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at, ordinal_label, ordinal_number, ordinal_type, sort_key) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run("res_ep1", "w_anime", "video", "[SubA] Ep01.mkv", "[]", now, "第 1 集", 1, "episode", "0001");
    db.prepare("INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at, ordinal_label, ordinal_number, ordinal_type, sort_key) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run("res_ep2", "w_anime", "video", "[SubA] Ep02.mkv", "[]", now, "第 2 集", 2, "episode", "0002");
    db.prepare("INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("res_comic1", "w_comic", "comic", "单卷.cbz", "[]", now);
    db.prepare("INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("res_solo", null, "novel", "孤立文本.txt", "[]", now);

    // Revisions & probes
    db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at, layout_json) VALUES (?,?,?,?,?,?,?)")
      .run("rev_ep1", "res_ep1", "fp-ep1", "v1", JSON.stringify({ video: { durationMs: 1440000, container: "mkv", startMs: 0, hasSubtitles: true } }), now, JSON.stringify({ unit: "ms", total: 1440000 }));
    db.prepare("INSERT INTO media_probes(resource_revision_id, probe_json, tool_version, created_at) VALUES (?,?,?,?)")
      .run("rev_ep1", JSON.stringify({ durationMs: 1440500, streams: [{ type: "video" }] }), "ffprobe-1", now);
    const comicPayload = {
      comic: {
        source: "cbz",
        pages: [
          { id: "p0", index: 0, name: "001.jpg", width: 800, height: 1200, hash: "hash-p0", ok: true, ref: { kind: "zip", entry: "001.jpg" } },
          { id: "p1", index: 1, name: "002.jpg", width: 800, height: 1200, hash: "hash-p1", ok: true, ref: { kind: "zip", entry: "002.jpg" } },
          { id: "p2", index: 2, name: "003.jpg", width: 800, height: 1200, hash: "hash-p2", ok: true, ref: { kind: "zip", entry: "003.jpg" } },
        ],
        warnings: [],
      },
    };
    db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at, layout_json) VALUES (?,?,?,?,?,?,?)")
      .run("rev_comic1", "res_comic1", "fp-c1", "v1", JSON.stringify(comicPayload), now, JSON.stringify({ unit: "pages", total: 3, pages: ["p0", "p1", "p2"] }));
    db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("rev_solo", "res_solo", "fp-solo", "v1", JSON.stringify({ normalized: "一段独立的文字" }), now);

    // 5 existing tables rows
    db.prepare("INSERT INTO anchors(id, resource_id, resource_revision_id, locator_json, preview_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("anc_vid", "res_ep1", "rev_ep1", JSON.stringify({ kind: "temporal", startMs: 30000 }), "{}", now);
    db.prepare("INSERT INTO anchors(id, resource_id, resource_revision_id, locator_json, preview_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("anc_com", "res_comic1", "rev_comic1", JSON.stringify({ kind: "image", pageId: "p1" }), "{}", now);

    db.prepare("INSERT INTO bookmarks(id, resource_id, resource_revision_id, label, locator_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("bm_vid", "res_ep1", "rev_ep1", "开场书签", JSON.stringify({ kind: "temporal", startMs: 12000 }), now);
    db.prepare("INSERT INTO bookmarks(id, resource_id, resource_revision_id, label, locator_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("bm_com", "res_comic1", "rev_comic1", "第二页", JSON.stringify({ kind: "image", pageId: "p1" }), now);

    db.prepare("INSERT INTO screenshots(id, title, file_id, resource_id, resource_revision_id, work_id, media_kind, position_ms, page_id, width, height, format, captured_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("shot_vid", "视频截图", "wf_1", "res_ep1", "rev_ep1", "w_anime", "video", 45000, null, 1280, 720, "png", now);
    db.prepare("INSERT INTO screenshots(id, title, file_id, resource_id, resource_revision_id, work_id, media_kind, position_ms, page_id, width, height, format, captured_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("shot_com", "漫画截图", "wf_2", "res_comic1", "rev_comic1", "w_comic", "comic", null, "p2", 800, 1200, "png", now);

    db.prepare("INSERT INTO capture_sessions(id, clock_json, status, created_at, work_id) VALUES (?,?,?,?,?)")
      .run("cap_1", "{}", "done", now, "w_anime");
    db.prepare("INSERT INTO capture_events(session_id, payload_json, offset_ms, reason, resource_id, resource_revision_id) VALUES (?,?,?,?,?,?)")
      .run("cap_1", JSON.stringify({ locator: { kind: "temporal", startMs: 15000 } }), 0, "start", "res_ep1", "rev_ep1");

    db.prepare("INSERT INTO rough_cuts(id, project_id, title, created_at, updated_at) VALUES (?,?,?,?,?)")
      .run("rc_1", "prj_1", "粗剪一", now, now);
    db.prepare("INSERT INTO rough_cut_clips(id, cut_id, resource_id, resource_revision_id, in_ms, out_ms, sort_key, label, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("rcc_1", "rc_1", "res_ep1", "rev_ep1", 5000, 20000, "a0", "高光", now);

    // Standalone note (no work) for legacy note session
    db.prepare("INSERT INTO content_objects(id, type, owner_module_id, scope_json, schema_version, revision, title, payload_json, attachment_ids_json, preview_json, created_at, updated_at, work_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("note_loose", "notes.document", "manga.notes", JSON.stringify({ kind: "library", resourceId: null }), 1, 1, "散落笔记", JSON.stringify({ blocks: [{ id: "b1", type: "paragraph", text: "内容" }] }), "[]", "{}", now, now, null);

    // Sensitive tables that premigrate-v17 backup must scrub
    db.prepare("INSERT INTO agent_requests(id, run_id, step, kind, status, started_at) VALUES (?,?,?,?,?,?)")
      .run("req_sensitive", "run_proj_res", 1, "model", "ok", now);
    db.prepare("INSERT INTO dictation_history(id, work_id, engine_kind, engine_id, model_id, polish_mode, raw_text, corrected_text, final_text, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run("dict_sensitive", "w_anime", "local", "sherpa", "m", "off", "secret raw", "secret", "secret", now);

    // Legacy agent_sessions:
    const insSes = db.prepare("INSERT INTO agent_sessions(id, title, grant_handle, kind, target_id, project_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)");
    const insRun = db.prepare("INSERT INTO agent_runs(id, session_id, status, grant_handle, budget_json, input_text, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)");
    const insMsg = db.prepare("INSERT INTO agent_messages(id, run_id, role, text, created_at) VALUES (?,?,?,?,?)");

    // 3 zero-run zombie bound sessions -> MUST be deleted
    insSes.run("ses_zombie_res", "空资源对话", "g", "resource", "res_ep1", null, now, now);
    insSes.run("ses_zombie_work", "空作品对话", "g", "work", "w_anime", null, now, now);
    insSes.run("ses_zombie_note", "空笔记对话", "g", "note", "note_loose", null, now, now);

    // 5 non-empty legacy bound sessions -> MUST be converted with zero data loss + seeded agent_session_refs
    insSes.run("ses_proj_res", "项目内看第1集", "g", "resource", "res_ep1", "prj_1", now, now);
    insRun.run("run_proj_res", "ses_proj_res", "succeeded", "g", "{}", "项目内提问", now, now);
    insMsg.run("msg_proj_res", "run_proj_res", "user", "项目内提问", now);

    insSes.run("ses_ep_recent", "最近看第1集", "g", "resource", "res_ep1", null, now, now);
    insRun.run("run_ep_recent", "ses_ep_recent", "succeeded", "g", "{}", "第1集好在哪", now, now);

    insSes.run("ses_solo_recent", "单文件讨论", "g", "resource", "res_solo", null, now, now);
    insRun.run("run_solo_recent", "ses_solo_recent", "succeeded", "g", "{}", "分析单文件", now, now);

    insSes.run("ses_note_loose", "散落笔记讨论", "g", "note", "note_loose", null, now, now);
    insRun.run("run_note_loose", "ses_note_loose", "succeeded", "g", "{}", "展开笔记", now, now);

    insSes.run("ses_work_recent", "作品主页讨论", "g", "work", "w_anime", null, now, now);
    insRun.run("run_work_recent", "ses_work_recent", "succeeded", "g", "{}", "作品评价", now, now);

    // Existing shared and project sessions (even 0-run) -> MUST stay untouched
    insSes.run("ses_shared_empty", "全局空对话", "g", "shared", null, null, now, now);
    insSes.run("ses_project_empty", "项目空对话", "g", "project", "prj_1", "prj_1", now, now);

    db.prepare("UPDATE schema_meta SET value = '17' WHERE key = 'schemaVersion'").run();
  } finally {
    db.close();
  }
}

describe("schema v18 migration", () => {
  it("keeps PRODUCT_SCHEMA_VERSION and BUILD_SCHEMA_VERSION in sync at 21", () => {
    expect(PRODUCT_SCHEMA_VERSION).toBe(21);
    expect(BUILD_SCHEMA_VERSION).toBe(21);
  });

  it("backs up v17 with sensitive tables scrubbed, backfills 5 tables, cleans 0-run zombies, converts non-empty bound sessions, and is idempotent on reopen", () => {
    const dir = tempDir("migrate");
    seedV17(dir);

    const store = new DrizzleStore({ profileDir: dir, hostId: "open-v18" });
    try {
      expect(store.migration).toMatchObject({
        from: 17,
        to: 21,
        virtualEntry: {
          backfilledAnchors: 2,
          backfilledBookmarks: 2,
          backfilledScreenshots: 2,
          backfilledCaptureEvents: 1,
          backfilledRoughCutClips: 1,
          deletedEmptyBoundSessions: 3,
          convertedBoundSessions: 5,
          seededSessionRefs: 5,
        },
      });

      // Verify premigrate-v17 backup exists, stays at v17, and scrubs agent_requests + dictation_history.
      const backupPath = path.join(dir, "manga.sqlite.premigrate-v17");
      expect(fs.existsSync(backupPath)).toBe(true);
      const backup = new Database(backupPath, { readonly: true });
      try {
        expect((backup.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("17");
        expect(tablesOf(backup)).not.toContain("agent_session_refs");
        expect(columnsOf(backup, "anchors")).not.toContain("work_id");
        expect(backup.prepare("SELECT COUNT(*) AS n FROM agent_requests").get()).toEqual({ n: 0 });
        expect(backup.prepare("SELECT COUNT(*) AS n FROM dictation_history").get()).toEqual({ n: 0 });
        expect(backup.prepare("SELECT COUNT(*) AS n FROM agent_sessions").get()).toEqual({ n: 10 });
      } finally {
        backup.close();
      }

      // Verify 3 new tables exist.
      expect(tablesOf(store.sqlite)).toEqual(expect.arrayContaining(["entry_preferences", "version_time_offsets", "agent_session_refs"]));

      // Verify 5-table backfill values.
      expect(store.sqlite.prepare("SELECT work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms FROM anchors WHERE id = 'anc_vid'").get())
        .toEqual({ work_id: "w_anime", unit_kind: "ordinal", unit_type: "episode", unit_number: 1, unit_label: "第 1 集", source_duration_ms: 1440500 });
      expect(store.sqlite.prepare("SELECT work_id, unit_kind, source_page_index, source_page_count, source_page_hash FROM anchors WHERE id = 'anc_com'").get())
        .toEqual({ work_id: "w_comic", unit_kind: "sole", source_page_index: 1, source_page_count: 3, source_page_hash: "hash-p1" });

      expect(store.sqlite.prepare("SELECT work_id, unit_kind, unit_type, unit_number, source_duration_ms FROM bookmarks WHERE id = 'bm_vid'").get())
        .toEqual({ work_id: "w_anime", unit_kind: "ordinal", unit_type: "episode", unit_number: 1, source_duration_ms: 1440500 });
      expect(store.sqlite.prepare("SELECT work_id, unit_kind, source_page_index, source_page_count FROM bookmarks WHERE id = 'bm_com'").get())
        .toEqual({ work_id: "w_comic", unit_kind: "sole", source_page_index: 1, source_page_count: 3 });

      expect(store.sqlite.prepare("SELECT work_id, unit_kind, unit_type, unit_number, source_duration_ms FROM screenshots WHERE id = 'shot_vid'").get())
        .toEqual({ work_id: "w_anime", unit_kind: "ordinal", unit_type: "episode", unit_number: 1, source_duration_ms: 1440500 });
      expect(store.sqlite.prepare("SELECT work_id, unit_kind, source_page_index, source_page_count, source_page_hash FROM screenshots WHERE id = 'shot_com'").get())
        .toEqual({ work_id: "w_comic", unit_kind: "sole", source_page_index: 2, source_page_count: 3, source_page_hash: "hash-p2" });

      expect(store.sqlite.prepare("SELECT work_id, unit_kind, unit_type, unit_number, source_duration_ms FROM capture_events WHERE session_id = 'cap_1'").get())
        .toEqual({ work_id: "w_anime", unit_kind: "ordinal", unit_type: "episode", unit_number: 1, source_duration_ms: 1440500 });

      expect(store.sqlite.prepare("SELECT work_id, unit_kind, unit_type, unit_number, source_duration_ms FROM rough_cut_clips WHERE id = 'rcc_1'").get())
        .toEqual({ work_id: "w_anime", unit_kind: "ordinal", unit_type: "episode", unit_number: 1, source_duration_ms: 1440500 });

      // Verify zombie bound sessions deleted, non-empty bound sessions converted with zero data loss.
      const remaining = store.sqlite.prepare("SELECT id, kind, target_id, project_id FROM agent_sessions ORDER BY id").all();
      expect(remaining).toEqual([
        { id: "ses_ep_recent", kind: "work", target_id: "w_anime", project_id: null },
        { id: "ses_note_loose", kind: "shared", target_id: null, project_id: null },
        { id: "ses_proj_res", kind: "project", target_id: "prj_1", project_id: "prj_1" },
        { id: "ses_project_empty", kind: "project", target_id: "prj_1", project_id: "prj_1" },
        { id: "ses_shared_empty", kind: "shared", target_id: null, project_id: null },
        { id: "ses_solo_recent", kind: "resource", target_id: "res_solo", project_id: null },
        { id: "ses_work_recent", kind: "work", target_id: "w_anime", project_id: null },
      ]);
      // Runs and messages are 100% preserved.
      expect(store.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_runs").get()).toEqual({ n: 5 });
      expect(store.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_messages").get()).toEqual({ n: 1 });

      // Verify agent_session_refs seeded cleanly.
      const refs = store.sqlite.prepare("SELECT session_id, kind, target_id, work_id, unit_kind, ordinal_type, ordinal_number FROM agent_session_refs ORDER BY session_id").all();
      expect(refs).toEqual([
        { session_id: "ses_ep_recent", kind: "unit", target_id: "res_ep1", work_id: "w_anime", unit_kind: "ordinal", ordinal_type: "episode", ordinal_number: 1 },
        { session_id: "ses_note_loose", kind: "note", target_id: "note_loose", work_id: null, unit_kind: null, ordinal_type: null, ordinal_number: null },
        { session_id: "ses_proj_res", kind: "unit", target_id: "res_ep1", work_id: "w_anime", unit_kind: "ordinal", ordinal_type: "episode", ordinal_number: 1 },
        { session_id: "ses_solo_recent", kind: "resource", target_id: "res_solo", work_id: null, unit_kind: null, ordinal_type: null, ordinal_number: null },
        { session_id: "ses_work_recent", kind: "work", target_id: "w_anime", work_id: "w_anime", unit_kind: null, ordinal_type: null, ordinal_number: null },
      ]);
      expect(store.sqlite.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
    } finally {
      store.close();
    }

    // Second open is a clean no-op.
    const again = new DrizzleStore({ profileDir: dir, hostId: "reopen-v18" });
    try {
      expect(again.migration).toBeNull();
      expect(again.getMeta("schemaVersion")).toBe("21");
      expect(again.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_session_refs").get()).toEqual({ n: 5 });
    } finally {
      again.close();
    }
  });

  it("rolls back to v17 on crash before version publication and completes idempotently on retry", () => {
    const dir = tempDir("crash");
    seedV17(dir);
    const crashed = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", "import { DrizzleStore } from '@manga/storage-drizzle'; new DrizzleStore({ profileDir: process.env.MANGA_MIGRATION_TEST_DIR, hostId: 'crash-v18', crashAt: 'migration-before-version' });"],
      { env: { ...process.env, MANGA_MIGRATION_TEST_DIR: dir }, encoding: "utf8", windowsHide: true, timeout: 60_000 },
    );
    expect(crashed.status, crashed.stderr).toBe(99);
    const raw = new Database(path.join(dir, "manga.sqlite"), { readonly: true });
    try {
      expect((raw.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("17");
      expect(tablesOf(raw)).not.toContain("agent_session_refs");
      expect(columnsOf(raw, "anchors")).not.toContain("work_id");
    } finally {
      raw.close();
    }

    const recovered = new DrizzleStore({ profileDir: dir, hostId: "recover-v18" });
    try {
      expect(recovered.getMeta("schemaVersion")).toBe("21");
      expect(recovered.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_session_refs").get()).toEqual({ n: 5 });
      expect(recovered.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_sessions").get()).toEqual({ n: 7 });
    } finally {
      recovered.close();
    }
  });

  it("rolls back completely on a mid-migration write failure", () => {
    const dir = tempDir("rollback");
    seedV17(dir);
    const db = new Database(path.join(dir, "manga.sqlite"));
    db.exec("CREATE TRIGGER fail_v18_version BEFORE UPDATE ON schema_meta WHEN NEW.key = 'schemaVersion' AND NEW.value = '21' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;");
    db.close();

    expect(() => new DrizzleStore({ profileDir: dir, hostId: "fail-v18" })).toThrow(/simulated failure/);

    const after = new Database(path.join(dir, "manga.sqlite"), { readonly: true });
    try {
      expect((after.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("17");
      expect(tablesOf(after)).not.toContain("agent_session_refs");
      expect(after.prepare("SELECT COUNT(*) AS n FROM agent_sessions").get()).toEqual({ n: 10 });
    } finally {
      after.close();
    }
  });

  it("matches a fresh v18 profile shape and refuses v19 databases", () => {
    const dir = tempDir("shape");
    seedV17(dir);
    const migrated = new DrizzleStore({ profileDir: dir, hostId: "migrated-v18" });
    const fresh = new DrizzleStore({ profileDir: tempDir("fresh"), hostId: "fresh-v18" });
    try {
      expect(tablesOf(fresh.sqlite)).toEqual(tablesOf(migrated.sqlite));
      for (const table of Object.keys(V18_ADDED_COLUMNS)) {
        expect([...columnsOf(fresh.sqlite, table)].sort()).toEqual([...columnsOf(migrated.sqlite, table)].sort());
      }
    } finally {
      migrated.close();
      fresh.close();
    }

    const future = new Database(path.join(dir, "manga.sqlite"));
    future.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schemaVersion'").run(String(PRODUCT_SCHEMA_VERSION + 1));
    future.close();
    try {
      new DrizzleStore({ profileDir: dir, hostId: "future-v19" });
      expect.unreachable("v19 schema must be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(MangaError);
      expect((error as MangaError).code).toBe("API_INCOMPATIBLE");
    }
  });

  it("imports legacy v17 library packages and v12 project packages losslessly with automatic virtual-column backfill", () => {
    const srcDir = tempDir("pkg-src");
    seedV17(srcDir);
    const src = new DrizzleStore({ profileDir: srcDir, hostId: "pkg-src" });
    const libPkgDir = tempDir("lib-pkg");
    let projZipBytes: Buffer;
    try {
      exportLibraryPackage(src, libPkgDir, { includeCovers: false });
      projZipBytes = buildProjectPackage(src, "prj_1").data;
    } finally {
      src.close();
    }

    // 1. Strip v18 virtual columns from library package manifest to simulate a pre-v18 export.
    const manifestPath = path.join(libPkgDir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      anchors: Array<Record<string, unknown>>;
      bookmarks: Array<Record<string, unknown>>;
      captureEvents: Array<Record<string, unknown>>;
    };
    const stripCols = (row: Record<string, unknown>, cols: string[]) => {
      const next = { ...row };
      for (const c of cols) delete next[c];
      return next;
    };
    manifest.anchors = manifest.anchors.map((r) => stripCols(r, V18_ADDED_COLUMNS.anchors!));
    manifest.bookmarks = manifest.bookmarks.map((r) => stripCols(r, V18_ADDED_COLUMNS.bookmarks!));
    manifest.captureEvents = manifest.captureEvents.map((r) => stripCols(r, V18_ADDED_COLUMNS.capture_events!));
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const dstDir = tempDir("pkg-dst");
    const dst = new DrizzleStore({ profileDir: dstDir, hostId: "pkg-dst" });
    try {
      importLibraryPackage(dst, libPkgDir, {
        creative: {
          adoptPage: (_row, preferredId) => preferredId,
          indexExcerpt: () => undefined,
        },
      });
      expect(dst.sqlite.prepare("SELECT work_id, unit_kind, unit_type, unit_number, source_duration_ms FROM anchors WHERE id = 'anc_vid'").get())
        .toEqual({ work_id: "w_anime", unit_kind: "ordinal", unit_type: "episode", unit_number: 1, source_duration_ms: 1440500 });
      expect(dst.sqlite.prepare("SELECT work_id, unit_kind, source_page_index, source_page_count FROM bookmarks WHERE id = 'bm_com'").get())
        .toEqual({ work_id: "w_comic", unit_kind: "sole", source_page_index: 1, source_page_count: 3 });
      expect(dst.sqlite.prepare("SELECT work_id, unit_kind, unit_type, unit_number, source_duration_ms FROM capture_events WHERE session_id = 'cap_1'").get())
        .toEqual({ work_id: "w_anime", unit_kind: "ordinal", unit_type: "episode", unit_number: 1, source_duration_ms: 1440500 });

      // 2. Strip v18 virtual columns from project package rough_cut_clips + set dataVersion = 12, then import.
      const files = unzipSync(projZipBytes);
      const clips = JSON.parse(strFromU8(files["tables/rough_cut_clips.json"]!)) as Array<Record<string, unknown>>;
      const legacyClipsBytes = strToU8(JSON.stringify(clips.map((r) => stripCols(r, V18_ADDED_COLUMNS.rough_cut_clips!))));
      files["tables/rough_cut_clips.json"] = legacyClipsBytes;
      const projManifest = JSON.parse(strFromU8(files["manifest.json"]!)) as {
        dataVersion: number;
        entries: Array<{ path: string; sha256: string; bytes: number }>;
      };
      projManifest.dataVersion = 12;
      const clipEntry = projManifest.entries.find((e) => e.path === "tables/rough_cut_clips.json")!;
      clipEntry.bytes = legacyClipsBytes.length;
      clipEntry.sha256 = createHash("sha256").update(legacyClipsBytes).digest("hex");
      files["manifest.json"] = strToU8(JSON.stringify(projManifest, null, 2));
      const legacyProjPath = path.join(tempDir("legacy-proj"), "legacy-v12.manga-project.zip");
      fs.writeFileSync(legacyProjPath, Buffer.from(zipSync(files)));

      const outcome = importProjectPackage(dst, legacyProjPath, {
        adoptPage: (_row, preferredId) => preferredId,
        indexExcerpt: () => undefined,
      });
      const importedClip = dst.sqlite.prepare(
        "SELECT work_id, unit_kind, unit_type, unit_number, source_duration_ms FROM rough_cut_clips WHERE cut_id IN (SELECT id FROM rough_cuts WHERE project_id = ?)",
      ).get(outcome.projectId);
      expect(importedClip).toEqual({
        work_id: "w_anime",
        unit_kind: "ordinal",
        unit_type: "episode",
        unit_number: 1,
        source_duration_ms: 1440500,
      });
    } finally {
      dst.close();
    }
  });
});
