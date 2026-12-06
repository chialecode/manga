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
  const dir = fs.mkdtempSync(path.join(testTempRoot(), `v19-${prefix}-`));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const tablesOf = (db: Database.Database) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);

/** Seeds a realistic synthetic Schema v18 database with project-scoped work/note/resource sessions, work-less project notes, and sensitive tables. */
function seedV18(dir: string): void {
  new DrizzleStore({ profileDir: dir, hostId: "seed-v19-bootstrap" }).close();
  for (const name of fs.readdirSync(dir)) if (name.includes(".premigrate-")) fs.rmSync(path.join(dir, name), { force: true });
  const db = new Database(path.join(dir, "manga.sqlite"));
  try {
    const now = "2026-12-05T10:00:00.000Z";
    db.prepare("INSERT INTO works(id, title, media_kind, created_at, updated_at) VALUES (?,?,?,?,?)").run("w_a", "测试作品甲", "comic", now, now);
    db.prepare("INSERT INTO works(id, title, media_kind, created_at, updated_at) VALUES (?,?,?,?,?)").run("w_b", "测试作品乙", "novel", now, now);
    db.prepare("INSERT INTO projects(id, name, goal, status, created_at, updated_at) VALUES (?,?,?,?,?,?)").run("prj_1", "混剪项目", "对比两部作品", "active", now, now);

    db.prepare("INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at, ordinal_label, ordinal_number, ordinal_type) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("res_a", "w_a", "novel", "作品甲第一话.txt", "[]", now, "第 1 话", 1, "chapter");
    db.prepare("INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("res_b", "w_b", "novel", "作品乙正文.txt", "[]", now);
    db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("rev_a", "res_a", "fp-a", "v1", JSON.stringify({ normalized: "作品甲正文内容" }), now);
    db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at) VALUES (?,?,?,?,?,?)")
      .run("rev_b", "res_b", "fp-b", "v1", JSON.stringify({ normalized: "作品乙正文内容" }), now);

    // Add both works and a work-less note to prj_1.
    db.prepare("INSERT INTO project_materials(id, project_id, kind, target_id, label, sort_order, added_at, origin) VALUES (?,?,?,?,?,?,?,?)")
      .run("pm_wa", "prj_1", "work", "w_a", "测试作品甲", 0, now, "manual");
    db.prepare("INSERT INTO project_materials(id, project_id, kind, target_id, label, sort_order, added_at, origin) VALUES (?,?,?,?,?,?,?,?)")
      .run("pm_wb", "prj_1", "work", "w_b", "测试作品乙", 1, now, "manual");

    db.prepare("INSERT INTO content_objects(id, type, owner_module_id, scope_json, schema_version, revision, title, payload_json, attachment_ids_json, preview_json, created_at, updated_at, work_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("note_proj_loose", "notes.document", "manga.notes", JSON.stringify({ kind: "library", resourceId: null }), 1, 1, "项目大纲随手记", JSON.stringify({ blocks: [{ id: "b1", type: "paragraph", text: "开场结构想法" }] }), "[]", JSON.stringify({ text: "开场结构想法" }), now, now, null);
    db.prepare("INSERT INTO content_objects(id, type, owner_module_id, scope_json, schema_version, revision, title, payload_json, attachment_ids_json, preview_json, created_at, updated_at, work_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("note_of_wa", "notes.document", "manga.notes", JSON.stringify({ kind: "library", resourceId: null }), 1, 1, "作品甲人物表", JSON.stringify({ blocks: [{ id: "b1", type: "paragraph", text: "主角动机" }] }), "[]", JSON.stringify({ text: "主角动机" }), now, now, "w_a");
    db.prepare("INSERT INTO project_materials(id, project_id, kind, target_id, label, sort_order, added_at, origin) VALUES (?,?,?,?,?,?,?,?)")
      .run("pm_note_loose", "prj_1", "note", "note_proj_loose", "项目大纲随手记", 2, now, "manual");
    db.prepare("INSERT INTO project_materials(id, project_id, kind, target_id, label, sort_order, added_at, origin) VALUES (?,?,?,?,?,?,?,?)")
      .run("pm_note_wa", "prj_1", "note", "note_of_wa", "作品甲人物表", 3, now, "manual");

    // Sensitive local-only rows that premigrate-v18 backup must scrub.
    db.prepare("INSERT INTO agent_requests(id, run_id, step, kind, status, started_at) VALUES (?,?,?,?,?,?)")
      .run("req_secret", "run_pw", 1, "model", "ok", now);
    db.prepare("INSERT INTO dictation_history(id, work_id, engine_kind, engine_id, model_id, polish_mode, raw_text, corrected_text, final_text, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run("dict_secret", "w_a", "local", "sherpa", "m", "off", "secret raw", "secret", "secret", now);

    // Sessions in v18:
    const insSes = db.prepare("INSERT INTO agent_sessions(id, title, grant_handle, kind, target_id, project_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)");
    const insRun = db.prepare("INSERT INTO agent_runs(id, session_id, status, grant_handle, budget_json, input_text, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)");
    const insMsg = db.prepare("INSERT INTO agent_messages(id, run_id, role, text, created_at) VALUES (?,?,?,?,?)");

    // 1. Project-scoped work session (title does NOT yet include work title -> should annotate)
    insSes.run("ses_proj_work", "角色分析", "g", "work", "w_a", "prj_1", now, now);
    insRun.run("run_pw", "ses_proj_work", "succeeded", "g", "{}", "聊聊作品甲的角色", now, now);
    insMsg.run("msg_pw_u", "run_pw", "user", "聊聊作品甲的角色", now);
    insMsg.run("msg_pw_a", "run_pw", "assistant", "作品甲主角成长线很清晰。", now);
    db.prepare("INSERT INTO schema_meta(key, value) VALUES (?, ?)").run("conversation.choice.ses_proj_work", JSON.stringify({ connectionId: null, reasoningEffort: "medium" }));
    db.prepare("INSERT INTO schema_meta(key, value) VALUES (?, ?)").run("conversation.current.entry.work:w_a", "ses_proj_work");

    // 2. Project-scoped work session whose title ALREADY contains the work title -> must NOT double-annotate
    insSes.run("ses_proj_work_named", "测试作品甲 伏笔整理", "g", "work", "w_a", "prj_1", now, now);
    insRun.run("run_pwn", "ses_proj_work_named", "succeeded", "g", "{}", "伏笔有哪些", now, now);

    // 3. Project-scoped note session -> becomes project conversation with original note title & note ref
    insSes.run("ses_proj_note", "展开讨论", "g", "note", "note_proj_loose", "prj_1", now, now);
    insRun.run("run_pn", "ses_proj_note", "succeeded", "g", "{}", "帮我扩写", now, now);

    // 4. Project-scoped resource session -> becomes project conversation with unit ref
    insSes.run("ses_proj_res", "第一话节奏", "g", "resource", "res_a", "prj_1", now, now);
    insRun.run("run_pr", "ses_proj_res", "succeeded", "g", "{}", "分析节奏", now, now);

    // 5. Stray outside-project note sessions (one on work, one work-less)
    insSes.run("ses_note_wa", "关于人物表", "g", "note", "note_of_wa", null, now, now);
    insSes.run("ses_note_loose", "关于随手记", "g", "note", "note_proj_loose", null, now, now);

    // 6. Outside-project work session & normal project session -> MUST stay untouched
    insSes.run("ses_recent_work", "日常看作品甲", "g", "work", "w_a", null, now, now);
    insRun.run("run_rw", "ses_recent_work", "succeeded", "g", "{}", "随便聊聊", now, now);
    insSes.run("ses_proj_native", "项目总对话", "g", "project", "prj_1", "prj_1", now, now);
    db.prepare("INSERT INTO schema_meta(key, value) VALUES (?, ?)").run("conversation.current.project.prj_1", "ses_proj_native");

    // Pending proposal on ses_proj_work -> stays intact because session remains in prj_1
    db.prepare("INSERT INTO agent_proposals(id, session_id, run_id, project_id, kind, command_id, input_json, preview_json, target_json, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run("prop_1", "ses_proj_work", "run_pw", "prj_1", "rename", "project.update", "{}", JSON.stringify({ title: "重命名项目", lines: [] }), "{}", "pending", now);

    db.prepare("UPDATE schema_meta SET value = '18' WHERE key = 'schemaVersion'").run();
  } finally {
    db.close();
  }
}

describe("schema v19 migration (A-152, A-157)", () => {
  it("keeps PRODUCT_SCHEMA_VERSION and BUILD_SCHEMA_VERSION in sync at 20", () => {
    expect(PRODUCT_SCHEMA_VERSION).toBe(20);
    expect(BUILD_SCHEMA_VERSION).toBe(20);
  });

  it("backs up v18 with sensitive tables scrubbed, converts project work/note/resource sessions losslessly, preserves work-less notes, and is idempotent", () => {
    const dir = tempDir("migrate");
    seedV18(dir);

    const store = new DrizzleStore({ profileDir: dir, hostId: "open-v19" });
    try {
      expect(store.migration).toMatchObject({
        from: 18,
        to: 20,
        ownership: {
          convertedProjectSessions: 4,
          convertedNoteSessions: 2,
          annotatedSessionTitles: 3,
          seededSessionRefs: 6,
          clearedCurrentPointers: 1,
        },
      });
      expect(store.getMeta("schemaVersion")).toBe("20");

      // premigrate-v18 backup exists at v18 with agent_requests & dictation_history scrubbed.
      const backupPath = path.join(dir, "manga.sqlite.premigrate-v18");
      expect(fs.existsSync(backupPath)).toBe(true);
      const backup = new Database(backupPath, { readonly: true });
      try {
        expect((backup.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("18");
        expect(backup.prepare("SELECT COUNT(*) AS n FROM agent_requests").get()).toEqual({ n: 0 });
        expect(backup.prepare("SELECT COUNT(*) AS n FROM dictation_history").get()).toEqual({ n: 0 });
        expect(backup.prepare("SELECT kind FROM agent_sessions WHERE id = 'ses_proj_work'").get()).toEqual({ kind: "work" });
      } finally {
        backup.close();
      }

      // Converted session scopes and titles.
      const rows = store.sqlite.prepare("SELECT id, title, kind, target_id, project_id FROM agent_sessions ORDER BY id").all();
      expect(rows).toEqual([
        { id: "ses_note_loose", title: "关于随手记", kind: "shared", target_id: null, project_id: null },
        { id: "ses_note_wa", title: "关于人物表", kind: "work", target_id: "w_a", project_id: null },
        { id: "ses_proj_native", title: "项目总对话", kind: "project", target_id: "prj_1", project_id: "prj_1" },
        { id: "ses_proj_note", title: "展开讨论（原：项目大纲随手记）", kind: "project", target_id: "prj_1", project_id: "prj_1" },
        { id: "ses_proj_res", title: "第一话节奏（原：测试作品甲）", kind: "project", target_id: "prj_1", project_id: "prj_1" },
        { id: "ses_proj_work", title: "角色分析（原：测试作品甲）", kind: "project", target_id: "prj_1", project_id: "prj_1" },
        { id: "ses_proj_work_named", title: "测试作品甲 伏笔整理", kind: "project", target_id: "prj_1", project_id: "prj_1" },
        { id: "ses_recent_work", title: "日常看作品甲", kind: "work", target_id: "w_a", project_id: null },
      ]);

      // All runs, messages, proposals, and per-session model choices preserved.
      expect(store.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_runs").get()).toEqual({ n: 5 });
      expect(store.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_messages").get()).toEqual({ n: 2 });
      expect(store.sqlite.prepare("SELECT status FROM agent_proposals WHERE id = 'prop_1'").get()).toEqual({ status: "pending" });
      expect(store.getMeta("conversation.choice.ses_proj_work")).toContain("medium");

      // Stale entry pointer cleared; existing valid project pointer preserved.
      expect(store.getMeta("conversation.current.entry.work:w_a")).toBe("");
      expect(store.getMeta("conversation.current.project.prj_1")).toBe("ses_proj_native");

      // Seeded agent_session_refs match original targets.
      const refs = store.sqlite.prepare("SELECT session_id, kind, target_id, work_id FROM agent_session_refs ORDER BY session_id").all();
      expect(refs).toEqual([
        { session_id: "ses_note_loose", kind: "note", target_id: "note_proj_loose", work_id: null },
        { session_id: "ses_note_wa", kind: "note", target_id: "note_of_wa", work_id: "w_a" },
        { session_id: "ses_proj_note", kind: "note", target_id: "note_proj_loose", work_id: null },
        { session_id: "ses_proj_res", kind: "unit", target_id: "res_a", work_id: "w_a" },
        { session_id: "ses_proj_work", kind: "work", target_id: "w_a", work_id: "w_a" },
        { session_id: "ses_proj_work_named", kind: "work", target_id: "w_a", work_id: "w_a" },
      ]);

      // Work-less project note stays in project_materials and content_objects (never auto-converted).
      expect(store.sqlite.prepare("SELECT id FROM project_materials WHERE id = 'pm_note_loose'").get()).toEqual({ id: "pm_note_loose" });
      expect(store.sqlite.prepare("SELECT COUNT(*) AS n FROM drafts").get()).toEqual({ n: 0 });
    } finally {
      store.close();
    }

    // Reopening is idempotent.
    const again = new DrizzleStore({ profileDir: dir, hostId: "reopen-v19" });
    try {
      expect(again.migration).toBeNull();
      expect(again.getMeta("schemaVersion")).toBe("20");
      expect(again.sqlite.prepare("SELECT title FROM agent_sessions WHERE id = 'ses_proj_work'").get()).toEqual({ title: "角色分析（原：测试作品甲）" });
      expect(again.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_session_refs").get()).toEqual({ n: 6 });
    } finally {
      again.close();
    }
  });

  it("after upgrading v18->v19, converted project conversation reads other works in the project and work-less note appears in 随手记 & pendingNotes", async () => {
    const root = tempDir("app-retest");
    seedV18(path.join(root, "data"));
    const ctx = await startApp({ profileRoot: root });
    try {
      const call = async <T,>(commandId: string, input: Record<string, unknown>, key: string): Promise<T> => {
        const res = await ctx.app.call(ctx.actor, { commandId, idempotencyKey: key, input }, ctx.grant.handle);
        if (res.status !== "ok") throw new Error(`${commandId} failed: ${res.error.code} ${res.error.message}`);
        return res.value as T;
      };

      // ProjectHome pendingNotes detects ONLY the work-less note (not note_of_wa).
      const detail = await call<{ pendingNotes: Array<{ objectId: string; title: string }> }>("project.get", { projectId: "prj_1" }, "k1");
      expect(detail.pendingNotes.map((n) => n.objectId)).toEqual(["note_proj_loose"]);

      // Note view lists note_proj_loose under "随手记" and note_of_wa under "测试作品甲".
      const noteSidebar = await call<{ groups: Array<{ kind: string; name: string; sections: Array<{ items: Array<{ open: { id: string } }> }> }> }>(
        "workspace.sidebar", { view: "note" }, "k2",
      );
      expect(noteSidebar.groups.find((g) => g.kind === "scratchpad")?.sections[0]!.items.map((i) => i.open.id)).toEqual(["note_proj_loose"]);

      // Converted project conversation now appears under project scope and its next run snapshot includes BOTH works in the project (w_a and w_b).
      const history = await call<{ items: Array<{ sessionId: string; title: string }> }>("conversation.history", { scope: { kind: "project", id: "prj_1" } }, "k3");
      expect(history.items.some((i) => i.sessionId === "ses_proj_work" && i.title === "角色分析（原：测试作品甲）")).toBe(true);

      const sent = await call<{ runId: string }>("agent.send", { sessionId: "ses_proj_work", text: "对比一下作品甲和作品乙" }, "k4");
      const snapRow = ctx.app.store.sqlite.prepare("SELECT snapshot_json FROM agent_runs WHERE id = ?").get(sent.runId) as { snapshot_json: string };
      const snap = JSON.parse(snapRow.snapshot_json) as { contextId: string | null; materials: Array<{ resourceId: string }> };
      expect(snap.contextId).toBe("prj_1");
      expect(snap.materials.map((m) => m.resourceId)).toEqual(expect.arrayContaining(["res_a", "res_b"]));
    } finally {
      ctx.app.close();
    }
  });

  it("recovers cleanly after interruption before schemaVersion write, rolls back on mid-migration failure, matches fresh v20 shape, and refuses v21", () => {
    // 1. Interruption before schemaVersion update
    const crashDir = tempDir("crash");
    seedV18(crashDir);
    expect(() => new DrizzleStore({ profileDir: crashDir, hostId: "crash-v19", crashAt: "migration-before-version" })).toThrow();
    const mid = new Database(path.join(crashDir, "manga.sqlite"), { readonly: true });
    try {
      expect((mid.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("18");
      expect(mid.prepare("SELECT kind, title FROM agent_sessions WHERE id = 'ses_proj_work'").get()).toEqual({ kind: "work", title: "角色分析" });
    } finally {
      mid.close();
    }
    const recovered = new DrizzleStore({ profileDir: crashDir, hostId: "recover-v19" });
    try {
      expect(recovered.getMeta("schemaVersion")).toBe("20");
      expect(recovered.sqlite.prepare("SELECT kind, title FROM agent_sessions WHERE id = 'ses_proj_work'").get()).toEqual({ kind: "project", title: "角色分析（原：测试作品甲）" });
      expect(recovered.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_session_refs").get()).toEqual({ n: 6 });
    } finally {
      recovered.close();
    }

    // 2. Rollback on mid-migration failure
    const failDir = tempDir("rollback");
    seedV18(failDir);
    const db = new Database(path.join(failDir, "manga.sqlite"));
    db.exec("CREATE TRIGGER fail_v19 BEFORE UPDATE ON schema_meta WHEN NEW.key = 'schemaVersion' AND NEW.value = '20' BEGIN SELECT RAISE(ABORT, 'simulated v19 failure'); END;");
    db.close();
    expect(() => new DrizzleStore({ profileDir: failDir, hostId: "fail-v19" })).toThrow(/simulated v19 failure/);
    const afterFail = new Database(path.join(failDir, "manga.sqlite"));
    try {
      expect((afterFail.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as { value: string }).value).toBe("18");
      expect(afterFail.prepare("SELECT kind, title FROM agent_sessions WHERE id = 'ses_proj_work'").get()).toEqual({ kind: "work", title: "角色分析" });
      afterFail.exec("DROP TRIGGER fail_v19");
    } finally {
      afterFail.close();
    }
    const retried = new DrizzleStore({ profileDir: failDir, hostId: "retry-v19" });
    try {
      expect(retried.getMeta("schemaVersion")).toBe("20");
    } finally {
      retried.close();
    }

    // 3. Fresh v19 parity + v20 rejection
    const freshDir = tempDir("fresh");
    const fresh = new DrizzleStore({ profileDir: freshDir, hostId: "fresh-v19" });
    const migrated = new DrizzleStore({ profileDir: failDir, hostId: "shape-v19" });
    try {
      expect(tablesOf(fresh.sqlite)).toEqual(tablesOf(migrated.sqlite));
    } finally {
      fresh.close();
      migrated.close();
    }

    const future = new Database(path.join(failDir, "manga.sqlite"));
    future.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schemaVersion'").run(String(PRODUCT_SCHEMA_VERSION + 1));
    future.close();
    try {
      new DrizzleStore({ profileDir: failDir, hostId: "future-newer" });
      expect.unreachable("newer schema must be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(MangaError);
      expect((error as MangaError).code).toBe("API_INCOMPATIBLE");
    }
  });

  it("imports legacy v18 project and library packages cleanly (preserving work-less project note references) and refuses v21 packages", () => {
    const srcDir = tempDir("pkg-src");
    seedV18(srcDir);
    const src = new DrizzleStore({ profileDir: srcDir, hostId: "pkg-src" });
    const libPkgDir = tempDir("lib-pkg");
    let projZipBytes: Buffer;
    try {
      exportLibraryPackage(src, libPkgDir, { includeCovers: false });
      const built = buildProjectPackage(src, "prj_1");
      expect(built.manifest.dataVersion).toBe(20);
      projZipBytes = built.data;
    } finally {
      src.close();
    }

    // Rewrite project package manifest dataVersion to 18 (legacy v18 package) and import into fresh v20 store.
    const filesV18 = unzipSync(projZipBytes);
    const manifestV18 = JSON.parse(strFromU8(filesV18["manifest.json"]!)) as { dataVersion: number };
    manifestV18.dataVersion = 18;
    filesV18["manifest.json"] = strToU8(JSON.stringify(manifestV18, null, 2));
    const v18ZipPath = path.join(tempDir("v18-zip"), "legacy-v18.manga-project.zip");
    fs.writeFileSync(v18ZipPath, Buffer.from(zipSync(filesV18)));

    // Rewrite manifest dataVersion to 21 -> must be refused as newer.
    const filesFuture = unzipSync(projZipBytes);
    const manifestFuture = JSON.parse(strFromU8(filesFuture["manifest.json"]!)) as { dataVersion: number };
    manifestFuture.dataVersion = 21;
    filesFuture["manifest.json"] = strToU8(JSON.stringify(manifestFuture, null, 2));
    const futureZipPath = path.join(tempDir("v21-zip"), "future-v21.manga-project.zip");
    fs.writeFileSync(futureZipPath, Buffer.from(zipSync(filesFuture)));

    const dstDir = tempDir("pkg-dst");
    const dst = new DrizzleStore({ profileDir: dstDir, hostId: "pkg-dst" });
    try {
      importLibraryPackage(dst, libPkgDir, {
        creative: { adoptPage: (_row, preferredId) => preferredId, indexExcerpt: () => undefined },
      });
      const imported = importProjectPackage(dst, v18ZipPath, {
        adoptPage: (_row, preferredId) => preferredId,
        indexExcerpt: () => undefined,
      });
      expect(dst.sqlite.prepare("SELECT target_id FROM project_materials WHERE project_id = ? AND kind = 'note'").all(imported.projectId))
        .toEqual(expect.arrayContaining([{ target_id: "note_proj_loose" }]));
      expect(() => importProjectPackage(dst, futureZipPath, {
        adoptPage: (_row, preferredId) => preferredId,
        indexExcerpt: () => undefined,
      })).toThrow(/newer version/);
    } finally {
      dst.close();
    }
  });
});
