import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Link2, Plus } from "lucide-react";
import type { Translator } from "@manga/i18n";
import { asArray, attempt } from "../lib/api.ts";
import { isImeEvent } from "../lib/ime.ts";
import { Modal } from "./modal.tsx";

type T = Translator["t"];

type ProjectOption = { id: string; name: string };
type MapOption = { id: string; title: string; nodes?: number };
type RawMapNode = {
  id: string;
  parentId: string | null;
  sortKey: string;
  text: string;
  refs?: Array<{ kind: string; targetId: string }>;
};
type FlatMapNode = {
  id: string;
  text: string;
  depth: number;
  refs: Array<{ kind: string; targetId: string }>;
};

export type MindmapInsertItem = {
  kind: "note" | "screenshot" | "recording" | "clip";
  id: string;
  title: string;
};

function flattenMindmapNodes(nodes: readonly RawMapNode[]): FlatMapNode[] {
  const byParent = new Map<string | null, RawMapNode[]>();
  for (const node of nodes) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : 1));
  }
  const out: FlatMapNode[] = [];
  const visited = new Set<string>();
  const walk = (node: RawMapNode, depth: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    out.push({
      id: node.id,
      text: node.text,
      depth,
      refs: Array.isArray(node.refs) ? node.refs : [],
    });
    for (const child of byParent.get(node.id) ?? []) {
      walk(child, depth + 1);
    }
  };
  for (const root of byParent.get(null) ?? []) {
    walk(root, 0);
  }
  for (const node of nodes) {
    if (!visited.has(node.id)) walk(node, 0);
  }
  return out;
}

/**
 * Picks a project, a mind map (with inline create), and a target node, then attaches one or more
 * notes, screenshots, recordings, or clips as node references in a single undoable `mindmap.edit` call (A-154, #194).
 */
