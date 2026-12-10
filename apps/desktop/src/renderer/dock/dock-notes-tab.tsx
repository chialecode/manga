import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUp, AtSign, Check, ExternalLink, MapPin, Mic, Network, Pencil, Scissors, Search, Square, TextQuote, Trash2, X } from "lucide-react";
import type { SessionRefInput } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import type { DockScope } from "../agent-surface.ts";
import type { MindmapInsertItem } from "../components/add-to-mindmap.tsx";
import { AddToRoughcut } from "../components/add-to-roughcut.tsx";
import { captureBridge } from "../lib/capture-bridge.ts";
import type { QuickCaptureHandle } from "../hooks/use-quick-capture.ts";
import { locatorLabel } from "../lib/chat-model.ts";
import { isImeEvent } from "../lib/ime.ts";
import { quoteTags, useQuoteTags } from "../lib/quote-tags.ts";
import { useReaderContext } from "../lib/reader-context.ts";
import { formatClock } from "../readers/video-model.ts";
import { useServices } from "../workspace/services.tsx";
import type { BatchRecordRef, DockBatchSelection } from "./dock-batch-bar.tsx";
import { creativeRecordFromScopeItem, type DockCreativeInsert } from "./dock-creative-insert.ts";
import { CreativeInsertButton, recordsFilter, useCardFocus, type DockCardFocus, type DockRoughcutTarget } from "./dock-shared.tsx";
import { TagStrip } from "./tag-picker.tsx";
import { useScopeRecords, type DockRecordFilterMode, type ScopeRecordItemView } from "./use-scope-records.ts";

type T = Translator["t"];

