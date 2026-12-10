/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import { hiddenSettingsPages } from "../../apps/desktop/src/renderer/pages/settings/settings-view.tsx";
import { AgentPage } from "../../apps/desktop/src/renderer/pages/settings/agent-page.tsx";
import { LogsPage } from "../../apps/desktop/src/renderer/pages/settings/logs-page.tsx";
import { RecordsPage } from "../../apps/desktop/src/renderer/pages/settings/records-page.tsx";
import { UsagePage } from "../../apps/desktop/src/renderer/pages/settings/usage-page.tsx";
import { Recording } from "../../apps/desktop/src/renderer/pages/settings-media.tsx";
import { ProjectPage } from "../../apps/desktop/src/renderer/pages/projects/project-page.tsx";
import { UnassignedGroup } from "../../apps/desktop/src/renderer/pages/unassigned-group.tsx";
import { MatchDialog, providerName } from "../../apps/desktop/src/renderer/pages/work-match.tsx";
import { ClipRow } from "../../apps/desktop/src/renderer/pages/projects/roughcut/roughcut-clip.tsx";
import type { ProjectTabContext } from "../../apps/desktop/src/renderer/pages/projects/project-page.tsx";
import type { WorkDetail } from "../../apps/desktop/src/renderer/lib/works.ts";

