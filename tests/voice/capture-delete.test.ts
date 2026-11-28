import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_COMMANDS, AGENT_OPT_IN_COMMANDS, OWNER_COMMANDS } from "@manga/app-core";
import { AGENT_PROJECT_COMMANDS } from "../../packages/app-core/src/creative/agent-access.ts";
import { startApp } from "../helpers/app.ts";
import { EnergyVad, FakeAsr, FakeLlm, join, quiet, samplesFor, seedResource, textLocator, tone, toBase64 } from "../helpers/voice.ts";

type App = Awaited<ReturnType<typeof startApp>>;
type Call = Awaited<ReturnType<App["app"]["call"]>>;
let counter = 0;
const apps: App[] = [];

async function boot() {
  const asr = new FakeAsr();
  const llm = new FakeLlm();
  const notices: Array<{ topic: string; payload: Record<string, unknown> }> = [];
  const ctx = await startApp({
    options: {
      vad: new EnergyVad(),
      asr,
      llm,
      voiceRetryBaseMs: 0,
    },
  });
  ctx.app.onNotice((notice) => { notices.push({ topic: notice.topic, payload: notice.payload }); });
  apps.push(ctx);
  return { ...ctx, asr, llm, notices };
}

afterEach(() => {
  while (apps.length) apps.pop()!.app.close();
});

async function run(ctx: App, commandId: string, input: Record<string, unknown>, key?: string): Promise<Call> {
  counter += 1;
  return ctx.app.call(ctx.actor, { commandId, idempotencyKey: key ?? `vdel-${counter}`, input }, ctx.grant.handle);
}

function ok<T = Record<string, any>>(result: Call): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  return result.value as T;
}

async function settle(ctx: App, sessionId: string, stage: string | string[]): Promise<Record<string, any>> {
  const wanted = Array.isArray(stage) ? stage : [stage];
  for (let i = 0; i < 400; i += 1) {
    await ctx.app.media.jobs.idle();
    const status = ok(await run(ctx, "capture.status", { sessionId })).session;
    if (wanted.includes(status.stage) && !ctx.app.voice.pipeline.busy(sessionId)) return status;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`recording never reached ${wanted.join("/")}`);
}

const twoSentences = () => join(quiet(1000), tone(2000), quiet(3000), tone(2000), quiet(2000));

async function record(ctx: App, input: Record<string, unknown>, pcm = twoSentences()) {
  const started = ok(await run(ctx, "capture.start", { mode: "toggle", retention: "discard", ...input }));
  const sessionId = started.sessionId as string;
  const size = samplesFor(500);
  let seq = 0;
  for (let at = 0; at < pcm.length; at += size) {
    ok(await run(ctx, "capture.append", { sessionId, seq, data: toBase64(pcm.subarray(at, Math.min(pcm.length, at + size))) }, `cap:${sessionId}:a:${seq}`));
    seq += 1;
  }
  const stopped = ok(await run(ctx, "capture.stop", { sessionId, durationMs: pcm.length / 16 }));
  return { sessionId, started, stopped };
}

/** Attaches a synthetic retained audio file inside the work's recording folder (works without FFmpeg). */
function seedRetainedWorkAudio(ctx: App, sessionId: string, resourceId: string, workId: string | null): { fileId: string; filePath: string } {
  const put = ctx.app.voice.files.put(
    { workId, resourceId },
    { kind: "recording", fileName: `测试录音-${sessionId}.webm`, bytes: Buffer.from("synthetic-opus-bytes"), resourceId, refKind: "capture", refId: sessionId },
  );
  ctx.app.voice.patch(sessionId, { retention: "keep", audio_state: "retained", audio_file_id: put.fileId, opus_name: null });
  return { fileId: put.fileId, filePath: put.path };
}

