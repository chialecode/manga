/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import type { DockTab, VideoClipView } from "@manga/contracts";
import { DEFAULT_SHELL_PREFERENCE } from "@manga/contracts/reading";
import type { DockScope } from "../../apps/desktop/src/renderer/agent-surface.ts";
import { DockPanel } from "../../apps/desktop/src/renderer/dock/dock-panel.tsx";
import {
  buildDraftInsertMarkdown,
  formatCreativeBatchMarkdown,
  formatCreativeRecordMarkdown,
  insertIntoDraft,
  insertIntoMindmap,
  insertIntoWhiteboard,
  mindmapInsertToast,
  whiteboardInsertToast,
  type CreativeInsertRecord,
} from "../../apps/desktop/src/renderer/dock/dock-creative-insert.ts";
import type { ScopeRecordItemView } from "../../apps/desktop/src/renderer/dock/use-scope-records.ts";
import type { QuickCaptureHandle } from "../../apps/desktop/src/renderer/hooks/use-quick-capture.ts";
import {
  MINDMAP_MAX_REFS_PER_NODE,
  creativeRefKey,
  registerDraftBridge,
  registerMindmapBridge,
  registerWhiteboardBridge,
  resetCreativeTabBridge,
  type MindmapBridgeNodeOption,
  type MindmapBridgeRefItem,
  type WhiteboardBridgeRefItem,
} from "../../apps/desktop/src/renderer/lib/creative-tab-bridge.ts";
import { ServicesProvider, type Services } from "../../apps/desktop/src/renderer/workspace/services.tsx";
import { installMatchMedia, removeMatchMedia } from "../helpers/dom.ts";

Element.prototype.scrollIntoView = () => {};

const i18n = createTranslator("zh-CN");
const t = i18n.t;

type CommandCall = { commandId: string; input: Record<string, unknown> };
type CommandHandler = (input: Record<string, unknown>) => unknown;

function installMockHost(handlers: Record<string, CommandHandler> = {}) {
  const calls: CommandCall[] = [];
  (window as unknown as { manga: unknown }).manga = {
    async command(payload: { commandId: string; input: Record<string, unknown> }) {
      calls.push({ commandId: payload.commandId, input: payload.input });
      const handler = handlers[payload.commandId];
      if (!handler) return { status: "ok", value: {} };
      try {
        return { status: "ok", value: handler(payload.input) };
      } catch (error) {
        const err = error as { code?: string; message?: string };
        return { status: "error", error: { code: err.code ?? "INTERNAL", message: err.message ?? "failed" } };
      }
    },
    onNotice() {
      return () => undefined;
    },
  };
  return {
    calls,
    of: (id: string) => calls.filter((call) => call.commandId === id),
  };
}

