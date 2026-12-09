import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { BookOpen, Camera, CheckSquare, FileText, Film, FolderKanban, FolderPlus, Globe, LayoutList, MessageSquare, Mic, StickyNote, Tag } from "lucide-react";
import type { DockKind, DockTab, SessionRefInput, SessionRefView } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import type { DockScope } from "../agent-surface.ts";
import { AddToMindmapDialog, type MindmapInsertItem } from "../components/add-to-mindmap.tsx";
import type { QuickCaptureHandle } from "../hooks/use-quick-capture.ts";
import { asArray, attempt } from "../lib/api.ts";
import { useServices } from "../workspace/services.tsx";
import { DockAllList, useScopeConversations } from "./dock-all-tab.tsx";
import { DockBatchBar, type BatchRecordRef, type DockBatchSelection } from "./dock-batch-bar.tsx";
import { DockNotesTab } from "./dock-notes-tab.tsx";
import { DockScreenshotsTab } from "./dock-screenshots-tab.tsx";
import { conversationsInFilter, effectiveFilterMode, recordsFilter, ScopeFilterSelect, type DockCardFocus } from "./dock-shared.tsx";
import { DockVoiceTab } from "./dock-voice-tab.tsx";
import { useScopeRecordCounts, type DockRecordFilterMode } from "./use-scope-records.ts";

type T = Translator["t"];

type ProjectOption = { id: string; name: string };

/** The scope the dock is about, in words: its top row, and the title of 对话 in a window of its own (A-149). */
export function scopeHeadingText(t: T, dockScope: DockScope): string {
  switch (dockScope.scope.kind) {
    case "project": return dockScope.label ? t("dock.scope.project", { name: dockScope.label }) : t("dock.scope.projectDefault");
    case "work": return dockScope.label ? t("dock.scope.work", { name: dockScope.label }) : t("dock.scope.workDefault");
    case "resource": return dockScope.label ? t("dock.scope.resource", { name: dockScope.label }) : t("dock.scope.resourceDefault");
    case "global": return dockScope.chatHidden ? t("dock.scope.globalAssets") : t("dock.scope.global");
  }
}

function ScopeIcon(props: { kind: DockScope["scope"]["kind"] }) {
  switch (props.kind) {
    case "project": return <FolderKanban size={13} aria-hidden="true" />;
    case "work": return <BookOpen size={13} aria-hidden="true" />;
    case "resource": return <FileText size={13} aria-hidden="true" />;
    case "global": return <Globe size={13} aria-hidden="true" />;
  }
}

/** The kind chips of the `全部` tab, in order. A new kind of record is one more entry here, never one more top tab. */
const KINDS: ReadonlyArray<{ kind: DockKind; label: "dock.tab.all" | "dock.tab.chat" | "dock.tab.note" | "dock.tab.voice" | "dock.tab.screenshot" }> = [
  { kind: "all", label: "dock.tab.all" },
  { kind: "conversation", label: "dock.tab.chat" },
  { kind: "note", label: "dock.tab.note" },
  { kind: "voice", label: "dock.tab.voice" },
  { kind: "screenshot", label: "dock.tab.screenshot" },
];

function KindIcon(props: { kind: DockKind }) {
  switch (props.kind) {
    case "all": return <LayoutList size={13} aria-hidden="true" />;
    case "conversation": return <MessageSquare size={13} aria-hidden="true" />;
    case "note": return <StickyNote size={13} aria-hidden="true" />;
    case "voice": return <Mic size={13} aria-hidden="true" />;
    case "screenshot": return <Camera size={13} aria-hidden="true" />;
    case "clip": return <Film size={13} aria-hidden="true" />;
  }
}

/**
 * The right dock (A-144): the scope header (project / work / file / free conversation, with one-click "加入项目" for an
 * implicit work or file) above two tabs that never grow: `对话` (the dock's conversation) and `全部` (everything of the
 * scope). The `全部` tab opens on kind chips that wrap — `全部` mixes conversations, notes, recordings and screenshots;
 * `对话` / `笔记` / `录音` / `截图` show one kind with its own tools — and one scope filter shared by every chip.
 * Beside a focused full-screen conversation tab (`chatHidden`) the dock shows only the `全部` tab's content, so the same
 * conversation is never shown twice.
 */
