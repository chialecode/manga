import { afterEach, describe, expect, it } from "vitest";
import { AGENT_COMMANDS, AGENT_OPT_IN_COMMANDS, OWNER_COMMANDS } from "@manga/app-core";
import type { AgentToolCatalogItem } from "@manga/contracts/models";
import { catalogs } from "@manga/i18n";
import { startMockProvider } from "@manga/model-protocol";
import { AGENT_PROJECT_COMMANDS, AGENT_PROJECT_PROPOSALS } from "../../packages/app-core/src/creative/agent-access.ts";
import { startApp, tempProfile, waitForRun } from "../helpers/app.ts";
import { all, makeProject, ok, one, run } from "../helpers/creative-project.ts";

type App = Awaited<ReturnType<typeof startApp>>;
type Call = Awaited<ReturnType<App["app"]["call"]>>;

const apps: App[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (apps.length) {
    try { apps.pop()!.app.close(); } catch { /* already closed */ }
  }
  while (closers.length) await closers.pop()!();
});

let counter = 0;
const agentActor = { kind: "agent" as const, id: "agent:run-tools-sec" };

function failure(result: Call) {
  expect(result.status, JSON.stringify(result)).toBe("error");
  return result.error!;
}

type AgentSettingsResult = {
  limits: { maxSteps: number; maxDurationMs: number };
  disabledTools: string[];
  tools: AgentToolCatalogItem[];
};