export function AddToMindmapDialog(props: {
  t: T;
  items: readonly MindmapInsertItem[];
  /** Current workspace contextId: selects this project by default when active. */
  contextId?: string | null;
  /** Optional map id to pre-select when opening from a contextual mind map tab. */
  initialMapId?: string | null;
  /** Optional node id to pre-select within the target map. */
  initialNodeId?: string | null;
  /** `inline` draws it in place inside `shot-popout`, with a back button instead of a modal overlay. */
  frame?: "modal" | "inline";
  /** Signals an enclosing `PopoutWindow` to yield `Escape` while an inline sub-input is open. */
  onHoldEscapeChange?: (hold: boolean) => void;
  onDone: (message: string) => void;
  onError: (message: string) => void;
  onClose: () => void;
}) {
  const { t, items, contextId, initialMapId, initialNodeId, onHoldEscapeChange } = props;
  const [projects, setProjects] = useState<ProjectOption[] | null>(null);
  const [projectId, setProjectId] = useState("");
  const [maps, setMaps] = useState<MapOption[] | null>(null);
  const [mapId, setMapId] = useState("");
  const [nodes, setNodes] = useState<FlatMapNode[] | null>(null);
  const [nodeId, setNodeId] = useState("");
  const [creating, setCreating] = useState(false);
  const [newMapTitle, setNewMapTitle] = useState("");
  const [composing, setComposing] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const pendingInitialMapId = useRef<string | null>(initialMapId ?? null);
  const pendingInitialNodeId = useRef<string | null>(initialNodeId ?? null);
  const onHoldEscapeChangeRef = useRef(onHoldEscapeChange);
  onHoldEscapeChangeRef.current = onHoldEscapeChange;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onHoldEscapeChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    onHoldEscapeChangeRef.current?.(creating);
  }, [creating]);

  // Load active projects once; prefer the current workspace project context if active.
  useEffect(() => {
    let live = true;
    void attempt<{ projects?: ProjectOption[] }>("project.list", { status: "active" }).then((res) => {
      if (!live) return;
      const list = res.ok ? asArray<ProjectOption>(res.value.projects) : [];
      setProjects(list);
      const preferred = contextId && list.some((project) => project.id === contextId) ? contextId : (list[0]?.id ?? "");
      setProjectId(preferred);
    });
    return () => { live = false; };
  }, [contextId]);

  // Load mind maps whenever the chosen project changes.
  useEffect(() => {
    if (!projectId) {
      setMaps([]);
      setMapId("");
      setNodes([]);
      setNodeId("");
      return;
    }
    let live = true;
    setMaps(null);
    setNodes(null);
    void attempt<{ maps?: MapOption[] }>("mindmap.list", { projectId }).then((res) => {
      if (!live) return;
      const list = res.ok ? asArray<MapOption>(res.value.maps) : [];
      setMaps(list);
      const preferredMap = pendingInitialMapId.current;
      if (preferredMap && list.some((map) => map.id === preferredMap)) {
        pendingInitialMapId.current = null;
        setMapId(preferredMap);
      } else {
        setMapId((current) => (current && list.some((map) => map.id === current) ? current : (list[0]?.id ?? "")));
      }
    });
    return () => { live = false; };
  }, [projectId]);

  // Load nodes whenever the chosen mind map changes.
  useEffect(() => {
    if (!mapId) {
      setNodes([]);
      setNodeId("");
      return;
    }
    let live = true;
    setNodes(null);
    void attempt<{ nodes?: RawMapNode[] }>("mindmap.get", { mapId }).then((res) => {
      if (!live) return;
      const flat = res.ok ? flattenMindmapNodes(asArray<RawMapNode>(res.value.nodes)) : [];
      setNodes(flat);
      const preferredNode = pendingInitialNodeId.current;
      const matchesInitialMap = !initialMapId || mapId === initialMapId;
      if (preferredNode && matchesInitialMap && flat.some((node) => node.id === preferredNode)) {
        pendingInitialNodeId.current = null;
        setNodeId(preferredNode);
      } else {
        setNodeId(flat[0]?.id ?? "");
      }
    });
    return () => { live = false; };
  }, [mapId, initialMapId]);

  const dedupedItems = useMemo(() => {
    const seen = new Set<string>();
    const out: MindmapInsertItem[] = [];
    for (const item of items) {
      const key = `${item.kind}:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }, [items]);

  async function createMap() {
    const title = newMapTitle.trim();
    if (!title || !projectId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const created = await attempt<{ map?: MapOption }>("mindmap.create", { projectId, title });
      if (!mounted.current) return;
      if (!created.ok || !created.value.map) {
        props.onError(created.ok ? t("mindmap.insert.noMaps") : created.error.message);
        return;
      }
      const nextMap = created.value.map;
      pendingInitialMapId.current = null;
      pendingInitialNodeId.current = null;
      setMaps((prev) => [nextMap, ...(prev ?? []).filter((item) => item.id !== nextMap.id)]);
      setMapId(nextMap.id);
      setNewMapTitle("");
      setCreating(false);
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function confirm() {
    if (!mapId || !nodeId || dedupedItems.length === 0 || busyRef.current) return;
    const chosenNode = (nodes ?? []).find((node) => node.id === nodeId);
    const chosenMap = (maps ?? []).find((map) => map.id === mapId);
    if (!chosenNode) return;

    const existingKeys = new Set(chosenNode.refs.map((ref) => `${ref.kind}:${ref.targetId}`));
    const toAdd = dedupedItems.filter((item) => !existingKeys.has(`${item.kind}:${item.id}`));
    const skipped = dedupedItems.length - toAdd.length;
    if (toAdd.length === 0) {
      props.onDone(t("mindmap.insert.alreadyExists"));
      return;
    }

    busyRef.current = true;
    setBusy(true);
    try {
      const edited = await attempt("mindmap.edit", {
        mapId,
        label: "addRef",
        actions: toAdd.map((item) => ({
          type: "addRef" as const,
          nodeId,
          kind: item.kind,
          targetId: item.id,
          label: (item.title || t("embed.untitled")).slice(0, 200),
        })),
      });
      if (!mounted.current) return;
      if (!edited.ok) {
        props.onError(edited.error.message);
        return;
      }
      const mapTitle = chosenMap?.title || t("embed.untitled");
      const nodeText = chosenNode.text || t("embed.untitled");
      props.onDone(
        skipped > 0
          ? t("mindmap.insert.doneSkipped", { added: toAdd.length, skipped, map: mapTitle, node: nodeText })
          : t("mindmap.insert.done", { count: toAdd.length, map: mapTitle, node: nodeText }),
      );
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const title = dedupedItems.length > 1
    ? t("mindmap.insert.titleMany", { count: dedupedItems.length })
    : t("mindmap.insert.title");

  const body = (
    <div className="mindmap-insert-body">
      {projects === null ? (
        <p className="detail-muted">{t("status.loading")}</p>
      ) : projects.length === 0 ? (
        <p className="detail-muted" data-testid="mindmap-insert-no-projects">{t("mindmap.insert.noProjects")}</p>
      ) : (
        <>
          <label className="mindmap-insert-field">
            <span className="mindmap-insert-label">{t("mindmap.insert.project")}</span>
            <select
              className="mindmap-insert-select"
              data-testid="mindmap-insert-project"
              value={projectId}
              disabled={busy}
              onChange={(event) => {
                pendingInitialMapId.current = null;
                pendingInitialNodeId.current = null;
                setProjectId(event.target.value);
                setCreating(false);
              }}
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>{project.name}</option>
              ))}
            </select>
          </label>

          <div className="mindmap-insert-field">
            <div className="mindmap-insert-label-row">
              <label className="mindmap-insert-label" htmlFor="mindmap-insert-map-select">{t("mindmap.insert.map")}</label>
              <button
                type="button"
                className="link-button mindmap-insert-new-toggle"
                data-testid="mindmap-insert-new-toggle"
                disabled={busy}
                onClick={() => setCreating((open) => !open)}
              >
                <Plus size={12} aria-hidden="true" />
                <span>{t("mindmap.insert.newMap")}</span>
              </button>
            </div>
            {creating ? (
              <div className="mindmap-insert-create-row">
                <input
                  type="text"
                  className="mindmap-insert-input"
                  data-testid="mindmap-insert-new-title"
                  placeholder={t("mindmap.insert.newMapPlaceholder")}
                  aria-label={t("mindmap.insert.newMapPlaceholder")}
                  maxLength={200}
                  value={newMapTitle}
                  disabled={busy}
                  autoFocus
                  onChange={(event) => setNewMapTitle(event.target.value)}
                  onCompositionStart={() => setComposing(true)}
                  onCompositionEnd={() => setComposing(false)}
                  onKeyDown={(event) => {
                    if (isImeEvent(event, composing)) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void createMap();
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      setCreating(false);
                      setNewMapTitle("");
                    }
                  }}
                />
                <button
                  type="button"
                  className="secondary-button dock-mini-btn"
                  data-testid="mindmap-insert-create"
                  disabled={busy || !newMapTitle.trim()}
                  onClick={() => void createMap()}
                >
                  {t("mindmap.insert.createMap")}
                </button>
              </div>
            ) : null}
            {maps === null ? (
              <p className="detail-muted">{t("status.loading")}</p>
            ) : maps.length === 0 ? (
              <p className="detail-muted" data-testid="mindmap-insert-no-maps">{t("mindmap.insert.noMaps")}</p>
            ) : (
              <select
                id="mindmap-insert-map-select"
                className="mindmap-insert-select"
                data-testid="mindmap-insert-map"
                value={mapId}
                disabled={busy}
                onChange={(event) => {
                  pendingInitialMapId.current = null;
                  pendingInitialNodeId.current = null;
                  setMapId(event.target.value);
                }}
              >
                {maps.map((map) => (
                  <option key={map.id} value={map.id}>{map.title || t("embed.untitled")}</option>
                ))}
              </select>
            )}
          </div>

          {mapId ? (
            <div className="mindmap-insert-field">
              <span className="mindmap-insert-label">{t("mindmap.insert.node")}</span>
              {nodes === null ? (
                <p className="detail-muted">{t("status.loading")}</p>
              ) : (
                <div className="mindmap-insert-nodes" role="radiogroup" aria-label={t("mindmap.selectNode")} data-testid="mindmap-insert-nodes">
                  {nodes.map((node) => {
                    const selected = node.id === nodeId;
                    return (
                      <button
                        key={node.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`mindmap-insert-node ${selected ? "is-selected" : ""}`}
                        data-testid={`mindmap-insert-node-${node.id}`}
                        style={{ paddingLeft: `${10 + Math.min(node.depth, 6) * 14}px` }}
                        disabled={busy}
                        onClick={() => setNodeId(node.id)}
                      >
                        <span className="mindmap-insert-node-check" aria-hidden="true">
                          {selected ? <Check size={12} /> : null}
                        </span>
                        <span className="mindmap-insert-node-text truncate">{node.text || t("embed.untitled")}</span>
                        {node.refs.length > 0 ? (
                          <span className="mindmap-insert-node-refs">
                            <Link2 size={10} aria-hidden="true" />
                            <span>{node.refs.length}</span>
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}

          <div className="mindmap-insert-footer">
            <button
              type="button"
              className="primary-button"
              data-testid="mindmap-insert-confirm"
              disabled={busy || maps === null || nodes === null || !mapId || !nodeId || dedupedItems.length === 0}
              onClick={() => void confirm()}
            >
              {t("mindmap.insert.confirm")}
            </button>
            <button
              type="button"
              className="secondary-button"
              data-testid="mindmap-insert-cancel"
              disabled={busy}
              onClick={props.onClose}
            >
              {t("chat.cancel")}
            </button>
          </div>
        </>
      )}
    </div>
  );

  if (props.frame === "inline") {
    return (
      <div className="shot-target mindmap-insert popout-pad" data-testid="mindmap-insert-dialog">
        <div className="shot-target-head">
          <strong>{title}</strong>
          <button
            type="button"
            className="link-button"
            data-testid="mindmap-insert-close"
            disabled={busy}
            onClick={props.onClose}
          >
            {t("common.back")}
          </button>
        </div>
        {body}
      </div>
    );
  }

  return (
    <Modal
      title={title}
      closeLabel={t("common.close")}
      onClose={() => { if (!busy) props.onClose(); }}
      testId="mindmap-insert-dialog"
    >
      {body}
    </Modal>
  );
}
