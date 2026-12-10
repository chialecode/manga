/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import type { RoughcutCandidate, RoughcutCandidatesResult, VideoClipView } from "@manga/contracts";
import { DEFAULT_SHELL_PREFERENCE } from "@manga/contracts/reading";
import type { DockScope } from "../../apps/desktop/src/renderer/agent-surface.ts";
import { DockClipsTab } from "../../apps/desktop/src/renderer/dock/dock-clips-tab.tsx";
import { DockRoughcutClipsTab } from "../../apps/desktop/src/renderer/dock/dock-roughcut-clips-tab.tsx";
import { VideoPlayer, type VideoDoc, type VideoSettings } from "../../apps/desktop/src/renderer/readers/video-player.tsx";
import { resetVideoSupport } from "../../apps/desktop/src/renderer/readers/video-support.ts";
import { quoteTags } from "../../apps/desktop/src/renderer/lib/quote-tags.ts";
import { RoughcutTab, RoughcutView } from "../../apps/desktop/src/renderer/pages/projects/roughcut/roughcut-tab.tsx";
import { ServicesProvider, type Services } from "../../apps/desktop/src/renderer/workspace/services.tsx";
import { ReaderTab } from "../../apps/desktop/src/renderer/workspace/views/reader-tabs.tsx";
import { TabProvider } from "../../apps/desktop/src/renderer/workspace/tab-context.tsx";
import { WorkspaceProvider } from "../../apps/desktop/src/renderer/workspace/context.tsx";
import type { WorkspaceController } from "../../apps/desktop/src/renderer/workspace/controller.ts";
import { installMatchMedia, installMediaElement, installPicture, installPointerEvent, removeMatchMedia } from "../helpers/dom.ts";
import { tabContext } from "../helpers/ui-host.ts";

Element.prototype.scrollIntoView = () => {};

const i18n = createTranslator("zh-CN");

type CommandCall = { commandId: string; input: Record<string, unknown> };
type NoticeEvent = { topic: string; payload: Record<string, unknown> };
type CommandHandler = (input: Record<string, unknown>) => unknown;

