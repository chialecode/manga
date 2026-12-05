import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SHELL_PREFERENCE, ShellPreferenceSchema, type FindGroup, type ObjectRow, type SidebarItem, type SidebarView } from "@manga/contracts";
import { EMPTY_WORKSPACE_STATE, type WorkspaceState } from "@manga/contracts/workspace-state";
import { readShell } from "@manga/app-core";
import { startApp } from "../helpers/app.ts";
import { ok, run } from "../helpers/creative-project.ts";
import { seedComic, seedVideo } from "../helpers/media-seed.ts";

/**
 * What the sidebar lists for each view of the icon rail (A-99, 交互设计 2.10): the projects and "最近" with the things of one kind, counted for all
 * of them at once and listed a page at a time, the management lists of the projects' objects, the instant name search, and what the shell keeps of
 * the rail. Synthetic rows only.
 */
type App = Awaited<ReturnType<typeof startApp>>;
const apps: App[] = [];
afterEach(() => { while (apps.length) apps.pop()!.app.close(); });
async function boot() {
  const ctx = await startApp();
  apps.push(ctx);
  return ctx;
}

const sidebar = async (ctx: App, view: string, contextId: string | null = null, extra: Record<string, unknown> = {}) =>
  ok<SidebarView>(await run(ctx, "workspace.sidebar", { view, contextId, ...extra }));
