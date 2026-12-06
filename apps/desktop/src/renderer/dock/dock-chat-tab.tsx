import { useEffect, useMemo, useRef, useState } from "react";
import { AtSign, Check, ChevronDown, Eye, FolderInput, FolderPlus, Maximize2, MessageSquarePlus, Pencil, Trash2, X } from "lucide-react";
import type { ConversationScope, SessionRefView, StreamItem } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import { Modal } from "../components/modal.tsx";
import { asArray, attempt } from "../lib/api.ts";
import { isImeEvent } from "../lib/ime.ts";
import { isNodeLike, windowOf } from "../lib/popout.tsx";
import { RefKindIcon, refKindLabel } from "./mention-picker.tsx";

type T = Translator["t"];

export type DockTopicItem = {
  sessionId: string;
  title: string;
  excerpt: string;
  runCount: number;
  updatedAt: string;
  isCurrent?: boolean;
};

export type ActiveConversationInfo = {
  sessionId: string;
  title: string;
  runCount?: number;
  updatedAt?: string;
};

/**
 * In-dock conversation topic bar and switcher popover.
 * Lets the user browse, switch, create, inline-rename, and delete conversations in the current `ConversationScope`
 * right inside the right dock WITHOUT disturbing the active anime/manga/novel tab in the main panel.
 */