function makeServices(overrides: Partial<Services> = {}) {
  const setError = vi.fn();
  const setNotice = vi.fn();
  const services: Services = {
    i18n,
    t,
    host: { layout: { channel: "development", pointerPath: "", partitions: {}, writable: true, recovery: "none" }, writable: true, vaultAvailable: true },
    facets: new Set(["agent", "library", "settings", "video", "comic", "notes", "voice", "projects", "whiteboard", "mindmap", "copywriting", "roughcut"]),
    shell: DEFAULT_SHELL_PREFERENCE,
    currentContext: "prj_1",
    settings: {},
    workspace: {},
    setError,
    setNotice,
    refresh: vi.fn(async () => undefined),
    shelfKey: 0,
    bump: vi.fn(),
    projectsVersion: 0,
    changedProjects: vi.fn(),
    scan: {} as Services["scan"],
    pkg: {} as Services["pkg"],
    update: {} as Services["update"],
    recorder: {
      state: { phase: "idle", elapsedMs: 0, level: 0 },
      duck: { active: false, mode: "none" },
      settings: { toggleKey: "F8", retention: "keep" },
      toggle: vi.fn(),
      stop: vi.fn(async () => undefined),
    } as unknown as Services["recorder"],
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
      resource: vi.fn(async () => undefined),
      continueWork: vi.fn(),
      episode: vi.fn(async () => undefined),
      work: vi.fn(),
      library: vi.fn(),
      note: vi.fn(),
      noteSource: vi.fn(async () => undefined),
      anchor: vi.fn(async () => undefined),
      screenshot: vi.fn(async () => undefined),
      semanticHit: vi.fn(),
      project: vi.fn(async () => undefined),
      projectMaterial: vi.fn(),
      embed: vi.fn(async () => undefined),
      conversation: vi.fn(async () => undefined),
      resumeConversation: vi.fn(async () => undefined),
      item: vi.fn(async () => undefined),
      atPlace: vi.fn(async () => undefined),
      settings: vi.fn(),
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
  return { services, setError, setNotice };
}

const SAMPLE_NOTE: ScopeRecordItemView = {
  kind: "note",
  id: "note_1",
  title: "第一集伏笔",
  preview: "女主回头看时钟的镜头是伏笔",
  text: "女主回头看时钟的镜头是伏笔",
  at: "2026-12-09T08:00:00.000Z",
  workId: "wv",
  workTitle: "合成动画",
  mediaKind: "video",
  resourceId: "res_v1",
  resourceRevisionId: "rev_v1",
  resourceLabel: "第 1 话",
  unitKind: "ordinal",
  unitType: "episode",
  unitNumber: 1,
  unitLabel: "第 1 话",
  tags: ["伏笔"],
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
  locator: { kind: "temporal", startMs: 84_000, endMs: 92_000 },
  quote: "01:24",
  revision: 1,
};

const SAMPLE_SHOT: ScopeRecordItemView = {
  kind: "screenshot",
  id: "shot_1",
  title: "第 1 话 01:24",
  preview: "夜色中的钟楼剪影",
  at: "2026-12-09T08:10:00.000Z",
  workId: "wv",
  workTitle: "合成动画",
  mediaKind: "video",
  resourceId: "res_v1",
  resourceRevisionId: "rev_v1",
  resourceLabel: "第 1 话",
  unitKind: "ordinal",
  unitType: "episode",
  unitNumber: 1,
  unitLabel: "第 1 话",
  tags: ["构图"],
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

const SAMPLE_VOICE: ScopeRecordItemView = {
  kind: "recording",
  id: "cap_1",
  title: "配乐转场感想",
  preview: "这里的钢琴配乐转场非常克制",
  text: "这里的钢琴配乐转场非常克制",
  at: "2026-12-09T08:05:00.000Z",
  workId: "wv",
  workTitle: "合成动画",
  mediaKind: "video",
  resourceId: "res_v1",
  resourceLabel: "第 1 话",
  unitKind: "ordinal",
  unitType: "episode",
  unitNumber: 1,
  unitLabel: "第 1 话",
  tags: ["配乐"],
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

const SAMPLE_CLIP_SCOPE: ScopeRecordItemView = {
  kind: "clip",
  id: "vclip_1",
  title: "变身长镜头",
  preview: "作画爆炸片段",
  at: "2026-12-09T08:12:00.000Z",
  workId: "wv",
  workTitle: "合成动画",
  mediaKind: "video",
  resourceId: "res_v1",
  resourceRevisionId: "rev_v1",
  resourceLabel: "第 1 话",
  unitKind: "ordinal",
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

const SAMPLE_CLIP_VIEW: VideoClipView = {
  id: "vclip_1",
  workId: "wv",
  workTitle: "合成动画",
  resourceId: "res_v1",
  resourceRevisionId: "rev_v1",
  resourceLabel: "ep01.mp4",
  inMs: 252_000,
  outMs: 278_000,
  durationMs: 26_000,
  title: "变身长镜头",
  note: "作画爆炸片段",
  tags: ["作画"],
  unitKind: "ordinal",
  unitType: "episode",
  unitNumber: 1,
  unitLabel: "第 1 话",
  sourceDurationMs: 1_440_000,
  available: true,
  createdAt: "2026-12-09T08:12:00.000Z",
  updatedAt: "2026-12-09T08:12:00.000Z",
};

const ALL_RECORDS: ScopeRecordItemView[] = [SAMPLE_CLIP_SCOPE, SAMPLE_SHOT, SAMPLE_VOICE, SAMPLE_NOTE];

function makeQuickCapture(): QuickCaptureHandle {
  return {
    sending: false,
    sendNote: vi.fn(async () => true),
    editNote: vi.fn(async () => true),
    tagNote: vi.fn(async () => true),
    deleteNote: vi.fn(async () => true),
    tagScreenshot: vi.fn(async () => true),
    deleteScreenshot: vi.fn(async () => true),
    tagVoice: vi.fn(async () => true),
    cleanVoice: vi.fn(async () => true),
    deleteVoice: vi.fn(async () => true),
  };
}

function makeCreativeScope(
  mode: "whiteboard" | "mindmap" | "draft" | "project",
  activeObjectId: string | null,
  activeObjectTitle: string | null,
): DockScope {
  return {
    scope: { kind: "project", id: "prj_1" },
    contextId: "prj_1",
    dockMode: mode,
    label: "演出分析项目",
    workId: null,
    resourceId: null,
    resourceRevisionId: null,
    mediaKind: null,
    activeObjectId,
    activeObjectTitle,
    chatHidden: false,
    activeConversationSessionId: null,
    draftKey: "prj_1:project:prj_1",
  };
}

function DockHarness(props: { services: Services; dockScope: DockScope; initialTab?: DockTab }) {
  const [tab, setTab] = useState<DockTab>(props.initialTab ?? "all");
  return (
    <ServicesProvider value={props.services}>
      <DockPanel
        dockScope={props.dockScope}
        activeTab={tab}
        onSelectTab={setTab}
        chatPane={<div data-testid="stub-chat-pane" />}
        activeRefs={[]}
        quickCapture={makeQuickCapture()}
        onCiteToChat={vi.fn()}
        onUnciteFromChat={vi.fn()}
        recordsVersion={0}
        currentSessionId={null}
        onOpenConversation={vi.fn()}
      />
    </ServicesProvider>
  );
}

function baseRecordsHandlers(extra: Record<string, CommandHandler> = {}): Record<string, CommandHandler> {
  return {
    "scope.records": (input) => {
      const filter = (input.filter ?? {}) as { type?: string };
      const items = filter.type && filter.type !== "all"
        ? ALL_RECORDS.filter((item) => item.kind === filter.type)
        : ALL_RECORDS;
      return {
        scope: input.scope,
        items,
        total: items.length,
        counts: { all: ALL_RECORDS.length, note: 1, recording: 1, screenshot: 1, clip: 1 },
        availableTags: [],
      };
    },
    "clip.list": () => ({ items: [SAMPLE_CLIP_VIEW], total: 1 }),
    "screenshot.image": (input) => ({ url: `manga-media://h/shot/${String(input.screenshotId)}` }),
    "conversation.current": () => ({ conversation: null }),
    "conversation.history": () => ({ current: null, scopeLabel: "演出分析项目", items: [] }),
    "tags.recent": () => ({ tags: ["伏笔", "作画"] }),
    ...extra,
  };
}

beforeEach(() => {
  resetCreativeTabBridge();
  installMatchMedia({ reducedMotion: true });
});

afterEach(() => {
  cleanup();
  resetCreativeTabBridge();
  vi.restoreAllMocks();
  removeMatchMedia();
});

describe("styles-dock-creative.css token and narrow-dock hygiene", () => {
  it("uses semantic CSS tokens only with zero raw hex or rgb/rgba color literals and narrow container wrap rule", () => {
    const css = readFileSync(join(process.cwd(), "apps/desktop/src/renderer/styles-dock-creative.css"), "utf8");
    const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(noComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(noComments).not.toMatch(/\brgba?\s*\(/i);
    expect(css).toContain("var(--color-subtle)");
    expect(css).toContain("var(--color-accent)");
    expect(css).toContain("@container dock (max-width: 368px)");
  });
});

describe("dock-creative-insert formatter and fallback RPC helpers", () => {
  it("formats note, screenshot (with subtitle & comic page), recording, clip, and batch Markdown citations", () => {
    const noteMd = formatCreativeRecordMarkdown(t, {
      kind: "note",
      id: "n1",
      title: "第一集伏笔",
      text: "女主回头看时钟的镜头是伏笔",
      quote: "雨声盖过了钟声",
      workTitle: "合成动画",
      resourceLabel: "第 1 话",
      locator: { kind: "temporal", startMs: 84_000, endMs: 92_000 },
    });
    expect(noteMd).toContain("[笔记 1:24—1:32] 第一集伏笔 (合成动画 · 第 1 话)");
    expect(noteMd).toContain('> "雨声盖过了钟声"');
    expect(noteMd).toContain("> 女主回头看时钟的镜头是伏笔");

    const videoShotMd = formatCreativeRecordMarkdown(t, {
      kind: "screenshot",
      id: "s1",
      title: "第 1 话 01:24",
      positionMs: 84_000,
      subtitleText: "夜色中的钟楼剪影",
      workTitle: "合成动画",
      resourceLabel: "第 1 话",
    });
    expect(videoShotMd).toContain("[截图 1:24] 第 1 话 01:24 (合成动画 · 第 1 话)");
    expect(videoShotMd).toContain("> 字幕：夜色中的钟楼剪影");

    const comicShotMd = formatCreativeRecordMarkdown(t, {
      kind: "screenshot",
      id: "s2",
      title: "跨页构图",
      pageNumber: 12,
      workTitle: "合成漫画",
      resourceLabel: "第 3 话",
    });
    expect(comicShotMd).toContain("[截图 第 12 页] 跨页构图 (合成漫画 · 第 3 话)");

    const voiceMd = formatCreativeRecordMarkdown(t, {
      kind: "recording",
      id: "r1",
      title: "配乐转场感想",
      durationMs: 18_000,
      text: "这里的钢琴配乐转场非常克制",
      workTitle: "合成动画",
      resourceLabel: "第 1 话",
    });
    expect(voiceMd).toContain("[录音 0:18] 配乐转场感想 (合成动画 · 第 1 话)");
    expect(voiceMd).toContain("> 这里的钢琴配乐转场非常克制");

    const clipMd = formatCreativeRecordMarkdown(t, {
      kind: "clip",
      id: "c1",
      title: "变身长镜头",
      inMs: 252_000,
      outMs: 278_000,
      note: "作画爆炸片段",
      workTitle: "合成动画",
      resourceLabel: "第 1 话",
    });
    expect(clipMd).toContain("[片段 4:12–4:38] 变身长镜头 (合成动画 · 第 1 话)");
    expect(clipMd).toContain("> 作画爆炸片段");

    const joined = formatCreativeBatchMarkdown(t, [
      { kind: "note", id: "n1", title: "甲", text: "内容甲" },
      { kind: "clip", id: "c1", title: "乙", inMs: 10_000, outMs: 20_000, note: "备注乙" },
    ]);
    expect(joined).toBe("> [笔记] 甲\n> 内容甲\n\n> [片段 0:10–0:20] 乙\n> 备注乙");
  });

  it("fetches full note body via notes.get, recording transcript via capture.review, and clip metadata via clip.get when missing/truncated", async () => {
    const host = installMockHost({
      "notes.get": () => ({
        title: "完整笔记标题",
        document: { blocks: [{ text: "第一段完整正文" }, { text: "第二段完整正文" }] },
      }),
      "capture.review": () => ({
        segments: [{ text: "第一句转写" }, { originalText: "第二句转写" }],
      }),
      "clip.get": () => ({
        clip: { id: "c_bare", title: "远景镜头", inMs: 65_000, outMs: 75_000, note: "远景调度" },
      }),
    });

    const records: CreativeInsertRecord[] = [
      { kind: "note", id: "n_trunc", title: "截断笔记", text: "被截断的正文…" },
      { kind: "recording", id: "cap_empty", title: "语音灵感", durationMs: 12_000, text: "" },
      { kind: "clip", id: "c_bare", title: "远景镜头" },
    ];
    const markdown = await buildDraftInsertMarkdown(t, records);
    expect(host.of("notes.get")).toHaveLength(1);
    expect(host.of("capture.review")).toHaveLength(1);
    expect(host.of("clip.get")).toHaveLength(1);
    expect(markdown).toContain("> 第一段完整正文");
    expect(markdown).toContain("> 第二段完整正文");
    expect(markdown).toContain("> 第一句转写\n> 第二句转写");
    expect(markdown).toContain("[片段 1:05–1:15] 远景镜头");
    expect(markdown).toContain("> 远景调度");
  });

  it("falls back cleanly to whiteboard.edit and mindmap.edit RPCs when tab bridges are unmounted", async () => {
    const host = installMockHost({
      "whiteboard.get": () => ({
        board: { title: "离线白板" },
        nodes: [{ x: 100, y: 50, w: 200, kind: "ref", data: { refKind: "note", targetId: "note_1" } }],
      }),
      "whiteboard.edit": () => ({ created: ["wn_1"] }),
      "mindmap.get": () => ({
        map: { title: "离线导图" },
        nodes: [
          {
            id: "mm_root",
            parentId: null,
            sortKey: "a",
            text: "中心节点",
            refs: Array.from({ length: MINDMAP_MAX_REFS_PER_NODE }, (_, idx) => ({ kind: "note", targetId: `n_${idx}` })),
          },
        ],
      }),
    });

    const wb = await insertIntoWhiteboard(t, "wb_off", "备用白板", [
      { kind: "note", id: "note_1", title: "重复笔记" },
      { kind: "clip", id: "vclip_1", title: "变身长镜头" },
    ], null);
    expect(wb.result.added).toBe(1);
    expect(wb.result.skipped).toBe(1);
    expect(host.of("whiteboard.edit")[0]!.input).toMatchObject({
      boardId: "wb_off",
      label: "addRef",
      actions: [expect.objectContaining({ type: "addNode", kind: "ref", data: expect.objectContaining({ refKind: "clip", targetId: "vclip_1" }) })],
    });
    expect(whiteboardInsertToast(t, wb.result, wb.title).message).toBe("已将 1 项加入白板「离线白板」（1 项已在白板中）");

    const mm = await insertIntoMindmap(t, "mm_off", "备用导图", [
      { kind: "clip", id: "vclip_1", title: "变身长镜头" },
    ], null);
    expect(mm.result.limitReached).toBe(true);
    expect(host.of("mindmap.edit")).toHaveLength(0);
    expect(mindmapInsertToast(t, mm.result, mm.title, mm.maxRefs)).toEqual({
      kind: "error",
      message: "当前节点引用已达上限（最多 20 项），请切换其他节点",
    });
  });

  it("rejects partial MAX_REFS overflow atomically in mindmap fallback and passes bare addRef op label when within limit", async () => {
    const existing18 = Array.from({ length: MINDMAP_MAX_REFS_PER_NODE - 2 }, (_, idx) => ({ kind: "note", targetId: `n_${idx}` }));
    const host = installMockHost({
      "mindmap.get": () => ({
        map: { title: "离线导图" },
        nodes: [{ id: "mm_root", parentId: null, sortKey: "a", text: "中心节点", refs: existing18 }],
      }),
      "mindmap.edit": () => ({ doc: { map: { id: "mm_partial", title: "离线导图" }, nodes: [] }, created: ["r1", "r2"] }),
    });

    // 18 existing + 3 new exceeds 20: must reject atomically with zero mindmap.edit calls (no silent partial write).
    const overflow = await insertIntoMindmap(t, "mm_partial", "备用导图", [
      { kind: "clip", id: "c_1", title: "片段 1" },
      { kind: "clip", id: "c_2", title: "片段 2" },
      { kind: "clip", id: "c_3", title: "片段 3" },
    ], null);
    expect(overflow.result).toMatchObject({ added: 0, skipped: 0, limitReached: true });
    expect(overflow.addedKeys).toEqual([]);
    expect(host.of("mindmap.edit")).toHaveLength(0);

    // 18 existing + 2 new fits exactly: sends bare op key "addRef" matching mindmap.op.addRef.
    const fits = await insertIntoMindmap(t, "mm_partial", "备用导图", [
      { kind: "clip", id: "c_1", title: "片段 1" },
      { kind: "clip", id: "c_2", title: "片段 2" },
    ], null);
    expect(fits.result).toMatchObject({ added: 2, skipped: 0 });
    expect(fits.result.limitReached).toBeUndefined();
    expect(host.of("mindmap.edit")).toHaveLength(1);
    expect(host.of("mindmap.edit")[0]!.input).toMatchObject({
      mapId: "mm_partial",
      label: "addRef",
    });
  });

  it("re-reads live DraftTabBridge state after async full-body fetch so unmounted or conflicted drafts never accept stale inserts", async () => {
    const insertText = vi.fn(() => ({ ok: true as const, placement: "end" as const }));
    let resolveFetch!: (value: unknown) => void;
    installMockHost({
      "notes.get": () => new Promise((resolve) => { resolveFetch = resolve; }),
    });

    const initialBridge = {
      draftId: "drf_async",
      title: "异步文稿",
      ready: true,
      insertText,
    };
    const dispose = registerDraftBridge(initialBridge);
    const pending = insertIntoDraft(t, [
      { kind: "note", id: "n_slow", title: "慢笔记", text: "被截断…" },
    ], initialBridge);

    // Draft enters conflict (ready: false) while notes.get is still in flight.
    registerDraftBridge({ ...initialBridge, ready: false });
    resolveFetch({ title: "慢笔记", document: { blocks: [{ text: "完整正文" }] } });

    const res = await pending;
    expect(res).toEqual({
      ok: false,
      toast: { kind: "error", message: t("dock.creative.draft.notReady") },
    });
    expect(insertText).not.toHaveBeenCalled();

    // Also verify unmount mid-fetch aborts cleanly.
    const dispose2 = registerDraftBridge(initialBridge);
    const pending2 = insertIntoDraft(t, [
      { kind: "note", id: "n_slow", title: "慢笔记", text: "被截断…" },
    ], initialBridge);
    dispose2();
    dispose();
    resolveFetch({ title: "慢笔记", document: { blocks: [{ text: "完整正文" }] } });

    const res2 = await pending2;
    expect(res2).toEqual({
      ok: false,
      toast: { kind: "error", message: t("dock.creative.draft.notReady") },
    });
    expect(insertText).not.toHaveBeenCalled();
  });
});

describe("DockPanel Phase 2 Contextual Creative Modes", () => {
  it("supports Whiteboard contextual mode: keeps project header & 6 peer tabs, one-click + 加入当前白板 across all 4 kinds, reactive 已在白板 badge, and batch insert", async () => {
    installMockHost(baseRecordsHandlers());
    const env = makeServices();
    const addedBatches: Array<readonly WhiteboardBridgeRefItem[]> = [];
    let currentRefKeys = new Set<string>();
    let disposeBridge: (() => void) | null = null;

    const mountBoardBridge = (keys: Set<string>) => {
      currentRefKeys = new Set(keys);
      disposeBridge?.();
      disposeBridge = registerWhiteboardBridge({
        boardId: "wb_1",
        title: "分镜规划板",
        refKeys: currentRefKeys,
        addRefs: async (items) => {
          addedBatches.push(items);
          let added = 0;
          let skipped = 0;
          const next = new Set(currentRefKeys);
          for (const item of items) {
            const key = creativeRefKey(item.kind, item.targetId);
            if (next.has(key)) skipped += 1;
            else { next.add(key); added += 1; }
          }
          if (added > 0) mountBoardBridge(next);
          return { added, skipped, createdNodeIds: Array.from({ length: added }, (_, i) => `wn_${i}`) };
        },
      });
    };
    mountBoardBridge(new Set());

    render(<DockHarness services={env.services} dockScope={makeCreativeScope("whiteboard", "wb_1", "分镜规划板")} />);

    // Scope header keeps project name invariant; all 6 peer tabs stay available.
    expect(screen.getByTestId("dock-scope-header").textContent).toContain("演出分析项目");
    expect(screen.getByTestId("dock-tabs").getAttribute("data-count")).toBe("6");
    expect(screen.getByTestId("dock-creative-target").textContent).toContain("当前白板：分镜规划板");

    // 1. Unified 全部 tab shows one-click + 加入当前白板 for all 4 kinds, and flips reactively to 已在白板.
    const noteAllBtn = await screen.findByTestId("dock-all-creative-note-note_1") as HTMLButtonElement;
    expect(noteAllBtn.textContent).toContain("加入当前白板");
    expect(noteAllBtn.disabled).toBe(false);
    fireEvent.click(noteAllBtn);
    await waitFor(() => expect(addedBatches).toHaveLength(1));
    expect(addedBatches[0]).toEqual([expect.objectContaining({ kind: "note", targetId: "note_1" })]);
    expect(env.setNotice).toHaveBeenCalledWith("已将 1 项加入白板「分镜规划板」");
    await waitFor(() => expect((screen.getByTestId("dock-all-creative-note-note_1") as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByTestId("dock-all-creative-note-note_1").textContent).toContain("已在白板");

    // 2. Screenshot tab uses one-click + 加入当前白板 and hides the modal board-picker button!
    fireEvent.click(screen.getByTestId("dock-tab-screenshot"));
    const shotBtn = await screen.findByTestId("dock-screenshot-creative-shot_1");
    expect(screen.queryByTestId("dock-screenshot-board-shot_1")).toBeNull();
    fireEvent.click(shotBtn);
    await waitFor(() => expect(addedBatches).toHaveLength(2));
    expect(addedBatches[1]).toEqual([expect.objectContaining({ kind: "screenshot", targetId: "shot_1" })]);
    expect(screen.queryByTestId("screenshot-target")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("dock-screenshot-creative-shot_1").textContent).toContain("已在白板"));

    // 3. Clip tab supports one-click + 加入当前白板 directly!
    fireEvent.click(screen.getByTestId("dock-tab-clip"));
    const clipBtn = await screen.findByTestId("dock-clip-creative-vclip_1");
    fireEvent.click(clipBtn);
    await waitFor(() => expect(addedBatches).toHaveLength(3));
    expect(addedBatches[2]).toEqual([expect.objectContaining({ kind: "clip", targetId: "vclip_1" })]);
    await waitFor(() => expect(screen.getByTestId("dock-clip-creative-vclip_1").textContent).toContain("已在白板"));

    // 4. Voice tab supports one-click + 加入当前白板 directly!
    fireEvent.click(screen.getByTestId("dock-tab-voice"));
    const voiceBtn = await screen.findByTestId("dock-voice-creative-cap_1");
    fireEvent.click(voiceBtn);
    await waitFor(() => expect(addedBatches).toHaveLength(4));
    expect(addedBatches[3]).toEqual([expect.objectContaining({ kind: "recording", targetId: "cap_1" })]);

    // 5. Removing cards on the whiteboard reactively clears 已在白板 back to + 加入当前白板, and batch bar inserts all 4 kinds!
    act(() => { mountBoardBridge(new Set(["note:note_1"])); });
    fireEvent.click(screen.getByTestId("dock-tab-all"));
    await waitFor(() => expect((screen.getByTestId("dock-all-creative-clip-vclip_1") as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByTestId("dock-all-creative-note-note_1") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId("dock-batch-toggle"));
    await screen.findByTestId("dock-batch-bar");
    fireEvent.click(screen.getByTestId("dock-batch-select-all"));
    expect(screen.queryByTestId("dock-batch-mindmap")).toBeNull();
    fireEvent.click(screen.getByTestId("dock-batch-whiteboard"));
    await waitFor(() => expect(addedBatches).toHaveLength(5));
    expect(addedBatches[4]!.map((item) => item.kind).sort()).toEqual(["clip", "note", "recording", "screenshot"]);
    expect(env.setNotice).toHaveBeenLastCalledWith("已将 3 项加入白板「分镜规划板」（1 项已在白板中）");
    await waitFor(() => expect(screen.queryByTestId("dock-batch-bar")).toBeNull());

    // 6. All-duplicate batch shows alreadyIn toast cleanly.
    fireEvent.click(screen.getByTestId("dock-batch-toggle"));
    await screen.findByTestId("dock-batch-bar");
    fireEvent.click(screen.getByTestId("dock-batch-check-note-note_1"));
    fireEvent.click(screen.getByTestId("dock-batch-whiteboard"));
    await waitFor(() => expect(env.setNotice).toHaveBeenLastCalledWith("已在当前白板中"));
    disposeBridge?.();
  });

  it("supports Mindmap contextual mode: live node pill, inline 换节点 switcher, reactive 已挂载 badge, all 4 kinds incl. clip, batch insert, and MAX_REFS toast", async () => {
    installMockHost(baseRecordsHandlers());
    const env = makeServices();
    const nodes: MindmapBridgeNodeOption[] = [
      { id: "n_root", text: "中心主题", depth: 0, refCount: 1 },
      { id: "n_act2", text: "第二幕转折", depth: 1, refCount: 0 },
      { id: "n_full", text: "已满节点", depth: 1, refCount: MINDMAP_MAX_REFS_PER_NODE },
    ];
    const refsByNode = new Map<string, Set<string>>([
      ["n_root", new Set(["note:note_1"])],
      ["n_act2", new Set()],
      ["n_full", new Set(Array.from({ length: MINDMAP_MAX_REFS_PER_NODE }, (_, i) => `note:full_${i}`))],
    ]);
    let selectedNodeId = "n_root";
    const addCalls: Array<{ items: readonly MindmapBridgeRefItem[]; nodeId?: string }> = [];
    let disposeBridge: (() => void) | null = null;

    const mountMapBridge = () => {
      disposeBridge?.();
      const currentNode = nodes.find((n) => n.id === selectedNodeId)!;
      const currentKeys = new Set(refsByNode.get(selectedNodeId) ?? []);
      disposeBridge = registerMindmapBridge({
        mapId: "mm_1",
        title: "角色脉络图",
        selectedNodeId,
        selectedNodeText: currentNode.text,
        selectedNodeRefKeys: currentKeys,
        selectedNodeRefCount: currentKeys.size,
        maxRefsPerNode: MINDMAP_MAX_REFS_PER_NODE,
        nodes: nodes.map((n) => ({ ...n, refCount: (refsByNode.get(n.id) ?? new Set()).size })),
        selectNode: (nextId) => {
          selectedNodeId = nextId;
          mountMapBridge();
        },
        addRefs: async (items, explicitNodeId) => {
          addCalls.push({ items, nodeId: explicitNodeId });
          const targetId = explicitNodeId ?? selectedNodeId;
          const targetNode = nodes.find((n) => n.id === targetId)!;
          const bucket = new Set(refsByNode.get(targetId) ?? []);
          let skipped = 0;
          const fresh: MindmapBridgeRefItem[] = [];
          for (const item of items) {
            const key = creativeRefKey(item.kind, item.targetId);
            if (bucket.has(key)) skipped += 1;
            else fresh.push(item);
          }
          if (fresh.length === 0) {
            return { added: 0, skipped, nodeId: targetId, nodeText: targetNode.text };
          }
          const remaining = MINDMAP_MAX_REFS_PER_NODE - bucket.size;
          if (remaining <= 0) {
            return { added: 0, skipped, nodeId: targetId, nodeText: targetNode.text, limitReached: true };
          }
          const take = fresh.slice(0, remaining);
          for (const item of take) bucket.add(creativeRefKey(item.kind, item.targetId));
          refsByNode.set(targetId, bucket);
          mountMapBridge();
          return {
            added: take.length,
            skipped,
            nodeId: targetId,
            nodeText: targetNode.text,
            ...(fresh.length > remaining ? { limitReached: true } : {}),
          };
        },
      });
    };
    mountMapBridge();

    render(<DockHarness services={env.services} dockScope={makeCreativeScope("mindmap", "mm_1", "角色脉络图")} />);

    expect(screen.getByTestId("dock-scope-header").textContent).toContain("演出分析项目");
    expect(screen.getByTestId("dock-creative-target").textContent).toContain("当前导图：角色脉络图");
    expect(screen.getByTestId("dock-creative-mindmap-node").textContent).toBe("节点：中心主题");

    // note_1 is already attached to n_root -> 已挂载 (disabled), while clip/shot/voice show + 挂到当前导图; modal mindmap buttons hidden!
    const noteBtn = await screen.findByTestId("dock-all-creative-note-note_1") as HTMLButtonElement;
    expect(noteBtn.disabled).toBe(true);
    expect(noteBtn.textContent).toContain("已挂载");
    expect(screen.queryByTestId("dock-all-mindmap-note-note_1")).toBeNull();

    // Inline 换节点… popover switches to 第二幕转折 with zero modal -> note_1 flips back to + 挂到当前导图!
    fireEvent.click(screen.getByTestId("dock-creative-change-node"));
    const popover = await screen.findByTestId("dock-creative-node-popover");
    expect(popover.textContent).toContain("选择目标节点");
    fireEvent.click(within(popover).getByTestId("dock-creative-node-option-n_act2"));
    await waitFor(() => expect(screen.queryByTestId("dock-creative-node-popover")).toBeNull());
    expect(screen.getByTestId("dock-creative-mindmap-node").textContent).toBe("节点：第二幕转折");
    expect((screen.getByTestId("dock-all-creative-note-note_1") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("dock-all-creative-note-note_1").textContent).toContain("挂到当前导图");

    // One-click attach clip directly from 片段 tab!
    fireEvent.click(screen.getByTestId("dock-tab-clip"));
    const clipBtn = await screen.findByTestId("dock-clip-creative-vclip_1");
    fireEvent.click(clipBtn);
    await waitFor(() => expect(addCalls).toHaveLength(1));
    expect(addCalls[0]!.items).toEqual([expect.objectContaining({ kind: "clip", targetId: "vclip_1" })]);
    expect(env.setNotice).toHaveBeenCalledWith("已将 1 项放进「角色脉络图」的「第二幕转折」");
    await waitFor(() => expect(screen.getByTestId("dock-clip-creative-vclip_1").textContent).toContain("已挂载"));

    // Batch attach all 4 kinds on 全部 -> 3 added, 1 skipped (vclip_1), toast doneSkipped!
    fireEvent.click(screen.getByTestId("dock-tab-all"));
    fireEvent.click(screen.getByTestId("dock-batch-toggle"));
    await screen.findByTestId("dock-batch-bar");
    fireEvent.click(await screen.findByTestId("dock-batch-select-all"));
    expect(screen.queryByTestId("dock-batch-mindmap")).toBeNull();
    fireEvent.click(screen.getByTestId("dock-batch-mindmap-direct"));
    await waitFor(() => expect(addCalls).toHaveLength(2));
    expect(env.setNotice).toHaveBeenLastCalledWith("已放进 3 项到「角色脉络图」的「第二幕转折」（1 项已存在）");
    await waitFor(() => expect(screen.queryByTestId("dock-batch-bar")).toBeNull());

    // Opening 换节点… and pressing Escape closes the inline popover cleanly.
    fireEvent.click(screen.getByTestId("dock-creative-change-node"));
    await screen.findByTestId("dock-creative-node-popover");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("dock-creative-node-popover")).toBeNull());

    // Switch to 已满节点 (20 refs) -> batch attach hits MAX_REFS, shows limitReached error toast, and keeps batch selection intact!
    fireEvent.click(screen.getByTestId("dock-creative-change-node"));
    fireEvent.click(await screen.findByTestId("dock-creative-node-option-n_full"));
    await waitFor(() => expect(screen.getByTestId("dock-creative-mindmap-node").textContent).toBe("节点：已满节点"));
    fireEvent.click(screen.getByTestId("dock-batch-toggle"));
    await screen.findByTestId("dock-batch-bar");
    fireEvent.click(await screen.findByTestId("dock-batch-check-note-note_1"));
    fireEvent.click(screen.getByTestId("dock-batch-mindmap-direct"));
    await waitFor(() => expect(env.setError).toHaveBeenCalledWith("当前节点引用已达上限（最多 20 项），请切换其他节点"));
    // Batch bar stays open so the user can switch nodes without losing selection.
    expect(screen.getByTestId("dock-batch-bar")).toBeTruthy();

    disposeBridge?.();
  });

  it("supports Draft contextual mode: one-click Markdown insertion for all 4 kinds, batch joiner, and notReady error toast", async () => {
    installMockHost(baseRecordsHandlers());
    const env = makeServices();
    const insertedTexts: string[] = [];

    // 1. Start with draft bridge NOT ready -> clicking + 插入当前文稿 shows dock.creative.draft.notReady!
    let disposeDraft = registerDraftBridge({
      draftId: "dr_1",
      title: "第一集解说文案",
      ready: false,
      insertText: () => ({ ok: false, placement: "end" }),
    });

    render(<DockHarness services={env.services} dockScope={makeCreativeScope("draft", "dr_1", "第一集解说文案")} />);
    expect(screen.getByTestId("dock-scope-header").textContent).toContain("演出分析项目");
    expect(screen.getByTestId("dock-creative-target").textContent).toContain("当前文稿：第一集解说文案");
    expect(screen.getByTestId("dock-creative-target").getAttribute("data-ready")).toBe("false");

    fireEvent.click(await screen.findByTestId("dock-all-creative-note-note_1"));
    await waitFor(() => expect(env.setError).toHaveBeenCalledWith("当前文稿尚未就绪，请稍后再试"));

    // 2. Draft becomes ready -> single insert across 笔记, 截图, 片段, 录音 works cleanly!
    act(() => {
      disposeDraft();
      disposeDraft = registerDraftBridge({
        draftId: "dr_1",
        title: "第一集解说文案",
        ready: true,
        insertText: (markdown) => {
          insertedTexts.push(markdown);
          return { ok: true, placement: "cursor" };
        },
      });
    });
    await waitFor(() => expect(screen.getByTestId("dock-creative-target").getAttribute("data-ready")).toBe("true"));

    fireEvent.click(screen.getByTestId("dock-tab-note"));
    fireEvent.click(await screen.findByTestId("dock-note-creative-note_1"));
    await waitFor(() => expect(insertedTexts).toHaveLength(1));
    expect(insertedTexts[0]).toContain("[笔记 1:24—1:32] 第一集伏笔");
    expect(insertedTexts[0]).toContain("> 女主回头看时钟的镜头是伏笔");
    expect(env.setNotice).toHaveBeenLastCalledWith("已插入当前文稿");

    fireEvent.click(screen.getByTestId("dock-tab-screenshot"));
    fireEvent.click(await screen.findByTestId("dock-screenshot-creative-shot_1"));
    await waitFor(() => expect(insertedTexts).toHaveLength(2));
    expect(insertedTexts[1]).toContain("[截图 1:24] 第 1 话 01:24");
    expect(insertedTexts[1]).toContain("> 字幕：夜色中的钟楼剪影");

    fireEvent.click(screen.getByTestId("dock-tab-clip"));
    fireEvent.click(await screen.findByTestId("dock-clip-creative-vclip_1"));
    await waitFor(() => expect(insertedTexts).toHaveLength(3));
    expect(insertedTexts[2]).toContain("[片段 4:12–4:38] 变身长镜头");
    expect(insertedTexts[2]).toContain("> 作画爆炸片段");

    fireEvent.click(screen.getByTestId("dock-tab-voice"));
    fireEvent.click(await screen.findByTestId("dock-voice-creative-cap_1"));
    await waitFor(() => expect(insertedTexts).toHaveLength(4));
    expect(insertedTexts[3]).toContain("[录音 0:18] 配乐转场感想");
    expect(insertedTexts[3]).toContain("> 这里的钢琴配乐转场非常克制");

    // 3. Batch multi-select 插入当前文稿 joins all 4 selected kinds with \n\n and shows insertedMany toast!
    fireEvent.click(screen.getByTestId("dock-tab-all"));
    fireEvent.click(screen.getByTestId("dock-batch-toggle"));
    await screen.findByTestId("dock-batch-bar");
    fireEvent.click(await screen.findByTestId("dock-batch-select-all"));
    fireEvent.click(screen.getByTestId("dock-batch-draft"));
    await waitFor(() => expect(insertedTexts).toHaveLength(5));
    expect(insertedTexts[4]).toContain("[笔记 1:24—1:32]");
    expect(insertedTexts[4]).toContain("[截图 1:24]");
    expect(insertedTexts[4]).toContain("[录音 0:18]");
    expect(insertedTexts[4]).toContain("[片段 4:12–4:38]");
    expect(insertedTexts[4]!.split("\n\n").length).toBeGreaterThanOrEqual(4);
    expect(env.setNotice).toHaveBeenLastCalledWith("已将 4 项插入当前文稿");
    await waitFor(() => expect(screen.queryByTestId("dock-batch-bar")).toBeNull());

    disposeDraft();
  });

  it("leaves non-creative modes (project) unchanged with no creative target banner and existing dialog actions intact", async () => {
    installMockHost(baseRecordsHandlers());
    const env = makeServices();
    render(<DockHarness services={env.services} dockScope={makeCreativeScope("project", null, null)} />);

    await screen.findByTestId("dock-all-open-note-note_1");
    expect(screen.queryByTestId("dock-creative-target")).toBeNull();
    expect(screen.queryByTestId("dock-all-creative-note-note_1")).toBeNull();
    expect(screen.getByTestId("dock-all-mindmap-note-note_1")).toBeTruthy();

    fireEvent.click(screen.getByTestId("dock-tab-screenshot"));
    await screen.findByTestId("dock-screenshot-card-shot_1");
    expect(screen.getByTestId("dock-screenshot-board-shot_1")).toBeTruthy();
    expect(screen.getByTestId("dock-screenshot-mindmap-shot_1")).toBeTruthy();
  });
});