const section = (view: SidebarView, type: "workspace" | "works") => view.groups[0]!.sections.find((item) => item.type === type)!;
const allItems = (view: SidebarView) => view.groups.flatMap((g) => g.sections.flatMap((s) => s.items));
const allItemsWithChildren = (view: SidebarView) => allItems(view).flatMap((item) => [item, ...(item.children ?? [])]);
const titles = (items: Array<{ title: string }>) => items.map((item) => item.title);
const project = async (ctx: App, name: string) => ok<{ id: string }>(await run(ctx, "project.create", { name })).id;
const note = async (ctx: App, title: string) => ok<{ objectId: string }>(await run(ctx, "notes.create", { title, text: `${title}的正文，一段合成文字。` })).objectId;
const material = async (ctx: App, projectId: string, kind: string, targetId: string) => ok<{ id: string }>(await run(ctx, "project.addMaterial", { projectId, kind, targetId })).id;
const sql = (ctx: App) => ctx.app.store.sqlite;
/** A session of a conversation about a resource, with or without a task having run in it. */
async function openResourceSession(ctx: App, resourceId: string, contextId: string | null, options: { ran?: boolean } = {}) {
  const opened = ok<{ id: string }>(await run(ctx, "session.open", { kind: "resource", targetId: resourceId, contextId }));
  if (options.ran) {
    sql(ctx).prepare("INSERT INTO agent_runs(id, session_id, status, grant_handle, budget_json, input_text, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(`run-${opened.id}`, opened.id, "completed", ctx.grant.handle, "{}", "问", "2026-10-02T00:00:00.000Z", "2026-10-02T00:00:00.000Z");
  }
  return opened.id;
}
/** The file of a resource is under no library path: it cannot be opened (A-86). */
function leaveLibrary(ctx: App, revisionId: string, legacyPath = "/gone/x.cbz") {
  sql(ctx).prepare("INSERT INTO file_locations(id, resource_revision_id, library_path_id, relative_path, fingerprint, available, hosted, legacy_path) VALUES (?,?,NULL,?,?,0,0,?)")
    .run(`loc-${revisionId}`, revisionId, path.basename(legacyPath), "f".repeat(64), legacyPath);
}

describe("the home: every project and what it holds, in one list", () => {
  it("lists the active workspace with upper workspace items and lower works, eight per section, and switchable workspaces ordered by most recent use (A-103, A-153)", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const b = await project(ctx, "项目乙");
    sql(ctx).prepare("UPDATE projects SET updated_at = '2026-10-01T00:00:00.000Z' WHERE id = ?").run(a);
    sql(ctx).prepare("UPDATE projects SET updated_at = '2026-10-02T00:00:00.000Z' WHERE id = ?").run(b);
    const novel = ok<{ workId: string; resourceId: string }>(await run(ctx, "library.importText", { title: "雨夜行人", bytes: [...Buffer.from("雨夜里，一个行人撑着伞走过石桥。")] }));
    await material(ctx, a, "work", novel.workId);
    for (let index = 1; index <= 7; index += 1) await material(ctx, a, "note", await note(ctx, `甲的笔记${index}`));
    const comic = seedComic(ctx.app, { title: "某漫画", pageCount: 3 });
    await material(ctx, a, "work", comic.workId);
    ok(await run(ctx, "whiteboard.create", { projectId: a, title: "素材墙" }));
    ok(await run(ctx, "conversation.new", { contextId: a }));
    ok(await run(ctx, "conversation.new", { contextId: null }));
    const loose = await note(ctx, "不属于任何项目的笔记");

    // Project A: single-workspace view split into upper ("仅本项目") and lower ("作品") sections.
    const viewA = await sidebar(ctx, "home", a);
    expect(viewA.downloads).toBeNull();
    expect(viewA.contextId).toBe(a);
    expect(viewA.groups).toHaveLength(1);
    expect(viewA.groups[0]!.name).toBe("项目甲");
    expect(viewA.workspaces.map((item) => [item.contextId, item.kind])).toEqual([
      [null, "recent"],
      [a, "project"],
      [b, "project"],
    ]);
    // Switching workspace to Project B via workspace.setLastContext updates its recency so it moves ahead of Project A!
    ok(await run(ctx, "workspace.setLastContext", { contextId: b }));
    const afterSwitch = await sidebar(ctx, "home", b);
    expect(afterSwitch.workspaces.map((item) => item.contextId)).toEqual([null, b, a]);

    // Project A upper section holds 7 unattached notes + 1 whiteboard + 1 project conversation = 9 (first 8 shown, rest paged).
    const upperA = section(viewA, "workspace");
    const lowerA = section(viewA, "works");
    expect(upperA.total).toBe(9);
    expect(upperA.items).toHaveLength(8);
    expect(upperA.nextCursor).toEqual(expect.any(String));
    expect(upperA.loaded).toBe(true);
    expect(new Set(upperA.items.map((item) => item.type)).size).toBeGreaterThan(1);
    const upperTimes = upperA.items.map((item) => item.updatedAt ?? "");
    expect(upperTimes).toEqual([...upperTimes].sort().reverse());
    expect(lowerA.total).toBe(2);
    expect(lowerA.items.map((item) => item.type).sort()).toEqual(["comic", "novel"]);

    // Pagination of the upper section returns the remaining item without overlap or gap.
    const rest = ok<{ type: string; total: number; items: SidebarItem[]; nextCursor: string | null }>(
      await run(ctx, "workspace.items", { view: "home", contextId: a, section: "workspace", limit: 20, cursor: upperA.nextCursor! }),
    );
    expect(rest).toMatchObject({ type: "workspace", total: 9, nextCursor: null });
    expect(rest.items).toHaveLength(1);
    expect(new Set([...upperA.items, ...rest.items].map((item) => item.key)).size).toBe(9);

    // An empty project has empty upper & lower sections.
    const viewB = await sidebar(ctx, "home", b);
    expect(viewB.groups[0]!.sections).toEqual([
      { type: "workspace", total: 0, items: [], loaded: true, nextCursor: null },
      { type: "works", total: 0, items: [], loaded: true, nextCursor: null },
    ]);

    // "最近" upper section holds free conversation + free note; lower section has no works opened outside projects.
    const recentView = await sidebar(ctx, "home", null);
    expect(section(recentView, "workspace").total).toBe(2);
    expect(section(recentView, "workspace").items.find((item) => item.type === "note")).toMatchObject({
      title: "不属于任何项目的笔记", contextId: null, open: { kind: "note", id: loose },
    });
    expect(section(recentView, "works").total).toBe(0);
  });

  it("expands any work 1 level with the exact same unfiltered work-family notes across every project and 最近, attaches work conversations only in 最近, never lists screenshots or recordings, and exposes workTitle on notes.get (A-153)", async () => {
    const ctx = await boot();
    const pA = await project(ctx, "项目甲");
    const pB = await project(ctx, "项目乙");
    const work1 = seedComic(ctx.app, { title: "跨项目漫画", pageCount: 4 });
    const work1Sib = seedComic(ctx.app, { title: "跨项目漫画 [台版]", pageCount: 4 });
    for (const workId of [work1.workId, work1Sib.workId]) {
      sql(ctx).prepare(
        "INSERT INTO work_links(work_id, provider_id, external_id, snapshot_json, confirmed_at, namespace, link_state) VALUES (?,?,?,?,?,?,?)",
      ).run(workId, "bangumi", "90153", "{}", "2026-10-01T00:00:00.000Z", "bangumi:subject", "linked");
    }
    await material(ctx, pA, "work", work1.workId);
    await material(ctx, pB, "work", work1.workId);
    ok(await run(ctx, "progress.setPage", { contextId: null, resourceId: work1.resourceId, resourceRevisionId: work1.revisionId, pageId: work1.pageIds[0]! }));

    // Two notes about the work family (one on main work, one on Bangumi sibling) + one free note.
    const noteDirect = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "分镜分析", text: "第一页分镜", workId: work1.workId })).objectId;
    const noteSib = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "台版对照", text: "翻译差异", resourceId: work1Sib.resourceId })).objectId;
    const freeNote = await note(ctx, "独立随手记");

    // Conversations: one project conversation in pA, one work conversation in 最近, one shared conversation in 最近.
    const projConv = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: pA })).sessionId;
    const workConv = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: work1.workId } })).sessionId;
    const sharedConv = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: null })).sessionId;

    // Seed a screenshot and a recording on the work — neither may ever appear in the sidebar!
    const now = "2026-10-05T00:00:00.000Z";
    sql(ctx).prepare("INSERT INTO screenshots(id, file_id, resource_id, resource_revision_id, work_id, media_kind, page_id, width, height, format, captured_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run("shot_153", "wf_shot_153", work1.resourceId, work1.revisionId, work1.workId, "comic", work1.pageIds[0], 800, 1200, "png", now);
    sql(ctx).prepare("INSERT INTO capture_sessions(id, clock_json, status, work_id, mode, retention, stage, audio_state, duration_ms, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run("cap_153", "{}", "stopped", work1.workId, "toggle", "keep", "done", "cleaned", 3000, now, now);

    // Project A & Project B both expand work1 with the EXACT SAME two notes (and zero conversations, screenshots, or recordings).
    const homeA = await sidebar(ctx, "home", pA);
    const homeB = await sidebar(ctx, "home", pB);
    const homeRecent = await sidebar(ctx, "home", null);
    const workRowA = section(homeA, "works").items.find((item) => item.key === `work:${work1.workId}`)!;
    const workRowB = section(homeB, "works").items.find((item) => item.key === `work:${work1.workId}`)!;
    const workRowRecent = section(homeRecent, "works").items.find((item) => item.key === `work:${work1.workId}`)!;

    const noteChildren = (item: SidebarItem) => (item.children ?? []).filter((c) => c.type === "note").map((c) => c.open.id).sort();
    expect(noteChildren(workRowA)).toEqual([noteDirect, noteSib].sort());
    expect(noteChildren(workRowB)).toEqual(noteChildren(workRowA));
    expect(noteChildren(workRowRecent)).toEqual(noteChildren(workRowA));
    // Project conversation stays in upper "仅本项目"; work conversation attaches under work1 in "最近" ONLY.
    expect(section(homeA, "workspace").items.map((item) => item.open.id)).toContain(projConv);
    expect((workRowA.children ?? []).some((c) => c.type === "conversation")).toBe(false);
    expect((workRowRecent.children ?? []).filter((c) => c.type === "conversation").map((c) => c.open.id)).toEqual([workConv]);
    expect(section(homeRecent, "workspace").items.map((item) => item.open.id)).toEqual(expect.arrayContaining([freeNote, sharedConv]));
    expect(section(homeRecent, "workspace").items.map((item) => item.open.id)).not.toContain(noteDirect);
    expect(section(homeRecent, "workspace").items.map((item) => item.open.id)).not.toContain(workConv);
    // Zero screenshots or recordings anywhere in the sidebar tree.
    for (const view of [homeA, homeB, homeRecent]) {
      expect(allItemsWithChildren(view).some((item) => item.key.startsWith("shot") || item.key.startsWith("cap") || item.key.includes("screenshot") || item.key.includes("recording"))).toBe(false);
    }

    // Feature views filter the exact same tree: `note` view shows unattached notes in upper + works-with-notes in lower (note children only).
    const noteViewRecent = await sidebar(ctx, "note", null);
    expect(section(noteViewRecent, "workspace").items.map((i) => i.open.id)).toEqual([freeNote]);
    expect(section(noteViewRecent, "works").items.map((i) => i.key)).toEqual([`work:${work1.workId}`]);
    expect(section(noteViewRecent, "works").items[0]!.children!.every((c) => c.type === "note")).toBe(true);

    // `conversation` view in "最近" shows non-work convs in upper + works-with-convs in lower (conversation children only).
    const convViewRecent = await sidebar(ctx, "conversation", null);
    expect(section(convViewRecent, "workspace").items.map((i) => i.open.id)).toEqual([sharedConv]);
    expect(section(convViewRecent, "works").items.map((i) => i.key)).toEqual([`work:${work1.workId}`]);
    expect(section(convViewRecent, "works").items[0]!.children!.map((c) => c.open.id)).toEqual([workConv]);

    // `notes.get` exposes `workId` and `workTitle` for work notes (for the edit warning banner) and null for free notes.
    expect(ok(await run(ctx, "notes.get", { objectId: noteDirect }))).toMatchObject({ workId: work1.workId, workTitle: "跨项目漫画" });
    expect(ok(await run(ctx, "notes.get", { objectId: noteSib }))).toMatchObject({ workId: work1Sib.workId, workTitle: "跨项目漫画 [台版]" });
    expect(ok(await run(ctx, "notes.get", { objectId: freeNote }))).toMatchObject({ workId: null, workTitle: null });
  });
});