describe("capture.delete and capture.retain", () => {
  it("keeps capture.delete strictly in OWNER_COMMANDS and blocks Agent calls", async () => {
    expect(OWNER_COMMANDS).toContain("capture.delete");
    expect(AGENT_COMMANDS).not.toContain("capture.delete");
    expect(AGENT_OPT_IN_COMMANDS).not.toContain("capture.delete");
    expect(AGENT_PROJECT_COMMANDS).not.toContain("capture.delete");

    const ctx = await boot();
    const r = seedResource(ctx.app.store, { title: "权限测试" });
    const { sessionId } = await record(ctx, { resourceId: r.resourceId, resourceRevisionId: r.revisionId, locator: textLocator(0) });
    await settle(ctx, sessionId, "done");

    const agent = { kind: "agent" as const, id: "agent:delete-probe" };
    const grant = ctx.app.issueAgentGrant(ctx.grant, agent, { sessionId: "ses_probe", runId: "run_probe", readResourceIds: [r.resourceId] });
    const denied = await ctx.app.call(agent, { commandId: "capture.delete", idempotencyKey: "agent-del-1", input: { sessionId } }, grant.handle);
    expect(denied.status).toBe("error");
    expect(denied.error?.code).toBe("FORBIDDEN");
    // Session must remain intact after forbidden agent call.
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM capture_sessions WHERE id = ?").get(sessionId)).toEqual({ n: 1 });
  });

  it("refuses to delete an actively recording session and rejects non-existent sessions", async () => {
    const ctx = await boot();
    const missing = await run(ctx, "capture.delete", { sessionId: "cap_does_not_exist" });
    expect(missing.status).toBe("error");
    expect(missing.error?.code).toBe("NOT_FOUND");

    const started = ok(await run(ctx, "capture.start", { mode: "toggle", retention: "discard" }));
    const activeId = started.sessionId as string;
    const stagingFile = ctx.app.voice.stagingPath(ctx.app.voice.row(activeId))!;
    expect(fs.existsSync(stagingFile)).toBe(true);

    const refused = await run(ctx, "capture.delete", { sessionId: activeId });
    expect(refused.status).toBe("error");
    expect(refused.error?.code).toBe("VALIDATION_ERROR");
    expect(refused.error?.details).toMatchObject({ reason: "recording" });
    expect(fs.existsSync(stagingFile)).toBe(true);
    expect(ctx.app.voice.activeId).toBe(activeId);

    // Also refuses a session whose persisted stage is "starting".
    const now = new Date().toISOString();
    ctx.app.store.sqlite.prepare(
      "INSERT INTO capture_sessions(id, clock_json, status, created_at, retention, audio_state, stage, duration_ms, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
    ).run("cap_starting", "{}", "starting", now, "keep", "staged", "starting", 0, now);
    const startingRefused = await run(ctx, "capture.delete", { sessionId: "cap_starting" });
    expect(startingRefused.status).toBe("error");
    expect(startingRefused.error?.code).toBe("VALIDATION_ERROR");

    ok(await run(ctx, "capture.stop", { sessionId: activeId }));
  });

  it("atomically removes audio files, DB tables, project material links, semantic chunks, emits capture.changed, logs operation, and preserves accepted notes", async () => {
    const ctx = await boot();
    const r = seedResource(ctx.app.store, { title: "完整删除测试" });
    const { sessionId } = await record(ctx, { resourceId: r.resourceId, resourceRevisionId: r.revisionId, locator: textLocator(0) });
    await settle(ctx, sessionId, "done");

    const { fileId, filePath } = seedRetainedWorkAudio(ctx, sessionId, r.resourceId, r.workId);
    expect(fs.existsSync(filePath)).toBe(true);

    // Create a draft and accept it into a standalone note so we verify the standalone note survives.
    ok(await run(ctx, "capture.organize", { sessionId }));
    await ctx.app.media.jobs.idle();
    const draft = ok(await run(ctx, "capture.review", { sessionId })).drafts[0];
    const accepted = ok(await run(ctx, "capture.acceptDraft", { draftId: draft.id, title: "保留的独立笔记" }));

    // Link recording to a project, exclusion, snapshot, and semantic chunk.
    const proj = ok(await run(ctx, "project.create", { name: "删除验证项目" }));
    const projectId = (proj.project?.id ?? proj.id) as string;
    const now = new Date().toISOString();
    ctx.app.store.sqlite.prepare(
      "INSERT INTO project_materials(id, project_id, kind, target_id, label, sort_order, added_at, origin) VALUES (?,?,?,?,?,?,?,?)",
    ).run("pm_rec_1", projectId, "recording", sessionId, "录音", 0, now, "manual");
    ctx.app.store.sqlite.prepare(
      "INSERT INTO project_material_exclusions(project_id, kind, target_id, removed_at) VALUES (?,?,?,?)",
    ).run(projectId, "recording", sessionId, now);
    ctx.app.store.sqlite.prepare(
      "INSERT INTO project_snapshots(id, project_id, kind, target_id, label, snapshot_json, taken_at) VALUES (?,?,?,?,?,?,?)",
    ).run("ps_rec_1", projectId, "recording", sessionId, "录音", "{}", now);

    const segRow = ctx.app.store.sqlite.prepare("SELECT id FROM transcript_segments WHERE session_id = ? LIMIT 1").get(sessionId) as { id: string };
    ctx.app.store.sqlite.prepare(
      "INSERT INTO index_versions(id, connection_id, model, dim, segmentation, engine, status, created_at, updated_at) VALUES (1, 'conn_1', 'emb', 3, 'v1', 'blob', 'active', ?, ?)",
    ).run(now, now);
    ctx.app.store.sqlite.prepare(
      "INSERT INTO semantic_chunks(version_id, source_kind, source_id, seq, source_hash, start_cp, end_cp, vector) VALUES (1, 'recording', ?, 0, 'h1', 0, 10, NULL)",
    ).run(segRow.id);

    ctx.notices.length = 0;
    const result = ok(await run(ctx, "capture.delete", { sessionId }));
    expect(result).toEqual({ deleted: true, sessionId });

    // File on disk & work_files record are gone.
    expect(fs.existsSync(filePath)).toBe(false);
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM work_files WHERE id = ? OR (ref_kind = 'capture' AND ref_id = ?)").get(fileId, sessionId)).toEqual({ n: 0 });

    // All recording-related tables are cleanly empty for this session.
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM capture_sessions WHERE id = ?").get(sessionId)).toEqual({ n: 0 });
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM capture_events WHERE session_id = ?").get(sessionId)).toEqual({ n: 0 });
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM transcript_segments WHERE session_id = ?").get(sessionId)).toEqual({ n: 0 });
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM capture_drafts WHERE session_id = ?").get(sessionId)).toEqual({ n: 0 });
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM project_materials WHERE kind = 'recording' AND target_id = ?").get(sessionId)).toEqual({ n: 0 });
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM project_material_exclusions WHERE kind = 'recording' AND target_id = ?").get(sessionId)).toEqual({ n: 0 });
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM project_snapshots WHERE kind = 'recording' AND target_id = ?").get(sessionId)).toEqual({ n: 0 });
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM semantic_chunks WHERE source_kind = 'recording' AND source_id = ?").get(segRow.id)).toEqual({ n: 0 });

    // Previously accepted standalone note stays intact.
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM content_objects WHERE id = ? AND deleted_at IS NULL").get(accepted.objectId)).toEqual({ n: 1 });

    // `capture.changed` notice emitted with deleted flag.
    expect(ctx.notices).toContainEqual({ topic: "capture.changed", payload: { sessionId, deleted: true } });

    // Operation log recorded the deletion under recording category.
    const log = ok(await run(ctx, "log.query", { category: "recording", limit: 20 })).entries as Array<{ action: string; objectKind: string; objectId: string; summaryKey: string; outcome: string }>;
    expect(log.some((entry) => entry.action === "capture.delete" && entry.objectKind === "recording" && entry.objectId === sessionId && entry.summaryKey === "log.capture.delete" && entry.outcome === "ok")).toBe(true);
  });

  it("cancels in-flight transcription and organizing cleanly when deleting", async () => {
    const ctx = await boot();
    const r = seedResource(ctx.app.store, { title: "中断测试" });

    // 1. Block ASR mid-transcription and delete.
    let releaseAsr!: () => void;
    const asrStarted = Promise.withResolvers<void>();
    const originalTranscribe = ctx.asr.transcribe.bind(ctx.asr);
    ctx.asr.transcribe = async (connection, request) => {
      asrStarted.resolve();
      await new Promise<void>((resolve) => {
        releaseAsr = resolve;
        request.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return originalTranscribe(connection, request);
    };

    const { sessionId: transId } = await record(ctx, { resourceId: r.resourceId, resourceRevisionId: r.revisionId, locator: textLocator(0) });
    await asrStarted.promise;
    expect(ctx.app.voice.pipeline.busy(transId)).toBe(true);

    const delTrans = ok(await run(ctx, "capture.delete", { sessionId: transId }));
    expect(delTrans).toEqual({ deleted: true, sessionId: transId });
    releaseAsr();
    await ctx.app.media.jobs.idle();
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM capture_sessions WHERE id = ?").get(transId)).toEqual({ n: 0 });
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM transcript_segments WHERE session_id = ?").get(transId)).toEqual({ n: 0 });

    // 2. Block LLM mid-organize and delete.
    ctx.asr.transcribe = originalTranscribe;
    const { sessionId: orgId } = await record(ctx, { resourceId: r.resourceId, resourceRevisionId: r.revisionId, locator: textLocator(0) });
    await settle(ctx, orgId, "done");
    let releaseLlm!: () => void;
    ctx.llm.blockOn = new Promise<void>((resolve) => { releaseLlm = resolve; });
    ok(await run(ctx, "capture.organize", { sessionId: orgId }));
    const delOrg = ok(await run(ctx, "capture.delete", { sessionId: orgId }));
    expect(delOrg).toEqual({ deleted: true, sessionId: orgId });
    releaseLlm();
    await ctx.app.media.jobs.idle();
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM capture_drafts WHERE session_id = ?").get(orgId)).toEqual({ n: 0 });
  });

  it("ignores already-deleted audio files and never deletes files outside capture/work storage boundaries", async () => {
    const ctx = await boot();
    const r = seedResource(ctx.app.store, { title: "边界测试" });
    const { sessionId } = await record(ctx, { resourceId: r.resourceId, resourceRevisionId: r.revisionId, locator: textLocator(0) });
    await settle(ctx, sessionId, "done");

    // 1. Delete retained audio externally first; capture.delete must still succeed.
    const { filePath } = seedRetainedWorkAudio(ctx, sessionId, r.resourceId, r.workId);
    fs.rmSync(filePath, { force: true });
    expect(fs.existsSync(filePath)).toBe(false);
    ok(await run(ctx, "capture.delete", { sessionId }));
    expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM capture_sessions WHERE id = ?").get(sessionId)).toEqual({ n: 0 });

    // 2. Tamper staging_name & opus_name to point outside attachmentsDir/worksDir; sentinel must survive!
    const { sessionId: escapeId } = await record(ctx, { resourceId: r.resourceId, resourceRevisionId: r.revisionId, locator: textLocator(0) });
    await settle(ctx, escapeId, "done");
    const outsideFile = path.resolve(ctx.app.store.attachmentsDir, "..", "outside-sentinel.txt");
    fs.writeFileSync(outsideFile, "do-not-delete");
    try {
      ctx.app.voice.patch(escapeId, { staging_name: "../outside-sentinel.txt", opus_name: "../outside-sentinel.txt" });
      ok(await run(ctx, "capture.delete", { sessionId: escapeId }));
      expect(fs.existsSync(outsideFile)).toBe(true);
      expect(ctx.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM capture_sessions WHERE id = ?").get(escapeId)).toEqual({ n: 0 });
    } finally {
      fs.rmSync(outsideFile, { force: true });
    }
  });

  it("capture.retain(discard) cleans stored audio file, emits capture.changed, sets audioState to cleaned, and preserves transcript text", async () => {
    const ctx = await boot();
    const r = seedResource(ctx.app.store, { title: "清理音频保留文字" });
    const { sessionId } = await record(ctx, { resourceId: r.resourceId, resourceRevisionId: r.revisionId, locator: textLocator(0) });
    await settle(ctx, sessionId, "done");

    const { filePath } = seedRetainedWorkAudio(ctx, sessionId, r.resourceId, r.workId);
    expect(fs.existsSync(filePath)).toBe(true);
    const beforeReview = ok(await run(ctx, "capture.review", { sessionId }));
    expect(beforeReview.segments.length).toBeGreaterThan(0);
    expect(beforeReview.session.audioState).toBe("retained");
    expect(beforeReview.session.playable).toBe(true);

    ctx.notices.length = 0;
    const retained = ok(await run(ctx, "capture.retain", { sessionId, action: "discard" }));
    expect(retained.audioState).toBe("cleaned");
    expect(retained.playable).toBe(false);
    expect(fs.existsSync(filePath)).toBe(false);
    expect(ctx.notices).toContainEqual({ topic: "capture.changed", payload: { sessionId, audioState: "cleaned" } });

    // Transcript text remains completely intact while audio playback handle is rejected.
    const afterReview = ok(await run(ctx, "capture.review", { sessionId }));
    expect(afterReview.segments.map((s: any) => s.text)).toEqual(beforeReview.segments.map((s: any) => s.text));
    expect(afterReview.audio).toEqual({ state: "cleaned", playable: false });
    const handle = await run(ctx, "capture.audioHandle", { sessionId });
    expect(handle.status).toBe("error");
    expect(handle.error?.code).toBe("NOT_FOUND");
  });
});