describe("agent tools catalog and settings persistence", () => {
  it("exposes the exact Agent-eligible catalog with accurate modules, scopes, approval flags, and i18n copy", async () => {
    const ctx = await startApp();
    apps.push(ctx);

    const settings = ok<AgentSettingsResult>(await run(ctx, "settings.getAgent", {}));
    expect(settings.disabledTools).toEqual([]);

    const expectedIds = [...AGENT_COMMANDS, ...AGENT_PROJECT_COMMANDS, ...AGENT_OPT_IN_COMMANDS].sort();
    const actualIds = settings.tools.map((item) => item.id).sort();
    expect(actualIds).toEqual(expectedIds);
    expect(new Set(actualIds).size).toBe(expectedIds.length);

    // Every tool's backing moduleId matches the live command owner in the runtime, and all modules start active.
    const owners = new Map(ctx.app.runtime.commandOwners().map((row) => [row.commandId, row.moduleId]));
    const proposalSet = new Set<string>(AGENT_PROJECT_PROPOSALS);
    const projectSet = new Set<string>(AGENT_PROJECT_COMMANDS);
    const optInSet = new Set<string>(AGENT_OPT_IN_COMMANDS);
    const zh = catalogs["zh-CN"] as Record<string, string>;

    for (const tool of settings.tools) {
      expect(tool.moduleId, tool.id).toBe(owners.get(tool.id));
      expect(tool.moduleEnabled, tool.id).toBe(true);
      expect(tool.enabled, tool.id).toBe(true);
      expect(tool.requiresApproval, tool.id).toBe(proposalSet.has(tool.id));
      const expectedScope = optInSet.has(tool.id) ? "opt_in" : projectSet.has(tool.id) ? "project" : "global";
      expect(tool.scope, tool.id).toBe(expectedScope);

      const i18nKey = tool.id.replace(/\./g, "_");
      expect(zh[`agent.tool.${i18nKey}.name`], `${tool.id} name`).toBeTruthy();
      expect(zh[`agent.tool.${i18nKey}.desc`], `${tool.id} desc`).toBeTruthy();
    }

    // Disabling a backing module flips `moduleEnabled` to false without modifying user `disabledTools`.
    ok(await run(ctx, "settings.setModule", { featureId: "danmaku", enabled: false }));
    const afterModuleOff = ok<AgentSettingsResult>(await run(ctx, "settings.getAgent", {}));
    expect(afterModuleOff.disabledTools).toEqual([]);
    const danmakuTool = afterModuleOff.tools.find((item) => item.id === "danmaku.around")!;
    expect(danmakuTool.moduleEnabled).toBe(false);
    expect(danmakuTool.enabled).toBe(true);

    // Re-enabling the module restores `moduleEnabled: true`.
    ok(await run(ctx, "settings.setModule", { featureId: "danmaku", enabled: true }));
    const afterModuleOn = ok<AgentSettingsResult>(await run(ctx, "settings.getAgent", {}));
    expect(afterModuleOn.tools.find((item) => item.id === "danmaku.around")!.moduleEnabled).toBe(true);
  });

  it("persists disabledTools across profile reload, deduplicates, and normalizes tampered stored JSON safely", async () => {
    const profileRoot = tempProfile();
    const ctx1 = await startApp({ profileRoot });
    apps.push(ctx1);

    const saved = ok<AgentSettingsResult>(await run(ctx1, "settings.setAgent", {
      disabledTools: ["notes.create", "notes.create", "library.find", "web.search"],
    }));
    expect(saved.disabledTools).toEqual(["library.find", "notes.create", "web.search"]);
    expect(saved.tools.find((item) => item.id === "notes.create")!.enabled).toBe(false);
    expect(saved.tools.find((item) => item.id === "library.find")!.enabled).toBe(false);
    expect(saved.tools.find((item) => item.id === "web.search")!.enabled).toBe(false);
    expect(saved.tools.find((item) => item.id === "notes.list")!.enabled).toBe(true);

    ctx1.app.close();
    apps.pop();

    // Restart on the same profile: disabledTools survive without any schema migration.
    const ctx2 = await startApp({ profileRoot });
    apps.push(ctx2);
    const reloaded = ok<AgentSettingsResult>(await run(ctx2, "settings.getAgent", {}));
    expect(reloaded.disabledTools).toEqual(["library.find", "notes.create", "web.search"]);
    expect(reloaded.tools.find((item) => item.id === "notes.create")!.enabled).toBe(false);

    // Simulate tampered / future-version meta JSON with unknown & owner-only entries -> read strips unknowns cleanly.
    const raw = JSON.parse(ctx2.app.store.getMeta("settings.agent")!) as Record<string, unknown>;
    ctx2.app.store.setMeta("settings.agent", JSON.stringify({
      ...raw,
      disabledTools: ["notes.create", "project.delete", "unknown.futureTool", 42, "notes.create"],
    }));
    const sanitized = ok<AgentSettingsResult>(await run(ctx2, "settings.getAgent", {}));
    expect(sanitized.disabledTools).toEqual(["notes.create"]);

    // Re-enabling all tools restores defaults.
    const reset = ok<AgentSettingsResult>(await run(ctx2, "settings.setAgent", { disabledTools: [] }));
    expect(reset.disabledTools).toEqual([]);
    expect(reset.tools.every((item) => item.enabled)).toBe(true);
  });
});

