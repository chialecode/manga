/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import { App } from "../../apps/desktop/src/renderer/App.tsx";
import { dockScopeOfTab, scopeOfTab } from "../../apps/desktop/src/renderer/agent-surface.ts";
import { Composer } from "../../apps/desktop/src/renderer/components/chat/composer.tsx";
import { DockContextStrip, DockTopicBar } from "../../apps/desktop/src/renderer/dock/dock-chat-tab.tsx";
import { QuickNoteModal } from "../../apps/desktop/src/renderer/components/capture/quick-note-modal.tsx";
import { useScreenshots } from "../../apps/desktop/src/renderer/hooks/use-screenshots.tsx";
import { localizedToolName } from "../../apps/desktop/src/renderer/lib/chat-tools.ts";
import { setPopoutOpener } from "../../apps/desktop/src/renderer/lib/popout.tsx";
import { captureEditableTarget } from "../../apps/desktop/src/renderer/voice/editable-target.ts";
import { resetCovers } from "../../apps/desktop/src/renderer/lib/covers.ts";
import { quoteTags } from "../../apps/desktop/src/renderer/lib/quote-tags.ts";
import { readerContext } from "../../apps/desktop/src/renderer/lib/reader-context.ts";
import { shelfMemory } from "../../apps/desktop/src/renderer/lib/shelf-memory.ts";
import { resetVideoSupport } from "../../apps/desktop/src/renderer/readers/video-support.ts";
import { installMatchMedia, installMediaElement, installPointerEvent, removeMatchMedia } from "../helpers/dom.ts";
import { installHost, work, workDetail, type HostOptions } from "../helpers/app-host.ts";
import { openDockKind, openShelf, openWorkPage } from "../helpers/workspace-ui.ts";

Element.prototype.scrollIntoView = () => {};

const i18n = createTranslator("zh-CN");
const t = i18n.t;

let media: ReturnType<typeof installMediaElement>;

const ALL_FACETS = ["agent", "library", "settings", "comic", "video", "notes", "voice", "projects", "roughcut"];

const SAMPLE_NOTE = {
  kind: "note" as const,
  id: "note_1",
  title: "第一集伏笔",
  preview: "女主回头看时钟的镜头是伏笔",
  text: "女主回头看时钟的镜头是伏笔",
  at: "2026-11-28T08:00:00.000Z",
  workId: "wv",
  workTitle: "合成动画",
  mediaKind: "video",
  resourceId: "res_v1",
  resourceRevisionId: "rev_v1",
  resourceLabel: "第 1 话",
  unitKind: "ordinal" as const,
  unitType: "episode",
  unitNumber: 1,
  unitLabel: "第 1 话",
  tags: [],
  stage: null,
  audioState: null,
  durationMs: null,
  positionMs: 84_000,
  pageId: null,
  pageLabel: null,
  subtitleText: null,
  width: null,
  height: null,
  hasSource: true,
  locator: { kind: "temporal" as const, startMs: 84_000, endMs: 92_000 },
  quote: "01:24",
  revision: 1,
};

const SAMPLE_VOICE = {
  kind: "recording" as const,
  id: "cap_1",
  title: "配乐转场感想",
  preview: "这里的钢琴配乐转场非常克制",
  text: "这里的钢琴配乐转场非常克制",
  at: "2026-11-28T08:05:00.000Z",
  workId: "wv",
  workTitle: "合成动画",
  mediaKind: "video",
  resourceId: "res_v1",
  resourceLabel: "第 1 话",
  unitKind: "ordinal" as const,
  unitType: "episode",
  unitNumber: 1,
  unitLabel: "第 1 话",
  tags: [],
  stage: "done",
  audioState: "retained",
  durationMs: 18_000,
  positionMs: 90_000,
  pageId: null,
  pageLabel: null,
  subtitleText: null,
  width: null,
  height: null,
  hasSource: true,
  playable: true,
  segments: { total: 1, done: 1, failed: 0, pending: 0 },
  sources: [],
};

const SAMPLE_SHOT = {
  kind: "screenshot" as const,
  id: "shot_1",
  title: "第 1 话 01:24",
  preview: "夜色中的钟楼剪影",
  at: "2026-11-28T08:10:00.000Z",
  workId: "wv",
  workTitle: "合成动画",
  mediaKind: "video",
  resourceId: "res_v1",
  resourceRevisionId: "rev_v1",
  resourceLabel: "第 1 话",
  unitKind: "ordinal" as const,
  unitType: "episode",
  unitNumber: 1,
  unitLabel: "第 1 话",
  tags: [],
  stage: null,
  audioState: null,
  durationMs: null,
  positionMs: 84_000,
  pageId: null,
  pageLabel: null,
  subtitleText: "夜色中的钟楼剪影",
  width: 1280,
  height: 720,
  hasSource: true,
};

const SAMPLE_CLIP = {
  kind: "clip" as const,
  id: "vclip_1",
  title: "变身长镜头",
  preview: "作画爆炸片段",
  at: "2026-11-28T08:12:00.000Z",
  workId: "wv",
  workTitle: "合成动画",
  mediaKind: "video",
  resourceId: "res_v1",
  resourceRevisionId: "rev_v1",
  resourceLabel: "第 1 话",
  unitKind: "ordinal" as const,
  unitType: "episode",
  unitNumber: 1,
  unitLabel: "第 1 话",
  tags: ["作画"],
  stage: null,
  audioState: null,
  durationMs: 26_000,
  positionMs: 252_000,
  inMs: 252_000,
  outMs: 278_000,
  pageId: null,
  pageLabel: null,
  subtitleText: null,
  width: null,
  height: null,
  hasSource: true,
};

function setupDockHost(options: HostOptions = {}) {
  const { overrides, ...rest } = options;
  return installHost({
    facets: ALL_FACETS,
    projects: [{ id: "prj_1", name: "演出分析项目" }],
    sessions: [
      { sessionId: "ses_shared", title: "自由话题", kind: "shared", targetId: null, contextId: null, runCount: 1, activeRunId: null, activeRunStatus: null, updatedAt: "2026-11-28T09:00:00.000Z" },
      { sessionId: "ses_w1", title: "角色动机讨论", kind: "work", targetId: "wv", contextId: null, runCount: 2, activeRunId: null, activeRunStatus: null, updatedAt: "2026-11-28T09:10:00.000Z" },
      { sessionId: "ses_w2", title: "分镜节奏拆解", kind: "work", targetId: "wv", contextId: null, runCount: 1, activeRunId: null, activeRunStatus: null, updatedAt: "2026-11-28T08:00:00.000Z" },
    ],
    overrides: {
      "settings.getRecording": () => ({}),
      "capture.list": () => ({ sessions: [] }),
      "project.list": () => ({ projects: [{ id: "prj_1", name: "演出分析项目" }] }),
      "project.addMaterial": () => ({ added: true }),
      "works.get": () => workDetail("wv", "video", "合成动画", [
        { id: "res_v1", title: "开场", kind: "video", ordinalLabel: "第 1 话", available: true },
        { id: "res_v2", title: "转折", kind: "video", ordinalLabel: "第 2 话", available: true },
      ]),
      "progress.get": () => ({ locator: { kind: "temporal", startMs: 84_000 }, completion: "in_progress" }),
      "agent.send": (input) => ({ runId: "run_1", status: "succeeded", sessionId: input.sessionId ?? "ses_w1" }),
      "notes.create": () => ({ objectId: "note_new" }),
      "notes.delete": () => ({ deleted: true }),
      "notes.undelete": () => ({ restored: true }),
      "screenshot.save": () => ({ id: "shot_new", title: "新截图" }),
      "scope.records": (input) => {
        const type = input.filter?.type as string | undefined;
        // Only the note belongs to the current unit; counts are those of the filtered set, as the service gives them.
        const all = input.filter?.mode === "unit" ? [SAMPLE_NOTE] : [SAMPLE_NOTE, SAMPLE_VOICE, SAMPLE_SHOT, SAMPLE_CLIP];
        const items = type && type !== "all" ? all.filter((item) => item.kind === type) : all;
        const count = (kind: string) => all.filter((item) => item.kind === kind).length;
        return {
          scope: input.scope,
          items,
          total: items.length,
          counts: { all: all.length, note: count("note"), recording: count("recording"), screenshot: count("screenshot"), clip: count("clip") },
        };
      },
      "scope.mentionCandidates": (input) => ({
        scope: input.scope,
        items: [
          {
            kind: "unit",
            targetId: "res_v2",
            workId: "wv",
            label: "合成动画 · 第 2 话",
            detail: "逻辑剧集",
            inScope: true,
            ordinalType: "episode",
            ordinalNumber: 2,
            ordinalLabel: "第 2 话",
          },
          {
            kind: "note",
            targetId: "note_1",
            workId: "wv",
            label: "第一集伏笔",
            detail: "笔记",
            inScope: true,
          },
        ],
      }),
      ...overrides,
    },
    ...rest,
  });
}

async function openVideoReader() {
  await openShelf("video");
  await openWorkPage("open-res_v1");
  fireEvent.click(screen.getByTestId("work-read"));
  await waitFor(() => expect(screen.getByTestId("video-reader")).toBeTruthy());
  const video = screen.getByTestId("video-element") as HTMLVideoElement;
  await waitFor(() => expect(video.getAttribute("src")).toBeTruthy());
  act(() => media.loaded(video, 180));
  await waitFor(() => expect(readerContext.get()).toMatchObject({ kind: "video", resourceId: "res_v1" }));
  return video;
}

const dock = () => within(screen.getByTestId("shell-dock"));

beforeEach(() => {
  window.innerWidth = 1600;
  readerContext.reset();
  quoteTags.reset();
  shelfMemory.reset();
  try { window.localStorage.clear(); } catch { /* none */ }
  media = installMediaElement();
  installPointerEvent();
  installMatchMedia({ reducedMotion: true });
  resetVideoSupport();
  resetCovers();
});

afterEach(() => {
  cleanup();
  media.restore();
  readerContext.reset();
  quoteTags.reset();
  vi.restoreAllMocks();
  removeMatchMedia();
});

