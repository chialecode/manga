import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, AtSign, Check, ExternalLink, Film, Pencil, Plus, Scissors, Search, Settings, Trash2 } from "lucide-react";
import {
  CLIP_NOTE_MAX,
  CLIP_TITLE_MAX,
  type ClipCreateResult,
  type ClipDeleteResult,
  type ClipListResult,
  type ClipUpdateResult,
  type SessionRefInput,
  type VideoClipView,
} from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import type { DockScope } from "../agent-surface.ts";
import { AddToRoughcut } from "../components/add-to-roughcut.tsx";
import { asArray, attempt, isModuleOff } from "../lib/api.ts";
import { isImeEvent } from "../lib/ime.ts";
import { onListsChanged } from "../lib/lists-changed.ts";
import { lengthText } from "../pages/projects/roughcut/roughcut-model.ts";
import { formatClock } from "../readers/video-model.ts";
import { useServices } from "../workspace/services.tsx";
import type { BatchRecordRef, DockBatchSelection } from "./dock-batch-bar.tsx";
import { creativeRecordFromClip, type DockCreativeInsert } from "./dock-creative-insert.ts";
import { CreativeInsertButton, effectiveFilterMode, useCardFocus, type DockCardFocus } from "./dock-shared.tsx";
import { TagStrip } from "./tag-picker.tsx";
import type { DockRecordFilterMode } from "./use-scope-records.ts";
import "../styles-clips.css";

type T = Translator["t"];

const CLIP_NOTICE_TOPICS = new Set([
  "clip.changed",
  "records.tagsChanged",
  "work.updated",
]);

export type DockClipsTabProps = {
  dockScope: DockScope;
  filterMode: DockRecordFilterMode;
  selectedTag?: string | null;
  citedKeys: ReadonlySet<string>;
  onCiteToChat: (input: SessionRefInput, label: string) => void;
  recordsVersion: number;
  focusCard?: DockCardFocus | null;
  onFocusConsumed?: (nonce: number) => void;
  onSelectTag?: (tag: string) => void;
  onTagMutated?: () => void;
  batch?: DockBatchSelection;
  onAddToRoughcut?: (clip: VideoClipView) => void;
  creativeInsert?: DockCreativeInsert;
};

function formatClipRange(inMs: number, outMs: number): string {
  return `${formatClock(inMs)}–${formatClock(outMs)}`;
}

function clipDisplayTitle(clip: VideoClipView): string {
  if (clip.title.trim()) return clip.title.trim();
  const unit = clip.unitLabel || clip.resourceLabel;
  return [unit, formatClipRange(clip.inMs, clip.outMs)].filter(Boolean).join(" ");
}

function clipListInput(
  dockScope: DockScope,
  filterMode: DockRecordFilterMode,
  selectedTag: string | null | undefined,
  query: string,
): Record<string, unknown> {
  const mode = effectiveFilterMode(filterMode, dockScope);
  const input: Record<string, unknown> = { limit: 100 };
  if (mode === "unit" && dockScope.resourceId) {
    input.resourceId = dockScope.resourceId;
    if (dockScope.workId) input.workId = dockScope.workId;
    input.matchLogicalUnit = true;
  } else if (mode === "work" && dockScope.workId) {
    input.workId = dockScope.workId;
  } else if (dockScope.scope.kind === "project") {
    input.projectId = dockScope.scope.id;
  } else if (dockScope.scope.kind === "work") {
    input.workId = dockScope.scope.id;
  } else if (dockScope.scope.kind === "resource") {
    input.resourceId = dockScope.scope.id;
  }
  const tag = selectedTag?.trim();
  if (tag) input.tag = tag;
  const q = query.trim();
  if (q) input.q = q;
  return input;
}