describe("a view of one kind", () => {
  it("conversations: every project is listed in switcher, even without one; a conversation about a book is listed once something was asked in it and its file can be opened", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const emptyProj = await project(ctx, "空项目");
    const chat = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: a })).sessionId;
    const comic = seedComic(ctx.app, { title: "对话的漫画", pageCount: 2 });
    const quiet = seedComic(ctx.app, { title: "没问过的漫画", pageCount: 2 });
    const gone = seedComic(ctx.app, { title: "文件不在的漫画", pageCount: 2 });
    const asked = await openResourceSession(ctx, comic.resourceId, a, { ran: true });
    await openResourceSession(ctx, quiet.resourceId, a);
    await openResourceSession(ctx, gone.resourceId, a, { ran: true });
    leaveLibrary(ctx, gone.revisionId);
    // A task is running in the conversation about the first comic.
    sql(ctx).prepare("INSERT INTO agent_runs(id, session_id, status, grant_handle, budget_json, input_text, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("run-live", asked, "running", ctx.grant.handle, "{}", "再问", "2026-10-03T00:00:00.000Z", "2026-10-03T00:00:00.000Z");

    const viewA = await sidebar(ctx, "conversation", a);
    expect(viewA.workspaces.map((item) => item.name)).toEqual(expect.arrayContaining(["最近", "项目甲", "空项目"]));
    expect(viewA.groups[0]!.sections.map((s) => s.type)).toEqual(["workspace"]);
    const mine = section(viewA, "workspace");
    expect(mine.items.map((item) => item.open.id)).toEqual(expect.arrayContaining([chat, asked]));
    expect(mine.items).toHaveLength(2);
    expect(mine.items.find((item) => item.open.id === asked)).toMatchObject({ title: "对话的漫画", running: true, open: { kind: "conversation", general: false }, contextId: a, contextName: "项目甲" });
    expect(mine.items.find((item) => item.open.id === chat)).toMatchObject({ running: false, open: { kind: "conversation", general: true } });
    // The count is what is listed: a file that cannot be opened is neither listed nor counted.
    expect(mine.total).toBe(2);
    expect(mine.nextCursor).toBeNull();
    const empty = await sidebar(ctx, "conversation", emptyProj);
    expect(section(empty, "workspace")).toMatchObject({ type: "workspace", total: 0, items: [], loaded: true });
  });

  it("novels, comics and videos: the works and resources a project holds, and in 最近 the resources opened there, newest first", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const first = seedComic(ctx.app, { title: "第一部", pageCount: 2, createdAt: "2026-10-01T00:00:00.000Z" });
    const second = seedComic(ctx.app, { title: "第二部", pageCount: 2, createdAt: "2026-10-02T00:00:00.000Z" });
    const clip = seedVideo(ctx.app, { title: "某番第1话" });
    const lost = seedComic(ctx.app, { title: "找不到的一话", pageCount: 2 });
    leaveLibrary(ctx, lost.revisionId);
    await material(ctx, a, "work", first.workId);
    sql(ctx).prepare("UPDATE project_materials SET added_at = '2026-10-04T00:00:00.000Z' WHERE project_id = ? AND target_id = ?").run(a, first.workId);
    await material(ctx, a, "resource", second.resourceId);
    sql(ctx).prepare("UPDATE project_materials SET added_at = '2026-10-05T00:00:00.000Z' WHERE project_id = ? AND target_id = ?").run(a, second.resourceId);
    await material(ctx, a, "resource", lost.resourceId);
    await material(ctx, a, "work", clip.workId);

    const comics = section(await sidebar(ctx, "comic", a), "works");
    // Newest first; the work opens its page, the resource opens its reader; the one whose file is gone is not offered.
    expect(comics.items.map((item) => [item.title, item.open.kind])).toEqual([["第二部", "resource"], ["第一部", "work"]]);
    expect(comics.items[0]).toMatchObject({ open: { kind: "resource", id: second.resourceId, workId: second.workId, mediaKind: "comic" }, materialId: expect.any(String) });
    expect(comics.items[1]).toMatchObject({ open: { kind: "work", id: first.workId, mediaKind: "comic" } });
    expect(section(await sidebar(ctx, "video", a), "works").items.map((item) => item.title)).toEqual(["某番第1话"]);
    expect(section(await sidebar(ctx, "novel", a), "works")).toMatchObject({ total: 0, items: [] });

    // In 最近: the resources opened there, by the latest time (project-only progress never enters 最近).
    ok(await run(ctx, "progress.setPage", { contextId: null, resourceId: first.resourceId, resourceRevisionId: first.revisionId, pageId: first.pageIds[0] }));
    ok(await run(ctx, "progress.setPage", { contextId: a, resourceId: second.resourceId, resourceRevisionId: second.revisionId, pageId: second.pageIds[0] }));
    ok(await run(ctx, "progress.setPage", { contextId: null, resourceId: second.resourceId, resourceRevisionId: second.revisionId, pageId: second.pageIds[1] }));
    sql(ctx).prepare("UPDATE progress SET last_interaction_at = ? WHERE context_id = '' AND resource_id = ?").run("2026-10-06T00:00:00.000Z", first.resourceId);
    sql(ctx).prepare("UPDATE progress SET last_interaction_at = ? WHERE context_id = '' AND resource_id = ?").run("2026-10-07T00:00:00.000Z", second.resourceId);
    const recent = section(await sidebar(ctx, "comic", null), "works");
    expect(recent.items.map((item) => item.title)).toEqual(["第二部", "第一部"]);
    expect(recent.items.every((item) => item.open.kind === "resource" && item.contextId === null)).toBe(true);
    expect(recent.total).toBe(2);
  });

  it("collapses auto-added episode rows covered by a project's work (or Bangumi sibling work) while keeping manual episodes, solo files, and readable episode labels", async () => {
    const ctx = await boot();
    const p = await project(ctx, "番剧解说");
    const longFile = "[SweetSub] Seihantai na Kimi to Boku - 01 [1080p].mkv";
    const sibFile = "[ANi] Seihantai na Kimi to Boku - 02 [1080p].mkv";
    const manualFile = "[SweetSub] Seihantai na Kimi to Boku - 03 [1080p].mkv";
    const workA = seedVideo(ctx.app, { title: "相反的你和我" });
    const workB = seedVideo(ctx.app, { title: "相反的你和我 [ANi]" });
    const solo = seedVideo(ctx.app, { title: "孤立单集素材" });
    for (const workId of [workA.workId, workB.workId]) {
      sql(ctx).prepare(
        "INSERT INTO work_links(work_id, provider_id, external_id, snapshot_json, confirmed_at, namespace, link_state) VALUES (?,?,?,?,?,?,?)",
      ).run(workId, "bangumi", "540321", "{}", "2026-10-01T00:00:00.000Z", "bangumi:subject", "linked");
    }
    sql(ctx).prepare("UPDATE resources SET title = ?, ordinal_label = ? WHERE id = ?").run(longFile, "第 1 集", workA.resourceId);
    sql(ctx).prepare("UPDATE resources SET title = ?, ordinal_label = ? WHERE id = ?").run(sibFile, "第 2 集", workB.resourceId);
    const manualEp = seedVideo(ctx.app, { title: manualFile });
    sql(ctx).prepare("UPDATE resources SET work_id = ?, ordinal_label = ? WHERE id = ?").run(workA.workId, "第 3 集", manualEp.resourceId);
    sql(ctx).prepare("UPDATE resources SET work_id = NULL WHERE id = ?").run(solo.resourceId);

    ok(await run(ctx, "project.addMaterial", { projectId: p, kind: "resource", targetId: workA.resourceId, origin: "auto" }));
    ok(await run(ctx, "project.addMaterial", { projectId: p, kind: "resource", targetId: workB.resourceId, origin: "auto" }));
    await material(ctx, p, "resource", manualEp.resourceId);
    ok(await run(ctx, "project.addMaterial", { projectId: p, kind: "resource", targetId: solo.resourceId, origin: "auto" }));
    await material(ctx, p, "work", workA.workId);

    const videoSection = section(await sidebar(ctx, "video", p), "works");
    expect(videoSection.total).toBe(3);
    expect(new Set(videoSection.items.map((item) => item.key))).toEqual(new Set([
      `resource:${manualEp.resourceId}`,
      `resource:${solo.resourceId}`,
      `work:${workA.workId}`,
    ]));
    const manualItem = videoSection.items.find((item) => item.key === `resource:${manualEp.resourceId}`)!;
    expect(manualItem.title).toBe("相反的你和我 · 第 3 集");
    expect(manualItem.detail).toBe(manualFile);
    expect(manualItem.autoAdded).toBeUndefined();
    const soloItem = videoSection.items.find((item) => item.key === `resource:${solo.resourceId}`)!;
    expect(soloItem.title).toBe("孤立单集素材");
    expect(soloItem.detail).toBeNull();
    expect(soloItem.autoAdded).toBe(true);
    expect(videoSection.items.find((item) => item.key === `work:${workA.workId}`)!.autoAdded).toBeUndefined();
    const homeWorks = section(await sidebar(ctx, "home", p), "works");
    expect(homeWorks.total).toBe(3);
    expect(homeWorks.items.some((item) => item.key === `resource:${workA.resourceId}` || item.key === `resource:${workB.resourceId}`)).toBe(false);
    expect(homeWorks.items.find((item) => item.key === `resource:${solo.resourceId}`)!.autoAdded).toBe(true);
    expect(homeWorks.items.find((item) => item.key === `work:${workA.workId}`)!.autoAdded).toBeUndefined();

    // Auto-added whole work carries `autoAdded: true` in both home and media views; recent rows never do (A-155).
    const autoComic = seedComic(ctx.app, { title: "自动加入的漫画", pageCount: 2 });
    const manualComic = seedComic(ctx.app, { title: "手动加入的漫画", pageCount: 2 });
    ok(await run(ctx, "project.addMaterial", { projectId: p, kind: "work", targetId: autoComic.workId, origin: "auto" }));
    await material(ctx, p, "work", manualComic.workId);
    ok(await run(ctx, "progress.setPage", { contextId: null, resourceId: autoComic.resourceId, resourceRevisionId: autoComic.revisionId, pageId: autoComic.pageIds[0]! }));
    const projectComics = section(await sidebar(ctx, "comic", p), "works").items;
    expect(projectComics.find((item) => item.key === `work:${autoComic.workId}`)!.autoAdded).toBe(true);
    expect(projectComics.find((item) => item.key === `work:${manualComic.workId}`)!.autoAdded).toBeUndefined();
    expect(section(await sidebar(ctx, "comic", null), "works").items.find((item) => item.key === `work:${autoComic.workId}`)!.autoAdded).toBeUndefined();
    const homeWithComics = section(await sidebar(ctx, "home", p), "works").items;
    expect(homeWithComics.find((item) => item.key === `work:${autoComic.workId}`)!.autoAdded).toBe(true);
    expect(homeWithComics.find((item) => item.key === `work:${manualComic.workId}`)!.autoAdded).toBeUndefined();

    // Resource-bound conversations and workspace.find also format episode titles with raw filename in `detail`.
    const epSession = await openResourceSession(ctx, workA.resourceId, p, { ran: true });
    const convSection = section(await sidebar(ctx, "conversation", p), "workspace");
    expect(convSection.items.find((item) => item.open.id === epSession)).toMatchObject({
      title: "相反的你和我 · 第 1 集",
      detail: longFile,
    });
    const foundByOrdinal = ok<{ groups: FindGroup[] }>(await run(ctx, "workspace.find", { q: "第 1 集" })).groups;
    expect(foundByOrdinal.find((g) => g.type === "video")?.items.find((item) => item.open.id === workA.resourceId)).toMatchObject({
      title: "相反的你和我 · 第 1 集",
      detail: longFile,
    });
    expect(foundByOrdinal.find((g) => g.type === "conversation")?.items.find((item) => item.open.id === epSession)).toMatchObject({
      title: "相反的你和我 · 第 1 集",
      detail: longFile,
    });

    // When a resource's work moves to `removed_works`, its formatted title falls back to `removed_works.title`.
    const removedRes = seedVideo(ctx.app, { title: "[Sub] Removed - 02.mkv" });
    sql(ctx).prepare("INSERT INTO removed_works(id, title, media_kind, removed_at) VALUES (?,?,?,?)")
      .run("work-removed-1", "旧归档番剧", "video", "2026-10-08T00:00:00.000Z");
    sql(ctx).prepare("UPDATE resources SET work_id = ?, ordinal_label = ? WHERE id = ?").run("work-removed-1", "第 2 集", removedRes.resourceId);
    const pRemoved = await project(ctx, "归档引用项目");
    await material(ctx, pRemoved, "resource", removedRes.resourceId);
    const removedItem = section(await sidebar(ctx, "video", pRemoved), "works").items[0]!;
    expect(removedItem).toMatchObject({ title: "旧归档番剧 · 第 2 集", detail: "[Sub] Removed - 02.mkv" });

    // When raw resource title already equals its ordinal label, detail stays null instead of repeating the work title.
    const plainOrdinal = seedVideo(ctx.app, { title: "第 4 集" });
    sql(ctx).prepare("UPDATE resources SET work_id = ?, ordinal_label = ? WHERE id = ?").run(workA.workId, "第 4 集", plainOrdinal.resourceId);
    await material(ctx, pRemoved, "resource", plainOrdinal.resourceId);
    const plainItem = section(await sidebar(ctx, "video", pRemoved), "works").items.find((item) => item.key === `resource:${plainOrdinal.resourceId}`)!;
    expect(plainItem).toMatchObject({ title: "相反的你和我 · 第 4 集", detail: null });
  });

  it("notes: the notes in a project's materials, and in 最近 the ones that are in no project, newest first", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const b = await project(ctx, "项目乙");
    const inA = await note(ctx, "在甲里");
    const inBoth = await note(ctx, "两个项目里");
    const loose = await note(ctx, "游离的");
    const removed = await note(ctx, "删除的");
    const materialA = await material(ctx, a, "note", inA);
    await material(ctx, a, "note", inBoth);
    await material(ctx, b, "note", inBoth);
    ok(await run(ctx, "notes.delete", { objectId: removed }));
    sql(ctx).prepare("UPDATE content_objects SET updated_at = ? WHERE id = ?").run("2026-10-02T00:00:00.000Z", inA);
    sql(ctx).prepare("UPDATE content_objects SET updated_at = ? WHERE id = ?").run("2026-10-03T00:00:00.000Z", inBoth);

    expect(titles(section(await sidebar(ctx, "note", a), "workspace").items)).toEqual(["两个项目里", "在甲里"]);
    expect(section(await sidebar(ctx, "note", a), "workspace").items[1]!.materialId).toBe(materialA);
    expect(titles(section(await sidebar(ctx, "note", b), "workspace").items)).toEqual(["两个项目里"]);
    expect(section(await sidebar(ctx, "note", null), "workspace").items.map((item) => item.open.id)).toEqual([loose]);
    // Taking it out of the project moves it to 最近 once it is in no project.
    ok(await run(ctx, "project.removeMaterial", { projectId: a, materialId: materialA }));
    expect(titles(section(await sidebar(ctx, "note", a), "workspace").items)).toEqual(["两个项目里"]);
    expect(new Set(section(await sidebar(ctx, "note", null), "workspace").items.map((item) => item.open.id))).toEqual(new Set([loose, inA]));
  });

  it("names the place whose right dock shows a conversation or a note, for the home to open it there (A-148)", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const comic = seedComic(ctx.app, { title: "有作品的漫画", pageCount: 2 });
    const loose = seedComic(ctx.app, { title: "没有作品的漫画", pageCount: 2 });
    sql(ctx).prepare("UPDATE resources SET work_id = NULL WHERE id = ?").run(loose.resourceId);
    const inProject = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: a })).sessionId;
    const free = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: null })).sessionId;
    const aboutWork = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: comic.workId } })).sessionId;
    const aboutLoose = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "resource", id: loose.resourceId } })).sessionId;
    const aboutEpisode = await openResourceSession(ctx, comic.resourceId, null, { ran: true });

    const placeOf = (view: SidebarView, id: string) => allItemsWithChildren(view).find((item) => item.open.id === id)!.open.place;
    const convA = await sidebar(ctx, "conversation", a);
    const convRecent = await sidebar(ctx, "conversation", null);
    expect(placeOf(convA, inProject)).toEqual({ kind: "project", id: a });
    expect(placeOf(convRecent, free)).toBeUndefined();
    expect(placeOf(convRecent, aboutWork)).toEqual({ kind: "work", id: comic.workId, mediaKind: "comic" });
    expect(placeOf(convRecent, aboutLoose)).toEqual({ kind: "resource", id: loose.resourceId, mediaKind: "comic" });
    expect(placeOf(convRecent, aboutEpisode)).toBeUndefined();

    const onPage = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "第一页", text: "分镜", resourceId: comic.resourceId, resourceRevisionId: comic.revisionId, locator: { kind: "image", pageId: comic.pageIds[0] }, quoteText: "第 1 页" })).objectId;
    const ofWork = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "总评", text: "整体不错", workId: comic.workId })).objectId;
    const ofLoose = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "散页", text: "一句", resourceId: loose.resourceId })).objectId;
    const ofNothing = await note(ctx, "随手记");
    const held = await note(ctx, "项目里的");
    await material(ctx, a, "note", held);
    const notesRecent = await sidebar(ctx, "note", null);
    const notesA = await sidebar(ctx, "note", a);
    expect(placeOf(notesRecent, onPage)).toEqual({ kind: "work", id: comic.workId, mediaKind: "comic" });
    expect(placeOf(notesRecent, ofWork)).toEqual({ kind: "work", id: comic.workId, mediaKind: "comic" });
    expect(placeOf(notesRecent, ofLoose)).toEqual({ kind: "resource", id: loose.resourceId, mediaKind: "comic" });
    expect(placeOf(notesRecent, ofNothing)).toBeUndefined();
    expect(placeOf(notesA, held)).toEqual({ kind: "project", id: a });
    const homeRecent = await sidebar(ctx, "home", null);
    expect(placeOf(homeRecent, ofWork)).toEqual({ kind: "work", id: comic.workId, mediaKind: "comic" });
  });

  it("keeps the work place for note and conversation rows even when the work's files are all outside library locations, and exposes folderToAdd only to owner works.get (A-156)", async () => {
    const ctx = await boot();
    const comic = seedComic(ctx.app, { title: "库外的漫画", pageCount: 2 });
    const loose = seedComic(ctx.app, { title: "库外的散文件", pageCount: 2 });
    sql(ctx).prepare("UPDATE resources SET work_id = NULL WHERE id = ?").run(loose.resourceId);

    const aboutWork = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: comic.workId } })).sessionId;
    const aboutLoose = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "resource", id: loose.resourceId } })).sessionId;
    const onPage = ok<{ objectId: string }>(await run(ctx, "notes.create", {
      title: "库外第一页", text: "分镜", resourceId: comic.resourceId, resourceRevisionId: comic.revisionId,
      locator: { kind: "image", pageId: comic.pageIds[0] }, quoteText: "第 1 页",
    })).objectId;
    const ofWork = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "库外总评", text: "整体不错", workId: comic.workId })).objectId;
    const ofLoose = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "库外散页", text: "一句", resourceId: loose.resourceId })).objectId;

    const outsideFile = path.join("synthetic-outside", "comic-folder", "vol01.cbz");
    const expectedFolder = path.dirname(outsideFile);
    leaveLibrary(ctx, comic.revisionId, outsideFile);
    leaveLibrary(ctx, loose.revisionId, path.join("synthetic-outside", "loose-folder", "single.cbz"));

    const expectedPlace = { kind: "work", id: comic.workId, mediaKind: "comic" };
    const placeOf = (view: SidebarView, id: string) => allItemsWithChildren(view).find((item) => item.open.id === id)?.open.place;

    const notes = await sidebar(ctx, "note", null);
    expect(placeOf(notes, onPage)).toEqual(expectedPlace);
    expect(placeOf(notes, ofWork)).toEqual(expectedPlace);
    expect(placeOf(notes, ofLoose)).toBeUndefined();

    const conversations = await sidebar(ctx, "conversation", null);
    expect(placeOf(conversations, aboutWork)).toEqual(expectedPlace);
    expect(allItemsWithChildren(conversations).find((item) => item.open.id === aboutLoose)).toBeUndefined();

    const home = await sidebar(ctx, "home", null);
    expect(placeOf(home, onPage)).toEqual(expectedPlace);
    expect(placeOf(home, ofWork)).toEqual(expectedPlace);
    expect(placeOf(home, aboutWork)).toEqual(expectedPlace);
    expect(placeOf(home, ofLoose)).toBeUndefined();

    const ownerDetail = ok<{ outsideCount: number; folderToAdd: string | null; outsideFolders: string[]; resources: Array<{ id: string; outside: boolean; available: boolean }> }>(
      await run(ctx, "works.get", { workId: comic.workId }),
    );
    expect(ownerDetail.outsideCount).toBe(1);
    expect(ownerDetail.folderToAdd).toBe(expectedFolder);
    expect(ownerDetail.outsideFolders).toEqual([expectedFolder]);
    expect(ownerDetail.resources[0]).toMatchObject({ id: comic.resourceId, outside: true, available: false });

    const agentGrant = ctx.app.grants.issue({
      actor: { kind: "agent", id: "a1" },
      allowedCommands: ["works.get"],
      access: "scoped",
      readResourceIds: [comic.resourceId],
      writeResourceIds: [],
      writeObjectIds: [],
      allowCreateObjects: false,
      pathHandles: [],
      moduleEpoch: ctx.grant.moduleEpoch,
      bindingEpoch: ctx.grant.bindingEpoch,
      registryGeneration: ctx.grant.registryGeneration,
    });
    const agentRes = await ctx.app.call({ kind: "agent", id: "a1" }, { commandId: "works.get", idempotencyKey: "agent-works-get", input: { workId: comic.workId } }, agentGrant.handle);
    expect(agentRes.status).toBe("ok");
    expect(agentRes.value).toMatchObject({ outsideCount: 1, folderToAdd: null, outsideFolders: [] });
  });

  it("whiteboards, maps, drafts and cuts: the objects of each project, and nothing under 最近, which has none", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const b = await project(ctx, "项目乙");
    const board = ok<{ board: { id: string } }>(await run(ctx, "whiteboard.create", { projectId: a, title: "素材墙" })).board.id;
    ok(await run(ctx, "whiteboard.create", { projectId: b, title: "乙的白板" }));
    ok(await run(ctx, "mindmap.create", { projectId: a, title: "结构导图" }));
    ok(await run(ctx, "draft.create", { projectId: a, title: "解说词", text: "第一稿" }));
    ok(await run(ctx, "roughcut.create", { projectId: b, title: "第一版粗剪" }));
    const boardsA = await sidebar(ctx, "whiteboard", a);
    expect(section(boardsA, "workspace").items[0]).toMatchObject({ title: "素材墙", open: { kind: "whiteboard", id: board }, contextId: a, contextName: "项目甲", materialId: null });
    expect(titles(section(await sidebar(ctx, "whiteboard", b), "workspace").items)).toEqual(["乙的白板"]);
    expect(section(await sidebar(ctx, "whiteboard", null), "workspace")).toMatchObject({ total: 0, items: [] });
    expect(titles(section(await sidebar(ctx, "mindmap", a), "workspace").items)).toEqual(["结构导图"]);
    expect(titles(section(await sidebar(ctx, "draft", a), "workspace").items)).toEqual(["解说词"]);
    expect(titles(section(await sidebar(ctx, "roughcut", b), "workspace").items)).toEqual(["第一版粗剪"]);
    const homeRecent = await sidebar(ctx, "home", null);
    expect(allItems(homeRecent).some((item) => ["whiteboard", "mindmap", "draft", "roughcut"].includes(item.type))).toBe(false);
  });

  it("downloads are not kept in a project: running tasks first, then the finished, and the cancelled are not listed", async () => {
    const ctx = await boot();
    const now = "2026-10-03T00:00:00.000Z";
    const job = (id: string, name: string, state: string, at: string) => sql(ctx).prepare(
      "INSERT INTO acquisition_jobs(id, engine, resume_format, source_kind, source_ref, name, state, path_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(id, "test", "v1", "magnet", "", name, state, "p1", now, at);
    job("j1", "已完成的任务", "done", "2026-10-05T00:00:00.000Z");
    job("j2", "下载中的任务", "downloading", "2026-10-01T00:00:00.000Z");
    job("j3", "取消的任务", "cancelled", "2026-10-06T00:00:00.000Z");
    job("j4", "失败的任务", "failed", "2026-10-04T00:00:00.000Z");
    const view = await sidebar(ctx, "downloads", null);
    expect(view.groups).toEqual([]);
    expect(view.downloads).toMatchObject({ type: "download", total: 3, loaded: true, nextCursor: null });
    expect(view.downloads!.items.map((item) => [item.title, item.detail, item.running, item.open.kind])).toEqual([
      ["下载中的任务", "downloading", true, "download"], ["已完成的任务", "done", false, "download"], ["失败的任务", "failed", false, "download"],
    ]);
  });
});

