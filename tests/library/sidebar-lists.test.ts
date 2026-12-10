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

const sidebar = async (ctx: App, view: string, extra: Record<string, unknown> = {}) => ok<SidebarView>(await run(ctx, "workspace.sidebar", { view, ...extra }));
const group = (view: SidebarView, contextId: string | null) => view.groups.find((item) => item.contextId === contextId)!;
const titles = (items: SidebarItem[]) => items.map((item) => item.title);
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
  it("lists 最近 and each project with top-level entities in one list by latest activity, eight of it, and excludes notes and work conversations (A-103, A-157)", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const b = await project(ctx, "项目乙");
    const novel = ok<{ workId: string; resourceId: string }>(await run(ctx, "library.importText", { title: "雨夜行人", bytes: [...Buffer.from("雨夜里，一个行人撑着伞走过石桥。")] }));
    await material(ctx, a, "work", novel.workId);
    for (let index = 1; index <= 7; index += 1) {
      ok(await run(ctx, "draft.create", { projectId: a, title: `甲的文稿${index}`, text: "合成正文" }));
    }
    const comic = seedComic(ctx.app, { title: "某漫画", pageCount: 3 });
    await material(ctx, a, "work", comic.workId);
    ok(await run(ctx, "whiteboard.create", { projectId: a, title: "素材墙" }));
    const projChat = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: a })).sessionId;
    const freeChat = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: null })).sessionId;
    // Companion assets & scratchpad notes must NOT leak into Home (A-157 Clean Home).
    const projNote = await note(ctx, "项目里的笔记");
    await material(ctx, a, "note", projNote);
    const workNote = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "作品笔记", text: "内容", workId: comic.workId })).objectId;
    const loose = await note(ctx, "不属于任何项目的笔记");
    const workChat = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: comic.workId } })).sessionId;
    const resChat = await openResourceSession(ctx, comic.resourceId, a, { ran: true });

    const view = await sidebar(ctx, "home");
    expect(view.downloads).toBeNull();
    expect(view.groups.map((item) => [item.contextId, item.kind])).toEqual([[null, "recent"], [expect.any(String), "project"], [expect.any(String), "project"]]);
    const mine = group(view, a);
    expect(mine.name).toBe("项目甲");
    expect(mine.sections.map((section) => [section.type, section.total])).toEqual([["all", 11]]);
    const list = mine.sections[0]!;
    expect(list.items).toHaveLength(8);
    expect(list.nextCursor).toEqual(expect.any(String));
    expect(list.loaded).toBe(true);
    // Every top-level kind in one list, newest activity first.
    expect(new Set(list.items.map((item) => item.type)).size).toBeGreaterThan(1);
    const times = list.items.map((item) => item.updatedAt ?? "");
    expect(times).toEqual([...times].sort().reverse());
    // The rest is there to page through, and the count is what the pages hold.
    const rest = ok<{ type: string; total: number; items: SidebarItem[]; nextCursor: string | null }>(await run(ctx, "workspace.items", { view: "home", contextId: a, limit: 20, cursor: list.nextCursor! }));
    expect(rest).toMatchObject({ type: "all", total: 11, nextCursor: null });
    expect(rest.items).toHaveLength(3);
    const allMine = [...list.items, ...rest.items];
    expect(new Set(allMine.map((item) => item.key)).size).toBe(11);
    expect(allMine.some((item) => item.open.id === projChat)).toBe(true);
    expect(allMine.some((item) => item.type === "note")).toBe(false);
    expect(allMine.some((item) => item.open.id === resChat || item.open.id === workChat)).toBe(false);
    // A project with nothing in it is still listed, with an empty list.
    expect(group(view, b).sections).toEqual([{ type: "all", total: 0, items: [], loaded: true, nextCursor: null }]);
    // 最近 holds ONLY daily works/resources and free (shared) conversations — zero notes and zero work conversations.
    const recentItems = group(view, null).sections[0]!.items;
    expect(group(view, null).sections.map((section) => [section.type, section.total])).toEqual([["all", 1]]);
    expect(recentItems.map((item) => item.open.id)).toEqual([freeChat]);
    expect(recentItems.some((item) => item.open.id === loose || item.open.id === workNote || item.open.id === workChat)).toBe(false);
  });

  it("answers a group that was not asked for with its counts only, and every group in full when none is named", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const b = await project(ctx, "项目乙");
    const comicA = seedComic(ctx.app, { title: "甲的漫画", pageCount: 2 });
    const comicB = seedComic(ctx.app, { title: "乙的漫画", pageCount: 2 });
    await material(ctx, a, "work", comicA.workId);
    await material(ctx, b, "work", comicB.workId);
    const narrow = await sidebar(ctx, "comic", { open: [a] });
    const [recent, ma, mb] = [group(narrow, null), group(narrow, a), group(narrow, b)];
    expect(ma.sections[0]).toMatchObject({ type: "comic", total: 1, loaded: true });
    expect(titles(ma.sections[0]!.items)).toEqual(["甲的漫画"]);
    expect(mb.sections[0]).toMatchObject({ type: "comic", total: 1, loaded: false, items: [] });
    expect(recent.sections[0]).toMatchObject({ total: 0, loaded: true });
    const wide = await sidebar(ctx, "comic");
    expect(titles(group(wide, b).sections[0]!.items)).toEqual(["乙的漫画"]);
  });
});