describe("Right Dock Flat-Peer Contextual Navigation", () => {
  it("renders flat equal-footing peer tabs (Anime 6 peers, defaulting to 全部) with live counts, keyboard navigation, scope header + quick Add-to-Project, and persists via settings.setShell", async () => {
    const host = setupDockHost();
    const first = render(<App />);
    await openVideoReader();

    await waitFor(() => expect(dock().getByTestId("dock-panel")).toBeTruthy());
    expect(dock().getByTestId("dock-scope-header").textContent).toContain("合成动画");
    // Flat equal-footing peer strip: 6 peers for Anime, NO dock-tab-assets or nested dock-kinds!
    expect(dock().queryByTestId("dock-tab-assets")).toBeNull();
    expect(dock().queryByTestId("dock-kinds")).toBeNull();
    expect(dock().getByTestId("dock-tabs").getAttribute("data-count")).toBe("6");
    expect(dock().getAllByRole("tab").map((tab) => tab.getAttribute("data-testid"))).toEqual([
      "dock-tab-all",
      "dock-tab-note",
      "dock-tab-screenshot",
      "dock-tab-clip",
      "dock-tab-voice",
      "dock-tab-chat",
    ]);
    // Cold-start default tab is `all`.
    expect(dock().getByTestId("dock-tab-all").getAttribute("aria-selected")).toBe("true");
    expect(dock().getByTestId("dock-panel").getAttribute("data-active-tab")).toBe("all");
    // 全部 counts every kind of the scope: 2 work conversations + 1 note + 1 recording + 1 screenshot + 1 clip = 6.
    await waitFor(() => expect(dock().getByTestId("dock-tab-all-count").textContent).toBe("6"));
    expect(dock().getByTestId("dock-tab-note-count").textContent).toBe("1");
    expect(dock().getByTestId("dock-tab-screenshot-count").textContent).toBe("1");
    expect(dock().getByTestId("dock-tab-clip-count").textContent).toBe("1");
    expect(dock().getByTestId("dock-tab-voice-count").textContent).toBe("1");
    expect(dock().getByTestId("dock-tab-chat-count").textContent).toBe("2");

    // Quick "加入项目" popover for work scope calls project.addMaterial.
    fireEvent.click(dock().getByTestId("dock-add-to-project"));
    fireEvent.click(await dock().findByTestId("dock-add-project-prj_1"));
    await waitFor(() => expect(host.of("project.addMaterial")).toHaveLength(1));
    expect(host.of("project.addMaterial")[0]!.input).toMatchObject({ projectId: "prj_1", kind: "work", targetId: "wv", origin: "manual" });

    // Keyboard tablist navigation moves directly across all flat peers; ArrowRight goes all -> note.
    fireEvent.keyDown(dock().getByTestId("dock-tabs"), { key: "ArrowRight" });
    await waitFor(() => expect(dock().getByTestId("dock-tab-note").getAttribute("aria-selected")).toBe("true"));
    expect(dock().getByTestId("dock-panel").getAttribute("data-active-tab")).toBe("note");
    await waitFor(() => expect(host.of("settings.setShell").some((c) => c.input.dock?.tab === "note")).toBe(true));

    // End jumps to 对话; Home jumps back to 全部.
    fireEvent.keyDown(dock().getByTestId("dock-tabs"), { key: "End" });
    await waitFor(() => expect(dock().getByTestId("dock-tab-chat").getAttribute("aria-selected")).toBe("true"));
    fireEvent.click(dock().getByTestId("dock-tab-screenshot"));
    await waitFor(() => expect(dock().getByTestId("dock-tab-screenshot").getAttribute("aria-selected")).toBe("true"));
    await waitFor(() => expect(host.of("settings.setShell").some((c) => c.input.dock?.tab === "screenshot")).toBe(true));

    // Remount restores the persisted dock peer tab from shell preference.
    first.unmount();
    render(<App />);
    await waitFor(() => expect(dock().getByTestId("dock-tab-screenshot").getAttribute("aria-selected")).toBe("true"));
  });

  it("mixes conversations, notes, recordings, screenshots, and clips in 全部 newest first with right-aligned kind pills, continues a conversation in 对话, and jumps to record peer tabs", async () => {
    const host = setupDockHost();
    render(<App />);
    const videoEl = await openVideoReader();

    const list = await dock().findByTestId("dock-all-list");
    await waitFor(() => expect(within(list).getAllByTestId(/^dock-all-open-/)).toHaveLength(6));
    expect(within(list).getAllByTestId(/^dock-all-open-/).map((row) => row.getAttribute("data-testid"))).toEqual([
      "dock-all-open-conversation-ses_w1",
      "dock-all-open-clip-vclip_1",
      "dock-all-open-screenshot-shot_1",
      "dock-all-open-recording-cap_1",
      "dock-all-open-conversation-ses_w2",
      "dock-all-open-note-note_1",
    ]);
    // The kind pill is the row's last part (right-aligned), including "片段" for saved video clips.
    const clipRow = dock().getByTestId("dock-all-open-clip-vclip_1");
    expect(clipRow.lastElementChild?.getAttribute("data-testid")).toBe("dock-all-pill");
    expect(clipRow.lastElementChild?.textContent).toBe("片段");
    expect(clipRow.textContent).toContain("4:12–4:38");
    expect(dock().queryByTestId("dock-all-mindmap-clip-vclip_1")).toBeNull();
    const noteRow = dock().getByTestId("dock-all-open-note-note_1");
    expect(noteRow.lastElementChild?.getAttribute("data-testid")).toBe("dock-all-pill");
    expect(noteRow.lastElementChild?.textContent).toBe("笔记");
    expect(dock().getByTestId("dock-all-open-conversation-ses_w1").getAttribute("aria-current")).toBe("true");

    // Clicking a clip row opens the `片段` peer tab.
    fireEvent.click(clipRow);
    await waitFor(() => expect(dock().getByTestId("dock-tab-clip").getAttribute("aria-selected")).toBe("true"));
    openDockKind("all");

    // A conversation row continues that topic in the dock's 对话 tab; the main panel's video reader is untouched.
    fireEvent.click(await dock().findByTestId("dock-all-open-conversation-ses_w2"));
    await waitFor(() => expect(host.of("conversation.resume").some((c) => c.input.sessionId === "ses_w2")).toBe(true));
    await waitFor(() => expect(dock().getByTestId("dock-tab-chat").getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByTestId("video-element")).toBe(videoEl);
    expect(screen.queryByTestId("page-agent")).toBeNull();

    // A record row opens its peer tab and marks its card.
    openDockKind("all");
    fireEvent.click(await dock().findByTestId("dock-all-open-note-note_1"));
    await waitFor(() => expect(dock().getByTestId("dock-tab-note").getAttribute("aria-selected")).toBe("true"));
    await waitFor(() => expect(dock().getByTestId("dock-note-card-note_1").getAttribute("data-focused")).toBe("true"));
    // The card is shown once: coming back to 笔记 later does not jump to it again.
    openDockKind("all");
    fireEvent.click(dock().getByTestId("dock-tab-note"));
    await waitFor(() => expect(dock().getByTestId("dock-note-card-note_1")).toBeTruthy());
    expect(dock().getByTestId("dock-note-card-note_1").getAttribute("data-focused")).toBeNull();

    // One scope filter for every asset peer: on an episode reader (`scope: work`), only 当前作品 (`all`) and 当前集 (`unit`) appear;
    // 当前集 asks for that unit and leaves the unit-less conversations out of 全部.
    const scopeSelect = dock().getByTestId("dock-filter-scope") as HTMLSelectElement;
    expect([...scopeSelect.options].map((o) => [o.value, o.textContent])).toEqual([
      ["all", t("dock.filter.work")],
      ["unit", t("dock.filter.unit")],
    ]);
    fireEvent.change(scopeSelect, { target: { value: "unit" } });
    await waitFor(() => expect(host.of("scope.records").some((c) => c.input.filter?.type === "note" && c.input.filter?.mode === "unit" && c.input.filter?.resourceId === "res_v1")).toBe(true));
    openDockKind("all");
    await waitFor(() => expect(host.of("scope.records").some((c) => c.input.filter?.type === "all" && c.input.filter?.mode === "unit")).toBe(true));
    await waitFor(() => expect(dock().getByTestId("dock-all-open-note-note_1")).toBeTruthy());
    expect(dock().queryByTestId("dock-all-open-conversation-ses_w1")).toBeNull();
    // The counts follow the filter: one note in this unit, and no conversation or voice.
    await waitFor(() => expect(dock().getByTestId("dock-tab-all-count").textContent).toBe("1"));
    expect(dock().queryByTestId("dock-tab-chat-count")).toBeNull();
    expect(dock().queryByTestId("dock-tab-voice-count")).toBeNull();
    // Switching back to 当前作品 (`all`) in a work scope restores the whole work and its conversations.
    fireEvent.change(dock().getByTestId("dock-filter-scope"), { target: { value: "all" } });
    await waitFor(() => expect(dock().getByTestId("dock-all-open-conversation-ses_w1")).toBeTruthy());
    await waitFor(() => expect(dock().getByTestId("dock-tab-chat-count").textContent).toBe("2"));

    // 全部 cites a clip or screenshot into the dock's conversation in one click.
    fireEvent.click(await dock().findByTestId("dock-all-cite-clip-vclip_1"));
    await waitFor(() => expect(host.of("conversation.setRefs").some((c) => c.input.refs?.some((r: { kind: string; targetId: string }) => r.kind === "clip" && r.targetId === "vclip_1"))).toBe(true));
    fireEvent.click(await dock().findByTestId("dock-all-cite-screenshot-shot_1"));
    await waitFor(() => expect(host.of("conversation.setRefs").some((c) => c.input.refs?.some((r: { kind: string; targetId: string }) => r.kind === "screenshot" && r.targetId === "shot_1"))).toBe(true));
  });

  it("switches, creates, renames, and deletes topics RIGHT INSIDE the dock without touching the main panel's video reader, and expands on demand", async () => {
    const host = setupDockHost();
    render(<App />);
    const videoEl = await openVideoReader();
    openDockKind("chat");

    await waitFor(() => expect(dock().getByTestId("conversation-title").textContent).toBe("角色动机讨论"));

    // Open in-dock conversation switcher -> lists ALL conversations in current work scope.
    fireEvent.click(dock().getByTestId("conversation-history"));
    await waitFor(() => expect(dock().getByTestId("conversation-panel")).toBeTruthy());
    expect(dock().getByTestId("conversation-item-ses_w1")).toBeTruthy();
    expect(dock().getByTestId("conversation-item-ses_w2")).toBeTruthy();

    // Switch conversation inside dock -> video reader stays mounted and untouched!
    fireEvent.click(dock().getByTestId("conversation-item-ses_w2"));
    await waitFor(() => expect(host.of("conversation.resume").some((c) => c.input.sessionId === "ses_w2")).toBe(true));
    expect(screen.getByTestId("video-reader")).toBeTruthy();
    expect(screen.getByTestId("video-element")).toBe(videoEl);
    expect(screen.queryByTestId("page-agent")).toBeNull();

    // + 新对话 creates a fresh topic right inside the dock WITHOUT replacing main panel!
    fireEvent.click(dock().getByTestId("conversation-new"));
    await waitFor(() => expect(host.of("conversation.new")).toHaveLength(1));
    expect(host.of("conversation.new")[0]!.input).toMatchObject({ scope: { kind: "work", id: "wv" } });
    expect(screen.getByTestId("video-reader")).toBeTruthy();
    expect(screen.queryByTestId("page-agent")).toBeNull();

    // Inline rename inside the topic switcher updates topic title via conversation.rename.
    fireEvent.click(dock().getByTestId("conversation-history"));
    await waitFor(() => expect(dock().getByTestId("conversation-panel")).toBeTruthy());
    fireEvent.click(dock().getByTestId("dock-chat-rename-ses_w2"));
    const renameInput = dock().getByTestId("dock-chat-rename-input-ses_w2") as HTMLInputElement;
    fireEvent.change(renameInput, { target: { value: "第二话伏笔汇总" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    await waitFor(() => expect(host.of("conversation.rename")).toHaveLength(1));
    expect(host.of("conversation.rename")[0]!.input).toMatchObject({ sessionId: "ses_w2", title: "第二话伏笔汇总" });

    // Independent delete shows reassuring modal (notes/recordings/screenshots untouched) before deleting.
    fireEvent.click(dock().getByTestId("dock-chat-delete-ses_w2"));
    const modal = await screen.findByTestId("dock-chat-delete-confirm");
    expect(modal.textContent).toContain("笔记");
    expect(modal.textContent).toContain("录音");
    expect(modal.textContent).toContain("截图");
    fireEvent.click(screen.getByTestId("dock-chat-delete-ok"));
    await waitFor(() => expect(host.of("conversation.delete")).toHaveLength(1));
    expect(screen.getByTestId("video-reader")).toBeTruthy();

    // Explicit "在主区展开" opens full-screen conversation tab while keeping right dock open with flat asset peers minus 对话.
    fireEvent.click(dock().getByTestId("dock-chat-expand"));
    await waitFor(() => expect(screen.getByTestId("page-agent")).toBeTruthy());
    expect(dock().getByTestId("dock-panel").getAttribute("data-chat-hidden")).toBe("true");
    expect(dock().queryByTestId("dock-tab-chat")).toBeNull();
    expect(dock().getByTestId("dock-tabs").getAttribute("data-count")).toBe("5");
    expect(dock().getByTestId("dock-tab-all").getAttribute("aria-selected")).toBe("true");
  });

  it("fixes narrow composer overflow via container query and ResizeObserver collapse, with pure AI controls and zero mode switcher", () => {
    const callbacks: ResizeObserverCallback[] = [];
    const OriginalRO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) { callbacks.push(cb); }
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    try {
      render(
        <Composer
          t={t}
          value="测试窄栏布局"
          onChange={() => undefined}
          tags={[]}
          images={[]}
          onRemoveTag={() => undefined}
          onRemoveImage={() => undefined}
          quick={[]}
          onQuick={() => undefined}
          noModel={false}
          onSettings={() => undefined}
          thinking={{ supported: true, enabled: true, levelLabel: "最高", onToggle: () => undefined }}
          running={false}
          onStop={() => undefined}
          onSend={() => undefined}
          sending={false}
          plus={{ attach: null }}
          network={{ allows: ["搜索网页"], on: true, webSearch: true, onToggle: () => undefined }}
          onAttach={() => undefined}
          dictation={{ active: false, onToggle: () => undefined }}
          mention={{ scope: { kind: "global" }, onSelect: () => undefined }}
        />,
      );

      // No mode switcher; dictation mic only; @ button present.
      expect(screen.queryByTestId("chat-mode-note")).toBeNull();
      expect(screen.queryByTestId("chat-mode-ask")).toBeNull();
      expect(screen.getByTestId("chat-mic").getAttribute("data-mode")).toBe("dictation");
      expect(screen.getByTestId("chat-mention-trigger")).toBeTruthy();

      // Simulate narrow right dock width (340px <= 420px) -> enters narrow icon-only pill state with full tooltips.
      act(() => {
        for (const cb of callbacks) {
          cb([{ contentRect: { width: 340 } } as ResizeObserverEntry], {} as ResizeObserver);
        }
      });
      expect(screen.getByTestId("chat-composer").getAttribute("data-narrow")).toBe("true");
      expect(screen.getByTestId("chat-pill-think").getAttribute("aria-label")).toContain("深度思考");
      expect(screen.getByTestId("chat-pill-think").getAttribute("title")).toBeTruthy();
      expect(screen.getByTestId("chat-pill-search").getAttribute("aria-label")).toBe("联网");
      expect(screen.getByTestId("chat-pill-search").getAttribute("title")).toBeTruthy();
      // Web search that is on shows only as the pressed pill: no second 联网 chip above the bar.
      expect(screen.getByTestId("chat-pill-search").getAttribute("aria-pressed")).toBe("true");
      expect(screen.queryByTestId("chat-opt-in-websearch")).toBeNull();
      expect(screen.queryByTestId("chat-opt-in-tags")).toBeNull();

      // Static CSS guard: container query & overflow protection stay intact in stylesheets.
      const wsCss = readFileSync(join(process.cwd(), "apps/desktop/src/renderer/styles-workspace.css"), "utf8");
      const chatCss = readFileSync(join(process.cwd(), "apps/desktop/src/renderer/styles-chat.css"), "utf8");
      expect(wsCss).toContain("container-type: inline-size");
      expect(wsCss).toContain("container-name: composer");
      expect(wsCss).toContain("overflow: hidden");
      expect(wsCss).toContain("max-width: 100%");
      // One row at any width (the model picker gives way), and one family of 28 px borderless controls.
      expect(wsCss).toMatch(/\.chat-bar \{[^}]*flex-wrap: nowrap/);
      expect(chatCss).toMatch(/\.chat-pill \{[^}]*border: 0;/);
      expect(chatCss).toContain("@container composer (max-width: 420px)");
      expect(chatCss).toContain(".chat-pill-label");
    } finally {
      globalThis.ResizeObserver = OriginalRO;
    }
  });

  it("names a cited recording by when it was made, never by its raw stored time", () => {
    const onRemoveRef = vi.fn();
    render(
      <DockContextStrip
        t={t}
        refs={[{ id: "ref_1", kind: "recording", targetId: "cap_9", label: "2026-11-28T16:47:29.328Z", available: true } as never]}
        onRemoveRef={onRemoveRef}
        formatDate={i18n.formatDate}
      />,
    );
    const chip = screen.getByTestId("dock-ref-recording-cap_9");
    expect(chip.textContent).not.toContain("2026-11-28T16:47");
    expect(chip.textContent).toContain(`@录音 ${i18n.formatDate("2026-11-28T16:47:29.328Z")}`);
    fireEvent.click(screen.getByTestId("dock-ref-remove-recording-cap_9"));
    expect(onRemoveRef).toHaveBeenCalledTimes(1);
  });

  it("supports context refs: the pointer button for what is being watched, @ mention picker (logical unit ref + IME guard), and one-click 引用到对话 from all 3 asset tabs", async () => {
    const host = setupDockHost();
    render(<App />);
    await openVideoReader();
    openDockKind("chat");

    // What is being watched goes with the question while the bar's pointer button is pressed; no chip sits above the input (A-146).
    await waitFor(() => expect(dock().getByTestId("chat-context").getAttribute("aria-pressed")).toBe("true"));
    expect(dock().getByTestId("chat-context").getAttribute("title")).toContain("合成动画");
    expect(dock().queryByTestId("dock-context-strip")).toBeNull();
    // Released, the current resource and its position stay out of the question.
    fireEvent.click(dock().getByTestId("chat-context"));
    expect(dock().getByTestId("chat-context").getAttribute("aria-pressed")).toBe("false");
    expect(dock().getByTestId("chat-context").getAttribute("title")).toContain("点一下附带");

    fireEvent.change(dock().getByTestId("agent-composer"), { target: { value: "聊聊整体主题" } });
    fireEvent.click(dock().getByTestId("agent-send"));
    await waitFor(() => expect(host.of("agent.send")).toHaveLength(1));
    expect(host.of("agent.send")[0]!.input.mediaContext).toBeUndefined();
    expect(host.of("agent.send")[0]!.input.readResourceIds).not.toContain("res_v1");

    // Pressed again, the next question carries what is being watched again.
    fireEvent.click(dock().getByTestId("chat-context"));
    expect(dock().getByTestId("chat-context").getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(dock().getByTestId("agent-composer"), { target: { value: "这一段呢" } });
    fireEvent.click(dock().getByTestId("agent-send"));
    await waitFor(() => expect(host.of("agent.send")).toHaveLength(2));
    expect(host.of("agent.send")[1]!.input.readResourceIds).toContain("res_v1");

    // Layer 2: @ mention picker via button + keyboard navigation selects logical `unit` ref and persists via conversation.setRefs.
    fireEvent.click(dock().getByTestId("chat-mention-trigger"));
    await waitFor(() => expect(dock().getByTestId("mention-option-unit-res_v2")).toBeTruthy());
    const pickerInput = dock().getByTestId("mention-picker-search");
    fireEvent.keyDown(pickerInput, { key: "Enter" });
    await waitFor(() => expect(host.of("conversation.setRefs")).toHaveLength(1));
    expect(host.of("conversation.setRefs")[0]!.input.refs).toEqual([
      expect.objectContaining({
        kind: "unit",
        workId: "wv",
        targetId: "res_v2",
        ordinalType: "episode",
        ordinalNumber: 2,
        ordinalLabel: "第 2 话",
      }),
    ]);
    await waitFor(() => expect(dock().getByTestId("dock-ref-unit-res_v2")).toBeTruthy());

    // IME guard: typing "@" while composing does NOT open the inline mention picker.
    const composerEl = dock().getByTestId("agent-composer");
    fireEvent.compositionStart(composerEl);
    fireEvent.change(composerEl, { target: { value: "@", selectionStart: 1 } });
    expect(dock().queryByTestId("mention-picker")).toBeNull();
    fireEvent.compositionEnd(composerEl);

    // One-click "引用到对话" from the Notes, Voice, and Screenshots kinds all add persisted @ refs.
    openDockKind("note");
    await waitFor(() => expect(dock().getByTestId("dock-note-cite-note_1")).toBeTruthy());
    fireEvent.click(dock().getByTestId("dock-note-cite-note_1"));
    await waitFor(() => expect(host.of("conversation.setRefs").some((c) => c.input.refs?.some((r: { kind: string; targetId: string }) => r.kind === "note" && r.targetId === "note_1"))).toBe(true));
    // A second click on a cited card takes it back out of the conversation; the other refs stay.
    await waitFor(() => expect(dock().getByTestId("dock-note-cite-note_1").getAttribute("title")).toBe("已引用，再点一次取消引用"));
    fireEvent.click(dock().getByTestId("dock-note-cite-note_1"));
    await waitFor(() => expect(host.of("conversation.setRefs").at(-1)!.input.refs.some((r: { kind: string }) => r.kind === "note")).toBe(false));
    expect(host.of("conversation.setRefs").at(-1)!.input.refs.some((r: { kind: string }) => r.kind === "unit")).toBe(true);
    await waitFor(() => expect(dock().getByTestId("dock-note-cite-note_1").getAttribute("title")).toBeNull());

    openDockKind("voice");
    await waitFor(() => expect(dock().getByTestId("dock-voice-cite-cap_1")).toBeTruthy());
    fireEvent.click(dock().getByTestId("dock-voice-cite-cap_1"));
    await waitFor(() => expect(host.of("conversation.setRefs").some((c) => c.input.refs?.some((r: { kind: string; targetId: string }) => r.kind === "recording" && r.targetId === "cap_1"))).toBe(true));

    openDockKind("screenshot");
    await waitFor(() => expect(dock().getByTestId("dock-screenshot-cite-shot_1")).toBeTruthy());
    fireEvent.click(dock().getByTestId("dock-screenshot-cite-shot_1"));
    await waitFor(() => expect(host.of("conversation.setRefs").some((c) => c.input.refs?.some((r: { kind: string; targetId: string }) => r.kind === "screenshot" && r.targetId === "shot_1"))).toBe(true));
  });

  it("filters assets by 整个空间 / 当前作品 / 当前集 (logical unit), works with zero AI models configured, and supports Right-Alt dictation on quick-note input", async () => {
    const host = setupDockHost({
      overrides: {
        "settings.get": () => ({ needsSetup: false, recoveryJobs: [], aiRuntime: "native", connections: [] }),
      },
    });
    render(<App />);
    await openVideoReader();

    // Notes kind: on an episode reader (`scope: work`), the scope filter switches cleanly between 当前作品 (`all`) and 当前集 (`unit`).
    openDockKind("note");
    await waitFor(() => expect(dock().getByTestId("dock-notes-pane")).toBeTruthy());
    fireEvent.change(dock().getByTestId("dock-filter-scope"), { target: { value: "unit" } });
    await waitFor(() => expect(host.of("scope.records").some((c) => c.input.filter?.type === "note" && c.input.filter?.mode === "unit" && c.input.filter?.workId === "wv" && c.input.filter?.resourceId === "res_v1")).toBe(true));

    // Zero-AI quick note: native textarea accepts Right-Alt dictation via captureEditableTarget and saves on Enter!
    const noteInput = dock().getByTestId("dock-note-input") as HTMLTextAreaElement;
    noteInput.focus();
    const target = captureEditableTarget();
    expect(target?.kind).toBe("native");
    expect(target?.element).toBe(noteInput);
    act(() => { target?.insert("零模型也能秒记笔记"); });
    expect(noteInput.value).toBe("零模型也能秒记笔记");
    target?.dispose();
    fireEvent.keyDown(noteInput, { key: "Enter" });
    await waitFor(() => expect(host.of("notes.create")).toHaveLength(1));
    expect(host.of("notes.create")[0]!.input).toMatchObject({ text: "零模型也能秒记笔记", workId: "wv", resourceId: "res_v1" });

    // Undoable note deletion calls notes.delete then notes.undelete from toast.
    fireEvent.click(dock().getByTestId("dock-note-delete-note_1"));
    await waitFor(() => expect(host.of("notes.delete")).toHaveLength(1));
    const undoBtn = await screen.findByText(t("dock.undo"));
    fireEvent.click(undoBtn);
    await waitFor(() => expect(host.of("notes.undelete")).toHaveLength(1));

    // The filter is chosen once for every kind: the Voice kind asks for the same unit.
    openDockKind("voice");
    await waitFor(() => expect(host.of("scope.records").some((c) => c.input.filter?.type === "recording" && c.input.filter?.mode === "unit" && c.input.filter?.resourceId === "res_v1")).toBe(true));

    // Voice & Screenshots kinds also work with zero AI models configured (F8 bar + grid/list toggle + S screenshot).
    await waitFor(() => expect(dock().getByTestId("dock-voice-record-toggle")).toBeTruthy());
    openDockKind("screenshot");
    await waitFor(() => expect(dock().getByTestId("dock-screenshots-list")).toBeTruthy());
    expect(dock().getByTestId("dock-screenshots-list").getAttribute("data-view")).toBe("grid");
    fireEvent.click(dock().getByTestId("dock-screenshots-view-list"));
    expect(dock().getByTestId("dock-screenshots-list").getAttribute("data-view")).toBe("list");
    expect(dock().getByTestId("dock-screenshot-take")).toBeTruthy();
  });

  it("keeps the right dock open with only its 全部 content beside a full-screen conversation tab and cites directly into that full-screen conversation", async () => {
    const host = setupDockHost();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("session-open-ses_shared")).toBeTruthy());
    fireEvent.click(screen.getByTestId("session-open-ses_shared"));
    await waitFor(() => expect(screen.getByTestId("page-agent")).toBeTruthy());

    // Dock stays open with chatHidden=true, showing the flat asset peer strip minus 对话.
    expect(dock().getByTestId("dock-panel").getAttribute("data-chat-hidden")).toBe("true");
    expect(dock().queryByTestId("dock-tab-chat")).toBeNull();
    expect(dock().getByTestId("dock-tabs").getAttribute("data-count")).toBe("5");
    expect(dock().getByTestId("dock-tab-all").getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(dock().getByTestId("dock-all-cite-note-note_1")).toBeTruthy());

    // Citing from the dock's 全部 list attaches the ref directly to the full-screen conversation (`ses_shared`)!
    fireEvent.click(dock().getByTestId("dock-all-cite-note-note_1"));
    await waitFor(() => expect(host.of("conversation.setRefs")).toHaveLength(1));
    expect(host.of("conversation.setRefs")[0]!.input).toMatchObject({
      sessionId: "ses_shared",
      refs: [expect.objectContaining({ kind: "note", targetId: "note_1" })],
    });

    // The row's button now shows it is cited; a second click takes it back out of that conversation.
    await waitFor(() => expect(dock().getByTestId("dock-all-cite-note-note_1").getAttribute("aria-pressed")).toBe("true"));
    expect(dock().getByTestId("dock-all-cite-note-note_1").getAttribute("title")).toBe("已引用，再点一次取消引用");
    fireEvent.click(dock().getByTestId("dock-all-cite-note-note_1"));
    await waitFor(() => expect(host.of("conversation.setRefs")).toHaveLength(2));
    expect(host.of("conversation.setRefs")[1]!.input).toMatchObject({ sessionId: "ses_shared", refs: [] });
    await waitFor(() => expect(dock().getByTestId("dock-all-cite-note-note_1").getAttribute("aria-pressed")).toBe("false"));
  });

  it("never leaks prior scope's sessionId, draft, pendingRefs, or DockTopicBar popover across scope switches", async () => {
    // Work `wv` has active session `ses_w1`; comic work `wc` has NO session yet.
    // Delay `conversation.current` for `wc` to verify frame-0 synchronous session reset & async window isolation.
    let resolveWcCurrent: (() => void) | null = null;
    const host = setupDockHost({
      overrides: {
        "works.get": (input) => (input.workId === "wc"
          ? workDetail("wc", "comic", "未建会话的漫画", [{ id: "res_c1", title: "第一话", kind: "comic", ordinalLabel: "第 1 话", available: true }])
          : workDetail("wv", "video", "合成动画", [{ id: "res_v1", title: "开场", kind: "video", ordinalLabel: "第 1 话", available: true }])),
        "conversation.current": (input) => {
          const scope = input.scope as { kind: string; id?: string } | undefined;
          if (scope?.kind === "work" && scope.id === "wv") {
            return { conversation: { sessionId: "ses_w1", title: "角色动机讨论", runCount: 2, updatedAt: "2026-11-28T09:10:00.000Z" } };
          }
          if (scope?.kind === "work" && scope.id === "wc") {
            return new Promise((resolve) => { resolveWcCurrent = () => resolve({ conversation: null }); });
          }
          return { conversation: { sessionId: "ses_shared", title: "自由话题", runCount: 1, updatedAt: "2026-11-28T09:00:00.000Z" } };
        },
      },
    });

    render(<App />);
    await openVideoReader();
    openDockKind("chat");
    await waitFor(() => expect(dock().getByTestId("conversation-title").textContent).toBe("角色动机讨论"));

    // Open topic popover in work `wv`, then switch to comic work `wc` (no session yet, async current pending).
    fireEvent.click(dock().getByTestId("conversation-history"));
    await waitFor(() => expect(dock().getByTestId("conversation-panel")).toBeTruthy());

    fireEvent.click(screen.getByTestId("sidebar-entry-library"));
    await openShelf("comic");
    await openWorkPage("open-res_c1");
    await waitFor(() => expect(dock().getByTestId("dock-scope-header").textContent).toContain("未建会话的漫画"));

    // DockTopicBar MUST have closed & reset on scope change.
    expect(dock().queryByTestId("conversation-panel")).toBeNull();

    // While `conversation.current` for `wc` is still pending, type a draft and cite a note in `wc`:
    // MUST NOT write into `ses_w1` or steal draft into `session:ses_w1`!
    fireEvent.change(dock().getByTestId("agent-composer"), { target: { value: "漫画专属草稿" } });
    openDockKind("note");
    fireEvent.click(await dock().findByTestId("dock-note-cite-note_1"));
    expect(host.of("conversation.setRefs")).toHaveLength(0);

    // Resolve `wc` current -> null; switch back to chat tab -> both draft and pending ref remain intact on `wc`!
    act(() => { resolveWcCurrent?.(); });
    fireEvent.click(dock().getByTestId("dock-tab-chat"));
    await waitFor(() => expect((dock().getByTestId("agent-composer") as HTMLTextAreaElement).value).toBe("漫画专属草稿"));
    expect(dock().getByTestId("dock-ref-note-note_1")).toBeTruthy();

    // Sending in `wc` creates a new session scoped to `wc`, NEVER sending into `ses_w1`!
    fireEvent.click(dock().getByTestId("agent-send"));
    await waitFor(() => expect(host.of("agent.send")).toHaveLength(1));
    expect(host.of("agent.send")[0]!.input.sessionId).not.toBe("ses_w1");
    expect(host.of("conversation.new")[0]!.input).toMatchObject({ scope: { kind: "work", id: "wc" } });
  });

  it("clears composer draft, attachments, opt-ins, and pendingRefs on first send in a session-less scope, and persists pendingRefs on + 新对话", async () => {
    const host = setupDockHost({
      sessions: [],
      overrides: {
        "works.get": (input) => (input.workId === "wc"
          ? workDetail("wc", "comic", "首轮漫画", [{ id: "res_c1", title: "第一话", kind: "comic", ordinalLabel: "第 1 话", available: true }])
          : workDetail("wv", "video", "首轮动画", [{ id: "res_v1", title: "开场", kind: "video", ordinalLabel: "第 1 话", available: true }])),
        "agent.send": (input) => ({ runId: "run_first", status: "succeeded", sessionId: input.sessionId }),
      },
    });
    render(<App />);
    await openVideoReader();

    // 1. Queue a pending `@` ref BEFORE any session exists in `wv`, then click `+ 新对话` -> persists refs & keeps chip visible!
    openDockKind("note");
    fireEvent.click(await dock().findByTestId("dock-note-cite-note_1"));
    fireEvent.click(dock().getByTestId("dock-tab-chat"));
    await waitFor(() => expect(dock().getByTestId("dock-ref-note-note_1")).toBeTruthy());

    fireEvent.click(dock().getByTestId("conversation-new"));
    await waitFor(() => expect(host.of("conversation.setRefs")).toHaveLength(1));
    expect(host.of("conversation.setRefs")[0]!.input.refs).toEqual([
      expect.objectContaining({ kind: "note", targetId: "note_1" }),
    ]);
    await waitFor(() => expect(dock().getByTestId("dock-ref-note-note_1")).toBeTruthy());

    // 2. Switch to session-less comic work `wc`, queue pending ref + type draft + send -> clears draft cleanly after first send!
    fireEvent.click(screen.getByTestId("sidebar-entry-library"));
    await openShelf("comic");
    await openWorkPage("open-res_c1");
    await waitFor(() => expect(dock().getByTestId("dock-scope-header").textContent).toContain("首轮漫画"));
    openDockKind("note");
    fireEvent.click(await dock().findByTestId("dock-note-cite-note_1"));
    fireEvent.click(dock().getByTestId("dock-tab-chat"));
    await waitFor(() => expect(dock().getByTestId("dock-ref-note-note_1")).toBeTruthy());

    const input = dock().getByTestId("agent-composer") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "第一次提问应该发完清空" } });
    fireEvent.click(dock().getByTestId("agent-send"));
    await waitFor(() => expect(host.of("agent.send")).toHaveLength(1));
    await waitFor(() => expect((dock().getByTestId("agent-composer") as HTMLTextAreaElement).value).toBe(""));
    expect(host.of("conversation.setRefs").length).toBeGreaterThanOrEqual(2);
  });

  it("gives expanded work ConversationTab its real work scope (not global) and shows work/project entity name in right dock header instead of conversation title", async () => {
    const host = setupDockHost();
    render(<App />);
    await openVideoReader();
    openDockKind("chat");
    await waitFor(() => expect(dock().getByTestId("conversation-title").textContent).toBe("角色动机讨论"));

    // Expand the implicit work conversation (`ses_w1`, titled "角色动机讨论") into a full-screen main tab.
    fireEvent.click(dock().getByTestId("dock-chat-expand"));
    await waitFor(() => expect(screen.getByTestId("page-agent")).toBeTruthy());

    // Right dock header MUST show entity name `作品《合成动画》`, NEVER conversation title `角色动机讨论`!
    await waitFor(() => expect(dock().getByTestId("dock-scope-header").textContent).toContain("合成动画"));
    expect(dock().getByTestId("dock-scope-header").textContent).not.toContain("角色动机讨论");

    // Full-screen ConversationTab's `@` MentionPicker & ConversationBar MUST query `{ kind: "work", id: "wv" }` (NOT `global`)!
    const mainAgent = within(screen.getByTestId("page-agent"));
    fireEvent.click(mainAgent.getByTestId("chat-mention-trigger"));
    await waitFor(() => expect(host.of("scope.mentionCandidates").some((c) => c.input.scope?.kind === "work" && c.input.scope?.id === "wv")).toBe(true));

    fireEvent.click(mainAgent.getByTestId("conversation-history"));
    await waitFor(() => expect(host.of("conversation.history").some((c) => c.input.scope?.kind === "work" && c.input.scope?.id === "wv")).toBe(true));
  });

  it("binds a work opened INSIDE a project directly to work scope with zero workBridge UI, disables direct note creation on ProjectHome dock, and preserves promote/move actions on work conversations", async () => {
    const promoted: Array<Record<string, unknown>> = [];
    const moved: Array<Record<string, unknown>> = [];
    const host = setupDockHost({
      overrides: {
        "project.get": () => ({
          project: { id: "prj_1", name: "演出分析项目", goal: "", status: "active", modelConnectionId: null, counts: {} },
          materials: [],
          terms: [],
          sessions: [],
          pendingNotes: [],
        }),
        "conversation.history": (input) => {
          const scope = input.scope as { kind: string; id?: string } | undefined;
          if (scope?.kind === "work" && scope.id === "wv") {
            return {
              current: "ses_w1",
              scopeLabel: "合成动画",
              items: [{ sessionId: "ses_w2", title: "分镜节奏拆解", excerpt: "节奏很快", runCount: 1, updatedAt: "2026-11-28T08:00:00.000Z" }],
            };
          }
          return { current: "ses_proj_1", scopeLabel: "演出分析项目", items: [] };
        },
        "conversation.current": (input) => {
          const scope = input.scope as { kind: string; id?: string } | undefined;
          if (scope?.kind === "project" && scope.id === "prj_1") {
            return { conversation: { sessionId: "ses_proj_1", title: "项目总对话", contextId: "prj_1", scope, kind: "project", runCount: 1, updatedAt: "2026-11-28T09:20:00.000Z" } };
          }
          if (scope?.kind === "work" && scope.id === "wv") {
            return { conversation: { sessionId: "ses_w1", title: "角色动机讨论", contextId: null, scope, kind: "work", runCount: 2, updatedAt: "2026-11-28T09:10:00.000Z" } };
          }
          return { conversation: null };
        },
        "session.stream": (input) => ({
          sessionId: input.sessionId,
          scope: input.sessionId === "ses_proj_1" ? { kind: "project", id: "prj_1" } : { kind: "work", id: "wv" },
          items: input.sessionId === "ses_w1"
            ? [{ kind: "user", id: "u1", at: "2026-11-28T09:05:00.000Z", runId: "r1", text: "主角为什么转身", quickTask: null }, { kind: "agent", id: "a1", at: "2026-11-28T09:06:00.000Z", runId: "r1", status: "succeeded", text: "因为前文埋了伏笔。", error: null }]
            : input.sessionId === "ses_proj_1"
              ? [{ kind: "user", id: "u_proj_1", at: "2026-11-28T09:15:00.000Z", runId: "r_proj_1", text: "项目进展如何", quickTask: null }, { kind: "agent", id: "a_proj_1", at: "2026-11-28T09:16:00.000Z", runId: "r_proj_1", status: "succeeded", text: "已完成分镜与素材梳理。", error: null }]
              : [],
          refs: [],
          hasMore: false,
        }),
        "conversation.move": (input) => {
          moved.push(input);
          return { conversation: { sessionId: input.sessionId, title: "角色动机讨论", contextId: "prj_1", scope: { kind: "project", id: "prj_1" }, kind: "project", runCount: 2, updatedAt: "2026-11-28T09:25:00.000Z" } };
        },
        "conversation.promoteToProject": (input) => {
          promoted.push(input);
          return {
            project: { id: "prj_new", name: "合成动画", goal: "", status: "active", modelConnectionId: null, counts: {} },
            conversation: { sessionId: input.sessionId, title: "角色动机讨论", contextId: "prj_new", scope: { kind: "project", id: "prj_new" }, kind: "project", runCount: 2, updatedAt: "2026-11-28T09:30:00.000Z" },
          };
        },
      },
    });
    render(<App />);

    // 1. Outside project on a work reader: "转为新项目" button is present on DockTopicBar and invokes conversation.promoteToProject.
    await openVideoReader();
    openDockKind("chat");
    await waitFor(() => expect(dock().getByTestId("dock-chat-promote-project")).toBeTruthy());
    fireEvent.click(dock().getByTestId("dock-chat-promote-project"));
    await waitFor(() => expect(promoted).toEqual([{ sessionId: "ses_w1" }]));

    // 2. Switch into prj_1 -> ProjectHome right dock binds to project scope and hides bubble-save-note & dock-note-input.
    fireEvent.click(screen.getByTestId("context-open-prj_1"));
    await waitFor(() => expect(dock().getByTestId("dock-scope-header").textContent).toContain("演出分析项目"));
    await waitFor(() => expect(dock().getByTestId("bubble-agent-a_proj_1")).toBeTruthy());
    expect(dock().queryByTestId("bubble-save-note-a_proj_1")).toBeNull();
    openDockKind("note");
    await waitFor(() => expect(dock().getByTestId("dock-note-project-hint")).toBeTruthy());
    expect(dock().queryByTestId("dock-note-input")).toBeNull();

    // 3. Open the video reader INSIDE prj_1 -> right dock binds directly to work scope (`work:wv`), NOT project scope,
    // talks directly to the work's own conversation, shows zero workBridge UI ("打开项目对话" / dock-work-topics),
    // and keeps move-to-project available in the work topic switcher!
    openDockKind("chat");
    fireEvent.click(screen.getByTestId("sidebar-entry-library"));
    const activeHost = () => within(document.querySelector<HTMLElement>('[data-testid="context-host"][data-active="true"]')!);
    fireEvent.click(await activeHost().findByTestId("section-all-video"));
    fireEvent.click(await activeHost().findByTestId("open-res_v1"));
    await waitFor(() => expect(activeHost().getByTestId("page-work")).toBeTruthy());
    await waitFor(() => expect((activeHost().getByTestId("work-read") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(activeHost().getByTestId("work-read"));
    await waitFor(() => expect(dock().getByTestId("dock-scope-header").textContent).toContain("合成动画"));
    await waitFor(() => expect(dock().getByTestId("conversation-title").textContent).toBe("角色动机讨论"));
    await waitFor(() => expect(dock().getByTestId("bubble-save-note-a1")).toBeTruthy());

    fireEvent.click(dock().getByTestId("conversation-history"));
    await waitFor(() => expect(dock().getByTestId("conversation-panel")).toBeTruthy());
    expect(dock().queryByTestId("dock-work-topics")).toBeNull();
    expect(dock().getByTestId("conversation-panel").textContent).not.toContain("打开项目对话");
    fireEvent.click(dock().getByTestId("dock-topic-move-ses_w1"));
    fireEvent.click(await dock().findByTestId("dock-topic-move-ses_w1-to-prj_1"));
    await waitFor(() => expect(moved.some((m) => m.sessionId === "ses_w1" && (m.scope as { kind: string; id: string })?.id === "prj_1")).toBe(true));
    expect(host.calls.length).toBeGreaterThan(0);
  });

  it("renders DockTopicBar without workBridge UI for a project scope", async () => {
    setupDockHost({
      overrides: {
        "conversation.history": () => ({ current: "ses_proj_1", scopeLabel: "演出分析项目", items: [] }),
      },
    });
    render(
      <DockTopicBar
        t={t}
        contextId="prj_1"
        scope={{ kind: "project", id: "prj_1" }}
        activeSession={{ sessionId: "ses_proj_1", title: "项目总对话", runCount: 1, updatedAt: "2026-12-06T09:10:00.000Z" }}
        fallbackTitle="演出分析项目"
        version={0}
        formatDate={i18n.formatDate}
        canProjects
        onSelectSession={vi.fn()}
        onNewSession={vi.fn()}
        onRenameSession={vi.fn(async () => true)}
        onDeleteSession={vi.fn(async () => true)}
        onError={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("conversation-history"));
    await screen.findByTestId("conversation-panel");
    expect(screen.queryByTestId("dock-work-topics")).toBeNull();
    expect(screen.queryByTestId("dock-chat-promote-project")).toBeNull();
  });

  it("supports one-click tagging (recent tags first), ProjectHome cross-work tag filtering, and QuickNoteModal pre-save tags (A-154, #192)", async () => {
    const projectNote = {
      ...SAMPLE_NOTE,
      id: "note_b",
      title: "作品 B 分镜笔记",
      workId: "wc",
      workTitle: "合成漫画",
      tags: ["作画"],
    };
    const projectShot = {
      ...SAMPLE_SHOT,
      id: "shot_a",
      title: "作品 A 第 1 话 01:24",
      workId: "wv",
      workTitle: "合成动画",
      tags: ["作画"],
    };
    const projectVoice = {
      ...SAMPLE_VOICE,
      id: "cap_a",
      title: "作品 A 录音",
      workId: "wv",
      workTitle: "合成动画",
      tags: ["配乐"],
    };
    let allItems = [projectShot, projectNote, projectVoice];
    let recentTags = ["作画", "配乐", "伏笔"];
    const tagCalls: Array<{ cmd: string; input: Record<string, unknown> }> = [];

    const host = setupDockHost({
      projects: [{ id: "prj_1", name: "演出分析项目", goal: "跨作品作画整理", status: "active" }],
      overrides: {
        "tags.recent": () => ({ tags: recentTags }),
        "scope.records": (input) => {
          const filter = (input.filter ?? {}) as { type?: string; tag?: string };
          const tagCounts = new Map<string, number>();
          for (const item of allItems) {
            for (const tag of item.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
          }
          const availableTags = [...tagCounts.entries()].map(([tag, count]) => ({ tag, count }));
          const byTag = filter.tag ? allItems.filter((item) => item.tags.includes(filter.tag!)) : allItems;
          const counts = {
            all: byTag.length,
            note: byTag.filter((i) => i.kind === "note").length,
            recording: byTag.filter((i) => i.kind === "recording").length,
            screenshot: byTag.filter((i) => i.kind === "screenshot").length,
          };
          const items = filter.type && filter.type !== "all" ? byTag.filter((i) => i.kind === filter.type) : byTag;
          return { scope: input.scope, items, total: items.length, counts, availableTags };
        },
        "conversation.current": () => ({
          conversation: { sessionId: "ses_proj_1", title: "项目总对话", contextId: "prj_1", scope: { kind: "project", id: "prj_1" }, kind: "project", runCount: 1, updatedAt: "2026-12-06T09:00:00.000Z" },
        }),
        "conversation.history": () => ({
          current: "ses_proj_1",
          scopeLabel: "演出分析项目",
          items: [{ sessionId: "ses_proj_1", title: "项目总对话", excerpt: "", runCount: 1, updatedAt: "2026-12-06T09:00:00.000Z" }],
        }),
        "screenshot.tags": (input) => {
          tagCalls.push({ cmd: "screenshot.tags", input });
          const nextTags = input.tags as string[];
          allItems = allItems.map((item) => (item.id === input.screenshotId ? { ...item, tags: nextTags } : item));
          recentTags = [...new Set([...nextTags, ...recentTags])];
          return { screenshot: { id: input.screenshotId, tags: nextTags } };
        },
        "capture.tags": (input) => {
          tagCalls.push({ cmd: "capture.tags", input });
          const nextTags = input.tags as string[];
          allItems = allItems.map((item) => (item.id === input.sessionId ? { ...item, tags: nextTags } : item));
          recentTags = [...new Set([...nextTags, ...recentTags])];
          return { session: { id: input.sessionId, tags: nextTags } };
        },
        "notes.get": (input) => ({ objectId: input.objectId, revision: 2, document: { blocks: [] } }),
        "notes.tags": (input) => {
          tagCalls.push({ cmd: "notes.tags", input });
          const nextTags = input.tags as string[];
          allItems = allItems.map((item) => (item.id === input.objectId ? { ...item, tags: nextTags } : item));
          recentTags = [...new Set([...nextTags, ...recentTags])];
          return { objectId: input.objectId, revision: 3, tags: nextTags };
        },
      },
    });
    render(<App />);

    // Open ProjectHome and switch right dock to 全部 tab.
    fireEvent.click(await screen.findByTestId("context-open-prj_1"));
    await waitFor(() => expect(dock().getByTestId("dock-scope-header").textContent).toContain("演出分析项目"));
    openDockKind("all");

    // Tag filter bar shows available tags across the project; clicking "作画" filters across Work A screenshot + Work B note
    // and hides untagged conversations so counts remain honest.
    const filterBar = await dock().findByTestId("dock-tag-filter-bar");
    expect(within(filterBar).getByTestId("dock-tag-filter-作画")).toBeTruthy();
    expect(within(filterBar).getByTestId("dock-tag-filter-配乐")).toBeTruthy();
    expect(dock().getByTestId("dock-tab-chat-count").textContent).toBe("1");

    fireEvent.click(within(filterBar).getByTestId("dock-tag-filter-作画"));
    await waitFor(() => {
      expect(dock().getByTestId("dock-all-open-screenshot-shot_a")).toBeTruthy();
      expect(dock().getByTestId("dock-all-open-note-note_b")).toBeTruthy();
      expect(dock().queryByTestId("dock-all-open-recording-cap_a")).toBeNull();
      expect(dock().queryByTestId("dock-all-open-conversation-ses_proj_1")).toBeNull();
    });
    expect(dock().queryByTestId("dock-tab-chat-count")).toBeNull();
    expect(dock().getByTestId("dock-tab-all-count").textContent).toBe("2");

    // Clear tag filter -> all records and conversation return.
    fireEvent.click(within(filterBar).getByTestId("dock-tag-filter-all"));
    await waitFor(() => expect(dock().getByTestId("dock-all-open-recording-cap_a")).toBeTruthy());

    // One-click tagging on a screenshot card (recent tags shown first, click "伏笔" adds it via screenshot.tags).
    openDockKind("screenshot");
    fireEvent.click(await dock().findByTestId("dock-screenshot-tag-shot_a-add"));
    const popover = await dock().findByTestId("dock-screenshot-tag-shot_a-popover");
    fireEvent.click(await within(popover).findByTestId("dock-screenshot-tag-shot_a-pick-伏笔"));
    await waitFor(() => expect(tagCalls).toContainEqual({
      cmd: "screenshot.tags",
      input: { screenshotId: "shot_a", tags: ["作画", "伏笔"] },
    }));

    // One-click tagging on a voice card via capture.tags.
    openDockKind("voice");
    fireEvent.click(await dock().findByTestId("dock-voice-tag-cap_a-add"));
    const voicePop = await dock().findByTestId("dock-voice-tag-cap_a-popover");
    fireEvent.click(await within(voicePop).findByTestId("dock-voice-tag-cap_a-pick-作画"));
    await waitFor(() => expect(tagCalls).toContainEqual({
      cmd: "capture.tags",
      input: { sessionId: "cap_a", tags: ["配乐", "作画"] },
    }));

    // One-click tagging on a note card via notes.tags (fetches revision then saves).
    openDockKind("note");
    fireEvent.click(await dock().findByTestId("dock-note-tag-note_b-remove-作画"));
    await waitFor(() => expect(tagCalls).toContainEqual({
      cmd: "notes.tags",
      input: { objectId: "note_b", expectedRevision: 2, tags: [] },
    }));

    // Pre-save tagging in QuickNoteModal passes selected tags through onSave.
    cleanup();
    const savedModal: Array<{ text: string; tags?: readonly string[] }> = [];
    render(
      <QuickNoteModal
        t={t}
        open
        openNonce={1}
        targetKey="work:wv"
        initialItems={[]}
        initialDraft=""
        onDraftChange={vi.fn()}
        onSave={async (text, _items, tags) => { savedModal.push({ text, tags }); return true; }}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("quick-note-tag-add"));
    const modalPop = await screen.findByTestId("quick-note-tag-popover");
    fireEvent.click(await within(modalPop).findByTestId("quick-note-tag-pick-作画"));
    fireEvent.change(screen.getByTestId("quick-note-input"), { target: { value: "带标签的速记" } });
    fireEvent.click(screen.getByTestId("quick-note-send"));
    await waitFor(() => expect(savedModal).toEqual([{ text: "带标签的速记", tags: ["作画"] }]));

    // One-click tagging inside shot-popout immediately after taking a screenshot, IME safety, cross-realm outside-click,
    // and clean state reset when a second screenshot replaces the popout.
    cleanup();
    const shotPopoutCalls: Array<Record<string, unknown>> = [];
    let shotSeq = 0;
    installHost({
      overrides: {
        "screenshot.save": () => {
          shotSeq += 1;
          return { screenshot: { id: `shot_pop_${shotSeq}`, title: `第 ${shotSeq} 话 · 00:10`, tags: [] } };
        },
        "screenshot.image": (input) => ({ url: `manga-media://h/shot/${String(input.screenshotId)}` }),
        "tags.recent": () => ({ tags: ["作画", "伏笔"] }),
        "screenshot.tags": (input) => {
          shotPopoutCalls.push(input);
          return { screenshot: { id: input.screenshotId, tags: input.tags } };
        },
      },
    });
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const foreignWin = iframe.contentWindow!;
    const foreignDoc = iframe.contentDocument!;
    setPopoutOpener(() => foreignWin);
    try {
      function ShotPopoutHarness() {
        const shots = useScreenshots({ i18n, setError: vi.fn(), setNotice: vi.fn(), contextId: null });
        return (
          <div>
            <button
              type="button"
              data-testid="trigger-shot"
              onClick={() => { void shots.port.save({ resourceId: "res_v1", data: "AA==", video: { positionMs: 10_000 } }); }}
            >
              take
            </button>
            {shots.dialog}
          </div>
        );
      }
      render(<ShotPopoutHarness />);
      fireEvent.click(screen.getByTestId("trigger-shot"));
      const shotPopout = await within(foreignDoc.body).findByTestId("shot-popout");
      fireEvent.click(within(shotPopout).getByTestId("shot-popout-tag-add"));
      const shotPop = await within(shotPopout).findByTestId("shot-popout-tag-popover");
      fireEvent.click(await within(shotPop).findByTestId("shot-popout-tag-pick-作画"));
      await waitFor(() => expect(shotPopoutCalls).toContainEqual({ screenshotId: "shot_pop_1", tags: ["作画"] }));
      // IME composition Enter must not commit prematurely; regular Enter creates the new tag.
      const tagInput = within(shotPop).getByTestId("shot-popout-tag-input");
      fireEvent.compositionStart(tagInput);
      fireEvent.change(tagInput, { target: { value: "名场面" } });
      fireEvent.keyDown(tagInput, { key: "Enter", isComposing: true });
      expect(shotPopoutCalls).toHaveLength(1);
      fireEvent.compositionEnd(tagInput);
      fireEvent.keyDown(tagInput, { key: "Enter" });
      await waitFor(() => expect(shotPopoutCalls).toContainEqual({ screenshotId: "shot_pop_1", tags: ["作画", "名场面"] }));
      // Cross-realm outside-click inside detached popout closes the tag popover cleanly.
      const savedBanner = within(shotPopout).getByTestId("shot-popout-saved");
      expect(savedBanner instanceof window.Node).toBe(false);
      fireEvent.mouseDown(savedBanner);
      await waitFor(() => expect(within(shotPopout).queryByTestId("shot-popout-tag-popover")).toBeNull());
      // Open popover on shot 1, then take shot 2 -> TagStrip remounts via key={shot.id}, resetting open state & holdEscape.
      fireEvent.click(within(shotPopout).getByTestId("shot-popout-tag-add"));
      await within(shotPopout).findByTestId("shot-popout-tag-popover");
      fireEvent.click(screen.getByTestId("trigger-shot"));
      await waitFor(() => expect(within(foreignDoc.body).getByTestId("shot-popout-saved").textContent).toContain("第 2 话"));
      expect(within(foreignDoc.body).queryByTestId("shot-popout-tag-popover")).toBeNull();
      // Escape now closes the popout directly (holdEscape was cleanly reset by unmount).
      fireEvent.keyDown(foreignWin, { key: "Escape" });
      await waitFor(() => expect(within(foreignDoc.body).queryByTestId("shot-popout")).toBeNull());
      expect(host.calls.length).toBeGreaterThan(0);
    } finally {
      setPopoutOpener(null);
      iframe.remove();
    }
  });

  it("supports dock multi-select batch tag/untag, mindmap node insertion (batch, single card, inline create, dedup, shot-popout), and hides mindmap actions when module is disabled (A-154, #194)", async () => {
    const projectNote = {
      ...SAMPLE_NOTE,
      id: "note_b",
      title: "作品 B 分镜笔记",
      workId: "wc",
      workTitle: "合成漫画",
      tags: ["旧标签"],
    };
    const projectShot = {
      ...SAMPLE_SHOT,
      id: "shot_a",
      title: "作品 A 第 1 话 01:24",
      workId: "wv",
      workTitle: "合成动画",
      tags: ["旧标签"],
    };
    const projectVoice = {
      ...SAMPLE_VOICE,
      id: "cap_a",
      title: "作品 A 录音",
      workId: "wv",
      workTitle: "合成动画",
      tags: [],
    };
    let allItems = [projectShot, projectNote, projectVoice];
    let recentTags = ["作画", "配乐"];
    const batchCalls: Array<Record<string, unknown>> = [];
    const mindmapEdits: Array<Record<string, unknown>> = [];
    const mapsByProject: Record<string, Array<{ id: string; title: string; nodes: number }>> = {
      prj_1: [],
    };
    const mapDocs: Record<string, {
      map: { id: string; projectId: string; title: string; theme: string; createdAt: string; updatedAt: string };
      nodes: Array<{ id: string; parentId: string | null; sortKey: string; text: string; collapsed: boolean; refs: Array<{ id: string; kind: string; targetId: string; label: string; state: "ok"; summary: string }> }>;
      ops: { canUndo: boolean; canRedo: boolean; undoLabel: null; redoLabel: null };
    }> = {};

    const buildHost = (facets: string[]) => setupDockHost({
      facets,
      projects: [{ id: "prj_1", name: "演出分析项目", goal: "排视频结构", status: "active" }],
      overrides: {
        "tags.recent": () => ({ tags: recentTags }),
        "scope.records": (input) => {
          const filter = (input.filter ?? {}) as { type?: string; tag?: string };
          const tagCounts = new Map<string, number>();
          for (const item of allItems) {
            for (const tag of item.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
          }
          const availableTags = [...tagCounts.entries()].map(([tag, count]) => ({ tag, count }));
          const byTag = filter.tag ? allItems.filter((item) => item.tags.includes(filter.tag!)) : allItems;
          const counts = {
            all: byTag.length,
            note: byTag.filter((i) => i.kind === "note").length,
            recording: byTag.filter((i) => i.kind === "recording").length,
            screenshot: byTag.filter((i) => i.kind === "screenshot").length,
          };
          const items = filter.type && filter.type !== "all" ? byTag.filter((i) => i.kind === filter.type) : byTag;
          return { scope: input.scope, items, total: items.length, counts, availableTags };
        },
        "conversation.current": () => ({
          conversation: { sessionId: "ses_proj_1", title: "项目总对话", contextId: "prj_1", scope: { kind: "project", id: "prj_1" }, kind: "project", runCount: 1, updatedAt: "2026-12-06T09:00:00.000Z" },
        }),
        "conversation.history": () => ({
          current: "ses_proj_1",
          scopeLabel: "演出分析项目",
          items: [{ sessionId: "ses_proj_1", title: "项目总对话", excerpt: "", runCount: 1, updatedAt: "2026-12-06T09:00:00.000Z" }],
        }),
        "records.batchTags": (input) => {
          batchCalls.push(input);
          const targets = input.items as Array<{ kind: string; id: string }>;
          const add = (input.add as string[] | undefined) ?? [];
          const remove = new Set((input.remove as string[] | undefined) ?? []);
          const keySet = new Set(targets.map((t) => `${t.kind}:${t.id}`));
          const updatedItems: Array<{ kind: string; id: string; tags: string[] }> = [];
          allItems = allItems.map((item) => {
            if (!keySet.has(`${item.kind}:${item.id}`)) return item;
            const kept = item.tags.filter((tag) => !remove.has(tag));
            const next = [...new Set([...kept, ...add])];
            updatedItems.push({ kind: item.kind, id: item.id, tags: next });
            return { ...item, tags: next };
          });
          if (add.length) recentTags = [...new Set([...add, ...recentTags])];
          return { updated: updatedItems.length, unchanged: 0, items: updatedItems };
        },
        "mindmap.list": (input) => ({ maps: mapsByProject[String(input.projectId)] ?? [] }),
        "mindmap.create": (input) => {
          const mapId = "mmp_new_1";
          const summary = { id: mapId, projectId: String(input.projectId), title: String(input.title), theme: "pink", nodes: 2, createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:00:00.000Z" };
          mapsByProject[String(input.projectId)] = [summary, ...(mapsByProject[String(input.projectId)] ?? [])];
          mapDocs[mapId] = {
            map: summary,
            nodes: [
              { id: "mmn_root", parentId: null, sortKey: "a", text: summary.title, collapsed: false, refs: [] },
              { id: "mmn_child", parentId: "mmn_root", sortKey: "a", text: "第一段槽点", collapsed: false, refs: [] },
            ],
            ops: { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
          };
          return { map: summary };
        },
        "mindmap.get": (input) => mapDocs[String(input.mapId)]!,
        "mindmap.edit": (input) => {
          mindmapEdits.push(input);
          const doc = mapDocs[String(input.mapId)]!;
          const actions = input.actions as Array<{ type: string; nodeId: string; kind: string; targetId: string; label?: string }>;
          for (const action of actions) {
            if (action.type !== "addRef") continue;
            const node = doc.nodes.find((n) => n.id === action.nodeId);
            node?.refs.push({ id: `mmr_${node.refs.length + 1}`, kind: action.kind, targetId: action.targetId, label: action.label ?? "", state: "ok", summary: "" });
          }
          return { doc, created: [] };
        },
      },
    });

    buildHost(["agent", "library", "notes", "voice", "projects", "mindmap", "whiteboard", "settings"]);
    render(<App />);

    // 1. Open ProjectHome dock -> 全部 -> toggle 多选.
    fireEvent.click(await screen.findByTestId("context-open-prj_1"));
    await waitFor(() => expect(dock().getByTestId("dock-scope-header").textContent).toContain("演出分析项目"));
    openDockKind("all");
    await dock().findByTestId("dock-all-open-screenshot-shot_a");

    // Direct 1-click mindmap button is visible on non-conversation rows before entering batch mode.
    expect(dock().getByTestId("dock-all-mindmap-screenshot-shot_a")).toBeTruthy();

    fireEvent.click(dock().getByTestId("dock-batch-toggle"));
    await dock().findByTestId("dock-batch-bar");
    // Conversations are untaggable (no checkbox); note, screenshot, and recording each have a checkbox.
    expect(dock().queryByTestId("dock-batch-check-conversation-ses_proj_1")).toBeNull();
    fireEvent.click(dock().getByTestId("dock-batch-check-screenshot-shot_a"));
    fireEvent.click(dock().getByTestId("dock-batch-check-note-note_b"));
    fireEvent.click(dock().getByTestId("dock-batch-check-recording-cap_a"));
    expect(dock().getByTestId("dock-batch-count").textContent).toContain("3");

    // 2. Batch add tag "高光" with IME guard, then verify cross-work tag filter shows all 3 records!
    fireEvent.click(dock().getByTestId("dock-batch-add-tag"));
    const addInput = await dock().findByTestId("dock-batch-add-input");
    fireEvent.compositionStart(addInput);
    fireEvent.change(addInput, { target: { value: "高光" } });
    fireEvent.keyDown(addInput, { key: "Enter", isComposing: true });
    expect(batchCalls).toHaveLength(0);
    fireEvent.compositionEnd(addInput);
    fireEvent.keyDown(addInput, { key: "Enter" });
    await waitFor(() => expect(batchCalls).toHaveLength(1));
    expect(batchCalls[0]).toEqual({
      items: [
        { kind: "screenshot", id: "shot_a" },
        { kind: "note", id: "note_b" },
        { kind: "recording", id: "cap_a" },
      ],
      add: ["高光"],
    });

    const filterBar = await dock().findByTestId("dock-tag-filter-bar");
    const highlightChip = await within(filterBar).findByTestId("dock-tag-filter-高光");
    expect(highlightChip.textContent).toContain("3");

    // 3. Pruning regression: narrowing the tag filter to "旧标签" hides cap_a and prunes it from selectedMap
    // so hidden items are never mutated; removing the active filter tag then empties the list and prunes to 0.
    fireEvent.click(within(filterBar).getByTestId("dock-tag-filter-旧标签"));
    await waitFor(() => expect(dock().getByTestId("dock-batch-count").textContent).toContain("2"));
    fireEvent.click(dock().getByTestId("dock-batch-remove-tag"));
    const removePop = await dock().findByTestId("dock-batch-remove-popover");
    fireEvent.click(within(removePop).getByTestId("dock-batch-remove-pick-旧标签"));
    await waitFor(() => expect(batchCalls).toHaveLength(2));
    expect(batchCalls[1]).toEqual({
      items: [
        { kind: "screenshot", id: "shot_a" },
        { kind: "note", id: "note_b" },
      ],
      remove: ["旧标签"],
    });
    await waitFor(() => expect(dock().getByTestId("dock-batch-count").textContent).toContain("0"));

    // Clear filter and use "全选" to re-select all 3 visible items for mindmap insertion.
    fireEvent.click(within(filterBar).getByTestId("dock-tag-filter-all"));
    await waitFor(() => expect(dock().getByTestId("dock-all-open-recording-cap_a")).toBeTruthy());
    fireEvent.click(await dock().findByTestId("dock-batch-select-all"));
    await waitFor(() => expect(dock().getByTestId("dock-batch-count").textContent).toContain("3"));

    // 4. Batch "放进导图节点": project has no mindmaps yet -> create one inline -> pick child node -> confirm!
    fireEvent.click(dock().getByTestId("dock-batch-mindmap"));
    const dialog = await screen.findByTestId("mindmap-insert-dialog");
    await within(dialog).findByTestId("mindmap-insert-no-maps");
    fireEvent.click(within(dialog).getByTestId("mindmap-insert-new-toggle"));
    const newTitle = within(dialog).getByTestId("mindmap-insert-new-title");
    fireEvent.compositionStart(newTitle);
    fireEvent.change(newTitle, { target: { value: "吐槽视频结构" } });
    fireEvent.keyDown(newTitle, { key: "Enter", isComposing: true });
    expect(mapsByProject.prj_1).toHaveLength(0);
    fireEvent.compositionEnd(newTitle);
    fireEvent.keyDown(newTitle, { key: "Enter" });

    const childNodeBtn = await within(dialog).findByTestId("mindmap-insert-node-mmn_child");
    fireEvent.click(childNodeBtn);
    fireEvent.click(within(dialog).getByTestId("mindmap-insert-confirm"));
    await waitFor(() => expect(mindmapEdits).toHaveLength(1));
    expect(mindmapEdits[0]).toMatchObject({
      mapId: "mmp_new_1",
      label: "addRef",
      actions: [
        { type: "addRef", nodeId: "mmn_child", kind: "screenshot", targetId: "shot_a" },
        { type: "addRef", nodeId: "mmn_child", kind: "recording", targetId: "cap_a" },
        { type: "addRef", nodeId: "mmn_child", kind: "note", targetId: "note_b" },
      ],
    });
    // Batch mode closes automatically after inserting into mindmap.
    await waitFor(() => expect(screen.queryByTestId("mindmap-insert-dialog")).toBeNull());
    expect(dock().queryByTestId("dock-batch-bar")).toBeNull();

    // 5. Single-card "放进导图" on screenshot card targeting the SAME child node deduplicates cleanly (0 extra edits).
    openDockKind("screenshot");
    fireEvent.click(await dock().findByTestId("dock-screenshot-mindmap-shot_a"));
    const dedupDialog = await screen.findByTestId("mindmap-insert-dialog");
    fireEvent.click(await within(dedupDialog).findByTestId("mindmap-insert-node-mmn_child"));
    fireEvent.click(within(dedupDialog).getByTestId("mindmap-insert-confirm"));
    await waitFor(() => expect(screen.queryByTestId("mindmap-insert-dialog")).toBeNull());
    expect(mindmapEdits).toHaveLength(1);

    // 6. Disabled mindmap module hides ALL mindmap insertion buttons across dock & batch bar.
    cleanup();
    buildHost(["agent", "library", "notes", "voice", "projects", "settings"]);
    render(<App />);
    fireEvent.click(await screen.findByTestId("context-open-prj_1"));
    await waitFor(() => expect(dock().getByTestId("dock-scope-header").textContent).toContain("演出分析项目"));
    openDockKind("all");
    await dock().findByTestId("dock-all-open-screenshot-shot_a");
    expect(dock().queryByTestId("dock-all-mindmap-screenshot-shot_a")).toBeNull();
    fireEvent.click(dock().getByTestId("dock-batch-toggle"));
    await dock().findByTestId("dock-batch-bar");
    expect(dock().queryByTestId("dock-batch-mindmap")).toBeNull();
    fireEvent.click(dock().getByTestId("dock-batch-cancel"));
    openDockKind("screenshot");
    await dock().findByTestId("dock-screenshot-card-shot_a");
    expect(dock().queryByTestId("dock-screenshot-mindmap-shot_a")).toBeNull();
    openDockKind("note");
    await dock().findByTestId("dock-note-card-note_b");
    expect(dock().queryByTestId("dock-note-mindmap-note_b")).toBeNull();
    openDockKind("voice");
    await dock().findByTestId("dock-voice-card-cap_a");
    expect(dock().queryByTestId("dock-voice-mindmap-cap_a")).toBeNull();

    // 7. Inline AddToMindmapDialog inside detached shot-popout window (`frame="inline"`).
    cleanup();
    const popoutEdits: Array<Record<string, unknown>> = [];
    installHost({
      overrides: {
        "screenshot.save": () => ({ screenshot: { id: "shot_pop_mm", title: "第 3 话 · 00:42", tags: [] } }),
        "screenshot.image": () => ({ url: "manga-media://h/shot/shot_pop_mm" }),
        "project.list": () => ({ projects: [{ id: "prj_1", name: "演出分析项目" }] }),
        "mindmap.list": () => ({ maps: [{ id: "mmp_new_1", title: "吐槽视频结构", nodes: 2 }] }),
        "mindmap.get": () => mapDocs.mmp_new_1!,
        "mindmap.edit": (input) => {
          popoutEdits.push(input);
          return { doc: mapDocs.mmp_new_1!, created: [] };
        },
      },
    });
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const foreignWin = iframe.contentWindow!;
    const foreignDoc = iframe.contentDocument!;
    setPopoutOpener(() => foreignWin);
    try {
      function ShotPopoutMindmapHarness() {
        const shots = useScreenshots({ i18n, setError: vi.fn(), setNotice: vi.fn(), contextId: "prj_1", canMindmap: true });
        return (
          <div>
            <button
              type="button"
              data-testid="trigger-shot-mm"
              onClick={() => { void shots.port.save({ resourceId: "res_v1", data: "AA==", video: { positionMs: 42_000 } }); }}
            >
              take
            </button>
            {shots.dialog}
          </div>
        );
      }
      render(<ShotPopoutMindmapHarness />);
      fireEvent.click(screen.getByTestId("trigger-shot-mm"));
      const shotPopout = await within(foreignDoc.body).findByTestId("shot-popout");
      fireEvent.click(within(shotPopout).getByTestId("shot-popout-mindmap"));
      const inlineDialog = await within(shotPopout).findByTestId("mindmap-insert-dialog");
      // Opening inline new-map input holds Escape inside shot-popout so Escape closes the input instead of the whole popout.
      fireEvent.click(within(inlineDialog).getByTestId("mindmap-insert-new-toggle"));
      const inlineNewTitle = await within(inlineDialog).findByTestId("mindmap-insert-new-title");
      fireEvent.keyDown(foreignWin, { key: "Escape" });
      expect(within(foreignDoc.body).getByTestId("shot-popout")).toBeTruthy();
      fireEvent.keyDown(inlineNewTitle, { key: "Escape" });
      await waitFor(() => expect(within(inlineDialog).queryByTestId("mindmap-insert-new-title")).toBeNull());
      expect(within(foreignDoc.body).getByTestId("shot-popout")).toBeTruthy();
      fireEvent.click(await within(inlineDialog).findByTestId("mindmap-insert-node-mmn_root"));
      fireEvent.click(within(inlineDialog).getByTestId("mindmap-insert-confirm"));
      await waitFor(() => expect(popoutEdits).toHaveLength(1));
      expect(popoutEdits[0]).toMatchObject({
        mapId: "mmp_new_1",
        actions: [{ type: "addRef", nodeId: "mmn_root", kind: "screenshot", targetId: "shot_pop_mm" }],
      });
    } finally {
      setPopoutOpener(null);
      iframe.remove();
    }
  });

  it("adapts flat peer tabs per tab kind (Manga 5, Novel 4, Rough Cut 2 defaulting to 片段), respects module gating, preserves saved preference across fallbacks, and maps legacy conversation tab to chat", async () => {
    // 1. Contextual DockScope unit checks across every focused tab kind (including inside a project).
    const baseTab = { id: "t1", title: "标题", view: {}, history: { entries: [], index: 0 } };
    expect(dockScopeOfTab({ ...baseTab, kind: "reader", target: { resourceId: "r_v", workId: "w_v", mediaKind: "video" } }, "prj_1")).toMatchObject({
      scope: { kind: "work", id: "w_v" },
      contextId: "prj_1",
      dockMode: "work",
      mediaKind: "video",
      chatHidden: false,
    });
    expect(dockScopeOfTab({ ...baseTab, kind: "reader", target: { resourceId: "r_solo", mediaKind: "video" } }, "prj_1")).toMatchObject({
      scope: { kind: "resource", id: "r_solo" },
      contextId: "prj_1",
      dockMode: "work",
      mediaKind: "video",
    });
    expect(dockScopeOfTab({ ...baseTab, kind: "library", target: { page: "work", workId: "w_c", kind: "comic" } }, "prj_1")).toMatchObject({
      scope: { kind: "work", id: "w_c" },
      contextId: "prj_1",
      dockMode: "work",
      mediaKind: "comic",
    });
    expect(dockScopeOfTab({ ...baseTab, kind: "note", target: { objectId: "n1", workId: "w_n", mediaKind: "novel" } }, "prj_1")).toMatchObject({
      scope: { kind: "work", id: "w_n" },
      contextId: "prj_1",
      dockMode: "work",
      mediaKind: "novel",
      activeObjectId: "n1",
    });
    expect(dockScopeOfTab({ ...baseTab, kind: "roughcut", title: "第一集高光", target: { projectId: "prj_1", objectId: "cut_1" } }, "prj_1")).toMatchObject({
      scope: { kind: "project", id: "prj_1" },
      contextId: "prj_1",
      dockMode: "roughcut",
      activeObjectId: "cut_1",
      activeObjectTitle: "第一集高光",
      label: "第一集高光",
    });
    expect(dockScopeOfTab({ ...baseTab, kind: "whiteboard", title: "分镜板", target: { projectId: "prj_1", objectId: "wb_1" } }, "prj_1", { projectName: "演出分析项目" })).toMatchObject({
      scope: { kind: "project", id: "prj_1" },
      contextId: "prj_1",
      dockMode: "whiteboard",
      activeObjectId: "wb_1",
      activeObjectTitle: "分镜板",
      label: "演出分析项目",
    });
    expect(dockScopeOfTab({ ...baseTab, kind: "mindmap", title: "角色导图", target: { projectId: "prj_1", objectId: "mm_1" } }, "prj_1", { projectName: "演出分析项目" })).toMatchObject({
      scope: { kind: "project", id: "prj_1" },
      contextId: "prj_1",
      dockMode: "mindmap",
      activeObjectId: "mm_1",
      activeObjectTitle: "角色导图",
      label: "演出分析项目",
    });
    expect(dockScopeOfTab({ ...baseTab, kind: "draft", title: "解说文稿", target: { projectId: "prj_1", objectId: "dr_1" } }, "prj_1", { projectName: "演出分析项目" })).toMatchObject({
      scope: { kind: "project", id: "prj_1" },
      contextId: "prj_1",
      dockMode: "draft",
      activeObjectId: "dr_1",
      activeObjectTitle: "解说文稿",
      label: "演出分析项目",
    });
    expect(scopeOfTab({ ...baseTab, kind: "library", target: { page: "work", workId: "w_v" } }, "prj_1")).toEqual({ kind: "work", id: "w_v" });

    // 2. Legacy `dock.tab = "conversation"` maps cleanly to `chat` on startup.
    setupDockHost({ dock: { tab: "conversation" } });
    render(<App />);
    await waitFor(() => expect(dock().getByTestId("dock-tab-chat").getAttribute("aria-selected")).toBe("true"));
    cleanup();

    // 3. Manga (5 peers: hides 片段) and Novel (4 peers: hides 截图 & 片段) + non-mutating fallback when saved tab is `"clip"`.
    const host = setupDockHost({
      dock: { tab: "clip" },
      overrides: {
        "works.list": (input) => {
          const items = input.kind === "comic"
            ? [work("wc", "comic", "res_c1")]
            : input.kind === "novel"
              ? [work("wn", "novel", "res_n1")]
              : [work("wv", "video", "res_v1")];
          return { items, total: items.length, nextCursor: null };
        },
        "works.get": (input) => {
          if (input.workId === "wc") return workDetail("wc", "comic", "合成漫画", [{ id: "res_c1", title: "第 1 话", kind: "comic", ordinalLabel: "第 1 话", available: true }]);
          if (input.workId === "wn") return workDetail("wn", "novel", "合成小说", [{ id: "res_n1", title: "第 1 卷", kind: "novel", ordinalLabel: "第 1 卷", available: true }]);
          return workDetail("wv", "video", "合成动画", [{ id: "res_v1", title: "开场", kind: "video", ordinalLabel: "第 1 话", available: true }]);
        },
      },
    });
    render(<App />);
    await openShelf("comic");
    await openWorkPage("open-res_c1");
    await waitFor(() => expect(dock().getByTestId("dock-tabs").getAttribute("data-count")).toBe("5"));
    expect(dock().getAllByRole("tab").map((tab) => tab.getAttribute("data-testid"))).toEqual([
      "dock-tab-all",
      "dock-tab-note",
      "dock-tab-screenshot",
      "dock-tab-voice",
      "dock-tab-chat",
    ]);
    // Saved `clip` falls back to `all` on Manga without mutating saved `dock.tab`!
    expect(dock().getByTestId("dock-tab-all").getAttribute("aria-selected")).toBe("true");
    expect(host.of("settings.setShell").some((c) => c.input.dock?.tab === "all")).toBe(false);

    // Switch to Novel -> 4 peers (`all`, `note`, `voice`, `chat`).
    fireEvent.click(screen.getByTestId("sidebar-entry-library"));
    await openShelf("novel");
    await openWorkPage("open-res_n1");
    await waitFor(() => expect(dock().getByTestId("dock-tabs").getAttribute("data-count")).toBe("4"));
    expect(dock().getAllByRole("tab").map((tab) => tab.getAttribute("data-testid"))).toEqual([
      "dock-tab-all",
      "dock-tab-note",
      "dock-tab-voice",
      "dock-tab-chat",
    ]);

    // Switch to Anime -> 6 peers and saved `clip` preference is still active!
    fireEvent.click(screen.getByTestId("sidebar-entry-library"));
    await openShelf("video");
    await openWorkPage("open-res_v1");
    await waitFor(() => expect(dock().getByTestId("dock-tabs").getAttribute("data-count")).toBe("6"));
    expect(dock().getByTestId("dock-tab-clip").getAttribute("aria-selected")).toBe("true");
    cleanup();

    // 4. Rough Cut tab (`dockMode === "roughcut"`): 2 peers (`片段` default, `对话`), independent `dock.roughcutTab` persistence.
    const rcHost = setupDockHost({
      dock: { tab: "note" },
      items: [
        { type: "roughcut", id: "cut_1", title: "第一集高光", contextId: "prj_1", updatedAt: "2026-12-06T10:00:00.000Z" },
      ],
      overrides: {
        "roughcut.list": () => ({ cuts: [{ id: "cut_1", projectId: "prj_1", title: "第一集高光", clips: 0, totalMs: 0, updatedAt: "2026-12-06T10:00:00.000Z" }] }),
        "roughcut.get": () => ({
          cut: { id: "cut_1", projectId: "prj_1", title: "第一集高光", createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:00:00.000Z" },
          clips: [],
          totalMs: 0,
          ops: { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
          exporting: false,
        }),
        "roughcut.plan": () => ({ plan: { cutId: "cut_1", options: { mode: "merge" }, compatible: false, separable: false, clips: [], problems: [], tracks: { audio: [], subtitle: [] }, totalMs: 0 } }),
        "roughcut.exports": () => ({ exports: [] }),
        "project.get": () => ({
          project: { id: "prj_1", name: "演出分析项目", goal: "", status: "active", modelConnectionId: null, counts: {} },
          materials: [],
          terms: [],
          sessions: [],
          pendingNotes: [],
        }),
      },
    });
    render(<App />);
    fireEvent.click(await screen.findByTestId("context-toggle-prj_1"));
    fireEvent.click(await screen.findByTestId("sidebar-item-roughcut-cut_1"));
    await waitFor(() => expect(dock().getByTestId("dock-panel").getAttribute("data-dock-mode")).toBe("roughcut"));
    expect(dock().getByTestId("dock-tabs").getAttribute("data-count")).toBe("2");
    expect(dock().getAllByRole("tab").map((tab) => tab.getAttribute("data-testid"))).toEqual(["dock-tab-clip", "dock-tab-chat"]);
    expect(dock().getByTestId("dock-tab-clip").getAttribute("aria-selected")).toBe("true");
    // Switching to `对话` on Rough Cut persists `dock.roughcutTab = "chat"` without touching `dock.tab = "note"`.
    fireEvent.click(dock().getByTestId("dock-tab-chat"));
    await waitFor(() => expect(rcHost.of("settings.setShell").some((c) => c.input.dock?.roughcutTab === "chat")).toBe(true));
    expect(rcHost.of("settings.setShell").some((c) => c.input.dock?.tab !== undefined)).toBe(false);
    cleanup();

    // 5. Module gating: hiding notes, voice, and video hides 笔记, 录音, and 片段 peer tabs.
    setupDockHost({ facets: ["agent", "library", "settings", "comic", "projects"] });
    render(<App />);
    await waitFor(() => expect(dock().getByTestId("dock-tabs")).toBeTruthy());
    expect(dock().getAllByRole("tab").map((tab) => tab.getAttribute("data-testid"))).toEqual([
      "dock-tab-all",
      "dock-tab-screenshot",
      "dock-tab-chat",
    ]);
  });

  it("exposes + 加入粗剪 on video-anchored notes and video screenshots (gated on roughcut), focuses 片段 on manga:dock-focus-clip, maps clip tool labels, and enforces narrow-320px CSS rules", async () => {
    // Localized tool labels for clip.list and clip.get.
    expect(localizedToolName(t, "clip.list")).toBe("列出视频片段");
    expect(localizedToolName(t, "clip.get")).toBe("查看视频片段");

    // Static CSS guards: narrow 320px container query, 3x2 grid for 6 tabs, 12px dock body padding, zero raw hex in styles-dock.css.
    const dockCss = readFileSync(join(process.cwd(), "apps/desktop/src/renderer/styles-dock.css"), "utf8");
    const dockCssNoComments = dockCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const frameCss = readFileSync(join(process.cwd(), "apps/desktop/src/renderer/styles-frame.css"), "utf8");
    expect(dockCss).toContain("container-type: inline-size;");
    expect(dockCss).toContain("container-name: dock;");
    expect(dockCss).toContain("@container dock (max-width: 392px)");
    expect(dockCss).toContain("grid-template-columns: repeat(3, minmax(0, 1fr));");
    expect(dockCssNoComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(frameCss).toContain(".shell-dock-body { display: flex; flex-direction: column; flex: 1 1 0; min-height: 0; padding: 8px 12px 12px; }");

    // + 加入粗剪 buttons on video-anchored notes and video screenshots when roughcut facet is enabled.
    const rcHost = setupDockHost({
      overrides: {
        "roughcut.list": () => ({ cuts: [{ id: "cut_1", title: "第一集高光" }] }),
      },
    });
    render(<App />);
    await openVideoReader();

    // Emitting clip.changed triggers a live scope.records refresh.
    const recordsBefore = rcHost.of("scope.records").length;
    act(() => { rcHost.emitNotice("clip.changed", { clipId: "vclip_2", resourceId: "res_v1", workId: "wv", action: "created" }); });
    await waitFor(() => expect(rcHost.of("scope.records").length).toBeGreaterThan(recordsBefore));

    openDockKind("note");
    expect(await dock().findByTestId("dock-note-roughcut-note_1")).toBeTruthy();
    openDockKind("screenshot");
    expect(await dock().findByTestId("dock-screenshot-roughcut-shot_1")).toBeTruthy();

    // CustomEvent `manga:dock-focus-clip` switches right dock straight to `片段`.
    act(() => {
      window.dispatchEvent(new CustomEvent("manga:dock-focus-clip", { detail: { clipId: "vclip_1" } }));
    });
    await waitFor(() => expect(dock().getByTestId("dock-tab-clip").getAttribute("aria-selected")).toBe("true"));

    // Disabling roughcut module hides + 加入粗剪 on both notes and screenshots.
    cleanup();
    setupDockHost({ facets: ["agent", "library", "settings", "comic", "video", "notes", "voice", "projects"] });
    render(<App />);
    await openVideoReader();
    openDockKind("note");
    await dock().findByTestId("dock-note-card-note_1");
    expect(dock().queryByTestId("dock-note-roughcut-note_1")).toBeNull();
    openDockKind("screenshot");
    await dock().findByTestId("dock-screenshot-card-shot_1");
    expect(dock().queryByTestId("dock-screenshot-roughcut-shot_1")).toBeNull();
  });

  it("hides redundant ScopeFilterSelect on Work Home, preserves workId/mediaKind on NoteTab retarget, and localizes/opens clip project materials", async () => {
    // Clip material & whiteboard ref labels exist and do not leak raw i18n keys.
    expect(t("projects.materials.kind.clip")).toBe("片段");
    expect(t("whiteboard.ref.kind.clip")).toBe("片段");

    const host = setupDockHost({
      projects: [{ id: "prj_1", name: "测试项目" }],
      items: [
        { type: "note", id: "note_novel_work", title: "小说总评笔记", contextId: "prj_1", workId: "wn", workTitle: "星海游记", mediaKind: "novel", updatedAt: "2026-12-09T09:00:00.000Z" },
      ],
      overrides: {
        "notes.get": (input) => {
          if (input.objectId === "note_novel_work") {
            return {
              objectId: "note_novel_work",
              revision: 1,
              title: "小说总评笔记",
              tags: [],
              workId: "wn",
              workTitle: "星海游记",
              workMediaKind: "novel",
              document: { blocks: [{ id: "b1", type: "paragraph", text: "无锚点作品级笔记" }] },
              sources: [],
              sourceStatus: "none",
            };
          }
          return {
            objectId: String(input.objectId),
            revision: 1,
            title: "第一集伏笔",
            tags: [],
            workId: "wv",
            workTitle: "合成动画",
            workMediaKind: "video",
            document: { blocks: [{ id: "b1", type: "paragraph", text: "分镜分析" }] },
            sources: [{ blockId: "b1", anchorId: "anc_1", resourceId: "res_v1", revisionId: "rev_v1", locator: JSON.stringify({ kind: "temporal", startMs: 12000 }), workId: "wv", workTitle: "合成动画", mediaKind: "video" }],
            sourceStatus: "linked",
          };
        },
        "project.get": () => ({
          project: { id: "prj_1", name: "测试项目", status: "active", description: "", modelConnectionId: null },
          materials: [{
            id: "mat_clip_1",
            kind: "clip",
            targetId: "vclip_1",
            label: "高能转场片段",
            state: "ok",
            opens: { resourceId: "res_v1", mediaKind: "video", workId: "wv", position: { kind: "temporal", startMs: 42000 } },
          }],
          objects: { whiteboards: [], mindmaps: [], drafts: [], roughcuts: [] },
          terms: [],
          pendingNotesCount: 0,
        }),
      },
    });
    render(<App />);

    // 1. On Work Home (`scope: work`, `resourceId: null`), ScopeFilterSelect is hidden (no redundant 整个空间 dropdown).
    await openShelf("video");
    await openWorkPage("open-res_v1");
    await waitFor(() => expect(dock().getByTestId("dock-panel").getAttribute("data-dock-mode")).toBe("work"));
    expect(dock().queryByTestId("dock-filter-scope")).toBeNull();

    // 2. Opening an anchorless Novel work-linked NoteTab retargets workId + mediaKind ("novel") -> 4 flat peers (no 片段/截图), bound to work:wn, and hides ScopeFilterSelect (no resourceId).
    fireEvent.click(screen.getByTestId("nav-note"));
    await waitFor(() => expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("note"));
    const novelNoteBtn = await screen.findByText("小说总评笔记");
    fireEvent.click(novelNoteBtn);
    await waitFor(() => expect(host.of("notes.get").some((c) => c.input.objectId === "note_novel_work")).toBe(true));
    await waitFor(() => expect(dock().getByTestId("dock-panel").getAttribute("data-dock-mode")).toBe("work"));
    await waitFor(() => expect(host.of("scope.records").some((c) => c.input.scope?.kind === "work" && c.input.scope?.id === "wn")).toBe(true));
    expect(dock().queryByTestId("dock-tab-clip")).toBeNull();
    expect(dock().queryByTestId("dock-tab-screenshot")).toBeNull();
    expect(dock().getByTestId("dock-tab-note")).toBeTruthy();
    expect(dock().queryByTestId("dock-filter-scope")).toBeNull();

    // 3. Switching to project home: clip project material renders "片段" (not raw key) and opens video reader at anchor.
    fireEvent.click(screen.getByTestId("nav-home"));
    await waitFor(() => expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("home"));
    fireEvent.click(screen.getByTestId("context-open-prj_1"));
    await waitFor(() => expect(screen.getByTestId("page-project")).toBeTruthy());
    const matBtn = await screen.findByTestId("material-open-mat_clip_1");
    expect(screen.getByTestId("page-project").textContent).toContain("片段");
    expect(screen.getByTestId("page-project").textContent).not.toContain("projects.materials.kind.clip");
    fireEvent.click(matBtn);
    await waitFor(() => expect(screen.getByTestId("video-reader")).toBeTruthy());

    // 4. Opening an episode video note in its own NoteTab preserves workId + mediaKind ("video") -> work scope with 6 peers + 2-option ScopeFilterSelect.
    openDockKind("note");
    const openNoteBtn = await dock().findByTestId("dock-note-open-note_1");
    fireEvent.click(openNoteBtn);
    await waitFor(() => expect(screen.getByTestId("note-editor")).toBeTruthy());
    await waitFor(() => expect(dock().getByTestId("dock-panel").getAttribute("data-dock-mode")).toBe("work"));
    await waitFor(() => expect(host.of("scope.records").some((c) => c.input.scope?.kind === "work" && c.input.scope?.id === "wv")).toBe(true));
    expect(dock().getByTestId("dock-tab-clip")).toBeTruthy();
    const noteScopeSelect = dock().getByTestId("dock-filter-scope") as HTMLSelectElement;
    expect([...noteScopeSelect.options].map((o) => o.value)).toEqual(["all", "unit"]);
  });

  it("preserves active DockNotesTab and typed draft when rapid dock tab switches overlap stale refresh responses", async () => {
    const host = setupDockHost();
    const manga = (window as unknown as { manga: { command: (p: { commandId: string; input?: Record<string, unknown> }) => Promise<{ status: string; value?: unknown; error?: unknown }> } }).manga;
    const origCommand = manga.command.bind(manga);
    let delayWorkspaceGets = false;
    const pendingWsGets: Array<{ snapshot: Promise<{ status: string; value?: unknown; error?: unknown }>; release: () => void }> = [];
    manga.command = (payload) => {
      if (delayWorkspaceGets && payload.commandId === "workspace.get") {
        // Capture the shell snapshot at call time (just like a slow IPC call in flight before the next setShell).
        const snapshot = origCommand(payload);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        pendingWsGets.push({ snapshot, release });
        return gate.then(() => snapshot);
      }
      return origCommand(payload);
    };

    render(<App />);
    await openShelf("video");
    await openWorkPage("open-res_v1");
    await waitFor(() => expect(dock().getByTestId("dock-tab-chat")).toBeTruthy());

    // Arm delayed workspace.get responses and rapidly click 对话 -> 笔记, then type a note draft.
    delayWorkspaceGets = true;
    fireEvent.click(dock().getByTestId("dock-tab-chat"));
    await waitFor(() => expect(pendingWsGets.length).toBeGreaterThanOrEqual(1));

    fireEvent.click(dock().getByTestId("dock-tab-note"));
    const input = (await dock().findByTestId("dock-note-input")) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "快速切换不丢草稿" } });
    expect(input.value).toBe("快速切换不丢草稿");
    await waitFor(() => expect(pendingWsGets.length).toBeGreaterThanOrEqual(2));

    // Resolve the STALE refresh (from 对话, carrying dock.tab === "chat") BEFORE the newer 笔记 refresh!
    const staleRefresh = pendingWsGets[0]!;
    const latestRefresh = pendingWsGets[pendingWsGets.length - 1]!;
    await act(async () => {
      staleRefresh.release();
      await staleRefresh.snapshot;
      await new Promise((r) => setTimeout(r, 20));
    });

    // Stale refresh must NOT bounce the dock back to 对话 or unmount/wipe the typed note draft!
    expect(dock().getByTestId("dock-tab-note").getAttribute("aria-selected")).toBe("true");
    expect((dock().getByTestId("dock-note-input") as HTMLTextAreaElement).value).toBe("快速切换不丢草稿");
    expect((dock().getByTestId("dock-note-save") as HTMLButtonElement).disabled).toBe(false);

    // Release remaining refreshes and verify the draft still saves cleanly.
    delayWorkspaceGets = false;
    await act(async () => {
      for (const item of pendingWsGets) item.release();
      await latestRefresh.snapshot;
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(dock().getByTestId("dock-tab-note").getAttribute("aria-selected")).toBe("true");
    expect((dock().getByTestId("dock-note-input") as HTMLTextAreaElement).value).toBe("快速切换不丢草稿");
    fireEvent.click(dock().getByTestId("dock-note-save"));
    await waitFor(() => expect(host.of("notes.create")).toHaveLength(1));
    expect(host.of("notes.create")[0]!.input).toMatchObject({ text: "快速切换不丢草稿", workId: "wv" });
  });
});
