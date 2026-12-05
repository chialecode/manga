import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_MODEL_PROFILE, type ModelProfile } from "@manga/contracts/models";
import { startMockDeepSeek } from "@manga/model-protocol";
import { withChoice } from "../../packages/app-core/src/agent-context.ts";
import { startApp, tempProfile, waitForRun } from "../helpers/app.ts";

// A-137: the model, the thinking and the window chosen on the conversation page reach the request, are kept with the run for a retry, and give way to a
// project's own model.
const deepseek: ModelProfile = {
  ...DEFAULT_MODEL_PROFILE, contextWindow: 1_048_576, maxOutput: 393_216, capabilities: ["tools", "reasoning"], reasoningEffort: "high",
  reasoningLevels: ["low", "high", "max"], dialect: "deepseek", source: { contextWindow: "detected", maxOutput: "detected" },
};

describe("the conversation's choice laid over a model's profile", () => {
  it("narrows the window and the answer with it, never widens it, and switches thinking only to what the model has", () => {
    expect(withChoice(deepseek, null)).toBe(deepseek);
    expect(withChoice(deepseek, { contextWindow: 131_072 })).toMatchObject({ contextWindow: 131_072, maxOutput: 32_768 });
    expect(withChoice(deepseek, { contextWindow: 4_000_000 })).toMatchObject({ contextWindow: 1_048_576, maxOutput: 393_216 });
    expect(withChoice(deepseek, { reasoningEffort: "off" }).reasoningEffort).toBeNull();
    expect(withChoice(deepseek, { reasoningEffort: "max" }).reasoningEffort).toBe("max");
    // A level the model does not declare, and a model that does not reason, keep what they had.
    expect(withChoice(deepseek, { reasoningEffort: "medium" }).reasoningEffort).toBe("high");
    expect(withChoice(DEFAULT_MODEL_PROFILE, { reasoningEffort: "max" }).reasoningEffort).toBeNull();
  });
});