function ClipCard(props: {
  t: T;
  clip: VideoClipView;
  formatDate: (value: string) => string;
  cited: boolean;
  focused: boolean;
  roughcutOn: boolean;
  confirmingDelete: boolean;
  batchMode: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  onJump: (clip: VideoClipView) => void;
  onCite: (clip: VideoClipView) => void;
  onAddToRoughcut?: (clip: VideoClipView) => void;
  creativeInsert?: DockCreativeInsert;
  onSaveEdit: (clipId: string, title: string, note: string) => Promise<boolean>;
  onChangeTags: (clipId: string, tags: string[]) => Promise<boolean>;
  onSelectTag?: (tag: string) => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: (clip: VideoClipView) => Promise<void>;
}) {
  const { t, clip } = props;
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(clip.title);
  const [noteDraft, setNoteDraft] = useState(clip.note);
  const [composing, setComposing] = useState(false);
  const [busy, setBusy] = useState(false);

  const displayTitle = clipDisplayTitle(clip);
  const originLabel = [clip.workTitle, clip.unitLabel || clip.resourceLabel].filter(Boolean).join(" · ");
  const rangeText = formatClipRange(clip.inMs, clip.outMs);
  const durationText = lengthText(clip.durationMs);

  const openEdit = () => {
    setTitleDraft(clip.title);
    setNoteDraft(clip.note);
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
    setTitleDraft(clip.title);
    setNoteDraft(clip.note);
  };

  const saveEdit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await props.onSaveEdit(
        clip.id,
        titleDraft.trim().slice(0, CLIP_TITLE_MAX),
        noteDraft.trim().slice(0, CLIP_NOTE_MAX),
      );
      if (ok) setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      className={`dock-card dock-clip-card${props.selected ? " is-selected" : ""}${!clip.available ? " is-unavailable" : ""}`}
      data-testid={`dock-clip-card-${clip.id}`}
      data-focused={props.focused ? "true" : undefined}
    >
      <header className="dock-card-head">
        <div className="dock-clip-head-main">
          {props.batchMode ? (
            <input
              type="checkbox"
              className="dock-batch-check"
              data-testid={`dock-batch-check-clip-${clip.id}`}
              checked={props.selected}
              aria-label={t("dock.batch.selectItem", { title: displayTitle })}
              onChange={props.onToggleSelect}
            />
          ) : null}
          <strong className="dock-card-title truncate" title={displayTitle}>{displayTitle}</strong>
        </div>
        <time className="dock-card-time" dateTime={clip.createdAt}>{props.formatDate(clip.createdAt)}</time>
      </header>

      <div className="dock-clip-time-row">
        <span className="dock-clip-range" data-testid={`dock-clip-range-${clip.id}`}>
          <Film size={11} aria-hidden="true" />
          <span>{rangeText}</span>
        </span>
        <span className="dock-clip-dur" data-testid={`dock-clip-duration-${clip.id}`}>
          {durationText}
        </span>
        {originLabel ? (
          <span className="dock-card-origin truncate" title={originLabel}>{originLabel}</span>
        ) : null}
        {!clip.available ? (
          <span className="dock-clip-missing" data-testid={`dock-clip-missing-${clip.id}`}>
            <AlertTriangle size={10} aria-hidden="true" />
            <span>{t("dock.clips.missing")}</span>
          </span>
        ) : null}
      </div>

      {editing ? (
        <div className="dock-clip-edit-form" data-testid={`dock-clip-edit-form-${clip.id}`}>
          <input
            type="text"
            className="dock-clip-edit-input"
            data-testid={`dock-clip-edit-title-${clip.id}`}
            value={titleDraft}
            maxLength={CLIP_TITLE_MAX}
            placeholder={t("dock.clips.titlePlaceholder")}
            aria-label={t("dock.clips.titlePlaceholder")}
            autoFocus
            disabled={busy}
            onChange={(event) => setTitleDraft(event.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(event) => {
              if (isImeEvent(event, composing)) return;
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                cancelEdit();
              } else if (event.key === "Enter") {
                event.preventDefault();
                void saveEdit();
              }
            }}
          />
          <textarea
            className="dock-clip-edit-textarea"
            data-testid={`dock-clip-edit-note-${clip.id}`}
            value={noteDraft}
            maxLength={CLIP_NOTE_MAX}
            rows={2}
            placeholder={t("dock.clips.notePlaceholder")}
            aria-label={t("dock.clips.notePlaceholder")}
            disabled={busy}
            onChange={(event) => setNoteDraft(event.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(event) => {
              if (isImeEvent(event, composing)) return;
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                cancelEdit();
              } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                void saveEdit();
              }
            }}
          />
          <div className="dock-clip-edit-actions">
            <button
              type="button"
              className="primary-button dock-mini-btn"
              data-testid={`dock-clip-edit-save-${clip.id}`}
              disabled={busy}
              onClick={() => void saveEdit()}
            >
              {t("dock.clips.save")}
            </button>
            <button
              type="button"
              className="secondary-button dock-mini-btn"
              data-testid={`dock-clip-edit-cancel-${clip.id}`}
              disabled={busy}
              onClick={cancelEdit}
            >
              {t("dock.clips.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <>
          {clip.note ? (
            <p className="dock-clip-note" data-testid={`dock-clip-note-${clip.id}`}>{clip.note}</p>
          ) : null}

          <TagStrip
            t={t}
            tags={clip.tags}
            testIdPrefix={`dock-clip-tag-${clip.id}`}
            onSelectTag={props.onSelectTag}
            onChange={(next) => props.onChangeTags(clip.id, next)}
          />

          {props.confirmingDelete ? (
            <div className="dock-clip-confirm" role="alertdialog" aria-label={t("dock.clips.deleteAsk")}>
              <span>{t("dock.clips.deleteAsk")}</span>
              <button
                type="button"
                className="danger-button dock-mini-btn"
                data-testid={`dock-clip-delete-confirm-${clip.id}`}
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await props.onConfirmDelete(clip);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {t("dock.clips.deleteConfirm")}
              </button>
              <button
                type="button"
                className="secondary-button dock-mini-btn"
                data-testid={`dock-clip-delete-cancel-${clip.id}`}
                disabled={busy}
                onClick={props.onCancelDelete}
              >
                {t("dock.clips.cancel")}
              </button>
            </div>
          ) : (
            <div className="dock-card-actions">
              {props.creativeInsert ? (
                <CreativeInsertButton
                  t={t}
                  creative={props.creativeInsert}
                  record={creativeRecordFromClip(clip)}
                  testId={`dock-clip-creative-${clip.id}`}
                />
              ) : null}
              <button
                type="button"
                className={`dock-card-btn ${props.cited ? "is-cited" : ""}`}
                title={props.cited ? t("dock.uncite") : undefined}
                data-testid={`dock-clip-cite-${clip.id}`}
                onClick={() => props.onCite(clip)}
              >
                {props.cited ? <Check size={12} aria-hidden="true" /> : <AtSign size={12} aria-hidden="true" />}
                <span>{props.cited ? t("dock.cited") : t("dock.citeToChat")}</span>
              </button>

              {props.roughcutOn && props.onAddToRoughcut ? (
                <button
                  type="button"
                  className="dock-card-btn dock-clip-roughcut-btn"
                  data-testid={`dock-clip-roughcut-${clip.id}`}
                  disabled={!clip.available}
                  title={clip.available ? t("dock.clips.addToRoughcut") : t("dock.clips.missing")}
                  onClick={() => props.onAddToRoughcut!(clip)}
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>{t("dock.clips.addToRoughcut")}</span>
                </button>
              ) : null}

              <span className="flex-1" />

              <button
                type="button"
                className="icon-button dock-card-icon"
                data-testid={`dock-clip-jump-${clip.id}`}
                disabled={!clip.available}
                aria-label={t("dock.clips.openVideo")}
                title={clip.available ? t("dock.clips.openVideo") : t("dock.clips.missing")}
                onClick={() => props.onJump(clip)}
              >
                <ExternalLink size={13} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="icon-button dock-card-icon"
                data-testid={`dock-clip-edit-${clip.id}`}
                aria-label={t("dock.clips.edit")}
                title={t("dock.clips.edit")}
                onClick={openEdit}
              >
                <Pencil size={13} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="icon-button dock-card-icon dock-danger-icon"
                data-testid={`dock-clip-delete-${clip.id}`}
                aria-label={t("dock.clips.delete")}
                title={t("dock.clips.delete")}
                onClick={props.onAskDelete}
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </div>
          )}
        </>
      )}
    </article>
  );
}

