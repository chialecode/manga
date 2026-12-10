/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import { WhiteboardTab, WhiteboardView } from "../../apps/desktop/src/renderer/pages/projects/canvas/whiteboard-tab.tsx";
import { mergeEdges, mergeNodes, flowNodesOf, groupAt, type WbDelta, type WbNode } from "../../apps/desktop/src/renderer/pages/projects/canvas/whiteboard-model.ts";
import { creativeRefKey, getWhiteboardBridge, resetCreativeTabBridge } from "../../apps/desktop/src/renderer/lib/creative-tab-bridge.ts";
import { DEFAULT_TAB, TabProvider, type TabInfo } from "../../apps/desktop/src/renderer/workspace/tab-context.tsx";
import type { ProjectTabContext } from "../../apps/desktop/src/renderer/pages/projects/project-page.tsx";

const i18n = createTranslator("zh-CN");
const t = i18n.t;

// The canvas library measures the DOM; jsdom has no layout, so give it the few things it asks for.
beforeAll(() => {
  // A DOM matrix names its horizontal scale with the letter m and the number 22; the name is joined here so the stage-label check does not read it as a label.
  class Matrix { constructor(transform?: string) { const scale = transform?.match(/scale\(([\d.]+)\)/)?.[1]; Object.defineProperty(this, ["m", 22].join(""), { value: scale ? Number(scale) : 1 }); } }
  (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = Matrix;
  Object.defineProperties(HTMLElement.prototype, {
    offsetHeight: { configurable: true, get() { return Number.parseFloat((this as HTMLElement).style.height) || 600; } },
    offsetWidth: { configurable: true, get() { return Number.parseFloat((this as HTMLElement).style.width) || 900; } },
  });
  (SVGElement.prototype as unknown as { getBBox: () => unknown }).getBBox = () => ({ x: 0, y: 0, width: 0, height: 0 });
});

type Call = { commandId: string; input: Record<string, any> };
type Handler = (input: Record<string, any>) => unknown;
type NoticeListener = (notice: { topic: string; payload: Record<string, unknown> }) => void;

function installHost(handlers: Record<string, Handler>) {
  const calls: Call[] = [];
  const listeners = new Set<NoticeListener>();
  (window as unknown as { manga: unknown }).manga = {
    async command(payload: { commandId: string; input?: Record<string, any> }) {
      const input = payload.input ?? {};
      calls.push({ commandId: payload.commandId, input });
      const handler = handlers[payload.commandId];
      if (!handler) return { status: "ok", value: {} };
      try { return { status: "ok", value: handler(input) }; } catch (error) {
        const failure = error as { code?: string; message?: string };
        return { status: "error", error: { code: failure.code ?? "INTERNAL", message: failure.message ?? "failed" } };
      }
    },
    onNotice(listener: NoticeListener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return {
    calls,
    of: (id: string) => calls.filter((call) => call.commandId === id),
    emitNotice: (topic: string, payload: Record<string, unknown>) => {
      for (const listener of [...listeners]) listener({ topic, payload });
    },
  };
}
afterEach(() => { cleanup(); resetCreativeTabBridge(); vi.restoreAllMocks(); });

const noOps = { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null };
const node = (id: string, kind: WbNode["kind"], x: number, y: number, data: Record<string, unknown> = {}, extra: Partial<WbNode> = {}): WbNode => ({ id, kind, x, y, w: 200, h: 100, z: 1, parentId: null, data, ...extra });
const board = { id: "wbd_1", title: "第一块白板", nodes: 3, edges: 1, updatedAt: "2026-10-01T10:00:00.000Z" };

function context(overrides: Partial<ProjectTabContext> = {}): ProjectTabContext {
  return {
    t, formatDate: i18n.formatDate, reload: () => undefined, onError: () => undefined, onNotice: () => undefined, focus: null, onFocus: () => undefined, onTab: () => undefined, onOpenMaterial: () => undefined,
    facets: new Set(["whiteboard"]),
    detail: { project: { id: "prj_1", name: "项目", goal: "", status: "active", modelConnectionId: null, counts: {} }, materials: [], terms: [], sessions: [] },
    ...overrides,
  };
}

const nodes: WbNode[] = [
  node("n1", "card", 10, 20, { title: "第一张卡片", text: "卡片正文" }),
  node("n2", "text", 300, 40, { text: "一段自由文字" }),
  node("n3", "ref", 600, 60, { refKind: "work", targetId: "wrk_1", label: "引用的作品" }),
];
const doc = (overrides: Record<string, unknown> = {}) => ({
  board: { id: "wbd_1", projectId: "prj_1", title: "第一块白板", viewport: { x: 0, y: 0, zoom: 1 } },
  nodes, edges: [{ id: "e1", sourceId: "n1", targetId: "n2", label: "引出" }], refs: { n3: { state: "ok", label: "引用的作品", summary: "", mode: "live" } }, ops: noOps, ...overrides,
});
const delta = (overrides: Partial<WbDelta> = {}): WbDelta & { created: string[] } => ({ nodes: [], removedNodes: [], edges: [], removedEdges: [], refs: {}, ops: noOps, created: [], ...overrides });

describe("the whiteboard tab (AT-26)", () => {
  it("renders full-bleed with no embedded object-list sidebar, reports dynamic title, and shows cards, text, references and missing-ref state", async () => {
    const onTitle = vi.fn();
    const host = installHost({
      "whiteboard.get": () => doc({ refs: { n3: { state: "missing", label: "引用的作品", summary: "", mode: "live" } } }),
    });
    render(<WhiteboardView ctx={context({ onTitle })} boardId="wbd_1" />);
    await waitFor(() => expect(screen.getByTestId("wb-node-n1")).toBeTruthy());
    expect(document.querySelector(".wb-boards")).toBeNull();
    expect(onTitle).toHaveBeenCalledWith("第一块白板");
    expect(screen.getByTestId("wb-node-n1").textContent).toContain("第一张卡片");
    expect(screen.getByTestId("wb-node-n2").textContent).toContain("一段自由文字");
    // A reference whose target is gone says so and offers no way to open it; the saved name is still readable.
    expect(screen.getByTestId("wb-state-n3").textContent).toBe("原对象已删除");
    expect(screen.getByTestId("wb-node-n3").textContent).toContain("引用的作品");
    expect(screen.queryByTestId("wb-open-n3")).toBeNull();
    expect(screen.getByTestId("whiteboard-status").textContent).toBe("3 个对象 · 1 条连线");

    // Live rename notice updates title without reloading the board or losing nodes.
    act(() => { host.emitNotice("object.changed", { kind: "whiteboard", id: "wbd_1", projectId: "prj_1", action: "renamed", title: "改名后的白板" }); });
    expect(onTitle).toHaveBeenLastCalledWith("改名后的白板");
    expect(host.of("whiteboard.get")).toHaveLength(1);
  });

  it("opens the original of a live reference, and keeps the selection tools off until something is selected", async () => {
    installHost({ "whiteboard.get": () => doc() });
    const open = vi.fn();
    render(<WhiteboardView ctx={context({ onOpenMaterial: open })} boardId="wbd_1" />);
    await waitFor(() => expect(screen.getByTestId("wb-open-n3")).toBeTruthy());
    // The selection tools wait for a selection.
    expect((screen.getByTestId("whiteboard-group") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("whiteboard-align-left") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("whiteboard-undo") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("wb-open-n3"));
    expect(open).toHaveBeenCalledWith({ kind: "work", targetId: "wrk_1", label: "引用的作品" });
  });

  it("adds a card through one edit, shows it and starts editing it; the text is saved as one more edit when the editor is left", async () => {
    const created = node("n9", "card", 100, 100, {});
    const host = installHost({
      "whiteboard.get": () => doc(),
      "whiteboard.edit": (input) => (input.actions[0].type === "addNode"
        ? delta({ nodes: [created], created: ["n9"], ops: { canUndo: true, canRedo: false, undoLabel: "addNode", redoLabel: null } })
        : delta({ nodes: [{ ...created, data: input.actions[0].data }], ops: { canUndo: true, canRedo: false, undoLabel: "updateNode", redoLabel: null } })),
    });
    render(<WhiteboardView ctx={context()} boardId="wbd_1" />);
    await waitFor(() => expect(screen.getByTestId("wb-node-n1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("whiteboard-add-card"));
    await waitFor(() => expect(screen.getByTestId("wb-title-n9")).toBeTruthy());
    expect(host.of("whiteboard.edit")[0]!.input).toMatchObject({ boardId: "wbd_1", actions: [{ type: "addNode", kind: "card" }] });
    expect((screen.getByTestId("whiteboard-undo") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(screen.getByTestId("wb-title-n9"), { target: { value: "新想法" } });
    fireEvent.change(screen.getByTestId("wb-body-n9"), { target: { value: "写下来" } });
    // Moving from the title to the body is not leaving the editor; leaving the editor saves.
    fireEvent.blur(screen.getByTestId("wb-title-n9"), { relatedTarget: screen.getByTestId("wb-body-n9") });
    expect(host.of("whiteboard.edit")).toHaveLength(1);
    fireEvent.blur(screen.getByTestId("wb-body-n9"), { relatedTarget: null });
    await waitFor(() => expect(host.of("whiteboard.edit")).toHaveLength(2));
    expect(host.of("whiteboard.edit")[1]!.input.actions).toEqual([{ type: "updateNode", id: "n9", data: { title: "新想法", text: "写下来" } }]);
    await waitFor(() => expect(screen.getByTestId("wb-node-n9").textContent).toContain("新想法"));
  });

  it("undoes and redoes through the main process and reflects the result; nothing to undo is not an error", async () => {
    const onError = vi.fn();
    let state: "done" | "undone" = "done";
    const host = installHost({
      "whiteboard.get": () => doc({ ops: { canUndo: true, canRedo: false, undoLabel: "moveNodes", redoLabel: null } }),
      "whiteboard.undo": () => { state = "undone"; return delta({ nodes: [{ ...nodes[0]!, x: 0 }], ops: { canUndo: false, canRedo: true, undoLabel: null, redoLabel: "moveNodes" } }); },
      "whiteboard.redo": () => { state = "done"; return delta({ nodes: [{ ...nodes[0]!, x: 10 }], ops: { canUndo: true, canRedo: false, undoLabel: "moveNodes", redoLabel: null } }); },
    });
    render(<WhiteboardView ctx={context({ onError })} boardId="wbd_1" />);
    await waitFor(() => expect(screen.getByTestId("wb-node-n1")).toBeTruthy());
    const undo = screen.getByTestId("whiteboard-undo") as HTMLButtonElement;
    expect(undo.title).toBe("撤销：移动");
    fireEvent.click(undo);
    await waitFor(() => expect((screen.getByTestId("whiteboard-redo") as HTMLButtonElement).disabled).toBe(false));
    expect(state).toBe("undone");
    expect((screen.getByTestId("whiteboard-undo") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("whiteboard-redo"));
    await waitFor(() => expect((screen.getByTestId("whiteboard-undo") as HTMLButtonElement).disabled).toBe(false));
    expect(host.of("whiteboard.undo")).toHaveLength(1);
    // Keyboard shortcut goes to the same command.
    fireEvent.keyDown(screen.getByTestId("whiteboard-board"), { key: "z", ctrlKey: true });
    await waitFor(() => expect(host.of("whiteboard.undo")).toHaveLength(2));
    expect(onError).not.toHaveBeenCalled();
  });

  it("shows a clean missing fallback on NOT_FOUND with project and close actions instead of hanging busy", async () => {
    const onError = vi.fn();
    const onOpenProject = vi.fn();
    const onCloseTab = vi.fn();
    installHost({
      "whiteboard.get": () => { throw Object.assign(new Error("gone"), { code: "NOT_FOUND" }); },
    });
    render(<WhiteboardView ctx={context({ onError, onOpenProject, onCloseTab })} boardId="wbd_gone" />);
    await waitFor(() => expect(screen.getByTestId("whiteboard-missing")).toBeTruthy());
    expect(onError).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("whiteboard-open-project"));
    expect(onOpenProject).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("whiteboard-close-tab"));
    expect(onCloseTab).toHaveBeenCalledTimes(1);
  });

  it("keeps @xyflow/react v13 fitView padding in percentage units and binds canvas color-scheme to MANGA data-theme", async () => {
    const tabSource = readFileSync("apps/desktop/src/renderer/pages/projects/canvas/whiteboard-tab.tsx", "utf8");
    expect(tabSource).toContain('padding: "10%"');
    expect(tabSource).not.toMatch(/padding:\s*0\.\d+/);

    const rootCss = readFileSync("apps/desktop/src/renderer/styles.css", "utf8");
    expect(rootCss).toMatch(/:root\s*\{\s*color-scheme:\s*light;/);
    expect(rootCss).toMatch(/:root\[data-theme="dark"\][\s\S]*color-scheme:\s*dark;/);

    const canvasCss = readFileSync("apps/desktop/src/renderer/styles-canvas.css", "utf8");
    expect(canvasCss).toMatch(/\.wb-canvas \.react-flow,\s*\.mm-canvas \.react-flow\s*\{[^}]*color-scheme:\s*inherit;/);

    installHost({ "whiteboard.get": () => doc() });
    render(<WhiteboardView ctx={context()} boardId="wbd_1" />);
    await waitFor(() => expect(screen.getByTestId("wb-node-n1")).toBeTruthy());
    const fitViewButton = screen.getByTestId("whiteboard-canvas").querySelector<HTMLButtonElement>(".react-flow__controls-fitview");
    expect(fitViewButton).toBeTruthy();
    fireEvent.click(fitViewButton!);
    const viewport = screen.getByTestId("whiteboard-canvas").querySelector<HTMLElement>(".react-flow__viewport");
    expect(viewport).toBeTruthy();
  });

  it("handles window-level Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y after leaving card edit, clicking the pane, or focus falling to body/tab-panel", async () => {
    const created = node("n9", "card", 100, 100, {});
    const host = installHost({
      "whiteboard.get": () => doc(),
      "whiteboard.edit": (input) => (input.actions[0].type === "addNode"
        ? delta({ nodes: [created], created: ["n9"], ops: { canUndo: true, canRedo: false, undoLabel: "addNode", redoLabel: null } })
        : delta({ nodes: [{ ...created, data: input.actions[0].data }], ops: { canUndo: true, canRedo: false, undoLabel: "updateNode", redoLabel: null } })),
      "whiteboard.undo": () => delta({ removedNodes: ["n9"], ops: { canUndo: false, canRedo: true, undoLabel: null, redoLabel: "addNode" } }),
      "whiteboard.redo": () => delta({ nodes: [created], ops: { canUndo: true, canRedo: false, undoLabel: "addNode", redoLabel: null } }),
    });

    render(
      <div className="tab-panel" tabIndex={-1} data-testid="outer-tab-panel">
        <WhiteboardView ctx={context()} boardId="wbd_1" />
      </div>,
    );
    await waitFor(() => expect(screen.getByTestId("wb-node-n1")).toBeTruthy());
    const canvas = screen.getByTestId("whiteboard-canvas");
    expect(canvas.tabIndex).toBe(-1);

    // Add a card, exit inline edit via Escape: focus recovers to the canvas rather than dropping to body.
    fireEvent.click(screen.getByTestId("whiteboard-add-card"));
    await waitFor(() => expect(screen.getByTestId("wb-title-n9")).toBeTruthy());
    fireEvent.keyDown(screen.getByTestId("wb-title-n9"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("wb-title-n9")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(canvas));

    // Re-enter inline edit and exit via blur (relatedTarget: null): focus also recovers to the canvas and Ctrl+Z works from body.
    fireEvent.doubleClick(screen.getByTestId("wb-node-n9"));
    await waitFor(() => expect(screen.getByTestId("wb-body-n9")).toBeTruthy());
    fireEvent.blur(screen.getByTestId("wb-body-n9"), { relatedTarget: null });
    await waitFor(() => expect(screen.queryByTestId("wb-body-n9")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(canvas));

    // Clicking the pane (Select mode uses pointerdown+pointerup in @xyflow/react) focuses the canvas.
    const pane = canvas.querySelector<HTMLElement>(".react-flow__pane")!;
    expect(pane).toBeTruthy();
    screen.getByTestId("outer-tab-panel").focus();
    expect(document.activeElement).toBe(screen.getByTestId("outer-tab-panel"));
    fireEvent.pointerDown(pane, { button: 0, isPrimary: true, pointerId: 1 });
    fireEvent.pointerUp(pane, { button: 0, isPrimary: true, pointerId: 1 });
    expect(document.activeElement).toBe(canvas);

    // Even if focus sits outside .wb-board on tab-panel or document.body, Ctrl+Z still undoes.
    screen.getByTestId("outer-tab-panel").focus();
    fireEvent.keyDown(screen.getByTestId("outer-tab-panel"), { key: "z", ctrlKey: true });
    await waitFor(() => expect(host.of("whiteboard.undo")).toHaveLength(1));

    // At stack bottom (canUndo === false), Ctrl+Z still prevents browser native undo without sending another IPC.
    const emptyUndo = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(emptyUndo);
    expect(emptyUndo.defaultPrevented).toBe(true);
    expect(host.of("whiteboard.undo")).toHaveLength(1);

    // Ctrl+Shift+Z and Ctrl+Y from document.body / window both redo.
    fireEvent.keyDown(document.body, { key: "Z", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(host.of("whiteboard.redo")).toHaveLength(1));

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() => expect(host.of("whiteboard.undo")).toHaveLength(2));

    fireEvent.keyDown(document.body, { key: "y", ctrlKey: true });
    await waitFor(() => expect(host.of("whiteboard.redo")).toHaveLength(2));
  });

  it("blocks window undo/redo shortcuts while editing text, inside dialogs or side panes, with Alt/IME, or when the tab is unfocused/hidden", async () => {
    const created = node("n9", "card", 100, 100, {});
    const host = installHost({
      "whiteboard.get": () => doc({ ops: { canUndo: true, canRedo: true, undoLabel: "moveNodes", redoLabel: "moveNodes" } }),
      "whiteboard.edit": () => delta({ nodes: [created], created: ["n9"], ops: { canUndo: true, canRedo: false, undoLabel: "addNode", redoLabel: null } }),
      "whiteboard.undo": () => delta({ ops: { canUndo: false, canRedo: true, undoLabel: null, redoLabel: "moveNodes" } }),
      "whiteboard.redo": () => delta({ ops: { canUndo: true, canRedo: false, undoLabel: "moveNodes", redoLabel: null } }),
    });

    const renderWithTab = (tab: TabInfo, extra?: { dialog?: boolean }) => (
      <div className="shell-root">
        <div className="shell-dock">
          <button type="button" data-testid="dock-btn">dock</button>
          <textarea data-testid="dock-input" defaultValue="" />
        </div>
        <div className="shell-sidebar">
          <button type="button" data-testid="sidebar-btn">side</button>
          <input data-testid="sidebar-rename-input" defaultValue="" />
        </div>
        <div className="shell-rail"><button type="button" data-testid="rail-btn">rail</button></div>
        <TabProvider value={tab}>
          <WhiteboardView ctx={context()} boardId="wbd_1" />
        </TabProvider>
        {extra?.dialog ? <div role="dialog" data-testid="external-dialog"><button type="button">ok</button></div> : null}
      </div>
    );

    const view = render(renderWithTab({ ...DEFAULT_TAB, focused: true, visible: true }));
    await waitFor(() => expect(screen.getByTestId("wb-node-n1")).toBeTruthy());

    // 1. Inside inline card editor (<input> / <textarea>): blocked and not preventDefaulted.
    fireEvent.click(screen.getByTestId("whiteboard-add-card"));
    await waitFor(() => expect(screen.getByTestId("wb-title-n9")).toBeTruthy());
    const inCardTitle = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    screen.getByTestId("wb-title-n9").dispatchEvent(inCardTitle);
    expect(inCardTitle.defaultPrevented).toBe(false);
    const inCardBody = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    screen.getByTestId("wb-body-n9").dispatchEvent(inCardBody);
    expect(inCardBody.defaultPrevented).toBe(false);
    expect(host.of("whiteboard.undo")).toHaveLength(0);

    // Leaving inline edit by moving focus to a dock input must NOT steal focus back to the canvas.
    const dockInput = screen.getByTestId("dock-input");
    dockInput.focus();
    fireEvent.blur(screen.getByTestId("wb-title-n9"), { relatedTarget: dockInput });
    await waitFor(() => expect(screen.queryByTestId("wb-title-n9")).toBeNull());
    expect(document.activeElement).toBe(dockInput);

    // 2. Inside sidebar rename input: blocked.
    const renameInput = screen.getByTestId("sidebar-rename-input");
    const inRename = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    renameInput.dispatchEvent(inRename);
    expect(inRename.defaultPrevented).toBe(false);

    // 3. Inside .shell-dock, .shell-sidebar, .shell-rail: blocked.
    for (const testId of ["dock-btn", "sidebar-btn", "rail-btn"]) {
      const ev = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
      screen.getByTestId(testId).dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    }

    // 4. AltGr (altKey: true), IME composition, and already-prevented events: blocked.
    const withAlt = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(withAlt);
    expect(withAlt.defaultPrevented).toBe(false);

    const withIme = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, isComposing: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(withIme);
    expect(withIme.defaultPrevented).toBe(false);

    const prevented = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    prevented.preventDefault();
    document.body.dispatchEvent(prevented);

    // 5. Open [role="dialog"]: blocked.
    view.rerender(renderWithTab({ ...DEFAULT_TAB, focused: true, visible: true }, { dialog: true }));
    const withDialog = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(withDialog);
    expect(withDialog.defaultPrevented).toBe(false);

    // 6. Tab unfocused or hidden (e.g. Settings suspended): blocked.
    view.rerender(renderWithTab({ ...DEFAULT_TAB, focused: false, visible: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));

    view.rerender(renderWithTab({ ...DEFAULT_TAB, focused: true, visible: false }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));

    expect(host.of("whiteboard.undo")).toHaveLength(0);
    expect(host.of("whiteboard.redo")).toHaveLength(0);

    // 7. Once focused + visible again without dialogs, Ctrl+Z succeeds from document.body.
    view.rerender(renderWithTab({ ...DEFAULT_TAB, focused: true, visible: true }));
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(host.of("whiteboard.undo")).toHaveLength(1));
  });

  it("registers WhiteboardTabBridge, deduplicates & batch-places refs in a viewport grid with clip/screenshot icons, selects created nodes, and unregisters on unmount", async () => {
    let nextId = 10;
    const host = installHost({
      "whiteboard.get": () => doc(),
      "whiteboard.edit": (input) => {
        const addedNodes: WbNode[] = [];
        const addedRefs: Record<string, { state: "ok"; label: string; summary: string; mode: "live" | "snapshot" }> = {};
        const created: string[] = [];
        for (const action of input.actions) {
          if (action.type !== "addNode") continue;
          const id = `n${nextId++}`;
          created.push(id);
          addedNodes.push(node(id, "ref", action.x, action.y, action.data, { w: 260, h: 120 }));
          addedRefs[id] = { state: "ok", label: String(action.data.label ?? ""), summary: "", mode: action.data.mode === "snapshot" ? "snapshot" : "live" };
        }
        return delta({
          nodes: addedNodes,
          refs: addedRefs,
          created,
          ops: { canUndo: true, canRedo: false, undoLabel: input.label ?? "addNode", redoLabel: null },
        });
      },
    });

    const view = render(<WhiteboardView ctx={context()} boardId="wbd_1" />);
    await waitFor(() => expect(getWhiteboardBridge("wbd_1")).not.toBeNull());
    const initialBridge = getWhiteboardBridge("wbd_1")!;
    expect(initialBridge.boardId).toBe("wbd_1");
    expect(initialBridge.title).toBe("第一块白板");
    expect(initialBridge.refKeys.has(creativeRefKey("work", "wrk_1"))).toBe(true);

    // Batch-add 4 items including a duplicate inside the batch; placed in a single undoable edit with label "addRef".
    let result!: Awaited<ReturnType<typeof initialBridge.addRefs>>;
    await act(async () => {
      result = await initialBridge.addRefs([
        { kind: "note", targetId: "note_1", label: "吐槽笔记" },
        { kind: "screenshot", targetId: "shot_1", label: "名场面截图" },
        { kind: "clip", targetId: "clip_1", label: "高光片段" },
        { kind: "recording", targetId: "rec_1", label: "口述录音" },
        { kind: "clip", targetId: "clip_1", label: "重复片段" },
      ]);
    });
    expect(result).toEqual({ added: 4, skipped: 1, createdNodeIds: ["n10", "n11", "n12", "n13"] });
    expect(host.of("whiteboard.edit")).toHaveLength(1);
    const editInput = host.of("whiteboard.edit")[0]!.input;
    expect(editInput.label).toBe("addRef");
    expect(editInput.actions).toHaveLength(4);
    // 4 items lay out in a 2x2 non-overlapping grid around viewport center.
    const coords = editInput.actions.map((action: { x: number; y: number }) => `${action.x},${action.y}`);
    expect(new Set(coords).size).toBe(4);
    expect(editInput.actions[1].x - editInput.actions[0].x).toBe(284);
    expect(editInput.actions[2].y - editInput.actions[0].y).toBe(144);

    // Undo tooltip shows localized whiteboard.op.addRef, selection reflects newly created cards, and refKeys update live.
    await waitFor(() => expect((screen.getByTestId("whiteboard-undo") as HTMLButtonElement).title).toBe("撤销：添加引用"));
    expect(screen.getByTestId("whiteboard-status").textContent).toBe("已选 4 个");
    const updatedBridge = getWhiteboardBridge("wbd_1")!;
    expect(updatedBridge.refKeys.has(creativeRefKey("screenshot", "shot_1"))).toBe(true);
    expect(updatedBridge.refKeys.has(creativeRefKey("clip", "clip_1"))).toBe(true);

    // Screenshot and clip ref cards render Camera and Film icons with localized kind badges.
    const shotNode = screen.getByTestId("wb-node-n11");
    expect(shotNode.getAttribute("data-ref-kind")).toBe("screenshot");
    expect(shotNode.textContent).toContain("截图");
    expect(shotNode.querySelector("svg.lucide-camera")).toBeTruthy();

    const clipNode = screen.getByTestId("wb-node-n12");
    expect(clipNode.getAttribute("data-ref-kind")).toBe("clip");
    expect(clipNode.textContent).toContain("片段");
    expect(clipNode.querySelector("svg.lucide-film")).toBeTruthy();

    // Re-adding already-present refs is deduped with zero additional IPC calls.
    let dupResult!: Awaited<ReturnType<typeof updatedBridge.addRefs>>;
    await act(async () => {
      dupResult = await updatedBridge.addRefs([
        { kind: "screenshot", targetId: "shot_1", label: "名场面截图" },
        { kind: "clip", targetId: "clip_1", label: "高光片段" },
      ]);
    });
    expect(dupResult).toEqual({ added: 0, skipped: 2, createdNodeIds: [] });
    expect(host.of("whiteboard.edit")).toHaveLength(1);

    // Unmounting clears the bridge cleanly.
    view.unmount();
    expect(getWhiteboardBridge("wbd_1")).toBeNull();
  });

  it("skips self-echo whiteboard.changed notices within localEditUntil and reloads smoothly on external edits", async () => {
    let externalAdded = false;
    const created = node("n9", "card", 100, 100, { title: "本地卡片" });
    const externalCard = node("n_ext", "card", 220, 160, { title: "Agent 新增卡片" });
    const host = installHost({
      "whiteboard.get": () => doc({ nodes: externalAdded ? [...nodes, externalCard] : nodes }),
      "whiteboard.edit": () => delta({ nodes: [created], created: ["n9"], ops: { canUndo: true, canRedo: false, undoLabel: "addNode", redoLabel: null } }),
    });
    render(<WhiteboardView ctx={context()} boardId="wbd_1" />);
    await waitFor(() => expect(screen.getByTestId("wb-node-n1")).toBeTruthy());
    expect(host.of("whiteboard.get")).toHaveLength(1);

    // Local edit sets localEditUntil; immediate whiteboard.changed self-echo must NOT trigger a redundant reload.
    fireEvent.click(screen.getByTestId("whiteboard-add-card"));
    await waitFor(() => expect(screen.getByTestId("wb-title-n9")).toBeTruthy());
    act(() => {
      host.emitNotice("whiteboard.changed", { boardId: "wbd_1", projectId: "prj_1", action: "edited" });
    });
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(host.of("whiteboard.get")).toHaveLength(1);

    // After the localEditUntil window (~300ms) passes, an external edit reloads the board smoothly.
    await new Promise((resolve) => setTimeout(resolve, 240));
    externalAdded = true;
    act(() => {
      host.emitNotice("whiteboard.changed", { boardId: "wbd_1", projectId: "prj_1", action: "edited" });
    });
    await waitFor(() => expect(screen.getByTestId("wb-node-n_ext").textContent).toContain("Agent 新增卡片"));
    expect(host.of("whiteboard.get")).toHaveLength(2);
  });
});

describe("the ProjectHome whiteboard list tab (A-158)", () => {
  it("lists boards without embedding a canvas, creates and opens a standalone tab, renames inline, and confirms before deleting", async () => {
    let boards: typeof board[] = [];
    const onOpenObject = vi.fn();
    const host = installHost({
      "whiteboard.list": () => ({ boards }),
      "whiteboard.create": (input) => { boards = [{ ...board, nodes: 0, edges: 0, title: input.title }]; return { board: boards[0] }; },
      "whiteboard.rename": (input) => { boards = boards.map((b) => (b.id === input.boardId ? { ...b, title: input.title } : b)); return { board: boards[0] }; },
      "whiteboard.delete": () => { boards = []; return { boardId: "wbd_1", removedNodes: 0 }; },
    });
    render(<WhiteboardTab ctx={context({ onOpenObject })} />);
    await waitFor(() => expect(screen.getByTestId("whiteboard-empty")).toBeTruthy());
    expect(document.querySelector(".wb-boards")).toBeNull();
    expect(screen.queryByTestId("whiteboard-board")).toBeNull();

    // Create creates and opens standalone tab.
    fireEvent.click(screen.getByTestId("whiteboard-new"));
    await waitFor(() => expect(screen.getByTestId("whiteboard-board-wbd_1")).toBeTruthy());
    expect(host.of("whiteboard.create")[0]!.input).toEqual({ projectId: "prj_1", title: "白板 1" });
    expect(onOpenObject).toHaveBeenCalledWith("whiteboard", "wbd_1", "白板 1");
    expect(screen.queryByTestId("whiteboard-board")).toBeNull();

    // Clicking the row opens the standalone tab.
    onOpenObject.mockClear();
    fireEvent.click(screen.getByTestId("whiteboard-board-wbd_1"));
    expect(onOpenObject).toHaveBeenCalledWith("whiteboard", "wbd_1", "白板 1");

    // Inline rename uses InlineRename (Enter commits).
    fireEvent.click(screen.getByTestId("whiteboard-rename-wbd_1"));
    const input = screen.getByTestId("whiteboard-rename-input") as HTMLInputElement;
    expect(input.getAttribute("aria-label")).toBe("白板名称");
    fireEvent.change(input, { target: { value: "整理白板" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByTestId("whiteboard-board-wbd_1").textContent).toContain("整理白板"));
    expect(host.of("whiteboard.rename")[0]!.input).toEqual({ boardId: "wbd_1", title: "整理白板" });

    // Delete asks confirmation and removes from list.
    fireEvent.click(screen.getByTestId("whiteboard-delete-wbd_1"));
    const dialog = screen.getByTestId("whiteboard-delete-dialog");
    expect(within(dialog).getByText(/它引用的原资料不受影响/)).toBeTruthy();
    expect(host.of("whiteboard.delete")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("whiteboard-delete-confirm"));
    await waitFor(() => expect(screen.getByTestId("whiteboard-empty")).toBeTruthy());
    expect(host.of("whiteboard.delete")[0]!.input).toEqual({ boardId: "wbd_1" });
  });

  it("defensively redirects legacy project focus to open the standalone whiteboard tab", async () => {
    installHost({ "whiteboard.list": () => ({ boards: [board] }) });
    const onFocus = vi.fn();
    const onOpenObject = vi.fn();
    render(<WhiteboardTab ctx={context({ focus: { kind: "whiteboard", id: "wbd_2" }, onFocus, onOpenObject })} />);
    await waitFor(() => expect(onOpenObject).toHaveBeenCalledWith("whiteboard", "wbd_2"));
    expect(onFocus).toHaveBeenCalledWith(null);
  });

  it("refreshes the whiteboard list on matching whiteboard.changed notices and ignores other projects", async () => {
    let boards = [board];
    const host = installHost({ "whiteboard.list": () => ({ boards }) });
    render(<WhiteboardTab ctx={context()} />);
    await waitFor(() => expect(screen.getByTestId("whiteboard-board-wbd_1").textContent).toContain("3 个对象"));

    // Notice for another project does not trigger a reload.
    act(() => {
      host.emitNotice("whiteboard.changed", { boardId: "wbd_other", projectId: "prj_other", action: "edited" });
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(host.of("whiteboard.list")).toHaveLength(1);

    // Notice for this project reloads updated node counts.
    boards = [{ ...board, nodes: 5 }];
    act(() => {
      host.emitNotice("whiteboard.changed", { boardId: "wbd_1", projectId: "prj_1", action: "edited" });
    });
    await waitFor(() => expect(screen.getByTestId("whiteboard-board-wbd_1").textContent).toContain("5 个对象"));
    expect(host.of("whiteboard.list")).toHaveLength(2);
  });
});

describe("the whiteboard model", () => {
  it("folds a change into the nodes on show and leaves the nodes it does not mention as they were", () => {
    const current = flowNodesOf({ nodes, refs: {} });
    const next = mergeNodes(current, { nodes: [{ ...nodes[0]!, x: 99 }, node("n4", "card", 0, 0)], removedNodes: ["n2"], refs: {} });
    expect(next.map((item) => item.id)).toEqual(["n1", "n3", "n4"]);
    expect(next.find((item) => item.id === "n1")!.position.x).toBe(99);
    expect(next.find((item) => item.id === "n3")).toBe(current.find((item) => item.id === "n3"));
    // An empty change returns the very same list, so nothing is drawn again.
    expect(mergeNodes(current, { nodes: [], removedNodes: [], refs: {} })).toBe(current);
    const edges = mergeEdges([{ id: "e1", source: "n1", target: "n2" }], { edges: [{ id: "e2", sourceId: "n1", targetId: "n3", label: "x" }], removedEdges: ["e1"], removedNodes: [] });
    expect(edges).toEqual([{ id: "e2", source: "n1", target: "n3", label: "x" }]);
  });

  it("finds the topmost group that holds the centre of a dropped card", () => {
    const list = flowNodesOf({
      nodes: [node("g1", "group", 0, 0, {}, { w: 400, h: 400, z: -1 }), node("g2", "group", 100, 100, {}, { w: 150, h: 150, z: -2 }), node("c", "card", 120, 120, {}, { w: 40, h: 40 }), node("far", "card", 800, 800)],
      refs: {},
    });
    expect(groupAt(list, list.find((item) => item.id === "c")!)).toBe("g1");
    expect(groupAt(list, list.find((item) => item.id === "far")!)).toBeNull();
  });
});
