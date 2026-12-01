import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Eye, Maximize2, MessageSquarePlus, Pencil, Plus, Trash2, X } from "lucide-react";
import type { ConversationScope, SessionRefView } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import { Modal } from "../components/modal.tsx";
import { asArray, attempt } from "../lib/api.ts";
import { isImeEvent } from "../lib/ime.ts";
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
  onSelectSession: (sessionId: string) => void | Promise<void>;
  onNewSession: () => void | Promise<void>;
  onRenameSession: (sessionId: string, title: string) => Promise<boolean>;
  onDeleteSession: (sessionId: string) => Promise<boolean>;
  onExpandToTab?: (sessionId: string, title: string) => void;
  onError: (message: string) => void;
}) {
  const { t, activeSession } = props;
  const [open, setOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<DockTopicItem[] | null>(null);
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
  const scopeResetKey = `${props.contextId ?? ""}|${scopeKind}|${scopeId}`;

  // Reset popover, cached history list, inline rename, and delete modal immediately when switching scopes.
  useEffect(() => {
    setOpen(false);
    setHistoryItems(null);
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

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isImeEvent(event) && !deleteTarget && !renamingId) {
        event.stopPropagation();
        setOpen(false);
      }
    };
    const onDown = (event: MouseEvent) => {
      if (deleteTarget) return;
      if (rootRef.current && event.target instanceof Node && !rootRef.current.contains(event.target)) {
        setOpen(false);
        setRenamingId(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open, deleteTarget, renamingId]);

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
                  </li>
                );
              })}
            </ul>
          )}
        </section>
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
 * Two-layer context reference strip rendered above the chat input box:
 * 1. Dismissible lightweight `正在看：作品名 · 位置 ×` chip when a media reader is open. Taken off, it stays as a faint
 *    `+ 正在看：…` chip, so what the next question carries can be put back with one click.
 * 2. Persisted `@` reference chip strip backed by `conversation.setRefs` (or pending refs before session creation).
 */
export function DockContextStrip(props: {
  t: T;
  watching?: { label: string; dismissed?: boolean; onDismiss: () => void; onRestore?: () => void } | null;
  refs: readonly SessionRefView[];
  onRemoveRef: (ref: SessionRefView) => void;
  /** Dates in the person's locale: a recording is named by when it was made. */
  formatDate?: (value: string) => string;
}) {
  const { t, watching, refs } = props;
  // A recording's stored name is the moment it was made (an ISO time): it is shown as "录音 <date>", never as the raw time.
  const refLabel = (ref: SessionRefView): string => (
    ref.kind === "recording" && ISO_TIME.test(ref.label) && props.formatDate
      ? t("dock.refs.recording", { time: props.formatDate(ref.label) })
      : ref.label
  );
  if (!watching && refs.length === 0) return null;
  return (
    <div className="dock-context-strip" data-testid="dock-context-strip">
      {watching?.dismissed ? (
        <button
          type="button"
          className="dock-watching-chip is-off"
          data-testid="dock-watching-restore"
          aria-label={t("dock.watching.restore", { label: watching.label })}
          title={t("dock.watching.restore", { label: watching.label })}
          onClick={watching.onRestore}
        >
          <Plus size={12} aria-hidden="true" />
          <span className="dock-watching-label">{t("dock.watching.prefix", { label: watching.label })}</span>
        </button>
      ) : watching ? (
        <span className="dock-watching-chip" data-testid="dock-watching-chip">
          <Eye size={12} aria-hidden="true" />
          <span className="dock-watching-label" title={watching.label}>{t("dock.watching.prefix", { label: watching.label })}</span>
          <button
            type="button"
            className="icon-button dock-chip-close"
            data-testid="dock-watching-dismiss"
            aria-label={t("dock.watching.dismiss")}
            title={t("dock.watching.dismiss")}
            onClick={watching.onDismiss}
          >
            <X size={11} aria-hidden="true" />
          </button>
        </span>
      ) : null}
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
