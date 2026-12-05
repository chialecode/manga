/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import type { QuickTask } from "@manga/contracts/quick-tasks";
import { useChatView } from "../../apps/desktop/src/renderer/components/chat/chat-view.tsx";
import { MessageList, resetScrollMemory, type BubbleActions } from "../../apps/desktop/src/renderer/components/chat/messages.tsx";
import { Bubble } from "../../apps/desktop/src/renderer/components/chat/bubbles.tsx";
import type { StreamAgent, StreamItem } from "../../apps/desktop/src/renderer/hooks/use-session-stream.ts";
import type { ComposerState } from "../../apps/desktop/src/renderer/lib/types.ts";
import { readAloud, type SpeechMessage } from "../../apps/desktop/src/renderer/voice/read-aloud.ts";

const i18n = createTranslator("zh-CN");
const t = i18n.t;

const at = (index: number) => new Date(Date.UTC(2026, 10, 1) + index * 1000).toISOString();
const userItem = (id: string, text: string, idx: number): StreamItem => ({
  kind: "user",
  id,
  at: at(idx),
  runId: `run-${id}`,
  text,
  quickTask: null,
} as StreamItem);
const agentItem = (id: string, text: string, idx: number, extra: Partial<StreamAgent> = {}): StreamAgent => ({
  kind: "agent",
  id,
  at: at(idx),
  runId: `run-${id}`,
  status: "succeeded",
  text,
  reasoning: "",
  steps: [],
  proposals: [],
  citations: [],
  search: null,
  serverToolSteps: [],
  error: null,
  ...extra,
} as StreamAgent);

const QUICK_TASK: QuickTask = {
  id: "qt-summary",
  name: "总结要点",
  pages: ["chat"],
  template: "请总结刚才讨论的要点",
  sendMode: "send",
  includeFrame: false,
  includeLibrary: false,
  enabled: true,
  builtin: false,
  order: 0,
};

/** Stubs Web Audio worklet classes so the real `readAloud` singleton can enter loading/playing/paused/idle in jsdom. */
function installFakeAudio() {
  class FakeAudioWorkletNode {
    port = {
      onmessage: null as ((event: MessageEvent) => void) | null,
      postMessage: vi.fn(),
    };
    connect = vi.fn();
  }
  class FakeAudioContext {
    destination = {};
    audioWorklet = { addModule: vi.fn(async () => undefined) };
    suspend = vi.fn(async () => undefined);
    resume = vi.fn(async () => undefined);
    close = vi.fn(async () => undefined);
  }
  vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
  vi.stubGlobal("AudioContext", FakeAudioContext);
}

/** Shared across tests because the `readAloud` singleton subscribes to `window.manga.onSpeech` once per module lifetime. */
const speechListeners = new Set<(message: SpeechMessage) => void>();

/** Installs a fake `window.manga` host supporting `session.stream`, `quickTasks.list`, and read-aloud speech IPC. */
function installChatHost(initialItems: StreamItem[], quickTasks: QuickTask[] = [QUICK_TASK]) {
  let items = [...initialItems];
  const spokeIds: string[] = [];
  const stoppedIds: string[] = [];
  const sentPrompts: Array<{ text: string; quickTask?: { id: string | null; name: string } }> = [];

  (window as unknown as { manga: unknown }).manga = {
    async command(payload: { commandId: string; input?: Record<string, unknown> }) {
      if (payload.commandId === "session.stream") {
        return {
          status: "ok",
          value: {
            items,
            hasMore: false,
            session: { id: "ses-91", kind: "global", targetId: null, workId: null, resourceId: null },
          },
        };
      }
      if (payload.commandId === "quickTasks.list") {
        return { status: "ok", value: { tasks: quickTasks } };
      }
      return { status: "ok", value: {} };
    },
    onNotice: () => () => undefined,
    speak: (id: string) => { spokeIds.push(id); },
    stopSpeaking: (id: string) => { stoppedIds.push(id); },
    onSpeech: (listener: (message: SpeechMessage) => void) => {
      speechListeners.add(listener);
      return () => { speechListeners.delete(listener); };
    },
  };

  return {
    spokeIds,
    stoppedIds,
    sentPrompts,
    setItems(next: StreamItem[]) { items = [...next]; },
    append(...more: StreamItem[]) { items = [...items, ...more]; },
    emitSpeech(message: SpeechMessage) {
      for (const listener of [...speechListeners]) listener(message);
    },
  };
}

