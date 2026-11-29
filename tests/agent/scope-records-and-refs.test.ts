import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startMockProvider } from "@manga/model-protocol";
import { startApp, waitForRun } from "../helpers/app.ts";
import { seedComic, seedVideo } from "../helpers/media-seed.ts";
import { testTempRoot } from "../helpers/global-temp.ts";

type AppCtx = Awaited<ReturnType<typeof startApp>>;
type Call = Awaited<ReturnType<AppCtx["app"]["call"]>>;

const apps: AppCtx[] = [];
const closers: Array<() => Promise<void>> = [];
const dirs: string[] = [];
let seq = 0;

// Valid 1x1 PNG base64 for screenshot tests.
const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function makeTempDir(tag: string): string {
  const dir = fs.mkdtempSync(path.join(testTempRoot(), `srr-${tag}-`));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (apps.length) apps.pop()!.app.close();
  while (closers.length) await closers.pop()!();
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function run(ctx: AppCtx, commandId: string, input: Record<string, unknown>, grantHandle = ctx.grant.handle): Promise<Call> {
  seq += 1;
  return ctx.app.call(ctx.actor, { commandId, idempotencyKey: `srr-${seq}`, input }, grantHandle);
}

function ok<T = Record<string, any>>(res: Call): T {
  expect(res.status, JSON.stringify(res)).toBe("ok");
  return res.value as T;
}

async function bootWithModel(options: { vision?: boolean } = {}) {
  const ctx = await startApp();
  apps.push(ctx);
  const server = await startMockProvider({ mode: "ok" });
  closers.push(server.close);
  const created = ok<{ id: string }>(await run(ctx, "connections.upsert", {
    label: options.vision ? "视觉模型" : "纯文本模型",
    protocol: "openai-chat-completions",
    baseUrl: server.url,
    modelId: options.vision ? "gpt-4o" : "deepseek-chat",
    purpose: "text",
    credentialHandle: ctx.app.stashSecret(`cred-${seq}`),
  }));
  if (options.vision !== undefined) {
    ctx.app.store.sqlite.prepare("UPDATE provider_connections SET verified_capabilities_json = ? WHERE id = ?")
      .run(JSON.stringify(options.vision ? ["vision"] : []), created.id);
  }
  return { ctx, server, connectionId: created.id };
}

function linkBangumi(ctx: AppCtx, workId: string, externalId: string) {
  ctx.app.store.sqlite.prepare(
    "INSERT INTO work_links(work_id, provider_id, external_id, snapshot_json, confirmed_at, namespace, link_state) VALUES (?,?,?,?,?,?,?)",
  ).run(workId, "bangumi", externalId, "{}", "2026-10-01T00:00:00.000Z", "bangumi:subject", "linked");
}

function seedMediaFile(dir: string, name: string): string {
  const filePath = path.join(dir, name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(`media-${name}`));
  return filePath;
}

async function sendAndWait(ctx: AppCtx, input: Record<string, unknown>) {
  const sent = ok<{ runId: string; sessionId: string }>(await run(ctx, "agent.send", input));
  await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, sent.runId);
  return sent;
}

