/** @vitest-environment jsdom */
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import type { StreamVoice } from "@manga/contracts";
import { Bubble, type BubbleActions } from "../../apps/desktop/src/renderer/components/chat/bubbles.tsx";
import { useChatView } from "../../apps/desktop/src/renderer/components/chat/chat-view.tsx";
import { RecordsPage, type RecordItem } from "../../apps/desktop/src/renderer/pages/settings/records-page.tsx";
import type { ComposerState } from "../../apps/desktop/src/renderer/lib/types.ts";

const i18n = createTranslator("zh-CN");
const t = i18n.t;

function makeVoice(patch: Partial<StreamVoice> = {}): StreamVoice {
  return {
    kind: "voice",
    id: "cap_1",
    at: "2026-11-28T10:00:00.000Z",
    stage: "done",
    audioState: "retained",
    playable: true,
    durationMs: 12_000,
    text: "这一段伏笔非常关键",
    segments: { total: 1, done: 1, failed: 0, pending: 0 },
    sources: [],
    resourceId: "res_1",
    ...patch,
  };
}

function baseActions(overrides: Partial<BubbleActions> = {}): BubbleActions {
  return {
    onJumpNote: () => undefined,
    onJumpVoice: () => undefined,
    onEditNote: async () => true,
    onDeleteNote: async () => undefined,
    onQuoteNote: () => undefined,
    onOpenRecording: () => undefined,
    onRetry: () => undefined,
    onCleanVoice: async () => true,
    onDeleteVoice: async () => true,
    ...overrides,
  };
}

