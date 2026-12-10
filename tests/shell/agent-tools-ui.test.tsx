/** @vitest-environment jsdom */
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import { DEFAULT_AGENT_LIMITS, DEFAULT_AGENT_MEDIA_SETTINGS, DEFAULT_AGENT_TRACE_SETTINGS, type AgentToolCatalogItem } from "@manga/contracts/models";
import { AgentPage } from "../../apps/desktop/src/renderer/pages/settings/agent-page.tsx";
import { Composer, type ComposerProps } from "../../apps/desktop/src/renderer/components/chat/composer.tsx";
import { useAgent } from "../../apps/desktop/src/renderer/workspace/agent.tsx";
import { ServicesProvider, type Services } from "../../apps/desktop/src/renderer/workspace/services.tsx";
import { contextSurface } from "../../apps/desktop/src/renderer/agent-surface.ts";
import { networkSwitchFor } from "../../apps/desktop/src/renderer/components/chat/chat-view.tsx";

const i18n = createTranslator("zh-CN");
const t = i18n.t;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SAMPLE_TOOLS: AgentToolCatalogItem[] = [
  { id: "library.find", group: "reading", scope: "global", requiresApproval: false, moduleId: "manga.library", moduleEnabled: true, enabled: true },
  { id: "danmaku.around", group: "reading", scope: "global", requiresApproval: false, moduleId: "manga.danmaku", moduleEnabled: false, enabled: true },
  { id: "notes.create", group: "notes", scope: "global", requiresApproval: false, moduleId: "manga.notes", moduleEnabled: true, enabled: true },
  { id: "whiteboard.edit", group: "creative", scope: "project", requiresApproval: false, moduleId: "manga.whiteboard", moduleEnabled: true, enabled: true },
  { id: "proposal.delete", group: "proposals", scope: "project", requiresApproval: true, moduleId: "manga.projects", moduleEnabled: true, enabled: true },
  { id: "metadata.search", group: "optIn", scope: "opt_in", requiresApproval: false, moduleId: "manga.metadata", moduleEnabled: true, enabled: true },
  { id: "web.search", group: "optIn", scope: "opt_in", requiresApproval: false, moduleId: "manga.research", moduleEnabled: true, enabled: true },
];

function installAgentSettingsHost(initialDisabled: string[] = []) {
  const calls: Array<{ commandId: string; input: Record<string, unknown> }> = [];
  let disabledTools = [...initialDisabled];
  const buildResponse = () => ({
    limits: DEFAULT_AGENT_LIMITS,
    trace: DEFAULT_AGENT_TRACE_SETTINGS,
    media: DEFAULT_AGENT_MEDIA_SETTINGS,
    disabledTools: [...disabledTools],
    tools: SAMPLE_TOOLS.map((tool) => ({ ...tool, enabled: !disabledTools.includes(tool.id) })),
  });
  (window as unknown as { manga: unknown }).manga = {
    async command(payload: { commandId: string; input?: Record<string, unknown> }) {
      const input = payload.input ?? {};
      calls.push({ commandId: payload.commandId, input });
      switch (payload.commandId) {
        case "settings.getAgent":
          return { status: "ok", value: buildResponse() };
        case "settings.setAgent": {
          if (Array.isArray(input.disabledTools)) {
            disabledTools = [...new Set(input.disabledTools as string[])];
          }
          return { status: "ok", value: buildResponse() };
        }
        case "agent.trace.stats":
          return { status: "ok", value: { count: 0, bytes: 0 } };
        default:
          return { status: "ok", value: {} };
      }
    },
    onNotice: () => () => undefined,
  };
  return { calls, getDisabled: () => [...disabledTools] };
}