describe("the lists follow the data", () => {
  it("drops what was removed, deleted or archived at once, and does not fail for a project with nothing in it", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const b = await project(ctx, "项目乙");
    const comic = seedComic(ctx.app, { title: "一部漫画", pageCount: 2 });
    const added = await material(ctx, a, "work", comic.workId);
    await material(ctx, b, "work", comic.workId);
    expect(titles(section(await sidebar(ctx, "comic", a), "works").items)).toEqual(["一部漫画"]);
    ok(await run(ctx, "project.removeMaterial", { projectId: a, materialId: added }));
    expect(section(await sidebar(ctx, "comic", a), "works").items).toEqual([]);
    expect(titles(section(await sidebar(ctx, "comic", b), "works").items)).toEqual(["一部漫画"]);
    // A work that is deleted from the library leaves the project's list.
    sql(ctx).prepare("DELETE FROM works WHERE id = ?").run(comic.workId);
    expect(section(await sidebar(ctx, "comic", b), "works")).toMatchObject({ total: 0, items: [] });
    // An archived project is not in the switcher; a deleted one is gone.
    ok(await run(ctx, "project.update", { projectId: a, status: "archived" }));
    ok(await run(ctx, "project.delete", { projectId: b }));
    const view = await sidebar(ctx, "home", null);
    expect(view.workspaces.map((item) => item.contextId)).toEqual([null]);
  });

  it("pages a long list by a cursor, in order and without a gap or a repeat, and supports section pagination on the home", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    for (let index = 1; index <= 23; index += 1) {
      const id = await note(ctx, `笔记${String(index).padStart(2, "0")}`);
      sql(ctx).prepare("UPDATE content_objects SET updated_at = ? WHERE id = ?").run(`2026-10-01T00:${String(index).padStart(2, "0")}:00.000Z`, id);
      await material(ctx, a, "note", id);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = ok<{ type: string; total: number; items: SidebarItem[]; nextCursor: string | null }>(
        await run(ctx, "workspace.items", { view: "note", contextId: a, section: "workspace", limit: 10, ...(cursor ? { cursor } : {}) }),
      );
      expect(page).toMatchObject({ type: "workspace", total: 23 });
      seen.push(...titles(page.items));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(Array.from({ length: 23 }, (_, index) => `笔记${String(23 - index).padStart(2, "0")}`));
    // On the home a kind narrows the list; without one it pages the workspace section.
    expect(ok<{ type: string; total: number }>(await run(ctx, "workspace.items", { view: "home", contextId: a, type: "note", limit: 5 }))).toMatchObject({ type: "note", total: 23 });
    expect(ok<{ type: string; total: number }>(await run(ctx, "workspace.items", { view: "home", contextId: a, section: "workspace", limit: 5 }))).toMatchObject({ type: "workspace", total: 23 });
    expect((await run(ctx, "workspace.items", { view: "note", contextId: a, type: "comic", limit: 5 })).status).toBe("error");
    expect((await run(ctx, "workspace.items", { view: "note", contextId: a, limit: 101 })).status).toBe("error");
    // A project that is gone since the list was drawn answers with an empty list instead of failing.
    expect(ok<{ total: number; items: unknown[] }>(await run(ctx, "workspace.items", { view: "note", contextId: "prj_none", limit: 5 }))).toMatchObject({ total: 0, items: [] });
  });

  it("passes over the rows of a page that are not offered, so a page is full and the next one starts after them", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const kept: string[] = [];
    for (let index = 1; index <= 8; index += 1) {
      const comic = seedComic(ctx.app, { title: `第${index}册`, pageCount: 2 });
      await material(ctx, a, "resource", comic.resourceId);
      sql(ctx).prepare("UPDATE project_materials SET added_at = ? WHERE project_id = ? AND target_id = ?").run(`2026-10-01T00:00:0${index}.000Z`, a, comic.resourceId);
      if (index % 2 === 0) leaveLibrary(ctx, comic.revisionId); else kept.push(`第${index}册`);
    }
    const first = ok<{ items: SidebarItem[]; nextCursor: string | null }>(await run(ctx, "workspace.items", { view: "comic", contextId: a, limit: 2 }));
    expect(titles(first.items)).toEqual(["第7册", "第5册"]);
    const second = ok<{ items: SidebarItem[]; nextCursor: string | null }>(await run(ctx, "workspace.items", { view: "comic", contextId: a, limit: 2, cursor: first.nextCursor! }));
    expect(titles(second.items)).toEqual(["第3册", "第1册"]);
    expect(second.nextCursor).toBeNull();
  });
});