export function DockPanel(props: {
  dockScope: DockScope;
  activeTab: DockTab;
  onSelectTab: (tab: DockTab) => void;
  chatPane: ReactNode;
  activeRefs: readonly SessionRefView[];
  quickCapture: QuickCaptureHandle;
  onCiteToChat: (input: SessionRefInput, label: string) => void;
  /** Takes back an item that is already cited: a second click on a cite button. */
  onUnciteFromChat: (input: SessionRefInput, label: string) => void;
  recordsVersion: number;
  /** The conversation the dock (or the full-screen conversation beside it) is on, marked in the `全部` list. */
  currentSessionId: string | null;
  /** Continues a conversation of this scope: in the dock's `对话` tab, or in the main area beside a full-screen one. */
  onOpenConversation: (sessionId: string, title: string) => void;
  /** Starts a new topic in the dock's `对话` tab (not offered beside a full-screen conversation). */
  onNewConversation?: () => void;
  /** 对话 is in a window of its own (A-149): `对话` says so and can take it back, instead of drawing it twice. */
  chatAway?: { onBack: () => void } | null;
  /** A note to show in `笔记` (the home opened its place, A-148): the list widens to the whole scope and its card is brought into sight. */
  showNote?: { id: string; nonce: number } | null;
  /** The note asked for is on its way to the card (`showNote` can be dropped). */
  onNoteShown?: () => void;
}) {
  const s = useServices();
  const { t } = s;
  const { dockScope, activeTab, onSelectTab } = props;
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectOption[] | null>(null);
  const [filterMode, setFilterMode] = useState<DockRecordFilterMode>("all");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [cardFocus, setCardFocus] = useState<(DockCardFocus & { kind: DockKind }) | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedMap, setSelectedMap] = useState<Map<string, BatchRecordRef>>(() => new Map());
  const [visibleItems, setVisibleItems] = useState<BatchRecordRef[]>([]);
  const [batchVersion, setBatchVersion] = useState(0);
  const [mindmapDialog, setMindmapDialog] = useState<{ items: readonly MindmapInsertItem[]; fromBatch: boolean } | null>(null);
  // Every card request gets a number never used before: a list that stays mounted has already used up the earlier ones.
  const focusCount = useRef(0);
  const visibleSigRef = useRef<string | null>(null);
  const addProjectRef = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);

  const scopeKey = dockScope.scope.kind === "global" ? "global" : `${dockScope.scope.kind}:${dockScope.scope.id}`;
  useEffect(() => {
    setSelectedTag(null);
    setBatchMode(false);
    setSelectedMap(new Map());
    setVisibleItems([]);
    visibleSigRef.current = null;
  }, [scopeKey]);

  const effectiveRecordsVersion = props.recordsVersion + batchVersion;
  const mode = effectiveFilterMode(filterMode, dockScope);
  const countsFilter = useMemo(
    () => recordsFilter(mode, dockScope, "all", { tag: selectedTag ?? undefined }),
    [mode, dockScope.workId, dockScope.resourceId, selectedTag],
  );
  const { counts, availableTags } = useScopeRecordCounts(dockScope.scope, countsFilter, {
    version: s.shelfKey + effectiveRecordsVersion + s.listsVersion,
    conversationVersion: s.conversationVersion,
  });
  const conversationsOn = s.facets.has("agent");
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
    const onDown = (event: MouseEvent) => {
      if (addProjectRef.current && event.target instanceof Node && !addProjectRef.current.contains(event.target)) {
        setAddProjectOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => { live = false; window.removeEventListener("mousedown", onDown); };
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

  // The `全部` tab keeps the chip it was last on, so `对话` → `全部` comes back to the same kind.
  const lastKind = useRef<DockKind>(activeTab === "chat" ? "all" : activeTab);
  if (activeTab !== "chat") lastKind.current = activeTab;
  const chatShown = !dockScope.chatHidden && activeTab === "chat";
  // A saved `对话` chip whose module is off shows `全部` instead of a list nobody can use.
  const wantedKind: DockKind = activeTab === "chat" ? lastKind.current : activeTab;
  const shownKind: DockKind = wantedKind === "conversation" && !conversationsOn ? "all" : wantedKind;
  const shownView: DockTab = chatShown ? "chat" : shownKind;
  const isRecording = s.voiceOn && s.recorder.state.phase !== "idle";
  const canMindmap = s.facets.has("mindmap") && s.facets.has("projects");
  const canBatch = shownKind !== "conversation" && !(shownKind === "voice" && !s.voiceOn);
  const batchActive = batchMode && canBatch && !chatShown;

  useEffect(() => {
    setSelectedMap(new Map());
    setVisibleItems([]);
    visibleSigRef.current = null;
    if (!canBatch) setBatchMode(false);
  }, [shownKind, canBatch]);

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

  const handleBatchTagged = useCallback((updatedItems: readonly { kind: "note" | "recording" | "screenshot"; id: string; tags: string[] }[]) => {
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

  const openMindmapForSingle = useMemo(
    () => (canMindmap ? (items: readonly MindmapInsertItem[]) => setMindmapDialog({ items, fromBatch: false }) : undefined),
    [canMindmap],
  );
  const openMindmapForBatch = useMemo(
    () => (canMindmap ? (items: readonly MindmapInsertItem[]) => setMindmapDialog({ items, fromBatch: true }) : undefined),
    [canMindmap],
  );

  // Every count follows the shared filter, so a chip never promises rows its list will not show.
  const kindCount = (kind: DockKind): number => {
    const recordings = s.voiceOn ? counts.recording : 0;
    const convs = conversationsOn && conversationsInFilter(mode, dockScope, selectedTag) ? conversations.items.length : 0;
    switch (kind) {
      case "all": return counts.note + recordings + counts.screenshot + convs;
      case "conversation": return convs;
      case "note": return counts.note;
      case "voice": return recordings;
      case "screenshot": return counts.screenshot;
      case "clip": return 0;
    }
  };
  const kinds = KINDS.filter((entry) => entry.kind !== "conversation" || conversationsOn);
  /** A view the person picks: a card a `全部` row asked for and that was never shown is dropped, not shown later. */
  const selectView = (view: DockTab) => {
    setCardFocus(null);
    onSelectTab(view);
  };
  const toggleSelectedTag = useCallback((tag: string | null) => {
    const next = tag === null || selectedTag === tag ? null : tag;
    setSelectedTag(next);
    if (next && shownKind === "conversation") {
      setCardFocus(null);
      onSelectTab("all");
    }
  }, [selectedTag, shownKind, onSelectTab]);

  const onTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const toChat = event.key === "Home" || ((event.key === "ArrowRight" || event.key === "ArrowLeft") && !chatShown);
      selectView(toChat ? "chat" : lastKind.current);
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(`[data-testid="dock-panel"] [data-testid="${toChat ? "dock-tab-chat" : "dock-tab-assets"}"]`)?.focus();
      });
    }
  };

  const onKindsKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const idx = kinds.findIndex((entry) => entry.kind === shownKind);
    if (idx < 0) return;
    event.preventDefault();
    const next = kinds[(idx + (event.key === "ArrowRight" ? 1 : kinds.length - 1)) % kinds.length]!.kind;
    selectView(next);
    requestAnimationFrame(() => chipsRef.current?.querySelector<HTMLElement>(`[data-testid="dock-tab-${next}"]`)?.focus());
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

  const openRecord = (kind: Exclude<DockKind, "all" | "conversation">, id: string) => {
    setCardFocus({ kind, id, nonce: ++focusCount.current });
    onSelectTab(kind);
  };
  const { showNote, onNoteShown } = props;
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
  const focusFor = (kind: DockKind) => (cardFocus && cardFocus.kind === kind ? cardFocus : null);
  // A card shown once is not brought back: the request is used up when its card is in sight.
  const consumeFocus = useCallback((nonce: number) => {
    setCardFocus((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const heading = scopeHeadingText(t, dockScope);
  const allCount = kindCount("all");

  const assets = (
    <div className="dock-tab-pane" data-testid="dock-assets">
      <div className="dock-kind-bar">
        <div
          className="dock-kind-chips"
          role="toolbar"
          aria-label={t("dock.kind.label")}
          data-testid="dock-kinds"
          ref={chipsRef}
          onKeyDown={onKindsKeyDown}
        >
          {kinds.map(({ kind, label }) => {
            const count = kindCount(kind);
            const active = shownKind === kind;
            return (
              <button
                key={kind}
                type="button"
                className={`dock-filter-chip dock-kind-chip ${active ? "is-active" : ""}`}
                data-testid={`dock-tab-${kind}`}
                aria-pressed={active}
                tabIndex={active ? 0 : -1}
                data-recording={kind === "voice" && isRecording ? "true" : undefined}
                onClick={() => selectView(kind)}
              >
                <KindIcon kind={kind} />
                <span>{t(label)}</span>
                {kind === "voice" && isRecording ? <span className="dock-live-dot" data-testid="dock-voice-live-dot" aria-hidden="true" /> : null}
                {count > 0 ? <span className="dock-tab-count" data-testid={`dock-tab-${kind}-count`}>{count}</span> : null}
              </button>
            );
          })}
        </div>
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
      {shownKind === "all" || shownKind === "conversation" ? (
        <DockAllList
          dockScope={dockScope}
          kind={shownKind}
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
          onNewConversation={dockScope.chatHidden ? undefined : props.onNewConversation}
          onOpenRecord={openRecord}
          batch={shownKind === "all" ? batchSelection : undefined}
          onAddToMindmap={openMindmapForSingle}
        />
      ) : null}
      {shownKind === "note" ? (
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
        />
      ) : null}
      {shownKind === "voice" ? (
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
        />
      ) : null}
      {shownKind === "screenshot" ? (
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
          onNotice={s.setNotice}
          onError={s.setError}
        />
      ) : null}
    </div>
  );

  return (
    <div className="dock-panel" data-testid="dock-panel" data-active-tab={shownView} data-chat-hidden={dockScope.chatHidden ? "true" : "false"}>
      <header className="dock-scope-header" data-testid="dock-scope-header">
        <span className="dock-scope-badge" title={heading}>
          <ScopeIcon kind={dockScope.scope.kind} />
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

      {dockScope.chatHidden ? (
        <div className="dock-tabpanel" data-testid="dock-tabpanel-assets">{assets}</div>
      ) : (
        <>
          <div
            className="dock-tabs"
            role="tablist"
            aria-label={t("dock.tabs.label")}
            data-testid="dock-tabs"
            onKeyDown={onTabListKeyDown}
          >
            <button
              type="button"
              role="tab"
              id="dock-tab-chat"
              aria-selected={chatShown}
              aria-controls="dock-tabpanel-chat"
              tabIndex={chatShown ? 0 : -1}
              className={`dock-tab ${chatShown ? "is-active" : ""}`}
              data-testid="dock-tab-chat"
              onClick={() => onSelectTab("chat")}
            >
              <MessageSquare size={14} aria-hidden="true" />
              <span className="dock-tab-label">{t("dock.tab.chat")}</span>
            </button>
            <button
              type="button"
              role="tab"
              id="dock-tab-assets"
              aria-selected={!chatShown}
              aria-controls="dock-tabpanel-assets"
              tabIndex={chatShown ? -1 : 0}
              className={`dock-tab ${!chatShown ? "is-active" : ""}`}
              data-testid="dock-tab-assets"
              onClick={() => selectView(lastKind.current)}
            >
              <LayoutList size={14} aria-hidden="true" />
              <span className="dock-tab-label">{t("dock.tab.all")}</span>
              {chatShown && isRecording ? <span className="dock-live-dot" aria-hidden="true" /> : null}
              {allCount > 0 ? <span className="dock-tab-count" data-testid="dock-tab-assets-count">{allCount}</span> : null}
            </button>
          </div>
          <div
            id={chatShown ? "dock-tabpanel-chat" : "dock-tabpanel-assets"}
            role="tabpanel"
            aria-labelledby={chatShown ? "dock-tab-chat" : "dock-tab-assets"}
            className="dock-tabpanel"
            data-testid={chatShown ? "dock-tabpanel-chat" : "dock-tabpanel-assets"}
          >
            {chatShown ? (props.chatAway ? (
              <div className="dock-chat-away" data-testid="dock-chat-away">
                <p className="detail-muted">{t("popout.chat.away")}</p>
                <button type="button" className="secondary-button" data-testid="dock-chat-back" onClick={props.chatAway.onBack}>{t("popout.chat.back")}</button>
              </div>
            ) : props.chatPane) : assets}
          </div>
        </>
      )}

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
    </div>
  );
}
