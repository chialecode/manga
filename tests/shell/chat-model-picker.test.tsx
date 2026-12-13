/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import { App } from "../../apps/desktop/src/renderer/App.tsx";
import { ProjectPage } from "../../apps/desktop/src/renderer/pages/projects/project-page.tsx";
import { webSearchAvailable } from "../../apps/desktop/src/renderer/workspace/agent.tsx";
import { windowLabel } from "../../apps/desktop/src/renderer/workspace/model-choice.tsx";
import { installHost } from "../helpers/app-host.ts";

Element.prototype.scrollIntoView = () => {};
afterEach(cleanup);

// A-137 & A-151: the conversation page picks the model, how hard it thinks and how much of the window a task may fill per conversation,
// with a "设为默认" action for new conversations; a catalogue model the account has not added yet is added when it is picked.
const profile = { contextWindow: 1_048_576, maxOutput: 393_216, inputTypes: ["text"], capabilities: ["tools", "reasoning"], reasoningEffort: "high", reasoningLevels: ["low", "high", "max"], dialect: "deepseek", source: { contextWindow: "detected", maxOutput: "detected" } };
const account = { id: "acct_1", label: "DeepSeek", providerRef: "manga.provider-deepseek/deepseek", available: true };
const flash = { id: "conn_flash", label: "DeepSeek · DeepSeek V4.1 Flash", purpose: "text", profile, account, providerModel: "deepseek-flash" };
const pro = { id: "conn_pro", label: "DeepSeek · DeepSeek V4 Pro", purpose: "text", profile, account, providerModel: "deepseek-v4-pro" };

