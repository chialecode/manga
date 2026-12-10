import { useSyncExternalStore } from "react";

/** Maximum number of references a single mind map node can hold (matches backend `MAX_REFS`). */
export const MINDMAP_MAX_REFS_PER_NODE = 20;

/** Record kinds that the contextual right dock can insert directly into creative tabs. */
export type CreativeInsertRecordKind = "note" | "screenshot" | "recording" | "clip";

/** Canonical deduplication key (`${kind}:${targetId}`) shared by whiteboard, mind map, and dock. */
export function creativeRefKey(kind: string, targetId: string): string {
  return `${kind}:${targetId}`;
}

// ---- Whiteboard bridge ----

export type WhiteboardBridgeRefItem = {
  kind: CreativeInsertRecordKind;
  targetId: string;
  label: string;
  mode?: "live" | "snapshot";
};

export type WhiteboardBridgeAddResult = {
  added: number;
  skipped: number;
  createdNodeIds: string[];
  error?: string;
};

export type WhiteboardTabBridge = {
  boardId: string;
  title: string;
  /** Existing reference keys (`creativeRefKey(refKind, targetId)`) currently placed on this board. */
  refKeys: ReadonlySet<string>;
  /**
   * Adds one or more reference cards at the live viewport center (grid-arranged for batches),
   * deduplicating against existing refs in a single undoable edit queued through the board's op queue.
   */
  addRefs: (items: readonly WhiteboardBridgeRefItem[]) => Promise<WhiteboardBridgeAddResult>;
};

// ---- Mind map bridge ----

export type MindmapBridgeNodeOption = {
  id: string;
  text: string;
  depth: number;
  refCount: number;
};

export type MindmapBridgeRefItem = {
  kind: CreativeInsertRecordKind;
  targetId: string;
  label: string;
};

export type MindmapBridgeAddResult = {
  added: number;
  skipped: number;
  nodeId: string | null;
  nodeText: string;
  limitReached?: boolean;
  error?: string;
};

export type MindmapTabBridge = {
  mapId: string;
  title: string;
  /** Currently selected node id on the mounted mind map tab (defaults to root on load). */
  selectedNodeId: string | null;
  selectedNodeText: string;
  /** Existing reference keys (`creativeRefKey(kind, targetId)`) attached to `selectedNodeId`. */
  selectedNodeRefKeys: ReadonlySet<string>;
  selectedNodeRefCount: number;
  maxRefsPerNode: number;
  /** Optional flattened outline so quick node switchers can select a target node directly. */
  nodes?: readonly MindmapBridgeNodeOption[];
  /** Optional callback to change the selected topic in the mounted mind map tab. */
  selectNode?: (nodeId: string) => void;
  /**
   * Attaches one or more references directly to `nodeId` (or the live selected node when omitted)
   * in a single undoable edit, enforcing deduplication and `maxRefsPerNode`.
   */
  addRefs: (items: readonly MindmapBridgeRefItem[], nodeId?: string) => Promise<MindmapBridgeAddResult>;
};

// ---- Draft bridge ----

export type DraftBridgeInsertResult = {
  ok: boolean;
  /** Whether text was inserted at the tracked cursor/selection or appended to the end of the draft. */
  placement: "cursor" | "end";
  error?: string;
};

export type DraftTabBridge = {
  draftId: string;
  title: string;
  /** True when the live TipTap editor is mounted, not deleted, and not in conflict state. */
  ready: boolean;
  /**
   * Inserts plain/Markdown multi-paragraph text into the live DraftEditor at the last tracked cursor
   * position (or appends with a blank-line separator when unfocused), preserving Ctrl+Z undo and
   * flowing through DraftPane's debounced autosave without revision conflicts.
   */
  insertText: (markdown: string) => DraftBridgeInsertResult | Promise<DraftBridgeInsertResult>;
};

// ---- External store implementation ----

type Listener = () => void;

function createKeyedBridgeStore<T>() {
  const entries = new Map<string, T>();
  const listeners = new Set<Listener>();

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const subscribe = (listener: Listener): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const register = (id: string, bridge: T): (() => void) => {
    entries.set(id, bridge);
    notify();
    return () => {
      if (entries.get(id) === bridge) {
        entries.delete(id);
        notify();
      }
    };
  };

  const get = (id: string | null | undefined): T | null => (id ? (entries.get(id) ?? null) : null);

  const reset = (): void => {
    if (entries.size === 0) return;
    entries.clear();
    notify();
  };

  return { subscribe, register, get, reset };
}

const whiteboardStore = createKeyedBridgeStore<WhiteboardTabBridge>();
const mindmapStore = createKeyedBridgeStore<MindmapTabBridge>();
const draftStore = createKeyedBridgeStore<DraftTabBridge>();

/** Registers a mounted Whiteboard tab bridge and returns an ownership-checked cleanup disposer. */
export function registerWhiteboardBridge(bridge: WhiteboardTabBridge): () => void {
  return whiteboardStore.register(bridge.boardId, bridge);
}

/** Registers a mounted Mindmap tab bridge and returns an ownership-checked cleanup disposer. */
export function registerMindmapBridge(bridge: MindmapTabBridge): () => void {
  return mindmapStore.register(bridge.mapId, bridge);
}

/** Registers a mounted Draft tab bridge and returns an ownership-checked cleanup disposer. */
export function registerDraftBridge(bridge: DraftTabBridge): () => void {
  return draftStore.register(bridge.draftId, bridge);
}

/** Synchronously reads the mounted Whiteboard bridge for `boardId`, or null when unmounted. */
export function getWhiteboardBridge(boardId: string | null | undefined): WhiteboardTabBridge | null {
  return whiteboardStore.get(boardId);
}

/** Synchronously reads the mounted Mindmap bridge for `mapId`, or null when unmounted. */
export function getMindmapBridge(mapId: string | null | undefined): MindmapTabBridge | null {
  return mindmapStore.get(mapId);
}

/** Synchronously reads the mounted Draft bridge for `draftId`, or null when unmounted. */
export function getDraftBridge(draftId: string | null | undefined): DraftTabBridge | null {
  return draftStore.get(draftId);
}

/** Subscribes to the live Whiteboard bridge for `boardId`. */
export function useWhiteboardBridge(boardId: string | null | undefined): WhiteboardTabBridge | null {
  const getSnapshot = () => whiteboardStore.get(boardId);
  return useSyncExternalStore(whiteboardStore.subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to the live Mindmap bridge for `mapId`. */
export function useMindmapBridge(mapId: string | null | undefined): MindmapTabBridge | null {
  const getSnapshot = () => mindmapStore.get(mapId);
  return useSyncExternalStore(mindmapStore.subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to the live Draft bridge for `draftId`. */
export function useDraftBridge(draftId: string | null | undefined): DraftTabBridge | null {
  const getSnapshot = () => draftStore.get(draftId);
  return useSyncExternalStore(draftStore.subscribe, getSnapshot, getSnapshot);
}

/** Clears all registered creative tab bridges (intended for unit test isolation). */
export function resetCreativeTabBridge(): void {
  whiteboardStore.reset();
  mindmapStore.reset();
  draftStore.reset();
}
