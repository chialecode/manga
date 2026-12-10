import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { BookOpen, Camera, Check, CheckSquare, ChevronDown, FileText, Film, FolderKanban, FolderPlus, Globe, Layers, LayoutList, Link2, MessageSquare, Mic, Network, StickyNote, Tag } from "lucide-react";
import type { DockTab, RoughcutDockTab, SessionRefInput, SessionRefView, VideoClipView } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import type { DockScope } from "../agent-surface.ts";
import { AddToMindmapDialog, type MindmapInsertItem } from "../components/add-to-mindmap.tsx";
import { AddToRoughcut } from "../components/add-to-roughcut.tsx";
import type { QuickCaptureHandle } from "../hooks/use-quick-capture.ts";
import { asArray, attempt } from "../lib/api.ts";
import {
  MINDMAP_MAX_REFS_PER_NODE,
  useDraftBridge,
  useMindmapBridge,
  useWhiteboardBridge,
  type MindmapBridgeNodeOption,
} from "../lib/creative-tab-bridge.ts";
import { isNodeLike, windowOf } from "../lib/popout.tsx";
import { useServices } from "../workspace/services.tsx";
import { DockAllList, useScopeConversations } from "./dock-all-tab.tsx";
import { DockBatchBar, type BatchRecordRef, type DockBatchSelection } from "./dock-batch-bar.tsx";
import { DockClipsTab } from "./dock-clips-tab.tsx";
import {
  flattenMindmapOutline,
  insertIntoDraft,
  insertIntoMindmap,
  insertIntoWhiteboard,
  mindmapInsertToast,
  whiteboardInsertToast,
  type CreativeInsertRecord,
  type DockCreativeInsert,
  type RawMindmapNode,
} from "./dock-creative-insert.ts";
import { DockNotesTab } from "./dock-notes-tab.tsx";
import { DockRoughcutClipsTab } from "./dock-roughcut-clips-tab.tsx";
import { DockScreenshotsTab } from "./dock-screenshots-tab.tsx";
import { conversationsInFilter, effectiveFilterMode, recordsFilter, ScopeFilterSelect, shouldShowScopeFilter, type DockCardFocus, type DockRoughcutTarget } from "./dock-shared.tsx";
import { DockVoiceTab } from "./dock-voice-tab.tsx";
import { useScopeRecordCounts, type DockRecordFilterMode } from "./use-scope-records.ts";
import "../styles-dock-creative.css";

type T = Translator["t"];
type ProjectOption = { id: string; name: string };
type PeerTab = "all" | "note" | "screenshot" | "clip" | "voice" | "chat";
type FocusableRecordTab = "note" | "voice" | "screenshot" | "clip";

const TAB_LABEL: Record<PeerTab, "dock.tab.all" | "dock.tab.note" | "dock.tab.screenshot" | "dock.tab.clip" | "dock.tab.voice" | "dock.tab.chat"> = {
  all: "dock.tab.all",
  note: "dock.tab.note",
  screenshot: "dock.tab.screenshot",
  clip: "dock.tab.clip",
  voice: "dock.tab.voice",
  chat: "dock.tab.chat",
};

const EMPTY_ROUGHCUT_TARGET: DockRoughcutTarget = {
  resourceId: "",
  revisionId: null,
  title: "",
  durationMs: null,
  currentMs: 0,
  interval: null,
};

const EMPTY_PRESENT_KEYS: ReadonlySet<string> = new Set();

function formatTabCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/** The scope the dock is about, in words: its top row, and the title of 对话 in a window of its own (A-149). */
export function scopeHeadingText(t: T, dockScope: DockScope): string {
  if (dockScope.dockMode === "roughcut") {
    return dockScope.label || t("dock.scope.roughcut");
  }
  switch (dockScope.scope.kind) {
    case "project": return dockScope.label ? t("dock.scope.project", { name: dockScope.label }) : t("dock.scope.projectDefault");
    case "work": return dockScope.label ? t("dock.scope.work", { name: dockScope.label }) : t("dock.scope.workDefault");
    case "resource": return dockScope.label ? t("dock.scope.resource", { name: dockScope.label }) : t("dock.scope.resourceDefault");
    case "global": return dockScope.chatHidden ? t("dock.scope.globalAssets") : t("dock.scope.global");
  }
}

function ScopeIcon(props: { dockScope: DockScope }) {
  if (props.dockScope.dockMode === "roughcut") {
    return <Film size={13} aria-hidden="true" />;
  }
  switch (props.dockScope.scope.kind) {
    case "project": return <FolderKanban size={13} aria-hidden="true" />;
    case "work": return <BookOpen size={13} aria-hidden="true" />;
    case "resource": return <FileText size={13} aria-hidden="true" />;
    case "global": return <Globe size={13} aria-hidden="true" />;
  }
}

function TabIcon(props: { tab: PeerTab }) {
  switch (props.tab) {
    case "all": return <LayoutList size={13} aria-hidden="true" />;
    case "note": return <StickyNote size={13} aria-hidden="true" />;
    case "screenshot": return <Camera size={13} aria-hidden="true" />;
    case "clip": return <Film size={13} aria-hidden="true" />;
    case "voice": return <Mic size={13} aria-hidden="true" />;
    case "chat": return <MessageSquare size={13} aria-hidden="true" />;
  }
}

/**
 * Contextual flat-peer right dock:
 * - Scope header (work / project / file / rough cut / global) with quick `+ 加入项目` for work/resource scopes.
 * - One flat equal-footing `role="tablist"` strip directly under the scope header, adapting its peers to the focused tab:
 *   - Anime / Project / Standard: `全部` · `笔记` · `截图` · `片段` · `录音` · `对话` (6 peers; 3×2 grid at narrow widths)
 *   - Manga: hides `片段` (5 peers)
 *   - Novel: hides `截图` & `片段` (4 peers)
 *   - Rough Cut (`dockMode === "roughcut"`): `片段` (Clip Bin, default) · `对话` (2 peers)
 *   - Main-Panel Chat (`chatHidden`): hides `对话` while keeping the same flat asset peer strip
 * - Module gating hides `笔记` (`!notes`), `录音` (`!voice`), and `片段` (`!video`).
 */