function host() {
  const state = { connections: [flash], chat: { connectionId: null as string | null, reasoningEffort: null as string | null, contextWindow: null as number | null } };
  const installed = installHost({
    facets: ["agent", "library", "settings", "plugins"],
    dock: { visible: true, tab: "chat" },
    overrides: {
      "settings.get": () => ({ needsSetup: false, recoveryJobs: [], aiRuntime: "native", connections: state.connections }),
      "settings.getAgent": () => ({ chat: state.chat }),
      "settings.setAgent": (input) => { state.chat = { ...state.chat, ...(input.chat as object) }; return { chat: state.chat }; },
      "providers.list": () => ({
        providers: [{ ref: account.providerRef, name: "DeepSeek", models: [
          { id: "deepseek-flash", name: "DeepSeek V4.1 Flash", contextWindow: 1_048_576, inputTypes: ["text", "image"], reasoningLevels: ["low", "high", "max"] },
          { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", contextWindow: 1_048_576, inputTypes: ["text"], reasoningLevels: ["low", "high", "max"] },
        ] }],
        accounts: [{ id: account.id, providerRef: account.providerRef, available: true }],
      }),
      "providers.add": () => { state.connections = [flash, pro]; return { accountId: account.id, connections: [{ id: pro.id, purpose: "text", modelId: "deepseek-v4-pro" }] }; },
    },
  });
  return { ...installed, picked: state };
}

const open = async () => {
  fireEvent.click(await screen.findByTestId("chat-model"));
  return within((await screen.findByTestId("chat-model-group-models")).closest<HTMLElement>("[role='menu']")!);
};

describe("the model picker of the conversation page (A-137)", () => {
  it("names a window the way people say it", () => {
    expect(windowLabel(131_072)).toBe("128K");
    expect(windowLabel(1_048_576)).toBe("1M");
    expect(windowLabel(128_000)).toBe("125K");
  });

  it("shows the model, its thinking and its window, and saves what is picked for the current conversation only (and supports 设为默认)", async () => {
    const { calls, picked, state } = host();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("chat-model-summary").textContent).toBe("DeepSeek V4.1 Flash · 高 · 1M"));
    let menu = await open();
    expect(menu.getByTestId("chat-model-conn_flash").getAttribute("aria-checked")).toBe("true");
    // The thinking levels the model declares, with off; the windows below its own, and the whole of it; plus 设为默认.
    for (const id of ["chat-effort-off", "chat-effort-low", "chat-effort-high", "chat-effort-max", "chat-window-131072", "chat-window-whole", "chat-model-set-default"]) expect(menu.getByTestId(id)).toBeTruthy();
    expect(menu.queryByTestId("chat-effort-medium")).toBeNull();
    fireEvent.click(menu.getByTestId("chat-effort-max"));
    await waitFor(() => expect(state.sessionChoices.get("ses_shared")?.reasoningEffort).toBe("max"));
    menu = await open();
    fireEvent.click(menu.getByTestId("chat-window-131072"));
    await waitFor(() => expect(screen.getByTestId("chat-model-summary").textContent).toBe("DeepSeek V4.1 Flash · 最高 · 128K"));
    expect(calls.filter((call) => call.commandId === "conversation.setChoice").map((call) => call.input)).toEqual([
      { sessionId: "ses_shared", choice: { reasoningEffort: "max" } },
      { sessionId: "ses_shared", choice: { contextWindow: 131_072 } },
    ]);
    // Per-conversation edits do NOT mutate global defaults until "设为默认" is clicked.
    expect(calls.filter((call) => call.commandId === "settings.setAgent")).toHaveLength(0);
    menu = await open();
    fireEvent.click(menu.getByTestId("chat-model-set-default"));
    await waitFor(() => expect(picked.chat).toEqual({ connectionId: "conn_flash", reasoningEffort: "max", contextWindow: 131_072 }));
    expect(calls.filter((call) => call.commandId === "settings.setAgent").map((call) => call.input)).toEqual([
      { chat: { connectionId: "conn_flash", reasoningEffort: "max", contextWindow: 131_072 } },
    ]);
  });

  it("adds a catalogue model to the account when it is picked, and then talks to it in the current conversation", async () => {
    const { calls, picked, state } = host();
    render(<App />);
    const menu = await open();
    fireEvent.click(menu.getByTestId("chat-model-add-deepseek-v4-pro"));
    await waitFor(() => expect(state.sessionChoices.get("ses_shared")?.connectionId).toBe("conn_pro"));
    expect(picked.chat.connectionId).toBeNull();
    expect(calls.find((call) => call.commandId === "providers.add")?.input).toEqual({ providerRef: account.providerRef, accountId: account.id, models: ["deepseek-v4-pro"], services: [] });
    await waitFor(() => expect(screen.getByTestId("chat-model-summary").textContent).toBe("DeepSeek V4 Pro · 高 · 1M"));
    const again = await open();
    expect(again.queryByTestId("chat-model-add-deepseek-v4-pro")).toBeNull();
    expect(again.queryByTestId("chat-model-add-deepseek-flash")).toBeNull();
  });

  it("isolates model choices across two conversations and lets 设为默认 seed newly created conversations only (A-151, #195)", async () => {
    const prevWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
    try {
      const chatState = { connectionId: flash.id as string | null, reasoningEffort: null as string | null, contextWindow: null as number | null };
      const sessionChoices = new Map<string, { connectionId: string | null; reasoningEffort: string | null; contextWindow: number | null }>([
        ["ses_a", { connectionId: flash.id, reasoningEffort: "low", contextWindow: 65_536 }],
        ["ses_b", { connectionId: pro.id, reasoningEffort: "max", contextWindow: 131_072 }],
      ]);
      let currentSession = "ses_a";
      const titles: Record<string, string> = { ses_a: "对话甲", ses_b: "对话乙", ses_c: "对话丙" };
      const installed = installHost({
        facets: ["agent", "library", "settings", "plugins"],
        dock: { visible: true, tab: "chat" },
        overrides: {
          "settings.get": () => ({ needsSetup: false, recoveryJobs: [], aiRuntime: "native", connections: [flash, pro] }),
          "settings.getAgent": () => ({ chat: chatState, disabledTools: [] }),
          "settings.setAgent": (input) => { Object.assign(chatState, input.chat as object); return { chat: { ...chatState } }; },
          "providers.list": () => ({ providers: [], accounts: [] }),
          "conversation.current": () => ({ conversation: { sessionId: currentSession, title: titles[currentSession] ?? currentSession, runCount: 1 } }),
          "conversation.history": () => ({
            current: currentSession,
            items: Object.entries(titles)
              .filter(([id]) => id !== currentSession && sessionChoices.has(id))
              .map(([sessionId, title]) => ({ sessionId, title, excerpt: "", runCount: 1, updatedAt: "2026-01-01T00:00:00.000Z" })),
          }),
          "conversation.resume": (input) => {
            currentSession = String(input.sessionId);
            return { conversation: { sessionId: currentSession, title: titles[currentSession] ?? currentSession, runCount: 1 } };
          },
          "conversation.new": () => {
            currentSession = "ses_c";
            const seeded = { ...chatState };
            sessionChoices.set("ses_c", seeded);
            return { sessionId: "ses_c", title: "对话丙", kind: "shared", targetId: null, contextId: null, choice: seeded, reused: false };
          },
          "conversation.getChoice": (input) => ({ sessionId: String(input.sessionId), choice: sessionChoices.get(String(input.sessionId)) ?? null }),
          "conversation.setChoice": (input) => {
            const sid = String(input.sessionId);
            const next = { ...(sessionChoices.get(sid) ?? { connectionId: null, reasoningEffort: null, contextWindow: null }), ...(input.choice as object) };
            sessionChoices.set(sid, next);
            return { sessionId: sid, choice: next };
          },
        },
      });

      render(<App />);
      // Conversation A shows Flash · 低 · 64K.
      await waitFor(() => expect(screen.getByTestId("chat-model-summary").textContent).toBe("DeepSeek V4.1 Flash · 低 · 64K"));

      // Switch to Conversation B via dock topic bar -> shows Pro · 最高 · 128K.
      fireEvent.click(screen.getByTestId("conversation-history"));
      fireEvent.click(await screen.findByTestId("conversation-item-ses_b"));
      await waitFor(() => expect(screen.getByTestId("chat-model-summary").textContent).toBe("DeepSeek V4 Pro · 最高 · 128K"));

      // Click "设为默认" on B -> global default updates, then "+ 新对话" starts C with Pro · 最高 · 128K while A stays Flash · 低 · 64K.
      const menu = await open();
      fireEvent.click(menu.getByTestId("chat-model-set-default"));
      await waitFor(() => expect(chatState).toEqual({ connectionId: pro.id, reasoningEffort: "max", contextWindow: 131_072 }));
      fireEvent.click(screen.getByTestId("conversation-new"));
      await waitFor(() => expect(installed.of("conversation.new")).toHaveLength(1));
      await waitFor(() => expect(screen.getByTestId("chat-model-summary").textContent).toBe("DeepSeek V4 Pro · 最高 · 128K"));
      expect(sessionChoices.get("ses_a")).toEqual({ connectionId: flash.id, reasoningEffort: "low", contextWindow: 65_536 });
    } finally {
      Object.defineProperty(window, "innerWidth", { value: prevWidth, configurable: true });
    }
  });

  it("keeps pre-session model edits in draft state and persists them onto conversation.new on first send without mutating defaults or project settings (A-151, #195)", async () => {
    const prevWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
    try {
      const installed = installHost({
        facets: ["agent", "library", "settings", "plugins", "projects"],
        projects: [{ id: "prj_1", name: "项目甲" }],
        lastContext: "prj_1",
        dock: { visible: true, tab: "chat" },
        overrides: {
          "settings.get": () => ({ needsSetup: false, recoveryJobs: [], aiRuntime: "native", connections: [flash, pro] }),
          "settings.getAgent": () => ({ chat: { connectionId: flash.id, reasoningEffort: null, contextWindow: null }, disabledTools: [] }),
          "project.get": () => ({
            project: { id: "prj_1", name: "项目甲", goal: "", status: "active", modelConnectionId: pro.id, counts: {} },
            materials: [],
            terms: [],
            sessions: [],
          }),
          "conversation.current": () => ({ conversation: null }),
          "providers.list": () => ({ providers: [], accounts: [] }),
          "agent.send": (input) => ({ runId: "run_pre", status: "succeeded", sessionId: input.sessionId }),
        },
      });

      render(<App />);
      // Project has pro configured -> pre-session picker initially shows Pro.
      await waitFor(() => expect(screen.getByTestId("chat-model-summary").textContent).toBe("DeepSeek V4 Pro · 高 · 1M"));

      // Pick Flash + max + 128K BEFORE any conversation exists -> zero backend writes yet!
      let menu = await open();
      fireEvent.click(menu.getByTestId("chat-model-conn_flash"));
      menu = await open();
      fireEvent.click(menu.getByTestId("chat-effort-max"));
      menu = await open();
      fireEvent.click(menu.getByTestId("chat-window-131072"));
      await waitFor(() => expect(screen.getByTestId("chat-model-summary").textContent).toBe("DeepSeek V4.1 Flash · 最高 · 128K"));
      expect(installed.of("conversation.new")).toHaveLength(0);
      expect(installed.of("conversation.setChoice")).toHaveLength(0);
      expect(installed.of("project.update")).toHaveLength(0);
      expect(installed.of("settings.setAgent")).toHaveLength(0);

      // Sending the first message lazily creates the session carrying the pre-session choice!
      fireEvent.change(screen.getByTestId("agent-composer"), { target: { value: "第一句" } });
      fireEvent.click(screen.getByTestId("agent-send"));
      await waitFor(() => expect(installed.of("conversation.new")).toHaveLength(1));
      expect(installed.of("conversation.new")[0]!.input.choice).toEqual({
        connectionId: flash.id,
        reasoningEffort: "max",
        contextWindow: 131_072,
      });
      await waitFor(() => expect(installed.of("agent.send")).toHaveLength(1));
      expect(installed.of("project.update")).toHaveLength(0);
      expect(installed.of("settings.setAgent")).toHaveLength(0);
    } finally {
      Object.defineProperty(window, "innerWidth", { value: prevWidth, configurable: true });
    }
  });

  it("evaluates webSearchAvailable against the selected active connection rather than always the first text connection (US-07)", () => {
    const plain = { id: "conn_plain", purpose: "text", profile: { capabilities: ["tools"], dialect: "openai" }, account: { available: true } };
    const dsSearch = { id: "conn_ds", purpose: "text", modelId: "deepseek-flash", profile: { capabilities: ["tools", "web_search"], dialect: "deepseek" }, account: { available: true } };
    const dsNoSearch = { id: "conn_pro", purpose: "text", modelId: "deepseek-v4-pro", profile: { capabilities: ["tools", "reasoning"], dialect: "deepseek" }, account: { available: true } };
    const stalePro = { id: "conn_stale", purpose: "text", modelId: "deepseek-v4-pro", profile: { capabilities: ["tools", "web_search"], dialect: "deepseek" }, account: { available: true } };
    const disabledSearch = { id: "conn_search", purpose: "search", account: { available: false } };
    expect(webSearchAvailable([plain, dsSearch], dsSearch)).toBe(true);
    expect(webSearchAvailable([dsSearch, plain], plain)).toBe(false);
    expect(webSearchAvailable([dsSearch, plain], null)).toBe(false);
    expect(webSearchAvailable([dsSearch, dsNoSearch, disabledSearch], dsNoSearch)).toBe(false);
    // Main-process `providers.capabilities` takes precedence over connection fallback without relying on model names.
    expect(webSearchAvailable([dsSearch, stalePro, disabledSearch], stalePro, { webSearchAvailable: false })).toBe(false);
    expect(webSearchAvailable([plain], plain, { webSearchAvailable: true })).toBe(true);
  });

  it("uses the project's model override for web search availability without letting an in-flight global model override projectId (#92)", async () => {
    const prevWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
    try {
      const flashSearch = {
        ...flash,
        modelId: "deepseek-flash",
        profile: { ...profile, capabilities: ["tools", "reasoning", "web_search"] },
      };
      const proNoSearch = {
        ...pro,
        modelId: "deepseek-v4-pro",
        profile: { ...profile, capabilities: ["tools", "reasoning"] },
      };
      let projectModel: string | null = proNoSearch.id;
      const chatState = { connectionId: flashSearch.id as string | null, reasoningEffort: null as string | null, contextWindow: null as number | null };

      const installed = installHost({
        facets: ["agent", "library", "settings", "plugins", "metadata", "research", "projects"],
        projects: [{ id: "prj_1", name: "项目甲" }],
        lastContext: "prj_1",
        dock: { visible: true, tab: "chat" },
        overrides: {
          "settings.get": () => ({ needsSetup: false, recoveryJobs: [], aiRuntime: "native", connections: [flashSearch, proNoSearch] }),
          "settings.getAgent": () => ({ chat: chatState, disabledTools: [] }),
          "settings.setAgent": (input) => { Object.assign(chatState, input.chat as object); return { chat: chatState }; },
          "project.update": (input) => {
            if ("modelConnectionId" in input) projectModel = (input.modelConnectionId as string | null) ?? null;
            return { id: "prj_1", modelConnectionId: projectModel };
          },
          "providers.list": () => ({
            providers: [{ ref: account.providerRef, name: "DeepSeek", models: [] }],
            accounts: [{ id: account.id, providerRef: account.providerRef, available: true }],
          }),
          "providers.capabilities": (input) => {
            const pickedId = (input.connectionId as string | null | undefined)
              ?? (input.projectId === "prj_1" ? projectModel : null)
              ?? chatState.connectionId
              ?? flashSearch.id;
            const native = pickedId === flashSearch.id;
            return {
              hasAvailableTextModel: true,
              webSearchAvailable: native,
              nativeWebSearchAvailable: native,
              standaloneWebSearchAvailable: false,
              readUrlAvailable: native,
              speechAvailable: false,
              speechVoices: [],
              streamingTtsAvailable: false,
              fetchAvailable: false,
              ocrAvailable: false,
              filesAvailable: native,
              balanceAvailable: false,
              activeTextModelId: native ? "deepseek-flash" : "deepseek-v4-pro",
              activeTextDialect: "deepseek",
            };
          },
          "agent.send": (input) => ({ runId: "run_1", status: "succeeded", sessionId: input.sessionId ?? "ses_p1" }),
        },
      });

      // Defer `project.get` so we can verify `providers.capabilities` never sends the global `conn_flash` override while project model is loading.
      const baseManga = (window as unknown as { manga: { command: (payload: { commandId: string; input?: Record<string, unknown> }) => Promise<{ status: string; value?: unknown }> } }).manga;
      const origCommand = baseManga.command.bind(baseManga);
      const pendingProjectGets: Array<(value: { status: "ok"; value: unknown }) => void> = [];
      let releasedProjectGet = false;
      baseManga.command = async (payload) => {
        if (payload.commandId === "project.get" && payload.input?.projectId === "prj_1") {
          installed.calls.push({ commandId: payload.commandId, input: payload.input ?? {} });
          if (!releasedProjectGet) {
            return new Promise((resolve) => {
              pendingProjectGets.push(resolve);
            });
          }
          return {
            status: "ok",
            value: {
              project: { id: "prj_1", name: "项目甲", goal: "", status: "active", modelConnectionId: projectModel, counts: {} },
              materials: [],
              terms: [],
              sessions: [],
            },
          };
        }
        return origCommand(payload);
      };

      render(<App />);
      await waitFor(() => expect(installed.of("providers.capabilities").length).toBeGreaterThan(0));
      await waitFor(() => expect(pendingProjectGets.length).toBeGreaterThan(0));

      // 1. Before `project.get` resolves: `providers.capabilities` must NOT send global `conn_flash` to override `projectId: "prj_1"`.
      const capCallsBeforeLoad = installed.of("providers.capabilities");
      expect(capCallsBeforeLoad.some((call) => call.input.projectId === "prj_1" && call.input.connectionId === flashSearch.id)).toBe(false);
      expect(capCallsBeforeLoad.some((call) => call.input.projectId === "prj_1" && call.input.connectionId === null)).toBe(true);
      await waitFor(() => expect(screen.getByTestId("chat-pill-search").getAttribute("title")).toContain("搜索网页需要 DeepSeek 的对话模型或网页搜索服务"));

      // 2. Resolve `project.get` with `conn_pro`: picker shows DeepSeek V4 Pro, and 联网 send omits `web.search`.
      releasedProjectGet = true;
      const projectPayload = {
        status: "ok" as const,
        value: {
          project: { id: "prj_1", name: "项目甲", goal: "", status: "active", modelConnectionId: proNoSearch.id, counts: {} },
          materials: [],
          terms: [],
          sessions: [],
        },
      };
      while (pendingProjectGets.length) pendingProjectGets.shift()!(projectPayload);
      await waitFor(() => expect(screen.getByTestId("chat-model-summary").textContent).toContain("DeepSeek V4 Pro"));
      await waitFor(() => expect(installed.of("providers.capabilities").some((call) => call.input.projectId === "prj_1" && call.input.connectionId === proNoSearch.id)).toBe(true));

      fireEvent.click(screen.getByTestId("chat-pill-search"));
      fireEvent.change(screen.getByTestId("agent-composer"), { target: { value: "查一下资料" } });
      fireEvent.click(screen.getByTestId("agent-send"));
      await waitFor(() => expect(installed.of("agent.send")).toHaveLength(1));
      expect((installed.of("agent.send")[0]!.input.allowCommands as string[] | undefined) ?? []).not.toContain("web.search");

      // 3. Switch this conversation's model in picker to DeepSeek V4.1 Flash: project settings MUST NOT be mutated (`project.update` never called),
      //    while this conversation saves `conn_flash`, 联网 pill immediately gains web search, and next send includes `web.search` (A-151, #92).
      const menu = await open();
      fireEvent.click(menu.getByTestId("chat-model-conn_flash"));
      await waitFor(() => expect(screen.getByTestId("chat-model-summary").textContent).toContain("DeepSeek V4.1 Flash"));
      expect(installed.of("project.update")).toHaveLength(0);
      expect(installed.of("conversation.setChoice").some((call) => call.input.choice?.connectionId === flashSearch.id)).toBe(true);
      await waitFor(() => {
        const title = screen.getByTestId("chat-pill-search").getAttribute("title") ?? "";
        expect(title).toContain("搜索网页");
        expect(title).not.toContain("搜索网页需要 DeepSeek");
      });

      fireEvent.click(screen.getByTestId("chat-pill-search"));
      fireEvent.change(screen.getByTestId("agent-composer"), { target: { value: "再联网查一次" } });
      fireEvent.click(screen.getByTestId("agent-send"));
      await waitFor(() => expect(installed.of("agent.send")).toHaveLength(2));
      expect(installed.of("agent.send")[1]!.input.allowCommands).toContain("web.search");
    } finally {
      Object.defineProperty(window, "innerWidth", { value: prevWidth, configurable: true });
    }
  });

  it("treats disabled provider search connections as unavailable in ProjectPage context (#92)", async () => {
    const i18n = createTranslator("zh-CN");
    installHost({
      overrides: {
        "project.get": () => ({
          project: { id: "prj_1", name: "项目甲", goal: "", status: "active", modelConnectionId: null, counts: {} },
          materials: [],
          terms: [],
          sessions: [],
        }),
      },
    });
    const seen: Array<boolean | undefined> = [];
    const { rerender } = render(
      <ProjectPage
        t={i18n.t}
        formatDate={i18n.formatDate}
        projectId="prj_1"
        tab="excerpt"
        facets={new Set(["research"])}
        connections={[{ id: "s1", label: "DeepSeek Search", purpose: "search", account: { available: false } }]}
        version={0}
        focus={null}
        onFocus={() => undefined}
        onTab={() => undefined}
        onChanged={() => undefined}
        onOpenMaterial={() => undefined}
        onError={() => undefined}
        onNotice={() => undefined}
        renderTab={(_tab, ctx) => { seen.push(ctx.webSearch); return <div data-testid="probe-research">{String(ctx.webSearch)}</div>; }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("probe-research").textContent).toBe("false"));
    rerender(
      <ProjectPage
        t={i18n.t}
        formatDate={i18n.formatDate}
        projectId="prj_1"
        tab="excerpt"
        facets={new Set(["research"])}
        connections={[{ id: "s1", label: "DeepSeek Search", purpose: "search", account: { available: true } }]}
        version={0}
        focus={null}
        onFocus={() => undefined}
        onTab={() => undefined}
        onChanged={() => undefined}
        onOpenMaterial={() => undefined}
        onError={() => undefined}
        onNotice={() => undefined}
        renderTab={(_tab, ctx) => { seen.push(ctx.webSearch); return <div data-testid="probe-research">{String(ctx.webSearch)}</div>; }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("probe-research").textContent).toBe("true"));
    expect(seen.includes(false)).toBe(true);
    expect(seen.includes(true)).toBe(true);
  });
});