const i18n = createTranslator("zh-CN");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("settings page regressions", () => {
  it("hides the agent settings page when the agent facet is disabled", () => {
    const hidden = hiddenSettingsPages(new Set(["comic", "video"]));
    expect(hidden.has("agent")).toBe(true);
    expect(hidden.has("models")).toBe(true);
    expect(hidden.has("quick")).toBe(true);
    expect(hidden.has("usage")).toBe(true);
    expect(hiddenSettingsPages(new Set(["agent"])).has("agent")).toBe(false);
  });

  it("suppresses reset notice when recording.save returns false", async () => {
    (window as unknown as { manga: unknown }).manga = { command: async () => ({ status: "ok", value: {} }) };
    const save = vi.fn(async () => false);
    const onNotice = vi.fn();
    render(
      <Recording
        t={i18n.t}
        settings={{ deviceId: null, holdKey: "F8", toggleKey: "F9", dictationHoldKey: "F7", retention: "keep", duckPlayback: "lower", boundaryMarginMs: 250, overlay: { x: null, y: null } } as never}
        save={save}
        onNotice={onNotice}
      />,
    );
    fireEvent.click(screen.getByTestId("msettings-overlay-reset"));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("keeps AgentPage controls disabled until initial settings load completes", async () => {
    const deferred = Promise.withResolvers<{ status: "ok"; value: unknown }>();
    (window as unknown as { manga: unknown }).manga = {
      command: ({ commandId }: { commandId: string }) => (
        commandId === "settings.getAgent" ? deferred.promise : Promise.resolve({ status: "ok", value: { count: 0, bytes: 0 } })
      ),
    };
    render(<AgentPage t={i18n.t} onNotice={vi.fn()} onError={vi.fn()} />);
    expect((screen.getByTestId("agent-steps") as HTMLInputElement).disabled).toBe(true);
    await act(async () => {
      deferred.resolve({
        status: "ok",
        value: {
          limits: { maxSteps: 12, maxDurationMs: 180_000 },
          trace: { enabled: false, retentionDays: 7, maxMb: 50 },
          media: { retentionDays: 30, maxMb: 500 },
        },
      });
      await deferred.promise;
    });
    await waitFor(() => expect((screen.getByTestId("agent-steps") as HTMLInputElement).disabled).toBe(false));
  });

  it("syncs RecordsPage work filter when initialWorkId prop changes", async () => {
    const queries: unknown[] = [];
    (window as unknown as { manga: unknown }).manga = {
      command: async ({ commandId, input }: { commandId: string; input: unknown }) => {
        if (commandId === "records.list") {
          queries.push(input);
          return { status: "ok", value: { items: [], total: 0 } };
        }
        return { status: "ok", value: {} };
      },
    };
    const { rerender } = render(
      <RecordsPage
        t={i18n.t}
        formatDate={(v) => v}
        scope="notes"
        initialWorkId="w1"
        onOpenNote={vi.fn()}
        onOpenNoteSource={vi.fn()}
        onOpenRecording={vi.fn()}
        onNotice={vi.fn()}
        onError={vi.fn()}
      />,
    );
    await waitFor(() => expect(queries.some((q) => (q as { workId?: string }).workId === "w1")).toBe(true));
    rerender(
      <RecordsPage
        t={i18n.t}
        formatDate={(v) => v}
        scope="notes"
        initialWorkId="w2"
        onOpenNote={vi.fn()}
        onOpenNoteSource={vi.fn()}
        onOpenRecording={vi.fn()}
        onNotice={vi.fn()}
        onError={vi.fn()}
      />,
    );
    await waitFor(() => expect(queries.some((q) => (q as { workId?: string }).workId === "w2")).toBe(true));
  });

  it("localizes run status in UsagePage instead of rendering raw English tokens", async () => {
    (window as unknown as { manga: unknown }).manga = {
      command: async ({ commandId }: { commandId: string }) => {
        if (commandId === "usage.query") {
          return {
            status: "ok",
            value: {
              rows: [{
                kind: "run",
                id: "u1",
                at: "2026-01-01T00:00:00Z",
                status: "completed",
                recorded: true,
                modelId: "deepseek-chat",
                inputTokens: 100,
                outputTokens: 50,
                costUsd: 0.01,
                durationMs: 1200,
                audioMs: null,
                sessionId: null,
                errorCode: null,
              }],
              total: 1,
              byDay: [],
              byModel: [],
              models: ["deepseek-chat"],
            },
          };
        }
        return { status: "ok", value: {} };
      },
    };
    render(<UsagePage t={i18n.t} formatDate={(v) => v} formatNumber={(n) => String(n)} onError={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("usage-rows")).toBeTruthy());
    expect(screen.getByTestId("usage-rows").textContent).toContain(i18n.t("usage.status.completed"));
    expect(screen.getByTestId("usage-rows").textContent).not.toContain("completed");
    expect(screen.getByTestId("usage-cost-u1").textContent).toBe("$0.01");
  });

  it("localizes transcription/unrecorded/fetch/ocr in UsagePage, folds >7 daily rows, and exports filtered JSON", async () => {
    const byDay = Array.from({ length: 10 }, (_, idx) => ({
      key: `2026-01-${String(20 - idx).padStart(2, "0")}`,
      runs: 1,
      inputTokens: 100,
      outputTokens: 50,
      costUsd: 0.01,
      durationMs: 1000,
      audioMs: 0,
    }));
    (window as unknown as { manga: unknown }).manga = {
      command: async ({ commandId }: { commandId: string }) => {
        if (commandId === "usage.query") {
          return {
            status: "ok",
            value: {
              rows: [
                { kind: "service", id: "s1", at: "2026-01-20T00:00:00Z", status: "ok", recorded: true, modelId: null, inputTokens: null, outputTokens: null, costUsd: 0.002, durationMs: null, audioMs: null, sessionId: null, errorCode: null, estimated: true, pricesCheckedAt: "2026-01-01", service: { name: "fetch", task: "fetch", unit: "search", quantity: 1 } },
                { kind: "service", id: "s2", at: "2026-01-19T00:00:00Z", status: "ok", recorded: true, modelId: null, inputTokens: null, outputTokens: null, costUsd: 0.003, durationMs: null, audioMs: null, sessionId: null, errorCode: null, estimated: true, pricesCheckedAt: "2026-01-01", service: { name: "ocr", task: "ocr", unit: "search", quantity: 1 } },
              ],
              total: 2,
              byDay,
              byModel: [
                { key: "transcription", runs: 2, inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0, audioMs: 12_000 },
                { key: "unrecorded", runs: 1, inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 500, audioMs: 0 },
                { key: "service:fetch", runs: 1, inputTokens: 0, outputTokens: 0, costUsd: 0.002, durationMs: 0, audioMs: 0 },
                { key: "service:ocr", runs: 1, inputTokens: 0, outputTokens: 0, costUsd: 0.003, durationMs: 0, audioMs: 0 },
              ],
              models: [],
            },
          };
        }
        return { status: "ok", value: {} };
      },
    };
    const onNotice = vi.fn();
    render(<UsagePage t={i18n.t} formatDate={(v) => v} formatNumber={(n) => String(n)} onError={vi.fn()} onNotice={onNotice} />);
    await waitFor(() => expect(screen.getByTestId("usage-by-model")).toBeTruthy());

    expect(i18n.t("usage.hint")).not.toContain("不估算费用");
    expect(screen.getByTestId("usage-by-model-transcription").textContent).toContain(i18n.t("usage.kindTranscription"));
    expect(screen.getByTestId("usage-by-model-transcription").textContent).not.toContain("transcription");
    expect(screen.getByTestId("usage-by-model-unrecorded").textContent).toContain(i18n.t("usage.noModel"));
    expect(screen.getByTestId("usage-by-model-unrecorded").textContent).not.toContain("unrecorded");
    expect(screen.getByTestId("usage-by-model-service:fetch").textContent).toContain(i18n.t("usage.kindFetch"));
    expect(screen.getByTestId("usage-by-model-service:ocr").textContent).toContain(i18n.t("usage.kindOcr"));
    expect(screen.getByTestId("usage-row-s1").textContent).toContain(i18n.t("usage.kindFetch"));
    expect(screen.getByTestId("usage-row-s2").textContent).toContain(i18n.t("usage.kindOcr"));
    expect(screen.getByTestId("usage-cost-s1").textContent).toContain("$0.0020");

    // Daily summary folds to latest 7 days and toggles to all 10 days.
    expect(screen.getByTestId("usage-by-day-2026-01-20")).toBeTruthy();
    expect(screen.queryByTestId("usage-by-day-2026-01-11")).toBeNull();
    fireEvent.click(screen.getByTestId("usage-by-day-toggle"));
    expect(screen.getByTestId("usage-by-day-2026-01-11")).toBeTruthy();

    // Read-only JSON export triggers cleanly with safe filtered payload.
    const blobs: Blob[] = [];
    const createUrl = vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => { blobs.push(obj as Blob); return "blob:test-usage"; });
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    fireEvent.click(screen.getByTestId("usage-export-json"));
    expect(onNotice).toHaveBeenCalledWith(i18n.t("usage.exported"));
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    const exported = JSON.parse(await blobs[0]!.text()) as { total: number; rows: Array<{ id: string }>; byModel: unknown[] };
    expect(exported.total).toBe(2);
    expect(exported.rows.map((r) => r.id)).toEqual(["s1", "s2"]);
    expect(exported.byModel).toHaveLength(4);
    void revokeUrl;
  });

  it("expands LogsPage row diagnostics, opens TraceDialog from runId, filters errors quickly, and exports JSON", async () => {
    const calls: Array<{ commandId: string; input: Record<string, unknown> }> = [];
    (window as unknown as { manga: unknown }).manga = {
      command: async ({ commandId, input = {} }: { commandId: string; input?: Record<string, unknown> }) => {
        calls.push({ commandId, input });
        if (commandId === "log.query") {
          return {
            status: "ok",
            value: {
              entries: [{
                id: 42,
                at: "2026-02-01T12:00:00.000Z",
                actorKind: "agent",
                actorId: "agent-1",
                runId: "run_log_42",
                category: "notes",
                action: "notes.create",
                objectKind: "note",
                objectId: "obj_42",
                objectLabel: "测试长标题笔记",
                summaryKey: "log.notes.create",
                summaryParams: {},
                outcome: "error",
                errorCode: "E_TEST",
                requestId: "req_xyz",
              }],
              nextBefore: null,
              total: 1,
              categories: ["notes"],
            },
          };
        }
        if (commandId === "agent.getRun") return { status: "ok", value: { runId: input.runId, media: { images: [] } } };
        if (commandId === "agent.trace.list") return { status: "ok", value: { entries: [] } };
        return { status: "ok", value: {} };
      },
    };
    const onNotice = vi.fn();
    render(<LogsPage t={i18n.t} formatDate={(v) => v.slice(0, 10)} onError={vi.fn()} onNotice={onNotice} />);
    await waitFor(() => expect(screen.getByTestId("log-42")).toBeTruthy());

    // Expand diagnostics and inspect full metadata.
    fireEvent.click(screen.getByTestId("log-expand-42"));
    const detail = screen.getByTestId("log-detail-42");
    expect(detail.textContent).toContain("notes.create");
    expect(detail.textContent).toContain("req_xyz");
    expect(detail.textContent).toContain("run_log_42");

    // Open TraceDialog directly from log entry runId.
    fireEvent.click(screen.getByTestId("log-trace-42"));
    await waitFor(() => expect(screen.getByTestId("trace-dialog")).toBeTruthy());
    fireEvent.click(screen.getByTestId("trace-dialog-close"));

    // Quick errors toggle queries with outcome=error.
    fireEvent.click(screen.getByTestId("logs-quick-errors"));
    await waitFor(() => expect(calls.filter((c) => c.commandId === "log.query").at(-1)?.input).toMatchObject({ outcome: "error" }));

    // Read-only JSON export triggers cleanly with safe metadata payload.
    const blobs: Blob[] = [];
    const createUrl = vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => { blobs.push(obj as Blob); return "blob:test-logs"; });
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    fireEvent.click(screen.getByTestId("logs-export-json"));
    expect(onNotice).toHaveBeenCalledWith(i18n.t("logs.exported"));
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    const exported = JSON.parse(await blobs[0]!.text()) as { total: number; entries: Array<{ id: number; action: string }> };
    expect(exported.total).toBe(1);
    expect(exported.entries[0]).toMatchObject({ id: 42, action: "notes.create" });
    void revokeUrl;
  });
});

