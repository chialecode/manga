import { useEffect, useMemo, useRef, useState } from "react";
import { AtSign, Check, Eraser, FileText, Mic, Network, Pause, Play, Settings, Square, Trash2 } from "lucide-react";
import type { SessionRefInput } from "@manga/contracts";
import type { MessageKey, Translator } from "@manga/i18n";
import type { DockScope } from "../agent-surface.ts";
import type { MindmapInsertItem } from "../components/add-to-mindmap.tsx";
import type { QuickCaptureHandle } from "../hooks/use-quick-capture.ts";
import { attempt } from "../lib/api.ts";
import { voiceSourceLabel } from "../lib/chat-model.ts";
import { formatClock } from "../readers/video-model.ts";
import { useServices } from "../workspace/services.tsx";
import type { BatchRecordRef, DockBatchSelection } from "./dock-batch-bar.tsx";
import { creativeRecordFromScopeItem, type DockCreativeInsert } from "./dock-creative-insert.ts";
import { CreativeInsertButton, recordsFilter, useCardFocus, type DockCardFocus } from "./dock-shared.tsx";
import { TagStrip } from "./tag-picker.tsx";
import { useScopeRecords, type DockRecordFilterMode, type ScopeRecordItemView, type ScopeRecordVoiceSourceView } from "./use-scope-records.ts";

type T = Translator["t"];
const LIVE_STAGES = new Set(["recording", "recorded", "filtering", "awaiting_asr", "transcribing", "pending"]);

