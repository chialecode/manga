import { afterEach, describe, expect, it } from "vitest";
import { createId, type RoughcutCandidatesResult, type RoughcutChangedNotice, type VideoClipView } from "@manga/contracts";
import { startApp } from "../helpers/app.ts";
import { picture } from "../helpers/fake-bangumi.ts";
import { seedVideo } from "../helpers/media-seed.ts";

type App = Awaited<ReturnType<typeof startApp>>;
const apps: App[] = [];

afterEach(() => {
  while (apps.length) {
    try { apps.pop()!.app.close(); } catch { /* already closed */ }
  }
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
    { commandId, idempotencyKey: `rc-cand-${seq}`, input },
    as?.grant ?? ctx.grant.handle,
  );
}

const ok = <T = Record<string, any>>(result: Awaited<ReturnType<typeof run>>): T => {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  return result.value as T;
};

const png = async () => (await picture("blue", [64, 36], "png")).toString("base64");

function linkBangumi(ctx: App, workId: string, externalId: string) {
  const now = new Date().toISOString();
  ctx.app.store.sqlite.prepare(
    "INSERT INTO work_links(work_id, provider_id, external_id, snapshot_json, confirmed_at, namespace, subject_type, link_state) VALUES (?,?,?,?,?,?,?,?)",
  ).run(workId, "bangumi", externalId, "{}", now, "", 2, "linked");
}