describe("pages and projects regressions", () => {
  it("handles malformed empty project.get responses without throwing", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    (window as unknown as { manga: unknown }).manga = {
      command: async () => ({ status: "ok", value: {} }),
    };
    render(
      <ProjectPage
        t={i18n.t}
        formatDate={(v) => v}
        projectId="p1"
        tab="materials"
        facets={new Set()}
        connections={[]}
        version={0}
        focus={null}
        onFocus={vi.fn()}
        onTab={vi.fn()}
        onChanged={vi.fn()}
        onOpenMaterial={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("page-project").getAttribute("aria-busy")).toBe("true"));
    expect(errSpy).not.toHaveBeenCalled();
  });

  it("ignores malformed items without resourceId in UnassignedGroup without React key warnings", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    (window as unknown as { manga: unknown }).manga = {
      command: async () => ({ status: "ok", value: [{ workId: "w1", title: "Malformed" }] }),
    };
    render(<UnassignedGroup t={i18n.t} kind="novel" version={0} onOpen={vi.fn()} onMatched={vi.fn()} onError={vi.fn()} onNotice={vi.fn()} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId("unassigned-group")).toBeNull();
    expect(errSpy).not.toHaveBeenCalled();
  });

  it("localizes ref validation failure reasons and local-file provider name in MatchDialog", async () => {
    expect(providerName("local-file", i18n.t)).toBe(i18n.t("match.provider.localFile"));
    (window as unknown as { manga: unknown }).manga = {
      command: async () => ({ status: "ok", value: { candidates: [] } }),
    };
    const detail = {
      id: "w1",
      title: "Test",
      kind: "novel",
      linkedSource: null,
      suggestedQuery: "",
    } as unknown as WorkDetail;
    render(
      <MatchDialog
        t={i18n.t}
        detail={detail}
        formatDate={(v) => String(v)}
        onClose={vi.fn()}
        onApplied={vi.fn()}
        onOpenExternal={vi.fn()}
        onError={vi.fn()}
      />,
    );
    const input = screen.getByTestId("match-query");
    fireEvent.change(input, { target: { value: "https://bgm.tv/character/123" } });
    fireEvent.click(screen.getByTestId("match-search"));
    await waitFor(() => expect(screen.getByTestId("match-direct-error").textContent).toBe(i18n.t("match.ref.reason.character-page")));
  });

  it("writes the snapped clock back into the roughcut input even when snapped inMs equals clip.inMs", () => {
    const onUpdate = vi.fn();
    const ctx = { t: i18n.t } as unknown as ProjectTabContext;
    render(
      <ol>
        <ClipRow
          ctx={ctx}
          clip={{ id: "c1", resourceId: "r1", revisionId: "v1", title: "Clip", label: "", inMs: 2000, outMs: 5000, durationMs: 10000, available: true }}
          index={0}
          count={1}
          busy={false}
          selected={false}
          keyframes={[0, 2000, 4000]}
          snap
          onPreview={vi.fn()}
          onUpdate={onUpdate}
          onMove={vi.fn()}
          onRemove={vi.fn()}
        />
      </ol>,
    );
    const inInput = screen.getByTestId("rc-in-c1") as HTMLInputElement;
    // User types 2.4s, which snaps back to keyframe 2.0s (same as clip.inMs = 2000).
    fireEvent.change(inInput, { target: { value: "0:02.400" } });
    fireEvent.blur(inInput);
    expect(onUpdate).not.toHaveBeenCalled();
    expect(inInput.value).toBe("0:02.000");
  });
});