describe("two-layer scope model, scope.records, @ refs & screenshots", () => {
  it("isolates scopes, preserves cross-episode & cross-Bangumi-version work continuity, and returns scope/refs/includeRecords in session.stream", async () => {
    const { ctx } = await bootWithModel();
    const mediaDir = makeTempDir("scopes");

    const ep1A = seedVideo(ctx.app, {
      title: "Show [A组] 01.mkv",
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "a/01.mkv"),
    });
    const ep1B = seedVideo(ctx.app, {
      title: "Show [B组] 01.mkv",
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "b/01.mkv"),
    });
    linkBangumi(ctx, ep1A.workId, "501234");
    linkBangumi(ctx, ep1B.workId, "501234");

    const project = ok<{ id: string }>(await run(ctx, "project.create", { name: "跨版本项目" }));

    // Reading current scope does not eagerly create any session
    expect(ok(await run(ctx, "conversation.current", { scope: { kind: "work", id: ep1A.workId } })).conversation).toBeNull();
    expect(ok(await run(ctx, "conversation.current", { scope: { kind: "project", id: project.id } })).conversation).toBeNull();
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_sessions").get()).toEqual({ n: 0 });

    // Start a conversation in Work A -> visible from Bangumi sibling Work B (same virtual work scope!)
    const workConv = ok<{ sessionId: string; kind: string }>(await run(ctx, "conversation.new", {
      scope: { kind: "work", id: ep1A.workId },
    }));
    expect(workConv.kind).toBe("work");
    const currentFromSibling = ok<{ conversation: { sessionId: string } | null }>(await run(ctx, "conversation.current", {
      scope: { kind: "work", id: ep1B.workId },
    })).conversation;
    expect(currentFromSibling?.sessionId).toBe(workConv.sessionId);

    // Distinct from global and project scopes
    expect(ok(await run(ctx, "conversation.current", { scope: { kind: "global" } })).conversation).toBeNull();
    expect(ok(await run(ctx, "conversation.current", { scope: { kind: "project", id: project.id } })).conversation).toBeNull();

    // Send a message, create a second work topic from sibling Work B, and check work history aggregates across family
    await sendAndWait(ctx, { sessionId: workConv.sessionId, text: "第一集伏笔讨论" });
    const workConv2 = ok<{ sessionId: string }>(await run(ctx, "conversation.new", {
      scope: { kind: "work", id: ep1B.workId },
    }));
    expect(workConv2.sessionId).not.toBe(workConv.sessionId);

    const workHistory = ok<{ current: string | null; items: Array<{ sessionId: string }> }>(await run(ctx, "conversation.history", {
      scope: { kind: "work", id: ep1A.workId },
    }));
    expect(workHistory.current).toBe(workConv2.sessionId);
    expect(workHistory.items.map((item) => item.sessionId)).toEqual([workConv.sessionId]);

    // Resume first work conversation from history
    ok(await run(ctx, "conversation.resume", { sessionId: workConv.sessionId }));
    expect(ok(await run(ctx, "conversation.current", { scope: { kind: "work", id: ep1B.workId } })).conversation?.sessionId).toBe(workConv.sessionId);

    // session.stream exposes scope & refs and honors includeRecords: false
    ok(await run(ctx, "notes.create", {
      title: "第一集笔记",
      text: "时间点记录",
      resourceId: ep1A.resourceId,
      resourceRevisionId: ep1A.revisionId,
      locator: { kind: "temporal", startMs: 12_000 },
    }));
    const withRecords = ok<{ scope: { kind: string; id: string }; refs: unknown[]; items: Array<{ kind: string }> }>(
      await run(ctx, "session.stream", { sessionId: workConv.sessionId, includeRecords: true }),
    );
    expect(withRecords.scope).toEqual({ kind: "work", id: ep1A.workId });
    expect(withRecords.refs).toEqual([]);
    expect(withRecords.items.some((item) => item.kind === "note")).toBe(true);

    const chatOnly = ok<{ items: Array<{ kind: string }> }>(
      await run(ctx, "session.stream", { sessionId: workConv.sessionId, includeRecords: false }),
    );
    expect(chatOnly.items.some((item) => item.kind === "note")).toBe(false);
    expect(chatOnly.items.some((item) => item.kind === "user" || item.kind === "assistant")).toBe(true);
  });

  it("aggregates notes, recordings, and screenshots in scope.records with logical unit filtering across fansub swaps and Bangumi siblings", async () => {
    const { ctx } = await bootWithModel();
    const mediaDir = makeTempDir("records");

    const ep1FansubA = seedVideo(ctx.app, {
      title: "Anime [FansubA] 01.mkv",
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "fa/01.mkv"),
    });
    const ep1FansubB = seedVideo(ctx.app, {
      title: "Anime [FansubB] 01.mkv",
      workId: ep1FansubA.workId,
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "fb/01.mkv"),
    });
    const ep2SameWork = seedVideo(ctx.app, {
      title: "Anime [FansubA] 02.mkv",
      workId: ep1FansubA.workId,
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 2, label: "第 2 集" },
      file: seedMediaFile(mediaDir, "fa/02.mkv"),
    });
    const ep1Sibling = seedVideo(ctx.app, {
      title: "Anime [BDrip] 01.mkv",
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "bd/01.mkv"),
    });
    linkBangumi(ctx, ep1FansubA.workId, "602345");
    linkBangumi(ctx, ep1Sibling.workId, "602345");

    // Seed note, recording, screenshot on FansubA Ep 01, plus a note on Ep 02
    const noteEp1 = ok<{ objectId: string }>(await run(ctx, "notes.create", {
      title: "Ep1 演出分析",
      text: "开场长镜头很惊艳",
      resourceId: ep1FansubA.resourceId,
      resourceRevisionId: ep1FansubA.revisionId,
      locator: { kind: "temporal", startMs: 30_000 },
    }));
    const noteEp2 = ok<{ objectId: string }>(await run(ctx, "notes.create", {
      title: "Ep2 伏笔",
      text: "第二集的反转",
      resourceId: ep2SameWork.resourceId,
      resourceRevisionId: ep2SameWork.revisionId,
      locator: { kind: "temporal", startMs: 60_000 },
    }));
    const capEp1 = ok<{ sessionId: string }>(await run(ctx, "capture.start", {
      mode: "hold",
      resourceId: ep1FansubA.resourceId,
      resourceRevisionId: ep1FansubA.revisionId,
      locator: { kind: "temporal", startMs: 45_000 },
    }));
    const shotEp1 = ctx.app.screenshots.save({
      resourceId: ep1FansubA.resourceId,
      resourceRevisionId: ep1FansubA.revisionId,
      video: { positionMs: 50_000, subtitleText: "台词字幕" },
      data: PNG_1X1,
    });

    // 1. All records in virtual work family (queried from Bangumi sibling!)
    const allWork = ok<{ items: Array<{ kind: string; id: string }>; counts: { all: number; note: number; recording: number; screenshot: number } }>(
      await run(ctx, "scope.records", {
        scope: { kind: "work", id: ep1Sibling.workId },
        filter: { mode: "all" },
      }),
    );
    expect(allWork.counts).toEqual({ all: 4, note: 2, recording: 1, screenshot: 1 });
    expect(new Set(allWork.items.map((item) => item.id))).toEqual(new Set([noteEp1.objectId, noteEp2.objectId, capEp1.sessionId, shotEp1.id]));

    // 2. Unit filter keyed by FansubB Ep 01 (same folder swap) STILL returns FansubA Ep 01 records, excluding Ep 02!
    const unitSameFolder = ok<{ items: Array<{ kind: string; id: string }>; counts: { all: number; note: number; recording: number; screenshot: number } }>(
      await run(ctx, "scope.records", {
        scope: { kind: "work", id: ep1FansubA.workId },
        filter: { mode: "unit", resourceId: ep1FansubB.resourceId },
      }),
    );
    expect(unitSameFolder.counts).toEqual({ all: 3, note: 1, recording: 1, screenshot: 1 });
    expect(new Set(unitSameFolder.items.map((item) => item.id))).toEqual(new Set([noteEp1.objectId, capEp1.sessionId, shotEp1.id]));

    // 3. Unit filter keyed by Bangumi sibling BDrip Ep 01 ALSO matches FansubA Ep 01 records!
    const unitSibling = ok<{ items: Array<{ id: string }> }>(
      await run(ctx, "scope.records", {
        scope: { kind: "work", id: ep1Sibling.workId },
        filter: { mode: "unit", resourceId: ep1Sibling.resourceId },
      }),
    );
    expect(new Set(unitSibling.items.map((item) => item.id))).toEqual(new Set([noteEp1.objectId, capEp1.sessionId, shotEp1.id]));

    // 4. Type filter narrows strictly to screenshots while counts still show total distribution
    const shotsOnly = ok<{ items: Array<{ kind: string; id: string }>; counts: { all: number; screenshot: number } }>(
      await run(ctx, "scope.records", {
        scope: { kind: "work", id: ep1Sibling.workId },
        filter: { mode: "unit", resourceId: ep1Sibling.resourceId, type: "screenshot" },
      }),
    );
    expect(shotsOnly.items.map((item) => item.id)).toEqual([shotEp1.id]);
    expect(shotsOnly.counts.screenshot).toBe(1);

    // 5. scope.mentionCandidates ranks in-scope assets first and searches across projects
    const otherPrj = ok<{ id: string }>(await run(ctx, "project.create", { name: "外部项目" }));
    const createdExtDraft = ok<{ draft?: { id: string }; id?: string }>(await run(ctx, "draft.create", { projectId: otherPrj.id, title: "外部脚本大纲" }));
    const extDraftId = createdExtDraft.draft?.id ?? createdExtDraft.id!;
    const candidates = ok<{ items: Array<{ kind: string; targetId: string; inScope: boolean }> }>(
      await run(ctx, "scope.mentionCandidates", {
        scope: { kind: "work", id: ep1FansubA.workId },
        q: "外部脚本",
      }),
    );
    expect(candidates.items.some((item) => item.kind === "draft" && item.targetId === extDraftId && item.inScope === false)).toBe(true);
  });

  it("supports @ cross-project read-only refs & virtual unit refs while enforcing anti-spoiler and locking write/proposal scope strictly to session.project_id", async () => {
    const { ctx } = await bootWithModel();
    const mediaDir = makeTempDir("refs");

    // Work A (Fansub A Ep 01 removed -> Fansub B Ep 01 active)
    const ep1Old = seedVideo(ctx.app, {
      title: "RefShow [Old] 01.mkv",
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "ref/old-01.mkv"),
    });
    const ep1New = seedVideo(ctx.app, {
      title: "RefShow [New] 01.mkv",
      workId: ep1Old.workId,
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "ref/new-01.mkv"),
    });
    ctx.app.store.sqlite.prepare("UPDATE file_locations SET available = 0 WHERE resource_revision_id = ?").run(ep1Old.revisionId);

    // Project B owns a draft and a note
    const prjA = ok<{ id: string }>(await run(ctx, "project.create", { name: "项目甲" }));
    const prjB = ok<{ id: string }>(await run(ctx, "project.create", { name: "项目乙" }));
    const createdDraftB = ok<{ draft?: { id: string }; id?: string }>(await run(ctx, "draft.create", {
      projectId: prjB.id,
      title: "乙项目文稿",
      text: "这是项目乙的参考设定文本",
    }));
    const draftBId = createdDraftB.draft?.id ?? createdDraftB.id!;
    const noteB = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "乙项目笔记", text: "乙的秘密线索" }));

    // Session in Project A attaches @ refs: unit(ep1Old -> resolves to ep1New!), noteB, draftB (cross-project!)
    const convA = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "project", id: prjA.id } }));
    const setRefsRes = ok<{ refs: Array<{ kind: string; targetId: string; unitKind: string | null }> }>(await run(ctx, "conversation.setRefs", {
      sessionId: convA.sessionId,
      refs: [
        { kind: "unit", targetId: ep1Old.resourceId, workId: ep1Old.workId, unitKind: "ordinal", ordinalType: "episode", ordinalNumber: 1, ordinalLabel: "第 1 集" },
        { kind: "note", targetId: noteB.objectId },
        { kind: "draft", targetId: draftBId },
      ],
    }));
    expect(setRefsRes.refs).toHaveLength(3);

    const runA = await sendAndWait(ctx, { sessionId: convA.sessionId, text: "结合参考资料总结" });
    const runRowA = ctx.app.store.sqlite.prepare("SELECT snapshot_json FROM agent_runs WHERE id = ?").get(runA.runId) as { snapshot_json: string };
    const snapA = JSON.parse(runRowA.snapshot_json) as {
      materials: Array<{ resourceId: string }>;
      notes: Array<{ objectId: string }>;
      refCreativeExcerpts?: Array<{ kind: string; id: string; text: string }>;
    };
    // unit ref resolved via virtual-entry to ep1New!
    expect(snapA.materials.map((m) => m.resourceId)).toContain(ep1New.resourceId);
    // cross-project note & draft are read-only in snapshot
    expect(snapA.notes.map((n) => n.objectId)).toContain(noteB.objectId);
    expect(snapA.refCreativeExcerpts?.some((r) => r.kind === "draft" && r.id === draftBId && r.text.includes("参考设定文本"))).toBe(true);

    // Verify Agent grant for Project A CANNOT propose a mutation targeting Project B's draft!
    const agentGrantA = ctx.app.issueAgentGrant(ctx.grant, { kind: "agent", id: `agent:${runA.runId}` }, {
      sessionId: convA.sessionId,
      runId: runA.runId,
      readResourceIds: [ep1New.resourceId],
      projectId: prjA.id,
    });
    const crossWrite = await run(ctx, "proposal.rename", {
      kind: "draft",
      targetId: draftBId,
      title: "越权篡改项目乙",
    }, agentGrantA.handle);
    expect(crossWrite.status).toBe("error");
    expect(["FORBIDDEN", "SCOPE_DENIED", "NOT_FOUND"]).toContain(crossWrite.error?.code);

    // Implicit work scope NEVER gets project write/proposal commands even when referencing a project's draft!
    const workConv = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: ep1Old.workId } }));
    ok(await run(ctx, "conversation.setRefs", {
      sessionId: workConv.sessionId,
      refs: [{ kind: "draft", targetId: draftBId }],
    }));
    const workRun = await sendAndWait(ctx, { sessionId: workConv.sessionId, text: "只读看看项目乙的文稿" });
    const workSnap = JSON.parse(
      (ctx.app.store.sqlite.prepare("SELECT snapshot_json FROM agent_runs WHERE id = ?").get(workRun.runId) as { snapshot_json: string }).snapshot_json,
    ) as { refCreativeExcerpts?: Array<{ kind: string; id: string }> };
    expect(workSnap.refCreativeExcerpts?.some((r) => r.kind === "draft" && r.id === draftBId)).toBe(true);

    const agentGrantWork = ctx.app.issueAgentGrant(ctx.grant, { kind: "agent", id: `agent:${workRun.runId}` }, {
      sessionId: workConv.sessionId,
      runId: workRun.runId,
      readResourceIds: [ep1New.resourceId],
      projectId: null,
    });
    const workWriteAttempt = await run(ctx, "proposal.rename", {
      kind: "draft",
      targetId: draftBId,
      title: "隐式 scope 禁止提案",
    }, agentGrantWork.handle);
    expect(workWriteAttempt.status).toBe("error");
    expect(["FORBIDDEN", "SCOPE_DENIED"]).toContain(workWriteAttempt.error?.code);

    // Agent is DENIED all 4 new owner-only commands!
    for (const [cmd, input] of [
      ["conversation.setRefs", { sessionId: convA.sessionId, refs: [] }],
      ["scope.records", { scope: { kind: "work", id: ep1Old.workId } }],
      ["scope.mentionCandidates", { scope: { kind: "work", id: ep1Old.workId } }],
      ["library.resolveTarget", { resourceId: ep1Old.resourceId }],
    ] as const) {
      const denied = await run(ctx, cmd, input as Record<string, unknown>, agentGrantA.handle);
      expect(denied.status, cmd).toBe("error");
      expect(["FORBIDDEN", "SCOPE_DENIED"], cmd).toContain(denied.error?.code);
    }

    // Virtual-work project scope covers Bangumi sibling versions
    const sibB = seedVideo(ctx.app, { title: "RefShow [BD] 01.mkv", durationMs: 1_440_000, ordinal: { type: "episode", number: 1, label: "第 1 集" } });
    linkBangumi(ctx, ep1Old.workId, "883322");
    linkBangumi(ctx, sibB.workId, "883322");
    ok(await run(ctx, "project.addMaterial", { projectId: prjA.id, kind: "work", targetId: ep1Old.workId }));
    expect(new Set(ctx.app.projects.scopeResourceIds(prjA.id))).toEqual(new Set([ep1Old.resourceId, ep1New.resourceId, sibB.resourceId]));
  });

  it("moves any topic conversation across scopes and atomically marks pending agent_proposals as stale when leaving a project", async () => {
    const { ctx } = await bootWithModel();
    const vid = seedVideo(ctx.app, { title: "MoveTest 01.mkv", ordinal: { type: "episode", number: 1, label: "第 1 集" } });
    const prjA = ok<{ id: string }>(await run(ctx, "project.create", { name: "来源项目" }));
    const prjB = ok<{ id: string }>(await run(ctx, "project.create", { name: "目标项目" }));

    // 1. Move work topic -> project A
    const workConv = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: vid.workId } }));
    await sendAndWait(ctx, { sessionId: workConv.sessionId, text: "先聊作品" });
    ok(await run(ctx, "conversation.move", { sessionId: workConv.sessionId, scope: { kind: "project", id: prjA.id } }));
    expect(ok(await run(ctx, "conversation.current", { scope: { kind: "project", id: prjA.id } })).conversation?.sessionId).toBe(workConv.sessionId);

    // Seed a pending agent_proposal tied to this session in project A
    const createdDraftA = ok<{ draft?: { id: string }; id?: string }>(await run(ctx, "draft.create", { projectId: prjA.id, title: "旧提案文稿" }));
    const draftAId = createdDraftA.draft?.id ?? createdDraftA.id!;
    const propId = "prop_move_stale_1";
    const now = new Date().toISOString();
    ctx.app.store.sqlite.prepare(
      `INSERT INTO agent_proposals(id, session_id, run_id, project_id, kind, command_id, input_json, preview_json, target_json, reason, status, created_at)
       VALUES (?, ?, 'run_prop_1', ?, 'rename', 'draft.rename', ?, '{}', ?, '测试提案', 'pending', ?)`,
    ).run(
      propId,
      workConv.sessionId,
      prjA.id,
      JSON.stringify({ draftId: draftAId, title: "改名后" }),
      JSON.stringify({ kind: "draft", targetId: draftAId, title: "旧提案文稿", revision: "1" }),
      now,
    );

    // 2. Move project A -> project B: old pending proposal MUST become 'stale' atomically!
    ok(await run(ctx, "conversation.move", { sessionId: workConv.sessionId, scope: { kind: "project", id: prjB.id } }));
    const propRow = ctx.app.store.sqlite.prepare("SELECT status FROM agent_proposals WHERE id = ?").get(propId) as { status: string };
    expect(propRow.status).toBe("stale");

    // Applying a stale proposal must be refused
    const applyRes = await run(ctx, "proposal.apply", { proposalId: propId });
    expect(applyRes.status).toBe("error");

    // 3. Move project B -> global
    ok(await run(ctx, "conversation.move", { sessionId: workConv.sessionId, scope: { kind: "global" } }));
    const finalRow = ctx.app.store.sqlite.prepare("SELECT kind, target_id, project_id FROM agent_sessions WHERE id = ?").get(workConv.sessionId);
    expect(finalRow).toEqual({ kind: "shared", target_id: null, project_id: null });
  });

  it("freezes screenshotIds for vision models, degrades gracefully to text metadata for text-only models, enforces 4-image cap and spoiler guard", async () => {
    // Part A: Text-only model degrades gracefully to screenshotTexts + delivery[no-vision]
    const textEnv = await bootWithModel({ vision: false });
    const comic = seedComic(textEnv.ctx.app, { title: "截图漫画", pageCount: 5 });
    const shot1 = textEnv.ctx.app.screenshots.save({
      resourceId: comic.resourceId,
      resourceRevisionId: comic.revisionId,
      comic: { pageId: comic.pageIds[0]!, pageIndex: 0, pageLabel: "P1" },
      data: PNG_1X1,
    });
    const shotUnread = textEnv.ctx.app.screenshots.save({
      resourceId: comic.resourceId,
      resourceRevisionId: comic.revisionId,
      comic: { pageId: comic.pageIds[4]!, pageIndex: 4, pageLabel: "P5" },
      data: PNG_1X1,
    });
    // Record progress up to page 0 so P1 is visible, P5 is unread!
    ok(await run(textEnv.ctx, "progress.setPage", {
      contextId: null,
      resourceId: comic.resourceId,
      resourceRevisionId: comic.revisionId,
      pageId: comic.pageIds[0]!,
      consumed: true,
    }));
    ok(await run(textEnv.ctx, "settings.setShell", { spoilerGuard: true }));

    const textConv = ok<{ sessionId: string }>(await run(textEnv.ctx, "conversation.new", { scope: { kind: "work", id: comic.workId } }));

    // Anti-spoiler blocks unread P5 screenshot with SCOPE_DENIED
    const blocked = await run(textEnv.ctx, "agent.send", {
      sessionId: textConv.sessionId,
      text: "剧透页写了什么",
      screenshotIds: [shotUnread.id],
    });
    expect(blocked.status).toBe("error");
    expect(blocked.error?.code).toBe("SCOPE_DENIED");

    // Readable P1 screenshot on text-only model succeeds with graceful text fallback!
    const textRun = await sendAndWait(textEnv.ctx, {
      sessionId: textConv.sessionId,
      text: "这张截图讲了什么",
      screenshotIds: [shot1.id],
    });
    const textSnap = JSON.parse(
      (textEnv.ctx.app.store.sqlite.prepare("SELECT snapshot_json FROM agent_runs WHERE id = ?").get(textRun.runId) as { snapshot_json: string }).snapshot_json,
    ) as { media?: { screenshotTexts?: Array<{ screenshotId: string }>; images?: unknown[]; delivery?: Array<{ kind: string; reason: string }> } };
    expect(textSnap.media?.images).toBeUndefined();
    expect(textSnap.media?.screenshotTexts?.map((s) => s.screenshotId)).toEqual([shot1.id]);
    expect(textSnap.media?.delivery).toContainEqual({ kind: "text", reason: "no-vision" });

    // Shared 4-image cap rejects > 4 screenshots via schema or budget check
    const tooMany = await run(textEnv.ctx, "agent.send", {
      sessionId: textConv.sessionId,
      text: "五张截图",
      screenshotIds: [shot1.id, "s2", "s3", "s4", "s5"],
    });
    expect(tooMany.status).toBe("error");
    expect(["VALIDATION_ERROR", "BUDGET_EXCEEDED"]).toContain(tooMany.error?.code);

    // Part B: Vision-capable model freezes screenshot into agent_media & media.images
    const visEnv = await bootWithModel({ vision: true });
    const visComic = seedComic(visEnv.ctx.app, { title: "视觉截图漫画", pageCount: 3 });
    const visShot = visEnv.ctx.app.screenshots.save({
      resourceId: visComic.resourceId,
      resourceRevisionId: visComic.revisionId,
      comic: { pageId: visComic.pageIds[0]!, pageIndex: 0, pageLabel: "P1" },
      data: PNG_1X1,
    });
    const visConv = ok<{ sessionId: string }>(await run(visEnv.ctx, "conversation.new", { scope: { kind: "work", id: visComic.workId } }));
    const visRun = await sendAndWait(visEnv.ctx, {
      sessionId: visConv.sessionId,
      text: "看图说话",
      screenshotIds: [visShot.id],
    });
    const visSnap = JSON.parse(
      (visEnv.ctx.app.store.sqlite.prepare("SELECT snapshot_json FROM agent_runs WHERE id = ?").get(visRun.runId) as { snapshot_json: string }).snapshot_json,
    ) as { media?: { images?: Array<{ id: string; origin: { kind: string; screenshotId?: string } }> } };
    expect(visSnap.media?.images?.length).toBe(1);
    expect(visSnap.media?.images?.[0]?.origin).toMatchObject({ kind: "screenshot", screenshotId: visShot.id });
    const mediaRows = visEnv.ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_run_media WHERE run_id = ?").get(visRun.runId);
    expect(mediaRows).toEqual({ n: 1 });
  });
});
