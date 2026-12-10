import { describe, expect, it } from "vitest";
import { NOTE_TAG_MAX } from "@manga/contracts";
import { startApp } from "../helpers/app.ts";
import { picture } from "../helpers/fake-bangumi.ts";
import { seedComic, seedVideo } from "../helpers/media-seed.ts";

type App = Awaited<ReturnType<typeof startApp>>;
let seq = 0;

async function run(
  ctx: App,
  commandId: string,
  input: Record<string, unknown>,
  as?: { grant: string; actor: { kind: "user" | "agent"; id: string } },
) {
  seq += 1;
  return ctx.app.call(
    as?.actor ?? ctx.actor,
    { commandId, idempotencyKey: `batch-tags-${seq}`, input },
    as?.grant ?? ctx.grant.handle,
  );
}

const ok = <T = Record<string, any>>(result: Awaited<ReturnType<typeof run>>): T => {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  return result.value as T;
};

const png = async (width = 64, height = 36) => (await picture("red", [width, height], "png")).toString("base64");

describe("batch tagging (records.batchTags) and mindmap node material insertion (A-154, #194)", () => {
  it("atomically adds/removes tags across note, screenshot, and recording, maintains MRU recency, enforces NOTE_TAG_MAX, logs to operation_log, and reflects in scope.records", async () => {
    const ctx = await startApp();
    try {
      const workA = seedVideo(ctx.app, { title: "动画甲 01", ordinal: { number: 1, type: "episode", label: "第 1 话" } });
      const workB = seedComic(ctx.app, { title: "漫画乙 01", ordinal: { number: 1, type: "volume", label: "第 1 卷" } });
      const projectId = ok<{ id: string }>(await run(ctx, "project.create", { name: "吐槽视频企划" })).id;
      ok(await run(ctx, "project.addMaterial", { projectId, kind: "work", targetId: workA.workId }));
      ok(await run(ctx, "project.addMaterial", { projectId, kind: "work", targetId: workB.workId }));

      const note = ok<{ objectId: string; revision: number }>(await run(ctx, "notes.create", {
        title: "台词槽点",
        text: "这里逻辑转折很突然",
        resourceId: workB.resourceId,
        tags: ["旧标签"],
      }));
      const shot = ok<{ screenshot: { id: string } }>(await run(ctx, "screenshot.save", {
        resourceId: workA.resourceId,
        data: await png(),
        video: { positionMs: 12_500, subtitleText: "不可能吧" },
        tags: ["旧标签"],
      })).screenshot;
      const started = ok<{ sessionId: string }>(await run(ctx, "capture.start", {
        mode: "toggle",
        resourceId: workA.resourceId,
        resourceRevisionId: workA.revisionId,
      }));
      ok(await run(ctx, "capture.stop", { sessionId: started.sessionId }));

      // Seed an earlier recent tag so we can verify MRU ranking later.
      ok(await run(ctx, "capture.tags", { sessionId: started.sessionId, tags: ["早期标签"] }));

      // Batch-add "吐槽点" and "剪辑素材" across all three kinds (including a duplicate entry in items).
      const added = ok<{ updated: number; unchanged: number; items: Array<{ kind: string; id: string; tags: string[] }> }>(
        await run(ctx, "records.batchTags", {
          items: [
            { kind: "note", id: note.objectId },
            { kind: "screenshot", id: shot.id },
            { kind: "recording", id: started.sessionId },
            { kind: "note", id: note.objectId },
          ],
          add: [" 吐槽点 ", "剪辑素材", "吐槽点"],
        }),
      );
      expect(added.updated).toBe(3);
      expect(added.unchanged).toBe(0);
      expect(added.items).toEqual([
        { kind: "note", id: note.objectId, tags: ["旧标签", "吐槽点", "剪辑素材"] },
        { kind: "screenshot", id: shot.id, tags: ["旧标签", "吐槽点", "剪辑素材"] },
        { kind: "recording", id: started.sessionId, tags: ["早期标签", "吐槽点", "剪辑素材"] },
      ]);

      // Note revision bumped cleanly.
      const noteAfter = ok<{ revision: number; tags: string[] }>(await run(ctx, "notes.get", { objectId: note.objectId }));
      expect(noteAfter.revision).toBe(note.revision + 1);
      expect(noteAfter.tags).toEqual(["旧标签", "吐槽点", "剪辑素材"]);

      // ProjectHome scope.records filtered by "吐槽点" returns all three records across Work A and Work B.
      const filtered = ok<{
        items: Array<{ kind: string; id: string; tags: string[] }>;
        counts: { all: number; note: number; recording: number; screenshot: number; clip: number };
        availableTags: Array<{ tag: string; count: number }>;
      }>(await run(ctx, "scope.records", {
        scope: { kind: "project", id: projectId },
        filter: { type: "all", tag: "吐槽点" },
      }));
      expect(filtered.counts).toEqual({ all: 3, note: 1, recording: 1, screenshot: 1, clip: 0 });
      expect(filtered.items.map((item) => item.id).sort()).toEqual([note.objectId, shot.id, started.sessionId].sort());
      expect(filtered.availableTags).toContainEqual({ tag: "吐槽点", count: 3 });

      // MRU: newly added tags sit at the front; removing a tag must NOT promote untouched tags.
      const recentBeforeRemove = ok<{ tags: string[] }>(await run(ctx, "tags.recent", {})).tags;
      expect(recentBeforeRemove.slice(0, 3)).toEqual(["剪辑素材", "吐槽点", "早期标签"]);

      const removed = ok<{ updated: number; unchanged: number; items: Array<{ kind: string; id: string; tags: string[] }> }>(
        await run(ctx, "records.batchTags", {
          items: [
            { kind: "note", id: note.objectId },
            { kind: "screenshot", id: shot.id },
            { kind: "recording", id: started.sessionId },
          ],
          remove: ["旧标签"],
        }),
      );
      expect(removed.updated).toBe(2);
      expect(removed.unchanged).toBe(1);
      expect(ok<{ tags: string[] }>(await run(ctx, "tags.recent", {})).tags.slice(0, 3)).toEqual(["剪辑素材", "吐槽点", "早期标签"]);

      // Enforces NOTE_TAG_MAX cleanly without throwing.
      const manyTags = Array.from({ length: NOTE_TAG_MAX }, (_, idx) => `标签${idx + 1}`);
      const capped = ok<{ items: Array<{ tags: string[] }> }>(await run(ctx, "records.batchTags", {
        items: [{ kind: "screenshot", id: shot.id }],
        add: manyTags,
      }));
      expect(capped.items[0]!.tags).toHaveLength(NOTE_TAG_MAX);

      // Operation log recorded records.batchTags under notes category without leaking content.
      const logs = ok<{ entries: Array<{ action: string; category: string; objectKind: string | null; summaryKey: string }> }>(
        await run(ctx, "log.query", { category: "notes", limit: 20 }),
      );
      expect(logs.entries).toContainEqual(expect.objectContaining({
        action: "records.batchTags",
        category: "notes",
        objectKind: "records",
        summaryKey: "log.records.batchTags",
      }));
    } finally {
      ctx.app.close();
    }
  });

  it("rolls back atomically on missing target, blocks Agent access, and enforces disabled voice/notes module boundaries", async () => {
    const ctx = await startApp();
    try {
      const video = seedVideo(ctx.app, { title: "动画甲 01", ordinal: { number: 1, type: "episode", label: "第 1 话" } });
      const note = ok<{ objectId: string }>(await run(ctx, "notes.create", {
        title: "测试笔记",
        text: "正文",
        resourceId: video.resourceId,
      }));
      const shot = ok<{ screenshot: { id: string } }>(await run(ctx, "screenshot.save", {
        resourceId: video.resourceId,
        data: await png(),
        video: { positionMs: 3_000 },
      })).screenshot;
      const started = ok<{ sessionId: string }>(await run(ctx, "capture.start", {
        mode: "toggle",
        resourceId: video.resourceId,
        resourceRevisionId: video.revisionId,
      }));
      ok(await run(ctx, "capture.stop", { sessionId: started.sessionId }));

      // 1. Atomic rollback: missing target aborts before updating earlier valid items.
      const missingRes = await run(ctx, "records.batchTags", {
        items: [
          { kind: "note", id: note.objectId },
          { kind: "screenshot", id: "shot_does_not_exist" },
        ],
        add: ["不应写入"],
      });
      expect(missingRes.status).toBe("error");
      expect(missingRes.error?.code).toBe("NOT_FOUND");
      expect(ok<{ tags: string[] }>(await run(ctx, "notes.get", { objectId: note.objectId })).tags).toEqual([]);

      // 2. Contract validation rejects empty add & remove.
      const invalidRes = await run(ctx, "records.batchTags", {
        items: [{ kind: "note", id: note.objectId }],
      });
      expect(invalidRes.status).toBe("error");
      expect(invalidRes.error?.code).toBe("VALIDATION_ERROR");

      // 3. Agent grant is forbidden from calling owner-only records.batchTags.
      const agent = { kind: "agent" as const, id: "ag-batch-tags" };
      const agentGrant = ctx.app.issueAgentGrant(ctx.grant, agent, {
        sessionId: "s-batch",
        runId: "r-batch",
        readResourceIds: [video.resourceId],
      });
      const agentRes = await run(
        ctx,
        "records.batchTags",
        { items: [{ kind: "screenshot", id: shot.id }], add: ["偷加"] },
        { grant: agentGrant.handle, actor: agent },
      );
      expect(agentRes.status).toBe("error");
      expect(agentRes.error?.code).toBe("FORBIDDEN");

      // 4. Disabling voice module blocks batches containing recordings without mutating sibling items.
      ok(await run(ctx, "settings.setModule", { featureId: "voice", enabled: false }));
      const voiceOffRes = await run(ctx, "records.batchTags", {
        items: [
          { kind: "screenshot", id: shot.id },
          { kind: "recording", id: started.sessionId },
        ],
        add: ["禁用测试"],
      });
      expect(voiceOffRes.status).toBe("error");
      expect(voiceOffRes.error?.code).toBe("CAPABILITY_UNAVAILABLE");
      expect(ok<{ screenshot: { tags: string[] } }>(await run(ctx, "screenshot.get", { screenshotId: shot.id })).screenshot.tags).toEqual([]);

      // 5. Disabling notes module blocks batches containing notes without mutating sibling screenshots.
      ok(await run(ctx, "settings.setModule", { featureId: "notes", enabled: false }));
      const notesOffRes = await run(ctx, "records.batchTags", {
        items: [
          { kind: "screenshot", id: shot.id },
          { kind: "note", id: note.objectId },
        ],
        add: ["禁用笔记测试"],
      });
      expect(notesOffRes.status).toBe("error");
      expect(notesOffRes.error?.code).toBe("CAPABILITY_UNAVAILABLE");
      expect(ok<{ screenshot: { tags: string[] } }>(await run(ctx, "screenshot.get", { screenshotId: shot.id })).screenshot.tags).toEqual([]);
    } finally {
      ctx.app.close();
    }
  });

  it("attaches note, screenshot, and recording to a mindmap node in one undoable edit and resolves screenshot source position for jump-back", async () => {
    const ctx = await startApp();
    try {
      const video = seedVideo(ctx.app, { title: "动画甲 01", ordinal: { number: 1, type: "episode", label: "第 1 话" } });
      const projectId = ok<{ id: string }>(await run(ctx, "project.create", { name: "视频结构排期" })).id;
      const note = ok<{ objectId: string }>(await run(ctx, "notes.create", {
        title: "开场吐槽",
        text: "开场三秒就穿帮",
        resourceId: video.resourceId,
      }));
      const shot = ok<{ screenshot: { id: string; title: string } }>(await run(ctx, "screenshot.save", {
        resourceId: video.resourceId,
        data: await png(),
        video: { positionMs: 24_000, subtitleText: "穿帮镜头" },
      })).screenshot;
      const started = ok<{ sessionId: string }>(await run(ctx, "capture.start", {
        mode: "toggle",
        resourceId: video.resourceId,
        resourceRevisionId: video.revisionId,
      }));
      ok(await run(ctx, "capture.stop", { sessionId: started.sessionId }));

      const map = ok<{ map: { id: string } }>(await run(ctx, "mindmap.create", {
        projectId,
        title: "吐槽大纲",
        rootText: "第一期吐槽",
      })).map;
      const initial = ok<{ nodes: Array<{ id: string; parentId: string | null }> }>(await run(ctx, "mindmap.get", { mapId: map.id }));
      const rootId = initial.nodes.find((node) => node.parentId === null)!.id;
      const childRes = ok<{ created: string[] }>(await run(ctx, "mindmap.edit", {
        mapId: map.id,
        actions: [{ type: "addChild", parentId: rootId, text: "第一段：开场槽点" }],
      }));
      const childId = childRes.created[0]!;

      // Attach all 3 items to the child node in one atomic edit.
      ok(await run(ctx, "mindmap.edit", {
        mapId: map.id,
        label: "addRef",
        actions: [
          { type: "addRef", nodeId: childId, kind: "note", targetId: note.objectId, label: "开场吐槽" },
          { type: "addRef", nodeId: childId, kind: "screenshot", targetId: shot.id, label: shot.title },
          { type: "addRef", nodeId: childId, kind: "recording", targetId: started.sessionId, label: "口述草稿" },
        ],
      }));

      const loaded = ok<{
        nodes: Array<{
          id: string;
          refs: Array<{
            kind: string;
            targetId: string;
            state: string;
            opens?: { resourceId: string; mediaKind: string; workId: string | null; position?: { kind: string; startMs?: number } };
          }>;
        }>;
      }>(await run(ctx, "mindmap.get", { mapId: map.id }));
      const targetNode = loaded.nodes.find((node) => node.id === childId)!;
      expect(targetNode.refs).toHaveLength(3);
      expect(targetNode.refs.find((ref) => ref.kind === "note")).toMatchObject({ targetId: note.objectId, state: "ok" });
      expect(targetNode.refs.find((ref) => ref.kind === "recording")).toMatchObject({ targetId: started.sessionId, state: "ok" });
      expect(targetNode.refs.find((ref) => ref.kind === "screenshot")).toMatchObject({
        targetId: shot.id,
        state: "ok",
        opens: {
          resourceId: video.resourceId,
          mediaKind: "video",
          workId: video.workId,
          position: { kind: "temporal", startMs: 24_000 },
        },
      });

      // One undo removes the whole batch cleanly.
      const undone = ok<{ doc: { nodes: Array<{ id: string; refs: unknown[] }> } }>(await run(ctx, "mindmap.undo", { mapId: map.id }));
      expect(undone.doc.nodes.find((node) => node.id === childId)!.refs).toEqual([]);
    } finally {
      ctx.app.close();
    }
  });
});