describe("the objects of every project in a list of their own", () => {
  it("lists them newest first with their project, narrows by name, pages, and says which projects are archived", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const b = await project(ctx, "项目乙");
    const names = ["雨夜", "雨天", "晴空", "海边"];
    const ids: string[] = [];
    for (const [index, title] of names.entries()) {
      const made = ok<{ board: { id: string } }>(await run(ctx, "whiteboard.create", { projectId: index % 2 ? b : a, title })).board.id;
      sql(ctx).prepare("UPDATE whiteboards SET updated_at = ? WHERE id = ?").run(`2026-10-0${index + 1}T00:00:00.000Z`, made);
      ids.push(made);
    }
    ok(await run(ctx, "project.update", { projectId: b, status: "archived" }));
    const all = ok<{ items: ObjectRow[]; total: number; nextOffset: number | null }>(await run(ctx, "workspace.objects", { kind: "whiteboard", limit: 3 }));
    expect(all.total).toBe(4);
    expect(all.items.map((item) => [item.title, item.projectName, item.projectArchived])).toEqual([["海边", "项目乙", true], ["晴空", "项目甲", false], ["雨天", "项目乙", true]]);
    expect(all.nextOffset).toBe(3);
    const rest = ok<{ items: ObjectRow[]; nextOffset: number | null }>(await run(ctx, "workspace.objects", { kind: "whiteboard", limit: 3, offset: 3 }));
    expect(rest.items.map((item) => item.title)).toEqual(["雨夜"]);
    expect(rest.nextOffset).toBeNull();
    const rain = ok<{ items: ObjectRow[]; total: number }>(await run(ctx, "workspace.objects", { kind: "whiteboard", q: "雨" }));
    expect(rain.total).toBe(2);
    expect(rain.items.map((item) => item.title)).toEqual(["雨天", "雨夜"]);
    expect(ok<{ total: number }>(await run(ctx, "workspace.objects", { kind: "draft" })).total).toBe(0);
    expect((await run(ctx, "workspace.objects", { kind: "note" })).status).toBe("error");
  });
});

