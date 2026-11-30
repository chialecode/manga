import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, AtSign, Check, ExternalLink, MapPin, Mic, Pencil, Search, Square, TextQuote, Trash2, X } from "lucide-react";
import type { ScopeRecordsFilter, SessionRefInput } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import type { DockScope } from "../agent-surface.ts";
import type { QuickCaptureHandle } from "../hooks/use-quick-capture.ts";
import { locatorLabel } from "../lib/chat-model.ts";
import { isImeEvent } from "../lib/ime.ts";
import { quoteTags, useQuoteTags } from "../lib/quote-tags.ts";
import { useReaderContext } from "../lib/reader-context.ts";
import { formatClock } from "../readers/video-model.ts";
import { useServices } from "../workspace/services.tsx";
import { useScopeRecords, type DockRecordFilterMode, type ScopeRecordItemView } from "./use-scope-records.ts";

type T = Translator["t"];

function NoteCard(props: {
  t: T;
  item: ScopeRecordItemView;
  formatDate: (value: string) => string;
  cited: boolean;
  onJump: (item: ScopeRecordItemView) => void;
  onOpen: (item: ScopeRecordItemView) => void;
  onEdit: (noteId: string, text: string) => Promise<boolean>;
  onDelete: (noteId: string) => Promise<boolean>;
  onCite: (item: ScopeRecordItemView) => void;
}) {
  const { t, item } = props;
  const bodyText = item.text ?? item.preview;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(bodyText);
  const [busy, setBusy] = useState(false);
  const [composing, setComposing] = useState(false);
  const sourceBadge = item.locator ? locatorLabel(t, item.locator, item.pageNumber ?? null) : null;
  const originLabel = [item.workTitle, item.resourceLabel].filter(Boolean).join(" · ");

  async function save() {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await props.onEdit(item.id, draft);
      if (ok) setEditing(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="dock-card dock-note-card" data-testid={`dock-note-card-${item.id}`}>
      <header className="dock-card-head">
        <strong className="dock-card-title truncate" title={item.title}>{item.title || t("chat.kind.note")}</strong>
        <time className="dock-card-time" dateTime={item.at}>{props.formatDate(item.at)}</time>
      </header>
      {(originLabel || sourceBadge) ? (
        <div className="dock-card-meta">
          {originLabel ? <span className="dock-card-origin truncate" title={originLabel}>{originLabel}</span> : null}
          {item.hasSource ? (
            <button
              type="button"
              className="bubble-source dock-source-btn"
              data-testid={`dock-note-jump-${item.id}`}
              title={t("chat.source.jump")}
              onClick={() => props.onJump(item)}
            >
              <MapPin size={11} aria-hidden="true" />
              <span>{sourceBadge || t("chat.source.jump")}</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {item.quote ? <blockquote className="bubble-quote">{item.quote}</blockquote> : null}
      {editing ? (
        <div className="bubble-edit">
          <textarea
            data-testid={`dock-note-edit-input-${item.id}`}
            value={draft}
            rows={3}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(event) => {
              if (isImeEvent(event, composing)) return;
              if (event.key === "Escape") { event.stopPropagation(); setEditing(false); setDraft(bodyText); }
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void save(); }
            }}
          />
          <div className="bubble-actions">
            <button type="button" className="primary-button dock-mini-btn" data-testid={`dock-note-edit-save-${item.id}`} disabled={busy} onClick={() => void save()}>{t("chat.save")}</button>
            <button type="button" className="secondary-button dock-mini-btn" onClick={() => { setEditing(false); setDraft(bodyText); }}>{t("chat.cancel")}</button>
          </div>
        </div>
      ) : bodyText ? (
        <p className="dock-card-text" data-testid={`dock-note-text-${item.id}`}>{bodyText}</p>
      ) : null}
      {!editing ? (
        <div className="dock-card-actions">
          <button
            type="button"
            className={`dock-card-btn ${props.cited ? "is-cited" : ""}`}
            data-testid={`dock-note-cite-${item.id}`}
            onClick={() => props.onCite(item)}
          >
            {props.cited ? <Check size={12} aria-hidden="true" /> : <AtSign size={12} aria-hidden="true" />}
            <span>{props.cited ? t("dock.cited") : t("dock.citeToChat")}</span>
          </button>
          <span className="flex-1" />
          <button
            type="button"
            className="icon-button dock-card-icon"
            data-testid={`dock-note-edit-${item.id}`}
            aria-label={t("chat.note.edit")}
            title={t("chat.note.edit")}
            onClick={() => { setDraft(bodyText); setEditing(true); }}
          >
            <Pencil size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button dock-card-icon"
            data-testid={`dock-note-open-${item.id}`}
            aria-label={t("dock.note.openFull")}
            title={t("dock.note.openFull")}
            onClick={() => props.onOpen(item)}
          >
            <ExternalLink size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button dock-card-icon dock-danger-icon"
            data-testid={`dock-note-delete-${item.id}`}
            aria-label={t("chat.note.delete")}
            title={t("chat.note.delete")}
            onClick={() => { void props.onDelete(item.id); }}
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </article>
  );
}

/**
 * Right-dock `笔记` tab: scope filtering (`全部` / `当前作品` / `当前集` logical unit), search,
 * note cards with source jump / inline edit / full-tab open / undoable delete / `引用到对话`,
 * and a dedicated zero-AI quick-note bottom composer supporting Right `Alt` dictation via native `<textarea>`.
 */
export function DockNotesTab(props: {
  dockScope: DockScope;
  quickCapture: QuickCaptureHandle;
  citedKeys: ReadonlySet<string>;
  onCiteToChat: (input: SessionRefInput, label: string) => void;
  recordsVersion: number;
  expandedDraft?: { text: string; nonce: number } | null;
  onConsumeExpandedDraft?: () => void;
}) {
  const s = useServices();
  const { t, i18n } = s;
  const { dockScope, quickCapture } = props;
  const [filterMode, setFilterMode] = useState<DockRecordFilterMode>("all");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [composing, setComposing] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const liveReader = useReaderContext();
  const activeTags = useQuoteTags(dockScope.resourceId ?? undefined);

  // Reset unavailable filter mode when scope/reader changes.
  const canFilterWork = Boolean(dockScope.workId);
  const canFilterUnit = Boolean(dockScope.resourceId);
  const effectiveMode: DockRecordFilterMode =
    filterMode === "unit" && !canFilterUnit ? (canFilterWork ? "work" : "all")
      : filterMode === "work" && !canFilterWork ? "all"
        : filterMode;

  useEffect(() => {
    if (!props.expandedDraft) return;
    if (props.expandedDraft.text.trim()) {
      setDraft((prev) => (prev.trim() ? `${prev}\n${props.expandedDraft!.text}` : props.expandedDraft!.text));
    }
    props.onConsumeExpandedDraft?.();
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [props.expandedDraft?.nonce]);

  const filter = useMemo<ScopeRecordsFilter>(() => ({
    mode: effectiveMode,
    ...(effectiveMode === "work" && dockScope.workId ? { workId: dockScope.workId } : {}),
    ...(effectiveMode === "unit" && dockScope.resourceId ? {
      resourceId: dockScope.resourceId,
      ...(dockScope.workId ? { workId: dockScope.workId } : {}),
    } : {}),
    type: "note",
    ...(query.trim() ? { q: query.trim() } : {}),
    limit: 100,
  }), [effectiveMode, dockScope.workId, dockScope.resourceId, query]);

  const { items, status, reload } = useScopeRecords(dockScope.scope, filter, {
    version: s.shelfKey + props.recordsVersion + s.listsVersion,
    conversationVersion: s.conversationVersion,
  });

  const liveLocationHint = useMemo(() => {
    if (!liveReader || !dockScope.resourceId || liveReader.resourceId !== dockScope.resourceId) return null;
    if (liveReader.kind === "video") return formatClock(liveReader.positionMs);
    if (liveReader.kind === "comic") return t("chat.source.page", { page: liveReader.pageNumber });
    return liveReader.partTitle || null;
  }, [liveReader, dockScope.resourceId, t]);

  const canSubmit = draft.trim().length > 0 || activeTags.length > 0;

  async function submitQuickNote() {
    if (!canSubmit || quickCapture.sending) return;
    const text = draft;
    const saved = await quickCapture.sendNote(text, { allowStandalone: true });
    if (saved) {
      setDraft("");
      void reload();
    }
  }

  return (
    <div className="dock-tab-pane" data-testid="dock-notes-pane">
      <div className="dock-toolbar" data-testid="dock-notes-filters">
        <div className="dock-filter-chips" role="group" aria-label={t("dock.filter.label")}>
          <button
            type="button"
            className={`dock-filter-chip ${effectiveMode === "all" ? "is-active" : ""}`}
            data-testid="dock-filter-all"
            aria-pressed={effectiveMode === "all"}
            onClick={() => setFilterMode("all")}
          >
            {t("dock.filter.all")}
          </button>
          {canFilterWork ? (
            <button
              type="button"
              className={`dock-filter-chip ${effectiveMode === "work" ? "is-active" : ""}`}
              data-testid="dock-filter-work"
              aria-pressed={effectiveMode === "work"}
              onClick={() => setFilterMode("work")}
            >
              {t("dock.filter.work")}
            </button>
          ) : null}
          {canFilterUnit ? (
            <button
              type="button"
              className={`dock-filter-chip ${effectiveMode === "unit" ? "is-active" : ""}`}
              data-testid="dock-filter-unit"
              aria-pressed={effectiveMode === "unit"}
              onClick={() => setFilterMode("unit")}
            >
              {t("dock.filter.unit")}
            </button>
          ) : null}
        </div>
        <label className="dock-search-wrap">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            className="dock-search-input"
            data-testid="dock-notes-search"
            value={query}
            placeholder={t("dock.notes.searchPlaceholder")}
            aria-label={t("dock.notes.searchPlaceholder")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>

      <div className="dock-scroll-list" data-testid="dock-notes-list">
        {status === "loading" && items.length === 0 ? (
          <p className="dock-empty detail-muted">{t("status.loading")}</p>
        ) : items.length === 0 ? (
          <p className="dock-empty detail-muted" data-testid="dock-notes-empty">{t("dock.notes.empty")}</p>
        ) : (
          items.map((item) => (
            <NoteCard
              key={item.id}
              t={t}
              item={item}
              formatDate={i18n.formatDate}
              cited={props.citedKeys.has(`note:${item.id}`)}
              onJump={(note) => { void s.open.noteSource(note.id); }}
              onOpen={(note) => s.open.note(note.id, undefined, { title: note.title })}
              onEdit={async (noteId, text) => {
                const ok = await quickCapture.editNote(noteId, text);
                if (ok) void reload();
                return ok;
              }}
              onDelete={async (noteId) => {
                const ok = await quickCapture.deleteNote(noteId);
                if (ok) void reload();
                return ok;
              }}
              onCite={(note) => props.onCiteToChat(
                { kind: "note", targetId: note.id, ...(note.workId ? { workId: note.workId } : {}) },
                note.title || note.preview || t("chat.kind.note"),
              )}
            />
          ))
        )}
      </div>

      <div className="dock-bottom-bar dock-note-composer" data-testid="dock-note-composer">
        {(activeTags.length > 0 || liveLocationHint) ? (
          <div className="dock-note-anchor-row">
            {activeTags.map((tag) => (
              <span key={tag.id} className="chat-tag" data-testid={`dock-note-tag-${tag.kind}`}>
                <TextQuote size={11} aria-hidden="true" />
                <span className="chat-tag-label">{tag.label}</span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("chat.tag.remove")}
                  onClick={() => quoteTags.remove(tag.id)}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            ))}
            {activeTags.length === 0 && liveLocationHint ? (
              <span className="dock-anchor-pill" data-testid="dock-note-anchor-pill">
                <MapPin size={11} aria-hidden="true" />
                <span>{liveLocationHint}</span>
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="dock-note-input-box">
          <textarea
            ref={inputRef}
            className="dock-note-textarea"
            data-testid="dock-note-input"
            rows={2}
            value={draft}
            placeholder={t("chat.placeholder.note")}
            aria-label={t("chat.placeholder.note")}
            onChange={(event) => setDraft(event.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !isImeEvent(event, composing)) {
                event.preventDefault();
                void submitQuickNote();
              }
            }}
          />
          <div className="dock-note-input-actions">
            <span className="dock-note-hint detail-muted">{t("dock.notes.inputHint")}</span>
            <span className="flex-1" />
            {s.voiceOn && s.dictation ? (
              <button
                type="button"
                className="icon-button chat-mic"
                data-testid="dock-note-dictation"
                data-mode="dictation"
                aria-pressed={s.dictation.active}
                aria-label={s.dictation.active ? t("dictation.micAskStop") : t("dictation.micAskStart")}
                title={s.dictation.active ? t("dictation.micAskStop") : t("dictation.micAskStart")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => s.dictation!.toggleFromButton(inputRef.current, dockScope.workId)}
              >
                {s.dictation.active ? <Square size={14} aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
              </button>
            ) : null}
            <button
              type="button"
              className="chat-send"
              data-testid="dock-note-save"
              aria-label={t("chat.send.note")}
              title={t("chat.send.note")}
              disabled={!canSubmit || quickCapture.sending}
              onClick={() => void submitQuickNote()}
            >
              <ArrowUp size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