function installMockHost(handlers: Record<string, CommandHandler> = {}) {
  const calls: CommandCall[] = [];
  const listeners = new Set<(notice: NoticeEvent) => void>();

  (window as unknown as { manga: unknown }).manga = {
    async command(payload: { commandId: string; input: Record<string, unknown> }) {
      calls.push({ commandId: payload.commandId, input: payload.input });
      const handler = handlers[payload.commandId];
      if (!handler) return { status: "ok", value: {} };
      try {
        return { status: "ok", value: handler(payload.input) };
      } catch (error) {
        const err = error as { code?: string; message?: string; details?: unknown };
        return {
          status: "error",
          error: { code: err.code ?? "INTERNAL", message: err.message ?? "failed", details: err.details },
        };
      }
    },
    onNotice(listener: (notice: NoticeEvent) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };

  return {
    calls,
    of: (id: string) => calls.filter((call) => call.commandId === id),
    emit: (topic: string, payload: Record<string, unknown>) => {
      for (const listener of [...listeners]) listener({ topic, payload });
    },
  };
}

function makeServices(overrides: Partial<Services> = {}) {
  const setError = vi.fn();
  const setNotice = vi.fn();
  const bump = vi.fn();
  const openAnchor = vi.fn(async () => undefined);
  const openResource = vi.fn(async () => undefined);
  const openSettings = vi.fn();
  const services: Services = {
    i18n,
    t: i18n.t,
    host: { layout: { channel: "development", pointerPath: "", partitions: {}, writable: true, recovery: "none" }, writable: true, vaultAvailable: true },
    facets: new Set(["agent", "library", "settings", "video", "notes", "voice", "projects", "roughcut"]),
    shell: DEFAULT_SHELL_PREFERENCE,
    currentContext: "prj_1",
    settings: {},
    workspace: {},
    setError,
    setNotice,
    refresh: vi.fn(async () => undefined),
    shelfKey: 0,
    bump,
    projectsVersion: 0,
    changedProjects: vi.fn(),
    scan: {} as Services["scan"],
    pkg: {} as Services["pkg"],
    update: {} as Services["update"],
    recorder: { duck: { active: false, mode: "none" }, settings: {} } as unknown as Services["recorder"],
    voiceOn: true,
    keyBindings: {} as Services["keyBindings"],
    screenshots: {} as Services["screenshots"],
    openMatch: vi.fn(),
    matchVersion: 0,
    reviewRecording: vi.fn(),
    saveReadingStyle: vi.fn(async () => undefined),
    conversationVersion: 0,
    conversationsChanged: vi.fn(),
    listsVersion: 0,
    open: {
      resource: openResource,
      continueWork: vi.fn(),
      episode: vi.fn(async () => undefined),
      work: vi.fn(),
      library: vi.fn(),
      note: vi.fn(),
      noteSource: vi.fn(async () => undefined),
      anchor: openAnchor,
      screenshot: vi.fn(async () => undefined),
      semanticHit: vi.fn(),
      project: vi.fn(async () => undefined),
      projectMaterial: vi.fn(),
      embed: vi.fn(async () => undefined),
      conversation: vi.fn(async () => undefined),
      resumeConversation: vi.fn(async () => undefined),
      item: vi.fn(async () => undefined),
      atPlace: vi.fn(async () => undefined),
      settings: openSettings,
      records: vi.fn(),
      objects: vi.fn(),
      createObject: vi.fn(async () => true),
      search: vi.fn(),
      downloads: vi.fn(),
      keys: vi.fn(),
      newTab: vi.fn(),
      reopenTab: vi.fn(),
      closeTab: vi.fn(),
      switchContext: vi.fn(async () => undefined),
      newConversation: vi.fn(async () => undefined),
      newProject: vi.fn(),
    },
    ...overrides,
  };
  return { services, setError, setNotice, bump, openAnchor, openResource, openSettings };
}

const WORK_SCOPE: DockScope = {
  scope: { kind: "work", id: "work_1" },
  contextId: "prj_1",
  dockMode: "work",
  label: "测试番剧",
  workId: "work_1",
  resourceId: "res_ep1",
  resourceRevisionId: "rev_ep1",
  mediaKind: "video",
  activeObjectId: null,
  activeObjectTitle: null,
  chatHidden: false,
  activeConversationSessionId: null,
  draftKey: "prj_1:work:work_1",
};

const SAMPLE_CLIPS: VideoClipView[] = [
  {
    id: "vclip_1",
    workId: "work_1",
    workTitle: "测试番剧",
    resourceId: "res_ep1",
    resourceRevisionId: "rev_ep1",
    resourceLabel: "ep01.mp4",
    inMs: 65_000,
    outMs: 91_000,
    durationMs: 26_000,
    title: "变身长镜头",
    note: "分镜衔接很顺滑",
    tags: ["作画", "名场面"],
    unitKind: "ordinal",
    unitType: "episode",
    unitNumber: 1,
    unitLabel: "第 1 话",
    sourceDurationMs: 1_440_000,
    available: true,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  },
  {
    id: "vclip_2",
    workId: "work_1",
    workTitle: "测试番剧",
    resourceId: "res_ep2",
    resourceRevisionId: "rev_ep2",
    resourceLabel: "ep02.mp4",
    inMs: 12_000,
    outMs: 22_000,
    durationMs: 10_000,
    title: "离线片段",
    note: "",
    tags: [],
    unitKind: "ordinal",
    unitType: "episode",
    unitNumber: 2,
    unitLabel: "第 2 话",
    sourceDurationMs: 1_440_000,
    available: false,
    createdAt: "2026-12-02T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
  },
];

function makeCandidate(overrides: Partial<RoughcutCandidate> & Pick<RoughcutCandidate, "id" | "source">): RoughcutCandidate {
  return {
    sourceRecordId: `rec_${overrides.id}`,
    resourceId: "res_ep1",
    resourceRevisionId: "rev_ep1",
    workId: "work_1",
    workTitle: "测试番剧",
    resourceLabel: "ep01.mp4",
    unitLabel: "第 1 话",
    inMs: 10_000,
    outMs: 20_000,
    durationMs: 10_000,
    sourceDurationMs: 120_000,
    isPointDefault: false,
    title: `候选 ${overrides.id}`,
    preview: "",
    tags: [],
    alreadyInCut: false,
    available: true,
    createdAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

const ALL_SEVEN_CANDIDATES: RoughcutCandidate[] = [
  makeCandidate({ id: "cand_clip", source: "clip", title: "作画高潮", preview: "手绘特效", inMs: 65_000, outMs: 91_000, durationMs: 26_000, tags: ["作画"] }),
  makeCandidate({ id: "cand_note_range", source: "note_range", title: "伏笔区间笔记", preview: "台词回收前面伏笔", inMs: 30_000, outMs: 45_000, durationMs: 15_000, tags: ["剧情"] }),
  makeCandidate({ id: "cand_voice", source: "voice_segment", title: "录音感想片段", preview: "这里配乐很惊艳", inMs: 48_000, outMs: 56_000, durationMs: 8_000 }),
  makeCandidate({ id: "cand_sibling", source: "sibling_cut", title: "姐妹粗剪片段", inMs: 5_000, outMs: 12_000, durationMs: 7_000, alreadyInCut: true }),
  makeCandidate({ id: "cand_note_point", source: "note_point", title: "关键眼神", isPointDefault: true, inMs: 17_000, outMs: 27_000, durationMs: 10_000 }),
  makeCandidate({ id: "cand_shot", source: "screenshot", title: "钟楼剪影截图", isPointDefault: true, inMs: 77_000, outMs: 87_000, durationMs: 10_000, available: false }),
  makeCandidate({ id: "cand_ep", source: "episode", title: "第 1 话", inMs: 0, outMs: 120_000, durationMs: 120_000, sourceDurationMs: 120_000 }),
];

let media: ReturnType<typeof installMediaElement> | null = null;
let picture: ReturnType<typeof installPicture> | null = null;

beforeEach(() => {
  quoteTags.reset();
  resetVideoSupport();
  installMatchMedia({ reducedMotion: true });
});

afterEach(() => {
  cleanup();
  media?.restore();
  media = null;
  picture?.restore();
  picture = null;
  quoteTags.reset();
  vi.restoreAllMocks();
  removeMatchMedia();
});

describe("styles-clips.css token hygiene", () => {
  it("uses semantic CSS tokens only with zero raw hex or rgb/rgba color literals", () => {
    const css = readFileSync(join(process.cwd(), "apps/desktop/src/renderer/styles-clips.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/i);
    expect(css).toContain("var(--color-subtle)");
    expect(css).toContain("var(--color-accent)");
  });
});

describe("DockClipsTab", () => {
  it("renders scoped clips, supports IME-safe inline rename/note edit, tags, jump, cite, + 加入粗剪, delete with confirm & undo, batch selection, and focusCard", async () => {
    let clips = SAMPLE_CLIPS.map((c) => ({ ...c, tags: [...c.tags] }));
    const host = installMockHost({
      "clip.list": (input) => {
        let result = [...clips];
        if (input.resourceId) result = result.filter((c) => c.resourceId === input.resourceId);
        if (input.tag) result = result.filter((c) => c.tags.includes(String(input.tag)));
        if (input.q) {
          const needle = String(input.q).toLowerCase();
          result = result.filter((c) => c.title.toLowerCase().includes(needle) || c.note.toLowerCase().includes(needle));
        }
        return { items: result, total: result.length };
      },
      "clip.update": (input) => {
        const clip = clips.find((c) => c.id === input.clipId)!;
        clip.title = String(input.title ?? clip.title);
        clip.note = String(input.note ?? clip.note);
        return { clip: { ...clip } };
      },
      "clip.tags": (input) => {
        const clip = clips.find((c) => c.id === input.clipId)!;
        clip.tags = [...(input.tags as string[])];
        return { clip: { ...clip } };
      },
      "clip.delete": (input) => {
        clips = clips.filter((c) => c.id !== input.clipId);
        return { deleted: true, clipId: input.clipId };
      },
      "clip.create": (input) => {
        const restored: VideoClipView = {
          ...SAMPLE_CLIPS[0]!,
          id: "vclip_restored",
          title: String(input.title ?? ""),
          note: String(input.note ?? ""),
          tags: [...((input.tags as string[] | undefined) ?? [])],
        };
        clips = [restored, ...clips];
        return { clip: restored };
      },
      "tags.recent": () => ({ tags: ["作画", "名场面", "转场"] }),
    });

    const env = makeServices();
    const onCiteToChat = vi.fn();
    const onSelectTag = vi.fn();
    const onTagMutated = vi.fn();
    const onAddToRoughcut = vi.fn();
    const onFocusConsumed = vi.fn();
    const onBatchToggle = vi.fn();
    const onVisibleChange = vi.fn();

    const { rerender } = render(
      <ServicesProvider value={env.services}>
        <DockClipsTab
          dockScope={WORK_SCOPE}
          filterMode="all"
          citedKeys={new Set(["clip:vclip_2"])}
          onCiteToChat={onCiteToChat}
          recordsVersion={0}
          focusCard={{ id: "vclip_1", nonce: 1 }}
          onFocusConsumed={onFocusConsumed}
          onSelectTag={onSelectTag}
          onTagMutated={onTagMutated}
          onAddToRoughcut={onAddToRoughcut}
          batch={{ active: true, selectedKeys: new Set(["clip:vclip_1"]), onToggle: onBatchToggle, onVisibleChange }}
        />
      </ServicesProvider>,
    );

    // Loads clips scoped to work_1 and focuses vclip_1.
    await waitFor(() => expect(screen.getByTestId("dock-clip-card-vclip_1")).toBeTruthy());
    expect(host.of("clip.list")[0]!.input).toMatchObject({ workId: "work_1" });
    expect(screen.getByTestId("dock-clip-range-vclip_1").textContent).toBe("1:05–1:31");
    expect(screen.getByTestId("dock-clip-duration-vclip_1").textContent).toBe("0:26");
    await waitFor(() => expect(screen.getByTestId("dock-clip-card-vclip_1").getAttribute("data-focused")).toBe("true"));
    expect(onFocusConsumed).toHaveBeenCalledWith(1);

    // Unavailable clip shows missing warning and disables jump & + 加入粗剪.
    expect(screen.getByTestId("dock-clip-missing-vclip_2").textContent).toContain("视频暂不可用");
    expect((screen.getByTestId("dock-clip-jump-vclip_2") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("dock-clip-roughcut-vclip_2") as HTMLButtonElement).disabled).toBe(true);

    // Batch integration reports visible clips with kind "clip" and toggles checkbox.
    await waitFor(() => expect(onVisibleChange).toHaveBeenCalled());
    expect(onVisibleChange.mock.calls.at(-1)![0]).toEqual([
      expect.objectContaining({ kind: "clip", id: "vclip_1", title: "变身长镜头" }),
      expect.objectContaining({ kind: "clip", id: "vclip_2", title: "离线片段" }),
    ]);
    fireEvent.click(screen.getByTestId("dock-batch-check-clip-vclip_1"));
    expect(onBatchToggle).toHaveBeenCalledWith(expect.objectContaining({ kind: "clip", id: "vclip_1" }));

    // Jump opens video at exact inMs..outMs anchor.
    fireEvent.click(screen.getByTestId("dock-clip-jump-vclip_1"));
    expect(env.openAnchor).toHaveBeenCalledWith({
      resourceId: "res_ep1",
      resourceRevisionId: "rev_ep1",
      locator: { kind: "temporal", startMs: 65_000, endMs: 91_000 },
    });

    // Cite calls onCiteToChat with kind "clip"; already-cited clip shows 已引用.
    fireEvent.click(screen.getByTestId("dock-clip-cite-vclip_1"));
    expect(onCiteToChat).toHaveBeenCalledWith({ kind: "clip", targetId: "vclip_1", workId: "work_1" }, "变身长镜头");
    expect(screen.getByTestId("dock-clip-cite-vclip_2").textContent).toContain("已引用");

    // + 加入粗剪 invokes onAddToRoughcut.
    fireEvent.click(screen.getByTestId("dock-clip-roughcut-vclip_1"));
    expect(onAddToRoughcut).toHaveBeenCalledWith(expect.objectContaining({ id: "vclip_1" }));

    // Tag picker adds a recent tag and fires onTagMutated.
    fireEvent.click(screen.getByTestId("dock-clip-tag-vclip_1-add"));
    fireEvent.click(await screen.findByTestId("dock-clip-tag-vclip_1-pick-转场"));
    await waitFor(() => expect(host.of("clip.tags")).toHaveLength(1));
    expect(host.of("clip.tags")[0]!.input).toEqual({ clipId: "vclip_1", tags: ["作画", "名场面", "转场"] });
    expect(onTagMutated).toHaveBeenCalledTimes(1);

    // Inline edit is IME-safe: Enter during composition does NOT submit; Enter after composition submits.
    fireEvent.click(screen.getByTestId("dock-clip-edit-vclip_1"));
    const titleInput = screen.getByTestId("dock-clip-edit-title-vclip_1");
    const noteInput = screen.getByTestId("dock-clip-edit-note-vclip_1");
    fireEvent.change(titleInput, { target: { value: "神回作画段落" } });
    fireEvent.change(noteInput, { target: { value: "一镜到底" } });
    fireEvent.compositionStart(titleInput);
    fireEvent.keyDown(titleInput, { key: "Enter", isComposing: true });
    expect(host.of("clip.update")).toHaveLength(0);
    fireEvent.compositionEnd(titleInput);
    fireEvent.keyDown(titleInput, { key: "Enter" });
    await waitFor(() => expect(host.of("clip.update")).toHaveLength(1));
    expect(host.of("clip.update")[0]!.input).toEqual({
      clipId: "vclip_1",
      title: "神回作画段落",
      note: "一镜到底",
    });
    await waitFor(() => expect(screen.getByTestId("dock-clip-note-vclip_1").textContent).toBe("一镜到底"));

    // Delete with confirmation + undo restores via clip.create.
    fireEvent.click(screen.getByTestId("dock-clip-delete-vclip_1"));
    expect(screen.getByTestId("dock-clip-delete-confirm-vclip_1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("dock-clip-delete-confirm-vclip_1"));
    await waitFor(() => expect(host.of("clip.delete")).toHaveLength(1));
    expect(host.of("clip.delete")[0]!.input).toEqual({ clipId: "vclip_1" });
    await waitFor(() => expect(screen.queryByTestId("dock-clip-card-vclip_1")).toBeNull());
    const lastNoticeCall = env.setNotice.mock.calls.at(-1)!;
    expect(lastNoticeCall[0]).toBe("片段已删除");
    expect(lastNoticeCall[1]?.label).toBe("撤销");
    act(() => { lastNoticeCall[1]!.onClick(); });
    await waitFor(() => expect(host.of("clip.create")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("dock-clip-card-vclip_restored")).toBeTruthy());

    // Switching filterMode to "unit" queries clip.list with resourceId, workId, and matchLogicalUnit for fansub/sibling alignment.
    rerender(
      <ServicesProvider value={env.services}>
        <DockClipsTab
          dockScope={WORK_SCOPE}
          filterMode="unit"
          citedKeys={new Set()}
          onCiteToChat={onCiteToChat}
          recordsVersion={1}
        />
      </ServicesProvider>,
    );
    await waitFor(() => expect(host.of("clip.list").some((call) => call.input.resourceId === "res_ep1" && call.input.workId === "work_1" && call.input.matchLogicalUnit === true)).toBe(true));
  });

  it("hides + 加入粗剪 when roughcut module is disabled and shows module-off state when video module is disabled", async () => {
    installMockHost({
      "clip.list": () => ({ items: [SAMPLE_CLIPS[0]], total: 1 }),
    });
    const noRoughcut = makeServices({ facets: new Set(["video", "notes"]) });
    const view = render(
      <ServicesProvider value={noRoughcut.services}>
        <DockClipsTab
          dockScope={WORK_SCOPE}
          filterMode="all"
          citedKeys={new Set()}
          onCiteToChat={vi.fn()}
          recordsVersion={0}
          onAddToRoughcut={vi.fn()}
        />
      </ServicesProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("dock-clip-card-vclip_1")).toBeTruthy());
    expect(screen.queryByTestId("dock-clip-roughcut-vclip_1")).toBeNull();

    const noVideo = makeServices({ facets: new Set(["notes"]) });
    view.rerender(
      <ServicesProvider value={noVideo.services}>
        <DockClipsTab
          dockScope={WORK_SCOPE}
          filterMode="all"
          citedKeys={new Set()}
          onCiteToChat={vi.fn()}
          recordsVersion={0}
        />
      </ServicesProvider>,
    );
    expect(screen.getByTestId("dock-clips-module-off")).toBeTruthy();
    fireEvent.click(screen.getByTestId("dock-clips-open-modules"));
    expect(noVideo.openSettings).toHaveBeenCalledWith("modules");
  });
});

describe("DockRoughcutClipsTab", () => {
  it("renders all 7 candidate sources, filters by source/tag/search, handles one-click + 加入粗剪, alreadyInCut, unavailable, and episode inline quick-add", async () => {
    const inCutIds = new Set<string>(["cand_sibling"]);
    const host = installMockHost({
      "roughcut.candidates": (input): RoughcutCandidatesResult => {
        const all = ALL_SEVEN_CANDIDATES.map((item) => ({
          ...item,
          alreadyInCut: inCutIds.has(item.id),
        }));
        let filtered = all;
        if (input.source && input.source !== "all") {
          filtered = filtered.filter((item) => item.source === input.source);
        }
        if (input.tag) {
          filtered = filtered.filter((item) => item.tags.includes(String(input.tag)));
        }
        if (input.q) {
          const needle = String(input.q).toLowerCase();
          filtered = filtered.filter((item) => item.title.toLowerCase().includes(needle) || item.preview.toLowerCase().includes(needle));
        }
        return {
          cutId: String(input.cutId),
          projectId: "prj_1",
          counts: {
            all: 7,
            clip: 1,
            note_range: 1,
            voice_segment: 1,
            sibling_cut: 1,
            note_point: 1,
            screenshot: 1,
            episode: 1,
          },
          availableTags: [
            { tag: "作画", count: 1 },
            { tag: "剧情", count: 1 },
          ],
          items: filtered,
        };
      },
      "roughcut.edit": (input) => {
        const actions = input.actions as Array<{ resourceId: string; inMs: number; outMs: number }>;
        if (actions[0]?.inMs === 65_000) inCutIds.add("cand_clip");
        return { doc: { cut: { id: input.cutId }, clips: [] }, created: ["rc_new"] };
      },
    });

    const env = makeServices();
    const onAddedToCut = vi.fn();

    const { rerender } = render(
      <ServicesProvider value={env.services}>
        <DockRoughcutClipsTab cutId="cut_1" projectId="prj_1" version={0} onAddedToCut={onAddedToCut} />
      </ServicesProvider>,
    );

    // All 7 sources rendered with badges, counts, point-window hint, and alreadyInCut state.
    await waitFor(() => expect(screen.getByTestId("dock-rc-card-cand_clip")).toBeTruthy());
    for (const candidate of ALL_SEVEN_CANDIDATES) {
      expect(screen.getByTestId(`dock-rc-card-${candidate.id}`)).toBeTruthy();
      expect(screen.getByTestId(`dock-rc-source-${candidate.id}`)).toBeTruthy();
    }
    expect(screen.getByTestId("dock-rc-filter-all-count").textContent).toBe("7");
    expect(screen.getByTestId("dock-rc-point-hint-cand_note_point").textContent).toBe("默认 10 秒");
    expect(screen.getByTestId("dock-rc-point-hint-cand_shot").textContent).toBe("默认 10 秒");

    // Pre-existing alreadyInCut button is disabled and shows 已在粗剪.
    const siblingBtn = screen.getByTestId("dock-rc-add-cand_sibling") as HTMLButtonElement;
    expect(siblingBtn.disabled).toBe(true);
    expect(siblingBtn.textContent).toContain("已在粗剪");

    // Unavailable screenshot candidate disables jump and add buttons and shows warning.
    expect(screen.getByTestId("dock-rc-unavailable-cand_shot").textContent).toContain("视频文件暂不可用");
    expect((screen.getByTestId("dock-rc-add-cand_shot") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("dock-rc-jump-cand_shot") as HTMLButtonElement).disabled).toBe(true);

    // One-click + 加入粗剪 calls roughcut.edit with exact actions schema and invokes onAddedToCut.
    fireEvent.click(screen.getByTestId("dock-rc-add-cand_clip"));
    await waitFor(() => expect(host.of("roughcut.edit")).toHaveLength(1));
    expect(host.of("roughcut.edit")[0]!.input).toEqual({
      cutId: "cut_1",
      label: "加入片段",
      actions: [{
        type: "add",
        resourceId: "res_ep1",
        resourceRevisionId: "rev_ep1",
        inMs: 65_000,
        outMs: 91_000,
        label: "作画高潮",
      }],
    });
    expect(onAddedToCut).toHaveBeenCalledTimes(1);
    await waitFor(() => expect((screen.getByTestId("dock-rc-add-cand_clip") as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByTestId("dock-rc-add-cand_clip").textContent).toContain("已在粗剪");

    // Jump on interval candidate opens video anchor; jump on episode candidate opens resource.
    fireEvent.click(screen.getByTestId("dock-rc-jump-cand_note_range"));
    expect(env.openAnchor).toHaveBeenCalledWith({
      resourceId: "res_ep1",
      resourceRevisionId: "rev_ep1",
      locator: { kind: "temporal", startMs: 30_000, endMs: 45_000 },
    });
    fireEvent.click(screen.getByTestId("dock-rc-jump-cand_ep"));
    expect(env.openResource).toHaveBeenCalledWith(
      { resourceId: "res_ep1", mediaKind: "video", workId: "work_1" },
      { title: "第 1 话" },
    );

    // Episode inline quick-add validates malformed time and invalid range (0 <= in < out <= duration).
    const epIn = screen.getByTestId("dock-rc-ep-in-cand_ep");
    const epOut = screen.getByTestId("dock-rc-ep-out-cand_ep");
    fireEvent.change(epIn, { target: { value: "bad" } });
    fireEvent.click(screen.getByTestId("dock-rc-add-cand_ep"));
    expect(screen.getByTestId("dock-rc-ep-error-cand_ep").textContent).toContain("时间的写法不对");
    expect(host.of("roughcut.edit")).toHaveLength(1);

    fireEvent.change(epIn, { target: { value: "0:30" } });
    fireEvent.change(epOut, { target: { value: "0:20" } });
    fireEvent.click(screen.getByTestId("dock-rc-add-cand_ep"));
    expect(screen.getByTestId("dock-rc-ep-error-cand_ep").textContent).toContain("终点要在起点之后");
    expect(host.of("roughcut.edit")).toHaveLength(1);

    // Out past duration (120s) is rejected.
    fireEvent.change(epIn, { target: { value: "0:10" } });
    fireEvent.change(epOut, { target: { value: "2:05" } });
    fireEvent.click(screen.getByTestId("dock-rc-add-cand_ep"));
    expect(screen.getByTestId("dock-rc-ep-error-cand_ep").textContent).toContain("不超过视频的长度");
    expect(host.of("roughcut.edit")).toHaveLength(1);

    // Valid range submits roughcut.edit and calls onAddedToCut.
    fireEvent.change(epIn, { target: { value: "0:12" } });
    fireEvent.change(epOut, { target: { value: "0:38" } });
    fireEvent.click(screen.getByTestId("dock-rc-add-cand_ep"));
    await waitFor(() => expect(host.of("roughcut.edit")).toHaveLength(2));
    expect(host.of("roughcut.edit")[1]!.input).toMatchObject({
      cutId: "cut_1",
      actions: [{ type: "add", resourceId: "res_ep1", inMs: 12_000, outMs: 38_000 }],
    });
    expect(onAddedToCut).toHaveBeenCalledTimes(2);

    // Source filter pill filters via roughcut.candidates.
    fireEvent.click(screen.getByTestId("dock-rc-filter-note_range"));
    await waitFor(() => expect(screen.queryByTestId("dock-rc-card-cand_clip")).toBeNull());
    expect(screen.getByTestId("dock-rc-card-cand_note_range")).toBeTruthy();
    fireEvent.click(screen.getByTestId("dock-rc-filter-all"));
    await waitFor(() => expect(screen.getByTestId("dock-rc-card-cand_clip")).toBeTruthy());

    // Tag filter & search filter query roughcut.candidates.
    fireEvent.change(screen.getByTestId("dock-rc-tag-filter"), { target: { value: "作画" } });
    await waitFor(() => expect(host.of("roughcut.candidates").some((c) => c.input.tag === "作画")).toBe(true));
    expect(screen.getByTestId("dock-rc-card-cand_clip")).toBeTruthy();
    expect(screen.queryByTestId("dock-rc-card-cand_note_range")).toBeNull();
    fireEvent.change(screen.getByTestId("dock-rc-tag-filter"), { target: { value: "" } });

    fireEvent.change(screen.getByTestId("dock-rc-search"), { target: { value: "配乐" } });
    await waitFor(() => expect(host.of("roughcut.candidates").some((c) => c.input.q === "配乐")).toBe(true));
    await waitFor(() => expect(screen.getByTestId("dock-rc-card-cand_voice")).toBeTruthy());

    // Bumping `version` triggers fresh roughcut.candidates request.
    const callsBeforeVersion = host.of("roughcut.candidates").length;
    rerender(
      <ServicesProvider value={env.services}>
        <DockRoughcutClipsTab cutId="cut_1" projectId="prj_1" version={1} onAddedToCut={onAddedToCut} />
      </ServicesProvider>,
    );
    await waitFor(() => expect(host.of("roughcut.candidates").length).toBeGreaterThan(callsBeforeVersion));
  });
});

describe("VideoPlayer & ReaderTab A–B 存为片段", () => {
  const baseSettings: VideoSettings = {
    rate: 1,
    rates: [0.5, 0.75, 1, 1.25, 1.5, 2, 3],
    customRate: 1.5,
    holdRate: 2,
    volume: 0.5,
    muted: false,
    seekStepSeconds: 5,
    autoNext: false,
    subtitlePlacement: "auto",
    subtitleSizePct: 5,
    subtitleFont: "sans",
    subtitleOutline: true,
    assStyle: "keep",
    shotSubtitles: true,
    pauseOnQuickNote: false,
  };

  const baseDoc: VideoDoc = {
    resourceId: "res_v",
    revisionId: "rev_v",
    workId: "work_1",
    title: "合成动画",
    episodeLabel: "第 1 话",
    durationMs: 120_000,
    available: true,
    audio: [{ index: 1, codec: "aac", language: "jpn", title: null, channels: 2, default: true }],
    episodes: [{ resourceId: "res_v", label: "第 1 话", available: true }],
  };

  function setupVideoMockHost(extra: Record<string, CommandHandler> = {}) {
    media = installMediaElement();
    picture = installPicture({ frame: { w: 1280, h: 720 }, video: { w: 1920, h: 1080 } });
    installPointerEvent();
    return installMockHost({
      "video.playbackPlan": () => ({
        resourceId: "res_v",
        revisionId: "rev_v",
        available: true,
        plan: { decision: "direct", reasons: [], videoStreamIndex: 0, audioStreamIndex: 1, mediaType: "video/mp4", detail: "synthetic" },
        copy: null,
      }),
      "video.handle": () => ({ source: "original", url: "manga-media://h/original", handle: "h", mediaType: "video/mp4", bytes: 10, startMs: 0 }),
      "video.subtitles": () => ({ subtitles: [] }),
      "video.fonts": () => ({ fonts: [] }),
      ...extra,
    });
  }

  it("shows selection-bubble-save-clip and video-context-save-clip when an A–B interval is marked and invokes onSaveClip", async () => {
    setupVideoMockHost();
    const onSaveClip = vi.fn();
    render(
      <VideoPlayer
        t={i18n.t}
        doc={baseDoc}
        settings={baseSettings}
        onSettings={vi.fn()}
        onSaveClip={onSaveClip}
        onBack={vi.fn()}
        onNext={vi.fn()}
        onEpisode={vi.fn()}
        onProgress={vi.fn()}
        onBackToNote={vi.fn()}
        onRepair={vi.fn()}
      />,
    );

    const videoEl = screen.getByTestId("video-element") as HTMLVideoElement;
    await waitFor(() => expect(videoEl.getAttribute("src")).toBeTruthy());
    act(() => media!.loaded(videoEl, 120));
    await waitFor(() => expect(screen.getByTestId("video-reader").getAttribute("data-ready")).toBe("true"));

    // Mark A at 10s, B at 25s.
    act(() => { media!.state(videoEl).time = 10; media!.advance(videoEl, 0); });
    fireEvent.keyDown(window, { key: "i" });
    act(() => { media!.state(videoEl).time = 25; media!.advance(videoEl, 0); });
    fireEvent.keyDown(window, { key: "o" });

    const saveBtn = await screen.findByTestId("selection-bubble-save-clip");
    expect(saveBtn.textContent).toContain("存为片段");
    fireEvent.click(saveBtn);
    await waitFor(() => expect(onSaveClip).toHaveBeenCalledWith({ startMs: 10_000, endMs: 25_000 }));

    // Right-click menu also offers video-context-save-clip when interval is active.
    fireEvent.contextMenu(screen.getByTestId("video-stage"), { clientX: 40, clientY: 50 });
    const ctxSave = screen.getByTestId("video-context-save-clip");
    expect(ctxSave.textContent).toContain("存为片段");
    fireEvent.click(ctxSave);
    await waitFor(() => expect(onSaveClip).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("video-context")).toBeNull();
  });

  it("wires ReaderTab onSaveClip to call clip.create immediately, show toast, and dispatch manga:dock-focus-clip on click", async () => {
    const host = setupVideoMockHost({
      "video.probe": () => ({
        resourceId: "res_v",
        revisionId: "rev_v",
        available: true,
        probe: { durationMs: 120_000 },
      }),
      "video.audioTracks": () => ({
        audio: [{ index: 1, codec: "aac", language: "jpn", title: null, channels: 2, default: true }],
      }),
      "works.open": () => ({ workId: "work_1" }),
      "works.get": () => ({
        id: "work_1",
        title: "合成动画",
        resources: [
          { id: "res_v", title: "开场", kind: "video", ordinalLabel: "第 1 话", available: true },
          { id: "res_v2", title: "转折", kind: "video", ordinalLabel: "第 2 话", available: true },
        ],
      }),
      "progress.get": () => ({ locator: null, completion: "unread" }),
      "settings.getMedia": () => ({ video: baseSettings }),
      "project.addMaterial": () => ({ added: true }),
      "clip.create": (input) => ({
        clip: {
          ...SAMPLE_CLIPS[0]!,
          id: "vclip_created",
          resourceId: String(input.resourceId),
          resourceRevisionId: String(input.resourceRevisionId),
          inMs: Number(input.inMs),
          outMs: Number(input.outMs),
          durationMs: Number(input.outMs) - Number(input.inMs),
          title: String(input.title),
        },
      }),
    });

    const env = makeServices();
    const tabModel = {
      id: "tab_v1",
      kind: "reader" as const,
      title: "合成动画",
      target: { resourceId: "res_v", mediaKind: "video", workId: "work_1" },
    };
    const fakeController = {
      subscribe: () => () => undefined,
      isMounted: () => true,
      tab: () => tabModel,
      launchOf: () => undefined,
      takeLaunch: () => undefined,
      retarget: vi.fn(),
      retitle: vi.fn(),
      closeTab: vi.fn(),
    } as unknown as WorkspaceController;

    const focusEvents: Array<{ clipId?: string }> = [];
    const onFocusClip = (event: Event) => {
      focusEvents.push((event as CustomEvent<{ clipId?: string }>).detail);
    };
    window.addEventListener("manga:dock-focus-clip", onFocusClip);

    try {
      render(
        <WorkspaceProvider controller={fakeController}>
          <ServicesProvider value={env.services}>
            <TabProvider value={{ tabId: "tab_v1", contextId: "prj_1", focused: true, visible: true }}>
              <ReaderTab />
            </TabProvider>
          </ServicesProvider>
        </WorkspaceProvider>,
      );

      const videoEl = await screen.findByTestId("video-element") as HTMLVideoElement;
      await waitFor(() => expect(videoEl.getAttribute("src")).toBeTruthy());
      act(() => media!.loaded(videoEl, 120));
      await waitFor(() => expect(screen.getByTestId("video-reader").getAttribute("data-ready")).toBe("true"));

      act(() => { media!.state(videoEl).time = 15; media!.advance(videoEl, 0); });
      fireEvent.keyDown(window, { key: "i" });
      act(() => { media!.state(videoEl).time = 30; media!.advance(videoEl, 0); });
      fireEvent.keyDown(window, { key: "o" });

      fireEvent.click(await screen.findByTestId("selection-bubble-save-clip"));
      await waitFor(() => expect(host.of("clip.create")).toHaveLength(1));
      expect(host.of("clip.create")[0]!.input).toEqual({
        resourceId: "res_v",
        resourceRevisionId: "rev_v",
        inMs: 15_000,
        outMs: 30_000,
        title: "第 1 话 开场 0:15–0:30",
      });

      await waitFor(() => expect(env.setNotice).toHaveBeenCalled());
      const [noticeText, noticeAction] = env.setNotice.mock.calls.at(-1)!;
      expect(noticeText).toBe("已保存片段“第 1 话 开场 0:15–0:30”");
      expect(noticeAction?.label).toBe("查看片段");
      act(() => { noticeAction!.onClick(); });
      expect(focusEvents).toEqual([{ clipId: "vclip_created" }]);
    } finally {
      window.removeEventListener("manga:dock-focus-clip", onFocusClip);
    }
  });
});

describe("RoughcutView & RoughcutTab live reload on roughcut.changed", () => {
  it("reloads CutView clips and schedules plan on matching roughcut.changed without losing preview UI state, and ignores other cuts", async () => {
    let clips = [
      { id: "c1", resourceId: "res_1", revisionId: "rev_1", title: "第 1 话", label: "开场", inMs: 1000, outMs: 4000, sortKey: "a", available: true, durationMs: 120_000 },
    ];
    const host = installMockHost({
      "roughcut.get": (input) => ({
        cut: { id: input.cutId, projectId: "prj_1", title: "预告片粗剪", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" },
        clips,
        totalMs: clips.reduce((sum, c) => sum + (c.outMs - c.inMs), 0),
        ops: { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
        exporting: false,
      }),
      "roughcut.exports": () => ({ exports: [] }),
      "roughcut.plan": (input) => ({
        plan: {
          cutId: input.cutId,
          title: "预告片粗剪",
          options: { mode: "merge" },
          compatible: true,
          separable: true,
          tracks: { audio: [], subtitle: [] },
          problems: [],
          clips: clips.map((c) => ({
            clipId: c.id,
            resourceId: c.resourceId,
            revisionId: c.revisionId,
            title: c.title,
            requestedInMs: c.inMs,
            requestedOutMs: c.outMs,
            actualInMs: c.inMs,
            actualOutMs: c.outMs,
            startShiftMs: 0,
            endShiftMs: 0,
            onKeyframe: true,
            frames: 72,
            extension: "mp4",
            toEnd: false,
            frameGapMs: 41,
            problems: [],
          })),
          requestedMs: clips.reduce((sum, c) => sum + (c.outMs - c.inMs), 0),
          actualMs: clips.reduce((sum, c) => sum + (c.outMs - c.inMs), 0),
          container: "mov",
          extension: "mp4",
          streams: null,
          tool: "ffmpeg",
        },
      }),
      "video.keyframes": () => ({ ready: false }),
      "video.playbackPlan": () => ({
        resourceId: "res_1",
        revisionId: "rev_1",
        available: true,
        plan: { decision: "direct", reasons: [], videoStreamIndex: 0, audioStreamIndex: 1, mediaType: "video/mp4", detail: "synthetic" },
        copy: null,
      }),
      "video.handle": () => ({ source: "original", url: "manga-media://h/original", handle: "h", mediaType: "video/mp4", bytes: 10, startMs: 0 }),
    });

    const tab = tabContext("prj_1", { facets: new Set(["roughcut"]) });
    render(<RoughcutView ctx={tab.ctx} cutId="cut_1" />);

    await screen.findByTestId("rc-clip-c1");
    await waitFor(() => expect(screen.getByTestId("rc-plan").getAttribute("data-planning")).toBe("false"));

    // Open preview for c1 to verify unrelated UI state is preserved across live refresh.
    fireEvent.click(screen.getByTestId("rc-preview-c1"));
    expect(screen.getByTestId("rc-preview")).toBeTruthy();

    const getCountBefore = host.of("roughcut.get").length;
    const planCountBefore = host.of("roughcut.plan").length;

    // Unrelated cutId is ignored.
    act(() => {
      host.emit("roughcut.changed", { cutId: "cut_other", projectId: "prj_1", action: "edit" });
    });
    expect(host.of("roughcut.get")).toHaveLength(getCountBefore);

    // Matching cutId reloads clips and re-plans while preserving the open preview panel.
    clips = [
      ...clips,
      { id: "c2", resourceId: "res_2", revisionId: "rev_2", title: "第 2 话", label: "高潮", inMs: 5000, outMs: 10000, sortKey: "b", available: true, durationMs: 120_000 },
    ];
    act(() => {
      host.emit("roughcut.changed", { cutId: "cut_1", projectId: "prj_1", action: "edit" });
    });

    await screen.findByTestId("rc-clip-c2");
    expect(within(screen.getByTestId("rc-clips")).getByTestId("rc-clip-c1")).toBeTruthy();
    expect(screen.getByTestId("rc-preview")).toBeTruthy();
    await waitFor(() => expect(host.of("roughcut.plan").length).toBeGreaterThan(planCountBefore));
  });

  it("refreshes ProjectHome RoughcutTab list on matching project roughcut.changed", async () => {
    let count = 1;
    const host = installMockHost({
      "roughcut.list": () => ({
        cuts: [{ id: "cut_1", projectId: "prj_1", title: "预告片粗剪", clips: count, totalMs: count * 5000, updatedAt: "2026-12-01T00:00:00Z" }],
      }),
    });

    const tab = tabContext("prj_1", { facets: new Set(["roughcut"]) });
    render(<RoughcutTab ctx={tab.ctx} />);

    await waitFor(() => expect(screen.getByTestId("roughcut-cut-cut_1").textContent).toContain("1 段"));
    count = 3;
    act(() => {
      host.emit("roughcut.changed", { cutId: "cut_1", projectId: "prj_1", action: "edit" });
    });
    await waitFor(() => expect(screen.getByTestId("roughcut-cut-cut_1").textContent).toContain("3 段"));
  });
});