function seedTemporalNote(
  ctx: App,
  input: { resourceId: string; revisionId: string; workId: string; title: string; text: string; startMs: number; endMs?: number; tags?: string[] },
): string {
  const now = new Date().toISOString();
  const noteId = createId("note");
  const anchorId = createId("anc");
  const blockId = createId("blk");
  const locator = input.endMs !== undefined
    ? { kind: "temporal", startMs: input.startMs, endMs: input.endMs }
    : { kind: "temporal", startMs: input.startMs };
  const doc = { version: 2, blocks: [{ id: blockId, type: "paragraph", text: input.text, anchorId }], tags: input.tags ?? [] };
  const db = ctx.app.store.sqlite;
  db.prepare(
    `INSERT INTO content_objects(id, type, owner_module_id, scope_json, schema_version, revision, title, payload_json, tags_json, attachment_ids_json, preview_json, created_at, updated_at, work_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    noteId, "notes.document", "manga.notes", JSON.stringify({ kind: "library", resourceId: input.resourceId }),
    2, 1, input.title, JSON.stringify(doc), JSON.stringify(input.tags ?? []), "[]", JSON.stringify({ text: input.text }), now, now, input.workId,
  );
  db.prepare(
    "INSERT INTO anchors(id, resource_id, resource_revision_id, locator_json, preview_json, created_at, work_id) VALUES (?,?,?,?,?,?,?)",
  ).run(anchorId, input.resourceId, input.revisionId, JSON.stringify(locator), JSON.stringify({ text: input.text }), now, input.workId);
  db.prepare(
    "INSERT INTO refs(id, from_object_id, from_block_id, to_kind, to_id, mode, instance_layout_json, created_at) VALUES (?,?,?,?,?,?,?,?)",
  ).run(createId("ref"), noteId, blockId, "anchor", anchorId, "live", null, now);
  return noteId;
}

describe("roughcut.candidates (7-source aggregator) and roughcut.changed live notices", () => {
  it("aggregates all 7 candidate sources in priority order, resolves Bangumi siblings, flags alreadyInCut, and supports all filters", async () => {
    const ctx = await startApp();
    apps.push(ctx);

    // Work A (pinned in project) + Work A Sibling (BDrip linked to same Bangumi ID) + Work B (another anime in project)
    const ep1 = seedVideo(ctx.app, {
      title: "星辰 [TV] 01.mp4",
      durationMs: 60_000,
      ordinal: { number: 1, type: "episode", label: "第 1 话" },
      probe: true,
    });
    const ep1Sibling = seedVideo(ctx.app, {
      title: "星辰 [BDrip] 01.mp4",
      durationMs: 60_000,
      ordinal: { number: 1, type: "episode", label: "第 1 话" },
      probe: true,
    });
    const otherAnime = seedVideo(ctx.app, {
      title: "别番 01.mp4",
      durationMs: 40_000,
      ordinal: { number: 1, type: "episode", label: "第 1 话" },
      probe: true,
    });
    ctx.app.store.sqlite.prepare("UPDATE works SET title = ? WHERE id = ?").run("星辰 TV", ep1.workId);
    ctx.app.store.sqlite.prepare("UPDATE works SET title = ? WHERE id = ?").run("星辰 BD", ep1Sibling.workId);
    ctx.app.store.sqlite.prepare("UPDATE works SET title = ? WHERE id = ?").run("另一部番", otherAnime.workId);
    linkBangumi(ctx, ep1.workId, "bgm_9001");
    linkBangumi(ctx, ep1Sibling.workId, "bgm_9001");

    const projectId = ok<{ id: string }>(await run(ctx, "project.create", { name: "年度混剪" })).id;
    ok(await run(ctx, "project.addMaterial", { projectId, kind: "work", targetId: ep1.workId }));
    ok(await run(ctx, "project.addMaterial", { projectId, kind: "work", targetId: otherAnime.workId }));

    const cutMain = ok<{ cut: { id: string } }>(await run(ctx, "roughcut.create", { projectId, title: "主粗剪" })).cut;
    const cutSibling = ok<{ cut: { id: string } }>(await run(ctx, "roughcut.create", { projectId, title: "备选粗剪" })).cut;

    // Source 1: standalone clip on Bangumi sibling BDrip (verifies resolveWorkFamily expansion!)
    const savedClip = ok<{ clip: VideoClipView }>(await run(ctx, "clip.create", {
      resourceId: ep1Sibling.resourceId,
      inMs: 10_000,
      outMs: 22_000,
      title: "BD高燃变身",
      note: "无暗牧版本",
      tags: ["高燃", "作画"],
    })).clip;

    // Source 2: note_range (temporal range anchor)
    const noteRangeId = seedTemporalNote(ctx, {
      resourceId: ep1.resourceId,
      revisionId: ep1.revisionId,
      workId: ep1.workId,
      title: "打斗连段笔记",
      text: "这段打斗分镜极佳",
      startMs: 25_000,
      endMs: 36_000,
      tags: ["高燃"],
    });

    // Source 3: voice_segment (one via stored anchors_json, one via mapInterval fallback from capture_events!)
    const cap = ok<{ sessionId: string }>(await run(ctx, "capture.start", {
      mode: "toggle",
      resourceId: ep1.resourceId,
      resourceRevisionId: ep1.revisionId,
    }));
    ok(await run(ctx, "capture.stop", { sessionId: cap.sessionId }));
    ok(await run(ctx, "capture.tags", { sessionId: cap.sessionId, tags: ["吐槽"] }));
    const now = new Date().toISOString();
    ctx.app.store.sqlite.prepare(
      "INSERT INTO capture_events(session_id, offset_ms, reason, resource_id, resource_revision_id, payload_json, work_id) VALUES (?,?,?,?,?,?,?)",
    ).run(
      cap.sessionId, 0, "start", ep1.resourceId, ep1.revisionId,
      JSON.stringify({ locator: { kind: "temporal", startMs: 30_000 }, playing: true, playbackRate: 1 }),
      ep1.workId,
    );
    ctx.app.store.sqlite.prepare(
      `INSERT INTO transcript_segments(id, session_id, seq, chunk_key, start_ms, end_ms, text, state, precision, calibrated, anchors_json, attempts, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      "seg_voice_1", cap.sessionId, 0, "c0", 1_000, 6_000, "这里配乐突然切进来了", "done", "exact", 1, "[]", 1, now, now,
    );

    // Source 4: sibling_cut clip in cutSibling
    ok(await run(ctx, "roughcut.edit", {
      cutId: cutSibling.id,
      actions: [{ type: "add", resourceId: otherAnime.resourceId, inMs: 4_000, outMs: 14_000, label: "备选转场镜头" }],
    }));

    // Source 5: note_point (point timestamp -> [max(0, t-3000), min(dur, t+7000)])
    const notePointId = seedTemporalNote(ctx, {
      resourceId: ep1.resourceId,
      revisionId: ep1.revisionId,
      workId: ep1.workId,
      title: "片头彩蛋点",
      text: "第 1 秒有隐藏文字",
      startMs: 1_000,
      tags: ["细节"],
    });

    // Source 6: video screenshot near end of video (tests clamping at durationMs = 60_000)
    const shot = ok<{ screenshot: { id: string } }>(await run(ctx, "screenshot.save", {
      resourceId: ep1.resourceId,
      data: await png(),
      video: { positionMs: 56_000, subtitleText: "下集预告台词" },
      tags: ["高燃"],
    })).screenshot;

    // Fetch all candidates for cutMain.
    const allRes = ok<RoughcutCandidatesResult>(await run(ctx, "roughcut.candidates", { cutId: cutMain.id }));
    expect(allRes.cutId).toBe(cutMain.id);
    expect(allRes.projectId).toBe(projectId);
    expect(allRes.counts).toEqual({
      all: 9,
      clip: 1,
      note_range: 1,
      voice_segment: 1,
      sibling_cut: 1,
      note_point: 1,
      screenshot: 1,
      episode: 3, // ep1 + ep1Sibling (Bangumi family) + otherAnime
    });

    // Strict priority order: clip -> note_range -> voice_segment -> sibling_cut -> note_point -> screenshot -> episode.
    expect(allRes.items.map((item) => item.source)).toEqual([
      "clip",
      "note_range",
      "voice_segment",
      "sibling_cut",
      "note_point",
      "screenshot",
      "episode",
      "episode",
      "episode",
    ]);

    // Verify mapped timestamps & point windows.
    expect(allRes.items[0]).toMatchObject({
      source: "clip",
      sourceRecordId: savedClip.id,
      resourceId: ep1Sibling.resourceId,
      inMs: 10_000,
      outMs: 22_000,
      isPointDefault: false,
      alreadyInCut: false,
    });
    expect(allRes.items[1]).toMatchObject({
      source: "note_range",
      sourceRecordId: noteRangeId,
      inMs: 25_000,
      outMs: 36_000,
      isPointDefault: false,
    });
    // voice_segment mapped from capture_events (started at 30_000 playing 1x; segment 1_000..6_000 -> 31_000..36_000)
    expect(allRes.items[2]).toMatchObject({
      source: "voice_segment",
      sourceRecordId: "seg_voice_1",
      inMs: 31_000,
      outMs: 36_000,
      title: "这里配乐突然切进来了",
      tags: ["吐槽"],
      isPointDefault: false,
    });
    expect(allRes.items[3]).toMatchObject({
      source: "sibling_cut",
      resourceId: otherAnime.resourceId,
      inMs: 4_000,
      outMs: 14_000,
      title: "备选转场镜头",
      isPointDefault: false,
    });
    // note_point at 1_000ms -> [max(0, 1000-3000)=0, min(60000, 1000+7000)=8000]
    expect(allRes.items[4]).toMatchObject({
      source: "note_point",
      sourceRecordId: notePointId,
      inMs: 0,
      outMs: 8_000,
      isPointDefault: true,
    });
    // screenshot at 56_000ms on 60_000ms video -> [53_000, 60_000] (clamped at durationMs)
    expect(allRes.items[5]).toMatchObject({
      source: "screenshot",
      sourceRecordId: shot.id,
      inMs: 53_000,
      outMs: 60_000,
      isPointDefault: true,
    });

    // Adding the clip candidate to cutMain flips its `alreadyInCut` to true; undo flips it back to false.
    ok(await run(ctx, "roughcut.edit", {
      cutId: cutMain.id,
      actions: [{ type: "add", resourceId: savedClip.resourceId, inMs: savedClip.inMs, outMs: savedClip.outMs, label: savedClip.title }],
    }));
    const afterAdd = ok<RoughcutCandidatesResult>(await run(ctx, "roughcut.candidates", { cutId: cutMain.id, source: "clip" }));
    expect(afterAdd.items).toHaveLength(1);
    expect(afterAdd.items[0]?.alreadyInCut).toBe(true);
    expect(afterAdd.counts.all).toBe(9); // counts remain full distribution across sources

    ok(await run(ctx, "roughcut.undo", { cutId: cutMain.id }));
    const afterUndo = ok<RoughcutCandidatesResult>(await run(ctx, "roughcut.candidates", { cutId: cutMain.id, source: "clip" }));
    expect(afterUndo.items[0]?.alreadyInCut).toBe(false);

    // Tag filter ("高燃") keeps sibling availableTags and matches clip + note_range + screenshot.
    const byTag = ok<RoughcutCandidatesResult>(await run(ctx, "roughcut.candidates", { cutId: cutMain.id, tag: "高燃" }));
    expect(byTag.items.map((i) => i.source)).toEqual(["clip", "note_range", "screenshot"]);
    expect(byTag.availableTags.map((t) => t.tag)).toEqual(expect.arrayContaining(["高燃", "作画", "吐槽", "细节"]));

    // workId filter expands Bangumi sibling family (passing ep1.workId includes ep1Sibling's clip!).
    const byWork = ok<RoughcutCandidatesResult>(await run(ctx, "roughcut.candidates", { cutId: cutMain.id, workId: ep1.workId }));
    expect(byWork.items.some((i) => i.sourceRecordId === savedClip.id)).toBe(true);
    expect(byWork.items.some((i) => i.resourceId === otherAnime.resourceId)).toBe(false);

    // resourceId, q, and limit filters.
    const byRes = ok<RoughcutCandidatesResult>(await run(ctx, "roughcut.candidates", { cutId: cutMain.id, resourceId: otherAnime.resourceId }));
    expect(byRes.items.map((i) => i.source)).toEqual(["sibling_cut", "episode"]);

    const byQ = ok<RoughcutCandidatesResult>(await run(ctx, "roughcut.candidates", { cutId: cutMain.id, q: "配乐突然切进来" }));
    expect(byQ.items.map((i) => i.sourceRecordId)).toEqual(["seg_voice_1"]);

    const byLimit = ok<RoughcutCandidatesResult>(await run(ctx, "roughcut.candidates", { cutId: cutMain.id, limit: 2 }));
    expect(byLimit.items).toHaveLength(2);
    expect(byLimit.counts.all).toBe(9);
  });

  it("emits roughcut.changed notices on edit, undo, redo, rename, and proposal.editRoughcut apply, and enforces owner-only / module boundaries", async () => {
    const ctx = await startApp();
    apps.push(ctx);
    const notices: RoughcutChangedNotice[] = [];
    ctx.app.onNotice((notice) => {
      if (notice.topic === "roughcut.changed") {
        notices.push(notice.payload as unknown as RoughcutChangedNotice);
      }
    });

    const video = seedVideo(ctx.app, { title: "通知测试.mp4", durationMs: 60_000, probe: true });
    const projectId = ok<{ id: string }>(await run(ctx, "project.create", { name: "实时刷新项目" })).id;
    ok(await run(ctx, "project.addMaterial", { projectId, kind: "work", targetId: video.workId }));
    const cut = ok<{ cut: { id: string } }>(await run(ctx, "roughcut.create", { projectId, title: "初始粗剪" })).cut;

    // 1. Direct edit -> undo -> redo -> rename notices
    ok(await run(ctx, "roughcut.edit", {
      cutId: cut.id,
      actions: [{ type: "add", resourceId: video.resourceId, inMs: 1_000, outMs: 6_000, label: "第一段" }],
    }));
    ok(await run(ctx, "roughcut.undo", { cutId: cut.id }));
    ok(await run(ctx, "roughcut.redo", { cutId: cut.id }));
    ok(await run(ctx, "roughcut.rename", { cutId: cut.id, title: "重命名粗剪" }));

    expect(notices).toEqual([
      { cutId: cut.id, projectId, action: "edit" },
      { cutId: cut.id, projectId, action: "undo" },
      { cutId: cut.id, projectId, action: "redo" },
      { cutId: cut.id, projectId, action: "rename" },
    ]);

    // 2. proposal.editRoughcut apply emits a single `{ cutId, projectId, action: "proposal" }` notice.
    notices.length = 0;
    const session = ok<{ id: string }>(await run(ctx, "session.open", {
      kind: "project",
      targetId: projectId,
      contextId: projectId,
    }));
    const agent = { kind: "agent" as const, id: "agent:rc-prop" };
    const agentGrant = ctx.app.issueAgentGrant(ctx.grant, agent, {
      sessionId: session.id,
      runId: "run-rc-prop",
      readResourceIds: [video.resourceId],
      projectId,
    });
    const proposed = ok<{ proposalId: string }>(await run(ctx, "proposal.editRoughcut", {
      cutId: cut.id,
      label: "补入高潮段",
      actions: [{ type: "add", resourceId: video.resourceId, inMs: 12_000, outMs: 20_000, label: "高潮段" }],
    }, { grant: agentGrant.handle, actor: agent }));

    // Confirming the proposal emits `roughcut.changed` with `action: "proposal"`.
    ok(await run(ctx, "proposal.apply", { proposalId: proposed.proposalId }));
    expect(notices).toEqual([{ cutId: cut.id, projectId, action: "proposal" }]);

    // 3. roughcut.candidates is strictly owner-only (FORBIDDEN for Agent) and gated on manga.roughcut.
    const agentRes = await run(ctx, "roughcut.candidates", { cutId: cut.id }, { grant: agentGrant.handle, actor: agent });
    expect(agentRes.status).toBe("error");
    expect(agentRes.error?.code).toBe("FORBIDDEN");

    ok(await run(ctx, "settings.setModule", { featureId: "roughcut", enabled: false }));
    const offRes = await run(ctx, "roughcut.candidates", { cutId: cut.id });
    expect(offRes.status).toBe("error");
    expect(offRes.error?.code).toBe("CAPABILITY_UNAVAILABLE");
  });
});