function NoteCard(props: {
  t: T;
  item: ScopeRecordItemView;
  formatDate: (value: string) => string;
  cited: boolean;
  focused?: boolean;
  onJump: (item: ScopeRecordItemView) => void;
  onOpen: (item: ScopeRecordItemView) => void;
  onEdit: (noteId: string, text: string) => Promise<boolean>;
  onTag: (noteId: string, tags: string[]) => Promise<boolean>;
  onSelectTag?: (tag: string) => void;
  onDelete: (noteId: string) => Promise<boolean>;
  onCite: (item: ScopeRecordItemView) => void;
  onAddToMindmap?: (item: ScopeRecordItemView) => void;
  onAddToRoughcut?: (target: DockRoughcutTarget) => void;
  creativeInsert?: DockCreativeInsert;
  batchMode?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
}) {
  const { t, item } = props;
  const bodyText = item.text ?? item.preview;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(bodyText);
  const [busy, setBusy] = useState(false);
  const [composing, setComposing] = useState(false);
  const sourceBadge = item.locator ? locatorLabel(t, item.locator, item.pageNumber ?? null) : null;
  const temporalAnchor = item.resourceId && item.locator?.kind === "temporal" ? item.locator : null;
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
    <article className={`dock-card dock-note-card${props.selected ? " is-selected" : ""}`} data-testid={`dock-note-card-${item.id}`} data-focused={props.focused ? "true" : undefined}>
      <header className="dock-card-head">
        {props.batchMode ? (
          <input
            type="checkbox"
            className="dock-batch-check"
            data-testid={`dock-batch-check-note-${item.id}`}
            checked={Boolean(props.selected)}
            aria-label={t("dock.batch.selectItem", { title: item.title || t("chat.kind.note") })}
            onChange={() => props.onToggleSelect?.()}
          />
        ) : null}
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
          {item.workTitle ? (
            <p className="dock-note-shared-hint" role="status" data-testid={`dock-note-shared-hint-${item.id}`}>
              {t("notes.sharedWorkBanner", { title: item.workTitle })}
            </p>
          ) : null}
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
        <TagStrip
          t={t}
          tags={item.tags}
          testIdPrefix={`dock-note-tag-${item.id}`}
          onSelectTag={props.onSelectTag}
          onChange={(next) => props.onTag(item.id, next)}
        />
      ) : null}
      {!editing ? (
        <div className="dock-card-actions">
          {props.creativeInsert ? (
            <CreativeInsertButton
              t={t}
              creative={props.creativeInsert}
              record={creativeRecordFromScopeItem(t, item)}
              testId={`dock-note-creative-${item.id}`}
            />
          ) : null}
          <button
            type="button"
            className={`dock-card-btn ${props.cited ? "is-cited" : ""}`}
            title={props.cited ? t("dock.uncite") : undefined}
            data-testid={`dock-note-cite-${item.id}`}
            onClick={() => props.onCite(item)}
          >
            {props.cited ? <Check size={12} aria-hidden="true" /> : <AtSign size={12} aria-hidden="true" />}
            <span>{props.cited ? t("dock.cited") : t("dock.citeToChat")}</span>
          </button>
          <span className="flex-1" />
          {props.onAddToRoughcut && temporalAnchor ? (
            <button
              type="button"
              className="icon-button dock-card-icon"
              data-testid={`dock-note-roughcut-${item.id}`}
              aria-label={t("roughcut.add")}
              title={t("roughcut.add")}
              onClick={() => {
                const startMs = Math.max(0, Math.round(temporalAnchor.startMs));
                const hasRange = typeof temporalAnchor.endMs === "number" && temporalAnchor.endMs > temporalAnchor.startMs;
                const interval = hasRange
                  ? { startMs, endMs: Math.round(temporalAnchor.endMs!) }
                  : { startMs: Math.max(0, startMs - 3000), endMs: startMs + 7000 };
                props.onAddToRoughcut!({
                  resourceId: item.resourceId!,
                  revisionId: item.resourceRevisionId ?? null,
                  title: item.title || item.resourceLabel || t("chat.kind.note"),
                  durationMs: null,
                  currentMs: startMs,
                  interval,
                });
              }}
            >
              <Scissors size={13} aria-hidden="true" />
            </button>
          ) : null}
          {props.onAddToMindmap ? (
            <button
              type="button"
              className="icon-button dock-card-icon"
              data-testid={`dock-note-mindmap-${item.id}`}
              aria-label={t("mindmap.insert.action")}
              title={t("mindmap.insert.action")}
              onClick={() => props.onAddToMindmap!(item)}
            >
              <Network size={13} aria-hidden="true" />
            </button>
          ) : null}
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
 * The zero-AI quick-note box at the bottom of the dock's `笔记` view and of its `全部` list: shows what the note will be
 * anchored to (quote tags or the live reader position), saves on `Enter` (never while an input method composes) and
 * takes Right `Alt` dictation through its native `<textarea>`. `extraActions` stand before the save button.
 */
export function QuickNoteComposer(props: {
  dockScope: DockScope;
  quickCapture: QuickCaptureHandle;
  /** Shows the dictation microphone (the `全部` list leaves dictation to Right `Alt`, so its recording button is the only microphone there). */
  dictation?: boolean;
  extraActions?: ReactNode;
  onSaved?: () => void;
}) {
  const s = useServices();
  const { t } = s;
  const { dockScope, quickCapture } = props;
  const [draft, setDraft] = useState("");
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [composing, setComposing] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const liveReader = useReaderContext();
  const activeTags = useQuoteTags(dockScope.resourceId ?? undefined);

  const liveLocationHint = useMemo(() => {
    if (!liveReader || !dockScope.resourceId || liveReader.resourceId !== dockScope.resourceId) return null;
    if (liveReader.kind === "video") return formatClock(liveReader.positionMs);
    if (liveReader.kind === "comic") return t("chat.source.page", { page: liveReader.pageNumber });
    return liveReader.partTitle || null;
  }, [liveReader, dockScope.resourceId, t]);

  const projectWithoutWork = dockScope.scope.kind === "project" && !dockScope.workId && !dockScope.resourceId;
  const canSubmit = draft.trim().length > 0 || activeTags.length > 0;
  // A marked stretch of the video being watched can go to a rough cut from beside its tag (A-147); the player's bar no longer offers it.
  const roughcutVideo = s.facets.has("roughcut") && liveReader?.kind === "video" ? liveReader : null;

  async function submitQuickNote() {
    if (!canSubmit || quickCapture.sending || projectWithoutWork) return;
    const saved = await quickCapture.sendNote(draft, { allowStandalone: true, tags: draftTags });
    if (saved) {
      setDraft("");
      setDraftTags([]);
      props.onSaved?.();
    }
  }

  if (projectWithoutWork) {
    return (
      <div className="dock-bottom-bar dock-note-composer is-project-hint" data-testid="dock-note-project-hint">
        <p className="dock-note-project-hint detail-muted">{t("dock.notes.projectHint")}</p>
        {props.extraActions ? <div className="dock-note-input-actions"><span className="flex-1" />{props.extraActions}</div> : null}
      </div>
    );
  }

  return (
    <div className="dock-bottom-bar dock-note-composer" data-testid="dock-note-composer">
      {(activeTags.length > 0 || liveLocationHint) ? (
        <div className="dock-note-anchor-row">
          {activeTags.map((tag) => (
            <Fragment key={tag.id}>
              <span className="chat-tag" data-testid={`dock-note-tag-${tag.kind}`}>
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
              {tag.kind === "interval" && roughcutVideo && roughcutVideo.resourceId === tag.resourceId ? (
                <AddToRoughcut
                  t={t}
                  resourceId={tag.resourceId}
                  revisionId={tag.revisionId}
                  title={roughcutVideo.title}
                  durationMs={roughcutVideo.durationMs}
                  currentMs={roughcutVideo.positionMs}
                  readCurrentMs={() => captureBridge.getExactVideoMs(tag.resourceId)}
                  interval={{ startMs: tag.startMs, endMs: tag.endMs }}
                  contextId={dockScope.contextId}
                  onError={s.setError}
                  onNotice={s.setNotice}
                  trigger={(open) => (
                    <button type="button" className="dock-note-roughcut" data-testid="dock-note-roughcut" title={t("roughcut.add.hint")} onClick={open}>
                      <Scissors size={12} aria-hidden="true" />
                      <span>{t("roughcut.add")}</span>
                    </button>
                  )}
                />
              ) : null}
            </Fragment>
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
        <TagStrip
          t={t}
          tags={draftTags}
          testIdPrefix="dock-note-composer-tag"
          placement="above"
          disabled={quickCapture.sending}
          onChange={(next) => { setDraftTags(next); }}
        />
        <div className="dock-note-input-actions">
          <span className="dock-note-hint detail-muted truncate">{t("dock.notes.inputHint")}</span>
          <span className="flex-1" />
          {props.dictation !== false && s.voiceOn && s.dictation ? (
            <button
              type="button"
              className="icon-button dock-bar-icon chat-mic"
              data-testid="dock-note-dictation"
              data-mode="dictation"
              aria-pressed={s.dictation.active}
              aria-label={s.dictation.active ? t("dictation.micAskStop") : t("dictation.micAskStart")}
              title={s.dictation.active ? t("dictation.micAskStop") : t("dictation.micAskStart")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => s.dictation!.toggleFromButton(inputRef.current, dockScope.workId)}
            >
              {s.dictation.active ? <Square size={14} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
            </button>
          ) : null}
          {props.extraActions}
          <button
            type="button"
            className="chat-send"
            data-testid="dock-note-save"
            aria-label={t("chat.send.note")}
            title={t("chat.send.note")}
            disabled={!canSubmit || quickCapture.sending}
            onClick={() => void submitQuickNote()}
          >
            <ArrowUp size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The `笔记` kind of the dock's `全部` tab: search, note cards with source jump / inline edit / full-tab open /
 * undoable delete / `引用到对话`, and the quick-note box. The scope filter (`整个空间` / `当前作品` / `当前集`) is the
 * tab's shared one, passed in as `filterMode`.
 */
export function DockNotesTab(props: {
  dockScope: DockScope;
  quickCapture: QuickCaptureHandle;
  citedKeys: ReadonlySet<string>;
  onCiteToChat: (input: SessionRefInput, label: string) => void;
  recordsVersion: number;
  filterMode: DockRecordFilterMode;
  selectedTag?: string | null;
  onSelectTag?: (tag: string) => void;
  focus?: DockCardFocus | null;
  onFocusConsumed?: (nonce: number) => void;
  batch?: DockBatchSelection;
  onAddToMindmap?: (items: readonly MindmapInsertItem[]) => void;
  onAddToRoughcut?: (target: DockRoughcutTarget) => void;
  creativeInsert?: DockCreativeInsert;
}) {
  const s = useServices();
  const { t, i18n } = s;
  const { dockScope, quickCapture } = props;
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  // A card asked for (a `全部` row, the home) is shown whatever was typed into the search box.
  const focusNonce = props.focus?.nonce;
  useEffect(() => { if (focusNonce !== undefined) setQuery(""); }, [focusNonce]);

  const filter = useMemo(
    () => recordsFilter(props.filterMode, dockScope, "note", { q: query.trim(), tag: props.selectedTag ?? undefined }),
    [props.filterMode, dockScope.workId, dockScope.resourceId, query, props.selectedTag],
  );

  const { items, status, reload } = useScopeRecords(dockScope.scope, filter, {
    version: s.shelfKey + props.recordsVersion + s.listsVersion,
    conversationVersion: s.conversationVersion,
  });
  const flashId = useCardFocus(listRef, "dock-note-card-", props.focus, items, props.onFocusConsumed);
  const batchActive = Boolean(props.batch?.active);
  const onVisibleChange = props.batch?.onVisibleChange;
  const selectableItems = useMemo<BatchRecordRef[]>(() => items.map((item) => ({
    kind: "note",
    id: item.id,
    title: item.title || item.preview || t("chat.kind.note"),
    tags: Array.isArray(item.tags) ? item.tags : [],
    record: creativeRecordFromScopeItem(t, item),
  })), [items, t]);
  useEffect(() => {
    if (!batchActive || !onVisibleChange || status !== "ready") return;
    onVisibleChange(selectableItems);
  }, [batchActive, onVisibleChange, status, selectableItems]);

  return (
    <div className="dock-tab-pane" data-testid="dock-notes-pane">
      <div className="dock-toolbar" data-testid="dock-notes-filters">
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

      <div className="dock-scroll-list" data-testid="dock-notes-list" ref={listRef}>
        {status === "loading" && items.length === 0 ? (
          <p className="dock-empty detail-muted">{t("status.loading")}</p>
        ) : items.length === 0 ? (
          <p className="dock-empty detail-muted" data-testid="dock-notes-empty">
            {props.selectedTag ? t("dock.tags.filteredEmpty") : t("dock.notes.empty")}
          </p>
        ) : (
          items.map((item) => (
            <NoteCard
              key={item.id}
              t={t}
              item={item}
              formatDate={i18n.formatDate}
              cited={props.citedKeys.has(`note:${item.id}`)}
              focused={flashId === item.id}
              onJump={(note) => { void s.open.noteSource(note.id); }}
              onOpen={(note) => s.open.note(note.id, undefined, { title: note.title })}
              onEdit={async (noteId, text) => {
                const ok = await quickCapture.editNote(noteId, text);
                if (ok) void reload();
                return ok;
              }}
              onTag={async (noteId, tags) => {
                const ok = await quickCapture.tagNote(noteId, tags);
                if (ok) void reload();
                return ok;
              }}
              onSelectTag={props.onSelectTag}
              onDelete={async (noteId) => {
                const ok = await quickCapture.deleteNote(noteId);
                if (ok) void reload();
                return ok;
              }}
              onCite={(note) => props.onCiteToChat(
                { kind: "note", targetId: note.id, ...(note.workId ? { workId: note.workId } : {}) },
                note.title || note.preview || t("chat.kind.note"),
              )}
              onAddToMindmap={props.onAddToMindmap ? (note) => props.onAddToMindmap!([{ kind: "note", id: note.id, title: note.title || note.preview || t("chat.kind.note") }]) : undefined}
              onAddToRoughcut={props.onAddToRoughcut}
              creativeInsert={props.creativeInsert}
              batchMode={batchActive}
              selected={batchActive && Boolean(props.batch?.selectedKeys.has(`note:${item.id}`))}
              onToggleSelect={() => props.batch?.onToggle({
                kind: "note",
                id: item.id,
                title: item.title || item.preview || t("chat.kind.note"),
                tags: Array.isArray(item.tags) ? item.tags : [],
                record: creativeRecordFromScopeItem(t, item),
              })}
            />
          ))
        )}
      </div>

      {!batchActive ? (
        <QuickNoteComposer
          dockScope={dockScope}
          quickCapture={quickCapture}
          onSaved={() => { void reload(); }}
        />
      ) : null}
    </div>
  );
}