describe("finding things by name", () => {
  it("lists the things whose name has the text, by kind, a few of each, and where each one opens", async () => {
    const ctx = await boot();
    const a = await project(ctx, "雨夜项目");
    const b = await project(ctx, "晴天项目");
    ok(await run(ctx, "whiteboard.create", { projectId: b, title: "雨的素材墙" }));
    ok(await run(ctx, "draft.create", { projectId: a, title: "雨夜解说", text: "x" }));
    await note(ctx, "雨夜笔记");
    await note(ctx, "无关笔记");
    const comic = seedComic(ctx.app, { title: "雨夜漫画", pageCount: 2 });
    const chat = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: b })).sessionId;
    sql(ctx).prepare("UPDATE agent_sessions SET title = ? WHERE id = ?").run("聊聊雨夜", chat);

    const found = ok<{ groups: FindGroup[] }>(await run(ctx, "workspace.find", { q: "雨夜" })).groups;
    expect(found.map((item) => item.type)).toEqual(["project", "conversation", "comic", "note", "draft"]);
    expect(found[0]!.items[0]).toMatchObject({ title: "雨夜项目", contextId: a, open: { kind: "project", id: a } });
    expect(found[1]!.items[0]).toMatchObject({ title: "聊聊雨夜", contextId: b, contextName: "晴天项目", open: { kind: "conversation", id: chat, general: true } });
    // A work and a note are not in a context of their own: they open where the person is.
    expect(found[2]!.items[0]).toMatchObject({ title: "雨夜漫画", open: { kind: "work", id: comic.workId } });
    expect("contextId" in found[2]!.items[0]!).toBe(false);
    expect(found[3]!.items.map((item) => item.title)).toEqual(["雨夜笔记"]);
    expect(found[4]!.items[0]).toMatchObject({ title: "雨夜解说", contextId: a, contextName: "雨夜项目" });
    // Narrowed to the kind of one view, and a view that lists none finds none.
    expect(ok<{ groups: FindGroup[] }>(await run(ctx, "workspace.find", { q: "雨", view: "whiteboard" })).groups.map((item) => item.type)).toEqual(["whiteboard"]);
    expect(ok<{ groups: FindGroup[] }>(await run(ctx, "workspace.find", { q: "雨", view: "comic" })).groups.map((item) => item.type)).toEqual(["comic"]);
    expect(ok<{ groups: FindGroup[] }>(await run(ctx, "workspace.find", { q: "雨", view: "downloads" })).groups).toEqual([]);
    expect(ok<{ groups: FindGroup[] }>(await run(ctx, "workspace.find", { q: "不存在的名字" })).groups).toEqual([]);
    // A percent sign or an underscore in the text is the character itself.
    expect(ok<{ groups: FindGroup[] }>(await run(ctx, "workspace.find", { q: "%" })).groups).toEqual([]);
    // At most `perType` of a kind.
    for (let index = 0; index < 6; index += 1) await note(ctx, `雨夜记录${index}`);
    expect(ok<{ groups: FindGroup[] }>(await run(ctx, "workspace.find", { q: "雨夜记录", perType: 3 })).groups[0]!.items).toHaveLength(3);
    expect((await run(ctx, "workspace.find", { q: "雨夜", perType: 11 })).status).toBe("error");
    expect((await run(ctx, "workspace.find", { q: "" })).status).toBe("error");
  });

  it("does not offer a conversation, work or resource that cannot be opened", async () => {
    const ctx = await boot();
    const lost = seedComic(ctx.app, { title: "找不到的雨夜", pageCount: 2 });
    leaveLibrary(ctx, lost.revisionId);
    const sessionId = await openResourceSession(ctx, lost.resourceId, null, { ran: true });
    const found = ok<{ groups: FindGroup[] }>(await run(ctx, "workspace.find", { q: "雨夜" })).groups;
    expect(found.some((group) => group.type === "conversation")).toBe(false);
    // Nor is its work, which has no resource in a library path left (A-113).
    expect(found.some((group) => group.type === "comic")).toBe(false);
    void sessionId;
  });
});