describe("a view of one kind", () => {
  it("conversations: flat timeline across active projects, works, and free chats with ownership tags and filters, excluding unopenable resources and archived projects (A-157)", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const archived = await project(ctx, "已归档项目");
    const chat = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: a })).sessionId;
    const free = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: null })).sessionId;
    const archivedChat = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: archived })).sessionId;
    ok(await run(ctx, "project.update", { projectId: archived, status: "archived" }));
    const comic = seedComic(ctx.app, { title: "对话的漫画", pageCount: 2 });
    const quiet = seedComic(ctx.app, { title: "没问过的漫画", pageCount: 2 });
    const gone = seedComic(ctx.app, { title: "文件不在的漫画", pageCount: 2 });
    const workTopic = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: comic.workId } })).sessionId;
    ok(await run(ctx, "conversation.rename", { sessionId: workTopic, title: "讨论角色动机" }));
    const asked = await openResourceSession(ctx, comic.resourceId, a, { ran: true });
    await openResourceSession(ctx, quiet.resourceId, a);
    await openResourceSession(ctx, gone.resourceId, a, { ran: true });
    leaveLibrary(ctx, gone.revisionId);
    // A task is running in the conversation about the first comic.
    sql(ctx).prepare("INSERT INTO agent_runs(id, session_id, status, grant_handle, budget_json, input_text, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("run-live", asked, "running", ctx.grant.handle, "{}", "再问", "2026-10-03T00:00:00.000Z", "2026-10-03T00:00:00.000Z");

    const view = await sidebar(ctx, "conversation", { perGroup: 20 });
    expect(view.groups).toEqual([]);
    expect(view.projects).toEqual([{ id: a, name: "项目甲" }]);
    const flat = view.conversations!;
    expect(flat.type).toBe("conversation");
    expect(flat.total).toBe(4);
    expect(flat.nextCursor).toBeNull();
    expect(flat.items.map((item) => item.open.id)).toEqual(expect.arrayContaining([chat, free, workTopic, asked]));
    expect(flat.items.some((item) => item.open.id === archivedChat)).toBe(false);
    expect(flat.items.find((item) => item.open.id === asked)).toMatchObject({
      title: "对话的漫画", running: true, open: { kind: "conversation", general: false }, contextId: a, contextName: "项目甲",
      owner: { kind: "project", label: "项目甲" },
    });
    expect(flat.items.find((item) => item.open.id === chat)).toMatchObject({
      running: false, open: { kind: "conversation", general: true }, owner: { kind: "project", label: "项目甲" },
    });
    expect(flat.items.find((item) => item.open.id === workTopic)).toMatchObject({
      title: "讨论角色动机", detail: "对话的漫画", owner: { kind: "work", label: "对话的漫画" },
      open: { kind: "conversation", general: true, place: { kind: "work", id: comic.workId, mediaKind: "comic" } },
    });
    expect(flat.items.find((item) => item.open.id === free)).toMatchObject({
      owner: { kind: "free", label: null }, contextId: null, open: { kind: "conversation", general: true },
    });

    // Ownership filters narrow accurately.
    const onlyProject = (await sidebar(ctx, "conversation", { conversationFilter: "project", perGroup: 20 })).conversations!;
    expect(new Set(onlyProject.items.map((i) => i.open.id))).toEqual(new Set([chat, asked]));
    const onlyWork = (await sidebar(ctx, "conversation", { conversationFilter: "work", perGroup: 20 })).conversations!;
    expect(onlyWork.items.map((i) => i.open.id)).toEqual([workTopic]);
    const onlyFree = (await sidebar(ctx, "conversation", { conversationFilter: "free", perGroup: 20 })).conversations!;
    expect(onlyFree.items.map((i) => i.open.id)).toEqual([free]);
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

    const comics = group(await sidebar(ctx, "comic"), a).sections[0]!;
    // Newest first; the work opens its page, the resource opens its reader; the one whose file is gone is not offered.
    expect(comics.items.map((item) => [item.title, item.open.kind])).toEqual([["第二部", "resource"], ["第一部", "work"]]);
    expect(comics.items[0]).toMatchObject({ open: { kind: "resource", id: second.resourceId, workId: second.workId, mediaKind: "comic" }, materialId: expect.any(String) });
    expect(comics.items[1]).toMatchObject({ open: { kind: "work", id: first.workId, mediaKind: "comic" } });
    expect(group(await sidebar(ctx, "video"), a).sections[0]!.items.map((item) => item.title)).toEqual(["某番第1话"]);
    expect(group(await sidebar(ctx, "novel"), a).sections[0]).toMatchObject({ total: 0, items: [] });

    // In 最近: the resources opened there, by the latest time.
    ok(await run(ctx, "progress.setPage", { contextId: null, resourceId: first.resourceId, resourceRevisionId: first.revisionId, pageId: first.pageIds[0] }));
    ok(await run(ctx, "progress.setPage", { contextId: a, resourceId: second.resourceId, resourceRevisionId: second.revisionId, pageId: second.pageIds[0] }));
    ok(await run(ctx, "progress.setPage", { contextId: null, resourceId: second.resourceId, resourceRevisionId: second.revisionId, pageId: second.pageIds[1] }));
    sql(ctx).prepare("UPDATE progress SET last_interaction_at = ? WHERE context_id = '' AND resource_id = ?").run("2026-10-06T00:00:00.000Z", first.resourceId);
    sql(ctx).prepare("UPDATE progress SET last_interaction_at = ? WHERE context_id = '' AND resource_id = ?").run("2026-10-07T00:00:00.000Z", second.resourceId);
    const recent = group(await sidebar(ctx, "comic"), null).sections[0]!;
    expect(recent.items.map((item) => item.title)).toEqual(["第二部", "第一部"]);
    expect(recent.items.every((item) => item.open.kind === "resource" && item.contextId === null)).toBe(true);
    // The position kept in the project is not "最近".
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
    // Link workA and workB to the same Bangumi virtual entry.
    for (const workId of [workA.workId, workB.workId]) {
      sql(ctx).prepare(
        "INSERT INTO work_links(work_id, provider_id, external_id, snapshot_json, confirmed_at, namespace, link_state) VALUES (?,?,?,?,?,?,?)",
      ).run(workId, "bangumi", "540321", "{}", "2026-10-01T00:00:00.000Z", "bangumi:subject", "linked");
    }
    // Give workA an extra manual episode and realistic long fansub titles + ordinal labels.
    sql(ctx).prepare("UPDATE resources SET title = ?, ordinal_label = ? WHERE id = ?").run(longFile, "第 1 集", workA.resourceId);
    sql(ctx).prepare("UPDATE resources SET title = ?, ordinal_label = ? WHERE id = ?").run(sibFile, "第 2 集", workB.resourceId);
    const manualEp = seedVideo(ctx.app, { title: manualFile });
    sql(ctx).prepare("UPDATE resources SET work_id = ?, ordinal_label = ? WHERE id = ?").run(workA.workId, "第 3 集", manualEp.resourceId);
    // Make solo an ungrouped resource with no parent work.
    sql(ctx).prepare("UPDATE resources SET work_id = NULL WHERE id = ?").run(solo.resourceId);

    // Pre-existing legacy auto-added episode rows (inserted before workA was added, simulating older projects).
    ok(await run(ctx, "project.addMaterial", { projectId: p, kind: "resource", targetId: workA.resourceId, origin: "auto" }));
    ok(await run(ctx, "project.addMaterial", { projectId: p, kind: "resource", targetId: workB.resourceId, origin: "auto" }));
    // Explicitly pinned single episode (origin: "manual") and ungrouped solo file (origin: "auto").
    await material(ctx, p, "resource", manualEp.resourceId);
    ok(await run(ctx, "project.addMaterial", { projectId: p, kind: "resource", targetId: solo.resourceId, origin: "auto" }));
    // Adding whole workA now collapses both auto-added episodes of workA and Bangumi sibling workB.
    await material(ctx, p, "work", workA.workId);

    const videoSection = group(await sidebar(ctx, "video"), p).sections[0]!;
    expect(videoSection.total).toBe(3);
    expect(new Set(videoSection.items.map((item) => item.key))).toEqual(new Set([
      `resource:${manualEp.resourceId}`,
      `resource:${solo.resourceId}`,
      `work:${workA.workId}`,
    ]));
    // The surviving manual episode uses `作品名 · 第 N 集` and preserves the raw fansub filename in `detail`.
    const manualItem = videoSection.items.find((item) => item.key === `resource:${manualEp.resourceId}`)!;
    expect(manualItem.title).toBe("相反的你和我 · 第 3 集");
    expect(manualItem.detail).toBe(manualFile);
    expect(manualItem.autoAdded).toBeUndefined();
    // The ungrouped solo file has no ordinal label, keeps its title verbatim, and omits the removed `autoAdded` badge field (revised A-155).
    const soloItem = videoSection.items.find((item) => item.key === `resource:${solo.resourceId}`)!;
    expect(soloItem.title).toBe("孤立单集素材");
    expect(soloItem.detail).toBeNull();
    expect(soloItem.autoAdded).toBeUndefined();
    expect(videoSection.items.find((item) => item.key === `work:${workA.workId}`)!.autoAdded).toBeUndefined();
    // Home mixed view agrees on the exact collapsed count and items, with no `autoAdded` flag.
    const homeSection = group(await sidebar(ctx, "home"), p).sections[0]!;
    expect(homeSection.total).toBe(3);
    expect(homeSection.items.some((item) => item.key === `resource:${workA.resourceId}` || item.key === `resource:${workB.resourceId}`)).toBe(false);
    expect(homeSection.items.find((item) => item.key === `resource:${solo.resourceId}`)!.autoAdded).toBeUndefined();
    expect(homeSection.items.find((item) => item.key === `work:${workA.workId}`)!.autoAdded).toBeUndefined();

    // Neither `origin: "auto"` nor `origin: "manual"` project works emit `autoAdded` (revised A-155: "自动" badge removed).
    const autoComic = seedComic(ctx.app, { title: "自动加入的漫画", pageCount: 2 });
    const manualComic = seedComic(ctx.app, { title: "手动加入的漫画", pageCount: 2 });
    ok(await run(ctx, "project.addMaterial", { projectId: p, kind: "work", targetId: autoComic.workId, origin: "auto" }));
    await material(ctx, p, "work", manualComic.workId);
    ok(await run(ctx, "progress.setPage", { contextId: null, resourceId: autoComic.resourceId, resourceRevisionId: autoComic.revisionId, pageId: autoComic.pageIds[0]! }));
    const comicView = await sidebar(ctx, "comic");
    const projectComics = group(comicView, p).sections[0]!.items;
    expect(projectComics.find((item) => item.key === `work:${autoComic.workId}`)!.autoAdded).toBeUndefined();
    expect(projectComics.find((item) => item.key === `work:${manualComic.workId}`)!.autoAdded).toBeUndefined();
    expect(group(comicView, null).sections[0]!.items.find((item) => item.key === `work:${autoComic.workId}`)!.autoAdded).toBeUndefined();
    const homeWithComics = group(await sidebar(ctx, "home"), p).sections[0]!.items;
    expect(homeWithComics.find((item) => item.key === `work:${autoComic.workId}`)!.autoAdded).toBeUndefined();
    expect(homeWithComics.find((item) => item.key === `work:${manualComic.workId}`)!.autoAdded).toBeUndefined();

    // Resource-bound conversations and workspace.find also format episode titles with raw filename in `detail`.
    const epSession = await openResourceSession(ctx, workA.resourceId, p, { ran: true });
    const convSection = (await sidebar(ctx, "conversation", { perGroup: 20 })).conversations!;
    expect(convSection.items.find((item) => item.open.id === epSession)).toMatchObject({
      title: "相反的你和我 · 第 1 集",
      detail: longFile,
      owner: { kind: "project", label: "番剧解说" },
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
    const removedItem = group(await sidebar(ctx, "video"), pRemoved).sections[0]!.items[0]!;
    expect(removedItem).toMatchObject({ title: "旧归档番剧 · 第 2 集", detail: "[Sub] Removed - 02.mkv" });

    // When raw resource title already equals its ordinal label, detail stays null instead of repeating the work title.
    const plainOrdinal = seedVideo(ctx.app, { title: "第 4 集" });
    sql(ctx).prepare("UPDATE resources SET work_id = ?, ordinal_label = ? WHERE id = ?").run(workA.workId, "第 4 集", plainOrdinal.resourceId);
    await material(ctx, pRemoved, "resource", plainOrdinal.resourceId);
    const plainItem = group(await sidebar(ctx, "video"), pRemoved).sections[0]!.items.find((item) => item.key === `resource:${plainOrdinal.resourceId}`)!;
    expect(plainItem).toMatchObject({ title: "相反的你和我 · 第 4 集", detail: null });
  });

  it("sorts re-added project works and resources by max(seenAt, addedAt) so stale project progress does not bury them behind the 8-item Home cutoff", async () => {
    const ctx = await boot();
    const p = await project(ctx, "重开排序项目");
    const anime = seedVideo(ctx.app, { title: "尼古喵喵" });
    const solo = seedVideo(ctx.app, { title: "独立片段" });
    sql(ctx).prepare("UPDATE resources SET work_id = NULL WHERE id = ?").run(solo.resourceId);

    // Record older project progress for both the anime work and the standalone resource, then remove & re-add them later.
    ok(await run(ctx, "progress.setTime", { contextId: p, resourceId: anime.resourceId, resourceRevisionId: anime.revisionId, timeMs: 3_000 }));
    ok(await run(ctx, "progress.setTime", { contextId: p, resourceId: solo.resourceId, resourceRevisionId: solo.revisionId, timeMs: 2_000 }));
    sql(ctx).prepare("UPDATE progress SET last_interaction_at = ? WHERE context_id = ?").run("2026-10-01T00:00:00.000Z", p);

    // Fill the project with 8 newer whiteboards so a stale timestamp would be hidden past the 8-item Home page.
    for (let i = 1; i <= 8; i += 1) {
      const board = ok<{ board: { id: string } }>(await run(ctx, "whiteboard.create", { projectId: p, title: `白板 ${i}` })).board;
      sql(ctx).prepare("UPDATE whiteboards SET updated_at = ? WHERE id = ?").run(`2026-10-05T00:00:0${i}.000Z`, board.id);
    }

    const workMatId = await material(ctx, p, "work", anime.workId);
    const soloMatId = await material(ctx, p, "resource", solo.resourceId);
    sql(ctx).prepare("UPDATE project_materials SET added_at = ? WHERE id = ?").run("2026-10-10T00:00:02.000Z", workMatId);
    sql(ctx).prepare("UPDATE project_materials SET added_at = ? WHERE id = ?").run("2026-10-10T00:00:01.000Z", soloMatId);

    const homeSection = group(await sidebar(ctx, "home"), p).sections[0]!;
    expect(homeSection.total).toBe(10);
    expect(homeSection.items).toHaveLength(8);
    expect(homeSection.items.slice(0, 2).map((item) => item.key)).toEqual([
      `work:${anime.workId}`,
      `resource:${solo.resourceId}`,
    ]);
    expect(homeSection.items[0]!.updatedAt).toBe("2026-10-10T00:00:02.000Z");
    expect(homeSection.items[1]!.updatedAt).toBe("2026-10-10T00:00:01.000Z");

    // Once newer playback occurs after `added_at`, the newer `seenAt` takes over.
    sql(ctx).prepare("UPDATE progress SET last_interaction_at = ? WHERE context_id = ? AND resource_id = ?").run("2026-10-12T00:00:00.000Z", p, solo.resourceId);
    const updatedHome = group(await sidebar(ctx, "home"), p).sections[0]!;
    expect(updatedHome.items.slice(0, 2).map((item) => item.key)).toEqual([
      `resource:${solo.resourceId}`,
      `work:${anime.workId}`,
    ]);
    expect(updatedHome.items[0]!.updatedAt).toBe("2026-10-12T00:00:00.000Z");
  });

  it("notes: groups by work (merging Bangumi siblings and deduplicating across projects), puts work-less notes in bottom 随手记, and filters by 当前项目 (A-157)", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const b = await project(ctx, "项目乙");
    const workA = seedVideo(ctx.app, { title: "相反的你和我" });
    const workB = seedVideo(ctx.app, { title: "相反的你和我 [ANi]" });
    const otherWork = seedComic(ctx.app, { title: "另一部漫画", pageCount: 2 });
    // Ensure workA is deterministically the canonical sibling (resolveWorkFamily orders by last_opened_at DESC, created_at ASC, id ASC).
    sql(ctx).prepare("UPDATE works SET created_at = ? WHERE id = ?").run("2026-10-01T00:00:00.000Z", workA.workId);
    sql(ctx).prepare("UPDATE works SET created_at = ? WHERE id = ?").run("2026-10-01T00:00:01.000Z", workB.workId);
    // Link workA and workB to the same Bangumi entry so their notes collapse into ONE work group.
    for (const workId of [workA.workId, workB.workId]) {
      sql(ctx).prepare(
        "INSERT INTO work_links(work_id, provider_id, external_id, snapshot_json, confirmed_at, namespace, link_state) VALUES (?,?,?,?,?,?,?)",
      ).run(workId, "bangumi", "540999", "{}", "2026-10-01T00:00:00.000Z", "bangumi:subject", "linked");
    }
    await material(ctx, a, "work", workA.workId);
    await material(ctx, b, "work", workA.workId);
    await material(ctx, b, "work", otherWork.workId);

    const nWorkA = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "甲版分镜笔记", text: "正文", workId: workA.workId })).objectId;
    const nWorkB = ok<{ objectId: string }>(await run(ctx, "notes.create", {
      title: "乙版字幕笔记", text: "正文", resourceId: workB.resourceId, resourceRevisionId: workB.revisionId,
      locator: { kind: "temporal", startMs: 1000, endMs: 2000 },
    })).objectId;
    const nOther = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "漫画构图", text: "正文", workId: otherWork.workId })).objectId;
    const loose = await note(ctx, "游离的随手记");
    const removed = await note(ctx, "删除的笔记");
    // Adding the same work note to two projects must never duplicate it in Note view.
    await material(ctx, a, "note", nWorkA);
    await material(ctx, b, "note", nWorkA);
    ok(await run(ctx, "notes.delete", { objectId: removed }));
    sql(ctx).prepare("UPDATE content_objects SET updated_at = ? WHERE id = ?").run("2026-10-05T00:00:00.000Z", nWorkB);
    sql(ctx).prepare("UPDATE content_objects SET updated_at = ? WHERE id = ?").run("2026-10-04T00:00:00.000Z", nWorkA);
    sql(ctx).prepare("UPDATE content_objects SET updated_at = ? WHERE id = ?").run("2026-10-03T00:00:00.000Z", nOther);
    sql(ctx).prepare("UPDATE content_objects SET updated_at = ? WHERE id = ?").run("2026-10-06T00:00:00.000Z", loose);

    const allView = await sidebar(ctx, "note");
    expect(allView.groups.map((g) => [g.kind, g.name])).toEqual([
      ["work", "相反的你和我"],
      ["work", "另一部漫画"],
      ["scratchpad", "随手记"],
    ]);
    const familyGroup = allView.groups[0]!;
    expect(familyGroup.groupId).toBe(workA.workId);
    expect(familyGroup.mediaKind).toBe("video");
    expect(titles(familyGroup.sections[0]!.items)).toEqual(["乙版字幕笔记", "甲版分镜笔记"]);
    expect(familyGroup.sections[0]!.items.every((item) => item.materialId === null && item.contextId === null)).toBe(true);
    expect(allView.groups[2]!.groupId).toBe("scratchpad");
    expect(allView.groups[2]!.sections[0]!.items.map((item) => item.open.id)).toEqual([loose]);

    // Filter `project` keeps only works referenced by project A (including Bangumi siblings) and omits 随手记.
    const projAView = await sidebar(ctx, "note", { noteFilter: "project", contextId: a });
    expect(projAView.groups.map((g) => [g.kind, g.groupId])).toEqual([["work", workA.workId]]);
    expect(titles(projAView.groups[0]!.sections[0]!.items)).toEqual(["乙版字幕笔记", "甲版分镜笔记"]);

    // Filter `project` with `contextId: null` ("最近") falls back safely to all groups.
    const fallbackView = await sidebar(ctx, "note", { noteFilter: "project", contextId: null });
    expect(fallbackView.groups).toHaveLength(3);

    // Deleting the last work-less note removes the bottom 随手记 group completely.
    ok(await run(ctx, "notes.delete", { objectId: loose }));
    const withoutScratchpad = await sidebar(ctx, "note");
    expect(withoutScratchpad.groups.some((g) => g.kind === "scratchpad")).toBe(false);
    expect(withoutScratchpad.groups.map((g) => g.kind)).toEqual(["work", "work"]);
  });

  it("omits project place so project conversations open in the main panel (A-159), keeps work/resource places, and lists only top-level conversations in Home (A-157)", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    const comic = seedComic(ctx.app, { title: "有作品的漫画", pageCount: 2 });
    const loose = seedComic(ctx.app, { title: "没有作品的漫画", pageCount: 2 });
    sql(ctx).prepare("UPDATE resources SET work_id = NULL WHERE id = ?").run(loose.resourceId);
    const inProject = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: a })).sessionId;
    const free = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: null })).sessionId;
    const aboutWork = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: comic.workId } })).sessionId;
    const aboutLoose = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "resource", id: loose.resourceId } })).sessionId;
    // A file of a work shows the work's conversations in its dock: its own conversation has no place there.
    const aboutEpisode = await openResourceSession(ctx, comic.resourceId, null, { ran: true });

    const conversations = await sidebar(ctx, "conversation", { perGroup: 20 });
    const convPlaceOf = (id: string) => conversations.conversations!.items.find((item) => item.open.id === id)!.open.place;
    expect(convPlaceOf(inProject)).toBeUndefined();
    expect(convPlaceOf(free)).toBeUndefined();
    expect(convPlaceOf(aboutWork)).toEqual({ kind: "work", id: comic.workId, mediaKind: "comic" });
    expect(convPlaceOf(aboutLoose)).toEqual({ kind: "resource", id: loose.resourceId, mediaKind: "comic" });
    expect(convPlaceOf(aboutEpisode)).toBeUndefined();

    const onPage = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "第一页", text: "分镜", resourceId: comic.resourceId, resourceRevisionId: comic.revisionId, locator: { kind: "image", pageId: comic.pageIds[0] }, quoteText: "第 1 页" })).objectId;
    const ofWork = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "总评", text: "整体不错", workId: comic.workId })).objectId;
    const ofLoose = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "散页", text: "一句", resourceId: loose.resourceId })).objectId;
    const ofNothing = await note(ctx, "随手记");
    const held = await note(ctx, "项目里的");
    await material(ctx, a, "note", held);
    const notes = await sidebar(ctx, "note", { perGroup: 20 });
    const noteItems = notes.groups.flatMap((g) => g.sections[0]!.items);
    const notePlaceOf = (id: string) => noteItems.find((item) => item.open.id === id)!.open.place;
    expect(notePlaceOf(onPage)).toEqual({ kind: "work", id: comic.workId, mediaKind: "comic" });
    expect(notePlaceOf(ofWork)).toEqual({ kind: "work", id: comic.workId, mediaKind: "comic" });
    expect(notePlaceOf(ofLoose)).toEqual({ kind: "resource", id: loose.resourceId, mediaKind: "comic" });
    expect(notePlaceOf(ofNothing)).toBeUndefined();
    expect(notePlaceOf(held)).toBeUndefined();
    // Home keeps project conversation (without project place, so it opens in the main panel) and free conversation, and excludes notes and work/resource conversations.
    const home = await sidebar(ctx, "home");
    expect(group(home, a).sections[0]!.items.find((item) => item.open.id === inProject)!.open.place).toBeUndefined();
    expect(group(home, null).sections[0]!.items.map((item) => item.open.id)).toEqual([free]);
    expect(group(home, a).sections[0]!.items.some((item) => item.type === "note")).toBe(false);
    expect(group(home, null).sections[0]!.items.some((item) => item.type === "note" || item.open.id === aboutWork || item.open.id === aboutLoose)).toBe(false);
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

    const notes = await sidebar(ctx, "note", { perGroup: 20 });
    const noteItems = notes.groups.flatMap((g) => g.sections[0]!.items);
    expect(noteItems.find((item) => item.open.id === onPage)?.open.place).toEqual(expectedPlace);
    expect(noteItems.find((item) => item.open.id === ofWork)?.open.place).toEqual(expectedPlace);
    // Standalone resource outside library locations has no work home, so its note opens in the main area.
    expect(noteItems.find((item) => item.open.id === ofLoose)?.open.place).toBeUndefined();

    const conversations = await sidebar(ctx, "conversation", { perGroup: 20 });
    expect(conversations.conversations!.items.find((item) => item.open.id === aboutWork)?.open.place).toEqual(expectedPlace);
    expect(conversations.conversations!.items.find((item) => item.open.id === aboutLoose)).toBeUndefined();

    // Clean Home (A-157): notes and work conversations are omitted from Home.
    const home = await sidebar(ctx, "home");
    expect(group(home, null).sections[0]!.items).toEqual([]);

    // Owner `works.get` exposes outside folder info for WorkHome's add-folder button; non-owner agent grants must not receive local paths.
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
    const boards = await sidebar(ctx, "whiteboard");
    expect(boards.groups.map((item) => item.contextId)).toEqual([expect.any(String), expect.any(String)]);
    expect(boards.groups.some((item) => item.kind === "recent")).toBe(false);
    expect(group(boards, a).sections[0]!.items[0]).toMatchObject({ title: "素材墙", open: { kind: "whiteboard", id: board }, contextId: a, contextName: "项目甲", materialId: null });
    expect(titles(group(boards, b).sections[0]!.items)).toEqual(["乙的白板"]);
    expect(titles(group(await sidebar(ctx, "mindmap"), a).sections[0]!.items)).toEqual(["结构导图"]);
    expect(titles(group(await sidebar(ctx, "draft"), a).sections[0]!.items)).toEqual(["解说词"]);
    expect(titles(group(await sidebar(ctx, "roughcut"), b).sections[0]!.items)).toEqual(["第一版粗剪"]);
    // The home lists them under their project only.
    const home = await sidebar(ctx, "home");
    expect(group(home, null).sections.some((section) => ["whiteboard", "mindmap", "draft", "roughcut"].includes(section.type))).toBe(false);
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
    const view = await sidebar(ctx, "downloads");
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
    expect(titles(group(await sidebar(ctx, "comic"), a).sections[0]!.items)).toEqual(["一部漫画"]);
    ok(await run(ctx, "project.removeMaterial", { projectId: a, materialId: added }));
    expect(group(await sidebar(ctx, "comic"), a).sections[0]!.items).toEqual([]);
    expect(titles(group(await sidebar(ctx, "comic"), b).sections[0]!.items)).toEqual(["一部漫画"]);
    // A work that is deleted from the library leaves the project's list.
    sql(ctx).prepare("DELETE FROM works WHERE id = ?").run(comic.workId);
    expect(group(await sidebar(ctx, "comic"), b).sections[0]).toMatchObject({ total: 0, items: [] });
    // An archived project is not in the sidebar; a deleted one is gone.
    ok(await run(ctx, "project.update", { projectId: a, status: "archived" }));
    ok(await run(ctx, "project.delete", { projectId: b }));
    const view = await sidebar(ctx, "home");
    expect(view.groups.map((item) => item.contextId)).toEqual([null]);
  });

  it("pages a long list by a cursor, in order and without a gap or a repeat, and asks for the kind on the home", async () => {
    const ctx = await boot();
    const a = await project(ctx, "项目甲");
    for (let index = 1; index <= 23; index += 1) {
      const id = ok<{ draft: { id: string } }>(await run(ctx, "draft.create", { projectId: a, title: `文稿${String(index).padStart(2, "0")}`, text: "合成正文" })).draft.id;
      sql(ctx).prepare("UPDATE drafts SET updated_at = ? WHERE id = ?").run(`2026-10-01T00:${String(index).padStart(2, "0")}:00.000Z`, id);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = ok<{ type: string; total: number; items: SidebarItem[]; nextCursor: string | null }>(await run(ctx, "workspace.items", { view: "draft", contextId: a, limit: 10, ...(cursor ? { cursor } : {}) }));
      expect(page).toMatchObject({ type: "draft", total: 23 });
      seen.push(...titles(page.items));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(Array.from({ length: 23 }, (_, index) => `文稿${String(23 - index).padStart(2, "0")}`));
    // On the home a kind narrows the list (notes are excluded from Home); without one it is the mixed list of top-level kinds.
    expect(ok<{ type: string; total: number }>(await run(ctx, "workspace.items", { view: "home", contextId: a, type: "draft", limit: 5 }))).toMatchObject({ type: "draft", total: 23 });
    expect(ok<{ type: string; total: number; items: unknown[] }>(await run(ctx, "workspace.items", { view: "home", contextId: a, type: "note", limit: 5 }))).toMatchObject({ type: "note", total: 0, items: [] });
    expect(ok<{ type: string; total: number }>(await run(ctx, "workspace.items", { view: "home", contextId: a, limit: 5 }))).toMatchObject({ type: "all", total: 23 });
    // Note view pages by groupId (e.g. "scratchpad") and returns empty when groupId is missing or unknown.
    for (let index = 1; index <= 12; index += 1) {
      const id = await note(ctx, `随手记${String(index).padStart(2, "0")}`);
      sql(ctx).prepare("UPDATE content_objects SET updated_at = ? WHERE id = ?").run(`2026-10-02T00:${String(index).padStart(2, "0")}:00.000Z`, id);
    }
    const noteSeen: string[] = [];
    let noteCursor: string | undefined;
    do {
      const page = ok<{ type: string; total: number; items: SidebarItem[]; nextCursor: string | null }>(
        await run(ctx, "workspace.items", { view: "note", contextId: null, groupId: "scratchpad", limit: 5, ...(noteCursor ? { cursor: noteCursor } : {}) }),
      );
      expect(page).toMatchObject({ type: "note", total: 12 });
      noteSeen.push(...titles(page.items));
      noteCursor = page.nextCursor ?? undefined;
    } while (noteCursor);
    expect(noteSeen).toEqual(Array.from({ length: 12 }, (_, index) => `随手记${String(12 - index).padStart(2, "0")}`));
    expect(ok<{ total: number; items: unknown[] }>(await run(ctx, "workspace.items", { view: "note", contextId: null, limit: 5 }))).toMatchObject({ total: 0, items: [] });
    expect(ok<{ total: number; items: unknown[] }>(await run(ctx, "workspace.items", { view: "note", contextId: null, groupId: "work_none", limit: 5 }))).toMatchObject({ total: 0, items: [] });
    // Conversation view pages the flat timeline with optional filter.
    for (let index = 1; index <= 7; index += 1) {
      const at = `2026-10-03T00:0${index}:00.000Z`;
      sql(ctx).prepare("INSERT INTO agent_sessions(id, title, kind, target_id, project_id, grant_handle, created_at, updated_at) VALUES (?,?,?,?,NULL,?,?,?)")
        .run(`ses_free_${index}`, `自由对话${String(index).padStart(2, "0")}`, "shared", null, ctx.grant.handle, at, at);
    }
    const convPage1 = ok<{ total: number; items: SidebarItem[]; nextCursor: string | null }>(
      await run(ctx, "workspace.items", { view: "conversation", contextId: null, conversationFilter: "free", limit: 4 }),
    );
    expect(convPage1.total).toBe(7);
    expect(convPage1.items).toHaveLength(4);
    const convPage2 = ok<{ total: number; items: SidebarItem[]; nextCursor: string | null }>(
      await run(ctx, "workspace.items", { view: "conversation", contextId: null, conversationFilter: "free", limit: 4, cursor: convPage1.nextCursor! }),
    );
    expect(convPage2.items).toHaveLength(3);
    expect(convPage2.nextCursor).toBeNull();
    expect((await run(ctx, "workspace.items", { view: "note", contextId: a, type: "comic", limit: 5 })).status).toBe("error");
    expect((await run(ctx, "workspace.items", { view: "note", contextId: a, limit: 101 })).status).toBe("error");
    // A project that is gone since the list was drawn answers with an empty list instead of failing.
    expect(ok<{ total: number; items: unknown[] }>(await run(ctx, "workspace.items", { view: "draft", contextId: "prj_none", limit: 5 }))).toMatchObject({ total: 0, items: [] });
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

describe("A-157 full active projects tree, clean home, work-grouped notes, flat conversations, and notes.get work metadata", () => {
  it("lists all active projects + 最近 as clean top-level lists in Home, routes work/free conversations to flat Conversation view and work/scratchpad notes to Note view, omits 最近 in object views, and returns workId/workTitle on notes.get", async () => {
    const ctx = await boot();
    const projA = await project(ctx, "项目甲");
    const projB = await project(ctx, "项目乙");
    const recentComic = seedComic(ctx.app, { title: "日常漫画", pageCount: 3 });
    const projOnlyComic = seedComic(ctx.app, { title: "仅项目漫画", pageCount: 3 });

    await material(ctx, projA, "work", projOnlyComic.workId);
    ok(await run(ctx, "progress.setPage", { contextId: projA, resourceId: projOnlyComic.resourceId, resourceRevisionId: projOnlyComic.revisionId, pageId: projOnlyComic.pageIds[0] }));
    ok(await run(ctx, "progress.setPage", { contextId: null, resourceId: recentComic.resourceId, resourceRevisionId: recentComic.revisionId, pageId: recentComic.pageIds[0] }));

    const boardA = ok<{ board: { id: string } }>(await run(ctx, "whiteboard.create", { projectId: projA, title: "甲的白板" })).board.id;
    const boardB = ok<{ board: { id: string } }>(await run(ctx, "whiteboard.create", { projectId: projB, title: "乙的白板" })).board.id;

    // Project conversation, work conversation, and free conversation.
    const projConv = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { contextId: projA })).sessionId;
    ok(await run(ctx, "conversation.rename", { sessionId: projConv, title: "项目规划" }));
    const workConv = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: recentComic.workId } })).sessionId;
    ok(await run(ctx, "conversation.rename", { sessionId: workConv, title: "讨论伏笔" }));
    const freeConv = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "global" } })).sessionId;
    ok(await run(ctx, "conversation.rename", { sessionId: freeConv, title: "随便聊聊" }));

    // Work note vs free note: `notes.get` exposes `workId` & `workTitle` for cross-edit warning banner.
    const workNote = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "作品笔记", text: "内容", workId: recentComic.workId })).objectId;
    const freeNote = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "随手记", text: "自由内容" })).objectId;

    const home = await sidebar(ctx, "home");
    expect(home.groups.map((g) => g.contextId)).toEqual(expect.arrayContaining([null, projA, projB]));
    for (const g of home.groups) {
      expect(g.sections.map((s) => s.type)).toEqual(["all"]);
      for (const item of g.sections[0]!.items) {
        expect((item as Record<string, unknown>).children).toBeUndefined();
        expect(item.type).not.toBe("note");
        expect(item.key.startsWith("shot") || item.key.startsWith("cap")).toBe(false);
      }
    }

    const projAItems = group(home, projA).sections[0]!.items;
    expect(projAItems.map((i) => i.open.id)).toEqual(expect.arrayContaining([projConv, boardA, projOnlyComic.workId]));
    const recentItems = group(home, null).sections[0]!.items;
    expect(recentItems.map((i) => i.key)).toContain(`work:${recentComic.workId}`);
    expect(recentItems.map((i) => i.key)).not.toContain(`work:${projOnlyComic.workId}`);
    expect(recentItems.find((i) => i.open.id === freeConv)).toMatchObject({ title: "随便聊聊", detail: null });
    expect(recentItems.some((i) => i.open.id === workConv || i.open.id === workNote || i.open.id === freeNote)).toBe(false);

    // Conversation view lists all three in one flat timeline with ownership badges.
    const convs = (await sidebar(ctx, "conversation", { perGroup: 20 })).conversations!.items;
    expect(convs.find((i) => i.open.id === projConv)).toMatchObject({ title: "项目规划", owner: { kind: "project", label: "项目甲" } });
    expect(convs.find((i) => i.open.id === workConv)).toMatchObject({
      title: "讨论伏笔", detail: "日常漫画", owner: { kind: "work", label: "日常漫画" },
      open: { kind: "conversation", id: workConv, place: { kind: "work", id: recentComic.workId, mediaKind: "comic" } },
    });
    expect(convs.find((i) => i.open.id === freeConv)).toMatchObject({ title: "随便聊聊", owner: { kind: "free", label: null } });

    // Note view groups workNote under 日常漫画 and freeNote under 随手记.
    const notes = await sidebar(ctx, "note");
    expect(notes.groups.map((g) => [g.kind, g.name])).toEqual([["work", "日常漫画"], ["scratchpad", "随手记"]]);
    expect(notes.groups[0]!.sections[0]!.items.map((i) => i.open.id)).toEqual([workNote]);
    expect(notes.groups[1]!.sections[0]!.items.map((i) => i.open.id)).toEqual([freeNote]);

    // Object views list ALL active projects and omit "最近".
    const boards = await sidebar(ctx, "whiteboard");
    expect(boards.groups.map((g) => g.kind)).toEqual(["project", "project"]);
    expect(boards.groups.some((g) => g.kind === "recent")).toBe(false);
    expect(group(boards, projA).sections[0]!.items.map((i) => i.open.id)).toEqual([boardA]);
    expect(group(boards, projB).sections[0]!.items.map((i) => i.open.id)).toEqual([boardB]);

    // `notes.get` returns `workId` and `workTitle` for work notes and `null` for free notes.
    expect(ok(await run(ctx, "notes.get", { objectId: workNote }))).toMatchObject({ workId: recentComic.workId, workTitle: "日常漫画" });
    expect(ok(await run(ctx, "notes.get", { objectId: freeNote }))).toMatchObject({ workId: null, workTitle: null });
  });
});
