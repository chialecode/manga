import { afterEach, describe, expect, it } from "vitest";
import { REF_KINDS, type VideoClipView, type WhiteboardChangedNotice } from "@manga/contracts";
import { describeObject } from "../../packages/app-core/src/creative/objects.ts";
import { startApp } from "../helpers/app.ts";
import { seedComic, seedVideo } from "../helpers/media-seed.ts";

type App = Awaited<ReturnType<typeof startApp>>;
type Call = Awaited<ReturnType<App["app"]["call"]>>;
type Node = { id: string; kind: string; x: number; y: number; w: number; h: number; z: number; parentId: string | null; data: Record<string, any> };
type Doc = { board: { id: string; title: string; viewport: { x: number; y: number; zoom: number } }; nodes: Node[]; edges: Array<{ id: string; sourceId: string; targetId: string; label: string }>; refs: Record<string, { state: string; label: string; summary: string }>; ops: { canUndo: boolean; canRedo: boolean; undoLabel: string | null } };
let counter = 0;
const apps: App[] = [];
afterEach(() => { while (apps.length) apps.pop()!.app.close(); });

async function boot(restartOf?: App) {
  restartOf?.app.close();
  const ctx = await startApp(restartOf ? { profileRoot: restartOf.profileRoot } : {});
  apps.push(ctx);
  return ctx;
}
async function run(ctx: App, commandId: string, input: Record<string, unknown>): Promise<Call> {
  counter += 1;
  return ctx.app.call(ctx.actor, { commandId, idempotencyKey: `wb-${counter}`, input }, ctx.grant.handle);
}
function ok<T = Record<string, any>>(result: Call): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  return result.value as T;
}
async function board(ctx: App) {
  const project = ok<{ id: string }>(await run(ctx, "project.create", { name: "白板项目" }));
  const made = ok<{ board: { id: string } }>(await run(ctx, "whiteboard.create", { projectId: project.id, title: "第一块白板" })).board;
  return { projectId: project.id, boardId: made.id };
}
const edit = async (ctx: App, boardId: string, actions: unknown[], label?: string) => ok<{ nodes: Node[]; removedNodes: string[]; edges: Array<{ id: string }>; removedEdges: string[]; created: string[]; ops: Doc["ops"] }>(await run(ctx, "whiteboard.edit", { boardId, actions, ...(label ? { label } : {}) }));
const get = async (ctx: App, boardId: string) => ok<Doc>(await run(ctx, "whiteboard.get", { boardId }));
const card = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ type: "addNode", id, kind: "card", x, y, data: { title: id }, ...extra });