describe("only the person's own interface asks", () => {
  it("is refused to an agent, whichever of the four it asks", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    let counter = 0;
    for (const [commandId, input] of [
      ["workspace.sidebar", { view: "home" }], ["workspace.items", { view: "note", contextId: a, limit: 5 }], ["workspace.objects", { kind: "draft" }], ["workspace.find", { q: "甲" }],
    ] as const) {
      counter += 1;
      const asAgent = await ctx.app.call({ kind: "agent", id: "agent-sidebar" }, { commandId, idempotencyKey: `sidebar-agent-${counter}`, input }, ctx.grant.handle);
      expect(asAgent.status, commandId).toBe("error");
      expect(ok(await run(ctx, commandId, input as Record<string, unknown>)), commandId).toBeTruthy();
    }
  });
});

describe("what the shell keeps of the rail", () => {
  it("starts from the home with every icon shown, and keeps what the person changed, a part at a time", async () => {
    const ctx = await boot();
    expect(readShell(ctx.app.store).rail).toEqual({ hidden: [], view: "home", open: {}, settingsPage: null, order: [], display: {} });
    ok(await run(ctx, "settings.setShell", { rail: { hidden: ["whiteboard", "mindmap"], view: "comic" } }));
    ok(await run(ctx, "settings.setShell", { rail: { open: { comic: ["", "prj_a"] } } }));
    ok(await run(ctx, "settings.setShell", { rail: { open: { note: ["prj_b"] }, settingsPage: "storage" } }));
    expect(readShell(ctx.app.store).rail).toEqual({ hidden: ["whiteboard", "mindmap"], view: "comic", open: { comic: ["", "prj_a"], note: ["prj_b"] }, settingsPage: "storage", order: [], display: {} });
    // A part that is named again replaces it; the rest is as it was; the widths and the reading style are not touched.
    ok(await run(ctx, "settings.setShell", { rail: { hidden: [], settingsPage: null } }));
    expect(readShell(ctx.app.store)).toMatchObject({ rail: { hidden: [], view: "comic", open: { comic: ["", "prj_a"], note: ["prj_b"] }, settingsPage: null }, sidebar: { visible: true, width: 260 }, reading: DEFAULT_SHELL_PREFERENCE.reading });
    expect((await run(ctx, "settings.setShell", { rail: { hidden: ["home"] } })).status).toBe("error");
    expect((await run(ctx, "settings.setShell", { rail: { view: "settings" } })).status).toBe("error");
    expect((await run(ctx, "settings.setShell", { rail: { surprise: 1 } })).status).toBe("error");
  });

  it("keeps what the window's close button does: into the tray at first, out of MANGA once chosen, and a record saved before it reads into the tray (A-136)", async () => {
    const ctx = await boot();
    expect(readShell(ctx.app.store).window).toEqual({ closeToTray: true });
    ok(await run(ctx, "settings.setShell", { window: { closeToTray: false } }));
    expect(readShell(ctx.app.store)).toMatchObject({ window: { closeToTray: false }, rail: { view: "home" } });
    ok(await run(ctx, "settings.setShell", { rail: { view: "comic" } }));
    expect(readShell(ctx.app.store).window).toEqual({ closeToTray: false });
    expect((await run(ctx, "settings.setShell", { window: { closeToTray: "no" } })).status).toBe("error");
    expect((await run(ctx, "settings.setShell", { window: { minimizeToTray: true } })).status).toBe("error");
    const { window: _window, ...older } = DEFAULT_SHELL_PREFERENCE;
    sql(ctx).prepare("UPDATE config SET value_json = ? WHERE key = 'shell.layout'").run(JSON.stringify(older));
    expect(readShell(ctx.app.store).window).toEqual({ closeToTray: true });
  });

  it("persists and resets the dragged quick-note position in shell.layout without losing sibling shell settings", async () => {
    const ctx = await boot();
    expect(readShell(ctx.app.store).quickNote).toBeNull();
    ok(await run(ctx, "settings.setShell", { quickNote: { x: 240, y: 128 } }));
    expect(readShell(ctx.app.store).quickNote).toEqual({ x: 240, y: 128 });
    // Unrelated shell patches keep the saved quick-note position untouched.
    ok(await run(ctx, "settings.setShell", { rail: { view: "comic" } }));
    expect(readShell(ctx.app.store).quickNote).toEqual({ x: 240, y: 128 });
    // Explicit null clears back to default centered placement.
    ok(await run(ctx, "settings.setShell", { quickNote: null }));
    expect(readShell(ctx.app.store).quickNote).toBeNull();
    // Invalid coordinates are rejected by the contract.
    expect((await run(ctx, "settings.setShell", { quickNote: { x: -10, y: 20 } })).status).toBe("error");
    expect((await run(ctx, "settings.setShell", { quickNote: { x: 10.5, y: 20 } })).status).toBe("error");
    // Legacy v2 shell.layout JSON without quickNote parses cleanly with null.
    const { quickNote: _quickNote, ...older } = DEFAULT_SHELL_PREFERENCE;
    sql(ctx).prepare("UPDATE config SET value_json = ? WHERE key = 'shell.layout'").run(JSON.stringify(older));
    expect(readShell(ctx.app.store).quickNote).toBeNull();
  });

  it("reads a version 2 record saved before the rail was kept, with the defaults, and writes it back whole", async () => {
    const ctx = await boot();
    const { rail: _rail, ...older } = DEFAULT_SHELL_PREFERENCE;
    sql(ctx).prepare("INSERT INTO config(key, revision, value_json) VALUES ('shell.layout', 1, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json").run(JSON.stringify({ ...older, spoilerGuard: true }));
    expect(ShellPreferenceSchema.safeParse(older).success).toBe(true);
    expect(readShell(ctx.app.store)).toMatchObject({ spoilerGuard: true, rail: { hidden: [], view: "home" } });
    ok(await run(ctx, "settings.setShell", { rail: { view: "note" } }));
    expect(JSON.parse((sql(ctx).prepare("SELECT value_json FROM config WHERE key = 'shell.layout'").get() as { value_json: string }).value_json).rail).toEqual({ hidden: [], view: "note", open: {}, settingsPage: null, order: [], display: {} });
  });

  it("keeps a record a newer version wrote when going back a version, and writes it back without what it does not know", async () => {
    const ctx = await boot();
    const newer = { ...DEFAULT_SHELL_PREFERENCE, spoilerGuard: true, sidebar: { visible: false, width: 320 }, reading: { ...DEFAULT_SHELL_PREFERENCE.reading, theme: "night", glyphs: "wide" }, toolbar: { pinned: true } };
    sql(ctx).prepare("INSERT INTO config(key, revision, value_json) VALUES ('shell.layout', 1, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json").run(JSON.stringify(newer));
    expect(readShell(ctx.app.store)).toMatchObject({ spoilerGuard: true, sidebar: { visible: false, width: 320 }, reading: { theme: "night" } });
    ok(await run(ctx, "settings.setShell", { dock: { width: 400 } }));
    const stored = JSON.parse((sql(ctx).prepare("SELECT value_json FROM config WHERE key = 'shell.layout'").get() as { value_json: string }).value_json);
    expect(stored).toMatchObject({ spoilerGuard: true, sidebar: { visible: false, width: 320 }, dock: { width: 400 }, reading: { theme: "night" } });
    expect(stored).not.toHaveProperty("toolbar");
    expect(stored.reading).not.toHaveProperty("glyphs");
  });
});