/** Simulates a laid-out scroll container in jsdom with adjustable content height and user scroll helpers. */
function mountLayout(node: HTMLElement, height = 300, initialContent = 2400) {
  let content = initialContent;
  let top = Math.max(0, content - height);
  Object.defineProperty(node, "clientHeight", { configurable: true, get: () => height });
  Object.defineProperty(node, "scrollHeight", { configurable: true, get: () => content });
  Object.defineProperty(node, "scrollTop", { configurable: true, get: () => top, set: (value: number) => { top = value; } });
  fireEvent.scroll(node);
  return {
    get content() { return content; },
    get top() { return top; },
    bottom() { return Math.max(0, content - height); },
    grow(delta: number) { content += delta; },
    shrinkAtBottom(delta: number) {
      content = Math.max(height, content - delta);
      // Browsers clamp scrollTop downward and emit a scroll event when content shrinks at the bottom.
      top = Math.min(top, Math.max(0, content - height));
      fireEvent.scroll(node);
    },
    async userScrollUp(nextTop: number) {
      fireEvent.wheel(node, { deltaY: -120 });
      top = nextTop;
      fireEvent.scroll(node);
      await new Promise((resolve) => setTimeout(resolve, 15));
    },
  };
}

function ChatHarness(props: {
  version: number;
  running?: boolean;
  onSendAgent: (input: { text: string; quickTask?: { id: string | null; name: string } }) => Promise<boolean>;
  onRetry?: (runId: string) => void;
}) {
  const [composer, setComposer] = useState<ComposerState>({ draft: "", images: [], files: [], allowNetwork: false, allowSemantic: false });
  const { pane } = useChatView({
    i18n,
    page: "chat",
    target: { sessionId: "ses-91", scope: { kind: "global" } },
    composer,
    patchComposer: (patch) => setComposer((current) => ({ ...current, ...patch })),
    updateComposer: (fn) => setComposer((current) => ({ ...current, ...fn(current) })),
    sendAgent: async (input) => {
      const ok = await props.onSendAgent({ text: input.text, quickTask: input.quickTask });
      if (ok) setComposer((current) => ({ ...current, draft: "" }));
      return ok;
    },
    running: props.running ?? false,
    version: props.version,
    bump: () => undefined,
    setError: () => undefined,
    setNotice: () => undefined,
    prepareImage: async () => null,
    contextId: null,
    formatDate: (v) => v,
    noModel: false,
    onSettings: () => undefined,
    onStop: () => undefined,
    onRetry: props.onRetry ?? (() => undefined),
    online: false,
    readAloud: true,
    onAttach: () => undefined,
    empty: null,
    wide: true,
  });
  return pane;
}

