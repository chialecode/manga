import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { exportLibraryPackage, importLibraryPackage } from "@manga/app-core";
import { BUILD_SCHEMA_VERSION, MangaError } from "@manga/contracts";
import { DrizzleStore, PRODUCT_SCHEMA_VERSION } from "@manga/storage-drizzle";
import { buildProjectPackage, importProjectPackage } from "../../packages/app-core/src/creative/project-package.ts";
import { startApp } from "../helpers/app.ts";
import { testTempRoot } from "../helpers/global-temp.ts";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(testTempRoot(), `v20-${prefix}-`));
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

/** Seeds a realistic synthetic Schema v19 database (without `tags_json` on `screenshots` / `capture_sessions`). */
function seedV19(dir: string): void {
  new DrizzleStore({ profileDir: dir, hostId: "seed-v19-bootstrap" }).close();
  for (const name of fs.readdirSync(dir)) if (name.includes(".premigrate-")) fs.rmSync(path.join(dir, name), { force: true });
  const db = new Database(path.join(dir, "manga.sqlite"));
  try {
    const now = "2026-12-06T08:00:00.000Z";
    db.exec("ALTER TABLE screenshots DROP COLUMN tags_json");
    db.exec("ALTER TABLE capture_sessions DROP COLUMN tags_json");

    db.prepare("INSERT INTO works(id, title, media_kind, created_at, updated_at) VALUES (?,?,?,?,?)").run("w_1", "迁移测试动画", "video", now, now);
    db.prepare("INSERT INTO projects(id, name, goal, status, created_at, updated_at) VALUES (?,?,?,?,?,?)").run("prj_1", "迁移测试项目", "验证标签升级", "active", now, now);
    db.prepare("INSERT INTO project_materials(id, project_id, kind, target_id, label, sort_order, added_at, origin) VALUES (?,?,?,?,?,?,?,?)")
      .run("pm_w1", "prj_1", "work", "w_1", "迁移测试动画", 0, now, "manual");
    db.prepare("INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at, ordinal_label, ordinal_number, ordinal_type) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("res_1", "w_1", "video", "第 1 话.mp4", "[]", now, "第 1 话", 1, "episode");
    db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("rev_1", "res_1", "fp-1", "v1", JSON.stringify({ durationMs: 120_000 }), now);

    db.prepare("INSERT INTO work_folders(id, owner_kind, owner_id, media_kind, rel_dir, title, created_at) VALUES (?,?,?,?,?,?,?)")
      .run("wf_dir_1", "resource", "res_1", "video", "未分类/迁移测试动画", "迁移测试动画", now);
    db.prepare("INSERT INTO work_files(id, folder_id, work_id, resource_id, kind, sub_dir, file_name, ref_kind, ref_id, bytes, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run("wf_1", "wf_dir_1", "w_1", "res_1", "screenshot", "截图", "shot-1.png", "screenshot", "shot_legacy", 128, now);
    db.prepare(
      `INSERT INTO screenshots(id, title, file_id, resource_id, resource_revision_id, work_id, media_kind, position_ms, width, height, format, subtitle_text, meta_json, captured_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run("shot_legacy", "第 1 话 · 00:12", "wf_1", "res_1", "rev_1", "w_1", "video", 12_000, 1280, 720, "png", "旧截图台词", JSON.stringify({ work: "迁移测试动画" }), now);

    db.prepare(
      `INSERT INTO capture_sessions(id, clock_json, status, created_at, mode, retention, audio_state, stage, duration_ms, work_id, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run("cap_legacy", JSON.stringify({ domainId: "clk_1", startedAtMs: 0, sampleRate: 16000 }), "stopped", now, "toggle", "discard", "cleaned", "done", 8000, "w_1", now);

    db.prepare(
      `INSERT INTO content_objects(id, type, owner_module_id, scope_json, schema_version, revision, title, payload_json, tags_json, attachment_ids_json, preview_json, created_at, updated_at, work_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run("note_legacy", "notes.document", "manga.notes", JSON.stringify({ kind: "library", resourceId: "res_1" }), 1, 1, "旧版笔记", JSON.stringify({ blocks: [{ id: "b1", type: "paragraph", text: "老笔记正文" }] }), JSON.stringify(["历史伏笔"]), "[]", JSON.stringify({ text: "老笔记正文" }), now, now, "w_1");

    // Sensitive local-only rows that premigrate-v19 backup must scrub.
    db.prepare("INSERT INTO agent_requests(id, run_id, step, kind, status, started_at) VALUES (?,?,?,?,?,?)")
      .run("req_secret", "run_1", 1, "model", "ok", now);
    db.prepare("INSERT INTO dictation_history(id, work_id, engine_kind, engine_id, model_id, polish_mode, raw_text, corrected_text, final_text, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run("dict_secret", "w_1", "local", "sherpa", "m", "off", "secret raw", "secret", "secret", now);

    db.prepare("UPDATE schema_meta SET value = '19' WHERE key = 'schemaVersion'").run();
  } finally {
    db.close();
  }
}

describe("schema v20 migration (A-154, #192)", () => {
  it("keeps PRODUCT_SCHEMA_VERSION and BUILD_SCHEMA_VERSION in sync at 21", () => {
    expect(PRODUCT_SCHEMA_VERSION).toBe(22);
    expect(BUILD_SCHEMA_VERSION).toBe(22);
  });

  it("backs up v19 with sensitive tables scrubbed, adds tags_json to screenshots and capture_sessions, preserves existing rows, and is idempotent", () => {
    const dir = tempDir("migrate");
    seedV19(dir);

    const store = new DrizzleStore({ profileDir: dir, hostId: "open-v20" });
    try {
      expect(store.migration).toMatchObject({
        from: 19,
        to: 22,
        mediaTags: {
          addedColumns: 2,
        },
      });
      expect(store.getMeta("schemaVersion")).toBe("22");

      const backupPath = path.join(dir, "manga.sqlite.premigrate-v19");
      expect(fs.existsSync(backupPath)).toBe(true);
      const backup = new Database(backupPath, { readonly: true });
      try {
        expect((backup.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("19");
        expect(backup.prepare("SELECT COUNT(*) AS n FROM agent_requests").get()).toEqual({ n: 0 });
        expect(backup.prepare("SELECT COUNT(*) AS n FROM dictation_history").get()).toEqual({ n: 0 });
        expect(columnsOf(backup, "screenshots")).not.toContain("tags_json");
        expect(columnsOf(backup, "capture_sessions")).not.toContain("tags_json");
      } finally {
        backup.close();
      }

      expect(store.sqlite.prepare("SELECT id, tags_json FROM screenshots WHERE id = 'shot_legacy'").get()).toEqual({ id: "shot_legacy", tags_json: "[]" });
      expect(store.sqlite.prepare("SELECT id, tags_json FROM capture_sessions WHERE id = 'cap_legacy'").get()).toEqual({ id: "cap_legacy", tags_json: "[]" });
      expect(store.sqlite.prepare("SELECT id, tags_json FROM content_objects WHERE id = 'note_legacy'").get()).toEqual({ id: "note_legacy", tags_json: JSON.stringify(["历史伏笔"]) });
    } finally {
      store.close();
    }

    const again = new DrizzleStore({ profileDir: dir, hostId: "reopen-v20" });
    try {
      expect(again.migration).toBeNull();
      expect(again.getMeta("schemaVersion")).toBe("22");
      expect(again.sqlite.prepare("SELECT tags_json FROM screenshots WHERE id = 'shot_legacy'").get()).toEqual({ tags_json: "[]" });
      expect(again.sqlite.prepare("SELECT tags_json FROM capture_sessions WHERE id = 'cap_legacy'").get()).toEqual({ tags_json: "[]" });
    } finally {
      again.close();
    }
  });

  it("after upgrading v19->v20, existing note tags surface in tags.recent and legacy screenshots/recordings can be tagged immediately", async () => {
    const root = tempDir("app-retest");
    seedV19(path.join(root, "data"));
    const ctx = await startApp({ profileRoot: root });
    try {
      const call = async <T,>(commandId: string, input: Record<string, unknown>, key: string): Promise<T> => {
        const res = await ctx.app.call(ctx.actor, { commandId, idempotencyKey: key, input }, ctx.grant.handle);
        if (res.status !== "ok") throw new Error(`${commandId} failed: ${res.error.code} ${res.error.message}`);
        return res.value as T;
      };

      const initialRecent = await call<{ tags: string[] }>("tags.recent", {}, "k1");
      expect(initialRecent.tags).toEqual(["历史伏笔"]);

      const shotTagged = await call<{ screenshot: { id: string; tags: string[] } }>("screenshot.tags", { screenshotId: "shot_legacy", tags: ["作画"] }, "k2");
      expect(shotTagged.screenshot.tags).toEqual(["作画"]);

      const capTagged = await call<{ session: { id: string; tags: string[] } }>("capture.tags", { sessionId: "cap_legacy", tags: ["配乐"] }, "k3");
      expect(capTagged.session.tags).toEqual(["配乐"]);

      const updatedRecent = await call<{ tags: string[] }>("tags.recent", {}, "k4");
      expect(updatedRecent.tags.slice(0, 3)).toEqual(["配乐", "作画", "历史伏笔"]);
    } finally {
      ctx.app.close();
    }
  });

  it("recovers cleanly after interruption before schemaVersion write, rolls back on mid-migration failure, matches fresh v20 shape, and refuses v21", () => {
    // 1. Crash before schemaVersion publication
    const crashDir = tempDir("crash");
    seedV19(crashDir);
    expect(() => new DrizzleStore({ profileDir: crashDir, hostId: "crash-v20", crashAt: "migration-before-version" })).toThrow();
    const mid = new Database(path.join(crashDir, "manga.sqlite"), { readonly: true });
    try {
      expect((mid.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("19");
      expect(columnsOf(mid, "screenshots")).not.toContain("tags_json");
      expect(columnsOf(mid, "capture_sessions")).not.toContain("tags_json");
    } finally {
      mid.close();
    }
    const recovered = new DrizzleStore({ profileDir: crashDir, hostId: "recover-v20" });
    try {
      expect(recovered.getMeta("schemaVersion")).toBe("22");
      expect(columnsOf(recovered.sqlite, "screenshots")).toContain("tags_json");
      expect(columnsOf(recovered.sqlite, "capture_sessions")).toContain("tags_json");
    } finally {
      recovered.close();
    }

    // 2. Rollback on mid-migration trigger failure
    const failDir = tempDir("rollback");
    seedV19(failDir);
    const db = new Database(path.join(failDir, "manga.sqlite"));
    db.exec("CREATE TRIGGER fail_v20 BEFORE UPDATE ON schema_meta WHEN NEW.key = 'schemaVersion' AND NEW.value = '22' BEGIN SELECT RAISE(ABORT, 'simulated v20 failure'); END;");
    db.close();
    expect(() => new DrizzleStore({ profileDir: failDir, hostId: "fail-v20" })).toThrow(/simulated v20 failure/);
    const afterFail = new Database(path.join(failDir, "manga.sqlite"));
    try {
      expect((afterFail.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("19");
      expect(columnsOf(afterFail, "screenshots")).not.toContain("tags_json");
      afterFail.exec("DROP TRIGGER fail_v20");
    } finally {
      afterFail.close();
    }
    const retried = new DrizzleStore({ profileDir: failDir, hostId: "retry-v20" });
    try {
      expect(retried.getMeta("schemaVersion")).toBe("22");
    } finally {
      retried.close();
    }

    // 3. Fresh v20 shape parity + v21 rejection
    const freshDir = tempDir("fresh");
    const fresh = new DrizzleStore({ profileDir: freshDir, hostId: "fresh-v20" });
    const migrated = new DrizzleStore({ profileDir: failDir, hostId: "shape-v20" });
    try {
      expect(tablesOf(fresh.sqlite)).toEqual(tablesOf(migrated.sqlite));
      expect(columnsOf(fresh.sqlite, "screenshots")).toEqual(columnsOf(migrated.sqlite, "screenshots"));
      expect(columnsOf(fresh.sqlite, "capture_sessions")).toEqual(columnsOf(migrated.sqlite, "capture_sessions"));
    } finally {
      fresh.close();
      migrated.close();
    }

    const future = new Database(path.join(failDir, "manga.sqlite"));
    future.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schemaVersion'").run(String(PRODUCT_SCHEMA_VERSION + 1));
    future.close();
    try {
      new DrizzleStore({ profileDir: failDir, hostId: "future-v21" });
      expect.unreachable("v21 schema must be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(MangaError);
      expect((error as MangaError).code).toBe("API_INCOMPATIBLE");
    }
  });

  it("imports legacy v19 library/project packages without capture tags_json, round-trips v20 capture tags, and refuses v22 packages", () => {
    const srcDir = tempDir("pkg-src");
    seedV19(srcDir);
    const src = new DrizzleStore({ profileDir: srcDir, hostId: "pkg-src" });
    const v20PkgDir = tempDir("lib-pkg-v20");
    const legacyPkgDir = tempDir("lib-pkg-v19");
    let projZipBytes: Buffer;
    try {
      src.sqlite.prepare("UPDATE capture_sessions SET tags_json = ? WHERE id = 'cap_legacy'").run(JSON.stringify(["配乐", "转场"]));
      exportLibraryPackage(src, v20PkgDir, { includeCovers: false });
      exportLibraryPackage(src, legacyPkgDir, { includeCovers: false });
      const built = buildProjectPackage(src, "prj_1");
      expect(built.manifest.dataVersion).toBe(22);
      projZipBytes = built.data;
    } finally {
      src.close();
    }

    // Strip `tags_json` from captures in legacyPkgDir to simulate a genuine v19 export package.
    const legacyManifestPath = path.join(legacyPkgDir, "manifest.json");
    const legacyManifest = JSON.parse(fs.readFileSync(legacyManifestPath, "utf8")) as { captures: Array<Record<string, unknown>> };
    expect(legacyManifest.captures.length).toBeGreaterThan(0);
    for (const capture of legacyManifest.captures) delete capture.tags_json;
    fs.writeFileSync(legacyManifestPath, JSON.stringify(legacyManifest, null, 2));

    // Rewrite project package manifest to v19 (accepted) and v22 (refused).
    const filesV19 = unzipSync(projZipBytes);
    const manifestV19 = JSON.parse(strFromU8(filesV19["manifest.json"]!)) as { dataVersion: number };
    manifestV19.dataVersion = 19;
    filesV19["manifest.json"] = strToU8(JSON.stringify(manifestV19, null, 2));
    const v19ZipPath = path.join(tempDir("v19-zip"), "legacy-v19.manga-project.zip");
    fs.writeFileSync(v19ZipPath, Buffer.from(zipSync(filesV19)));

    const filesFuture = unzipSync(projZipBytes);
    const manifestFuture = JSON.parse(strFromU8(filesFuture["manifest.json"]!)) as { dataVersion: number };
    manifestFuture.dataVersion = PRODUCT_SCHEMA_VERSION + 1;
    filesFuture["manifest.json"] = strToU8(JSON.stringify(manifestFuture, null, 2));
    const v22ZipPath = path.join(tempDir("v22-zip"), "future-project.manga-project.zip");
    fs.writeFileSync(v22ZipPath, Buffer.from(zipSync(filesFuture)));

    const dstLegacyDir = tempDir("pkg-dst-v19");
    const dstLegacy = new DrizzleStore({ profileDir: dstLegacyDir, hostId: "pkg-dst-v19" });
    try {
      importLibraryPackage(dstLegacy, legacyPkgDir, {
        creative: { adoptPage: (_row, preferredId) => preferredId, indexExcerpt: () => undefined },
      });
      expect(dstLegacy.sqlite.prepare("SELECT tags_json FROM capture_sessions WHERE id = 'cap_legacy'").get()).toEqual({ tags_json: "[]" });
      const imported = importProjectPackage(dstLegacy, v19ZipPath, {
        adoptPage: (_row, preferredId) => preferredId,
        indexExcerpt: () => undefined,
      });
      expect(imported.projectId).toBeTruthy();
      expect(() => importProjectPackage(dstLegacy, v22ZipPath, {
        adoptPage: (_row, preferredId) => preferredId,
        indexExcerpt: () => undefined,
      })).toThrow(/newer version/);
    } finally {
      dstLegacy.close();
    }

    const dstV20Dir = tempDir("pkg-dst-v20");
    const dstV20 = new DrizzleStore({ profileDir: dstV20Dir, hostId: "pkg-dst-v20" });
    try {
      importLibraryPackage(dstV20, v20PkgDir, {
        creative: { adoptPage: (_row, preferredId) => preferredId, indexExcerpt: () => undefined },
      });
      expect(dstV20.sqlite.prepare("SELECT tags_json FROM capture_sessions WHERE id = 'cap_legacy'").get()).toEqual({ tags_json: JSON.stringify(["配乐", "转场"]) });
    } finally {
      dstV20.close();
    }
  });
});