function VoiceCard(props: {
  t: T;
  item: ScopeRecordItemView;
  formatDate: (value: string) => string;
  cited: boolean;
  focused?: boolean;
  onJumpSource: (item: ScopeRecordItemView, source: ScopeRecordVoiceSourceView) => void;
  onReview: (item: ScopeRecordItemView) => void;
  onOrganize: (item: ScopeRecordItemView) => Promise<void>;
  onTag: (sessionId: string, tags: string[]) => Promise<boolean>;
  onSelectTag?: (tag: string) => void;
  onClean: (sessionId: string) => Promise<boolean>;
  onDelete: (sessionId: string) => Promise<boolean>;
  onCite: (item: ScopeRecordItemView) => void;
  onAddToMindmap?: (item: ScopeRecordItemView) => void;
  creativeInsert?: DockCreativeInsert;
  onError: (message: string) => void;
  batchMode?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
}) {
  const { t, item } = props;
  const audio = useRef<HTMLAudioElement>(null);
  const mounted = useRef(true);
  const [playing, setPlaying] = useState(false);
  const [confirmMode, setConfirmMode] = useState<"clean" | "delete" | null>(null);
  const [busy, setBusy] = useState(false);
  const stageKey = item.stage ?? "done";
  const stageLabel = t(`review.stage.${stageKey}` as MessageKey);
  const isRecording = stageKey === "recording" || stageKey === "starting";
  const isProcessing = stageKey === "filtering" || stageKey === "transcribing";
  const playable = item.playable ?? (item.audioState === "retained");
  const canClean = !isRecording && (item.audioState === "retained" || item.audioState === "staged");
  const isCleaned = item.audioState === "cleaned";
  const transcriptText = item.text || item.preview;
  const sources = item.sources ?? [];
  const originLabel = [item.workTitle, item.resourceLabel].filter(Boolean).join(" · ");

  useEffect(() => {
    mounted.current = true;
    const element = audio.current;
    return () => {
      mounted.current = false;
      element?.pause();
    };
  }, []);

  useEffect(() => {
    if (!playable && audio.current) {
      audio.current.pause();
      audio.current.removeAttribute("src");
      setPlaying(false);
    }
  }, [playable]);

  function stopPlayback() {
    const element = audio.current;
    if (!element) return;
    element.pause();
    element.removeAttribute("src");
    setPlaying(false);
  }

  async function togglePlay() {
    const element = audio.current;
    if (!element) return;
    if (playing) { element.pause(); return; }
    if (!element.src) {
      const handle = await attempt<{ url: string }>("capture.audioHandle", { sessionId: item.id });
      if (!mounted.current || audio.current !== element) return;
      if (!handle.ok) { props.onError(handle.error.message); return; }
      element.src = handle.value.url;
    }
    if (!mounted.current || audio.current !== element) return;
    try { await element.play(); } catch { if (mounted.current) setPlaying(false); }
  }

  async function confirmClean() {
    if (busy) return;
    stopPlayback();
    setBusy(true);
    try {
      await props.onClean(item.id);
    } finally {
      if (mounted.current) { setConfirmMode(null); setBusy(false); }
    }
  }

  async function confirmDelete() {
    if (busy || isRecording) return;
    stopPlayback();
    setBusy(true);
    try {
      await props.onDelete(item.id);
    } finally {
      if (mounted.current) { setConfirmMode(null); setBusy(false); }
    }
  }

  return (
    <article
      className={`dock-card dock-voice-card${props.selected ? " is-selected" : ""}`}
      data-testid={`dock-voice-card-${item.id}`}
      data-stage={stageKey}
      data-audio-state={item.audioState ?? "none"}
      data-focused={props.focused ? "true" : undefined}
    >
      <header className="dock-card-head">
        <span className="dock-voice-title-group">
          {props.batchMode ? (
            <input
              type="checkbox"
              className="dock-batch-check"
              data-testid={`dock-batch-check-recording-${item.id}`}
              checked={Boolean(props.selected)}
              aria-label={t("dock.batch.selectItem", { title: item.title || t("chat.kind.voice") })}
              onChange={() => props.onToggleSelect?.()}
            />
          ) : null}
          <span className="chip" data-testid={`dock-voice-stage-${item.id}`} data-live={LIVE_STAGES.has(stageKey) ? "true" : "false"}>{stageLabel}</span>
          {isCleaned ? <span className="chip chip-quiet voice-cleaned-badge" data-testid={`dock-voice-cleaned-${item.id}`}>{t("chat.voice.audioCleaned")}</span> : null}
          <span className="dock-card-duration">{formatClock(item.durationMs ?? 0)}</span>
        </span>
        <time className="dock-card-time" dateTime={item.at}>{props.formatDate(item.at)}</time>
      </header>
      {originLabel ? <div className="dock-card-meta"><span className="dock-card-origin truncate" title={originLabel}>{originLabel}</span></div> : null}
      {transcriptText ? (
        <p className="dock-card-text" data-testid={`dock-voice-text-${item.id}`}>{transcriptText}</p>
      ) : (
        <p className="dock-card-text detail-muted">{stageLabel}</p>
      )}
      {sources.length > 0 ? (
        <ul className="bubble-sources" data-testid={`dock-voice-sources-${item.id}`}>
          {sources.slice(0, 6).map((source, index) => (
            <li key={`${source.startMs}:${index}`}>
              <button type="button" className="bubble-source" disabled={!source.locator} onClick={() => props.onJumpSource(item, source)}>
                {voiceSourceLabel(t, source)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <TagStrip
        t={t}
        tags={item.tags}
        testIdPrefix={`dock-voice-tag-${item.id}`}
        onSelectTag={props.onSelectTag}
        disabled={busy}
        onChange={(next) => props.onTag(item.id, next)}
      />

      {confirmMode === "clean" ? (
        <div className="voice-confirm-bar" data-kind="clean" role="alertdialog" aria-label={t("chat.voice.cleanAsk")} data-testid={`dock-voice-clean-confirm-box-${item.id}`}>
          <span>{t("chat.voice.cleanAsk")}</span>
          <button type="button" className="voice-clean-button voice-clean-confirm" data-testid={`dock-voice-clean-confirm-${item.id}`} disabled={busy} onClick={() => void confirmClean()}>{t("chat.voice.cleanConfirm")}</button>
          <button type="button" className="secondary-button dock-mini-btn" data-testid={`dock-voice-clean-cancel-${item.id}`} disabled={busy} onClick={() => setConfirmMode(null)}>{t("chat.cancel")}</button>
        </div>
      ) : confirmMode === "delete" ? (
        <div className="voice-confirm-bar" data-kind="danger" role="alertdialog" aria-label={t("chat.voice.deleteAsk")} data-testid={`dock-voice-delete-confirm-box-${item.id}`}>
          <span>{t("chat.voice.deleteAsk")}</span>
          <button type="button" className="danger-button dock-mini-btn" data-testid={`dock-voice-delete-confirm-${item.id}`} disabled={busy} onClick={() => void confirmDelete()}>{t("chat.voice.deleteConfirm")}</button>
          <button type="button" className="secondary-button dock-mini-btn" data-testid={`dock-voice-delete-cancel-${item.id}`} disabled={busy} onClick={() => setConfirmMode(null)}>{t("chat.cancel")}</button>
        </div>
      ) : (
        <div className="dock-card-actions">
          {props.creativeInsert ? (
            <CreativeInsertButton
              t={t}
              creative={props.creativeInsert}
              record={creativeRecordFromScopeItem(t, item)}
              testId={`dock-voice-creative-${item.id}`}
              disabled={busy}
            />
          ) : null}
          <button
            type="button"
            className={`dock-card-btn ${props.cited ? "is-cited" : ""}`}
            title={props.cited ? t("dock.uncite") : undefined}
            data-testid={`dock-voice-cite-${item.id}`}
            disabled={busy}
            onClick={() => props.onCite(item)}
          >
            {props.cited ? <Check size={12} aria-hidden="true" /> : <AtSign size={12} aria-hidden="true" />}
            <span>{props.cited ? t("dock.cited") : t("dock.citeToChat")}</span>
          </button>
          {playable ? (
            <button type="button" className="dock-card-btn" data-testid={`dock-voice-play-${item.id}`} disabled={busy} onClick={() => void togglePlay()}>
              {playing ? <Pause size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
              <span>{playing ? t("chat.voice.pause") : t("chat.voice.play")}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="dock-card-btn"
            data-testid={`dock-voice-open-${item.id}`}
            disabled={busy}
            onClick={() => props.onReview(item)}
          >
            {t("chat.voice.review")}
          </button>
          {props.onAddToMindmap ? (
            <button
              type="button"
              className="dock-card-btn"
              data-testid={`dock-voice-mindmap-${item.id}`}
              disabled={busy}
              onClick={() => props.onAddToMindmap!(item)}
            >
              <Network size={12} aria-hidden="true" />
              <span>{t("mindmap.insert.action")}</span>
            </button>
          ) : null}
          {(stageKey === "done" || (item.segments?.done ?? 0) > 0) ? (
            <button
              type="button"
              className="dock-card-btn"
              data-testid={`dock-voice-organize-${item.id}`}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void props.onOrganize(item).finally(() => { if (mounted.current) setBusy(false); });
              }}
            >
              <FileText size={12} aria-hidden="true" />
              <span>{t("review.organize")}</span>
            </button>
          ) : null}
          {canClean ? (
            <button type="button" className="voice-clean-button dock-card-btn" data-testid={`dock-voice-clean-${item.id}`} disabled={busy || isProcessing} onClick={() => setConfirmMode("clean")}>
              <Eraser size={12} aria-hidden="true" />
              <span>{t("chat.voice.cleanAudio")}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="voice-delete-button dock-card-btn"
            data-testid={`dock-voice-delete-${item.id}`}
            disabled={busy || isRecording}
            aria-label={t("chat.voice.delete")}
            title={isRecording ? t("chat.voice.deleteRecordingDisabled") : t("chat.voice.delete")}
            onClick={() => setConfirmMode("delete")}
          >
            <Trash2 size={12} aria-hidden="true" />
            <span>{t("chat.voice.delete")}</span>
          </button>
        </div>
      )}
      <audio ref={audio} preload="none" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
    </article>
  );
}

/**
 * The `录音` kind of the dock's `全部` tab (scope filter shared by the tab, passed in as `filterMode`): status filter,
 * recording cards with review/jump/playback/organize/clean/2-step delete/`引用到对话`,
 * and a dedicated bottom recording control bar (`F8` toggle, live timer & level, retention hint).
 */
export function DockVoiceTab(props: {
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
  creativeInsert?: DockCreativeInsert;
}) {
  const s = useServices();
  const { t, i18n } = s;
  const { dockScope, quickCapture } = props;
  const [stateFilter, setStateFilter] = useState<string>("");
  const listRef = useRef<HTMLDivElement>(null);

  const filter = useMemo(
    () => recordsFilter(props.filterMode, dockScope, "recording", { state: stateFilter, tag: props.selectedTag ?? undefined }),
    [props.filterMode, dockScope.workId, dockScope.resourceId, stateFilter, props.selectedTag],
  );

  const { items, status, reload } = useScopeRecords(dockScope.scope, filter, {
    version: s.shelfKey + props.recordsVersion + s.listsVersion,
    conversationVersion: s.conversationVersion,
    enabled: s.voiceOn,
  });
  const flashId = useCardFocus(listRef, "dock-voice-card-", props.focus, items, props.onFocusConsumed);
  const batchActive = Boolean(props.batch?.active && s.voiceOn);
  const onVisibleChange = props.batch?.onVisibleChange;
  const selectableItems = useMemo<BatchRecordRef[]>(() => (s.voiceOn ? items.map((item) => ({
    kind: "recording",
    id: item.id,
    title: item.title || item.preview || t("chat.kind.voice"),
    tags: Array.isArray(item.tags) ? item.tags : [],
    record: creativeRecordFromScopeItem(t, item),
  })) : []), [items, s.voiceOn, t]);
  useEffect(() => {
    if (!batchActive || !onVisibleChange || status !== "ready") return;
    onVisibleChange(selectableItems);
  }, [batchActive, onVisibleChange, status, selectableItems]);

  if (!s.voiceOn) {
    return (
      <div className="dock-tab-pane dock-voice-off" data-testid="dock-voice-pane">
        <div className="dock-empty-box">
          <p className="detail-muted">{t("dock.voice.moduleOff")}</p>
          <button type="button" className="secondary-button" onClick={() => s.open.settings("modules")}>
            <Settings size={14} aria-hidden="true" />
            <span>{t("dock.voice.openModules")}</span>
          </button>
        </div>
      </div>
    );
  }

  const recState = s.recorder.state;
  const recording = recState.phase !== "idle";
  const toggleKey = s.recorder.settings.toggleKey;
  const retentionKey = s.recorder.settings.retention;
  const retentionLabel = retentionKey === "keep"
    ? t("dock.voice.retention.keep")
    : retentionKey === "discard"
      ? t("dock.voice.retention.clean")
      : t("dock.voice.retention.ask");

  return (
    <div className="dock-tab-pane" data-testid="dock-voice-pane">
      <div className="dock-toolbar" data-testid="dock-voice-filters">
        <select
          className="dock-state-select"
          data-testid="dock-voice-state-filter"
          aria-label={t("dock.voice.statusFilter")}
          value={stateFilter}
          onChange={(event) => setStateFilter(event.target.value)}
        >
          <option value="">{t("dock.voice.statusAll")}</option>
          <option value="done">{t("review.stage.done")}</option>
          <option value="transcribing">{t("review.stage.transcribing")}</option>
          <option value="retained">{t("dock.voice.statusRetained")}</option>
          <option value="cleaned">{t("chat.voice.audioCleaned")}</option>
        </select>
      </div>

      <div className="dock-scroll-list" data-testid="dock-voice-list" ref={listRef}>
        {status === "loading" && items.length === 0 ? (
          <p className="dock-empty detail-muted">{t("status.loading")}</p>
        ) : items.length === 0 ? (
          <p className="dock-empty detail-muted" data-testid="dock-voice-empty">
            {props.selectedTag ? t("dock.tags.filteredEmpty") : t("dock.voice.empty")}
          </p>
        ) : (
          items.map((item) => (
            <VoiceCard
              key={item.id}
              t={t}
              item={item}
              formatDate={i18n.formatDate}
              cited={props.citedKeys.has(`recording:${item.id}`)}
              focused={flashId === item.id}
              onJumpSource={(voice, source) => {
                const resourceId = source.resourceId ?? voice.resourceId;
                if (resourceId && source.locator) void s.open.anchor({ resourceId, resourceRevisionId: undefined, locator: source.locator } as never);
                else s.reviewRecording({ sessionId: voice.id });
              }}
              onReview={(voice) => s.reviewRecording({ sessionId: voice.id })}
              onOrganize={async (voice) => {
                const res = await attempt("capture.organize", { sessionId: voice.id });
                if (!res.ok) s.setError(res.error.message);
                else s.reviewRecording({ sessionId: voice.id });
              }}
              onTag={async (sessionId, tags) => {
                const ok = await quickCapture.tagVoice(sessionId, tags);
                if (ok) void reload();
                return ok;
              }}
              onSelectTag={props.onSelectTag}
              onClean={async (sessionId) => {
                const ok = await quickCapture.cleanVoice(sessionId);
                if (ok) void reload();
                return ok;
              }}
              onDelete={async (sessionId) => {
                const ok = await quickCapture.deleteVoice(sessionId);
                if (ok) void reload();
                return ok;
              }}
              onCite={(voice) => props.onCiteToChat(
                { kind: "recording", targetId: voice.id, ...(voice.workId ? { workId: voice.workId } : {}) },
                voice.title || t("chat.kind.voice"),
              )}
              onAddToMindmap={props.onAddToMindmap ? (voice) => props.onAddToMindmap!([{ kind: "recording", id: voice.id, title: voice.title || voice.preview || t("chat.kind.voice") }]) : undefined}
              creativeInsert={props.creativeInsert}
              onError={s.setError}
              batchMode={batchActive}
              selected={batchActive && Boolean(props.batch?.selectedKeys.has(`recording:${item.id}`))}
              onToggleSelect={() => props.batch?.onToggle({
                kind: "recording",
                id: item.id,
                title: item.title || item.preview || t("chat.kind.voice"),
                tags: Array.isArray(item.tags) ? item.tags : [],
                record: creativeRecordFromScopeItem(t, item),
              })}
            />
          ))
        )}
      </div>

      {!batchActive ? (
        <div className="dock-bottom-bar dock-voice-recorder" data-testid="dock-voice-recorder" data-phase={recState.phase}>
          <div className="dock-voice-recorder-meta">
            <span className="dock-voice-target truncate">
              {dockScope.label ? t("dock.voice.bindTarget", { target: dockScope.label }) : t("dock.voice.bindGlobal")}
            </span>
            <span className="dock-voice-retention detail-muted">{retentionLabel}</span>
          </div>
          {recording ? (
            <div className="dock-voice-meter" aria-hidden="true">
              <div className="dock-voice-meter-fill" style={{ width: `${Math.min(100, Math.max(6, Math.round(recState.level * 100)))}%` }} />
            </div>
          ) : null}
          <button
            type="button"
            className={`dock-voice-record-btn ${recording ? "is-recording" : ""}`}
            data-testid="dock-voice-record-toggle"
            data-phase={recState.phase}
            aria-pressed={recording}
            aria-label={recording ? t("record.stop") : t("record.startKey", { key: toggleKey })}
            onClick={() => {
              if (recState.phase === "idle") s.recorder.toggle();
              else if (recState.phase === "recording") void s.recorder.stop("user");
            }}
          >
            {recording ? <Square size={15} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
            <span>{recording ? t("dock.voice.stopNow", { time: formatClock(recState.elapsedMs) }) : t("record.startKey", { key: toggleKey })}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