describe("tabs of the kinds that are gone", () => {
  const tab = (id: string, kind: string, target: Record<string, unknown> = {}) => ({ id, kind, target, title: id, view: {} });
  const state = (patch: Partial<WorkspaceState>): WorkspaceState => ({ ...EMPTY_WORKSPACE_STATE, ...patch });

  it("are not given back when a context is loaded, and nothing else about the state changes", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const saved = state({
      preset: "two", layout: { grid: { root: { type: "branch" } } }, focusedTab: "t-search",
      tabs: [tab("t-lib", "library", { page: "overview" }), tab("t-search", "search"), tab("t-set", "settings", { page: "general" }), tab("t-note", "note", { objectId: "n1" }), tab("t-plug", "plugins"), tab("t-keys", "keys"), tab("t-future", "hologram")],
      closed: [tab("c-set", "settings"), tab("c-rec", "records", { section: "records" })],
    });
    ok(await run(ctx, "workspace.saveContext", { contextId: a, state: saved }));
    const back = ok<{ state: WorkspaceState }>(await run(ctx, "workspace.loadContext", { contextId: a })).state;
    expect(back.tabs.map((item) => item.id)).toEqual(["t-lib", "t-note", "t-future"]);
    expect(back.closed.map((item) => item.id)).toEqual(["c-rec"]);
    // The tab that had the focus is gone: the first one left takes it. The layout and the preset are as they were saved.
    expect(back.focusedTab).toBe("t-lib");
    expect(back).toMatchObject({ preset: "two", layout: { grid: { root: { type: "branch" } } } });
    expect(back.tabs[2]).toMatchObject({ kind: "hologram" });
    // The row is not rewritten by reading, and is replaced by the next save.
    expect(JSON.parse((sql(ctx).prepare("SELECT state_json FROM workspace_contexts WHERE context_id = ?").get(a) as { state_json: string }).state_json).tabs).toHaveLength(7);
    ok(await run(ctx, "workspace.saveContext", { contextId: a, state: back }));
    expect(JSON.parse((sql(ctx).prepare("SELECT state_json FROM workspace_contexts WHERE context_id = ?").get(a) as { state_json: string }).state_json).tabs).toHaveLength(3);
  });
});
