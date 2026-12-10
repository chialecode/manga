import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Background, BackgroundVariant, ConnectionMode, Controls, ReactFlow, ReactFlowProvider, useEdgesState, useNodesState, useReactFlow, type Connection, type FitViewOptions, type OnSelectionChangeParams } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical, ArrowDownToLine, ArrowUpToLine, BoxSelect, Group, Hand, Grid3x3, Link2, Redo2, StickyNote, Trash2, Type, Undo2, Ungroup } from "lucide-react";
import type { WhiteboardActionInput } from "@manga/contracts/canvas";
import { attempt } from "../../../lib/api.ts";
import {
  creativeRefKey,
  registerWhiteboardBridge,
  type WhiteboardBridgeAddResult,
  type WhiteboardBridgeRefItem,
} from "../../../lib/creative-tab-bridge.ts";
import { isImeEvent } from "../../../lib/ime.ts";
import { useAsyncGuard } from "../../../hooks/use-async-guard.ts";
import { CreativeObjectMissing, CreativeObjectShell, ProjectObjectList, type DocKind } from "./doc-list.tsx";
import { useCanvasOpQueue } from "./use-canvas-op-queue.ts";
import { useCanvasFocusRestore, useCanvasShortcuts } from "./use-canvas-shortcuts.ts";
import type { ProjectTabContext } from "../project-page.tsx";
import { BoardContext, WHITEBOARD_NODE_TYPES, type BoardActions, type OpenTarget } from "./whiteboard-nodes.tsx";
import { RefPicker, type PickedRef } from "./ref-picker.tsx";
import {
  CARD_COLORS, NO_OPS, flowNodesOf, groupAt, mergeEdges, mergeNodes, opLabelKey, round, toFlowEdge,
  type FlowEdge, type FlowNode, type WbDelta, type WbDoc, type WbOps,
} from "./whiteboard-model.ts";

type BoardSummary = { id: string; title: string; nodes: number; edges: number; updatedAt: string };
type Action = WhiteboardActionInput;
type EditResult = WbDelta & { created: string[] };

const BOARD_KIND: DocKind<BoardSummary> = {
  prefix: "whiteboard", item: "board",
  commands: { list: "whiteboard.list", create: "whiteboard.create", rename: "whiteboard.rename", delete: "whiteboard.delete" },
  idField: "boardId", listField: "boards", createdField: "board",
  meta: (board, ctx) => ctx.t("whiteboard.counts", { nodes: board.nodes, edges: board.edges }),
  defaultTitle: (n, ctx) => ctx.t("whiteboard.defaultTitle", { n }),
  words: { list: "whiteboard.boards", empty: "whiteboard.empty", create: "whiteboard.new", rename: "whiteboard.rename", remove: "whiteboard.delete", confirm: "whiteboard.deleteConfirm", titleLabel: "whiteboard.titleLabel" },
};
// @xyflow/react v13 treats numeric fitView padding as pixels (flooring 0.2 to 0); use percentage strings.
const WHITEBOARD_FIT_VIEW: FitViewOptions = { padding: "10%" };

/** Context B (`ProjectHome`): the project's list of whiteboards; clicking or creating opens a standalone whiteboard tab (A-158). */
export function WhiteboardTab({ ctx }: { ctx: ProjectTabContext }) {
  return <ProjectObjectList ctx={ctx} kind={BOARD_KIND} />;
}

/** Context A (standalone tab): a single whiteboard rendered full-bleed with no embedded object-list sidebar (A-158). */
export function WhiteboardView({ ctx, boardId }: { ctx: ProjectTabContext; boardId?: string | null }) {
  return (
    <CreativeObjectShell
      ctx={ctx}
      kind={BOARD_KIND}
      objectId={boardId ?? ctx.objectId ?? null}
      render={(id) => (
        <ReactFlowProvider key={id}>
          <BoardView ctx={ctx} boardId={id} />
        </ReactFlowProvider>
      )}
    />
  );
}

