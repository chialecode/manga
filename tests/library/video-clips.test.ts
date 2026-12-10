import fs from "node:fs";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import {
  exportLibraryPackage,
  importLibraryPackage,
  importLibraryPackageResolved,
  previewLibraryPackage,
} from "@manga/app-core";
import type { ClipChangedNotice, VideoClipTaskView, VideoClipView } from "@manga/contracts";
import { startMockProvider } from "@manga/model-protocol";
import { DrizzleStore } from "@manga/storage-drizzle";
import { buildProjectPackage, importProjectPackage, previewProjectPackage } from "../../packages/app-core/src/creative/project-package.ts";
import { startApp, waitForRun } from "../helpers/app.ts";
import { picture } from "../helpers/fake-bangumi.ts";
import { testTempRoot } from "../helpers/global-temp.ts";
import { seedComic, seedVideo } from "../helpers/media-seed.ts";

type App = Awaited<ReturnType<typeof startApp>>;
const apps: App[] = [];
const dirs: string[] = [];
const closers: Array<() => Promise<void>> = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(testTempRoot(), `vclips-${prefix}-`));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (apps.length) {
    try { apps.pop()!.app.close(); } catch { /* already closed */ }
  }
  while (closers.length) await closers.pop()!();
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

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
    { commandId, idempotencyKey: `vclip-test-${seq}`, input },
    as?.grant ?? ctx.grant.handle,
  );
}

const ok = <T = Record<string, any>>(result: Awaited<ReturnType<typeof run>>): T => {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  return result.value as T;
};

const png = async (width = 64, height = 36) => (await picture("red", [width, height], "png")).toString("base64");