export function DockPanel(props: {
  dockScope: DockScope;
  activeTab: DockTab;
  onSelectTab: (tab: DockTab) => void;
  roughcutTab?: RoughcutDockTab;
  onSelectRoughcutTab?: (tab: RoughcutDockTab) => void;
  chatPane: ReactNode;
  activeRefs: readonly SessionRefView[];
  quickCapture: QuickCaptureHandle;
  onCiteToChat: (input: SessionRefInput, label: string) => void;
  /** Takes back an item that is already cited: a second click on a cite button. */
  onUnciteFromChat: (input: SessionRefInput, label: string) => void;
  recordsVersion: number;
  /** Monotonic version counter for Rough Cut clip bin refreshes (`clip.changed` / `roughcut.changed`). */
  roughcutVersion?: number;
  onRoughcutChanged?: () => void;
  /** The conversation the dock (or the full-screen conversation beside it) is on, marked in the `全部` list. */
  currentSessionId: string | null;
  /** Continues a conversation of this scope: in the dock's `对话` tab, or in the main area beside a full-screen one. */
  onOpenConversation: (sessionId: string, title: string) => void;
  /** 对话 is in a window of its own (A-149): `对话` says so and can take it back, instead of drawing it twice. */
  chatAway?: { onBack: () => void } | null;
  /** A note to show in `笔记`: the list widens to the whole scope and its card is brought into sight. */
  showNote?: { id: string; nonce: number } | null;
  /** The note asked for is on its way to the card (`showNote` can be dropped). */
  onNoteShown?: () => void;
  /** A saved video clip to highlight in `片段` (e.g. from the "存为片段" toast action). */
  showClip?: { id: string; nonce: number } | null;
  onClipShown?: () => void;
}) {
  const s = useServices();
  const { t } = s;
  const { dockScope, activeTab, onSelectTab, onSelectRoughcutTab } = props;
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectOption[] | null>(null);
  const [filterMode, setFilterMode] = useState<DockRecordFilterMode>("all");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [cardFocus, setCardFocus] = useState<(DockCardFocus & { kind: FocusableRecordTab }) | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedMap, setSelectedMap] = useState<Map<string, BatchRecordRef>>(() => new Map());
  const [visibleItems, setVisibleItems] = useState<BatchRecordRef[]>([]);
  const [batchVersion, setBatchVersion] = useState(0);
  const [mindmapDialog, setMindmapDialog] = useState<{ items: readonly MindmapInsertItem[]; fromBatch: boolean } | null>(null);
  const [roughcutReq, setRoughcutReq] = useState<{ target: DockRoughcutTarget; seq: number }>({ target: EMPTY_ROUGHCUT_TARGET, seq: 0 });
  const [nodePickerOpen, setNodePickerOpen] = useState(false);
  const [fallbackNodes, setFallbackNodes] = useState<MindmapBridgeNodeOption[] | null>(null);
  const [overrideMindmapNode, setOverrideMindmapNode] = useState<{ id: string; text: string } | null>(null);
  const [fallbackPresentKeys, setFallbackPresentKeys] = useState<Set<string>>(() => new Set());
  // Every card request gets a number never used before: a list that stays mounted has already used up the earlier ones.
  const focusCount = useRef(0);
  const visibleSigRef = useRef<string | null>(null);
  const addProjectRef = useRef<HTMLDivElement>(null);
  const nodePickerRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);

  const isRoughcut = dockScope.dockMode === "roughcut";
  const isWhiteboard = dockScope.dockMode === "whiteboard";
  const isMindmap = dockScope.dockMode === "mindmap";
  const isDraft = dockScope.dockMode === "draft";
  const isCreativeMode = isWhiteboard || isMindmap || isDraft;
  const creativeObjectId = isCreativeMode ? dockScope.activeObjectId : null;
  const isComicWork = dockScope.dockMode === "work" && dockScope.mediaKind === "comic";
  const isNovelWork = dockScope.dockMode === "work" && dockScope.mediaKind === "novel";
  const notesOn = s.facets.has("notes");
  const videoOn = s.facets.has("video");
  const conversationsOn = s.facets.has("agent");
  const canRoughcut = s.facets.has("roughcut");
  const canMindmap = s.facets.has("mindmap") && s.facets.has("projects");

  const whiteboardBridge = useWhiteboardBridge(isWhiteboard ? creativeObjectId : null);
  const mindmapBridge = useMindmapBridge(isMindmap ? creativeObjectId : null);
  const draftBridge = useDraftBridge(isDraft ? creativeObjectId : null);
  const whiteboardBridgeRef = useRef(whiteboardBridge);
  whiteboardBridgeRef.current = whiteboardBridge;
  const mindmapBridgeRef = useRef(mindmapBridge);
  mindmapBridgeRef.current = mindmapBridge;
  const draftBridgeRef = useRef(draftBridge);
  draftBridgeRef.current = draftBridge;

  const scopeKey = `${dockScope.dockMode}:${dockScope.scope.kind === "global" ? "global" : `${dockScope.scope.kind}:${dockScope.scope.id}`}:${dockScope.activeObjectId ?? ""}`;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  useEffect(() => {
    setSelectedTag(null);
    setBatchMode(false);
    setSelectedMap(new Map());
    setVisibleItems([]);
    visibleSigRef.current = null;
    setNodePickerOpen(false);
    setFallbackNodes(null);
    setOverrideMindmapNode(null);
    setFallbackPresentKeys(new Set());
  }, [scopeKey]);

  const liveMindmapNodeId = mindmapBridge?.selectedNodeId ?? null;
  useEffect(() => {
    setOverrideMindmapNode(null);
    setFallbackPresentKeys(new Set());
  }, [liveMindmapNodeId]);

  useEffect(() => {
    if (whiteboardBridge || mindmapBridge) {
      setFallbackPresentKeys(new Set());
    }
  }, [whiteboardBridge, mindmapBridge]);

  useEffect(() => {
    if (!nodePickerOpen || !isMindmap) return;
    let live = true;
    if (!mindmapBridge?.nodes && creativeObjectId) {
      setFallbackNodes(null);
      void attempt<{ nodes?: RawMindmapNode[] }>("mindmap.get", { mapId: creativeObjectId }).then((res) => {
        if (!live) return;
        setFallbackNodes(res.ok ? flattenMindmapOutline(asArray<RawMindmapNode>(res.value.nodes)) : []);
      });
    }
    const view = windowOf(nodePickerRef.current);
    const onDown = (event: MouseEvent) => {
      if (nodePickerRef.current && isNodeLike(event.target) && !nodePickerRef.current.contains(event.target)) {
        setNodePickerOpen(false);
      }
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setNodePickerOpen(false);
      }
    };
    view.addEventListener("mousedown", onDown);
    view.addEventListener("keydown", onKey);
    return () => {
      live = false;
      view.removeEventListener("mousedown", onDown);
      view.removeEventListener("keydown", onKey);
    };
  }, [nodePickerOpen, isMindmap, mindmapBridge?.nodes, creativeObjectId]);

  const visibleTabs = useMemo<PeerTab[]>(() => {
    if (isRoughcut) {
      const tabs: PeerTab[] = ["clip"];
      if (!dockScope.chatHidden) tabs.push("chat");
      return tabs;
    }
    const tabs: PeerTab[] = ["all"];
    if (notesOn) tabs.push("note");
    if (!isNovelWork) tabs.push("screenshot");
    if (videoOn && !isComicWork && !isNovelWork) tabs.push("clip");
    if (s.voiceOn) tabs.push("voice");
    if (!dockScope.chatHidden) tabs.push("chat");
    return tabs;
  }, [isRoughcut, dockScope.chatHidden, notesOn, isNovelWork, videoOn, isComicWork, s.voiceOn]);

  // Fallback cleanly when the saved tab is unavailable on the current surface without mutating the saved preference.
  const effectiveTab = useMemo<PeerTab>(() => {
    if (isRoughcut) {
      const wanted: PeerTab = props.roughcutTab ?? "clip";
      return visibleTabs.includes(wanted) ? wanted : "clip";
    }
    const normalized: PeerTab = activeTab === "conversation" ? "chat" : activeTab;
    return visibleTabs.includes(normalized) ? normalized : "all";
  }, [isRoughcut, props.roughcutTab, activeTab, visibleTabs]);

  const effectiveRecordsVersion = props.recordsVersion + batchVersion;
  const mode = effectiveFilterMode(filterMode, dockScope);
  const countsFilter = useMemo(
    () => recordsFilter(mode, dockScope, "all", { tag: selectedTag ?? undefined }),
    [mode, dockScope.workId, dockScope.resourceId, selectedTag],
  );
  const { counts, availableTags } = useScopeRecordCounts(dockScope.scope, countsFilter, {
    version: s.shelfKey + effectiveRecordsVersion + s.listsVersion,
    conversationVersion: s.conversationVersion,
    enabled: !isRoughcut,
  });
  const conversations = useScopeConversations(dockScope.scope, dockScope.contextId, {
    enabled: conversationsOn,
    version: s.conversationVersion,
  });

  const canAddToProject = s.facets.has("projects") && (dockScope.scope.kind === "work" || dockScope.scope.kind === "resource");
  useEffect(() => {
    if (!addProjectOpen) return;
    let live = true;
    void attempt<{ projects?: ProjectOption[] }>("project.list", { status: "active" }).then((res) => {
      if (!live) return;
      setProjects(res.ok ? asArray<ProjectOption>(res.value.projects) : []);
    });
    const view = windowOf(addProjectRef.current);
    const onDown = (event: MouseEvent) => {
      if (addProjectRef.current && isNodeLike(event.target) && !addProjectRef.current.contains(event.target)) {
        setAddProjectOpen(false);
      }
    };
    view.addEventListener("mousedown", onDown);
    return () => { live = false; view.removeEventListener("mousedown", onDown); };
  }, [addProjectOpen]);

  const citedKeys = useMemo(
    () => new Set(props.activeRefs.map((ref) => `${ref.kind}:${ref.targetId}`)),
    [props.activeRefs],
  );
  // Every cite button in the dock toggles: an item already in the conversation is taken back out.
  const { onCiteToChat, onUnciteFromChat } = props;
  const toggleCite = useCallback((input: SessionRefInput, label: string) => {
    if (citedKeys.has(`${input.kind}:${input.targetId}`)) onUnciteFromChat(input, label);
    else onCiteToChat(input, label);
  }, [citedKeys, onCiteToChat, onUnciteFromChat]);

  const isRecording = s.voiceOn && s.recorder.state.phase !== "idle";
  const isAssetTab = !isRoughcut && effectiveTab !== "chat";
  const canBatch = isAssetTab && !(effectiveTab === "voice" && !s.voiceOn);
  const batchActive = batchMode && canBatch;

  useEffect(() => {
    setSelectedMap(new Map());
    setVisibleItems([]);
    visibleSigRef.current = null;
    if (!canBatch) setBatchMode(false);
  }, [effectiveTab, canBatch]);

  const toggleBatchMode = useCallback(() => {
    if (batchMode) {
      setBatchMode(false);
      setSelectedMap(new Map());
      setVisibleItems([]);
      visibleSigRef.current = null;
    } else {
      setBatchMode(true);
    }
  }, [batchMode]);

  const exitBatchMode = useCallback(() => {
    setBatchMode(false);
    setSelectedMap(new Map());
    setVisibleItems([]);
    visibleSigRef.current = null;
  }, []);

  const toggleBatchItem = useCallback((item: BatchRecordRef) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      const key = `${item.kind}:${item.id}`;
      if (next.has(key)) next.delete(key);
      else next.set(key, item);
      return next;
    });
  }, []);

  const handleVisibleChange = useCallback((items: readonly BatchRecordRef[]) => {
    const sig = items.map((item) => `${item.kind}:${item.id}:${item.tags.join(",")}`).join("|");
    if (sig === visibleSigRef.current) return;
    visibleSigRef.current = sig;
    setVisibleItems([...items]);
    // Prune items that left the visible list (filter change, tag removal, or deletion) and sync fresh tags.
    const visibleByKey = new Map(items.map((item) => [`${item.kind}:${item.id}`, item]));
    setSelectedMap((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Map<string, BatchRecordRef>();
      for (const [key, existing] of prev) {
        const current = visibleByKey.get(key);
        if (!current) {
          changed = true;
          continue;
        }
        if (existing.tags.length !== current.tags.length || existing.tags.some((tag, idx) => tag !== current.tags[idx])) {
          next.set(key, current);
          changed = true;
        } else {
          next.set(key, existing);
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const selectedKeys = useMemo(() => new Set(selectedMap.keys()), [selectedMap]);
  const selectedItems = useMemo(() => [...selectedMap.values()], [selectedMap]);
  const batchSelection = useMemo<DockBatchSelection>(() => ({
    active: batchActive,
    selectedKeys,
    onToggle: toggleBatchItem,
    onVisibleChange: handleVisibleChange,
  }), [batchActive, selectedKeys, toggleBatchItem, handleVisibleChange]);

  const handleBatchTagged = useCallback((updatedItems: readonly { kind: "note" | "recording" | "screenshot" | "clip"; id: string; tags: string[] }[]) => {
    setSelectedMap((prev) => {
      if (prev.size === 0) return prev;
      const next = new Map(prev);
      for (const item of updatedItems) {
        const key = `${item.kind}:${item.id}`;
        const existing = next.get(key);
        if (existing) next.set(key, { ...existing, tags: item.tags });
      }
      return next;
    });
    setBatchVersion((value) => value + 1);
  }, []);

  const presentKeys = useMemo<ReadonlySet<string>>(() => {
    if (isWhiteboard) return whiteboardBridge ? whiteboardBridge.refKeys : fallbackPresentKeys;
    if (isMindmap) {
      if (mindmapBridge && (!overrideMindmapNode || overrideMindmapNode.id === mindmapBridge.selectedNodeId)) {
        return mindmapBridge.selectedNodeRefKeys;
      }
      return fallbackPresentKeys;
    }
    return EMPTY_PRESENT_KEYS;
  }, [isWhiteboard, isMindmap, whiteboardBridge, mindmapBridge, overrideMindmapNode, fallbackPresentKeys]);

  const activeObjectTitleRef = useRef(dockScope.activeObjectTitle);
  activeObjectTitleRef.current = dockScope.activeObjectTitle;
  const overrideMindmapNodeRef = useRef(overrideMindmapNode);
  overrideMindmapNodeRef.current = overrideMindmapNode;

  const runCreativeInsert = useCallback(async (records: readonly CreativeInsertRecord[]): Promise<boolean> => {
    if (!isCreativeMode || !creativeObjectId || records.length === 0) return false;
    const capturedScopeKey = scopeKeyRef.current;
    if (isWhiteboard) {
      const fallbackTitle = activeObjectTitleRef.current || t("embed.untitled");
      const { result, title, addedKeys } = await insertIntoWhiteboard(t, creativeObjectId, fallbackTitle, records, whiteboardBridgeRef.current);
      if (scopeKeyRef.current === capturedScopeKey && !whiteboardBridgeRef.current && addedKeys.length > 0) {
        setFallbackPresentKeys((prev) => {
          const next = new Set(prev);
          for (const key of addedKeys) next.add(key);
          return next;
        });
      }
      const toast = whiteboardInsertToast(t, result, title);
      if (toast.kind === "error") { s.setError(toast.message); return false; }
      s.setNotice(toast.message);
      return true;
    }
    if (isMindmap) {
      const fallbackTitle = activeObjectTitleRef.current || t("embed.untitled");
      const bridge = mindmapBridgeRef.current;
      const override = overrideMindmapNodeRef.current;
      const targetNodeId = override?.id ?? bridge?.selectedNodeId ?? undefined;
      const { result, title, maxRefs, addedKeys } = await insertIntoMindmap(t, creativeObjectId, fallbackTitle, records, bridge, targetNodeId);
      if (scopeKeyRef.current === capturedScopeKey && (!bridge || (override && override.id !== bridge.selectedNodeId)) && addedKeys.length > 0) {
        setFallbackPresentKeys((prev) => {
          const next = new Set(prev);
          for (const key of addedKeys) next.add(key);
          return next;
        });
      }
      const toast = mindmapInsertToast(t, result, title, maxRefs);
      if (toast.kind === "error") { s.setError(toast.message); return false; }
      s.setNotice(toast.message);
      return true;
    }
    const { ok, toast } = await insertIntoDraft(t, records, draftBridgeRef.current);
    if (toast.kind === "error") { s.setError(toast.message); return false; }
    s.setNotice(toast.message);
    return ok;
  }, [isCreativeMode, isWhiteboard, isMindmap, creativeObjectId, s, t]);

  const creativeReady = isDraft
    ? Boolean(draftBridge?.ready)
    : isWhiteboard
      ? Boolean(whiteboardBridge || creativeObjectId)
      : isMindmap
        ? Boolean(mindmapBridge || creativeObjectId)
        : false;

  const creativeInsert = useMemo<DockCreativeInsert | undefined>(() => {
    if (!isCreativeMode || !creativeObjectId) return undefined;
    return {
      mode: dockScope.dockMode as DockCreativeInsert["mode"],
      ready: creativeReady,
      presentKeys,
      insertOne: (record) => runCreativeInsert([record]),
      insertMany: (records) => runCreativeInsert(records),
    };
  }, [isCreativeMode, creativeObjectId, dockScope.dockMode, creativeReady, presentKeys, runCreativeInsert]);

  const mindmapOutline = mindmapBridge?.nodes ?? fallbackNodes;
  const activeMindmapNodeId = overrideMindmapNode?.id ?? mindmapBridge?.selectedNodeId ?? mindmapOutline?.[0]?.id ?? null;
  const activeMindmapNodeText = overrideMindmapNode?.text
    ?? (mindmapBridge?.selectedNodeId ? mindmapBridge.selectedNodeText : undefined)
    ?? mindmapOutline?.[0]?.text
    ?? "";

  const selectMindmapNode = useCallback((node: MindmapBridgeNodeOption) => {
    if (mindmapBridgeRef.current?.selectNode) {
      mindmapBridgeRef.current.selectNode(node.id);
      setOverrideMindmapNode(null);
    } else {
      setOverrideMindmapNode({ id: node.id, text: node.text });
      setFallbackPresentKeys(new Set());
    }
    setNodePickerOpen(false);
  }, []);

  const openMindmapForSingle = useMemo(
    () => (canMindmap && !isMindmap ? (items: readonly MindmapInsertItem[]) => setMindmapDialog({ items, fromBatch: false }) : undefined),
    [canMindmap, isMindmap],
  );
  const openMindmapForBatch = useMemo(
    () => (canMindmap && !isCreativeMode ? (items: readonly MindmapInsertItem[]) => setMindmapDialog({ items, fromBatch: true }) : undefined),
    [canMindmap, isCreativeMode],
  );
  const openRoughcut = useCallback((target: DockRoughcutTarget) => {
    setRoughcutReq((prev) => ({ target, seq: prev.seq + 1 }));
  }, []);
  const handleAddClipToRoughcut = useMemo(
    () => (canRoughcut ? (clip: VideoClipView) => openRoughcut({
      resourceId: clip.resourceId,
      revisionId: clip.resourceRevisionId,
      title: clip.title || clip.resourceLabel,
      durationMs: clip.sourceDurationMs ?? null,
      currentMs: clip.inMs,
      interval: { startMs: clip.inMs, endMs: clip.outMs },
    }) : undefined),
    [canRoughcut, openRoughcut],
  );

  // Every count follows the shared filter, so a peer tab never promises rows its list will not show.
  const tabCount = (tab: PeerTab): number => {
    if (isRoughcut) {
      if (tab === "chat") return conversationsOn ? conversations.items.length : 0;
      return 0;
    }
    const notes = notesOn ? counts.note : 0;
    const recordings = s.voiceOn ? counts.recording : 0;
    const shots = isNovelWork ? 0 : counts.screenshot;
    const clips = videoOn && !isComicWork && !isNovelWork ? (counts.clip ?? 0) : 0;
    const convs = conversationsOn && conversationsInFilter(mode, dockScope, selectedTag) ? conversations.items.length : 0;
    switch (tab) {
      case "all": return notes + recordings + shots + clips + convs;
      case "note": return notes;
      case "screenshot": return shots;
      case "clip": return clips;
      case "voice": return recordings;
      case "chat": return convs;
    }
  };

  const selectTab = useCallback((tab: PeerTab) => {
    setCardFocus(null);
    if (isRoughcut) {
      if (tab === "clip" || tab === "chat") onSelectRoughcutTab?.(tab);
      return;
    }
    onSelectTab(tab);
  }, [isRoughcut, onSelectRoughcutTab, onSelectTab]);

  const toggleSelectedTag = useCallback((tag: string | null) => {
    const next = tag === null || selectedTag === tag ? null : tag;
    setSelectedTag(next);
  }, [selectedTag]);

  const onTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft" && event.key !== "Home" && event.key !== "End") return;
    if (visibleTabs.length === 0) return;
    event.preventDefault();
    const idx = Math.max(0, visibleTabs.indexOf(effectiveTab));
    let next: PeerTab;
    if (event.key === "Home") next = visibleTabs[0]!;
    else if (event.key === "End") next = visibleTabs[visibleTabs.length - 1]!;
    else next = visibleTabs[(idx + (event.key === "ArrowRight" ? 1 : visibleTabs.length - 1)) % visibleTabs.length]!;
    selectTab(next);
    requestAnimationFrame(() => {
      tabsRef.current?.querySelector<HTMLElement>(`[data-testid="dock-tab-${next}"]`)?.focus();
    });
  };

  async function addCurrentScopeToProject(project: ProjectOption) {
    const kind = dockScope.scope.kind === "work" ? "work" : "resource";
    const targetId = dockScope.scope.kind === "work" || dockScope.scope.kind === "resource" ? dockScope.scope.id : "";
    if (!targetId) return;
    const res = await attempt("project.addMaterial", {
      projectId: project.id,
      kind,
      targetId,
      origin: "manual",
    });
    setAddProjectOpen(false);
    if (!res.ok) { s.setError(res.error.message); return; }
    s.changedProjects();
    s.setNotice(t("dock.scope.addedToProject", { name: project.name }));
  }

  const openRecord = (kind: FocusableRecordTab, id: string) => {
    setCardFocus({ kind, id, nonce: ++focusCount.current });
    onSelectTab(kind);
  };

  const { showNote, onNoteShown, showClip, onClipShown } = props;
  const shownNote = useRef<number | null>(null);
  useEffect(() => {
    if (!showNote || shownNote.current === showNote.nonce) return;
    shownNote.current = showNote.nonce;
    setFilterMode("all");
    setSelectedTag(null);
    setCardFocus({ kind: "note", id: showNote.id, nonce: ++focusCount.current });
    onSelectTab("note");
    onNoteShown?.();
  }, [showNote, onNoteShown, onSelectTab]);

  const shownClip = useRef<number | null>(null);
  useEffect(() => {
    if (!showClip || shownClip.current === showClip.nonce) return;
    shownClip.current = showClip.nonce;
    setFilterMode("all");
    setSelectedTag(null);
    setCardFocus({ kind: "clip", id: showClip.id, nonce: ++focusCount.current });
    if (isRoughcut) onSelectRoughcutTab?.("clip");
    else onSelectTab("clip");
    onClipShown?.();
  }, [showClip, onClipShown, isRoughcut, onSelectRoughcutTab, onSelectTab]);

  const focusFor = (kind: FocusableRecordTab) => (cardFocus && cardFocus.kind === kind ? cardFocus : null);
  // A card shown once is not brought back: the request is used up when its card is in sight.
  const consumeFocus = useCallback((nonce: number) => {
    setCardFocus((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const heading = scopeHeadingText(t, dockScope);
  const showScopeSelect = shouldShowScopeFilter(dockScope);
  const showAssetControls = isAssetTab && (showScopeSelect || canBatch);
  const roughcutBinVersion = (props.roughcutVersion ?? 0) + effectiveRecordsVersion + s.listsVersion;
  const creativeTargetTitle = isWhiteboard
    ? (whiteboardBridge?.title || dockScope.activeObjectTitle || t("embed.untitled"))
    : isMindmap
      ? (mindmapBridge?.title || dockScope.activeObjectTitle || t("embed.untitled"))
      : (draftBridge?.title || dockScope.activeObjectTitle || t("embed.untitled"));
  const creativeTargetLabel = isWhiteboard
    ? t("dock.creative.target.whiteboard", { title: creativeTargetTitle })
    : isMindmap
      ? t("dock.creative.target.mindmap", { title: creativeTargetTitle })
      : t("dock.creative.target.draft", { title: creativeTargetTitle });
  const mindmapNodeLabel = t("dock.creative.mindmap.node", { node: activeMindmapNodeText || t("embed.untitled") });

  return (
    <div
      className="dock-panel"
      data-testid="dock-panel"
      data-active-tab={effectiveTab}
      data-dock-mode={dockScope.dockMode}
      data-chat-hidden={dockScope.chatHidden ? "true" : "false"}
    >
      <header className="dock-scope-header" data-testid="dock-scope-header">
        <span className="dock-scope-badge" title={heading}>
          <ScopeIcon dockScope={dockScope} />
          <span className="dock-scope-name truncate">{heading}</span>
        </span>
        {canAddToProject ? (
          <div className="dock-add-project-wrap" ref={addProjectRef}>
            <button
              type="button"
              className="dock-add-project-btn"
              data-testid="dock-add-to-project"
              aria-expanded={addProjectOpen}
              aria-haspopup="menu"
              onClick={() => setAddProjectOpen((open) => !open)}
            >
              <FolderPlus size={12} aria-hidden="true" />
              <span>{t("dock.scope.addToProject")}</span>
            </button>
            {addProjectOpen ? (
              <div className="dock-project-popover" role="menu" data-testid="dock-project-popover">
                {projects === null ? (
                  <p className="detail-muted dock-popover-empty">{t("status.loading")}</p>
                ) : projects.length === 0 ? (
                  <p className="detail-muted dock-popover-empty">{t("dock.scope.noProjects")}</p>
                ) : (
                  projects.map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      role="menuitem"
                      className="dock-project-option"
                      data-testid={`dock-add-project-${project.id}`}
                      onClick={() => void addCurrentScopeToProject(project)}
                    >
                      <FolderKanban size={13} aria-hidden="true" />
                      <span className="truncate">{project.name}</span>
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </header>

      {isCreativeMode && creativeObjectId ? (
        <div
          className="dock-creative-target"
          data-testid="dock-creative-target"
          data-mode={dockScope.dockMode}
          data-ready={creativeReady ? "true" : "false"}
          ref={isMindmap ? nodePickerRef : undefined}
        >
          <div className="dock-creative-target-row">
            <span className="dock-creative-target-icon" aria-hidden="true">
              {isWhiteboard ? <Layers size={12} /> : isMindmap ? <Network size={12} /> : <FileText size={12} />}
            </span>
            <span className="dock-creative-target-title truncate" title={creativeTargetLabel}>
              {creativeTargetLabel}
            </span>
          </div>
          {isMindmap ? (
            <div className="dock-creative-mindmap-row">
              <span
                className="dock-creative-node-pill"
                data-testid="dock-creative-mindmap-node"
                title={mindmapNodeLabel}
              >
                <Link2 size={11} aria-hidden="true" />
                <span className="truncate">{mindmapNodeLabel}</span>
              </span>
              <button
                type="button"
                className="dock-creative-node-btn"
                data-testid="dock-creative-change-node"
                aria-haspopup="listbox"
                aria-expanded={nodePickerOpen}
                aria-label={t("mindmap.selectNode")}
                onClick={() => setNodePickerOpen((open) => !open)}
              >
                <span>{t("dock.creative.mindmap.changeNode")}</span>
                <ChevronDown size={11} aria-hidden="true" />
              </button>
              {nodePickerOpen ? (
                <div
                  className="dock-creative-node-popover"
                  role="listbox"
                  aria-label={t("mindmap.selectNode")}
                  data-testid="dock-creative-node-popover"
                >
                  <div className="dock-creative-node-popover-head">{t("mindmap.selectNode")}</div>
                  {mindmapOutline === null ? (
                    <p className="detail-muted dock-popover-empty">{t("status.loading")}</p>
                  ) : (
                    <div className="dock-creative-node-list">
                      {mindmapOutline.map((node) => {
                        const selected = node.id === activeMindmapNodeId;
                        return (
                          <button
                            key={node.id}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            className={`dock-creative-node-option${selected ? " is-selected" : ""}`}
                            data-testid={`dock-creative-node-option-${node.id}`}
                            style={{ paddingLeft: `${6 + Math.min(node.depth, 5) * 12}px` }}
                            onClick={() => selectMindmapNode(node)}
                          >
                            <span className="dock-creative-node-check" aria-hidden="true">
                              {selected ? <Check size={11} /> : null}
                            </span>
                            <span className="dock-creative-node-text truncate">{node.text || t("embed.untitled")}</span>
                            {node.refCount > 0 ? (
                              <span className="dock-creative-node-refs">{node.refCount}/{mindmapBridge?.maxRefsPerNode ?? MINDMAP_MAX_REFS_PER_NODE}</span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div
        className="dock-tabs"
        role="tablist"
        aria-label={t("dock.tabs.label")}
        data-testid="dock-tabs"
        data-count={visibleTabs.length}
        ref={tabsRef}
        onKeyDown={onTabListKeyDown}
      >
        {visibleTabs.map((tab) => {
          const active = effectiveTab === tab;
          const count = tabCount(tab);
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              id={`dock-tab-${tab}`}
              aria-selected={active}
              aria-controls={`dock-tabpanel-${tab}`}
              tabIndex={active ? 0 : -1}
              className={`dock-tab ${active ? "is-active" : ""}`}
              data-testid={`dock-tab-${tab}`}
              data-recording={tab === "voice" && isRecording ? "true" : undefined}
              onClick={() => selectTab(tab)}
            >
              <span className="dock-tab-icon" aria-hidden="true"><TabIcon tab={tab} /></span>
              <span className="dock-tab-label">{t(TAB_LABEL[tab])}</span>
              {tab === "voice" && isRecording ? <span className="dock-live-dot" data-testid="dock-voice-live-dot" aria-hidden="true" /> : null}
              {count > 0 ? <span className="dock-tab-count" data-testid={`dock-tab-${tab}-count`}>{formatTabCount(count)}</span> : null}
            </button>
          );
        })}
      </div>

      <div
        id={`dock-tabpanel-${effectiveTab}`}
        role="tabpanel"
        aria-labelledby={`dock-tab-${effectiveTab}`}
        className="dock-tabpanel"
        data-testid={`dock-tabpanel-${effectiveTab}`}
      >
        {effectiveTab === "chat" ? (
          props.chatAway ? (
            <div className="dock-chat-away" data-testid="dock-chat-away">
              <p className="detail-muted">{t("popout.chat.away")}</p>
              <button type="button" className="secondary-button" data-testid="dock-chat-back" onClick={props.chatAway.onBack}>{t("popout.chat.back")}</button>
            </div>
          ) : props.chatPane
        ) : isRoughcut ? (
          dockScope.activeObjectId ? (
            <DockRoughcutClipsTab
              cutId={dockScope.activeObjectId}
              projectId={dockScope.contextId}
              version={roughcutBinVersion}
              onAddedToCut={props.onRoughcutChanged}
            />
          ) : (
            <p className="dock-empty detail-muted">{t("status.loading")}</p>
          )
        ) : (
          <div className="dock-tab-pane" data-testid="dock-assets">
            {showAssetControls ? (
              <div className="dock-asset-controls" data-testid="dock-asset-controls">
                <ScopeFilterSelect t={t} dockScope={dockScope} mode={filterMode} onChange={setFilterMode} />
                {canBatch ? (
                  <button
                    type="button"
                    className={`dock-filter-chip dock-batch-toggle ${batchActive ? "is-active" : ""}`}
                    data-testid="dock-batch-toggle"
                    aria-pressed={batchActive}
                    onClick={toggleBatchMode}
                  >
                    <CheckSquare size={12} aria-hidden="true" />
                    <span>{batchActive ? t("dock.batch.done") : t("dock.batch.toggle")}</span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {(availableTags.length > 0 || selectedTag) ? (
              <div
                className="dock-tag-filter-bar"
                role="toolbar"
                aria-label={t("dock.tags.filterLabel")}
                data-testid="dock-tag-filter-bar"
              >
                <button
                  type="button"
                  className={`dock-filter-chip dock-tag-filter-chip ${selectedTag === null ? "is-active" : ""}`}
                  data-testid="dock-tag-filter-all"
                  aria-pressed={selectedTag === null}
                  onClick={() => toggleSelectedTag(null)}
                >
                  {t("dock.tags.all")}
                </button>
                {availableTags.map(({ tag, count }) => {
                  const active = selectedTag === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      className={`dock-filter-chip dock-tag-filter-chip ${active ? "is-active" : ""}`}
                      data-testid={`dock-tag-filter-${tag}`}
                      aria-pressed={active}
                      onClick={() => toggleSelectedTag(tag)}
                    >
                      <Tag size={11} aria-hidden="true" />
                      <span>{tag}</span>
                      <span className="dock-tab-count">{count}</span>
                    </button>
                  );
                })}
                {selectedTag && !availableTags.some((entry) => entry.tag === selectedTag) ? (
                  <button
                    type="button"
                    className="dock-filter-chip dock-tag-filter-chip is-active"
                    data-testid={`dock-tag-filter-${selectedTag}`}
                    aria-pressed={true}
                    onClick={() => toggleSelectedTag(null)}
                  >
                    <Tag size={11} aria-hidden="true" />
                    <span>{selectedTag}</span>
                    <span className="dock-tab-count">0</span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {effectiveTab === "all" ? (
              <DockAllList
                dockScope={dockScope}
                filterMode={mode}
                selectedTag={selectedTag}
                quickCapture={props.quickCapture}
                citedKeys={citedKeys}
                onCiteToChat={toggleCite}
                recordsVersion={effectiveRecordsVersion}
                conversations={conversations.items}
                conversationsStatus={conversations.status}
                currentSessionId={props.currentSessionId}
                onOpenConversation={props.onOpenConversation}
                onOpenRecord={openRecord}
                batch={batchSelection}
                onAddToMindmap={openMindmapForSingle}
                creativeInsert={creativeInsert}
              />
            ) : null}
            {effectiveTab === "note" ? (
              <DockNotesTab
                dockScope={dockScope}
                quickCapture={props.quickCapture}
                citedKeys={citedKeys}
                onCiteToChat={toggleCite}
                recordsVersion={effectiveRecordsVersion}
                filterMode={mode}
                selectedTag={selectedTag}
                onSelectTag={(tag) => toggleSelectedTag(tag)}
                focus={focusFor("note")}
                onFocusConsumed={consumeFocus}
                batch={batchSelection}
                onAddToMindmap={openMindmapForSingle}
                onAddToRoughcut={canRoughcut ? openRoughcut : undefined}
                creativeInsert={creativeInsert}
              />
            ) : null}
            {effectiveTab === "screenshot" ? (
              <DockScreenshotsTab
                dockScope={dockScope}
                quickCapture={props.quickCapture}
                citedKeys={citedKeys}
                onCiteToChat={toggleCite}
                recordsVersion={effectiveRecordsVersion}
                filterMode={mode}
                selectedTag={selectedTag}
                onSelectTag={(tag) => toggleSelectedTag(tag)}
                focus={focusFor("screenshot")}
                onFocusConsumed={consumeFocus}
                batch={batchSelection}
                onAddToMindmap={openMindmapForSingle}
                onAddToRoughcut={canRoughcut ? openRoughcut : undefined}
                creativeInsert={creativeInsert}
              />
            ) : null}
            {effectiveTab === "clip" ? (
              <DockClipsTab
                dockScope={dockScope}
                filterMode={mode}
                selectedTag={selectedTag}
                citedKeys={citedKeys}
                onCiteToChat={toggleCite}
                recordsVersion={effectiveRecordsVersion}
                focusCard={focusFor("clip")}
                onFocusConsumed={consumeFocus}
                onSelectTag={(tag) => toggleSelectedTag(tag)}
                onTagMutated={() => setBatchVersion((value) => value + 1)}
                batch={batchSelection}
                onAddToRoughcut={handleAddClipToRoughcut}
                creativeInsert={creativeInsert}
              />
            ) : null}
            {effectiveTab === "voice" ? (
              <DockVoiceTab
                dockScope={dockScope}
                quickCapture={props.quickCapture}
                citedKeys={citedKeys}
                onCiteToChat={toggleCite}
                recordsVersion={effectiveRecordsVersion}
                filterMode={mode}
                selectedTag={selectedTag}
                onSelectTag={(tag) => toggleSelectedTag(tag)}
                focus={focusFor("voice")}
                onFocusConsumed={consumeFocus}
                batch={batchSelection}
                onAddToMindmap={openMindmapForSingle}
                creativeInsert={creativeInsert}
              />
            ) : null}
            {batchActive ? (
              <DockBatchBar
                t={t}
                selected={selectedItems}
                visibleItems={visibleItems}
                onSelectAll={() => {
                  setSelectedMap((prev) => {
                    const next = new Map(prev);
                    for (const item of visibleItems) next.set(`${item.kind}:${item.id}`, item);
                    return next;
                  });
                }}
                onClearSelection={() => setSelectedMap(new Map())}
                onCancel={exitBatchMode}
                onTagged={handleBatchTagged}
                onAddToMindmap={openMindmapForBatch}
                creativeInsert={creativeInsert}
                onNotice={s.setNotice}
                onError={s.setError}
              />
            ) : null}
          </div>
        )}
      </div>

      {mindmapDialog ? (
        <AddToMindmapDialog
          t={t}
          items={mindmapDialog.items}
          contextId={dockScope.contextId}
          onClose={() => setMindmapDialog(null)}
          onError={(message) => { setMindmapDialog(null); s.setError(message); }}
          onDone={(message) => {
            const fromBatch = mindmapDialog.fromBatch;
            setMindmapDialog(null);
            if (fromBatch) exitBatchMode();
            s.setNotice(message);
          }}
        />
      ) : null}

      {canRoughcut ? (
        <AddToRoughcut
          t={t}
          resourceId={roughcutReq.target.resourceId}
          revisionId={roughcutReq.target.revisionId}
          title={roughcutReq.target.title}
          durationMs={roughcutReq.target.durationMs}
          currentMs={roughcutReq.target.currentMs}
          interval={roughcutReq.target.interval}
          contextId={dockScope.contextId}
          onError={s.setError}
          onNotice={s.setNotice}
          onAdded={() => { props.onRoughcutChanged?.(); }}
          trigger={null}
          openRequest={roughcutReq.seq}
        />
      ) : null}
    </div>
  );
}
