import { useCallback, useEffect, useRef, useState } from "react";
import { Eraser, Mic, NotebookPen, RotateCcw, Trash2, Undo2 } from "lucide-react";
import type { MessageKey, Translator } from "@manga/i18n";
import { CAPTURE_AUDIO_STATES, CAPTURE_STAGES } from "@manga/contracts/media";
import "../../styles-settings-agent.css";
import { useAsyncGuard, useDebouncedSearch } from "../../hooks/use-async-guard.ts";
import { asArray, attempt } from "../../lib/api.ts";
import { formatClockMs } from "../../lib/format.ts";
import { ConversationRecords } from "./conversation-records.tsx";
import { Pager, SettingsPage } from "./rows.tsx";

type T = Translator["t"];
export type RecordItem = {
  kind: "note" | "recording";
  id: string;
  title: string;
  preview: string;
  at: string;
  deleted: boolean;
  workId: string | null;
  workTitle: string | null;
  mediaKind: string | null;
  resourceId: string | null;
  resourceTitle: string | null;
  tags: string[];
  stage: string | null;
  audioState: string | null;
  durationMs: number | null;
  hasSource: boolean;
};

const PAGE = 30;
const KINDS = ["novel", "comic", "video"] as const;
/** The states a recording can be filtered by: where the pipeline is, and what became of the audio. */
const STATES = [...CAPTURE_STAGES, ...CAPTURE_AUDIO_STATES.filter((state) => state !== "none")] as readonly string[];
const RETRYABLE = ["awaiting_asr", "pending", "failed", "recorded"];

type Filter = { type: "all" | "note" | "recording" | "conversation"; mediaKind: string; state: string; q: string; deleted: boolean; workId: string | null };

function stageChipClass(stage: string): string {
  if (stage === "failed") return "chip-danger";
  if (stage === "done") return "chip-success";
  if (stage === "recording" || stage === "starting" || stage === "filtering" || stage === "transcribing") return "chip-accent";
  if (stage === "awaiting_asr" || stage === "pending" || stage === "recorded") return "chip-warn";
  return "chip-neutral";
}

function audioChipClass(audioState: string): string {
  if (audioState === "retained" || audioState === "staged") return "chip-warn";
  if (audioState === "cleaned") return "chip-neutral";
  return "chip-neutral";
}

/**
 * What the records tab manages (交互设计 2.10, A-101, A-102): the conversations, or the notes with the recordings. Every note and recording is in one
 * filterable, paged list. A note can be opened, deleted (it is only hidden: the "deleted" view lists it and brings it back) or followed to its source; a
 * recording can be reviewed, retried, or have its waiting audio cleaned. The list is paged on the server, so it stays quick with many records.
 */