describe("the model chosen on the conversation page", () => {
  let server: Awaited<ReturnType<typeof startMockDeepSeek>> | undefined;
  afterEach(async () => { await server?.close(); server = undefined; });

  it("is the one a run talks to, with the thinking and window chosen, and kept for a retry", async () => {
    // The first request is refused, so the first run can be tried again later.
    server = await startMockDeepSeek({ answer: "好的。", fail: [{ path: "/chat/completions", status: 400 }] });
    const ctx = await startApp();
    const { app, actor, grant } = ctx;
    let seq = 0;
    const call = async <T = Record<string, unknown>>(commandId: string, input: Record<string, unknown> = {}) => {
      seq += 1;
      const result = await app.call(actor, { commandId, idempotencyKey: `choice-${seq}`, input }, grant.handle);
      if (result.status !== "ok") throw new Error(`${commandId}: ${JSON.stringify(result.error)}`);
      return result.value as T;
    };
    try {
      const add = (id: string, modelId: string) => call("connections.upsert", {
        id, label: id, purpose: "text", protocol: "openai-chat-completions", baseUrl: server!.url, modelId, credentialHandle: app.stashSecret("sk-test"),
        profile: { contextWindow: 1_048_576, maxOutput: 393_216, capabilities: ["tools", "reasoning"], reasoningEffort: "high" },
      });
      await add("flash", "deepseek-flash");
      await add("pro", "deepseek-v4-pro");
      // As the DeepSeek plugin's catalogue says of its models (the fake service is not at DeepSeek's address).
      app.store.sqlite.prepare(`UPDATE provider_connections SET profile_json = json_set(profile_json, '$.dialect', 'deepseek', '$.reasoningLevels', json('["low","high","max"]'))`).run();
      await call("settings.setRuntime", { runtime: "native" });
      // Not a text connection: refused.
      await expect(call("settings.setAgent", { chat: { connectionId: "nothing-here" } })).rejects.toThrow(/VALIDATION_ERROR/);
      const saved = await call<{ chat: unknown }>("settings.setAgent", { chat: { connectionId: "pro", reasoningEffort: "max", contextWindow: 131_072 } });
      expect(saved.chat).toEqual({ connectionId: "pro", reasoningEffort: "max", contextWindow: 131_072 });

      const sessionId = (await call<{ id: string }>("agent.createSession", { title: "t" })).id;
      const ask = async () => {
        const sent = await call<{ runId: string }>("agent.send", { sessionId, text: "你好" });
        const done = await waitForRun(app, actor, grant.handle, sent.runId);
        return { runId: sent.runId, status: String(done.value?.status ?? done.value?.run?.status) };
      };
      const first = await ask();
      expect(first.status).toBe("failed");
      const bodies = () => server!.requests.filter((request) => request.path.endsWith("/chat/completions")).map((request) => request.body!);
      expect(bodies().at(-1)).toMatchObject({ model: "deepseek-v4-pro", reasoning_effort: "max", max_tokens: 32_768, thinking: { type: "enabled" } });
      const budget = JSON.parse((app.store.sqlite.prepare("SELECT budget_json FROM agent_runs WHERE id = ?").get(first.runId) as { budget_json: string }).budget_json) as { contextWindow: number };
      expect(budget.contextWindow).toBe(131_072);

      // Thinking off and the whole window; a retry of the first run still thinks and fills as it was asked to then.
      await call("settings.setAgent", { chat: { reasoningEffort: "off", contextWindow: null } });
      expect((await ask()).status).toBe("succeeded");
      expect(bodies().at(-1)).toMatchObject({ model: "deepseek-v4-pro", thinking: { type: "disabled" }, max_tokens: 393_216 });
      expect(bodies().at(-1)!.reasoning_effort).toBeUndefined();
      await call("agent.retry", { runId: first.runId });
      const retried = await waitForRun(app, actor, grant.handle, first.runId);
      expect(String(retried.value?.status ?? retried.value?.run?.status)).toBe("succeeded");
      expect(bodies().at(-1)).toMatchObject({ reasoning_effort: "max", max_tokens: 32_768 });

      // A chosen connection that is gone gives way to the first.
      await call("settings.setAgent", { chat: { connectionId: "flash" } });
      await call("connections.delete", { connectionId: "flash" });
      await ask();
      expect(bodies().at(-1)!.model).toBe("deepseek-v4-pro");
    } finally {
      app.close();
    }
  });

  it("keeps model, thinking, and window per conversation across switches and restart, seeds projects without mutating project settings, and cleans up on delete (A-151, #195)", async () => {
    const profileRoot = tempProfile();
    server = await startMockDeepSeek({ answer: "收到。", fail: [{ path: "/chat/completions", status: 400 }] });
    let ctx = await startApp({ profileRoot });
    let seq = 0;
    const call = async <T = Record<string, unknown>>(commandId: string, input: Record<string, unknown> = {}) => {
      seq += 1;
      const result = await ctx.app.call(ctx.actor, { commandId, idempotencyKey: `a151-${seq}`, input }, ctx.grant.handle);
      if (result.status !== "ok") throw new Error(`${commandId}: ${JSON.stringify(result.error)}`);
      return result.value as T;
    };
    const bodies = () => server!.requests.filter((request) => request.path.endsWith("/chat/completions")).map((request) => request.body!);
    const ask = async (sessionId: string, text = "你好") => {
      const sent = await call<{ runId: string }>("agent.send", { sessionId, text });
      const done = await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, sent.runId);
      return { runId: sent.runId, status: String(done.value?.status ?? done.value?.run?.status) };
    };

    try {
      const add = (id: string, modelId: string) => call("connections.upsert", {
        id, label: id, purpose: "text", protocol: "openai-chat-completions", baseUrl: server!.url, modelId, credentialHandle: ctx.app.stashSecret("sk-test"),
        profile: { contextWindow: 1_048_576, maxOutput: 393_216, capabilities: ["tools", "reasoning"], reasoningEffort: "high" },
      });
      await add("flash", "deepseek-flash");
      await add("pro", "deepseek-v4-pro");
      await call("connections.upsert", {
        id: "asr_only", label: "asr", purpose: "transcription", protocol: "openai-chat-completions", baseUrl: server!.url, modelId: "asr", credentialHandle: ctx.app.stashSecret("sk-asr"),
      });
      ctx.app.store.sqlite.prepare(`UPDATE provider_connections SET profile_json = json_set(profile_json, '$.dialect', 'deepseek', '$.reasoningLevels', json('["low","high","max"]')) WHERE purpose = 'text'`).run();
      await call("settings.setRuntime", { runtime: "native" });

      // Default is flash; conversation A starts with flash, then switches its own choice to pro + max + 128K.
      const convA = await call<{ sessionId: string; choice: Record<string, unknown> }>("conversation.new", { contextId: null });
      expect(convA.choice).toEqual({ connectionId: "flash", reasoningEffort: null, contextWindow: null });
      // Validation: non-text connection and missing session are rejected.
      await expect(call("conversation.setChoice", { sessionId: convA.sessionId, choice: { connectionId: "asr_only" } })).rejects.toThrow(/VALIDATION_ERROR/);
      await expect(call("conversation.setChoice", { sessionId: "ses_missing", choice: { connectionId: "pro" } })).rejects.toThrow(/NOT_FOUND/);
      await expect(call("conversation.getChoice", { sessionId: "ses_missing" })).rejects.toThrow(/NOT_FOUND/);

      await call("conversation.setChoice", { sessionId: convA.sessionId, choice: { connectionId: "pro", reasoningEffort: "max", contextWindow: 131_072 } });
      // First run fails (mock fail queue) so we can verify retry later keeps frozen pro + max + 128K even after A changes.
      const runA1 = await ask(convA.sessionId, "甲一");
      expect(runA1.status).toBe("failed");
      expect(bodies().at(-1)).toMatchObject({ model: "deepseek-v4-pro", reasoning_effort: "max", max_tokens: 32_768 });

      // Start conversation B in the same "最近" scope: inherits global default (flash), unaffected by A!
      const convB = await call<{ sessionId: string; choice: Record<string, unknown> }>("conversation.new", { contextId: null });
      expect(convB.sessionId).not.toBe(convA.sessionId);
      expect(convB.choice).toEqual({ connectionId: "flash", reasoningEffort: null, contextWindow: null });
      await call("conversation.setChoice", { sessionId: convB.sessionId, choice: { connectionId: "flash", reasoningEffort: "off", contextWindow: 65_536 } });
      expect((await ask(convB.sessionId, "乙一")).status).toBe("succeeded");
      expect(bodies().at(-1)).toMatchObject({ model: "deepseek-flash", thinking: { type: "disabled" }, max_tokens: 16_384 });
      // A is completely untouched by B's choice.
      expect((await call<{ choice: unknown }>("conversation.getChoice", { sessionId: convA.sessionId })).choice).toEqual({
        connectionId: "pro", reasoningEffort: "max", contextWindow: 131_072,
      });
      // debug.context reflects each conversation's own model.
      expect((await call<{ model: { connectionId: string } }>("debug.context", { sessionId: convA.sessionId })).model.connectionId).toBe("pro");
      expect((await call<{ model: { connectionId: string } }>("debug.context", { sessionId: convB.sessionId })).model.connectionId).toBe("flash");

      // Change A to flash + low + whole window: retrying runA1 STILL uses the frozen snapshot (pro + max + 128K), while regenerate uses A's new choice!
      await call("conversation.setChoice", { sessionId: convA.sessionId, choice: { connectionId: "flash", reasoningEffort: "low", contextWindow: null } });
      await call("agent.retry", { runId: runA1.runId });
      expect(String((await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, runA1.runId)).value?.status)).toBe("succeeded");
      expect(bodies().at(-1)).toMatchObject({ model: "deepseek-v4-pro", reasoning_effort: "max", max_tokens: 32_768 });
      const regen = await call<{ runId: string }>("agent.regenerateRun", { runId: runA1.runId });
      expect(String((await waitForRun(ctx.app, ctx.actor, ctx.grant.handle, regen.runId)).value?.status)).toBe("succeeded");
      expect(bodies().at(-1)).toMatchObject({ model: "deepseek-flash", reasoning_effort: "low", max_tokens: 393_216 });
      // Restore A to pro + max + 128K to test persistence across restart.
      await call("conversation.setChoice", { sessionId: convA.sessionId, choice: { connectionId: "pro", reasoningEffort: "max", contextWindow: 131_072 } });

      // "设为默认" saves to settings.agent.chat -> new conversation C gets it, existing A & B keep their own!
      await call("settings.setAgent", { chat: { connectionId: "pro", reasoningEffort: "low", contextWindow: 262_144 } });
      const convC = await call<{ sessionId: string; choice: Record<string, unknown> }>("conversation.new", { contextId: null });
      expect(convC.choice).toEqual({ connectionId: "pro", reasoningEffort: "low", contextWindow: 262_144 });
      expect((await ask(convC.sessionId, "丙一")).status).toBe("succeeded");
      expect(bodies().at(-1)).toMatchObject({ model: "deepseek-v4-pro", reasoning_effort: "low", max_tokens: 65_536 });
      expect((await call<{ choice: unknown }>("conversation.getChoice", { sessionId: convB.sessionId })).choice).toEqual({
        connectionId: "flash", reasoningEffort: "off", contextWindow: 65_536,
      });

      // Project with its own model (flash) when global default is pro:
      // 1) New project conversation P1 seeds flash;
      // 2) Switching P1 to pro via conversation.setChoice does NOT overwrite project.modelConnectionId;
      // 3) Next new project conversation P2 still seeds flash!
      const project = await call<{ id: string }>("project.create", { name: "项目甲" });
      await call("project.update", { projectId: project.id, modelConnectionId: "flash" });
      const convP1 = await call<{ sessionId: string; choice: Record<string, unknown> }>("conversation.new", { contextId: project.id });
      expect(convP1.choice.connectionId).toBe("flash");
      await call("conversation.setChoice", { sessionId: convP1.sessionId, choice: { connectionId: "pro" } });
      expect((await ask(convP1.sessionId, "项目甲一")).status).toBe("succeeded");
      expect(bodies().at(-1)!.model).toBe("deepseek-v4-pro");
      const projectDetail = await call<{ project: { modelConnectionId: string | null } }>("project.get", { projectId: project.id });
      expect(projectDetail.project.modelConnectionId).toBe("flash");
      const convP2 = await call<{ sessionId: string; choice: Record<string, unknown> }>("conversation.new", { contextId: project.id });
      expect(convP2.choice.connectionId).toBe("flash");

      // Inject an unknown future key into schema_meta for convA -> downgrade-safe tolerant read preserves known fields (LESSONS.md).
      ctx.app.store.setMeta(
        `conversation.choice.${convA.sessionId}`,
        JSON.stringify({ connectionId: "pro", reasoningEffort: "max", contextWindow: 131_072, futureFlag: true }),
      );

      // Restart app against the same profileRoot -> all conversations keep their own saved choices!
      ctx.app.close();
      ctx = await startApp({ profileRoot });
      expect((await call<{ choice: unknown }>("conversation.getChoice", { sessionId: convA.sessionId })).choice).toEqual({
        connectionId: "pro", reasoningEffort: "max", contextWindow: 131_072,
      });
      expect((await call<{ choice: unknown }>("conversation.getChoice", { sessionId: convB.sessionId })).choice).toEqual({
        connectionId: "flash", reasoningEffort: "off", contextWindow: 65_536,
      });
      expect((await call<{ choice: unknown }>("conversation.getChoice", { sessionId: convP1.sessionId })).choice).toMatchObject({
        connectionId: "pro",
      });
      expect((await call<{ choice: unknown }>("conversation.getChoice", { sessionId: convP2.sessionId })).choice).toMatchObject({
        connectionId: "flash",
      });

      // Deleting conversations removes their `conversation.choice.<sessionId>` keys cleanly from schema_meta.
      await call("conversation.delete", { sessionIds: [convA.sessionId] });
      expect(ctx.app.store.getMeta(`conversation.choice.${convA.sessionId}`)).toBeUndefined();
      expect(ctx.app.store.getMeta(`conversation.choice.${convB.sessionId}`)).toBeTruthy();

      await call("conversation.deleteAll", { contextId: project.id });
      expect(ctx.app.store.getMeta(`conversation.choice.${convP1.sessionId}`)).toBeUndefined();
      expect(ctx.app.store.getMeta(`conversation.choice.${convP2.sessionId}`)).toBeUndefined();
    } finally {
      ctx.app.close();
    }
  });
});