function BoardView({ ctx, boardId }: { ctx: ProjectTabContext; boardId: string }) {
  const { t } = ctx;
  const flow = useReactFlow<FlowNode, FlowEdge>();
  const [doc, setDoc] = useState<WbDoc | null>(null);
  const [missing, setMissing] = useState(false);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>([]);
  const [ops, setOps] = useState<WbOps>(NO_OPS);
  const [selection, setSelection] = useState<{ nodes: string[]; edges: string[] }>({ nodes: [], edges: [] });
  const [mode, setMode] = useState<"select" | "pan">("select");
  const [editId, setEditId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const boardRef = useRef<HTMLDivElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const scheduleRefocus = useCanvasFocusRestore(wrapper, boardRef);
  const prevEditId = useRef<string | null>(null);
  const { enqueue, hasMore } = useCanvasOpQueue();
  const guard = useAsyncGuard();
  const nodesRef = useRef<FlowNode[]>([]);
  const localEditUntil = useRef(0);
  const draggingRef = useRef(false);
  const bridgeDisposerRef = useRef<(() => void) | null>(null);
  const refKeysCacheRef = useRef<{ sig: string; set: ReadonlySet<string> }>({ sig: "", set: new Set() });
  const viewportTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dragGroup = useRef<{ id: string; start: { x: number; y: number }; members: Map<string, { x: number; y: number }> } | null>(null);
  const cascade = useRef(0);
  const onError = useRef(ctx.onError);
  onError.current = ctx.onError;
  const onTitle = useRef(ctx.onTitle);
  onTitle.current = ctx.onTitle;
  nodesRef.current = nodes;

  const applyDelta = useCallback((delta: WbDelta) => {
    nodesRef.current = mergeNodes(nodesRef.current, delta);
    setNodes((current) => mergeNodes(current, delta));
    setEdges((current) => mergeEdges(current, { ...delta, removedNodes: delta.removedNodes }));
    setOps(delta.ops);
    if (delta.removedNodes.length) {
      setEditId((current) => (current && delta.removedNodes.includes(current) ? null : current));
    }
  }, [setNodes, setEdges]);

  const load = useCallback(async () => {
    const token = guard.next();
    const result = await attempt<WbDoc>("whiteboard.get", { boardId });
    if (!guard.isCurrent(token)) return;
    if (!result.ok) {
      if (result.error.code === "NOT_FOUND") { setMissing(true); return; }
      onError.current(result.error.message);
      return;
    }
    setMissing(false);
    setDoc(result.value);
    const nextNodes = flowNodesOf(result.value);
    nodesRef.current = nextNodes;
    setNodes(nextNodes);
    setEdges(result.value.edges.map(toFlowEdge));
    setOps(result.value.ops);
    onTitle.current?.(result.value.board.title);
  }, [boardId, setNodes, setEdges, guard]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => () => clearTimeout(viewportTimer.current), []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = window.manga?.onNotice?.((notice) => {
      if (notice.topic === "object.changed" && notice.payload.kind === "whiteboard" && notice.payload.id === boardId) {
        if (notice.payload.action === "renamed" && typeof notice.payload.title === "string") {
          const title = notice.payload.title;
          clearTimeout(timer);
          localEditUntil.current = Date.now() + 200;
          setDoc((current) => (current ? { ...current, board: { ...current.board, title } } : current));
          onTitle.current?.(title);
        } else if (notice.payload.action === "deleted") {
          clearTimeout(timer);
        }
        return;
      }
      if (notice.topic !== "whiteboard.changed" || notice.payload.boardId !== boardId) return;
      if (notice.payload.action === "renamed" || notice.payload.action === "deleted") return;
      if (Date.now() < localEditUntil.current || hasMore() || draggingRef.current) return;
      clearTimeout(timer);
      timer = setTimeout(() => { void load(); }, 80);
    });
    return () => {
      clearTimeout(timer);
      off?.();
    };
  }, [boardId, load, hasMore]);
  useEffect(() => {
    if (prevEditId.current !== null && editId === null) scheduleRefocus();
    prevEditId.current = editId;
  }, [editId, scheduleRefocus]);

  /** One edit at a time, in the order they were made, so a drag that ends right after a new card cannot overtake it. */
  const commit = useCallback((actions: Action[], label?: string): Promise<EditResult | null> => (
    enqueue(async () => {
      localEditUntil.current = Date.now() + 300;
      const result = await attempt<EditResult>("whiteboard.edit", { boardId, actions, ...(label ? { label } : {}) });
      localEditUntil.current = Date.now() + 300;
      if (!guard.isAlive()) return null;
      if (!result.ok) { onError.current(result.error.message); await load(); return null; }
      applyDelta(result.value);
      return result.value;
    })
  ), [boardId, applyDelta, load, enqueue, guard]);

  const step = useCallback(async (direction: "undo" | "redo") => {
    await enqueue(async () => {
      localEditUntil.current = Date.now() + 300;
      const result = await attempt<WbDelta>(`whiteboard.${direction}`, { boardId });
      localEditUntil.current = Date.now() + 300;
      if (!guard.isAlive()) return;
      if (!result.ok) { if (result.error.code !== "NOT_FOUND") onError.current(result.error.message); await load(); return; }
      applyDelta(result.value);
    });
    if (guard.isAlive()) scheduleRefocus();
  }, [boardId, applyDelta, load, enqueue, guard, scheduleRefocus]);

  const centerPoint = useCallback(() => {
    const rect = wrapper.current?.getBoundingClientRect();
    const point = flow.screenToFlowPosition({ x: (rect?.left ?? 0) + (rect?.width ?? 600) / 2, y: (rect?.top ?? 0) + (rect?.height ?? 400) / 2 });
    cascade.current = (cascade.current + 1) % 8;
    return { x: round(point.x - 120 + cascade.current * 24), y: round(point.y - 60 + cascade.current * 24) };
  }, [flow]);

  const addNode = useCallback(async (kind: "card" | "text", at?: { x: number; y: number }, data?: Record<string, unknown>) => {
    const point = at ?? centerPoint();
    const result = await commit([{ type: "addNode", kind, x: point.x, y: point.y, ...(data ? { data } : {}) }]);
    const id = result?.created[0];
    if (id) { setNodes((current) => current.map((node) => ({ ...node, selected: node.id === id }))); setEditId(id); }
  }, [commit, centerPoint, setNodes]);

  const addRef = useCallback(async (picked: PickedRef) => {
    setPicking(false);
    const point = centerPoint();
    const result = await commit([{ type: "addNode", kind: "ref", x: point.x, y: point.y, data: { refKind: picked.kind, targetId: picked.id, label: picked.label, ...(picked.mode === "snapshot" ? { mode: "snapshot" } : {}) } }], "addRef");
    const id = result?.created[0];
    if (id) setNodes((current) => current.map((node) => ({ ...node, selected: node.id === id })));
  }, [commit, centerPoint, setNodes]);

  const refKeys = useMemo<ReadonlySet<string>>(() => {
    const keys: string[] = [];
    for (const item of nodes) {
      if (item.data.node.kind !== "ref") continue;
      const refKind = typeof item.data.node.data.refKind === "string" ? item.data.node.data.refKind : "";
      const targetId = typeof item.data.node.data.targetId === "string" ? item.data.node.data.targetId : "";
      if (refKind && targetId) keys.push(creativeRefKey(refKind, targetId));
    }
    const unique = [...new Set(keys)].sort();
    const sig = unique.join("\0");
    if (sig === refKeysCacheRef.current.sig) return refKeysCacheRef.current.set;
    const next: ReadonlySet<string> = new Set(unique);
    refKeysCacheRef.current = { sig, set: next };
    return next;
  }, [nodes]);

  const addRefs = useCallback((items: readonly WhiteboardBridgeRefItem[]): Promise<WhiteboardBridgeAddResult> => {
    if (items.length === 0) return Promise.resolve({ added: 0, skipped: 0, createdNodeIds: [] });
    return enqueue(async () => {
      if (!guard.isAlive()) return { added: 0, skipped: 0, createdNodeIds: [], error: t("status.error") };
      const existing = new Set<string>();
      for (const item of nodesRef.current) {
        if (item.data.node.kind !== "ref") continue;
        const rk = typeof item.data.node.data.refKind === "string" ? item.data.node.data.refKind : "";
        const tid = typeof item.data.node.data.targetId === "string" ? item.data.node.data.targetId : "";
        if (rk && tid) existing.add(creativeRefKey(rk, tid));
      }
      const toAdd: WhiteboardBridgeRefItem[] = [];
      let skipped = 0;
      for (const item of items) {
        const key = creativeRefKey(item.kind, item.targetId);
        if (existing.has(key)) {
          skipped += 1;
          continue;
        }
        existing.add(key);
        toAdd.push(item);
      }
      if (toAdd.length === 0) {
        return { added: 0, skipped, createdNodeIds: [] };
      }
      const anchor = centerPoint();
      const cols = toAdd.length <= 3 ? toAdd.length : toAdd.length === 4 ? 2 : 3;
      const rows = Math.ceil(toAdd.length / cols);
      const cardW = 260;
      const cardH = 120;
      const gap = 24;
      const gridW = cols * cardW + (cols - 1) * gap;
      const gridH = rows * cardH + (rows - 1) * gap;
      const startX = anchor.x + cardW / 2 - gridW / 2;
      const startY = anchor.y + cardH / 2 - gridH / 2;
      const batchActions: Action[] = toAdd.map((item, index) => {
        const col = index % cols;
        const row = Math.floor(index / cols);
        return {
          type: "addNode",
          kind: "ref",
          x: round(startX + col * (cardW + gap)),
          y: round(startY + row * (cardH + gap)),
          data: {
            refKind: item.kind,
            targetId: item.targetId,
            label: (item.label || t("embed.untitled")).slice(0, 200),
            ...(item.mode === "snapshot" ? { mode: "snapshot" } : {}),
          },
        };
      });
      localEditUntil.current = Date.now() + 300;
      const result = await attempt<EditResult>("whiteboard.edit", { boardId, label: "addRef", actions: batchActions });
      localEditUntil.current = Date.now() + 300;
      if (!guard.isAlive()) return { added: 0, skipped, createdNodeIds: [] };
      if (!result.ok) {
        await load();
        return { added: 0, skipped, createdNodeIds: [], error: result.error.message };
      }
      const createdIds = result.value.created;
      const createdSet = new Set(createdIds);
      const merged = mergeNodes(nodesRef.current, result.value).map((item) => ({ ...item, selected: createdSet.has(item.id) }));
      nodesRef.current = merged;
      setNodes((current) => mergeNodes(current, result.value).map((item) => ({ ...item, selected: createdSet.has(item.id) })));
      setEdges((current) => mergeEdges(current, { ...result.value, removedNodes: result.value.removedNodes }));
      setOps(result.value.ops);
      if (createdIds.length) {
        setSelection({ nodes: createdIds, edges: [] });
      }
      return { added: toAdd.length, skipped, createdNodeIds: createdIds };
    });
  }, [boardId, centerPoint, enqueue, guard, load, setEdges, setNodes, t]);

  useEffect(() => () => {
    bridgeDisposerRef.current?.();
    bridgeDisposerRef.current = null;
  }, [boardId]);

  useEffect(() => {
    if (!doc || doc.board.id !== boardId || missing) {
      bridgeDisposerRef.current?.();
      bridgeDisposerRef.current = null;
      return;
    }
    bridgeDisposerRef.current = registerWhiteboardBridge({
      boardId,
      title: doc.board.title,
      refKeys,
      addRefs,
    });
  }, [boardId, doc, missing, refKeys, addRefs]);

  const actions = useMemo<BoardActions>(() => ({
    t, editId, edit: setEditId,
    update: (id, data) => { void commit([{ type: "updateNode", id, data }]); },
    resize: (id, rect) => { void commit([{ type: "resizeNode", id, w: Math.max(16, round(rect.width)), h: Math.max(16, round(rect.height)), x: round(rect.x), y: round(rect.y) }]); },
    open: (target: OpenTarget) => ctx.onOpenMaterial({ kind: target.kind as never, targetId: target.targetId, label: target.label, ...(target.opens ? { opens: target.opens } : {}) }),
  }), [t, editId, commit, ctx]);

  // ---- dragging, connecting, deleting ----

  const onNodeDragStart = useCallback((_: unknown, node: FlowNode) => {
    draggingRef.current = true;
    if (node.type !== "group") { dragGroup.current = null; return; }
    const members = new Map<string, { x: number; y: number }>();
    for (const other of nodesRef.current) if (other.data.node.parentId === node.id) members.set(other.id, { ...other.position });
    dragGroup.current = { id: node.id, start: { ...node.position }, members };
  }, []);

  const onNodeDrag = useCallback((_: unknown, node: FlowNode) => {
    const drag = dragGroup.current;
    if (!drag || drag.id !== node.id || !drag.members.size) return;
    const dx = node.position.x - drag.start.x;
    const dy = node.position.y - drag.start.y;
    setNodes((current) => current.map((other) => { const from = drag.members.get(other.id); return from ? { ...other, position: { x: from.x + dx, y: from.y + dy } } : other; }));
  }, [setNodes]);

  const onNodeDragStop = useCallback((_: unknown, node: FlowNode, dragged: FlowNode[]) => {
    draggingRef.current = false;
    dragGroup.current = null;
    const moved = dragged.length ? dragged : [node];
    const steps: Action[] = [{ type: "moveNodes", moves: moved.map((item) => ({ id: item.id, x: round(item.position.x), y: round(item.position.y) })) }];
    // A card dropped into a group joins it; one taken out of every group leaves it.
    const movedIds = new Set(moved.map((item) => item.id));
    for (const item of moved) {
      if (item.type === "group") continue;
      const target = groupAt(nodesRef.current.map((other) => (movedIds.has(other.id) ? moved.find((m) => m.id === other.id) ?? other : other)), item);
      const current = item.data.node.parentId;
      if (target !== current) steps.push({ type: "setGroup", ids: [item.id], groupId: target });
    }
    void commit(steps, "moveNodes");
  }, [commit]);

  const onConnect = useCallback((connection: Connection) => {
    if (!connection.source || !connection.target || connection.source === connection.target) return;
    void commit([{ type: "addEdge", sourceId: connection.source, targetId: connection.target }]);
  }, [commit]);

  const onDelete = useCallback(({ nodes: removedNodes, edges: removedEdges }: { nodes: FlowNode[]; edges: FlowEdge[] }) => {
    const gone = new Set(removedNodes.map((node) => node.id));
    const steps: Action[] = [];
    if (removedNodes.length) steps.push({ type: "deleteNodes", ids: removedNodes.map((node) => node.id) });
    const own = removedEdges.filter((edge) => !gone.has(edge.source) && !gone.has(edge.target)).map((edge) => edge.id);
    if (own.length) steps.push({ type: "deleteEdges", ids: own });
    if (steps.length) void commit(steps).then(() => { if (guard.isAlive()) scheduleRefocus(); });
  }, [commit, guard, scheduleRefocus]);

  const onMoveEnd = useCallback((_: unknown, viewport: { x: number; y: number; zoom: number }) => {
    clearTimeout(viewportTimer.current);
    viewportTimer.current = setTimeout(() => { void attempt("whiteboard.setViewport", { boardId, viewport: { x: round(viewport.x), y: round(viewport.y), zoom: round(viewport.zoom) } }); }, 400);
  }, [boardId]);

  const onSelectionChange = useCallback((params: OnSelectionChangeParams) => {
    setSelection((current) => {
      const ids = params.nodes.map((node) => node.id);
      const edgeIds = params.edges.map((edge) => edge.id);
      return current.nodes.join() === ids.join() && current.edges.join() === edgeIds.join() ? current : { nodes: ids, edges: edgeIds };
    });
  }, []);

  const onDoubleClick = useCallback((event: React.MouseEvent) => {
    const target = event.target as HTMLElement;
    if (!target.classList.contains("react-flow__pane")) return;
    const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    void addNode("card", { x: round(point.x - 120), y: round(point.y - 30) });
  }, [flow, addNode]);

  // ---- the selection's toolbar ----

  const selectedNodes = useMemo(() => nodes.filter((node) => selection.nodes.includes(node.id)), [nodes, selection.nodes]);
  const pickable = selectedNodes.filter((node) => node.type !== "group");
  const groups = selectedNodes.filter((node) => node.type === "group");
  const colorTargets = selectedNodes.filter((node) => node.type === "card" || node.type === "group");
  const singleEdge = selection.edges.length === 1 && !selection.nodes.length ? edges.find((edge) => edge.id === selection.edges[0]) : undefined;

  function groupSelected() {
    if (pickable.length) void commit([{ type: "group", ids: pickable.map((node) => node.id) }]);
  }

  useCanvasShortcuts({
    enabled: Boolean(doc),
    wrapperRef: wrapper,
    editing: editId !== null,
    canUndo: ops.canUndo,
    canRedo: ops.canRedo,
    onUndo: () => { void step("undo"); },
    onRedo: () => { void step("redo"); },
    onGroup: groupSelected,
  });
  const arrange = (action: Action) => { void commit([action]); };
  const ids = selection.nodes;
  const opLabel = (label: string | null) => (label ? t(opLabelKey(label) as never) : "");

  if (missing) return <CreativeObjectMissing ctx={ctx} prefix="whiteboard" />;
  if (!doc) return <div className="wb-canvas" aria-busy="true" />;
  const many = nodes.length > 150;
  const selectMode = mode === "select";

  return (
    <BoardContext.Provider value={actions}>
      <div className="wb-board" ref={boardRef} data-testid="whiteboard-board" data-board={boardId} data-nodes={nodes.length}>
        <div className="wb-toolbar" role="toolbar" aria-label={t("whiteboard.toolbar")} data-testid="whiteboard-toolbar">
          <span className="wb-tool-group">
            <button type="button" data-testid="whiteboard-add-card" onClick={() => void addNode("card")} title={t("whiteboard.addCard")}><StickyNote size={15} aria-hidden="true" /> {t("whiteboard.addCard")}</button>
            <button type="button" data-testid="whiteboard-add-text" onClick={() => void addNode("text")} title={t("whiteboard.addText")}><Type size={15} aria-hidden="true" /> {t("whiteboard.addText")}</button>
            <button type="button" data-testid="whiteboard-add-ref" onClick={() => setPicking(true)} title={t("whiteboard.addRef")}><Link2 size={15} aria-hidden="true" /> {t("whiteboard.addRef")}</button>
          </span>
          <span className="wb-tool-group">
            <button type="button" aria-pressed={selectMode} data-testid="whiteboard-mode-select" onClick={() => setMode("select")} title={t("whiteboard.mode.select")}><BoxSelect size={15} aria-hidden="true" /><span className="sr-only">{t("whiteboard.mode.select")}</span></button>
            <button type="button" aria-pressed={!selectMode} data-testid="whiteboard-mode-pan" onClick={() => setMode("pan")} title={t("whiteboard.mode.pan")}><Hand size={15} aria-hidden="true" /><span className="sr-only">{t("whiteboard.mode.pan")}</span></button>
          </span>
          <span className="wb-tool-group">
            <button type="button" data-testid="whiteboard-undo" disabled={!ops.canUndo} onClick={() => void step("undo")} title={ops.undoLabel ? t("whiteboard.undoLabel", { label: opLabel(ops.undoLabel) }) : t("whiteboard.nothingToUndo")} aria-label={t("whiteboard.undo")}><Undo2 size={15} aria-hidden="true" /></button>
            <button type="button" data-testid="whiteboard-redo" disabled={!ops.canRedo} onClick={() => void step("redo")} title={ops.redoLabel ? t("whiteboard.redoLabel", { label: opLabel(ops.redoLabel) }) : t("whiteboard.redo")} aria-label={t("whiteboard.redo")}><Redo2 size={15} aria-hidden="true" /></button>
          </span>
          <span className="wb-tool-group" aria-label={t("whiteboard.align")}>
            {([["left", AlignStartVertical], ["hcenter", AlignCenterVertical], ["right", AlignEndVertical], ["top", AlignStartHorizontal], ["vcenter", AlignCenterHorizontal], ["bottom", AlignEndHorizontal]] as const).map(([alignMode, Icon]) => (
              <button key={alignMode} type="button" data-testid={`whiteboard-align-${alignMode}`} disabled={ids.length < 2} title={t(`whiteboard.align.${alignMode}` as never)} aria-label={t(`whiteboard.align.${alignMode}` as never)} onClick={() => arrange({ type: "align", ids, mode: alignMode })}><Icon size={15} aria-hidden="true" /></button>
            ))}
            <button type="button" data-testid="whiteboard-distribute-h" disabled={ids.length < 3} title={t("whiteboard.distribute.h")} onClick={() => arrange({ type: "distribute", ids, axis: "h" })}>⇔</button>
            <button type="button" data-testid="whiteboard-distribute-v" disabled={ids.length < 3} title={t("whiteboard.distribute.v")} onClick={() => arrange({ type: "distribute", ids, axis: "v" })}>⇕</button>
            <button type="button" data-testid="whiteboard-arrange" disabled={ids.length < 2} title={t("whiteboard.arrange")} aria-label={t("whiteboard.arrange")} onClick={() => arrange({ type: "arrange", ids })}><Grid3x3 size={15} aria-hidden="true" /></button>
          </span>
          <span className="wb-tool-group">
            <button type="button" data-testid="whiteboard-group" disabled={!pickable.length} onClick={groupSelected} title={t("whiteboard.group")}><Group size={15} aria-hidden="true" /> {t("whiteboard.group")}</button>
            <button type="button" data-testid="whiteboard-ungroup" disabled={!groups.length} onClick={() => { void commit(groups.map((node) => ({ type: "ungroup" as const, id: node.id }))); }} title={t("whiteboard.ungroup")}><Ungroup size={15} aria-hidden="true" /> {t("whiteboard.ungroup")}</button>
            <button type="button" data-testid="whiteboard-front" disabled={!ids.length} onClick={() => arrange({ type: "order", ids, to: "front" })} title={t("whiteboard.front")} aria-label={t("whiteboard.front")}><ArrowUpToLine size={15} aria-hidden="true" /></button>
            <button type="button" data-testid="whiteboard-back" disabled={!ids.length} onClick={() => arrange({ type: "order", ids, to: "back" })} title={t("whiteboard.back")} aria-label={t("whiteboard.back")}><ArrowDownToLine size={15} aria-hidden="true" /></button>
            <button type="button" data-testid="whiteboard-delete-selection" disabled={!ids.length && !selection.edges.length} onClick={() => onDelete({ nodes: selectedNodes, edges: edges.filter((edge) => selection.edges.includes(edge.id)) })} title={t("whiteboard.delete.selection")} aria-label={t("whiteboard.delete.selection")}><Trash2 size={15} aria-hidden="true" /></button>
          </span>
          {colorTargets.length ? (
            <span className="wb-tool-group" role="group" aria-label={t("whiteboard.color")}>
              {CARD_COLORS.map((color) => (
                <button key={color} type="button" className={`wb-swatch wb-color-${color}`} data-testid={`whiteboard-color-${color}`} title={t(`whiteboard.color.${color}` as never)} aria-label={t(`whiteboard.color.${color}` as never)}
                  onClick={() => { void commit(colorTargets.map((node) => ({ type: "updateNode" as const, id: node.id, data: { color: color === "none" ? null : color } }))); }} />
              ))}
            </span>
          ) : null}
          {singleEdge ? (
            <label className="wb-tool-group wb-edge-label">
              <span className="sr-only">{t("whiteboard.edgeLabel")}</span>
              <input data-testid="whiteboard-edge-label" key={singleEdge.id} defaultValue={typeof singleEdge.label === "string" ? singleEdge.label : ""} placeholder={t("whiteboard.edgeLabel")} maxLength={200}
                onBlur={(event) => { if (event.target.value !== (typeof singleEdge.label === "string" ? singleEdge.label : "")) void commit([{ type: "updateEdge", id: singleEdge.id, label: event.target.value }]); }}
                onKeyDown={(event) => { if (isImeEvent(event)) return; if (event.key === "Enter") event.currentTarget.blur(); }} />
            </label>
          ) : null}
          <span className="wb-status detail-muted" data-testid="whiteboard-status" aria-live="polite">{ids.length ? t("whiteboard.selected", { count: ids.length }) : t("whiteboard.counts", { nodes: nodes.length, edges: edges.length })}</span>
        </div>
        <div className="wb-canvas" ref={wrapper} tabIndex={-1} data-testid="whiteboard-canvas" data-mode={mode} onDoubleClick={onDoubleClick}>
          <ReactFlow<FlowNode, FlowEdge>
            nodes={nodes} edges={edges} nodeTypes={WHITEBOARD_NODE_TYPES}
            onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
            onNodeDragStart={onNodeDragStart} onNodeDrag={onNodeDrag} onNodeDragStop={onNodeDragStop}
            onConnect={onConnect} onDelete={onDelete} onMoveEnd={onMoveEnd} onSelectionChange={onSelectionChange}
            onPaneClick={() => { wrapper.current?.focus({ preventScroll: true }); }}
            defaultViewport={doc.board.viewport} minZoom={0.1} maxZoom={4}
            selectionOnDrag={selectMode} panOnDrag={selectMode ? [1, 2] : true} panActivationKeyCode="Space" multiSelectionKeyCode={["Shift", "Meta", "Control"]}
            deleteKeyCode={["Delete", "Backspace"]} zoomOnDoubleClick={false} connectionMode={ConnectionMode.Loose}
            onlyRenderVisibleElements={many} nodesConnectable elevateNodesOnSelect={false} proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={24} size={1.4} />
            <Controls showInteractive={false} position="bottom-right" fitViewOptions={WHITEBOARD_FIT_VIEW} />
          </ReactFlow>
          {!nodes.length ? <p className="wb-hint detail-muted" data-testid="whiteboard-hint">{t("whiteboard.hint")}</p> : null}
        </div>
        {picking ? <RefPicker t={t} projectId={ctx.detail.project.id} excludeId={boardId} onPick={(picked) => void addRef(picked)} onClose={() => setPicking(false)} /> : null}
      </div>
    </BoardContext.Provider>
  );
}
