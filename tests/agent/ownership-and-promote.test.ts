import { afterEach, describe, expect, it } from "vitest";
import { startApp } from "../helpers/app.ts";
import { ok, run } from "../helpers/creative-project.ts";
import { seedComic, seedVideo } from "../helpers/media-seed.ts";

const apps: Array<Awaited<ReturnType<typeof startApp>>> = [];
afterEach(async () => {
  while (apps.length) apps.pop()!.app.close();
});

async function boot() {
  const ctx = await startApp();
  apps.push(ctx);
  return ctx;
}

describe("data ownership commands and bridges (A-152, A-157, #191)", () => {
  it("notes.setWork attaches a work-less project note to a work, removing it from pendingNotes and 随手记, and forbids non-owner grants", async () => {
    const ctx = await boot();
    const work = seedComic(ctx.app, { title: "目标漫画", pageCount: 2 });
    const proj = ok<{ id: string }>(await run(ctx, "project.create", { name: "分析项目" })).id;
    const looseNote = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "未关联笔记", text: "正文片段" })).objectId;
    const workNote = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "已关联笔记", text: "作品笔记", workId: work.workId })).objectId;
    ok(await run(ctx, "project.addMaterial", { projectId: proj, kind: "note", targetId: looseNote }));
    ok(await run(ctx, "project.addMaterial", { projectId: proj, kind: "note", targetId: workNote }));

    // Before linking: only looseNote is in pendingNotes and 随手记.
    const before = ok<{ pendingNotes: Array<{ objectId: string; title: string; preview: string }> }>(await run(ctx, "project.get", { projectId: proj }));
    expect(before.pendingNotes).toHaveLength(1);
    expect(before.pendingNotes[0]).toMatchObject({ objectId: looseNote, title: "未关联笔记", preview: "正文片段" });

    // Non-owner agent grant is refused.
    const agentGrant = ctx.app.issueAgentGrant(ctx.grant, { kind: "agent", id: "a1" }, { readResourceIds: [work.resourceId] });
    const denied = await ctx.app.call({ kind: "agent", id: "a1" }, {
      commandId: "notes.setWork", idempotencyKey: "agent-setwork", input: { objectId: looseNote, workId: work.workId },
    }, agentGrant.handle);
    expect(denied.status).toBe("error");
    expect(denied.error.code).toBe("FORBIDDEN");

    // Owner links the note to the work -> disappears from pendingNotes and moves out of 随手记 into 目标漫画.
    const linked = ok<{ objectId: string; workId: string; workTitle: string }>(await run(ctx, "notes.setWork", { objectId: looseNote, workId: work.workId }));
    expect(linked).toEqual({ objectId: looseNote, workId: work.workId, workTitle: "目标漫画" });

    const after = ok<{ pendingNotes: unknown[] }>(await run(ctx, "project.get", { projectId: proj }));
    expect(after.pendingNotes).toEqual([]);
    const noteSidebar = ok<{ groups: Array<{ kind: string; name: string; sections: Array<{ items: Array<{ open: { id: string } }> }> }> }>(
      await run(ctx, "workspace.sidebar", { view: "note" }),
    );
    expect(noteSidebar.groups.some((g) => g.kind === "scratchpad")).toBe(false);
    expect(noteSidebar.groups[0]!.name).toBe("目标漫画");
    expect(noteSidebar.groups[0]!.sections[0]!.items.map((i) => i.open.id)).toEqual(expect.arrayContaining([looseNote, workNote]));
  });

  it("conversation.promoteToProject creates a new project with ONLY that work and ONLY that conversation, leaving sibling work conversations untouched in 最近", async () => {
    const ctx = await boot();
    const work = seedVideo(ctx.app, { title: "某部动画" });
    const convKeep = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: work.workId } })).sessionId;
    ok(await run(ctx, "conversation.rename", { sessionId: convKeep, title: "留在最近的对话" }));
    // Give convKeep a run so starting a second work conversation doesn't reuse it.
    const now = "2026-12-06T00:00:00.000Z";
    ctx.app.store.sqlite.prepare("INSERT INTO agent_runs(id, session_id, status, grant_handle, budget_json, input_text, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("run_keep", convKeep, "succeeded", ctx.grant.handle, "{}", "第一段", now, now);

    const convPromote = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: work.workId } })).sessionId;
    ok(await run(ctx, "conversation.rename", { sessionId: convPromote, title: "要立项的对话" }));
    ctx.app.store.sqlite.prepare("INSERT INTO agent_runs(id, session_id, status, grant_handle, budget_json, input_text, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("run_prom", convPromote, "succeeded", ctx.grant.handle, "{}", "第二段", now, now);

    // Promote ONLY convPromote into a new project.
    const promoted = ok<{ project: { id: string; name: string }; conversation: { sessionId: string; contextId: string; kind: string; scope: { kind: string; id?: string } } }>(
      await run(ctx, "conversation.promoteToProject", { sessionId: convPromote }),
    );
    expect(promoted.project.name).toBe("某部动画");
    expect(promoted.conversation).toMatchObject({
      sessionId: convPromote,
      contextId: promoted.project.id,
      kind: "project",
      scope: { kind: "project", id: promoted.project.id },
    });

    // New project has ONLY the work as manual material and convPromote as its current conversation.
    const detail = ok<{ materials: Array<{ kind: string; targetId: string; origin: string }> }>(await run(ctx, "project.get", { projectId: promoted.project.id }));
    expect(detail.materials).toHaveLength(1);
    expect(detail.materials[0]).toMatchObject({ kind: "work", targetId: work.workId, origin: "manual" });
    const currentInNew = ok<{ conversation: { sessionId: string } | null }>(await run(ctx, "conversation.current", { scope: { kind: "project", id: promoted.project.id } }));
    expect(currentInNew.conversation?.sessionId).toBe(convPromote);

    // Sibling conversation convKeep stays untouched as a work conversation in "最近".
    const remainingWork = ok<{ conversation: { sessionId: string; kind: string; contextId: string | null } | null }>(
      await run(ctx, "conversation.current", { scope: { kind: "work", id: work.workId } }),
    );
    expect(remainingWork.conversation).toMatchObject({ sessionId: convKeep, kind: "work", contextId: null });
    const workHistory = ok<{ current: string | null; scopeLabel: string | null; items: unknown[] }>(
      await run(ctx, "conversation.history", { scope: { kind: "work", id: work.workId } }),
    );
    expect(workHistory.scopeLabel).toBe("某部动画");
    expect(workHistory.current).toBe(convKeep);
    expect(workHistory.items).toEqual([]);

    // Trying to promote an already-in-project conversation fails with VALIDATION_ERROR.
    const again = await ctx.app.call(ctx.actor, {
      commandId: "conversation.promoteToProject", idempotencyKey: "promote-again", input: { sessionId: convPromote },
    }, ctx.grant.handle);
    expect(again.status).toBe("error");
    expect(again.error.code).toBe("VALIDATION_ERROR");
  });

  it("conversation.move from work to project adds the work to project_materials & seeds refs, and citing a work conversation freezes its read-only transcript", async () => {
    const ctx = await boot();
    const work = seedComic(ctx.app, { title: "被引用漫画", pageCount: 2 });
    const proj = ok<{ id: string }>(await run(ctx, "project.create", { name: "目标项目" })).id;
    const projSession = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "project", id: proj } })).sessionId;
    const workSession = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: work.workId } })).sessionId;
    ok(await run(ctx, "conversation.rename", { sessionId: workSession, title: "关于分镜的旧讨论" }));

    const now = "2026-12-06T00:00:00.000Z";
    ctx.app.store.sqlite.prepare("INSERT INTO agent_runs(id, session_id, status, grant_handle, budget_json, input_text, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("run_cite", workSession, "succeeded", ctx.grant.handle, "{}", "分镜好在哪里", now, now);
    ctx.app.store.sqlite.prepare("INSERT INTO agent_messages(id, run_id, role, text, created_at) VALUES (?,?,?,?,?)")
      .run("msg_cite_u", "run_cite", "user", "分镜好在哪里", now);
    ctx.app.store.sqlite.prepare("INSERT INTO agent_messages(id, run_id, role, text, created_at) VALUES (?,?,?,?,?)")
      .run("msg_cite_a", "run_cite", "assistant", "对角线构图制造了强烈的速度感。", now);

    // 1. Cite workSession inside projSession -> resolves label & injects read-only transcript excerpt into snapshot.
    const refs = ok<{ refs: Array<{ kind: string; targetId: string; label: string; available: boolean }> }>(
      await run(ctx, "conversation.setRefs", {
        sessionId: projSession,
        refs: [{ kind: "conversation", targetId: workSession, workId: work.workId }],
      }),
    ).refs;
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ kind: "conversation", targetId: workSession, label: "关于分镜的旧讨论", available: true });

    const sent = ok<{ runId: string }>(await run(ctx, "agent.send", { sessionId: projSession, text: "结合这段讨论总结一下" }));
    const snapRow = ctx.app.store.sqlite.prepare("SELECT snapshot_json FROM agent_runs WHERE id = ?").get(sent.runId) as { snapshot_json: string };
    const snap = JSON.parse(snapRow.snapshot_json) as { refCreativeExcerpts?: Array<{ kind: string; id: string; title: string; text: string }>; contextText?: string };
    expect(snap.refCreativeExcerpts).toEqual([
      expect.objectContaining({
        kind: "conversation",
        id: workSession,
        title: "关于分镜的旧讨论",
        text: expect.stringContaining("对角线构图制造了强烈的速度感"),
      }),
    ]);
    expect(snap.contextText).toContain("引用参考（只读 · conversation · 关于分镜的旧讨论");

    // 2. Move workSession into proj -> automatically adds work to project_materials (manual) and seeds work ref.
    ok(await run(ctx, "conversation.move", { sessionId: workSession, scope: { kind: "project", id: proj } }));
    const projDetail = ok<{ materials: Array<{ kind: string; targetId: string; origin: string }> }>(await run(ctx, "project.get", { projectId: proj }));
    expect(projDetail.materials.some((m) => m.kind === "work" && m.targetId === work.workId && m.origin === "manual")).toBe(true);
    const movedRefs = ctx.app.conversations.getRefs(workSession);
    expect(movedRefs.some((r) => r.kind === "work" && r.targetId === work.workId)).toBe(true);
  });

  it("refuses conversation.promoteToProject and moving a conversation into a project with CAPABILITY_UNAVAILABLE when the projects module is disabled", async () => {
    const ctx = await boot();
    const work = seedVideo(ctx.app, { title: "停用校验动画" });
    const proj = ok<{ id: string }>(await run(ctx, "project.create", { name: "既有项目" })).id;
    const workSession = ok<{ sessionId: string }>(await run(ctx, "conversation.new", { scope: { kind: "work", id: work.workId } })).sessionId;

    // Disable creative dependents of projects, then disable projects itself.
    for (const featureId of ["embeds", "whiteboard", "mindmap", "copywriting", "roughcut", "projects"] as const) {
      ok(await run(ctx, "settings.setModule", { featureId, enabled: false }));
    }

    const promoteRes = await ctx.app.call(ctx.actor, {
      commandId: "conversation.promoteToProject", idempotencyKey: "promote-mod-off", input: { sessionId: workSession },
    }, ctx.grant.handle);
    expect(promoteRes.status).toBe("error");
    expect(promoteRes.error.code).toBe("CAPABILITY_UNAVAILABLE");

    const moveRes = await ctx.app.call(ctx.actor, {
      commandId: "conversation.move", idempotencyKey: "move-proj-mod-off", input: { sessionId: workSession, scope: { kind: "project", id: proj } },
    }, ctx.grant.handle);
    expect(moveRes.status).toBe("error");
    expect(moveRes.error.code).toBe("CAPABILITY_UNAVAILABLE");
  });
});