describe("dual enforcement: LLM tool schema, debug.context, ScopeGrant, and host execution", () => {
  it("excludes disabled tools from LLM definitions, debug.context, and ScopeGrant, blocks direct and model-attempted calls, and restores on re-enable", async () => {
    const requests: Array<{ tools?: Array<{ function?: { name: string } }> }> = [];
    const script: Array<{ name: string; arguments: string }> = [];
    const server = await startMockProvider({
      streamToolScript: script,
      onRequest: (request) => { if (request.body.stream) requests.push(request.body as never); },
    });
    closers.push(server.close);

    const ctx = await startApp();
    apps.push(ctx);
    const proj = await makeProject(ctx, "工具开关测试项目");
    ok(await run(ctx, "connections.upsert", {
      label: "文本模型", protocol: "openai-chat-completions", baseUrl: server.url, modelId: "m", purpose: "text",
      credentialHandle: ctx.app.stashSecret("tools-enforcement-key"),
    }));
    const session = ok<{ id: string }>(await run(ctx, "session.open", {
      kind: "project", targetId: proj.projectId, contextId: proj.projectId,
    }));

    // Baseline: default empty disabledTools exposes full project + global tool list.
    const baselineDebug = ok<{ tools: Array<{ id: string }> }>(await run(ctx, "debug.context", { sessionId: session.id }));
    const baselineIds = baselineDebug.tools.map((item) => item.id);
    expect(baselineIds).toEqual(expect.arrayContaining(["notes.create", "whiteboard.edit", "library.find", "proposal.delete"]));

    // Issue a pre-existing Agent grant BEFORE disabling `notes.create` (simulates a held or retried run grant).
    const preGrant = ctx.app.issueAgentGrant(ctx.grant, agentActor, {
      sessionId: session.id,
      runId: "run-pre-disable",
      readResourceIds: [proj.book.resourceId],
      projectId: proj.projectId,
    });
    expect(preGrant.allowedCommands).toContain("notes.create");

    // Disable `notes.create` and `whiteboard.edit`.
    ok(await run(ctx, "settings.setAgent", { disabledTools: ["notes.create", "whiteboard.edit"] }));

    // 1. `debug.context` excludes disabled tools.
    const afterDisableDebug = ok<{ tools: Array<{ id: string }> }>(await run(ctx, "debug.context", { sessionId: session.id }));
    const debugIds = afterDisableDebug.tools.map((item) => item.id);
    expect(debugIds).not.toContain("notes.create");
    expect(debugIds).not.toContain("whiteboard.edit");
    expect(debugIds).toContain("notes.list");
    expect(debugIds).toContain("whiteboard.get");

    // 2. New `ScopeGrant` excludes disabled tools.
    const postGrant = ctx.app.issueAgentGrant(ctx.grant, agentActor, {
      sessionId: session.id,
      runId: "run-post-disable",
      readResourceIds: [proj.book.resourceId],
      projectId: proj.projectId,
    });
    expect(postGrant.allowedCommands).not.toContain("notes.create");
    expect(postGrant.allowedCommands).not.toContain("whiteboard.edit");
    expect(postGrant.allowedCommands).toContain("notes.list");

    // 3. Direct host calls with BOTH postGrant and preGrant fail with TOOL_DISABLED and write nothing.
    const noteCountBefore = one<{ n: number }>(ctx, "SELECT COUNT(*) AS n FROM content_objects WHERE type = 'notes.document'").n;
    const postErr = failure(await ctx.app.call(agentActor, {
      commandId: "notes.create",
      idempotencyKey: `dis-post-${++counter}`,
      input: { title: "应被拦截", text: "不应写入" },
    }, postGrant.handle));
    expect(postErr.code).toBe("TOOL_DISABLED");

    const preErr = failure(await ctx.app.call(agentActor, {
      commandId: "notes.create",
      idempotencyKey: `dis-pre-${++counter}`,
      input: { title: "旧授权也应被拦截", text: "不应写入" },
    }, preGrant.handle));
    expect(preErr.code).toBe("TOOL_DISABLED");

    const boardErr = failure(await ctx.app.call(agentActor, {
      commandId: "whiteboard.edit",
      idempotencyKey: `dis-board-${++counter}`,
      input: { boardId: proj.boardId, actions: [{ type: "addNode", id: "blocked", kind: "text", x: 0, y: 0, data: { text: "nope" } }] },
    }, postGrant.handle));
    expect(boardErr.code).toBe("TOOL_DISABLED");
    expect(one<{ n: number }>(ctx, "SELECT COUNT(*) AS n FROM content_objects WHERE type = 'notes.document'").n).toBe(noteCountBefore);

    // 4. Owner UI actions are NEVER affected by disabling Agent tools.
    const ownerNote = ok<{ objectId: string }>(await run(ctx, "notes.create", { title: "用户自己的笔记", text: "正常创建" }));
    expect(ownerNote.objectId).toBeTruthy();

    // 5. Model request omits disabled tools from `tools`, AND if a model still attempts to call a disabled tool, execution is denied with TOOL_DISABLED.
    script.push({ name: "notes.create", arguments: JSON.stringify({ title: "模型硬调", text: "不应写入" }) });
    const deniedRun = ok<{ runId: string }>(await run(ctx, "agent.send", { sessionId: session.id, text: "请建一条笔记" }));
    const deniedFinished = await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, deniedRun.runId, 20_000);
    expect(deniedFinished.status).toBe("ok");
    expect(deniedFinished.value?.status).toBe("failed");
    expect((deniedFinished.value?.error as { code?: string } | undefined)?.code).toBe("TOOL_DISABLED");

    const sentToolNames = (requests[0]?.tools ?? []).map((tool) => tool.function?.name?.replace(/_/g, "."));
    expect(sentToolNames).not.toContain("notes.create");
    expect(sentToolNames).not.toContain("whiteboard.edit");
    expect(sentToolNames).toContain("notes.list");

    const toolEvents = all<{ command_id: string; status: string }>(
      ctx,
      "SELECT command_id, status FROM agent_tool_events WHERE run_id = ?",
      deniedRun.runId,
    );
    expect(toolEvents).toEqual([{ command_id: "notes.create", status: "denied" }]);

    // 6. Re-enabling restores LLM exposure and execution cleanly.
    ok(await run(ctx, "settings.setAgent", { disabledTools: [] }));
    const reqsBefore = requests.length;
    script.length = 0;
    script.push({ name: "notes.create", arguments: JSON.stringify({ title: "恢复后的笔记", text: "成功写入" }) });
    const restoredRun = ok<{ runId: string }>(await run(ctx, "agent.send", { sessionId: session.id, text: "现在可以建笔记了" }));
    const restoredFinished = await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, restoredRun.runId, 20_000);
    expect(restoredFinished.value?.status).toBe("succeeded");

    const restoredToolNames = (requests[reqsBefore]?.tools ?? []).map((tool) => tool.function?.name?.replace(/_/g, "."));
    expect(restoredToolNames).toContain("notes.create");
    expect(restoredToolNames).toContain("whiteboard.edit");
  });
});