describe("whiteboards (AT-26)", () => {
  it("holds cards, free text and references, and a restart restores the layout and the view", async () => {
    const first = await boot();
    const comic = seedComic(first.app, { title: "白板里的漫画", pageCount: 2 });
    const { boardId, projectId } = await board(first);
    const added = await edit(first, boardId, [
      card("n1", 10, 20), { type: "addNode", id: "n2", kind: "text", x: 300, y: 40, data: { text: "自由文字" } },
      { type: "addNode", id: "n3", kind: "ref", x: 600, y: 60, data: { refKind: "work", targetId: comic.workId } },
      { type: "addEdge", id: "e1", sourceId: "n1", targetId: "n2", label: "引出" },
    ]);
    expect(added.created).toEqual(["n1", "n2", "n3", "e1"]);
    ok(await run(first, "whiteboard.setViewport", { boardId, viewport: { x: -120, y: 35, zoom: 0.75 } }));
    // The reference shows the name of what it points at, and the work itself is untouched.
    const doc = await get(first, boardId);
    expect(doc.refs.n3).toMatchObject({ state: "ok", label: "白板里的漫画" });
    expect(doc.nodes.map((node) => node.id)).toEqual(["n1", "n2", "n3"]);
    expect(ok<{ boards: Array<{ nodes: number; edges: number }> }>(await run(first, "whiteboard.list", { projectId })).boards[0]).toMatchObject({ nodes: 3, edges: 1 });

    const second = await boot(first);
    const again = await get(second, boardId);
    expect(again.board.viewport).toEqual({ x: -120, y: 35, zoom: 0.75 });
    expect(again.nodes.map((node) => [node.id, node.x, node.y])).toEqual([["n1", 10, 20], ["n2", 300, 40], ["n3", 600, 60]]);
    expect(again.edges).toEqual([{ id: "e1", sourceId: "n1", targetId: "n2", label: "引出" }]);
    // The history is kept too, so undo still works after the restart.
    expect(again.ops.canUndo).toBe(true);
  });

  it("makes one call one step of undo and redo, and a new edit after an undo drops what could have been redone", async () => {
    const ctx = await boot();
    const { boardId } = await board(ctx);
    await edit(ctx, boardId, [card("a", 0, 0), card("b", 100, 0), card("c", 200, 0)], "addMany");
    const moved = await edit(ctx, boardId, [{ type: "moveNodes", moves: [{ id: "a", x: 50, y: 60 }, { id: "b", x: 150, y: 60 }] }], "move");
    expect(moved.nodes.map((node) => [node.id, node.x, node.y])).toEqual([["a", 50, 60], ["b", 150, 60]]);
    expect(moved.ops).toMatchObject({ canUndo: true, canRedo: false, undoLabel: "move" });

    const undone = ok<{ nodes: Node[]; label: string; ops: Doc["ops"] }>(await run(ctx, "whiteboard.undo", { boardId }));
    expect(undone.label).toBe("move");
    expect(undone.nodes.map((node) => [node.id, node.x, node.y]).sort()).toEqual([["a", 0, 0], ["b", 100, 0]]);
    expect(undone.ops.canRedo).toBe(true);
    const redone = ok<{ nodes: Node[] }>(await run(ctx, "whiteboard.redo", { boardId }));
    expect(redone.nodes.map((node) => [node.id, node.x]).sort()).toEqual([["a", 50], ["b", 150]]);

    ok(await run(ctx, "whiteboard.undo", { boardId }));
    await edit(ctx, boardId, [{ type: "moveNodes", moves: [{ id: "c", x: 999, y: 0 }] }]);
    expect((await run(ctx, "whiteboard.redo", { boardId })).status).toBe("error");
    // Undo all the way back to an empty board, then redo all the way forward.
    ok(await run(ctx, "whiteboard.undo", { boardId }));
    ok(await run(ctx, "whiteboard.undo", { boardId }));
    expect((await get(ctx, boardId)).nodes).toHaveLength(0);
    expect((await run(ctx, "whiteboard.undo", { boardId })).error?.code).toBe("NOT_FOUND");
    ok(await run(ctx, "whiteboard.redo", { boardId }));
    ok(await run(ctx, "whiteboard.redo", { boardId }));
    expect((await get(ctx, boardId)).nodes.map((node) => [node.id, node.x])).toEqual([["a", 0], ["b", 100], ["c", 999]]);
  });

  it("undoes the removal of cards together with their links and the membership they had", async () => {
    const ctx = await boot();
    const { boardId } = await board(ctx);
    await edit(ctx, boardId, [card("a", 0, 0), card("b", 300, 0), card("c", 600, 0), { type: "addEdge", id: "ab", sourceId: "a", targetId: "b" }, { type: "addEdge", id: "bc", sourceId: "b", targetId: "c" }, { type: "group", ids: ["a", "b"], groupId: "g" }]);
    const removed = await edit(ctx, boardId, [{ type: "deleteNodes", ids: ["b"] }]);
    expect(removed.removedNodes).toEqual(["b"]);
    expect(removed.removedEdges.sort()).toEqual(["ab", "bc"]);
    expect((await get(ctx, boardId)).edges).toHaveLength(0);
    const back = ok<{ nodes: Node[]; edges: Array<{ id: string }> }>(await run(ctx, "whiteboard.undo", { boardId }));
    expect(back.nodes.find((node) => node.id === "b")).toMatchObject({ parentId: "g" });
    expect(back.edges.map((edge) => edge.id).sort()).toEqual(["ab", "bc"]);
  });

  it("groups cards, carries members with their group, and returns them when the group is dissolved", async () => {
    const ctx = await boot();
    const { boardId } = await board(ctx);
    await edit(ctx, boardId, [card("a", 100, 100), card("b", 400, 100), card("loose", 900, 900)]);
    const grouped = await edit(ctx, boardId, [{ type: "group", ids: ["a", "b"], title: "一组", groupId: "g" }]);
    const group = grouped.nodes.find((node) => node.id === "g")!;
    expect(group).toMatchObject({ kind: "group", parentId: null, data: { title: "一组" } });
    // The group frames its members with a margin and a title strip, and sits behind them.
    expect(group.x).toBeLessThan(100);
    expect(group.y).toBeLessThan(100);
    expect(group.x + group.w).toBeGreaterThan(400 + 240);
    const doc = await get(ctx, boardId);
    expect(doc.nodes.find((node) => node.id === "a")!.parentId).toBe("g");
    expect(group.z).toBeLessThan(doc.nodes.find((node) => node.id === "a")!.z);

    await edit(ctx, boardId, [{ type: "moveNodes", moves: [{ id: "g", x: group.x + 40, y: group.y + 10 }] }]);
    const shifted = await get(ctx, boardId);
    expect(shifted.nodes.filter((node) => ["a", "b"].includes(node.id)).map((node) => [node.x, node.y])).toEqual([[140, 110], [440, 110]]);
    expect(shifted.nodes.find((node) => node.id === "loose")).toMatchObject({ x: 900, y: 900 });

    // A group cannot be nested, and a loose card can join a group later.
    expect((await run(ctx, "whiteboard.edit", { boardId, actions: [{ type: "group", ids: ["g"] }] })).error?.code).toBe("VALIDATION_ERROR");
    await edit(ctx, boardId, [{ type: "setGroup", ids: ["loose"], groupId: "g" }]);
    expect((await get(ctx, boardId)).nodes.find((node) => node.id === "loose")!.parentId).toBe("g");

    const ungrouped = await edit(ctx, boardId, [{ type: "ungroup", id: "g" }]);
    expect(ungrouped.removedNodes).toEqual(["g"]);
    expect((await get(ctx, boardId)).nodes.every((node) => node.parentId === null)).toBe(true);
  });

  it("aligns, distributes and arranges the selection", async () => {
    const ctx = await boot();
    const { boardId } = await board(ctx);
    const sized = (id: string, x: number, y: number, w: number, h: number) => card(id, x, y, { w, h });
    await edit(ctx, boardId, [sized("a", 10, 10, 100, 50), sized("b", 200, 80, 60, 40), sized("c", 500, 30, 80, 80), sized("d", 320, 300, 100, 100)]);
    const at = async () => Object.fromEntries((await get(ctx, boardId)).nodes.map((node) => [node.id, [node.x, node.y]]));

    await edit(ctx, boardId, [{ type: "align", ids: ["a", "b", "c"], mode: "left" }]);
    expect(await at()).toMatchObject({ a: [10, 10], b: [10, 80], c: [10, 30] });
    await edit(ctx, boardId, [{ type: "align", ids: ["a", "b", "c"], mode: "right" }]);
    // Right edge of the widest-reaching card (a, which ends at 110) is where the others now end.
    expect(await at()).toMatchObject({ a: [10, 10], b: [50, 80], c: [30, 30] });

    await edit(ctx, boardId, [{ type: "align", ids: ["a", "b", "c"], mode: "top" }, { type: "align", ids: ["a", "b", "c"], mode: "left" }]);
    await edit(ctx, boardId, [{ type: "moveNodes", moves: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 130, y: 0 }, { id: "c", x: 600, y: 0 }] }]);
    await edit(ctx, boardId, [{ type: "distribute", ids: ["a", "b", "c"], axis: "h" }]);
    const spread = await at();
    // a (0..100) and c (600..680) stay; the gap left between the three is split evenly: (680 - 240) / 2 = 220.
    expect(spread.a![0]).toBe(0);
    expect(spread.c![0]).toBe(600);
    expect(spread.b![0]).toBe(320);

    await edit(ctx, boardId, [{ type: "arrange", ids: ["a", "b", "c", "d"], columns: 2, gap: 20 }]);
    const grid = await get(ctx, boardId);
    const cell = Object.fromEntries(grid.nodes.map((node) => [node.id, node]));
    // Two columns by two rows, none overlapping, packed with the requested gap.
    const rects = ["a", "b", "c", "d"].map((id) => cell[id]!);
    for (let i = 0; i < rects.length; i += 1) for (let j = i + 1; j < rects.length; j += 1) {
      const p = rects[i]!; const q = rects[j]!;
      expect(p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h, `${p.id} overlaps ${q.id}`).toBe(false);
    }
    expect(new Set(rects.map((node) => node.x)).size).toBe(2);
    expect(new Set(rects.map((node) => node.y)).size).toBe(2);
    expect((await get(ctx, boardId)).ops.canUndo).toBe(true);
  });

  it("keeps stacking order, and brings a card to the front or sends it to the back", async () => {
    const ctx = await boot();
    const { boardId } = await board(ctx);
    await edit(ctx, boardId, [card("a", 0, 0), card("b", 10, 10), card("c", 20, 20)]);
    const z = async () => Object.fromEntries((await get(ctx, boardId)).nodes.map((node) => [node.id, node.z]));
    await edit(ctx, boardId, [{ type: "order", ids: ["a"], to: "front" }]);
    const front = await z();
    expect(front.a!).toBeGreaterThan(front.b!);
    expect(front.a!).toBeGreaterThan(front.c!);
    await edit(ctx, boardId, [{ type: "order", ids: ["c"], to: "back" }]);
    const back = await z();
    expect(back.c!).toBeLessThan(back.a!);
    expect(back.c!).toBeLessThan(back.b!);
  });

  it("refuses what would break the board, and changes nothing when a step fails", async () => {
    const ctx = await boot();
    const { boardId } = await board(ctx);
    await edit(ctx, boardId, [card("a", 0, 0), card("b", 50, 0)]);
    const before = await get(ctx, boardId);
    const fail = async (actions: unknown[], code: string) => expect((await run(ctx, "whiteboard.edit", { boardId, actions })).error?.code, JSON.stringify(actions)).toBe(code);
    await fail([card("a", 1, 1)], "VALIDATION_ERROR");
    await fail([{ type: "addEdge", sourceId: "a", targetId: "a" }], "VALIDATION_ERROR");
    await fail([{ type: "addEdge", sourceId: "a", targetId: "nope" }], "NOT_FOUND");
    await fail([{ type: "moveNodes", moves: [{ id: "nope", x: 0, y: 0 }] }], "NOT_FOUND");
    await fail([{ type: "addNode", kind: "ref", x: 0, y: 0, data: { refKind: "work", targetId: "wrk-nope" } }], "NOT_FOUND");
    await fail([{ type: "addNode", kind: "card", x: 0, y: 0, parentId: "a" }], "VALIDATION_ERROR");
    // A later step that fails undoes an earlier step of the same call.
    await fail([{ type: "moveNodes", moves: [{ id: "a", x: 777, y: 777 }] }, { type: "deleteNodes", ids: ["missing"] }], "NOT_FOUND");
    expect((await get(ctx, boardId)).nodes).toEqual(before.nodes);
    expect((await run(ctx, "whiteboard.edit", { boardId, actions: [{ type: "addNode", kind: "card", x: 0, y: 99_000_000 }] })).status).toBe("error");
    expect((await run(ctx, "whiteboard.get", { boardId: "wbd-none" })).error?.code).toBe("NOT_FOUND");
    expect((await run(ctx, "whiteboard.create", { projectId: "prj-none", title: "x" })).error?.code).toBe("NOT_FOUND");
  });

  it("shows a reference whose target was deleted as missing, and points at the original and never copies it", async () => {
    const ctx = await boot();
    const comic = seedComic(ctx.app, { title: "会被删的作品", pageCount: 1 });
    const { boardId } = await board(ctx);
    await edit(ctx, boardId, [{ type: "addNode", id: "r", kind: "ref", x: 0, y: 0, data: { refKind: "resource", targetId: comic.resourceId } }]);
    expect((await get(ctx, boardId)).refs.r).toMatchObject({ state: "ok", label: "会被删的作品" });
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM resources").get()).toEqual({ n: 1 });
    ctx.app.store.sqlite.prepare("DELETE FROM resources WHERE id = ?").run(comic.resourceId);
    const missing = (await get(ctx, boardId)).refs.r!;
    expect(missing.state).toBe("missing");
    // The name that was saved with the card is still there to read.
    expect((await get(ctx, boardId)).nodes[0]!.data.label).toBe("会被删的作品");
  });

  it("deletes a board with its cards, links and history, and deleting a project deletes its boards", async () => {
    const ctx = await boot();
    const { boardId, projectId } = await board(ctx);
    await edit(ctx, boardId, [card("a", 0, 0), card("b", 1, 1), { type: "addEdge", sourceId: "a", targetId: "b" }]);
    const second = ok<{ board: { id: string } }>(await run(ctx, "whiteboard.create", { projectId, title: "第二块" })).board.id;
    await edit(ctx, second, [card("x", 0, 0)]);
    const sqlite = ctx.app.store.sqlite;
    ok(await run(ctx, "whiteboard.rename", { boardId, title: "改名" }));
    expect(ok<Doc>(await run(ctx, "whiteboard.get", { boardId })).board.title).toBe("改名");
    ok(await run(ctx, "whiteboard.delete", { boardId }));
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM whiteboard_nodes WHERE board_id = ?").get(boardId)).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM whiteboard_edges WHERE board_id = ?").get(boardId)).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM creative_ops WHERE doc_kind = 'whiteboard' AND doc_id = ?").get(boardId)).toEqual({ n: 0 });
    expect((await run(ctx, "whiteboard.get", { boardId })).error?.code).toBe("NOT_FOUND");
    ok(await run(ctx, "project.delete", { projectId }));
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM whiteboards").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM whiteboard_nodes").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM creative_ops").get()).toEqual({ n: 0 });
  });

  it("is owner-only, and a switched-off whiteboard module takes its commands with it while the rows stay", async () => {
    const ctx = await boot();
    const { boardId } = await board(ctx);
    await edit(ctx, boardId, [card("a", 0, 0)]);
    // An agent grant that is not a project's (no project in its conversation) never reaches the board commands; a project's task reaches its own project's only (AT-85).
    const agentGrant = ctx.app.issueAgentGrant(ctx.grant, { kind: "agent", id: "agent-1" }, { readResourceIds: [] });
    const denied = await ctx.app.call({ kind: "agent", id: "agent-1" }, { commandId: "whiteboard.get", idempotencyKey: "wb-agent", input: { boardId } }, agentGrant.handle);
    expect(denied.status).toBe("error");

    ok(await run(ctx, "settings.setModule", { featureId: "whiteboard", enabled: false }));
    expect((await run(ctx, "whiteboard.get", { boardId })).status).toBe("error");
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM whiteboard_nodes WHERE board_id = ?").get(boardId)).toEqual({ n: 1 });
    ok(await run(ctx, "settings.setModule", { featureId: "whiteboard", enabled: true }));
    expect((await get(ctx, boardId)).nodes).toHaveLength(1);
  });

  it("names recording references on whiteboards, projects and conversations the same way as the dock, with readable fallbacks", async () => {
    const ctx = await boot();
    const db = ctx.app.store.sqlite;
    const ep1 = seedVideo(ctx.app, {
      title: "[Sub] Show 01.mkv",
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
    });
    db.prepare("UPDATE works SET title = ? WHERE id = ?").run("白板动画", ep1.workId);
    const comic = seedComic(ctx.app, { title: "单卷漫画", pageCount: 2 });

    const capEpisode = "cap-wb-ep";
    const capComic = "cap-wb-comic";
    const capFree = "cap-wb-free";
    const capBlank = "cap-wb-blank";
    const capRemoved = "cap-wb-removed";
    const stamp = "2026-11-28T16:47:29.328Z";
    const insertSession = db.prepare(
      "INSERT INTO capture_sessions(id, clock_json, status, created_at, updated_at, stage, work_id) VALUES (?,?,?,?,?,?,?)",
    );
    insertSession.run(capEpisode, "{}", "done", stamp, stamp, "done", ep1.workId);
    db.prepare(
      "INSERT INTO capture_events(session_id, payload_json, offset_ms, reason, resource_id, resource_revision_id, work_id, unit_kind, unit_type, unit_number, unit_label) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ).run(capEpisode, "{}", 0, "start", ep1.resourceId, ep1.revisionId, ep1.workId, "ordinal", "episode", 1, "第 1 集");

    insertSession.run(capComic, "{}", "done", stamp, stamp, "done", comic.workId);
    db.prepare(
      "INSERT INTO capture_events(session_id, payload_json, offset_ms, reason, resource_id, resource_revision_id, work_id, unit_kind) VALUES (?,?,?,?,?,?,?,?)",
    ).run(capComic, "{}", 0, "start", comic.resourceId, comic.revisionId, comic.workId, "sole");

    // Free recording without work, resource, or transcript.
    insertSession.run(capFree, "{}", "done", stamp, stamp, "done", null);
    // Edge case: free recording whose created_at is blank.
    insertSession.run(capBlank, "{}", "done", "", "", "done", null);

    // Recording pointing at a removed work with a saved unit_label and deleted resource.
    db.prepare("INSERT INTO removed_works(id, title, media_kind, removed_at) VALUES (?,?,?,?)").run("work-gone", "已删作品", "video", stamp);
    insertSession.run(capRemoved, "{}", "done", stamp, stamp, "done", "work-gone");
    db.prepare(
      "INSERT INTO capture_events(session_id, payload_json, offset_ms, reason, resource_id, work_id, unit_kind, unit_type, unit_number, unit_label) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(capRemoved, "{}", 0, "start", null, "work-gone", "ordinal", "episode", 3, "第 3 话");

    const dockRecs = ok<{ items: Array<{ id: string; title: string }> }>(
      await run(ctx, "scope.records", { scope: { kind: "global" }, filter: { type: "recording" } }),
    );
    const dockTitleOf = (id: string) => dockRecs.items.find((item) => item.id === id)?.title;

    expect(describeObject(ctx.app.store, "recording", capEpisode)).toEqual({ exists: true, label: "白板动画 · 第 1 集" });
    expect(describeObject(ctx.app.store, "recording", capComic)).toEqual({ exists: true, label: "单卷漫画" });
    expect(describeObject(ctx.app.store, "recording", capFree)).toEqual({ exists: true, label: "录音 2026-11-28 16:47" });
    expect(describeObject(ctx.app.store, "recording", capBlank)).toEqual({ exists: true, label: "录音" });
    expect(describeObject(ctx.app.store, "recording", capRemoved)).toEqual({ exists: true, label: "已删作品 · 第 3 话" });
    expect(describeObject(ctx.app.store, "recording", "cap-missing")).toEqual({ exists: false, label: "" });

    for (const id of [capEpisode, capComic, capFree, capBlank, capRemoved]) {
      expect(describeObject(ctx.app.store, "recording", id).label).toBe(dockTitleOf(id));
      expect(describeObject(ctx.app.store, "recording", id).label).not.toContain("2026-11-28T16:47");
    }

    const { boardId, projectId } = await board(ctx);
    ok(await run(ctx, "project.addMaterial", { projectId, kind: "recording", targetId: capEpisode }));
    ok(await run(ctx, "project.addMaterial", { projectId, kind: "recording", targetId: capFree }));
    const projectObjs = ok<{ objects: Array<{ kind: string; id: string; label: string }> }>(
      await run(ctx, "project.objects", { projectId }),
    ).objects;
    expect(projectObjs.find((item) => item.kind === "recording" && item.id === capEpisode)?.label).toBe("白板动画 · 第 1 集");
    expect(projectObjs.find((item) => item.kind === "recording" && item.id === capFree)?.label).toBe("录音 2026-11-28 16:47");

    await edit(ctx, boardId, [
      { type: "addNode", id: "rec-ep", kind: "ref", x: 0, y: 0, data: { refKind: "recording", targetId: capEpisode } },
      { type: "addNode", id: "rec-free", kind: "ref", x: 200, y: 0, data: { refKind: "recording", targetId: capFree } },
    ]);
    const doc = await get(ctx, boardId);
    expect(doc.refs["rec-ep"]).toMatchObject({ state: "ok", label: "白板动画 · 第 1 集" });
    expect(doc.refs["rec-free"]).toMatchObject({ state: "ok", label: "录音 2026-11-28 16:47" });

    // Conversation @ refs use the same label as the dock and whiteboard.
    const conv = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "project", id: projectId } }));
    const setRefs = ok<{ refs: Array<{ kind: string; targetId: string; label: string; available: boolean }> }>(
      await run(ctx, "conversation.setRefs", {
        sessionId: conv.sessionId,
        refs: [
          { kind: "recording", targetId: capEpisode },
          { kind: "recording", targetId: capFree },
        ],
      }),
    );
    expect(setRefs.refs.map((ref) => [ref.targetId, ref.label, ref.available])).toEqual([
      [capEpisode, "白板动画 · 第 1 集", true],
      [capFree, "录音 2026-11-28 16:47", true],
    ]);

    // Deleting the recording marks the whiteboard ref missing while preserving its readable stored label.
    db.prepare("DELETE FROM capture_events WHERE session_id = ?").run(capEpisode);
    db.prepare("DELETE FROM capture_sessions WHERE id = ?").run(capEpisode);
    const afterDelete = await get(ctx, boardId);
    expect(afterDelete.refs["rec-ep"]).toMatchObject({ state: "missing", label: "白板动画 · 第 1 集" });
  });

  it("supports clip references with temporal opens target, missing fallback, and disabled video module state", async () => {
    expect(REF_KINDS).toContain("clip");
    const ctx = await boot();
    const video = seedVideo(ctx.app, {
      title: "clip-ep01.mp4",
      durationMs: 60_000,
      ordinal: { type: "episode", number: 1, label: "第 1 话" },
      probe: true,
    });
    const clip = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: video.resourceId,
      inMs: 12_000,
      outMs: 25_000,
      title: "开场打斗镜头",
    })).clip;
    const { boardId } = await board(ctx);

    await edit(ctx, boardId, [
      { type: "addNode", id: "clip-ref", kind: "ref", x: 100, y: 120, data: { refKind: "clip", targetId: clip.id } },
    ]);
    const doc = await get(ctx, boardId);
    expect(doc.refs["clip-ref"]).toMatchObject({
      state: "ok",
      label: "开场打斗镜头",
      opens: {
        resourceId: video.resourceId,
        mediaKind: "video",
        workId: video.workId,
        position: { kind: "temporal", startMs: 12_000 },
      },
    });
    // Missing clip target is rejected on add.
    expect((await run(ctx, "whiteboard.edit", {
      boardId,
      actions: [{ type: "addNode", kind: "ref", x: 0, y: 0, data: { refKind: "clip", targetId: "vclip_missing" } }],
    })).error?.code).toBe("NOT_FOUND");

    // Disabling the video module marks clip refs as disabled without losing the node.
    ok(await run(ctx, "settings.setModule", { featureId: "video", enabled: false }));
    expect((await get(ctx, boardId)).refs["clip-ref"]).toMatchObject({ state: "disabled", label: "开场打斗镜头" });
    ok(await run(ctx, "settings.setModule", { featureId: "video", enabled: true }));

    // Deleting the clip marks the ref missing while preserving its stored label.
    ok(await run(ctx, "clip.delete", { clipId: clip.id }));
    expect((await get(ctx, boardId)).refs["clip-ref"]).toMatchObject({ state: "missing", label: "开场打斗镜头" });
  });

  it("emits whiteboard.changed notices on create, edit, undo, redo, rename, and delete", async () => {
    const ctx = await boot();
    const notices: WhiteboardChangedNotice[] = [];
    ctx.app.onNotice((notice) => {
      if (notice.topic === "whiteboard.changed") {
        notices.push(notice.payload as unknown as WhiteboardChangedNotice);
      }
    });

    const project = ok<{ id: string }>(await run(ctx, "project.create", { name: "通知项目" }));
    const created = ok<{ board: { id: string } }>(await run(ctx, "whiteboard.create", { projectId: project.id, title: "通知白板" })).board;
    await edit(ctx, created.id, [card("c1", 20, 40)]);
    ok(await run(ctx, "whiteboard.setViewport", { boardId: created.id, viewport: { x: 10, y: 20, zoom: 1.5 } }));
    ok(await run(ctx, "whiteboard.undo", { boardId: created.id }));
    ok(await run(ctx, "whiteboard.redo", { boardId: created.id }));
    ok(await run(ctx, "whiteboard.rename", { boardId: created.id, title: "改名白板" }));
    ok(await run(ctx, "whiteboard.delete", { boardId: created.id }));

    expect(notices).toEqual([
      { boardId: created.id, projectId: project.id, action: "created" },
      { boardId: created.id, projectId: project.id, action: "edited" },
      { boardId: created.id, projectId: project.id, action: "undone" },
      { boardId: created.id, projectId: project.id, action: "redone" },
      { boardId: created.id, projectId: project.id, action: "renamed" },
      { boardId: created.id, projectId: project.id, action: "deleted" },
    ]);
  });
});
