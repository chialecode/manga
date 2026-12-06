/** @vitest-environment jsdom */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import { App } from "../../apps/desktop/src/renderer/App.tsx";
import { resetCovers } from "../../apps/desktop/src/renderer/lib/covers.ts";
import { resetDeletedObjects } from "../../apps/desktop/src/renderer/lib/deleted-objects.ts";
import { readerContext } from "../../apps/desktop/src/renderer/lib/reader-context.ts";
import { shelfMemory } from "../../apps/desktop/src/renderer/lib/shelf-memory.ts";
import { renderCreativeTab } from "../../apps/desktop/src/renderer/pages/projects/creative-tabs.tsx";
import { ProjectPage } from "../../apps/desktop/src/renderer/pages/projects/project-page.tsx";
import { installHost } from "../helpers/app-host.ts";
import { startApp } from "../helpers/app.ts";
import { installMatchMedia, installMediaElement, installPointerEvent, removeMatchMedia } from "../helpers/dom.ts";
import { focusedTitle, tabTitles } from "../helpers/workspace-ui.ts";

Element.prototype.scrollIntoView = () => {};
const noRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects = noRects;
Range.prototype.getBoundingClientRect = () => new DOMRect();

beforeAll(() => {
  class Matrix { constructor(transform?: string) { const scale = transform?.match(/scale\(([\d.]+)\)/)?.[1]; Object.defineProperty(this, ["m", 22].join(""), { value: scale ? Number(scale) : 1 }); } }
  (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = Matrix;
  Object.defineProperties(HTMLElement.prototype, {
    offsetHeight: { configurable: true, get() { return Number.parseFloat((this as HTMLElement).style.height) || 600; } },
    offsetWidth: { configurable: true, get() { return Number.parseFloat((this as HTMLElement).style.width) || 900; } },
  });
  (SVGElement.prototype as unknown as { getBBox: () => unknown }).getBBox = () => ({ x: 0, y: 0, width: 0, height: 0 });
});

let media: ReturnType<typeof installMediaElement>;
beforeEach(() => {
  window.innerWidth = 1600;
  media = installMediaElement();
  installPointerEvent();
  installMatchMedia({ reducedMotion: true });
  resetCovers();
  resetDeletedObjects();
  shelfMemory.reset();
  readerContext.reset();
  try { window.localStorage.clear(); } catch { /* ignore */ }
});
afterEach(() => {
  cleanup();
  media.restore();
  vi.restoreAllMocks();
  removeMatchMedia();
  resetDeletedObjects();
  readerContext.reset();
});

const FACETS = ["agent", "library", "settings", "projects", "whiteboard", "mindmap", "copywriting", "roughcut"];
const NO_OPS = { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null };

function creativeHost(options: Parameters<typeof installHost>[0] = {}) {
  const boards = new Map<string, { id: string; projectId: string; title: string }>([
    ["wbd_1", { id: "wbd_1", projectId: "prj_1", title: "分镜白板" }],
  ]);
  const maps = new Map<string, { id: string; projectId: string; title: string }>([
    ["mmp_1", { id: "mmp_1", projectId: "prj_1", title: "人物关系导图" }],
  ]);
  const drafts = new Map<string, { id: string; projectId: string; title: string; text: string; version: number }>([
    ["drf_1", { id: "drf_1", projectId: "prj_1", title: "第一集讲稿", text: "开场白。", version: 1 }],
  ]);
  const cuts = new Map<string, { id: string; projectId: string; title: string }>([
    ["rcs_1", { id: "rcs_1", projectId: "prj_1", title: "预告片粗剪" }],
  ]);

  const overrides: Record<string, (input: Record<string, any>) => unknown> = {
    "project.get": (input) => ({
      project: { id: String(input.projectId), name: "合集解说", goal: "", status: "active", modelConnectionId: null, counts: {} },
      materials: [],
      terms: [],
      sessions: [],
    }),
    "whiteboard.list": () => ({
      boards: [...boards.values()].map((b) => ({ ...b, nodes: 0, edges: 0, updatedAt: "2026-10-01T10:00:00.000Z" })),
    }),
    "whiteboard.create": (input) => {
      const created = { id: `wbd_${boards.size + 1}`, projectId: String(input.projectId), title: String(input.title) };
      boards.set(created.id, created);
      return { board: { ...created, nodes: 0, edges: 0, updatedAt: "2026-10-01T10:00:00.000Z" } };
    },
    "whiteboard.get": (input) => {
      const found = boards.get(String(input.boardId));
      if (!found) throw Object.assign(new Error("the whiteboard does not exist"), { code: "NOT_FOUND" });
      return { board: { ...found, viewport: { x: 0, y: 0, zoom: 1 } }, nodes: [], edges: [], refs: {}, ops: NO_OPS };
    },
    "mindmap.list": () => ({
      maps: [...maps.values()].map((m) => ({ ...m, theme: "pink", nodes: 1, updatedAt: "2026-10-01T10:00:00.000Z" })),
    }),
    "mindmap.get": (input) => {
      const found = maps.get(String(input.mapId));
      if (!found) throw Object.assign(new Error("the mind map does not exist"), { code: "NOT_FOUND" });
      return {
        map: { ...found, theme: "pink", createdAt: "2026-10-01T10:00:00.000Z", updatedAt: "2026-10-01T10:00:00.000Z" },
        nodes: [{ id: "root", parentId: null, sortKey: "i", text: found.title, collapsed: false, refs: [] }],
        ops: NO_OPS,
      };
    },
    "draft.list": () => ({
      drafts: [...drafts.values()].map((d) => ({ id: d.id, projectId: d.projectId, title: d.title, version: d.version, chars: d.text.length, pending: 0, updatedAt: "2026-10-01T10:00:00.000Z" })),
    }),
    "draft.create": (input) => {
      const created = { id: `drf_${drafts.size + 1}`, projectId: String(input.projectId), title: String(input.title), text: String(input.text ?? ""), version: 1 };
      drafts.set(created.id, created);
      return { draft: { ...created, createdAt: "2026-10-01T10:00:00.000Z", updatedAt: "2026-10-01T10:00:00.000Z" } };
    },
    "draft.get": (input) => {
      const found = drafts.get(String(input.draftId));
      if (!found) throw Object.assign(new Error("the draft does not exist"), { code: "NOT_FOUND" });
      return { draft: { ...found, createdAt: "2026-10-01T10:00:00.000Z", updatedAt: "2026-10-01T10:00:00.000Z" }, versions: [], suggestions: [] };
    },
    "roughcut.list": () => ({
      cuts: [...cuts.values()].map((c) => ({ ...c, clips: 0, totalMs: 0, updatedAt: "2026-10-01T10:00:00.000Z" })),
    }),
    "roughcut.get": (input) => {
      const found = cuts.get(String(input.cutId));
      if (!found) throw Object.assign(new Error("the sequence does not exist"), { code: "NOT_FOUND" });
      return { cut: { ...found, createdAt: "2026-10-01T10:00:00.000Z", updatedAt: "2026-10-01T10:00:00.000Z" }, clips: [], totalMs: 0, ops: NO_OPS, exporting: false };
    },
    "roughcut.exports": () => ({ exports: [] }),
    "roughcut.plan": (input) => {
      if (!cuts.has(String(input.cutId))) throw Object.assign(new Error("the sequence does not exist"), { code: "NOT_FOUND" });
      return { plan: { compatible: false, separable: false, options: { mode: "merge" }, problems: [{ code: "empty" }], clips: [], tracks: { audio: [], subtitle: [] } } };
    },
    ...options.overrides,
  };

  return {
    boards,
    maps,
    drafts,
    cuts,
    host: installHost({
      facets: FACETS,
      projects: [{ id: "prj_1", name: "合集解说" }],
      lastContext: "prj_1",
      items: [
        { type: "whiteboard", id: "wbd_1", title: "分镜白板", contextId: "prj_1" },
        { type: "mindmap", id: "mmp_1", title: "人物关系导图", contextId: "prj_1" },
        { type: "draft", id: "drf_1", title: "第一集讲稿", contextId: "prj_1" },
        { type: "roughcut", id: "rcs_1", title: "预告片粗剪", contextId: "prj_1" },
      ],
      ...options,
      overrides,
    }),
  };
}

describe("standalone creative object tabs across all four kinds (A-158)", () => {
  it("opens all four kinds full-bleed with zero .wb-boards, dynamic object titles, and live rename/delete sync for foreground & background tabs", async () => {
    const { host } = creativeHost();
    render(<App />);
    await screen.findByTestId("project-tabs");

    // Open all 4 creative objects from ProjectHome's clean object-list sub-tabs.
    const specs = [
      { tab: "whiteboard", row: "whiteboard-board-wbd_1", view: "whiteboard-board", title: "分镜白板" },
      { tab: "mindmap", row: "mindmap-map-mmp_1", view: "mindmap-board", title: "人物关系导图" },
      { tab: "draft", row: "draft-draft-drf_1", view: "draft-view", title: "第一集讲稿" },
      { tab: "roughcut", row: "roughcut-cut-rcs_1", view: "rc-view", title: "预告片粗剪" },
    ] as const;

    for (const spec of specs) {
      // Focus ProjectHome tab first.
      const homeChip = [...document.querySelectorAll<HTMLElement>('[data-testid="tab"][data-kind="project"]')][0];
      if (homeChip) fireEvent.click(homeChip);
      await waitFor(() => expect(screen.getByTestId(`project-tab-${spec.tab}`)).toBeTruthy());
      fireEvent.click(screen.getByTestId(`project-tab-${spec.tab}`));
      const rowBtn = await screen.findByTestId(spec.row);
      expect(document.querySelector(".wb-boards")).toBeNull();
      fireEvent.click(rowBtn);
      await screen.findByTestId(spec.view);
      expect(document.querySelector(".wb-boards")).toBeNull();
      // Every standalone tab is wide (full-bleed) and keeps the object's own title instead of `类型 · 项目名`.
      const page = document.querySelector(`[data-testid="page-project"][data-tab="${spec.tab}"].project-page-only`);
      expect(page?.classList.contains("project-page-wide")).toBe(true);
      await waitFor(() => expect(focusedTitle()).toBe(spec.title));
      expect(tabTitles()).not.toContain(`${spec.tab} · 合集解说`);
    }

    // Live rename sync works for BOTH background tabs (whiteboard/mindmap/draft) AND the focused tab (roughcut).
    act(() => {
      host.emitNotice("object.changed", { kind: "whiteboard", id: "wbd_1", projectId: "prj_1", action: "renamed", title: "终版白板" });
      host.emitNotice("object.changed", { kind: "roughcut", id: "rcs_1", projectId: "prj_1", action: "renamed", title: "终版粗剪" });
    });
    await waitFor(() => {
      expect(tabTitles()).toContain("终版白板");
      expect(tabTitles()).toContain("终版粗剪");
    });
    expect(screen.getByTestId("rc-title").textContent).toBe("终版粗剪");

    // Live delete sync closes matching standalone tabs cleanly.
    act(() => {
      host.emitNotice("object.changed", { kind: "mindmap", id: "mmp_1", projectId: "prj_1", action: "deleted" });
      host.emitNotice("object.changed", { kind: "roughcut", id: "rcs_1", projectId: "prj_1", action: "deleted" });
    });
    await waitFor(() => {
      expect(tabTitles()).not.toContain("人物关系导图");
      expect(tabTitles()).not.toContain("终版粗剪");
    });
  });

  it("renders a clean missing-object fallback on NOT_FOUND and allows closing the tab", async () => {
    creativeHost({
      workspaces: {
        prj_1: {
          version: 2,
          preset: "single",
          layout: null,
          focusedTab: "t_gone",
          tabs: [
            { id: "t_home", kind: "project", target: { projectId: "prj_1" }, title: "合集解说", view: {} },
            { id: "t_gone", kind: "whiteboard", target: { projectId: "prj_1", objectId: "wbd_deleted" }, title: "已删白板", view: {} },
          ],
          closed: [],
          views: {},
        },
      },
    });
    render(<App />);
    await screen.findByTestId("whiteboard-missing");
    expect(document.querySelector(".wb-boards")).toBeNull();
    fireEvent.click(screen.getByTestId("whiteboard-close-tab"));
    await waitFor(() => expect(screen.queryByTestId("whiteboard-missing")).toBeNull());
    expect(tabTitles()).not.toContain("已删白板");
  });

  it("auto-retargets a legacy standalone tab with missing objectId to the first object and shows empty fallback with create when none exist", async () => {
    creativeHost({
      workspaces: {
        prj_1: {
          version: 2,
          preset: "single",
          layout: null,
          focusedTab: "t_legacy",
          tabs: [
            { id: "t_legacy", kind: "whiteboard", target: { projectId: "prj_1" }, title: "白板", view: {} },
          ],
          closed: [],
          views: {},
        },
      },
    });
    const firstRender = render(<App />);
    await screen.findByTestId("whiteboard-board");
    await waitFor(() => expect(focusedTitle()).toBe("分镜白板"));
    firstRender.unmount();

    // When the project has 0 whiteboards, the legacy tab renders an empty fallback where `+ 新建` creates & retargets.
    const empty = creativeHost({
      workspaces: {
        prj_1: {
          version: 2,
          preset: "single",
          layout: null,
          focusedTab: "t_empty",
          tabs: [
            { id: "t_empty", kind: "whiteboard", target: { projectId: "prj_1" }, title: "白板", view: {} },
          ],
          closed: [],
          views: {},
        },
      },
    });
    empty.boards.clear();
    render(<App />);
    await screen.findByTestId("whiteboard-empty");
    expect(screen.getByTestId("whiteboard-open-project")).toBeTruthy();
    expect(screen.getByTestId("whiteboard-close-tab")).toBeTruthy();
    fireEvent.click(screen.getByTestId("whiteboard-new"));
    await screen.findByTestId("whiteboard-board");
    await waitFor(() => expect(focusedTitle()).toBe("白板 1"));
  });

  it("refreshes an already-mounted ProjectHome object list when projectsVersion bumps externally", async () => {
    // 1. Direct ProjectPage check with listsVersion fixed at 0 and no object.changed notice: bumping `version` alone reloads ProjectObjectList.
    const { boards } = creativeHost();
    const i18n = createTranslator("zh-CN");
    const pageProps = {
      t: i18n.t,
      formatDate: i18n.formatDate,
      projectId: "prj_1",
      tab: "whiteboard" as const,
      facets: new Set(FACETS),
      connections: [],
      listsVersion: 0,
      focus: null,
      onFocus: () => undefined,
      onTab: () => undefined,
      onChanged: () => undefined,
      onOpenMaterial: () => undefined,
      onError: () => undefined,
      onNotice: () => undefined,
      renderTab: renderCreativeTab,
    };
    const direct = render(<ProjectPage {...pageProps} version={0} />);
    await screen.findByTestId("whiteboard-board-wbd_1");
    expect(screen.queryByTestId("whiteboard-board-wbd_2")).toBeNull();

    boards.set("wbd_2", { id: "wbd_2", projectId: "prj_1", title: "侧栏新建白板" });
    direct.rerender(<ProjectPage {...pageProps} version={1} />);
    await screen.findByTestId("whiteboard-board-wbd_2");
    expect(screen.getByTestId("whiteboard-board-wbd_2").textContent).toContain("侧栏新建白板");
    direct.unmount();

    // 2. Full App ProjectHome check: converting a pending note to a draft refreshes the mounted draft sub-tab via projectsVersion.
    let pending = [{ materialId: "mat_1", objectId: "nte_1", title: "灵感随手记", preview: "第二集提纲", updatedAt: "2026-10-01T10:00:00.000Z" }];
    creativeHost({
      overrides: {
        "project.get": (input) => ({
          project: { id: String(input.projectId), name: "合集解说", goal: "", status: "active", modelConnectionId: null, counts: {} },
          materials: [],
          terms: [],
          sessions: [],
          pendingNotes: pending,
        }),
        "notes.get": () => ({ title: "灵感随手记", document: { blocks: [{ text: "第二集正文" }] } }),
        "project.removeMaterial": () => { pending = []; return { ok: true }; },
      },
    });
    render(<App />);
    await screen.findByTestId("project-tabs");
    fireEvent.click(screen.getByTestId("project-tab-draft"));
    await screen.findByTestId("draft-draft-drf_1");
    expect(screen.queryByTestId("draft-draft-drf_2")).toBeNull();

    fireEvent.click(await screen.findByTestId("pending-note-draft-nte_1"));
    await screen.findByTestId("draft-draft-drf_2");
    expect(screen.getByTestId("draft-draft-drf_2").textContent).toContain("灵感随手记");
  });
});

describe("backend object.changed notices across owner commands and Agent proposal.apply (A-158)", () => {
  const apps: Array<Awaited<ReturnType<typeof startApp>>> = [];
  afterEach(() => { while (apps.length) apps.pop()!.app.close(); });

  it("emits object.changed for rename and delete across all four creative kinds including Agent proposal.apply", async () => {
    const started = await startApp();
    apps.push(started);
    const notices: Array<{ topic: string; payload: Record<string, unknown> }> = [];
    started.app.onNotice((notice) => { notices.push(notice); });
    let seq = 0;
    const owner = async (commandId: string, input: Record<string, unknown>) => {
      seq += 1;
      const res = await started.app.call(started.actor, { commandId, idempotencyKey: `obj-${seq}`, input }, started.grant.handle);
      expect(res.status, JSON.stringify(res)).toBe("ok");
      return res.value as Record<string, any>;
    };

    const projectId = (await owner("project.create", { name: "通知项目" })).id as string;
    const boardId = (await owner("whiteboard.create", { projectId, title: "白板一" })).board.id as string;
    const mapId = (await owner("mindmap.create", { projectId, title: "导图一" })).map.id as string;
    const draftId = (await owner("draft.create", { projectId, title: "文稿一", text: "正文" })).draft.id as string;
    const cutId = (await owner("roughcut.create", { projectId, title: "粗剪一" })).cut.id as string;

    // Direct owner rename/delete notices for whiteboard, mindmap, draft, roughcut.
    await owner("whiteboard.rename", { boardId, title: "白板改" });
    await owner("mindmap.rename", { mapId, title: "导图改" });
    await owner("draft.rename", { draftId, title: "文稿改" });
    await owner("roughcut.rename", { cutId, title: "粗剪改" });

    await owner("whiteboard.delete", { boardId });
    await owner("mindmap.delete", { mapId });

    // Agent proposal.apply rename + delete emit the exact same object.changed notices via owner commands.
    const session = await owner("session.open", { kind: "project", targetId: projectId, contextId: projectId });
    const agentGrant = started.app.issueAgentGrant(started.grant, { kind: "agent", id: "agent:obj-sync" }, {
      sessionId: session.id as string,
      runId: "run-obj-sync",
      readResourceIds: [],
      projectId,
    });
    const renameProp = await started.app.call(
      { kind: "agent", id: "agent:obj-sync" },
      { commandId: "proposal.rename", idempotencyKey: "prop-ren", input: { kind: "draft", targetId: draftId, title: "提案改名稿" } },
      agentGrant.handle,
    );
    expect(renameProp.status, JSON.stringify(renameProp)).toBe("ok");
    await owner("proposal.apply", { proposalId: (renameProp.value as { proposalId: string }).proposalId });

    const delProp = await started.app.call(
      { kind: "agent", id: "agent:obj-sync" },
      { commandId: "proposal.delete", idempotencyKey: "prop-del", input: { kind: "roughcut", targetId: cutId } },
      agentGrant.handle,
    );
    expect(delProp.status, JSON.stringify(delProp)).toBe("ok");
    await owner("proposal.apply", { proposalId: (delProp.value as { proposalId: string }).proposalId });

    const objNotices = notices.filter((n) => n.topic === "object.changed").map((n) => n.payload);
    expect(objNotices).toEqual([
      { kind: "whiteboard", id: boardId, projectId, action: "renamed", title: "白板改" },
      { kind: "mindmap", id: mapId, projectId, action: "renamed", title: "导图改" },
      { kind: "draft", id: draftId, projectId, action: "renamed", title: "文稿改" },
      { kind: "roughcut", id: cutId, projectId, action: "renamed", title: "粗剪改" },
      { kind: "whiteboard", id: boardId, projectId, action: "deleted" },
      { kind: "mindmap", id: mapId, projectId, action: "deleted" },
      { kind: "draft", id: draftId, projectId, action: "renamed", title: "提案改名稿" },
      { kind: "roughcut", id: cutId, projectId, action: "deleted" },
    ]);
  });
});