afterEach(() => {
  readAloud.stop();
  cleanup();
  resetScrollMemory();
  Reflect.deleteProperty(window, "manga");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("chat stick-to-bottom with read-aloud and continuous asking (#91)", () => {
  it("stays pinned to bottom across read-aloud playback, stop, shrink jitter, and continuous follow-up questions", async () => {
    installFakeAudio();
    const initial: StreamItem[] = [
      userItem("u1", "第一问", 1),
      agentItem("a1", "第一段回答内容，用于测试朗读后继续提问。", 2),
    ];
    const host = installChatHost(initial);
    let seq = 3;
    let triggerBump!: () => void;

    function Host() {
      const [version, setVersion] = useState(0);
      triggerBump = () => setVersion((v) => v + 1);
      return (
        <ChatHarness
          version={version}
          onSendAgent={async ({ text }) => {
            const id = `t${seq}`;
            host.sentPrompts.push({ text });
            host.append(
              userItem(`u-${id}`, text, seq++),
              agentItem(`a-${id}`, `针对「${text}」的新回答。`, seq++),
            );
            setVersion((v) => v + 1);
            return true;
          }}
        />
      );
    }

    render(<Host />);
    await waitFor(() => expect(screen.getByTestId("bubble-read-a1")).toBeTruthy());

    const logNode = screen.getByTestId("chat-log").firstElementChild as HTMLElement;
    const layout = mountLayout(logNode, 300, 2400);

    // 1. Click read-aloud on the newest answer -> transitions idle -> loading -> playing -> paused -> playing -> voice -> idle.
    fireEvent.click(screen.getByTestId("bubble-read-a1"));
    await waitFor(() => expect(screen.getByTestId("bubble-reading-a1")).toBeTruthy());
    await waitFor(() => expect(host.spokeIds.length).toBeGreaterThanOrEqual(1));

    act(() => {
      host.emitSpeech({ id: host.spokeIds[0]!, kind: "chunk", pcm: new Uint8Array(64) });
    });
    await waitFor(() => expect(screen.getByTestId("bubble-reading-a1").getAttribute("data-status")).toBe("playing"));

    fireEvent.click(screen.getByTestId("bubble-read-pause-a1"));
    await waitFor(() => expect(screen.getByTestId("bubble-read-resume-a1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("bubble-read-resume-a1"));
    await waitFor(() => expect(screen.getByTestId("bubble-read-pause-a1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("bubble-read-voice-a1"));
    await waitFor(() => expect(host.spokeIds.length).toBeGreaterThanOrEqual(2));

    // Stop read-aloud and also simulate a height shrink clamp at the bottom (the exact trigger that tripped use-stick-to-bottom).
    fireEvent.click(screen.getByTestId("bubble-read-stop-a1"));
    await waitFor(() => expect(screen.getByTestId("bubble-read-a1")).toBeTruthy());
    act(() => { layout.shrinkAtBottom(28); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); });

    // 2. Ask a follow-up question right after read-aloud: list must stay pinned to the new bottom, never showing chat-scroll-bottom.
    const input = screen.getByTestId("agent-composer") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "第二问：继续分析" } });
    layout.grow(360);
    fireEvent.click(screen.getByTestId("agent-send"));
    await waitFor(() => expect(screen.getByTestId("bubble-read-a-t3")).toBeTruthy());
    expect(logNode.scrollTop).toBe(layout.bottom());
    expect(screen.queryByTestId("chat-scroll-bottom")).toBeNull();

    // 3. Stream/append growth on the new answer continues following the bottom without clicking "回到底部".
    layout.grow(240);
    act(() => {
      host.append(agentItem("a-extra", "补充段落。", seq++));
      triggerBump();
    });
    await waitFor(() => expect(screen.getByTestId("bubble-read-a-extra")).toBeTruthy());
    expect(logNode.scrollTop).toBe(layout.bottom());
    expect(screen.queryByTestId("chat-scroll-bottom")).toBeNull();
  });

  it("re-pins to bottom on normal send, quick task, retry, and scroll-bottom button even after user scrolled up", async () => {
    const initial: StreamItem[] = [
      userItem("u1", "历史问题", 1),
      agentItem("a1", "历史回答", 2),
      agentItem("a-err", "", 3, { status: "failed", error: { code: "UNKNOWN", message: "network" } }),
    ];
    const host = installChatHost(initial, [QUICK_TASK]);
    const onRetry = vi.fn();
    let seq = 4;
    let triggerBump!: () => void;

    function Host() {
      const [version, setVersion] = useState(0);
      triggerBump = () => setVersion((v) => v + 1);
      return (
        <ChatHarness
          version={version}
          onRetry={onRetry}
          onSendAgent={async ({ text, quickTask }) => {
            const id = `q${seq}`;
            host.sentPrompts.push({ text, quickTask });
            host.append(
              userItem(`u-${id}`, text, seq++),
              agentItem(`a-${id}`, `回复：${text}`, seq++),
            );
            setVersion((v) => v + 1);
            return true;
          }}
        />
      );
    }

    render(<Host />);
    await waitFor(() => expect(screen.getByTestId("bubble-retry-a-err")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("quick-qt-summary")).toBeTruthy());

    const logNode = screen.getByTestId("chat-log").firstElementChild as HTMLElement;
    const layout = mountLayout(logNode, 300, 3000);

    // Scroll far up so `escapedFromLock = true` and `chat-scroll-bottom` appears.
    await act(async () => { await layout.userScrollUp(400); });
    await waitFor(() => expect(screen.getByTestId("chat-scroll-bottom")).toBeTruthy());

    // A. Sending a normal message re-pins and clears lock escape so subsequent streaming growth also sticks.
    fireEvent.change(screen.getByTestId("agent-composer"), { target: { value: "新提问" } });
    layout.grow(300);
    fireEvent.click(screen.getByTestId("agent-send"));
    await waitFor(() => expect(screen.getByTestId("bubble-agent-a-q4")).toBeTruthy());
    expect(logNode.scrollTop).toBe(layout.bottom());
    await waitFor(() => expect(screen.queryByTestId("chat-scroll-bottom")).toBeNull());

    layout.grow(220);
    act(() => {
      host.append(agentItem("a-stream-1", "流式续写一", seq++));
      triggerBump();
    });
    await waitFor(() => expect(screen.getByTestId("bubble-agent-a-stream-1")).toBeTruthy());
    expect(logNode.scrollTop).toBe(layout.bottom());

    // B. Scroll up again, then click a quick task -> must re-pin and follow growth.
    await act(async () => { await layout.userScrollUp(350); });
    await waitFor(() => expect(screen.getByTestId("chat-scroll-bottom")).toBeTruthy());

    layout.grow(320);
    fireEvent.click(screen.getByTestId("quick-qt-summary"));
    await waitFor(() => expect(host.sentPrompts.some((p) => p.quickTask?.id === "qt-summary")).toBe(true));
    await waitFor(() => expect(logNode.scrollTop).toBe(layout.bottom()));
    await waitFor(() => expect(screen.queryByTestId("chat-scroll-bottom")).toBeNull());

    layout.grow(180);
    act(() => {
      host.append(agentItem("a-stream-2", "快捷任务流式续写", seq++));
      triggerBump();
    });
    await waitFor(() => expect(screen.getByTestId("bubble-agent-a-stream-2")).toBeTruthy());
    expect(logNode.scrollTop).toBe(layout.bottom());

    // C. Scroll up again, click the scroll-to-bottom pill -> re-pins AND follows later growth (escapedFromLock cleared).
    await act(async () => { await layout.userScrollUp(300); });
    const pill = await screen.findByTestId("chat-scroll-bottom");
    fireEvent.click(pill);
    await waitFor(() => expect(logNode.scrollTop).toBe(layout.bottom()));
    await waitFor(() => expect(screen.queryByTestId("chat-scroll-bottom")).toBeNull());

    layout.grow(260);
    act(() => {
      host.append(agentItem("a-stream-3", "回到底部后的新消息", seq++));
      triggerBump();
    });
    await waitFor(() => expect(screen.getByTestId("bubble-agent-a-stream-3")).toBeTruthy());
    expect(logNode.scrollTop).toBe(layout.bottom());

    // D. Scroll up again, click Retry on a failed reply -> re-pins to bottom.
    await act(async () => { await layout.userScrollUp(250); });
    await waitFor(() => expect(screen.getByTestId("chat-scroll-bottom")).toBeTruthy());
    fireEvent.click(screen.getByTestId("bubble-retry-a-err"));
    expect(onRetry).toHaveBeenCalledWith("run-a-err");
    await waitFor(() => expect(logNode.scrollTop).toBe(layout.bottom()));
  });

  it("still unpins when the user explicitly scrolls upward via wheel while streaming", async () => {
    const baseActions: BubbleActions = {
      onJumpNote: () => undefined, onJumpVoice: () => undefined, onEditNote: async () => true, onDeleteNote: async () => undefined,
      onQuoteNote: () => undefined, onOpenRecording: () => undefined, onRetry: () => undefined,
    };
    const items = [userItem("u1", "问", 1), agentItem("a1", "答", 2, { status: "running" })];
    const view = render(<MessageList t={t} items={items} hasMore={false} onOlder={() => undefined} actions={baseActions} empty={null} formatDate={String} streaming />);
    const logNode = screen.getByTestId("chat-log").firstElementChild as HTMLElement;
    const layout = mountLayout(logNode, 300, 2000);
    expect(logNode.scrollTop).toBe(1700);

    await act(async () => { await layout.userScrollUp(500); });
    layout.grow(240);
    view.rerender(<MessageList t={t} items={[items[0]!, agentItem("a1", "答得更长了", 2, { status: "running" })]} hasMore={false} onOlder={() => undefined} actions={baseActions} empty={null} formatDate={String} streaming />);
    expect(logNode.scrollTop).toBe(500);
  });

  it("reserves fixed single-row height for bubble action controls and read-aloud states without wrapping (#91)", async () => {
    installFakeAudio();
    const host = installChatHost([]);
    const baseActions: BubbleActions = {
      onJumpNote: () => undefined, onJumpVoice: () => undefined, onEditNote: async () => true, onDeleteNote: async () => undefined,
      onQuoteNote: () => undefined, onOpenRecording: () => undefined, onRetry: () => undefined,
      readAloud: true,
    };

    // Streaming -> finished -> read-aloud active -> read-aloud error all keep the same reserved action bar container.
    const view = render(<Bubble t={t} item={agentItem("ag-h", "生成中", 1, { status: "running" })} actions={baseActions} formatDate={String} />);
    const bar = screen.getByTestId("bubble-actions-ag-h");
    expect(bar.getAttribute("data-empty")).toBe("true");

    view.rerender(<Bubble t={t} item={agentItem("ag-h", "已完成回答", 1, { status: "succeeded" })} actions={baseActions} formatDate={String} />);
    expect(screen.getByTestId("bubble-actions-ag-h").getAttribute("data-empty")).toBeNull();
    expect(screen.getByTestId("bubble-read-ag-h").closest('[data-testid="bubble-actions-ag-h"]')).toBeTruthy();

    fireEvent.click(screen.getByTestId("bubble-read-ag-h"));
    await waitFor(() => expect(screen.getByTestId("bubble-reading-ag-h")).toBeTruthy());
    await waitFor(() => expect(host.spokeIds.length).toBeGreaterThanOrEqual(1));
    expect(screen.getByTestId("bubble-reading-ag-h").closest('[data-testid="bubble-actions-ag-h"]')).toBeTruthy();

    act(() => {
      host.emitSpeech({ id: host.spokeIds[0]!, kind: "error", error: { code: "UNKNOWN", message: "boom" } });
    });
    await waitFor(() => expect(screen.getByTestId("bubble-read-error-ag-h")).toBeTruthy());
    expect(screen.getByTestId("bubble-read-retry-ag-h").classList.contains("bubble-action-btn")).toBe(true);

    // Styles reserve fixed single-row height on action rows and read-aloud controls to prevent wrap/height jumps.
    const chatCss = readFileSync("apps/desktop/src/renderer/styles-chat.css", "utf8");
    const wsCss = readFileSync("apps/desktop/src/renderer/styles-workspace.css", "utf8");
    expect(chatCss).toMatch(/\.bubble-agent-actions\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*height:\s*28px;[^}]*overflow-y: hidden;/s);
    expect(chatCss).toMatch(/\.bubble-action-btn\s*\{[^}]*height:\s*26px;[^}]*white-space:\s*nowrap;/s);
    expect(chatCss).toMatch(/\.bubble-user-tools\s*\{[^}]*height:\s*28px;/);
    expect(wsCss).toMatch(/\.bubble-actions\s*\{[^}]*min-height:\s*28px;/);
    expect(wsCss).toMatch(/\.read-aloud\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*height:\s*26px;/);
  });
});
