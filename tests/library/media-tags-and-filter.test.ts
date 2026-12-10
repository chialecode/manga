import { describe, expect, it } from "vitest";
import { startApp } from "../helpers/app.ts";
import { picture } from "../helpers/fake-bangumi.ts";
import { seedComic, seedVideo } from "../helpers/media-seed.ts";

type App = Awaited<ReturnType<typeof startApp>>;
let seq = 0;

async function run(ctx: App, commandId: string, input: Record<string, unknown>, as?: { grant: string; actor: { kind: "user" | "agent"; id: string } }) {
  seq += 1;
  return ctx.app.call(as?.actor ?? ctx.actor, { commandId, idempotencyKey: `tags-${seq}`, input }, as?.grant ?? ctx.grant.handle);
}

const ok = <T = Record<string, any>>(result: Awaited<ReturnType<typeof run>>): T => {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  return result.value as T;
};

const png = async (width = 64, height = 36) => (await picture("red", [width, height], "png")).toString("base64");

describe("media tags, MRU recent tags, and cross-work scope.records filtering (A-154, #192)", () => {
  it("tags screenshots, recordings, and notes, ranks tags.recent by MRU without falsely bumping untouched tags on removal, and filters screenshot.list / capture.list / records.list", async () => {
    const ctx = await startApp();
    try {
      const video = seedVideo(ctx.app, { title: "动画甲 01", ordinal: { number: 1, type: "episode", label: "第 1 话" } });
      ctx.app.store.sqlite.prepare("UPDATE works SET title = ? WHERE id = ?").run("作品甲", video.workId);

      // 1. Save screenshot with initial tags (deduped & trimmed) and verify embedded PNG metadata.
      const shot1 = ok<{ screenshot: { id: string; tags: string[] } }>(await run(ctx, "screenshot.save", {
        resourceId: video.resourceId,
        data: await png(),
        video: { positionMs: 5_000, subtitleText: "第一句台词" },
        tags: [" 伏笔 ", "作画", "伏笔"],
      })).screenshot;
      expect(shot1.tags).toEqual(["伏笔", "作画"]);
      expect(ctx.app.screenshots.readEmbedded(shot1.id)).toMatchObject({ tags: ["伏笔", "作画"] });

      // Second screenshot saved without tags, then tagged via screenshot.tags.
      const shot2 = ok<{ screenshot: { id: string; tags: string[] } }>(await run(ctx, "screenshot.save", {
        resourceId: video.resourceId,
        data: await png(),
        video: { positionMs: 9_000 },
      })).screenshot;
      expect(shot2.tags).toEqual([]);

      const shot2Tagged = ok<{ screenshot: { id: string; tags: string[] } }>(await run(ctx, "screenshot.tags", {
        screenshotId: shot2.id,
        tags: ["构图"],
      })).screenshot;
      expect(shot2Tagged.tags).toEqual(["构图"]);

      // 2. Create a recording and tag it via capture.tags.
      const started = ok<{ sessionId: string }>(await run(ctx, "capture.start", {
        mode: "toggle",
        resourceId: video.resourceId,
        resourceRevisionId: video.revisionId,
      }));
      ok(await run(ctx, "capture.stop", { sessionId: started.sessionId }));
      const capTagged = ok<{ session: { id: string; tags: string[] } }>(await run(ctx, "capture.tags", {
        sessionId: started.sessionId,
        tags: ["配乐", "作画"],
      })).session;
      expect(capTagged.tags).toEqual(["配乐", "作画"]);

      // MRU order: newly added tags on capture.tags ("作画", "配乐") sit ahead of "构图", then "伏笔".
      const recent1 = ok<{ tags: string[] }>(await run(ctx, "tags.recent", {})).tags;
      expect(recent1.slice(0, 4)).toEqual(["作画", "配乐", "构图", "伏笔"]);

      // 3. Removing a tag from shot1 ("作画") must NOT falsely promote untouched "伏笔" ahead of "作画"/"配乐"/"构图".
      const shot1Removed = ok<{ screenshot: { tags: string[] } }>(await run(ctx, "screenshot.tags", {
        screenshotId: shot1.id,
        tags: ["伏笔"],
      })).screenshot;
      expect(shot1Removed.tags).toEqual(["伏笔"]);
      const recent2 = ok<{ tags: string[] }>(await run(ctx, "tags.recent", {})).tags;
      expect(recent2.slice(0, 4)).toEqual(["作画", "配乐", "构图", "伏笔"]);

      // 4. Tagging a note via notes.create and notes.tags updates MRU too.
      const note = ok<{ objectId: string; revision: number }>(await run(ctx, "notes.create", {
        title: "台词笔记",
        text: "这里呼应前文",
        resourceId: video.resourceId,
        tags: ["台词"],
      }));
      expect(ok<{ tags: string[] }>(await run(ctx, "tags.recent", {})).tags[0]).toBe("台词");
      ok(await run(ctx, "notes.tags", { objectId: note.objectId, expectedRevision: note.revision, tags: ["台词", "人物"] }));
      expect(ok<{ tags: string[] }>(await run(ctx, "tags.recent", {})).tags.slice(0, 2)).toEqual(["人物", "台词"]);

      // 5. screenshot.list({ tag }), capture.list({ tag }), and records.list return tagged items accurately.
      expect(ok<{ items: Array<{ id: string }>; total: number }>(await run(ctx, "screenshot.list", { tag: "构图" }))).toMatchObject({
        total: 1,
        items: [{ id: shot2.id }],
      });
      expect(ok<{ sessions: Array<{ id: string; tags: string[] }> }>(await run(ctx, "capture.list", { tag: "配乐" })).sessions).toEqual([
        expect.objectContaining({ id: started.sessionId, tags: ["配乐", "作画"] }),
      ]);
      expect(ok<{ sessions: Array<{ id: string }> }>(await run(ctx, "capture.list", { tag: "不存在" })).sessions).toEqual([]);
      const allRecords = ok<{ items: Array<{ kind: string; id: string; tags: string[] }> }>(await run(ctx, "records.list", { type: "recording" }));
      expect(allRecords.items.find((item) => item.id === started.sessionId)?.tags).toEqual(["配乐", "作画"]);
    } finally {
      ctx.app.close();
    }
  });

  it("filters ProjectHome scope.records across multiple works by tag while preserving sibling availableTags and accurate counts", async () => {
    const ctx = await startApp();
    try {
      const workA = seedVideo(ctx.app, { title: "动画甲 01", ordinal: { number: 1, type: "episode", label: "第 1 话" } });
      const workB = seedComic(ctx.app, { title: "漫画乙 01", ordinal: { number: 1, type: "volume", label: "第 1 卷" } });
      ctx.app.store.sqlite.prepare("UPDATE works SET title = ? WHERE id = ?").run("作品 A", workA.workId);
      ctx.app.store.sqlite.prepare("UPDATE works SET title = ? WHERE id = ?").run("作品 B", workB.workId);

      const projectId = ok<{ id: string }>(await run(ctx, "project.create", { name: "混剪项目" })).id;
      ok(await run(ctx, "project.addMaterial", { projectId, kind: "work", targetId: workA.workId }));
      ok(await run(ctx, "project.addMaterial", { projectId, kind: "work", targetId: workB.workId }));

      // Work A screenshot tagged "作画"
      const shotA = ok<{ screenshot: { id: string } }>(await run(ctx, "screenshot.save", {
        resourceId: workA.resourceId,
        data: await png(),
        video: { positionMs: 12_000, subtitleText: "镜头运动" },
        tags: ["作画"],
      })).screenshot;
      // Work B note tagged "作画"
      const noteB = ok<{ objectId: string }>(await run(ctx, "notes.create", {
        title: "作品 B 分镜笔记",
        text: "跨作品作画构图对照",
        workId: workB.workId,
        tags: ["作画"],
      }));
      // Work A note tagged "伏笔" (should remain in availableTags even when filtering by "作画")
      const noteA = ok<{ objectId: string }>(await run(ctx, "notes.create", {
        title: "作品 A 伏笔笔记",
        text: "另一条伏笔",
        workId: workA.workId,
        tags: ["伏笔"],
      }));

      // Unfiltered project overview: all 3 items, availableTags ordered with MRU ("伏笔" latest, then "作画").
      const unfiltered = ok<{
        items: Array<{ id: string; kind: string; workId: string; tags: string[] }>;
        counts: { all: number; note: number; recording: number; screenshot: number; clip: number };
        availableTags: Array<{ tag: string; count: number }>;
      }>(await run(ctx, "scope.records", { scope: { kind: "project", id: projectId }, filter: { mode: "all" } }));
      expect(unfiltered.counts).toEqual({ all: 3, note: 2, recording: 0, screenshot: 1, clip: 0 });
      expect(unfiltered.availableTags).toEqual([
        { tag: "伏笔", count: 1 },
        { tag: "作画", count: 2 },
      ]);

      // Tag-filtered project overview ("作画"): returns BOTH Work A screenshot & Work B note, excludes Work A "伏笔" note,
      // keeps availableTags intact so the user can switch tags in 1 click, and reports filtered counts honestly.
      const filtered = ok<{
        items: Array<{ id: string; kind: string; workId: string; workTitle: string; tags: string[] }>;
        counts: { all: number; note: number; recording: number; screenshot: number; clip: number };
        availableTags: Array<{ tag: string; count: number }>;
      }>(await run(ctx, "scope.records", { scope: { kind: "project", id: projectId }, filter: { mode: "all", tag: "作画" } }));
      expect(filtered.items.map((item) => [item.kind, item.id, item.workTitle])).toEqual(
        expect.arrayContaining([
          ["screenshot", shotA.id, "作品 A"],
          ["note", noteB.objectId, "作品 B"],
        ]),
      );
      expect(filtered.items.some((item) => item.id === noteA.objectId)).toBe(false);
      expect(filtered.counts).toEqual({ all: 2, note: 1, recording: 0, screenshot: 1, clip: 0 });
      expect(filtered.availableTags).toEqual([
        { tag: "伏笔", count: 1 },
        { tag: "作画", count: 2 },
      ]);

      // Keyword search also matches tag names.
      const searched = ok<{ items: Array<{ id: string }> }>(await run(ctx, "scope.records", {
        scope: { kind: "project", id: projectId },
        filter: { mode: "all", q: "作画" },
      }));
      expect(searched.items.map((item) => item.id)).toEqual(expect.arrayContaining([shotA.id, noteB.objectId]));
    } finally {
      ctx.app.close();
    }
  });

  it("enforces owner-only access on tag commands, spoiler-guards Agent screenshot tag reads, and gates capture.tags on the voice module", async () => {
    const ctx = await startApp();
    try {
      const video = seedVideo(ctx.app, { title: "权限测试 01" });
      const early = ok<{ screenshot: { id: string } }>(await run(ctx, "screenshot.save", {
        resourceId: video.resourceId,
        data: await png(),
        video: { positionMs: 3_000 },
        tags: ["已看标签"],
      })).screenshot;
      const late = ok<{ screenshot: { id: string } }>(await run(ctx, "screenshot.save", {
        resourceId: video.resourceId,
        data: await png(),
        video: { positionMs: 30_000 },
        tags: ["剧透标签"],
      })).screenshot;
      const cap = ok<{ sessionId: string }>(await run(ctx, "capture.start", { mode: "toggle", resourceId: video.resourceId }));
      ok(await run(ctx, "capture.stop", { sessionId: cap.sessionId }));

      ok(await run(ctx, "progress.setTime", {
        contextId: null,
        resourceId: video.resourceId,
        resourceRevisionId: video.revisionId,
        timeMs: 6_000,
        played: [{ startMs: 0, endMs: 6_000 }],
      }));
      ok(await run(ctx, "settings.setShell", { spoilerGuard: true }));

      const agent = { kind: "agent" as const, id: "agent-tags" };
      const grant = ctx.app.issueAgentGrant(ctx.grant, agent, { sessionId: "s-t", runId: "r-t", readResourceIds: [video.resourceId] });
      const as = { grant: grant.handle, actor: agent };

      // Owner-only tag commands are strictly FORBIDDEN for Agent.
      for (const [commandId, input] of [
        ["screenshot.tags", { screenshotId: early.id, tags: ["非法"] }],
        ["capture.tags", { sessionId: cap.sessionId, tags: ["非法"] }],
        ["tags.recent", {}],
      ] as const) {
        const res = await run(ctx, commandId, input as Record<string, unknown>, as);
        expect(res.status, commandId).toBe("error");
        expect(res.error?.code, commandId).toBe("FORBIDDEN");
      }

      // Agent reads visible screenshot tags via screenshot.list / screenshot.get, but spoiler-guarded shots remain withheld.
      const listed = ok<{ items: Array<{ id: string; tags: string[] }>; withheld: number }>(await run(ctx, "screenshot.list", { resourceId: video.resourceId }, as));
      expect(listed.items).toEqual([expect.objectContaining({ id: early.id, tags: ["已看标签"] })]);
      expect(listed.withheld).toBe(1);
      expect(ok<{ screenshot: { tags: string[] } }>(await run(ctx, "screenshot.get", { screenshotId: early.id }, as)).screenshot.tags).toEqual(["已看标签"]);
      expect((await run(ctx, "screenshot.get", { screenshotId: late.id }, as)).error?.code).toBe("SCOPE_DENIED");

      // Spoiler-guard oracle defense: probing a spoiler-only tag returns the exact same shape as a non-existent tag
      // (`items: [], total: 0, withheld: 0`), and a newer unseen shot sharing a visible tag never crowds out `limit`.
      const spoilerProbe = ok<{ items: unknown[]; total: number; withheld: number }>(
        await run(ctx, "screenshot.list", { resourceId: video.resourceId, tag: "剧透标签" }, as),
      );
      const missingProbe = ok<{ items: unknown[]; total: number; withheld: number }>(
        await run(ctx, "screenshot.list", { resourceId: video.resourceId, tag: "完全不存在" }, as),
      );
      expect(spoilerProbe).toEqual({ items: [], total: 0, withheld: 0 });
      expect(spoilerProbe).toEqual(missingProbe);

      // Add a newer unseen screenshot sharing "已看标签"; Agent query with `limit: 1` must still return `early`.
      ok(await run(ctx, "screenshot.save", {
        resourceId: video.resourceId,
        data: await png(),
        video: { positionMs: 40_000 },
        tags: ["已看标签"],
      }));
      const visibleTagged = ok<{ items: Array<{ id: string }>; total: number; withheld: number }>(
        await run(ctx, "screenshot.list", { resourceId: video.resourceId, tag: "已看标签", limit: 1 }, as),
      );
      expect(visibleTagged).toMatchObject({ total: 1, withheld: 0, items: [{ id: early.id }] });

      // Operation log records `screenshot.tags` with objectKind = "screenshot" and title.
      ok(await run(ctx, "screenshot.tags", { screenshotId: early.id, tags: ["已看标签", "日志检查"] }));
      const logs = ok<{ entries: Array<{ action: string; objectKind: string | null; objectId: string | null; objectLabel: string | null }> }>(
        await run(ctx, "log.query", { limit: 20 }),
      );
      expect(logs.entries).toContainEqual(expect.objectContaining({
        action: "screenshot.tags",
        objectKind: "screenshot",
        objectId: early.id,
        objectLabel: expect.stringContaining("权限测试 01"),
      }));

      // Turning off voice module disables capture.tags cleanly with CAPABILITY_UNAVAILABLE.
      ok(await run(ctx, "settings.setModule", { featureId: "voice", enabled: false }));
      const offRes = await run(ctx, "capture.tags", { sessionId: cap.sessionId, tags: ["测试"] });
      expect(offRes.status).toBe("error");
      expect(offRes.error?.code).toBe("CAPABILITY_UNAVAILABLE");
    } finally {
      ctx.app.close();
    }
  });
});