export function DockTopicBar(props: {
  t: T;
  contextId: string | null;
  scope: ConversationScope;
  activeSession: ActiveConversationInfo | null;
  fallbackTitle: string;
  version: number;
  formatDate: (value: string) => string;
  /** Focused work id when viewing a work inside a project: surfaces that work's outside-project conversations (A-157 / #191). */
  workId?: string | null;
  /** Focused resource id when viewing a standalone ungrouped file inside a project (A-152 / #191). */
  resourceId?: string | null;
  /** Whether the Projects module is enabled (guards promote/move-to-project actions). */
  canProjects?: boolean;
  onSelectSession: (sessionId: string) => void | Promise<void>;
  onNewSession: () => void | Promise<void>;
  onRenameSession: (sessionId: string, title: string) => Promise<boolean>;
  onDeleteSession: (sessionId: string) => Promise<boolean>;
  onExpandToTab?: (sessionId: string, title: string) => void;
  onCiteWorkSession?: (sessionId: string, title: string, workId?: string) => void | Promise<void>;
  onMoveWorkSessionToProject?: (sessionId: string, title: string) => Promise<boolean>;
  onPromoteToProject?: (sessionId: string, title: string) => Promise<boolean>;
  onMoveToProject?: (sessionId: string, projectId: string, projectName: string) => Promise<boolean>;
  onError: (message: string) => void;
}) {
  const { t, activeSession } = props;
  const [open, setOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<DockTopicItem[] | null>(null);
  const [workTopics, setWorkTopics] = useState<DockTopicItem[] | null>(null);
  const [workTitle, setWorkTitle] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<{ sessionId: string; title: string; workId?: string } | null>(null);
  const [previewItems, setPreviewItems] = useState<Array<{ id: string; kind: "user" | "agent"; text: string }> | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [activeProjects, setActiveProjects] = useState<Array<{ id: string; name: string }> | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [composing, setComposing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ sessionId: string; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const onErrorRef = useRef(props.onError);
  onErrorRef.current = props.onError;

  const scopeKind = props.scope.kind;
  const scopeId = props.scope.kind === "global" ? "" : props.scope.id;
  const bridgeScope: ConversationScope | null = scopeKind === "project"
    ? (props.workId ? { kind: "work", id: props.workId } : props.resourceId ? { kind: "resource", id: props.resourceId } : null)
    : null;
  const bridgeKey = bridgeScope ? `${bridgeScope.kind}:${bridgeScope.id}` : "";
  const scopeResetKey = `${props.contextId ?? ""}|${scopeKind}|${scopeId}|${bridgeKey}`;
  const isOutsideWork = Boolean(props.canProjects && (scopeKind === "work" || scopeKind === "resource"));
  const showWorkBridge = Boolean(bridgeScope);

  // Reset popover, cached history list, inline rename, and modals immediately when switching scopes.
  useEffect(() => {
    setOpen(false);
    setHistoryItems(null);
    setWorkTopics(null);
    setWorkTitle(null);
    setPreviewTarget(null);
    setPreviewItems(null);
    setMovingId(null);
    setRenamingId(null);
    setRenameDraft("");
    setDeleteTarget(null);
  }, [scopeResetKey]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void attempt<{ current?: string | null; items?: DockTopicItem[] }>("conversation.history", {
      scope: props.scope,
      contextId: props.contextId,
      limit: 50,
    }).then((result) => {
      if (!live) return;
      if (result.ok) setHistoryItems(asArray<DockTopicItem>(result.value.items));
      else onErrorRef.current(result.error.message);
    });
    return () => { live = false; };
  }, [open, props.contextId, scopeKind, scopeId, props.version, activeSession?.sessionId]);

  // Inside a project viewing a work or standalone file, also fetch its outside-project ("最近") conversations for view / cite / one-click move (A-152, A-157, #191).
  useEffect(() => {
    if (!open || !bridgeScope) {
      if (!showWorkBridge) { setWorkTopics(null); setWorkTitle(null); }
      return;
    }
    let live = true;
    void Promise.all([
      attempt<{ conversation?: (Omit<DockTopicItem, "excerpt"> & { excerpt?: string }) | null }>("conversation.current", { scope: bridgeScope, contextId: null }),
      attempt<{ items?: DockTopicItem[]; scopeLabel?: string | null }>("conversation.history", { scope: bridgeScope, contextId: null, limit: 50 }),
    ]).then(([cur, hist]) => {
      if (!live) return;
      if (!hist.ok) { setWorkTopics([]); return; }
      const others = asArray<DockTopicItem>(hist.value.items);
      const head = cur.ok ? cur.value.conversation : null;
      const combined = head && !others.some((item) => item.sessionId === head.sessionId)
        ? [{ ...head, excerpt: head.excerpt ?? "", runCount: head.runCount ?? 0 }, ...others]
        : others;
      setWorkTitle(hist.value.scopeLabel ?? null);
      setWorkTopics(combined);
    });
    return () => { live = false; };
  }, [open, showWorkBridge, bridgeKey, props.version]);

  useEffect(() => {
    if (!movingId) return;
    let live = true;
    void attempt<{ projects?: Array<{ id: string; name: string }> }>("project.list", { status: "active" }).then((res) => {
      if (!live) return;
      setActiveProjects(res.ok ? asArray<{ id: string; name: string }>(res.value.projects) : []);
    });
    return () => { live = false; };
  }, [movingId]);

  useEffect(() => {
    if (!previewTarget) { setPreviewItems(null); return; }
    let live = true;
    void attempt<{ items?: StreamItem[] }>("session.stream", { sessionId: previewTarget.sessionId, limit: 40 }).then((res) => {
      if (!live) return;
      if (!res.ok) { onErrorRef.current(res.error.message); setPreviewItems([]); return; }
      const turns = asArray<StreamItem>(res.value.items)
        .filter((item): item is Extract<StreamItem, { kind: "user" | "agent" }> => item.kind === "user" || item.kind === "agent")
        .map((item) => ({ id: item.id, kind: item.kind, text: item.text }));
      setPreviewItems(turns);
    });
    return () => { live = false; };
  }, [previewTarget]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isImeEvent(event) && !deleteTarget && !previewTarget && !renamingId) {
        event.stopPropagation();
        setOpen(false);
        setMovingId(null);
      }
    };
    const onDown = (event: MouseEvent) => {
      if (deleteTarget || previewTarget) return;
      if (rootRef.current && isNodeLike(event.target) && !rootRef.current.contains(event.target)) {
        setOpen(false);
        setRenamingId(null);
        setMovingId(null);
      }
    };
    // In the window the list is shown in: the app window, or 对话's own (A-149).
    const view = windowOf(rootRef.current);
    view.addEventListener("keydown", onKey, true);
    view.addEventListener("mousedown", onDown);
    return () => {
      view.removeEventListener("keydown", onKey, true);
      view.removeEventListener("mousedown", onDown);
    };
  }, [open, deleteTarget, previewTarget, renamingId]);

  // Combine active session + history items into one unified list of ALL conversations in this scope.
  const allTopics = useMemo<DockTopicItem[]>(() => {
    const seen = new Set<string>();
    const list: DockTopicItem[] = [];
    if (activeSession) {
      seen.add(activeSession.sessionId);
      const fromHist = historyItems?.find((item) => item.sessionId === activeSession.sessionId);
      list.push({
        sessionId: activeSession.sessionId,
        title: activeSession.title || fromHist?.title || t("conversation.current"),
        excerpt: fromHist?.excerpt ?? "",
        runCount: activeSession.runCount ?? fromHist?.runCount ?? 0,
        updatedAt: activeSession.updatedAt ?? fromHist?.updatedAt ?? new Date().toISOString(),
        isCurrent: true,
      });
    }
    for (const item of historyItems ?? []) {
      if (seen.has(item.sessionId)) continue;
      seen.add(item.sessionId);
      list.push({ ...item, isCurrent: false });
    }
    return list;
  }, [activeSession, historyItems, t]);

  const displayTitle = activeSession?.title || props.fallbackTitle || t("conversation.current");

  async function submitRename(sessionId: string) {
    const trimmed = renameDraft.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const ok = await props.onRenameSession(sessionId, trimmed);
      if (ok) setRenamingId(null);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || busy) return;
    setBusy(true);
    try {
      const ok = await props.onDeleteSession(deleteTarget.sessionId);
      if (ok) {
        setHistoryItems((prev) => (prev ? prev.filter((item) => item.sessionId !== deleteTarget.sessionId) : prev));
        setDeleteTarget(null);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dock-topic-bar conversation-bar conversation-bar-compact" ref={rootRef} data-testid="conversation-bar">
      <button
        type="button"
        className="dock-topic-trigger"
        data-testid="conversation-history"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t("dock.chat.switchTopic")}
        title={displayTitle}
        onClick={() => setOpen((value) => !value)}
      >
        <strong className="conversation-title truncate" data-testid="conversation-title">{displayTitle}</strong>
        <ChevronDown size={14} className="dock-topic-chevron" aria-hidden="true" />
      </button>
      <div className="dock-topic-actions">
        {isOutsideWork && activeSession && props.onPromoteToProject ? (
          <button
            type="button"
            className="icon-button dock-topic-icon-btn"
            data-testid="dock-chat-promote-project"
            aria-label={t("dock.chat.promoteProject")}
            title={t("dock.chat.promoteProject")}
            disabled={busy}
            onClick={() => {
              setOpen(false);
              setBusy(true);
              void props.onPromoteToProject!(activeSession.sessionId, displayTitle).finally(() => setBusy(false));
            }}
          >
            <FolderPlus size={14} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          className="icon-button dock-topic-icon-btn"
          data-testid="conversation-new"
          aria-label={t("conversation.new")}
          title={t("conversation.newHint")}
          onClick={() => { setOpen(false); void props.onNewSession(); }}
        >
          <MessageSquarePlus size={15} aria-hidden="true" />
        </button>
        {activeSession && props.onExpandToTab ? (
          <button
            type="button"
            className="icon-button dock-topic-icon-btn"
            data-testid="dock-chat-expand"
            aria-label={t("dock.chat.expandTab")}
            title={t("dock.chat.expandTab")}
            onClick={() => { setOpen(false); props.onExpandToTab!(activeSession.sessionId, displayTitle); }}
          >
            <Maximize2 size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {open ? (
        <section className="conversation-panel dock-topic-popover" role="dialog" aria-label={t("dock.chat.topicList")} data-testid="conversation-panel">
          <header>
            <h3>{t("dock.chat.topicList")}</h3>
            <div className="dock-topic-popover-head-actions">
              <button
                type="button"
                className="link-button"
                data-testid="dock-topic-new-in-list"
                onClick={() => { setOpen(false); void props.onNewSession(); }}
              >
                {t("dock.chat.newTopicShort")}
              </button>
              <button type="button" className="link-button" data-testid="conversation-panel-close" onClick={() => setOpen(false)}>
                {t("conversation.close")}
              </button>
            </div>
          </header>
          {historyItems === null && !activeSession ? (
            <p className="detail-muted">{t("status.loading")}</p>
          ) : allTopics.length === 0 ? (
            <p className="detail-muted" data-testid="conversation-empty">{t("conversation.historyEmpty")}</p>
          ) : (
            <ul className="dock-topic-list">
              {allTopics.map((item) => {
                const isRenaming = renamingId === item.sessionId;
                return (
                  <li key={item.sessionId} className={`dock-topic-row ${item.isCurrent ? "is-current" : ""}`}>
                    {isRenaming ? (
                      <div className="dock-topic-rename-row">
                        <input
                          type="text"
                          className="dock-topic-rename-input"
                          data-testid={`dock-chat-rename-input-${item.sessionId}`}
                          value={renameDraft}
                          autoFocus
                          aria-label={t("dock.chat.rename")}
                          onChange={(event) => setRenameDraft(event.target.value)}
                          onCompositionStart={() => setComposing(true)}
                          onCompositionEnd={() => setComposing(false)}
                          onKeyDown={(event) => {
                            if (isImeEvent(event, composing)) return;
                            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setRenamingId(null); }
                            if (event.key === "Enter") { event.preventDefault(); void submitRename(item.sessionId); }
                          }}
                        />
                        <button
                          type="button"
                          className="primary-button dock-mini-btn"
                          data-testid={`dock-chat-rename-save-${item.sessionId}`}
                          disabled={busy || !renameDraft.trim()}
                          onClick={() => void submitRename(item.sessionId)}
                        >
                          {t("chat.save")}
                        </button>
                        <button type="button" className="secondary-button dock-mini-btn" onClick={() => setRenamingId(null)}>
                          {t("chat.cancel")}
                        </button>
                      </div>
                    ) : (
                      <div className="dock-topic-entry">
                        <button
                          type="button"
                          className="dock-topic-select"
                          data-testid={`conversation-item-${item.sessionId}`}
                          aria-current={item.isCurrent ? "true" : undefined}
                          title={t("conversation.continue")}
                          onClick={() => {
                            setOpen(false);
                            if (!item.isCurrent) void props.onSelectSession(item.sessionId);
                          }}
                        >
                          <span className="conversation-item-head">
                            <span className="dock-topic-name-wrap">
                              {item.isCurrent ? <Check size={12} className="dock-topic-check" aria-hidden="true" /> : null}
                              <strong className="truncate">{item.title}</strong>
                            </span>
                            <time dateTime={item.updatedAt}>{props.formatDate(item.updatedAt)}</time>
                          </span>
                          {item.excerpt ? <span className="conversation-item-excerpt detail-muted">{item.excerpt}</span> : null}
                          <span className="conversation-item-meta detail-muted">
                            {item.isCurrent ? t("dock.chat.currentBadge") : null}
                            {item.isCurrent ? " · " : ""}
                            {t("conversation.messages", { n: item.runCount })}
                          </span>
                        </button>
                        <div className="dock-topic-item-tools">
                          {isOutsideWork && props.onPromoteToProject ? (
                            <button
                              type="button"
                              className="icon-button"
                              data-testid={`dock-topic-promote-${item.sessionId}`}
                              aria-label={t("dock.chat.promoteProject")}
                              title={t("dock.chat.promoteProject")}
                              disabled={busy}
                              onClick={(event) => {
                                event.stopPropagation();
                                setOpen(false);
                                setBusy(true);
                                void props.onPromoteToProject!(item.sessionId, item.title).finally(() => setBusy(false));
                              }}
                            >
                              <FolderPlus size={13} aria-hidden="true" />
                            </button>
                          ) : null}
                          {isOutsideWork && props.onMoveToProject ? (
                            <button
                              type="button"
                              className="icon-button"
                              data-testid={`dock-topic-move-${item.sessionId}`}
                              aria-label={t("dock.chat.moveToProject")}
                              title={t("dock.chat.moveToProject")}
                              disabled={busy}
                              onClick={(event) => {
                                event.stopPropagation();
                                setMovingId((prev) => (prev === item.sessionId ? null : item.sessionId));
                              }}
                            >
                              <FolderInput size={13} aria-hidden="true" />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="icon-button"
                            data-testid={`dock-chat-rename-${item.sessionId}`}
                            aria-label={t("dock.chat.rename")}
                            title={t("dock.chat.rename")}
                            onClick={(event) => {
                              event.stopPropagation();
                              setRenameDraft(item.title);
                              setRenamingId(item.sessionId);
                            }}
                          >
                            <Pencil size={13} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="icon-button dock-danger-icon"
                            data-testid={`dock-chat-delete-${item.sessionId}`}
                            aria-label={t("dock.chat.delete")}
                            title={t("dock.chat.delete")}
                            onClick={(event) => {
                              event.stopPropagation();
                              setDeleteTarget({ sessionId: item.sessionId, title: item.title });
                            }}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    )}
                    {movingId === item.sessionId && props.onMoveToProject ? (
                      <div className="dock-topic-move-picker" data-testid={`dock-topic-move-list-${item.sessionId}`}>
                        {activeProjects === null ? (
                          <span className="detail-muted">{t("status.loading")}</span>
                        ) : activeProjects.length === 0 ? (
                          <span className="detail-muted">{t("dock.chat.moveNoProjects")}</span>
                        ) : activeProjects.map((project) => (
                          <button
                            key={project.id}
                            type="button"
                            className="secondary-button dock-mini-btn"
                            data-testid={`dock-topic-move-${item.sessionId}-to-${project.id}`}
                            disabled={busy}
                            onClick={() => {
                              setBusy(true);
                              void props.onMoveToProject!(item.sessionId, project.id, project.name).then((ok) => {
                                if (ok) {
                                  setMovingId(null);
                                  setHistoryItems((prev) => (prev ? prev.filter((row) => row.sessionId !== item.sessionId) : prev));
                                  setOpen(false);
                                }
                              }).finally(() => setBusy(false));
                            }}
                          >
                            {project.name}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {showWorkBridge && props.workId && workTopics && workTopics.length > 0 ? (
            <div className="dock-work-topics" data-testid="dock-work-topics">
              <div className="dock-work-topics-head">
                <h4>{workTitle ? t("dock.chat.workTopicsTitle", { title: workTitle }) : t("dock.chat.workTopicsDefault")}</h4>
                <p className="detail-muted">{t("dock.chat.workTopicsHint")}</p>
              </div>
              <ul className="dock-topic-list dock-work-topics-list">
                {workTopics.map((item) => (
                  <li key={item.sessionId} className="dock-topic-row dock-work-topic-row" data-testid={`dock-work-topic-${item.sessionId}`}>
                    <div className="dock-work-topic-body">
                      <span className="conversation-item-head">
                        <strong className="truncate">{item.title}</strong>
                        <time dateTime={item.updatedAt}>{props.formatDate(item.updatedAt)}</time>
                      </span>
                      {item.excerpt ? <span className="conversation-item-excerpt detail-muted">{item.excerpt}</span> : null}
                      <span className="conversation-item-meta detail-muted">{t("conversation.messages", { n: item.runCount })}</span>
                    </div>
                    <div className="dock-work-topic-actions">
                      <button
                        type="button"
                        className="secondary-button dock-mini-btn"
                        data-testid={`dock-work-topic-view-${item.sessionId}`}
                        onClick={() => setPreviewTarget({ sessionId: item.sessionId, title: item.title, ...(props.workId ? { workId: props.workId } : {}) })}
                      >
                        <Eye size={11} aria-hidden="true" />
                        <span>{t("dock.chat.workTopicView")}</span>
                      </button>
                      {props.onCiteWorkSession ? (
                        <button
                          type="button"
                          className="secondary-button dock-mini-btn"
                          data-testid={`dock-work-topic-cite-${item.sessionId}`}
                          disabled={busy}
                          onClick={() => {
                            setOpen(false);
                            void props.onCiteWorkSession!(item.sessionId, item.title, props.workId ?? undefined);
                          }}
                        >
                          <AtSign size={11} aria-hidden="true" />
                          <span>{t("dock.chat.workTopicCite")}</span>
                        </button>
                      ) : null}
                      {props.onMoveWorkSessionToProject ? (
                        <button
                          type="button"
                          className="primary-button dock-mini-btn"
                          data-testid={`dock-work-topic-move-${item.sessionId}`}
                          disabled={busy}
                          onClick={() => {
                            setBusy(true);
                            void props.onMoveWorkSessionToProject!(item.sessionId, item.title).then((ok) => {
                              if (ok) {
                                setWorkTopics((prev) => (prev ? prev.filter((row) => row.sessionId !== item.sessionId) : prev));
                                setOpen(false);
                              }
                            }).finally(() => setBusy(false));
                          }}
                        >
                          <FolderInput size={11} aria-hidden="true" />
                          <span>{t("dock.chat.workTopicMove")}</span>
                        </button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      {previewTarget ? (
        <Modal
          testId="dock-work-topic-preview"
          title={previewTarget.title}
          closeLabel={t("common.close")}
          onClose={() => { if (!busy) setPreviewTarget(null); }}
        >
          <div className="dock-work-preview-body" data-testid="dock-work-topic-preview-body">
            {previewItems === null ? (
              <p className="detail-muted">{t("status.loading")}</p>
            ) : previewItems.length === 0 ? (
              <p className="detail-muted">{t("dock.chat.workTopicPreviewEmpty")}</p>
            ) : (
              <ul className="dock-work-preview-list">
                {previewItems.map((msg) => (
                  <li key={msg.id} className={`dock-work-preview-msg is-${msg.kind}`}>
                    <p>{msg.text}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="msettings-actions mt-3">
            {props.onCiteWorkSession ? (
              <button
                type="button"
                className="secondary-button"
                data-testid="dock-work-preview-cite"
                disabled={busy}
                onClick={() => {
                  const tgt = previewTarget;
                  setPreviewTarget(null);
                  setOpen(false);
                  void props.onCiteWorkSession!(tgt.sessionId, tgt.title, tgt.workId);
                }}
              >
                {t("dock.chat.workTopicCite")}
              </button>
            ) : null}
            {props.onMoveWorkSessionToProject ? (
              <button
                type="button"
                className="primary-button"
                data-testid="dock-work-preview-move"
                disabled={busy}
                onClick={() => {
                  const tgt = previewTarget;
                  setBusy(true);
                  void props.onMoveWorkSessionToProject!(tgt.sessionId, tgt.title).then((ok) => {
                    if (ok) {
                      setWorkTopics((prev) => (prev ? prev.filter((row) => row.sessionId !== tgt.sessionId) : prev));
                      setPreviewTarget(null);
                      setOpen(false);
                    }
                  }).finally(() => setBusy(false));
                }}
              >
                {t("dock.chat.workTopicMove")}
              </button>
            ) : null}
            <button type="button" className="secondary-button" disabled={busy} onClick={() => setPreviewTarget(null)}>
              {t("conversation.close")}
            </button>
          </div>
        </Modal>
      ) : null}

      {deleteTarget ? (
        <Modal
          testId="dock-chat-delete-confirm"
          title={t("dock.chat.deleteTitle", { title: deleteTarget.title })}
          closeLabel={t("common.close")}
          onClose={() => { if (!busy) setDeleteTarget(null); }}
        >
          <p className="dock-delete-reassure" data-testid="dock-chat-delete-reassure">{t("dock.chat.deleteReassure")}</p>
          <div className="msettings-actions mt-3">
            <button
              type="button"
              className="danger-button"
              data-testid="dock-chat-delete-ok"
              disabled={busy}
              onClick={() => void confirmDelete()}
            >
              {t("dock.chat.deleteConfirm")}
            </button>
            <button
              type="button"
              className="secondary-button"
              data-testid="dock-chat-delete-cancel"
              disabled={busy}
              onClick={() => setDeleteTarget(null)}
            >
              {t("chat.cancel")}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * The conversation's `@` references above the chat input box, backed by `conversation.setRefs` (or pending refs before the
 * session exists). What the person is watching is not a chip here: it is the pointer button in the composer's bar (A-146).
 */
export function DockContextStrip(props: {
  t: T;
  refs: readonly SessionRefView[];
  onRemoveRef: (ref: SessionRefView) => void;
  /** Dates in the person's locale: a recording is named by when it was made. */
  formatDate?: (value: string) => string;
}) {
  const { t, refs } = props;
  // A recording's stored name is the moment it was made (an ISO time): it is shown as "录音 <date>", never as the raw time.
  const refLabel = (ref: SessionRefView): string => (
    ref.kind === "recording" && ISO_TIME.test(ref.label) && props.formatDate
      ? t("dock.refs.recording", { time: props.formatDate(ref.label) })
      : ref.label
  );
  if (refs.length === 0) return null;
  return (
    <div className="dock-context-strip" data-testid="dock-context-strip">
      {refs.length > 0 ? (
        <ul className="dock-refs-strip" data-testid="dock-refs-strip" aria-label={t("dock.refs.label")}>
          {refs.map((ref) => (
            <li
              key={`${ref.kind}:${ref.targetId}`}
              className={`dock-ref-chip ${ref.available ? "" : "is-unavailable"}`}
              data-testid={`dock-ref-${ref.kind}-${ref.targetId}`}
            >
              <RefKindIcon kind={ref.kind} size={11} />
              <span className="dock-ref-label" title={`${refKindLabel(t, ref.kind)} · ${refLabel(ref)}`}>@{refLabel(ref)}</span>
              <button
                type="button"
                className="icon-button dock-chip-close"
                data-testid={`dock-ref-remove-${ref.kind}-${ref.targetId}`}
                aria-label={t("dock.refs.remove", { label: refLabel(ref) })}
                title={t("dock.refs.remove", { label: refLabel(ref) })}
                onClick={() => props.onRemoveRef(ref)}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