describe("opt-in tools and monotonic security invariants", () => {
  it("refuses disabled opt-in tools even when requested in allowCommands, and suppresses DeepSeek native web search when web.search is disabled", async () => {
    const requests: Array<Record<string, any>> = [];
    const server = await startMockProvider({
      onRequest: (request) => { if (request.body.stream) requests.push(request.body as Record<string, any>); },
    });
    closers.push(server.close);

    const ctx = await startApp();
    apps.push(ctx);
    const proj = await makeProject(ctx, "扩展工具测试项目");
    const session = ok<{ id: string }>(await run(ctx, "session.open", {
      kind: "project", targetId: proj.projectId, contextId: proj.projectId,
    }));

    // Disable all four opt-in tools.
    ok(await run(ctx, "settings.setAgent", {
      disabledTools: ["metadata.search", "semantic.search", "webpage.fetch", "web.search"],
    }));

    for (const optIn of AGENT_OPT_IN_COMMANDS) {
      const res = await run(ctx, "agent.send", {
        sessionId: session.id,
        text: `尝试开启 ${optIn}`,
        allowCommands: [optIn],
      });
      expect(failure(res).code, optIn).toBe("TOOL_DISABLED");
    }

    // Even direct `issueAgentGrant` with `allowCommands` refuses to include disabled opt-in tools.
    const grant = ctx.app.issueAgentGrant(ctx.grant, agentActor, {
      sessionId: session.id,
      runId: "run-optin-disabled",
      readResourceIds: [proj.book.resourceId],
      projectId: proj.projectId,
      allowCommands: [...AGENT_OPT_IN_COMMANDS],
    });
    for (const optIn of AGENT_OPT_IN_COMMANDS) {
      expect(grant.allowedCommands, optIn).not.toContain(optIn);
    }

    // DeepSeek connection with `web_search` capability: disabling `web.search` blocks native search too on regeneration.
    ok(await run(ctx, "connections.upsert", {
      label: "DeepSeek 测试",
      protocol: "openai-chat-completions",
      baseUrl: server.url,
      modelId: "deepseek-flash",
      purpose: "text",
      credentialHandle: ctx.app.stashSecret("deepseek-tools-test-key"),
      profile: { capabilities: ["tools", "web_search"], reasoningEffort: null },
    }));
    // Set dialect to deepseek on the connection profile directly to simulate provider-added DeepSeek chat model.
    const conn = one<{ id: string; profile_json: string }>(ctx, "SELECT id, profile_json FROM provider_connections WHERE purpose = 'text' LIMIT 1");
    const prof = JSON.parse(conn.profile_json) as Record<string, unknown>;
    ctx.app.store.sqlite.prepare("UPDATE provider_connections SET profile_json = ? WHERE id = ?").run(
      JSON.stringify({ ...prof, dialect: "deepseek" }),
      conn.id,
    );

    // Re-enable `web.search` -> sending with `allowCommands: ["web.search"]` activates native `deepseek_web_search`.
    ok(await run(ctx, "settings.setAgent", { disabledTools: [] }));
    const runWithSearch = ok<{ runId: string }>(await run(ctx, "agent.send", {
      sessionId: session.id,
      text: "查一下最新信息",
      allowCommands: ["web.search"],
    }));
    await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, runWithSearch.runId, 20_000);
    expect(JSON.stringify(requests[0]?.tools ?? [])).toContain("deepseek_web_search");

    // Now disable `web.search` -> regenerating that turn strips `web.search` and never sends `deepseek_web_search`,
    // while explicitly passing `allowCommands: ["web.search"]` to `agent.regenerateRun` fails with TOOL_DISABLED.
    ok(await run(ctx, "settings.setAgent", { disabledTools: ["web.search"] }));
    const explicitRegen = await run(ctx, "agent.regenerateRun", {
      runId: runWithSearch.runId,
      allowCommands: ["web.search"],
    });
    expect(failure(explicitRegen).code).toBe("TOOL_DISABLED");

    const reqCountBeforeRegen = requests.length;
    const inheritedRegen = ok<{ runId: string }>(await run(ctx, "agent.regenerateRun", { runId: runWithSearch.runId }));
    await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, inheritedRegen.runId, 20_000);
    expect(JSON.stringify(requests[reqCountBeforeRegen]?.tools ?? [])).not.toContain("deepseek_web_search");
    expect(JSON.stringify(requests[reqCountBeforeRegen]?.tools ?? [])).not.toContain("web_search");
  });

  it("outside a project, reading web pages is left out of the 联网 switch's task before the check (A-146), on sending and on regenerating alike", async () => {
    const server = await startMockProvider({ onRequest: () => undefined });
    closers.push(server.close);
    const ctx = await startApp();
    apps.push(ctx);
    ok(await run(ctx, "connections.upsert", {
      label: "测试模型", protocol: "openai-chat-completions", baseUrl: server.url, modelId: "test-model", purpose: "text",
      credentialHandle: ctx.app.stashSecret("outside-project-key"), profile: { capabilities: ["tools"], reasoningEffort: null },
    }));
    const sessionId = ok<{ id: string }>(await run(ctx, "agent.createSession", { title: "不在项目里" })).id;
    ok(await run(ctx, "settings.setAgent", { disabledTools: ["webpage.fetch"] }));
    const sent = ok<{ runId: string; allowedNetworkCommands: string[] }>(await run(ctx, "agent.send", { sessionId, text: "查一下", allowCommands: ["webpage.fetch"] }));
    expect(sent.allowedNetworkCommands).toEqual([]);
    await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, sent.runId, 20_000);
    const again = ok<{ runId: string }>(await run(ctx, "agent.regenerateRun", { runId: sent.runId, allowCommands: ["webpage.fetch"] }));
    await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, again.runId, 20_000);
  });

  it("rejects unknown or OWNER_COMMANDS IDs in disabledTools and never widens privilege beyond existing boundaries", async () => {
    const ctx = await startApp();
    apps.push(ctx);

    const eligibleSet = new Set([...AGENT_COMMANDS, ...AGENT_PROJECT_COMMANDS, ...AGENT_OPT_IN_COMMANDS]);
    const ownerOnlySamples = [
      "settings.setAgent",
      "project.delete",
      "notes.delete",
      "proposal.apply",
      "proposal.reject",
      "dictation.start",
      "plugin.install",
    ];
    for (const id of ownerOnlySamples) {
      expect(OWNER_COMMANDS).toContain(id);
      expect(eligibleSet.has(id)).toBe(false);
      expect(failure(await run(ctx, "settings.setAgent", { disabledTools: [id] })).code, id).toBe("VALIDATION_ERROR");
    }
    expect(failure(await run(ctx, "settings.setAgent", { disabledTools: ["nonexistent.tool"] })).code).toBe("VALIDATION_ERROR");

    // Persisted disabledTools stayed untouched (`[]`).
    expect(ok<AgentSettingsResult>(await run(ctx, "settings.getAgent", {})).disabledTools).toEqual([]);

    // Monotonicity check: with `disabledTools: []`, non-project grant still lacks project tools, opt-in tools, and owner-only tools;
    // and disabled modules cannot be bypassed.
    ok(await run(ctx, "settings.setModule", { featureId: "danmaku", enabled: false }));
    const shared = ok<{ id: string }>(await run(ctx, "agent.createSession", { title: "普通对话" }));
    const plainGrant = ctx.app.issueAgentGrant(ctx.grant, agentActor, {
      sessionId: shared.id,
      runId: "run-monotonic",
      readResourceIds: [],
    });

    for (const id of ownerOnlySamples) expect(plainGrant.allowedCommands).not.toContain(id);
    for (const id of AGENT_PROJECT_COMMANDS) expect(plainGrant.allowedCommands).not.toContain(id);
    for (const id of AGENT_OPT_IN_COMMANDS) expect(plainGrant.allowedCommands).not.toContain(id);

    // `danmaku` module is off: `danmaku.around` is absent from `debug.context` and refused at execution even though `disabledTools` is `[]`.
    const debug = ok<{ tools: Array<{ id: string }> }>(await run(ctx, "debug.context", { sessionId: shared.id }));
    expect(debug.tools.map((item) => item.id)).not.toContain("danmaku.around");
    const danmakuCall = await ctx.app.call(agentActor, {
      commandId: "danmaku.around",
      idempotencyKey: `mono-danmaku-${++counter}`,
      input: { resourceId: "res_1", resourceRevisionId: "rev_1", centerMs: 1000 },
    }, plainGrant.handle);
    expect(failure(danmakuCall).code).toBe("CAPABILITY_UNAVAILABLE");

    // `proposal.apply` remains strictly forbidden for an Agent even inside a project session with `disabledTools: []`.
    const proj = await makeProject(ctx, "提议边界项目");
    const projSession = ok<{ id: string }>(await run(ctx, "session.open", {
      kind: "project", targetId: proj.projectId, contextId: proj.projectId,
    }));
    const projGrant = ctx.app.issueAgentGrant(ctx.grant, agentActor, {
      sessionId: projSession.id,
      runId: "run-prop-boundary",
      readResourceIds: [proj.book.resourceId],
      projectId: proj.projectId,
    });
    const prop = ok<{ proposalId: string }>(await ctx.app.call(agentActor, {
      commandId: "proposal.rename",
      idempotencyKey: `mono-prop-${++counter}`,
      input: { kind: "whiteboard", targetId: proj.boardId, title: "新名字" },
    }, projGrant.handle));
    expect(failure(await ctx.app.call(agentActor, {
      commandId: "proposal.apply",
      idempotencyKey: `mono-apply-${++counter}`,
      input: { proposalId: prop.proposalId },
    }, projGrant.handle)).code).toBe("FORBIDDEN");
  });
});