beforeEach(() => {
  window.HTMLMediaElement.prototype.play = vi.fn(async () => undefined);
  window.HTMLMediaElement.prototype.pause = vi.fn(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("VoiceBubble prominent audio cleanup and delete", () => {
  it("shows prominent 清理音频 button (not hidden in hover-only bubble-tools) and confirms before cleaning", async () => {
    const cleaned: string[] = [];
    render(
      <Bubble
        t={t}
        item={makeVoice({ audioState: "retained", playable: true })}
        actions={baseActions({ onCleanVoice: async (v) => { cleaned.push(v.id); return true; } })}
        formatDate={() => "11月28日 10:00"}
      />,
    );

    const cleanBtn = screen.getByTestId("bubble-voice-clean-cap_1");
    expect(cleanBtn.textContent).toContain("清理音频");
    expect(cleanBtn.className).toContain("voice-clean-button");
    expect(cleanBtn.closest(".bubble-tools")).toBeNull();
    expect(screen.queryByTestId("bubble-voice-cleaned-cap_1")).toBeNull();

    // Two-step inline confirmation with cancel.
    fireEvent.click(cleanBtn);
    expect(cleaned).toEqual([]);
    const confirmBox = screen.getByTestId("bubble-voice-clean-confirm-box-cap_1");
    expect(confirmBox.getAttribute("role")).toBe("alertdialog");
    expect(screen.getByTestId("bubble-voice-clean-confirm-cap_1").textContent).toBe("确认清理音频（保留文字）");

    fireEvent.click(screen.getByTestId("bubble-voice-clean-cancel-cap_1"));
    expect(screen.queryByTestId("bubble-voice-clean-confirm-box-cap_1")).toBeNull();
    expect(cleaned).toEqual([]);

    // Confirm triggers cleanup.
    fireEvent.click(screen.getByTestId("bubble-voice-clean-cap_1"));
    fireEvent.click(screen.getByTestId("bubble-voice-clean-confirm-cap_1"));
    await waitFor(() => expect(cleaned).toEqual(["cap_1"]));
  });

  it("shows prominent 清理音频 for staged pending audio, and renders 音频已清理 badge while preserving transcript after cleanup", () => {
    const { rerender } = render(
      <Bubble
        t={t}
        item={makeVoice({ stage: "awaiting_asr", audioState: "staged", playable: false })}
        actions={baseActions()}
        formatDate={() => "11月28日 10:00"}
      />,
    );
    expect((screen.getByTestId("bubble-voice-clean-cap_1") as HTMLButtonElement).disabled).toBe(false);

    // While actively transcribing, button stays visible but disabled so user sees status cleanly.
    rerender(
      <Bubble
        t={t}
        item={makeVoice({ stage: "transcribing", audioState: "staged", playable: false })}
        actions={baseActions()}
        formatDate={() => "11月28日 10:00"}
      />,
    );
    expect((screen.getByTestId("bubble-voice-clean-cap_1") as HTMLButtonElement).disabled).toBe(true);

    // After cleanup, badge is shown, play & clean buttons disappear, and transcript stays intact.
    rerender(
      <Bubble
        t={t}
        item={makeVoice({ stage: "done", audioState: "cleaned", playable: false, text: "保留下来的转写文字" })}
        actions={baseActions()}
        formatDate={() => "11月28日 10:00"}
      />,
    );
    expect(screen.queryByTestId("bubble-voice-clean-cap_1")).toBeNull();
    expect(screen.queryByTestId("bubble-voice-play-cap_1")).toBeNull();
    expect(screen.getByTestId("bubble-voice-cleaned-cap_1").textContent).toBe("音频已清理");
    expect(screen.getByTestId("bubble-voice-text-cap_1").textContent).toBe("保留下来的转写文字");
  });

  it("supports two-step inline delete confirmation and disables delete while actively recording", async () => {
    const deleted: string[] = [];
    const { rerender } = render(
      <Bubble
        t={t}
        item={makeVoice({ stage: "recording", audioState: "staged", playable: false })}
        actions={baseActions({ onDeleteVoice: async (v) => { deleted.push(v.id); return true; } })}
        formatDate={() => "11月28日 10:00"}
      />,
    );

    const recordingDeleteBtn = screen.getByTestId("bubble-voice-delete-cap_1") as HTMLButtonElement;
    expect(recordingDeleteBtn.disabled).toBe(true);
    expect(screen.queryByTestId("bubble-voice-clean-cap_1")).toBeNull();

    // Starting stage also disables delete.
    rerender(
      <Bubble
        t={t}
        item={makeVoice({ stage: "starting", audioState: "staged", playable: false })}
        actions={baseActions({ onDeleteVoice: async (v) => { deleted.push(v.id); return true; } })}
        formatDate={() => "11月28日 10:00"}
      />,
    );
    expect((screen.getByTestId("bubble-voice-delete-cap_1") as HTMLButtonElement).disabled).toBe(true);

    // Finished recording enables delete with danger confirmation + cancel.
    rerender(
      <Bubble
        t={t}
        item={makeVoice({ stage: "done", audioState: "retained", playable: true })}
        actions={baseActions({ onDeleteVoice: async (v) => { deleted.push(v.id); return true; } })}
        formatDate={() => "11月28日 10:00"}
      />,
    );
    const deleteBtn = screen.getByTestId("bubble-voice-delete-cap_1") as HTMLButtonElement;
    expect(deleteBtn.disabled).toBe(false);
    fireEvent.click(deleteBtn);
    expect(deleted).toEqual([]);
    const box = screen.getByTestId("bubble-voice-delete-confirm-box-cap_1");
    expect(box.getAttribute("role")).toBe("alertdialog");
    expect(box.textContent).toContain("音频文件与转写文字");
    expect(screen.getByTestId("bubble-voice-delete-confirm-cap_1").className).toContain("danger-button");

    fireEvent.click(screen.getByTestId("bubble-voice-delete-cancel-cap_1"));
    expect(screen.queryByTestId("bubble-voice-delete-confirm-box-cap_1")).toBeNull();

    fireEvent.click(screen.getByTestId("bubble-voice-delete-cap_1"));
    fireEvent.click(screen.getByTestId("bubble-voice-delete-confirm-cap_1"));
    await waitFor(() => expect(deleted).toEqual(["cap_1"]));
  });

  it("wires useChatView -> capture.retain and capture.delete, refreshes stream, and prunes deleted recording from composer materials", async () => {
    const calls: Array<{ commandId: string; input: Record<string, unknown> }> = [];
    let streamItems: StreamVoice[] = [makeVoice({ id: "cap_live", audioState: "retained", playable: true })];
    const notices: string[] = [];
    const errors: Array<string | undefined> = [];

    (window as unknown as { manga: unknown }).manga = {
      async command(payload: { commandId: string; input?: Record<string, unknown> }) {
        const input = payload.input ?? {};
        calls.push({ commandId: payload.commandId, input });
        if (payload.commandId === "session.stream") {
          return { status: "ok", value: { items: streamItems, hasMore: false, session: { id: "ses_1", kind: "resource", targetId: "res_1", workId: "w1", resourceId: "res_1" } } };
        }
        if (payload.commandId === "quickTasks.list") return { status: "ok", value: { tasks: [] } };
        if (payload.commandId === "capture.retain") {
          streamItems = streamItems.map((item) => (item.id === input.sessionId ? { ...item, audioState: "cleaned", playable: false } : item));
          return { status: "ok", value: {} };
        }
        if (payload.commandId === "capture.delete") {
          streamItems = streamItems.filter((item) => item.id !== input.sessionId);
          return { status: "ok", value: { deleted: true, sessionId: input.sessionId } };
        }
        return { status: "ok", value: {} };
      },
      onNotice: () => () => undefined,
      onAgentStream: () => () => undefined,
    };

    const composerRef: { current: ComposerState } = {
      current: {
        draft: "",
        images: [],
        files: [],
        materials: [],
        noteMaterials: [],
        recordings: ["cap_live"],
        allowOnline: false,
        allowSemantic: false,
        allowWebpage: false,
        allowWebSearch: false,
        subtitleAheadMin: 0,
      },
    };

    function Harness() {
      const [composer, setComposer] = useState<ComposerState>(composerRef.current);
      const [version, setVersion] = useState(0);
      composerRef.current = composer;
      const view = useChatView({
        i18n,
        page: "novel",
        target: { sessionId: "ses_1", resourceId: "res_1", workId: "w1", title: "测试书" },
        composer,
        patchComposer: (patch) => setComposer((cur) => ({ ...cur, ...patch })),
        updateComposer: (fn) => setComposer((cur) => ({ ...cur, ...fn(cur) })),
        sendAgent: async () => true,
        ensureTargetSession: async () => "ses_1",
        running: false,
        version,
        bump: () => setVersion((v) => v + 1),
        setError: (msg) => errors.push(msg),
        setNotice: (msg) => { if (msg) notices.push(msg); },
        prepareImage: async () => null,
        contextId: null,
        formatDate: () => "11月28日 10:00",
        recorder: null,
        noModel: false,
        onSettings: () => undefined,
        onStop: () => undefined,
        onRetry: () => undefined,
        online: false,
        resources: [],
        onAttach: () => undefined,
        onJumpNote: () => undefined,
        onJumpVoice: () => undefined,
        onOpenRecording: () => undefined,
        empty: null,
      });
      return <>{view.pane}</>;
    }

    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("bubble-voice-cap_live")).toBeTruthy());

    // 1. Clean audio from bubble -> capture.retain(discard) -> shows 音频已清理 badge & keeps text.
    fireEvent.click(screen.getByTestId("bubble-voice-clean-cap_live"));
    fireEvent.click(screen.getByTestId("bubble-voice-clean-confirm-cap_live"));
    await waitFor(() => expect(calls.some((c) => c.commandId === "capture.retain")).toBe(true));
    expect(calls.find((c) => c.commandId === "capture.retain")!.input).toEqual({ sessionId: "cap_live", action: "discard" });
    await waitFor(() => expect(screen.getByTestId("bubble-voice-cleaned-cap_live").textContent).toBe("音频已清理"));
    expect(screen.getByTestId("bubble-voice-text-cap_live").textContent).toBe("这一段伏笔非常关键");

    // 2. Delete recording from bubble -> capture.delete -> removes bubble & prunes composer.recordings.
    fireEvent.click(screen.getByTestId("bubble-voice-delete-cap_live"));
    fireEvent.click(screen.getByTestId("bubble-voice-delete-confirm-cap_live"));
    await waitFor(() => expect(calls.some((c) => c.commandId === "capture.delete")).toBe(true));
    expect(calls.find((c) => c.commandId === "capture.delete")!.input).toEqual({ sessionId: "cap_live" });
    await waitFor(() => expect(screen.queryByTestId("bubble-voice-cap_live")).toBeNull());
    expect(composerRef.current.recordings).toEqual([]);
    expect(notices).toEqual([t("chat.voice.cleanedDone"), t("chat.voice.deleted")]);
    expect(errors.filter(Boolean)).toEqual([]);
  });
});

describe("RecordsPage prominent audio cleanup and recording deletion", () => {
  function recordingItem(id: string, patch: Partial<RecordItem> = {}): RecordItem {
    return {
      kind: "recording",
      id,
      title: "",
      preview: "录音转写预览",
      at: "2026-11-28T10:00:00.000Z",
      deleted: false,
      workId: "w1",
      workTitle: "测试作品",
      mediaKind: "novel",
      resourceId: "res_1",
      resourceTitle: "第一章",
      tags: [],
      stage: "done",
      audioState: "retained",
      durationMs: 15_000,
      hasSource: true,
      ...patch,
    };
  }

  it("shows prominent 清理音频 for both retained and staged recordings, deletes recordings with confirmation, disables active recording, and reloads on capture.changed", async () => {
    let items: RecordItem[] = [
      recordingItem("cap_ret", { stage: "done", audioState: "retained" }),
      recordingItem("cap_stg", { stage: "awaiting_asr", audioState: "staged" }),
      recordingItem("cap_rec", { stage: "recording", audioState: "staged" }),
    ];
    const calls: Array<{ commandId: string; input: Record<string, unknown> }> = [];
    const notices: string[] = [];
    const listeners = new Set<(notice: { topic: string; payload: Record<string, unknown> }) => void>();

    (window as unknown as { manga: unknown }).manga = {
      async command(payload: { commandId: string; input?: Record<string, unknown> }) {
        const input = payload.input ?? {};
        calls.push({ commandId: payload.commandId, input });
        if (payload.commandId === "records.list") return { status: "ok", value: { items, total: items.length } };
        if (payload.commandId === "capture.retain") {
          items = items.map((row) => (row.id === input.sessionId ? { ...row, audioState: "cleaned" } : row));
          return { status: "ok", value: {} };
        }
        if (payload.commandId === "capture.delete") {
          items = items.filter((row) => row.id !== input.sessionId);
          return { status: "ok", value: { deleted: true, sessionId: input.sessionId } };
        }
        return { status: "ok", value: {} };
      },
      onNotice: (listener: (notice: { topic: string; payload: Record<string, unknown> }) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    render(
      <RecordsPage
        t={t}
        formatDate={() => "11月28日 10:00"}
        scope="notes"
        onOpenNote={() => undefined}
        onOpenNoteSource={() => undefined}
        onOpenRecording={() => undefined}
        onError={() => undefined}
        onNotice={(msg) => notices.push(msg)}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("record-cap_ret")).toBeTruthy());

    // Both retained and staged show prominent 清理音频; actively recording hides clean and disables delete.
    expect(screen.getByTestId("record-clean-cap_ret").className).toContain("voice-clean-button");
    expect(screen.getByTestId("record-clean-cap_stg").className).toContain("voice-clean-button");
    expect(screen.queryByTestId("record-clean-cap_rec")).toBeNull();
    expect((screen.getByTestId("record-delete-cap_rec") as HTMLButtonElement).disabled).toBe(true);

    // Clean retained recording with inline confirmation.
    fireEvent.click(screen.getByTestId("record-clean-cap_ret"));
    expect(calls.filter((c) => c.commandId === "capture.retain")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("record-clean-cancel-cap_ret"));
    expect(screen.queryByTestId("record-clean-confirm-box-cap_ret")).toBeNull();
    fireEvent.click(screen.getByTestId("record-clean-cap_ret"));
    fireEvent.click(screen.getByTestId("record-clean-confirm-cap_ret"));
    await waitFor(() => expect(calls.filter((c) => c.commandId === "capture.retain")).toHaveLength(1));
    expect(calls.find((c) => c.commandId === "capture.retain")!.input).toEqual({ sessionId: "cap_ret", action: "discard" });
    await waitFor(() => expect(screen.queryByTestId("record-clean-cap_ret")).toBeNull());

    // Delete staged recording with inline two-step confirmation.
    fireEvent.click(screen.getByTestId("record-delete-cap_stg"));
    expect(calls.filter((c) => c.commandId === "capture.delete")).toHaveLength(0);
    expect(screen.getByTestId("record-delete-confirm-cap_stg").className).toContain("danger-button");
    fireEvent.click(screen.getByTestId("record-delete-cancel-cap_stg"));
    expect(screen.queryByTestId("record-delete-confirm-box-cap_stg")).toBeNull();
    fireEvent.click(screen.getByTestId("record-delete-cap_stg"));
    fireEvent.click(screen.getByTestId("record-delete-confirm-cap_stg"));
    await waitFor(() => expect(calls.filter((c) => c.commandId === "capture.delete")).toHaveLength(1));
    expect(calls.find((c) => c.commandId === "capture.delete")!.input).toEqual({ sessionId: "cap_stg" });
    await waitFor(() => expect(screen.queryByTestId("record-cap_stg")).toBeNull());
    expect(notices).toEqual([t("records.cleaned"), t("records.recordingDeleted")]);

    // External capture.changed notice reloads list automatically.
    const loadsBefore = calls.filter((c) => c.commandId === "records.list").length;
    await act(async () => {
      for (const listener of listeners) listener({ topic: "capture.changed", payload: { sessionId: "cap_ret", deleted: true } });
    });
    await waitFor(() => expect(calls.filter((c) => c.commandId === "records.list").length).toBeGreaterThan(loadsBefore));
  });
});