describe("standalone video clips (Schema v21, manga.video)", () => {
  it("supports full CRUD, validation, auto-title, MRU tags, batchTags, scope.records, operation_log, clip.changed notices, and shell roughcutTab", async () => {
    const ctx = await startApp();
    apps.push(ctx);
    const notices: Array<{ topic: string; payload: Record<string, unknown> }> = [];
    ctx.app.onNotice((notice) => notices.push(notice));

    const video = seedVideo(ctx.app, {
      title: "变身回 EP03.mp4",
      durationMs: 60_000,
      ordinal: { number: 3, type: "episode", label: "第 3 话" },
      probe: true,
    });
    const comic = seedComic(ctx.app, { title: "漫画第 1 卷" });
    ctx.app.store.sqlite.prepare("UPDATE works SET title = ? WHERE id = ?").run("星辰动画", video.workId);

    // 1. Validation: non-video rejected, missing resource rejected, range past duration + END_SLACK_MS rejected, END_SLACK_MS accepted.
    const comicErr = await run(ctx, "clip.create", { resourceId: comic.resourceId, inMs: 0, outMs: 5_000 });
    expect(comicErr.status).toBe("error");
    expect(comicErr.error?.code).toBe("VALIDATION_ERROR");

    const missingErr = await run(ctx, "clip.create", { resourceId: "res_missing", inMs: 0, outMs: 5_000 });
    expect(missingErr.status).toBe("error");
    expect(missingErr.error?.code).toBe("NOT_FOUND");

    const overErr = await run(ctx, "clip.create", { resourceId: video.resourceId, inMs: 10_000, outMs: 62_000 });
    expect(overErr.status).toBe("error");
    expect(overErr.error?.code).toBe("VALIDATION_ERROR");

    // Within END_SLACK_MS (60_000 + 800 = 60_800 <= 61_000) succeeds with auto-title when title omitted.
    const slackClip = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: video.resourceId,
      inMs: 55_000,
      outMs: 60_800,
      tags: [" 结尾 ", "高燃", "结尾"],
    })).clip;
    expect(slackClip.id).toMatch(/^vclip_/);
    expect(slackClip.title).toContain("00:55–01:00");
    expect(slackClip.durationMs).toBe(5_800);
    expect(slackClip.tags).toEqual(["结尾", "高燃"]);
    expect(slackClip.unitKind).toBe("ordinal");
    expect(slackClip.unitType).toBe("episode");
    expect(slackClip.unitNumber).toBe(3);
    expect(slackClip.unitLabel).toBe("第 3 话");
    expect(slackClip.sourceDurationMs).toBe(60_000);
    expect(slackClip.workTitle).toBe("星辰动画");
    expect(slackClip.available).toBe(true);

    // Unopenable (outside-library) video is rejected by assertOpenable.
    const outsideVid = seedVideo(ctx.app, { title: "库外视频.mp4", durationMs: 30_000 });
    ctx.app.store.sqlite.prepare(
      "INSERT INTO file_locations(id, resource_revision_id, library_path_id, relative_path, legacy_path, fingerprint, available, hosted) VALUES (?,?,NULL,?,?,?,0,0)",
    ).run("loc_outside", outsideVid.revisionId, "outside.mp4", "outside.mp4", "fp_out");
    const outsideErr = await run(ctx, "clip.create", { resourceId: outsideVid.resourceId, inMs: 0, outMs: 5_000 });
    expect(outsideErr.status).toBe("error");
    expect(outsideErr.error?.code).toBe("LOCATION_UNAVAILABLE");

    // 2. Create a named clip with note & tags, then update & setTags.
    const created = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: video.resourceId,
      inMs: 12_000,
      outMs: 28_000,
      title: "变身长镜头",
      note: "一镜到底的作画高潮",
      tags: ["作画"],
    })).clip;
    expect(created.title).toBe("变身长镜头");
    expect(created.note).toBe("一镜到底的作画高潮");

    const updated = ok<{ clip: VideoClipView }>(await run(ctx, "clip.update", {
      clipId: created.id,
      inMs: 11_500,
      outMs: 29_000,
      title: "变身长镜头（精修）",
      note: "补充了入点前摇",
    })).clip;
    expect(updated.inMs).toBe(11_500);
    expect(updated.outMs).toBe(29_000);
    expect(updated.durationMs).toBe(17_500);
    expect(updated.title).toBe("变身长镜头（精修）");

    const tagged = ok<{ clip: VideoClipView }>(await run(ctx, "clip.tags", {
      clipId: created.id,
      tags: ["作画", "神回"],
    })).clip;
    expect(tagged.tags).toEqual(["作画", "神回"]);

    // MRU recent tags includes clip tags ("神回" newest).
    const recent = ok<{ tags: string[] }>(await run(ctx, "tags.recent", {})).tags;
    expect(recent[0]).toBe("神回");
    expect(recent).toEqual(expect.arrayContaining(["神回", "作画", "高燃", "结尾"]));

    // 3. Mixed batchTags with note, screenshot, and clip.
    const note = ok<{ objectId: string }>(await run(ctx, "notes.create", {
      title: "分镜笔记",
      text: "笔记内容",
      resourceId: video.resourceId,
    }));
    const shot = ok<{ screenshot: { id: string } }>(await run(ctx, "screenshot.save", {
      resourceId: video.resourceId,
      data: await png(),
      video: { positionMs: 15_000 },
    })).screenshot;
    const batchRes = ok<{ updated: number; items: Array<{ kind: string; id: string; tags: string[] }> }>(
      await run(ctx, "records.batchTags", {
        items: [
          { kind: "note", id: note.objectId },
          { kind: "screenshot", id: shot.id },
          { kind: "clip", id: created.id },
        ],
        add: ["混剪精选"],
      }),
    );
    expect(batchRes.updated).toBe(3);
    expect(batchRes.items.find((i) => i.kind === "clip")).toEqual({
      kind: "clip",
      id: created.id,
      tags: ["作画", "神回", "混剪精选"],
    });

    // 4. scope.records & scope.mentionCandidates include clips and accurate counts.clip.
    const projectId = ok<{ id: string }>(await run(ctx, "project.create", { name: "作画赏析项目" })).id;
    ok(await run(ctx, "project.addMaterial", { projectId, kind: "work", targetId: video.workId }));
    const scoped = ok<{
      items: Array<{ kind: string; id: string; inMs?: number; outMs?: number }>;
      counts: { all: number; note: number; recording: number; screenshot: number; clip: number };
    }>(await run(ctx, "scope.records", {
      scope: { kind: "project", id: projectId },
      filter: { mode: "all" },
    }));
    expect(scoped.counts).toEqual({ all: 4, note: 1, recording: 0, screenshot: 1, clip: 2 });
    const clipRec = scoped.items.find((i) => i.id === created.id);
    expect(clipRec).toMatchObject({ kind: "clip", inMs: 11_500, outMs: 29_000 });

    const clipsOnly = ok<{ items: Array<{ id: string }> }>(await run(ctx, "scope.records", {
      scope: { kind: "work", id: video.workId },
      filter: { type: "clip", tag: "混剪精选" },
    }));
    expect(clipsOnly.items.map((i) => i.id)).toEqual([created.id]);

    const mentions = ok<{ items: Array<{ kind: string; targetId: string; label: string }> }>(
      await run(ctx, "scope.mentionCandidates", { scope: { kind: "project", id: projectId }, q: "精修" }),
    );
    expect(mentions.items).toContainEqual(expect.objectContaining({
      kind: "clip",
      targetId: created.id,
      label: "变身长镜头（精修）",
    }));

    // 5. clip.list filtering by projectId, workId, tag, q.
    const listed = ok<{ items: VideoClipView[]; total: number }>(
      await run(ctx, "clip.list", { projectId, tag: "混剪精选", q: "精修" }),
    );
    expect(listed.total).toBe(1);
    expect(listed.items[0]?.id).toBe(created.id);

    // 6. settings.setShell persists dock.roughcutTab independently of dock.tab.
    const shell = ok<{ dock: { tab: string; roughcutTab?: string } }>(
      await run(ctx, "settings.setShell", { dock: { tab: "clip", roughcutTab: "chat" } }),
    );
    expect(shell.dock.tab).toBe("clip");
    expect(shell.dock.roughcutTab).toBe("chat");

    // 7. Delete clip & verify clip.changed notices + operation_log entries.
    const deleted = ok<{ deleted: boolean; clipId: string }>(await run(ctx, "clip.delete", { clipId: slackClip.id }));
    expect(deleted).toEqual({ deleted: true, clipId: slackClip.id });
    expect(ok<{ deleted: boolean; clipId: string }>(await run(ctx, "clip.delete", { clipId: slackClip.id })).deleted).toBe(false);

    const clipNotices = notices
      .filter((n) => n.topic === "clip.changed")
      .map((n) => n.payload as unknown as ClipChangedNotice);
    expect(clipNotices).toEqual(expect.arrayContaining([
      expect.objectContaining({ clipId: created.id, action: "created" }),
      expect.objectContaining({ clipId: created.id, action: "updated" }),
      expect.objectContaining({ clipId: created.id, action: "tagged" }),
      expect.objectContaining({ clipId: slackClip.id, action: "deleted" }),
    ]));

    const logs = ok<{ entries: Array<{ category: string; action: string; objectKind: string | null; objectId: string | null; objectLabel: string | null }> }>(
      await run(ctx, "log.query", { category: "clips", limit: 20 }),
    );
    expect(logs.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: "clips", action: "clip.create", objectKind: "clip", objectId: created.id }),
      expect.objectContaining({ category: "clips", action: "clip.update", objectKind: "clip", objectId: created.id, objectLabel: "变身长镜头（精修）" }),
      expect.objectContaining({ category: "clips", action: "clip.tags", objectKind: "clip", objectId: created.id }),
      expect.objectContaining({ category: "clips", action: "clip.delete", objectKind: "clip", objectId: slackClip.id }),
    ]));
  });

  it("enforces Agent anti-spoiler on outMs, tag/q oracle defense, scope denial, owner-only mutation boundaries, and manga.video module toggle", async () => {
    const ctx = await startApp();
    apps.push(ctx);

    const vidA = seedVideo(ctx.app, { title: "主视频.mp4", durationMs: 60_000, probe: true });
    const vidB = seedVideo(ctx.app, { title: "未授权视频.mp4", durationMs: 60_000, probe: true });

    const seenClip = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: vidA.resourceId,
      inMs: 2_000,
      outMs: 9_000,
      title: "开场已看片段",
      note: "可见的普通说明",
      tags: ["已看", "作画"],
    })).clip;
    const straddleClip = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: vidA.resourceId,
      inMs: 8_000,
      outMs: 18_000,
      title: "跨界剧透片段",
      note: "终极反转秘密",
      tags: ["跨界剧透", "作画"],
    })).clip;
    const futureClip = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: vidA.resourceId,
      inMs: 40_000,
      outMs: 50_000,
      title: "结局剧透片段",
      note: "大结局真相",
      tags: ["结局剧透", "已看"],
    })).clip;
    const otherClip = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: vidB.resourceId,
      inMs: 1_000,
      outMs: 4_000,
      title: "其他作品片段",
    })).clip;

    // User has watched [0, 12_000] on vidA and spoilerGuard is ON.
    ok(await run(ctx, "progress.setTime", {
      contextId: null,
      resourceId: vidA.resourceId,
      resourceRevisionId: vidA.revisionId,
      timeMs: 12_000,
      played: [{ startMs: 0, endMs: 12_000 }],
    }));
    ok(await run(ctx, "settings.setShell", { spoilerGuard: true }));

    const agent = { kind: "agent" as const, id: "agent-clips" };
    const grant = ctx.app.issueAgentGrant(ctx.grant, agent, {
      sessionId: "s-clips",
      runId: "r-clips",
      readResourceIds: [vidA.resourceId],
    });
    const as = { grant: grant.handle, actor: agent };

    // 1. Owner-only clip mutation commands are FORBIDDEN for Agent.
    for (const [cmd, input] of [
      ["clip.create", { resourceId: vidA.resourceId, inMs: 1_000, outMs: 3_000 }],
      ["clip.update", { clipId: seenClip.id, title: "篡改" }],
      ["clip.tags", { clipId: seenClip.id, tags: ["篡改"] }],
      ["clip.delete", { clipId: seenClip.id }],
    ] as const) {
      const res = await run(ctx, cmd, input as Record<string, unknown>, as);
      expect(res.status, cmd).toBe("error");
      expect(res.error?.code, cmd).toBe("FORBIDDEN");
    }

    // 2. Scope denial & required resourceId for Agent clip.list / clip.get.
    expect((await run(ctx, "clip.list", {}, as)).error?.code).toBe("VALIDATION_ERROR");
    expect((await run(ctx, "clip.list", { resourceId: vidB.resourceId }, as)).error?.code).toBe("SCOPE_DENIED");
    expect((await run(ctx, "clip.get", { clipId: otherClip.id }, as)).error?.code).toBe("SCOPE_DENIED");

    // 3. Anti-spoiler checks `outMs`: seenClip visible, straddleClip & futureClip withheld!
    const listed = ok<{ items: VideoClipTaskView[]; total: number; withheld: number }>(
      await run(ctx, "clip.list", { resourceId: vidA.resourceId }, as),
    );
    expect(listed.items.map((c) => c.id)).toEqual([seenClip.id]);
    expect(listed.total).toBe(3);
    expect(listed.withheld).toBe(2);
    // Task view omits owner-only host/display extras.
    expect("available" in listed.items[0]!).toBe(false);
    expect(listed.items[0]).toMatchObject({
      id: seenClip.id,
      inMs: 2_000,
      outMs: 9_000,
      title: "开场已看片段",
      tags: ["已看", "作画"],
    });

    expect(ok<{ clip: VideoClipTaskView }>(await run(ctx, "clip.get", { clipId: seenClip.id }, as)).clip.id).toBe(seenClip.id);
    for (const blocked of [straddleClip, futureClip]) {
      const res = await run(ctx, "clip.get", { clipId: blocked.id }, as);
      expect(res.status).toBe("error");
      expect(res.error?.code).toBe("SCOPE_DENIED");
      expect(res.error?.details).toMatchObject({ reason: "spoiler-guard" });
    }

    // 4. Tag-oracle AND q-oracle defense: spoiler-only tag/query returns identical empty shape as missing tag/query,
    //    and newer unseen clip sharing "已看" never crowds out `limit: 1`.
    const spoilerTagProbe = ok(await run(ctx, "clip.list", { resourceId: vidA.resourceId, tag: "结局剧透" }, as));
    const missingTagProbe = ok(await run(ctx, "clip.list", { resourceId: vidA.resourceId, tag: "完全不存在" }, as));
    expect(spoilerTagProbe).toEqual({ items: [], total: 0, withheld: 0 });
    expect(spoilerTagProbe).toEqual(missingTagProbe);

    const spoilerQProbe = ok(await run(ctx, "clip.list", { resourceId: vidA.resourceId, q: "终极反转秘密" }, as));
    const missingQProbe = ok(await run(ctx, "clip.list", { resourceId: vidA.resourceId, q: "不存在的关键字" }, as));
    expect(spoilerQProbe).toEqual({ items: [], total: 0, withheld: 0 });
    expect(spoilerQProbe).toEqual(missingQProbe);

    const limitedTag = ok<{ items: VideoClipTaskView[]; total: number; withheld: number }>(
      await run(ctx, "clip.list", { resourceId: vidA.resourceId, tag: "已看", limit: 1 }, as),
    );
    expect(limitedTag.items.map((c) => c.id)).toEqual([seenClip.id]);
    expect(limitedTag.total).toBe(1);
    expect(limitedTag.withheld).toBe(0);

    // Turning spoilerGuard off exposes all 3 authorized clips.
    ok(await run(ctx, "settings.setShell", { spoilerGuard: false }));
    const unguarded = ok<{ items: VideoClipTaskView[]; withheld: number }>(
      await run(ctx, "clip.list", { resourceId: vidA.resourceId }, as),
    );
    expect(unguarded.items).toHaveLength(3);
    expect(unguarded.withheld).toBe(0);

    // 5. Disabling manga.video disables all clip.* commands, records.batchTags(clip), and omits clips from scope.records; re-enabling restores all data.
    ok(await run(ctx, "settings.setModule", { featureId: "video", enabled: false }));
    for (const [cmd, input] of [
      ["clip.list", { resourceId: vidA.resourceId }],
      ["clip.get", { clipId: seenClip.id }],
      ["clip.create", { resourceId: vidA.resourceId, inMs: 0, outMs: 1_000 }],
      ["clip.tags", { clipId: seenClip.id, tags: ["测试"] }],
    ] as const) {
      const res = await run(ctx, cmd, input as Record<string, unknown>);
      expect(res.status, cmd).toBe("error");
      expect(res.error?.code, cmd).toBe("CAPABILITY_UNAVAILABLE");
    }
    const batchOff = await run(ctx, "records.batchTags", {
      items: [{ kind: "clip", id: seenClip.id }],
      add: ["停用测试"],
    });
    expect(batchOff.status).toBe("error");
    expect(batchOff.error?.code).toBe("CAPABILITY_UNAVAILABLE");

    const scopedOff = ok<{ counts: { clip: number }; items: Array<{ kind: string }> }>(
      await run(ctx, "scope.records", { scope: { kind: "work", id: vidA.workId } }),
    );
    expect(scopedOff.counts.clip).toBe(0);
    expect(scopedOff.items.some((i) => i.kind === "clip")).toBe(false);

    ok(await run(ctx, "settings.setModule", { featureId: "video", enabled: true }));
    const restored = ok<{ items: VideoClipView[] }>(await run(ctx, "clip.list", { resourceId: vidA.resourceId }));
    expect(restored.items).toHaveLength(3);
  });

  it("injects @clip refs (metadata + spoiler-checked subtitle window) into Agent context and blocks spoiler clips on send", async () => {
    const server = await startMockProvider({ reply: "收到片段参考" });
    closers.push(server.close);
    const ctx = await startApp();
    apps.push(ctx);

    ok(await run(ctx, "connections.upsert", {
      label: "测试文本模型",
      protocol: "openai-chat-completions",
      baseUrl: server.url,
      modelId: "mock-text",
      purpose: "text",
      credentialHandle: ctx.app.stashSecret("clip-ref-test-key"),
    }));

    const vid = seedVideo(ctx.app, {
      title: "剧集01.mp4",
      durationMs: 60_000,
      ordinal: { number: 1, type: "episode", label: "第 1 话" },
      probe: true,
    });
    ctx.app.store.sqlite.prepare("UPDATE works SET title = ? WHERE id = ?").run("参考番剧", vid.workId);

    const earlyClip = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: vid.resourceId,
      inMs: 3_000,
      outMs: 11_000,
      title: "主角登场片段",
      note: "留意背景音乐与构图",
      tags: ["名场面", "作画"],
    })).clip;
    const lateClip = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: vid.resourceId,
      inMs: 40_000,
      outMs: 52_000,
      title: "黑幕揭晓片段",
      note: "严重剧透",
    })).clip;

    ok(await run(ctx, "progress.setTime", {
      contextId: null,
      resourceId: vid.resourceId,
      resourceRevisionId: vid.revisionId,
      timeMs: 15_000,
      played: [{ startMs: 0, endMs: 15_000 }],
    }));
    ok(await run(ctx, "settings.setShell", { spoilerGuard: true }));

    const conv = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: vid.workId } }));
    const refs = ok<{ refs: Array<{ kind: string; targetId: string; label: string; available: boolean; workId: string | null }> }>(
      await run(ctx, "conversation.setRefs", {
        sessionId: conv.sessionId,
        refs: [{ kind: "clip", targetId: earlyClip.id }],
      }),
    ).refs;
    expect(refs).toEqual([
      expect.objectContaining({
        kind: "clip",
        targetId: earlyClip.id,
        label: "主角登场片段",
        available: true,
        workId: vid.workId,
      }),
    ]);

    const sent = ok<{ runId: string; contextText: string; media?: { savedClips?: Array<{ clipId: string; title: string; note: string; tags: string[]; inMs: number; outMs: number }> } }>(
      await run(ctx, "agent.send", { sessionId: conv.sessionId, text: "分析这个片段的分镜" }),
    );
    await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, sent.runId, 20_000);
    expect(sent.media?.savedClips).toEqual([
      expect.objectContaining({
        clipId: earlyClip.id,
        title: "主角登场片段",
        note: "留意背景音乐与构图",
        tags: ["名场面", "作画"],
        inMs: 3_000,
        outMs: 11_000,
      }),
    ]);
    expect(sent.contextText).toContain("主角登场片段");
    expect(sent.contextText).toContain("留意背景音乐与构图");
    expect(sent.contextText).toContain("名场面、作画");

    // Attaching a spoiler clip beyond watched frontier must be rejected with SCOPE_DENIED (spoiler-guard).
    ok(await run(ctx, "conversation.setRefs", {
      sessionId: conv.sessionId,
      refs: [{ kind: "clip", targetId: lateClip.id }],
    }));
    const blockedSend = await run(ctx, "agent.send", { sessionId: conv.sessionId, text: "告诉我黑幕是谁" });
    expect(blockedSend.status).toBe("error");
    expect(blockedSend.error?.code).toBe("SCOPE_DENIED");
    expect(blockedSend.error?.details).toMatchObject({ reason: "spoiler-guard", clipId: lateClip.id });

    // Disabling manga.video with a persisted @clip ref must NOT brick agent.send.
    ok(await run(ctx, "settings.setModule", { featureId: "video", enabled: false }));
    const tolerated = ok<{ runId: string; media?: { savedClips?: unknown[] } }>(
      await run(ctx, "agent.send", { sessionId: conv.sessionId, text: "视频模块关了也要能聊" }),
    );
    await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, tolerated.runId, 20_000);
    expect(tolerated.media?.savedClips).toBeUndefined();
  });

  it("round-trips v21 videoClips in library/project packages, imports legacy v20 packages cleanly, detects non-empty profiles, and remaps conflicts", async () => {
    const ctx = await startApp();
    apps.push(ctx);

    const video = seedVideo(ctx.app, {
      title: "归档测试 EP01.mp4",
      durationMs: 45_000,
      ordinal: { number: 1, type: "episode", label: "第 1 话" },
      probe: true,
    });
    const projectId = ok<{ id: string }>(await run(ctx, "project.create", { name: "片段归档项目" })).id;
    const clip = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: video.resourceId,
      inMs: 5_000,
      outMs: 19_000,
      title: "导出的核心片段",
      note: "高能作画说明",
      tags: ["作画", "必看"],
    })).clip;
    ok(await run(ctx, "project.addMaterial", { projectId, kind: "clip", targetId: clip.id }));

    // 1. Export v21 library package and v21 project package.
    const v21PkgDir = tempDir("lib-v21");
    const v20PkgDir = tempDir("lib-v20");
    exportLibraryPackage(ctx.app.store, v21PkgDir, { includeCovers: false });
    exportLibraryPackage(ctx.app.store, v20PkgDir, { includeCovers: false });

    // Strip `videoClips` from v20PkgDir manifest to simulate a genuine v20 library package.
    const v20ManifestPath = path.join(v20PkgDir, "manifest.json");
    const v20Manifest = JSON.parse(fs.readFileSync(v20ManifestPath, "utf8")) as Record<string, unknown>;
    expect(Array.isArray(v20Manifest.videoClips) && (v20Manifest.videoClips as unknown[]).length).toBe(1);
    delete v20Manifest.videoClips;
    fs.writeFileSync(v20ManifestPath, JSON.stringify(v20Manifest, null, 2));

    const builtProject = buildProjectPackage(ctx.app.store, projectId);
    expect(builtProject.manifest.dataVersion).toBe(21);
    const clipSnap = builtProject.bundle.snapshots.find((s) => s.kind === "clip" && s.id === clip.id);
    expect(clipSnap).toBeDefined();
    expect(clipSnap!.label).toBe("导出的核心片段");
    expect(clipSnap!.text).toContain("0:05–0:19");
    expect(clipSnap!.text).toContain("高能作画说明");
    expect(clipSnap!.text).toContain("#作画");

    const v21ProjectZip = path.join(tempDir("proj-v21"), "proj-v21.manga-project.zip");
    fs.writeFileSync(v21ProjectZip, builtProject.data);

    // Rewrite project package to v20 (accepted) and v22 (refused).
    const filesV20 = unzipSync(builtProject.data);
    const mfV20 = JSON.parse(strFromU8(filesV20["manifest.json"]!)) as { dataVersion: number };
    mfV20.dataVersion = 20;
    filesV20["manifest.json"] = strToU8(JSON.stringify(mfV20, null, 2));
    const v20ProjectZip = path.join(tempDir("proj-v20"), "proj-v20.manga-project.zip");
    fs.writeFileSync(v20ProjectZip, Buffer.from(zipSync(filesV20)));

    const filesV22 = unzipSync(builtProject.data);
    const mfV22 = JSON.parse(strFromU8(filesV22["manifest.json"]!)) as { dataVersion: number };
    mfV22.dataVersion = 22;
    filesV22["manifest.json"] = strToU8(JSON.stringify(mfV22, null, 2));
    const v22ProjectZip = path.join(tempDir("proj-v22"), "proj-v22.manga-project.zip");
    fs.writeFileSync(v22ProjectZip, Buffer.from(zipSync(filesV22)));

    // 2. Fresh v21 store imports v21 library package losslessly, previews videoClips count, and handles duplicate/skip/replace.
    const dstDir = tempDir("dst-v21");
    const dst = new DrizzleStore({ profileDir: dstDir, hostId: "dst-v21" });
    try {
      const previewEmpty = previewLibraryPackage(dst, v21PkgDir);
      expect(previewEmpty.empty).toBe(true);
      expect(previewEmpty.counts.videoClips).toBe(1);

      const creativeHooks = {
        adoptPage: (_row: unknown, preferredId: string) => preferredId,
        indexExcerpt: () => undefined,
        removeProject: (pid: string) => {
          dst.sqlite.prepare("DELETE FROM project_materials WHERE project_id = ?").run(pid);
          dst.sqlite.prepare("DELETE FROM projects WHERE id = ?").run(pid);
        },
      };
      importLibraryPackage(dst, v21PkgDir, { creative: creativeHooks });
      const importedRow = dst.sqlite.prepare("SELECT * FROM video_clips WHERE id = ?").get(clip.id) as Record<string, unknown> | undefined;
      expect(importedRow).toMatchObject({
        id: clip.id,
        resource_id: video.resourceId,
        in_ms: 5_000,
        out_ms: 19_000,
        title: "导出的核心片段",
        note: "高能作画说明",
        tags_json: JSON.stringify(["作画", "必看"]),
      });

      // Second preview detects `clip` conflict and non-empty profile.
      const previewAgain = previewLibraryPackage(dst, v21PkgDir);
      expect(previewAgain.empty).toBe(false);
      expect(previewAgain.conflicts).toContainEqual(expect.objectContaining({ kind: "clip", id: clip.id }));

      // Duplicate strategy remaps clip id, work id, resource id, revision id, AND project_materials target_id!
      importLibraryPackageResolved(dst, v21PkgDir, { strategy: "duplicate", creative: creativeHooks });
      const allClips = dst.sqlite.prepare("SELECT id, resource_id, work_id FROM video_clips").all() as Array<{ id: string; resource_id: string; work_id: string | null }>;
      expect(allClips).toHaveLength(2);
      const dupClip = allClips.find((c) => c.id !== clip.id)!;
      expect(dupClip.id).toMatch(/^vclip_/);
      expect(dupClip.resource_id).not.toBe(video.resourceId);
      const dupProjMat = dst.sqlite.prepare("SELECT target_id FROM project_materials WHERE kind = 'clip' AND target_id = ?").get(dupClip.id);
      expect(dupProjMat).toEqual({ target_id: dupClip.id });

      // Skip strategy keeps existing rows untouched.
      dst.sqlite.prepare("UPDATE video_clips SET title = '本地修改' WHERE id = ?").run(clip.id);
      importLibraryPackageResolved(dst, v21PkgDir, { strategy: "skip", creative: creativeHooks });
      expect((dst.sqlite.prepare("SELECT title FROM video_clips WHERE id = ?").get(clip.id) as { title: string }).title).toBe("本地修改");

      // Replace strategy overwrites existing clip row cleanly.
      importLibraryPackageResolved(dst, v21PkgDir, { strategy: "replace", creative: creativeHooks });
      expect((dst.sqlite.prepare("SELECT title FROM video_clips WHERE id = ?").get(clip.id) as { title: string }).title).toBe("导出的核心片段");
    } finally {
      dst.close();
    }

    // 3. Profile holding ONLY a video_clips row is detected as non-empty by previewLibraryPackage.
    const clipOnlyDir = tempDir("clip-only");
    const clipOnly = new DrizzleStore({ profileDir: clipOnlyDir, hostId: "clip-only" });
    try {
      const now = new Date().toISOString();
      clipOnly.sqlite.prepare(
        "INSERT INTO video_clips(id, resource_id, resource_revision_id, in_ms, out_ms, title, note, tags_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      ).run("vclip_lone", "res_x", "rev_x", 0, 1000, "孤立片段", "", "[]", now, now);
      expect(previewLibraryPackage(clipOnly, v20PkgDir).empty).toBe(false);
    } finally {
      clipOnly.close();
    }

    // 4. Legacy v20 library package (no videoClips) & v20 project package import cleanly; v22 project package is rejected;
    //    importing v21 project package into profile without the clip stores readable clip snapshot in project_snapshots.
    const legacyDstDir = tempDir("legacy-dst");
    const legacyDst = new DrizzleStore({ profileDir: legacyDstDir, hostId: "legacy-dst" });
    try {
      importLibraryPackage(legacyDst, v20PkgDir, {
        creative: { adoptPage: (_row, preferredId) => preferredId, indexExcerpt: () => undefined, removeProject: () => undefined },
      });
      expect(legacyDst.sqlite.prepare("SELECT COUNT(*) AS n FROM video_clips").get()).toEqual({ n: 0 });

      const v20Preview = previewProjectPackage(legacyDst, v20ProjectZip);
      expect(v20Preview.materials.find((m) => m.kind === "clip")).toMatchObject({ targetId: clip.id, present: false, label: "导出的核心片段" });
      const v20Imported = importProjectPackage(legacyDst, v20ProjectZip, {
        adoptPage: (_row, preferredId) => preferredId,
        indexExcerpt: () => undefined,
      });
      expect(v20Imported.missing).toContainEqual(expect.objectContaining({ kind: "clip", id: clip.id, label: "导出的核心片段" }));
      const storedSnap = legacyDst.sqlite.prepare(
        "SELECT label, snapshot_json FROM project_snapshots WHERE project_id = ? AND kind = 'clip' AND target_id = ?",
      ).get(v20Imported.projectId, clip.id) as { label: string; snapshot_json: string } | undefined;
      expect(storedSnap?.label).toBe("导出的核心片段");
      expect(storedSnap?.snapshot_json).toContain("高能作画说明");

      expect(() => importProjectPackage(legacyDst, v22ProjectZip, {
        adoptPage: (_row, preferredId) => preferredId,
        indexExcerpt: () => undefined,
      })).toThrow(/newer version/);
    } finally {
      legacyDst.close();
    }
  });

  it("aligns clip.list logical-unit matching and project scope with scope.records, and exposes workMediaKind on notes.get", async () => {
    const ctx = await startApp();
    apps.push(ctx);

    // 1. Two Bangumi sibling works representing a fansub swap for Episode 1.
    const subA = seedVideo(ctx.app, { workTitle: "字幕组A版", title: "EP01-A.mp4", durationMs: 60_000, probe: true });
    const subB = seedVideo(ctx.app, { workTitle: "字幕组B版", title: "EP01-B.mp4", durationMs: 60_000, probe: true });
    const now = new Date().toISOString();
    ctx.app.store.sqlite.prepare("UPDATE resources SET ordinal_type = 'episode', ordinal_number = 1, ordinal_label = '第 1 话' WHERE id IN (?, ?)").run(subA.resourceId, subB.resourceId);
    ctx.app.store.sqlite.prepare(
      "INSERT INTO work_links(work_id, provider_id, external_id, snapshot_json, confirmed_at, namespace, subject_type, link_state) VALUES (?, 'bangumi', 'bgm-99100', '{}', ?, '', 2, 'linked'), (?, 'bangumi', 'bgm-99100', '{}', ?, '', 2, 'linked')",
    ).run(subA.workId, now, subB.workId, now);

    const clipOnA = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: subA.resourceId,
      inMs: 1_000,
      outMs: 5_000,
      title: "字幕组A第1话高光",
    })).clip;

    // Exact resourceId query on subB does not see subA's clip, while matchLogicalUnit:true matches scope.records's `unit` filter 1-to-1!
    const exactB = ok<ClipListResult>(await run(ctx, "clip.list", { resourceId: subB.resourceId, workId: subB.workId }));
    expect(exactB.items).toHaveLength(0);
    const unitB = ok<ClipListResult>(await run(ctx, "clip.list", { resourceId: subB.resourceId, workId: subB.workId, matchLogicalUnit: true }));
    expect(unitB.items.map((c) => c.id)).toEqual([clipOnA.id]);
    const recUnitB = ok<{ items: Array<{ id: string }>; counts: { clip: number } }>(await run(ctx, "scope.records", {
      scope: { kind: "work", id: subB.workId },
      filter: { mode: "unit", resourceId: subB.resourceId, workId: subB.workId, type: "clip" },
    }));
    expect(recUnitB.counts.clip).toBe(1);
    expect(recUnitB.items.map((i) => i.id)).toEqual([clipOnA.id]);

    // 2. Project scope alignment: clip.list({ projectId }) matches scope.records({ scope: { kind: "project" } }).counts.clip
    //    even when a rough cut in the project references a video outside project_materials.
    const outside = seedVideo(ctx.app, { workTitle: "项目外动画", title: "OUT01.mp4", durationMs: 60_000, probe: true });
    ok(await run(ctx, "clip.create", { resourceId: outside.resourceId, inMs: 2_000, outMs: 6_000, title: "项目外片段" }));
    const projectId = ok<{ id: string }>(await run(ctx, "project.create", { name: "范围一致项目" })).id;
    ok(await run(ctx, "project.addMaterial", { projectId, kind: "work", targetId: subA.workId }));
    const cut = ok<{ cut: { id: string } }>(await run(ctx, "roughcut.create", { projectId, title: "混剪" })).cut;
    ok(await run(ctx, "roughcut.edit", { cutId: cut.id, actions: [{ type: "add", resourceId: outside.resourceId, inMs: 2_000, outMs: 6_000 }] }));

    const prjClips = ok<ClipListResult>(await run(ctx, "clip.list", { projectId }));
    const prjRecords = ok<{ counts: { clip: number }; items: Array<{ id: string }> }>(await run(ctx, "scope.records", {
      scope: { kind: "project", id: projectId },
      filter: { mode: "all", type: "clip" },
    }));
    expect(prjClips.total).toBe(prjRecords.counts.clip);
    expect(prjClips.items.map((c) => c.id)).toEqual([clipOnA.id]);

    // 3. Anchorless work-linked note exposes workMediaKind from notes.get so NoteTab retargets mediaKind accurately.
    const novelWorkId = "work_novel_note_test";
    ctx.app.store.sqlite.prepare(
      "INSERT INTO works(id, title, media_kind, created_at, updated_at) VALUES (?, '星海小说', 'novel', ?, ?)",
    ).run(novelWorkId, now, now);
    const createdNote = ok<{ objectId: string }>(await run(ctx, "notes.create", {
      title: "无锚点小说总评",
      text: "全书主题总结",
      workId: novelWorkId,
    }));
    const noteView = ok<{ workId: string | null; workMediaKind: string | null; sources: unknown[] }>(
      await run(ctx, "notes.get", { objectId: createdNote.objectId }),
    );
    expect(noteView.workId).toBe(novelWorkId);
    expect(noteView.workMediaKind).toBe("novel");
    expect(noteView.sources).toEqual([]);
  });
});