export function RecordsPage(props: {
  t: T;
  formatDate: (value: string) => string;
  /** Which kind of thing the tab manages: the conversations, or the notes and recordings. */
  scope: "conversation" | "notes";
  /** Opens only the records of one work, as from its page. */
  initialWorkId?: string | null;
  onOpenNote: (objectId: string) => void;
  onOpenNoteSource: (objectId: string) => void;
  onOpenRecording: (sessionId: string, workId: string | null) => void;
  /** Opens a conversation directly in its workspace tab. */
  onOpenConversation?: (sessionId: string, options?: { contextId?: string | null; title?: string }) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const { t, scope, initialWorkId } = props;
  const [filter, setFilter] = useState<Filter>(() => ({
    type: scope === "conversation" ? "conversation" : "all",
    mediaKind: "",
    state: "",
    q: "",
    deleted: false,
    workId: initialWorkId ?? null,
  }));
  const search = useDebouncedSearch("", 250);
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<RecordItem[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; kind: "clean" | "delete" } | null>(null);
  const guard = useAsyncGuard();
  const callbacksRef = useRef({ onError: props.onError, onNotice: props.onNotice });
  callbacksRef.current = { onError: props.onError, onNotice: props.onNotice };

  // Keep filter aligned when the host switches scope or target work without remounting.
  const prevPropsRef = useRef({ scope, initialWorkId: initialWorkId ?? null });
  useEffect(() => {
    const nextWorkId = initialWorkId ?? null;
    if (prevPropsRef.current.scope === scope && prevPropsRef.current.initialWorkId === nextWorkId) return;
    const scopeChanged = prevPropsRef.current.scope !== scope;
    prevPropsRef.current = { scope, initialWorkId: nextWorkId };
    setFilter((current) => ({
      ...current,
      ...(scopeChanged ? { type: scope === "conversation" ? "conversation" : "all", state: "", deleted: false } : {}),
      workId: nextWorkId,
    }));
    setOffset(0);
    setStatus("loading");
  }, [scope, initialWorkId]);

  useEffect(() => {
    setFilter((current) => (current.q === search.query ? current : { ...current, q: search.query }));
    setOffset(0);
  }, [search.query]);

  const conversations = scope === "conversation";
  const load = useCallback(async () => {
    if (conversations || filter.type === "conversation") return;
    const request = guard.next();
    const result = await attempt<{ items: RecordItem[]; total: number }>("records.list", {
      type: filter.type,
      ...(filter.mediaKind ? { mediaKind: filter.mediaKind } : {}),
      ...(filter.state ? { state: filter.state } : {}),
      ...(filter.q ? { q: filter.q } : {}),
      ...(filter.workId ? { workId: filter.workId } : {}),
      ...(filter.deleted ? { deleted: true } : {}),
      limit: PAGE,
      offset,
    });
    if (!guard.isCurrent(request)) return;
    if (!result.ok) { setStatus("error"); callbacksRef.current.onError(result.error.message); return; }
    setItems(asArray<RecordItem>(result.value.items));
    setTotal(Number(result.value.total ?? 0));
    setStatus("ready");
  }, [conversations, filter, offset, guard]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (conversations) return;
    const off = window.manga?.onNotice?.((notice) => {
      if (notice.topic === "capture.changed") void load();
    });
    return () => off?.();
  }, [conversations, load]);

  const patch = (next: Partial<Filter>) => { setFilter((current) => ({ ...current, ...next })); setOffset(0); };
  const hasFilter = filter.type !== "all" || Boolean(filter.mediaKind || filter.state || search.text || filter.deleted || filter.workId);
  const resetFilters = () => {
    search.reset("");
    setFilter({ type: "all", mediaKind: "", state: "", q: "", deleted: false, workId: null });
    setOffset(0);
  };

  async function act(itemId: string, commandId: string, input: unknown, done: string) {
    if (busyId !== null) return;
    setBusyId(itemId);
    try {
      const result = await attempt(commandId, input);
      if (!guard.isAlive()) return;
      if (!result.ok) { callbacksRef.current.onError(result.error.message); return; }
      callbacksRef.current.onNotice(done);
      await load();
    } finally {
      if (guard.isAlive()) setBusyId(null);
    }
  }

  const stateLabel = (state: string) => (CAPTURE_AUDIO_STATES as readonly string[]).includes(state) ? t(`review.audio.${state}` as MessageKey) : t(`review.stage.${state}` as MessageKey);

  return (
    <SettingsPage id="records" title={t(conversations ? "sidebar.manage.conversation" : "sidebar.manage.note")} hint={t(conversations ? "records.hintConversation" : "records.hint")} wide>
      {conversations ? (
        <ConversationRecords
          t={t}
          formatDate={props.formatDate}
          onOpenConversation={props.onOpenConversation}
          onError={props.onError}
          onNotice={props.onNotice}
        />
      ) : (
        <>
          <div className="records-filters settings-toolbar" role="search" data-testid="records-filters">
            <select aria-label={t("records.type")} data-testid="records-type" value={filter.type} onChange={(event) => patch({ type: event.target.value as Filter["type"], state: event.target.value === "note" ? "" : filter.state })}>
              <option value="all">{t("records.typeAll")}</option>
              <option value="note">{t("records.typeNote")}</option>
              <option value="recording">{t("records.typeRecording")}</option>
            </select>
            <select aria-label={t("records.kind")} data-testid="records-kind" value={filter.mediaKind} onChange={(event) => patch({ mediaKind: event.target.value })}>
              <option value="">{t("records.kindAll")}</option>
              {KINDS.map((kind) => <option key={kind} value={kind}>{t(`shelf.kind.${kind}`)}</option>)}
            </select>
            <select aria-label={t("records.state")} data-testid="records-state" value={filter.state} disabled={filter.type === "note"} onChange={(event) => patch({ state: event.target.value, type: event.target.value ? "recording" : filter.type })}>
              <option value="">{t("records.stateAll")}</option>
              {STATES.map((state) => <option key={state} value={state}>{stateLabel(state)}</option>)}
            </select>
            <input type="search" aria-label={t("records.search")} placeholder={t("records.search")} data-testid="records-search" {...search.inputProps} />
            <label className="records-trash-toggle">
              <input type="checkbox" data-testid="records-deleted" checked={filter.deleted} onChange={(event) => patch({ deleted: event.target.checked, type: event.target.checked ? "note" : filter.type })} />
              <span>{t("records.deleted")}</span>
            </label>
            {filter.workId ? <button type="button" className="chip chip-accent chip-button" data-testid="records-work-scope" onClick={() => patch({ workId: null })}>{t("records.workScope")} ×</button> : null}
            {hasFilter ? (
              <button type="button" className="ghost-button btn-sm" data-testid="records-reset" onClick={resetFilters}>
                <RotateCcw size={13} aria-hidden="true" />
                <span>{t("records.reset")}</span>
              </button>
            ) : null}
          </div>

          {filter.deleted ? (
            <div className="settings-callout settings-callout-warn records-trash-banner" role="status" data-testid="records-trash-banner">
              <span className="records-trash-banner-text">
                <Trash2 size={14} aria-hidden="true" />
                <span>{t("records.trashBanner")}</span>
              </span>
              <button type="button" className="secondary-button btn-sm" onClick={() => patch({ deleted: false, type: "all" })}>
                {t("records.trashExit")}
              </button>
            </div>
          ) : null}

          {status === "loading" && !items.length ? <p role="status" className="detail-muted" data-testid="records-loading">{t("status.loading")}</p> : null}
          {status === "ready" && items.length === 0 ? <p className="detail-muted settings-empty" data-testid="records-empty">{filter.deleted ? t("records.emptyDeleted") : t("records.empty")}</p> : null}

          <ul className="records-list" data-testid="records-list" aria-busy={status === "loading"}>
            {items.map((item) => {
              const place = [item.workTitle, item.resourceTitle && item.resourceTitle !== item.workTitle ? item.resourceTitle : null].filter(Boolean).join(" · ");
              const title = item.kind === "note" ? (item.title || t("records.untitled")) : t("records.recordingTitle", { time: props.formatDate(item.at) });
              const rowConfirm = item.kind === "recording" && confirm?.id === item.id ? confirm.kind : null;
              return (
                <li
                  key={`${item.kind}:${item.id}`}
                  className="record-row"
                  data-testid={`record-${item.id}`}
                  data-kind={item.kind}
                  data-deleted={item.deleted ? "true" : "false"}
                  data-confirming={rowConfirm ? "true" : undefined}
                >
                  <span className="record-icon" aria-hidden="true">{item.kind === "note" ? <NotebookPen size={16} /> : <Mic size={16} />}</span>
                  <div className="record-main">
                    <strong className="record-title">{title}</strong>
                    {item.preview ? <span className="record-preview">{item.preview}</span> : null}
                    <span className="detail-muted record-meta">
                      {[place, item.kind === "note" ? props.formatDate(item.at) : item.durationMs !== null ? formatClockMs(item.durationMs) : ""].filter(Boolean).join(" · ")}
                    </span>
                    {item.kind === "recording" ? (
                      <span className="record-chips">
                        {item.stage ? <span className={`chip ${stageChipClass(item.stage)}`} data-testid={`record-stage-${item.id}`}>{stateLabel(item.stage)}</span> : null}
                        {item.audioState && item.audioState !== "none" ? <span className={`chip ${audioChipClass(item.audioState)}`} data-testid={`record-audio-${item.id}`}>{stateLabel(item.audioState)}</span> : null}
                      </span>
                    ) : item.tags.length ? <span className="record-chips">{item.tags.map((tag) => <span key={tag} className="chip chip-neutral">{tag}</span>)}</span> : null}
                  </div>
                  <div className="record-actions">
                    {item.kind === "note" ? (
                      item.deleted ? (
                        <button type="button" className="secondary-button btn-sm" data-testid={`record-restore-${item.id}`} disabled={busyId !== null} onClick={() => void act(item.id, "notes.undelete", { objectId: item.id }, t("records.restored"))}><Undo2 size={13} aria-hidden="true" />{t("records.restore")}</button>
                      ) : (
                        <>
                          <button type="button" className="secondary-button btn-sm" data-testid={`record-open-${item.id}`} onClick={() => props.onOpenNote(item.id)}>{t("records.open")}</button>
                          {item.hasSource ? <button type="button" className="secondary-button btn-sm" data-testid={`record-source-${item.id}`} onClick={() => props.onOpenNoteSource(item.id)}>{t("records.source")}</button> : null}
                          <button type="button" className="ghost-button btn-sm models-conn-delete" data-testid={`record-delete-${item.id}`} disabled={busyId !== null} onClick={() => void act(item.id, "notes.delete", { objectId: item.id }, t("records.deletedDone"))}><Trash2 size={13} aria-hidden="true" />{t("records.delete")}</button>
                        </>
                      )
                    ) : (() => {
                      const isRecording = item.stage === "recording" || item.stage === "starting";
                      const isProcessing = item.stage === "filtering" || item.stage === "transcribing";
                      const canClean = !isRecording && (item.audioState === "retained" || item.audioState === "staged");
                      if (rowConfirm === "clean") {
                        return (
                          <div className="voice-confirm-bar" data-kind="clean" role="alertdialog" aria-label={t("records.cleanAsk")} data-testid={`record-clean-confirm-box-${item.id}`}>
                            <span>{t("records.cleanAsk")}</span>
                            <span className="settings-inline-confirm-actions">
                              <button type="button" className="secondary-button btn-sm" data-testid={`record-clean-cancel-${item.id}`} disabled={busyId !== null} onClick={() => setConfirm(null)}>{t("common.cancel")}</button>
                              <button type="button" className="voice-clean-button voice-clean-confirm btn-sm" data-testid={`record-clean-confirm-${item.id}`} disabled={busyId !== null} onClick={() => { setConfirm(null); void act(item.id, "capture.retain", { sessionId: item.id, action: "discard" }, t("records.cleaned")); }}>{t("records.cleanConfirm")}</button>
                            </span>
                          </div>
                        );
                      }
                      if (rowConfirm === "delete") {
                        return (
                          <div className="voice-confirm-bar" data-kind="danger" role="alertdialog" aria-label={t("records.deleteRecordingAsk")} data-testid={`record-delete-confirm-box-${item.id}`}>
                            <span>{t("records.deleteRecordingAsk")}</span>
                            <span className="settings-inline-confirm-actions">
                              <button type="button" className="secondary-button btn-sm" data-testid={`record-delete-cancel-${item.id}`} disabled={busyId !== null} onClick={() => setConfirm(null)}>{t("common.cancel")}</button>
                              <button type="button" className="danger-button btn-sm" data-testid={`record-delete-confirm-${item.id}`} disabled={busyId !== null} onClick={() => { setConfirm(null); void act(item.id, "capture.delete", { sessionId: item.id }, t("records.recordingDeleted")); }}>{t("records.deleteRecordingConfirm")}</button>
                            </span>
                          </div>
                        );
                      }
                      return (
                        <>
                          <button type="button" className="secondary-button btn-sm" data-testid={`record-review-${item.id}`} onClick={() => props.onOpenRecording(item.id, item.workId)}>{t("records.review")}</button>
                          {item.stage && RETRYABLE.includes(item.stage) ? <button type="button" className="secondary-button btn-sm" data-testid={`record-retry-${item.id}`} disabled={busyId !== null} onClick={() => void act(item.id, "capture.retry", { sessionId: item.id }, t("records.retried"))}><RotateCcw size={13} aria-hidden="true" />{t("records.retry")}</button> : null}
                          {canClean ? (
                            <button type="button" className="voice-clean-button" data-testid={`record-clean-${item.id}`} disabled={busyId !== null || isProcessing} onClick={() => setConfirm({ id: item.id, kind: "clean" })}>
                              <Eraser size={13} aria-hidden="true" />
                              <span>{t("records.clean")}</span>
                            </button>
                          ) : null}
                          <button type="button" className="voice-delete-button" data-testid={`record-delete-${item.id}`} disabled={busyId !== null || isRecording} onClick={() => setConfirm({ id: item.id, kind: "delete" })}>
                            <Trash2 size={13} aria-hidden="true" />
                            <span>{t("records.deleteRecording")}</span>
                          </button>
                        </>
                      );
                    })()}
                  </div>
                </li>
              );
            })}
          </ul>
          <Pager testId="records-pager" offset={offset} limit={PAGE} total={total} onPage={setOffset} previous={t("pager.previous")} next={t("pager.next")} label={(from, to, count) => t("pager.range", { from, to, total: count })} />
        </>
      )}
    </SettingsPage>
  );
}