describe("Settings › 智能体 tools catalog and switches", () => {
  it("lists tools by Chinese group with descriptions, scope badges, disabled-module badge, toggle persistence, and restore-defaults", async () => {
    const host = installAgentSettingsHost();
    const onNotice = vi.fn();
    render(<AgentPage t={t} onError={vi.fn()} onNotice={onNotice} />);

    // Waits for catalog load and renders all 5 logical groups with enabled summary.
    const section = await screen.findByTestId("agent-tools");
    expect(within(section).getByTestId("agent-tools-summary").textContent).toBe("已启用 7 / 7");
    expect(screen.queryByTestId("agent-tools-reset")).toBeNull();

    expect(screen.getByTestId("agent-tools-group-reading").textContent).toContain("阅读与素材");
    expect(screen.getByTestId("agent-tools-group-notes").textContent).toContain("笔记与记录");
    expect(screen.getByTestId("agent-tools-group-creative").textContent).toContain("项目与创作");
    expect(screen.getByTestId("agent-tools-group-proposals").textContent).toContain("待审操作");
    expect(screen.getByTestId("agent-tools-group-optIn").textContent).toContain("按次勾选扩展工具");

    // Human-readable Chinese name, description, monospace ID, and badges.
    const notesRow = screen.getByTestId("agent-tool-row-notes.create");
    expect(notesRow.textContent).toContain("创建笔记");
    expect(notesRow.textContent).toContain("notes.create");
    expect(screen.getByTestId("agent-tool-badge-project-whiteboard.edit").textContent).toBe("项目内");
    expect(screen.getByTestId("agent-tool-badge-approval-proposal.delete").textContent).toBe("需确认");
    expect(screen.getByTestId("agent-tool-badge-optin-web.search").textContent).toBe("按次勾选");
    expect(screen.getByTestId("agent-tool-badge-module-off-danmaku.around").textContent).toBe("模块已停用");

    // Accessible switch toggles off `notes.create` and persists via `settings.setAgent`.
    const notesSwitch = screen.getByTestId("agent-tool-toggle-notes.create");
    expect(notesSwitch.getAttribute("role")).toBe("switch");
    expect(notesSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(notesSwitch);

    await waitFor(() => expect(notesSwitch.getAttribute("aria-checked")).toBe("false"));
    expect(host.calls.filter((call) => call.commandId === "settings.setAgent").at(-1)?.input).toEqual({
      disabledTools: ["notes.create"],
    });
    expect(screen.getByTestId("agent-tools-summary").textContent).toBe("已启用 6 / 7");
    expect(screen.getByTestId("agent-tools-group-count-notes").textContent).toBe("0 / 1");

    // "恢复默认" appears once any tool is disabled and re-enables everything on click.
    const resetBtn = screen.getByTestId("agent-tools-reset");
    expect(resetBtn.textContent).toBe("恢复默认");
    fireEvent.click(resetBtn);

    await waitFor(() => expect(screen.queryByTestId("agent-tools-reset")).toBeNull());
    expect(notesSwitch.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("agent-tools-summary").textContent).toBe("已启用 7 / 7");
    expect(host.getDisabled()).toEqual([]);
    expect(onNotice).toHaveBeenCalledWith("已恢复全部工具为启用状态");
  });

  it("supports searching, filtering, collapsing tool groups, pill switch on media retention, and jumping to Usage", async () => {
    installAgentSettingsHost(["notes.create"]);
    const onGoto = vi.fn();
    render(<AgentPage t={t} onGoto={onGoto} onError={vi.fn()} onNotice={vi.fn()} />);

    await screen.findByTestId("agent-tools");
    expect(screen.getByTestId("agent-media-forever").getAttribute("role")).toBe("switch");

    fireEvent.click(screen.getByTestId("agent-goto-usage"));
    expect(onGoto).toHaveBeenCalledExactlyOnceWith("usage");

    // Filter to disabled tools only.
    fireEvent.click(screen.getByTestId("agent-tools-filter-disabled"));
    expect(screen.getByTestId("agent-tool-row-notes.create")).toBeTruthy();
    expect(screen.queryByTestId("agent-tool-row-library.find")).toBeNull();

    // Filter to approval-required tools.
    fireEvent.click(screen.getByTestId("agent-tools-filter-approval"));
    expect(screen.getByTestId("agent-tool-row-proposal.delete")).toBeTruthy();
    expect(screen.queryByTestId("agent-tool-row-notes.create")).toBeNull();

    // Reset filter and search by tool id.
    fireEvent.click(screen.getByTestId("agent-tools-filter-all"));
    fireEvent.change(screen.getByTestId("agent-tools-search"), { target: { value: "whiteboard.edit" } });
    expect(screen.getByTestId("agent-tool-row-whiteboard.edit")).toBeTruthy();
    expect(screen.queryByTestId("agent-tool-row-library.find")).toBeNull();

    // Clear search and collapse/expand all groups.
    fireEvent.change(screen.getByTestId("agent-tools-search"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("agent-tools-collapse-all"));
    expect(screen.queryByTestId("agent-tool-row-library.find")).toBeNull();
    fireEvent.click(screen.getByTestId("agent-tools-collapse-all"));
    expect(screen.getByTestId("agent-tool-row-library.find")).toBeTruthy();
  });
});

describe("tools turned off in 设置 › 智能体, in the chat (A-146: one 联网 switch, the \"+\" only adds attachments)", () => {
  function ComposerHarness(props: { off: { webSearch?: boolean; webpage?: boolean; online?: boolean }; semanticOff?: boolean }) {
    const [allowNetwork, setAllowNetwork] = useState(false);
    const composerProps: ComposerProps = {
      t,
      value: "",
      onChange: () => undefined,
      mode: "ask",
      onMode: () => undefined,
      tags: [],
      images: [],
      onRemoveTag: () => undefined,
      onRemoveImage: () => undefined,
      quick: [],
      onQuick: () => undefined,
      noModel: false,
      onSettings: () => undefined,
      running: false,
      onStop: () => undefined,
      onSend: () => undefined,
      sending: false,
      plus: { attach: null, semantic: true, allowSemantic: true, semanticDisabledInSettings: props.semanticOff },
      onAttach: () => undefined,
      onToggleSemantic: () => undefined,
      network: networkSwitchFor(t, { webSearch: true, webpage: true, online: true }, allowNetwork, () => setAllowNetwork((on) => !on), props.off),
      mic: null,
    };
    return <Composer {...composerProps} />;
  }

  it("the 联网 switch leaves out what was turned off and says where; semantic search in \"+\" is shown off; no tool entry in \"+\"", () => {
    const { unmount } = render(<ComposerHarness off={{ webSearch: true, online: true }} semanticOff />);
    const pill = screen.getByTestId("chat-pill-search") as HTMLButtonElement;
    expect(pill.disabled).toBe(false);
    expect(pill.title).toContain("本次可以联网：读取网页并存进本项目");
    expect(pill.title).not.toContain("本次可以联网：搜索网页");
    expect(pill.title).toContain("已在设置 › 智能体中停用：搜索网页、查作品资料（Bangumi）");
    // A stale tick of semantic search does not show as a tag while it is off.
    expect(screen.queryByTestId("chat-opt-in-semantic")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-plus"));
    const semantic = screen.getByTestId("chat-plus-semantic") as HTMLButtonElement;
    expect(semantic.disabled).toBe(true);
    expect(semantic.textContent).toContain("已在设置 › 智能体中停用");
    expect(screen.queryByTestId("chat-plus-tools")).toBeNull();
    unmount();

    // Everything turned off: the switch cannot be used and its hover text says why.
    render(<ComposerHarness off={{ webSearch: true, webpage: true, online: true }} />);
    const none = screen.getByTestId("chat-pill-search") as HTMLButtonElement;
    expect(none.disabled).toBe(true);
    expect(none.title).toBe("已在设置 › 智能体中停用：搜索网页、读取网页并存进本项目、查作品资料（Bangumi）");
  });

  it("the 联网 switch's hover text when search is unavailable here and also turned off: only that it was turned off", () => {
    const network = networkSwitchFor(t, { webSearch: false, online: true }, false, () => undefined, { webSearch: true });
    expect(network).toMatchObject({ allows: ["查作品资料（Bangumi）"], webSearch: false, missing: "已在设置 › 智能体中停用：搜索网页" });
    expect(networkSwitchFor(t, { webSearch: false, online: true }, false, () => undefined)?.missing).toBe("搜索网页需要 DeepSeek 的对话模型或网页搜索服务");
  });

  it("the agent pane reads what is turned off and sends the 联网 switch without it", async () => {
    const off = ["web.search"];
    const sent: Array<Record<string, unknown>> = [];
    (window as unknown as { manga: unknown }).manga = {
      async command(payload: { commandId: string; input?: Record<string, unknown> }) {
        if (payload.commandId === "agent.send") sent.push(payload.input ?? {});
        if (payload.commandId === "settings.getAgent") {
          return {
            status: "ok",
            value: {
              limits: DEFAULT_AGENT_LIMITS,
              trace: DEFAULT_AGENT_TRACE_SETTINGS,
              media: DEFAULT_AGENT_MEDIA_SETTINGS,
              chat: { connectionId: null, reasoningEffort: null, contextWindow: null },
              disabledTools: off,
              tools: SAMPLE_TOOLS,
            },
          };
        }
        if (payload.commandId === "providers.capabilities") {
          return {
            status: "ok",
            value: {
              hasAvailableTextModel: true,
              webSearchAvailable: true,
              nativeWebSearchAvailable: true,
              standaloneWebSearchAvailable: false,
              readUrlAvailable: true,
              speechAvailable: false,
              speechVoices: [],
              streamingTtsAvailable: false,
              fetchAvailable: false,
              ocrAvailable: false,
              filesAvailable: false,
              balanceAvailable: false,
              activeTextModelId: "deepseek-flash",
              activeTextDialect: "deepseek",
            },
          };
        }
        if (payload.commandId === "conversation.current") return { status: "ok", value: { conversation: { sessionId: "ses_1" } } };
        if (payload.commandId === "session.stream") return { status: "ok", value: { items: [], hasMore: false } };
        if (payload.commandId === "quickTasks.list") return { status: "ok", value: { tasks: [] } };
        if (payload.commandId === "providers.list") return { status: "ok", value: { providers: [], accounts: [], offered: [] } };
        if (payload.commandId === "connections.list") return { status: "ok", value: [] };
        return { status: "ok", value: {} };
      },
      onNotice: () => () => undefined,
      onAgentStream: () => () => undefined,
    };

    const services = {
      i18n,
      t,
      host: { writable: true } as unknown as Services["host"],
      facets: new Set(["library", "notes", "agent", "metadata", "research"]),
      shell: { spoilerGuard: true } as unknown as Services["shell"],
      currentContext: null,
      settings: { connections: [{ id: "c1", purpose: "text", label: "M", modelId: "deepseek-flash", profile: { capabilities: ["tools", "web_search"], dialect: "deepseek" } }] },
      workspace: { resources: [], runs: [] },
      setError: vi.fn(),
      setNotice: vi.fn(),
      refresh: vi.fn(async () => undefined),
      shelfKey: 0,
      bump: vi.fn(),
      projectsVersion: 0,
      changedProjects: vi.fn(),
      voiceOn: false,
      recorder: null as unknown as Services["recorder"],
      keyBindings: { table: {} } as unknown as Services["keyBindings"],
      conversationVersion: 0,
      conversationsChanged: vi.fn(),
      listsVersion: 0,
      open: {
        settings: vi.fn(),
        newConversation: vi.fn(async () => undefined),
        resumeConversation: vi.fn(async () => undefined),
        anchor: vi.fn(async () => undefined),
      } as unknown as Services["open"],
    } as unknown as Services;

    function AgentHarness() {
      const handle = useAgent(contextSurface(null));
      return <>{handle.pane}</>;
    }

    render(
      <ServicesProvider value={services}>
        <AgentHarness />
      </ServicesProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("chat-pill-search").getAttribute("title")).toContain("已在设置 › 智能体中停用：搜索网页"));
    const pill = screen.getByTestId("chat-pill-search") as HTMLButtonElement;
    expect(pill.title).toContain("本次可以联网：查作品资料（Bangumi）");
    fireEvent.click(pill);
    fireEvent.change(screen.getByTestId("agent-composer"), { target: { value: "这部作品的导演是谁" } });
    fireEvent.click(screen.getByTestId("agent-send"));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.allowCommands).toEqual(["metadata.search"]);
  });
});