/**
 * The right-dock `片段` tab for work/project/global scopes: lists standalone saved video clips (`clip.list`),
 * with inline IME-safe title/note editing, tags (`TagStrip`), `@` citation, jump to video at `inMs`,
 * `+ 加入粗剪`, confirm + undoable delete, and multi-select batch tag integration.
 */
export function DockClipsTab(props: DockClipsTabProps): ReactNode {
  const s = useServices();
  const { t, i18n } = s;
  const { dockScope, filterMode, selectedTag } = props;
  const videoOn = s.facets.has("video");
  const roughcutOn = s.facets.has("roughcut");

  const [query, setQuery] = useState("");
  const [items, setItems] = useState<VideoClipView[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error" | "module-off">(videoOn ? "loading" : "module-off");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [fallbackRoughcut, setFallbackRoughcut] = useState<{ clip: VideoClipView; seq: number } | null>(null);
  const [fallbackRoughcutAsk, setFallbackRoughcutAsk] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const requestRef = useRef(0);
  const roughcutSeqRef = useRef(0);

  useEffect(() => {
    if (!fallbackRoughcut) return;
    setFallbackRoughcutAsk((n) => n + 1);
  }, [fallbackRoughcut]);

  const scopeSig = dockScope.scope.kind === "global" ? "global" : `${dockScope.scope.kind}:${dockScope.scope.id}`;
  useEffect(() => {
    setConfirmDeleteId(null);
  }, [scopeSig]);

  // Clear local search when a specific clip card is requested to be brought into sight.
  const focusNonce = props.focusCard?.nonce;
  useEffect(() => {
    if (focusNonce !== undefined) setQuery("");
  }, [focusNonce]);

  const listPayload = useMemo(
    () => clipListInput(dockScope, filterMode, selectedTag, query),
    [dockScope.scope.kind, dockScope.scope.kind === "global" ? "" : dockScope.scope.id, dockScope.workId, dockScope.resourceId, filterMode, selectedTag, query],
  );
  const payloadKey = JSON.stringify(listPayload);
  const payloadRef = useRef(listPayload);
  payloadRef.current = listPayload;

  const reload = useCallback(async () => {
    if (!videoOn) {
      setItems([]);
      setStatus("module-off");
      return;
    }
    const mine = ++requestRef.current;
    const result = await attempt<ClipListResult>("clip.list", payloadRef.current);
    if (mine !== requestRef.current) return;
    if (!result.ok) {
      if (isModuleOff(result.error)) {
        setItems([]);
        setStatus("module-off");
        return;
      }
      setStatus("error");
      s.setError(result.error.message);
      return;
    }
    setItems(asArray<VideoClipView>(result.value.items));
    setStatus("ready");
  }, [videoOn, payloadKey, s.setError]);

  useEffect(() => {
    if (!videoOn) {
      setItems([]);
      setStatus("module-off");
      return;
    }
    setStatus((prev) => (prev === "module-off" ? "loading" : prev));
    void reload();
  }, [videoOn, reload, s.shelfKey, props.recordsVersion, s.listsVersion]);

  useEffect(() => {
    if (!videoOn) return;
    const offLists = onListsChanged(() => { void reload(); }, 120);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const offNotice = window.manga?.onNotice?.((notice) => {
      if (!CLIP_NOTICE_TOPICS.has(notice.topic)) return;
      clearTimeout(timer);
      timer = setTimeout(() => { void reload(); }, 120);
    });
    return () => {
      offLists();
      clearTimeout(timer);
      offNotice?.();
    };
  }, [videoOn, reload]);

  const flashId = useCardFocus(listRef, "dock-clip-card-", props.focusCard, items, props.onFocusConsumed);

  const batchActive = Boolean(props.batch?.active);
  const onVisibleChange = props.batch?.onVisibleChange;
  const selectableItems = useMemo<BatchRecordRef[]>(() => items.map((clip) => ({
    kind: "clip",
    id: clip.id,
    title: clipDisplayTitle(clip),
    tags: Array.isArray(clip.tags) ? clip.tags : [],
    record: creativeRecordFromClip(clip),
  })), [items]);

  useEffect(() => {
    if (!batchActive || !onVisibleChange || status !== "ready") return;
    onVisibleChange(selectableItems);
  }, [batchActive, onVisibleChange, status, selectableItems]);

  const handleSaveEdit = useCallback(async (clipId: string, title: string, note: string): Promise<boolean> => {
    const res = await attempt<ClipUpdateResult>("clip.update", { clipId, title, note });
    if (!res.ok) {
      s.setError(res.error.message);
      return false;
    }
    if (res.value.clip) {
      setItems((prev) => prev.map((item) => (item.id === clipId ? res.value.clip : item)));
    } else {
      void reload();
    }
    s.setNotice(t("dock.clips.saved"));
    s.bump();
    return true;
  }, [s, t, reload]);

  const handleChangeTags = useCallback(async (clipId: string, tags: string[]): Promise<boolean> => {
    const res = await attempt<ClipUpdateResult>("clip.tags", { clipId, tags });
    if (!res.ok) {
      s.setError(res.error.message);
      return false;
    }
    if (res.value.clip) {
      setItems((prev) => prev.map((item) => (item.id === clipId ? res.value.clip : item)));
    }
    props.onTagMutated?.();
    s.bump();
    void reload();
    return true;
  }, [s, props.onTagMutated, reload]);

  const handleConfirmDelete = useCallback(async (clip: VideoClipView): Promise<void> => {
    const res = await attempt<ClipDeleteResult>("clip.delete", { clipId: clip.id });
    if (!res.ok) {
      s.setError(res.error.message);
      return;
    }
    setConfirmDeleteId(null);
    setItems((prev) => prev.filter((item) => item.id !== clip.id));
    s.bump();
    s.setNotice(t("dock.clips.deleted"), {
      label: t("dock.undo"),
      onClick: () => {
        void attempt<ClipCreateResult>("clip.create", {
          resourceId: clip.resourceId,
          resourceRevisionId: clip.resourceRevisionId,
          inMs: clip.inMs,
          outMs: clip.outMs,
          ...(clip.title ? { title: clip.title } : {}),
          ...(clip.note ? { note: clip.note } : {}),
          ...(clip.tags.length > 0 ? { tags: clip.tags } : {}),
        }).then((restored) => {
          if (!restored.ok) {
            s.setError(restored.error.message);
            return;
          }
          s.bump();
          void reload();
        });
      },
    });
    void reload();
  }, [s, t, reload]);

  const handleAddToRoughcut = useMemo(() => {
    if (!roughcutOn) return undefined;
    if (props.onAddToRoughcut) return props.onAddToRoughcut;
    return (clip: VideoClipView) => {
      roughcutSeqRef.current += 1;
      setFallbackRoughcut({ clip, seq: roughcutSeqRef.current });
    };
  }, [roughcutOn, props.onAddToRoughcut]);

  if (!videoOn || status === "module-off") {
    return (
      <div className="dock-tab-pane" data-testid="dock-clips-pane">
        <div className="dock-empty-box" data-testid="dock-clips-module-off">
          <Scissors size={20} aria-hidden="true" className="detail-muted" />
          <p className="dock-empty detail-muted">{t("dock.clips.moduleOff")}</p>
          <button
            type="button"
            className="secondary-button dock-mini-btn"
            data-testid="dock-clips-open-modules"
            onClick={() => s.open.settings("modules")}
          >
            <Settings size={13} aria-hidden="true" />
            <span>{t("dock.voice.openModules")}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="dock-tab-pane" data-testid="dock-clips-pane">
      <div className="dock-toolbar" data-testid="dock-clips-toolbar">
        <div className="dock-clips-toolbar-row">
          <label className="dock-search-wrap flex-1">
            <Search size={13} aria-hidden="true" />
            <input
              type="search"
              className="dock-search-input"
              data-testid="dock-clips-search"
              value={query}
              placeholder={t("dock.clips.searchPlaceholder")}
              aria-label={t("dock.clips.searchPlaceholder")}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {items.length > 0 ? (
            <span className="dock-clips-count" data-testid="dock-clips-count">
              {t("dock.clips.count", { count: items.length })}
            </span>
          ) : null}
        </div>
      </div>

      <div className="dock-scroll-list" data-testid="dock-clips-list" ref={listRef}>
        {status === "loading" && items.length === 0 ? (
          <p className="dock-empty detail-muted">{t("status.loading")}</p>
        ) : items.length === 0 ? (
          <p className="dock-empty detail-muted" data-testid="dock-clips-empty">
            {selectedTag || query.trim() ? t("dock.tags.filteredEmpty") : t("dock.clips.empty")}
          </p>
        ) : (
          items.map((clip) => (
            <ClipCard
              key={clip.id}
              t={t}
              clip={clip}
              formatDate={i18n.formatDate}
              cited={props.citedKeys.has(`clip:${clip.id}`)}
              focused={flashId === clip.id}
              roughcutOn={roughcutOn}
              confirmingDelete={confirmDeleteId === clip.id}
              batchMode={batchActive}
              selected={batchActive && Boolean(props.batch?.selectedKeys.has(`clip:${clip.id}`))}
              onToggleSelect={() => props.batch?.onToggle({
                kind: "clip",
                id: clip.id,
                title: clipDisplayTitle(clip),
                tags: Array.isArray(clip.tags) ? clip.tags : [],
                record: creativeRecordFromClip(clip),
              })}
              onJump={(target) => {
                void s.open.anchor({
                  resourceId: target.resourceId,
                  resourceRevisionId: target.resourceRevisionId,
                  locator: { kind: "temporal", startMs: target.inMs, endMs: target.outMs },
                });
              }}
              onCite={(target) => props.onCiteToChat(
                { kind: "clip", targetId: target.id, ...(target.workId ? { workId: target.workId } : {}) },
                clipDisplayTitle(target),
              )}
              onAddToRoughcut={handleAddToRoughcut}
              creativeInsert={props.creativeInsert}
              onSaveEdit={handleSaveEdit}
              onChangeTags={handleChangeTags}
              onSelectTag={props.onSelectTag}
              onAskDelete={() => setConfirmDeleteId(clip.id)}
              onCancelDelete={() => setConfirmDeleteId(null)}
              onConfirmDelete={handleConfirmDelete}
            />
          ))
        )}
      </div>

      {fallbackRoughcut ? (
        <AddToRoughcut
          key={fallbackRoughcut.clip.id}
          t={t}
          resourceId={fallbackRoughcut.clip.resourceId}
          revisionId={fallbackRoughcut.clip.resourceRevisionId}
          title={clipDisplayTitle(fallbackRoughcut.clip)}
          durationMs={fallbackRoughcut.clip.sourceDurationMs ?? fallbackRoughcut.clip.outMs}
          currentMs={fallbackRoughcut.clip.inMs}
          interval={{ startMs: fallbackRoughcut.clip.inMs, endMs: fallbackRoughcut.clip.outMs }}
          onError={s.setError}
          onNotice={s.setNotice}
          trigger={null}
          openRequest={fallbackRoughcutAsk}
        />
      ) : null}
    </div>
  );
}
