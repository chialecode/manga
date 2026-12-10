import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowUpRight, Check, Film, Plus, Search, Tag } from "lucide-react";
import {
  ROUGHCUT_CANDIDATE_SOURCES,
  type RoughcutCandidate,
  type RoughcutCandidateSource,
  type RoughcutCandidatesResult,
} from "@manga/contracts";
import type { MessageKey, Translator } from "@manga/i18n";
import { asArray, attempt } from "../lib/api.ts";
import { isImeEvent } from "../lib/ime.ts";
import { onListsChanged } from "../lib/lists-changed.ts";
import { lengthText } from "../pages/projects/roughcut/roughcut-model.ts";
import { formatClock, parseClock } from "../readers/video-model.ts";
import { useServices } from "../workspace/services.tsx";
import "../styles-clips.css";

type T = Translator["t"];
type SourceFilter = "all" | RoughcutCandidateSource;

const SOURCE_FILTERS: readonly SourceFilter[] = ["all", ...ROUGHCUT_CANDIDATE_SOURCES];

const EMPTY_COUNTS: Record<SourceFilter, number> = {
  all: 0,
  clip: 0,
  note_range: 0,
  voice_segment: 0,
  sibling_cut: 0,
  note_point: 0,
  screenshot: 0,
  episode: 0,
};

const BIN_NOTICE_TOPICS = new Set([
  "clip.changed",
  "roughcut.changed",
  "screenshot.saved",
  "screenshot.tagged",
  "screenshot.deleted",
  "note.tagged",
  "records.tagsChanged",
  "capture.changed",
  "work.updated",
  "proposal.changed",
]);

const DEFAULT_EPISODE_SPAN_MS = 10_000;

export type DockRoughcutClipsTabProps = {
  cutId: string;
  projectId: string | null;
  /** Monotonic version counter bumped on clip.changed / roughcut.changed / listsVersion. */
  version: number;
  onAddedToCut?: () => void;
};

function formatCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

function validateEpisodeRange(
  inText: string,
  outText: string,
  durationMs: number | null,
): { inMs: number; outMs: number } | "time" | "range" {
  const inMs = parseClock(inText);
  const outMs = parseClock(outText);
  if (inMs === null || outMs === null) return "time";
  if (inMs < 0 || !(outMs > inMs)) return "range";
  if (durationMs !== null && durationMs > 0 && outMs > durationMs) return "range";
  return { inMs, outMs };
}

function EpisodeCandidateControls(props: {
  t: T;
  item: RoughcutCandidate;
  adding: boolean;
  onJump: (item: RoughcutCandidate) => void;
  onQuickAdd: (item: RoughcutCandidate, inMs: number, outMs: number) => Promise<boolean>;
}) {
  const { t, item, adding } = props;
  const maxDurationMs = item.sourceDurationMs ?? (item.durationMs > 0 ? item.durationMs : null);
  const defaultOutMs = maxDurationMs && maxDurationMs > 0
    ? Math.min(maxDurationMs, DEFAULT_EPISODE_SPAN_MS)
    : DEFAULT_EPISODE_SPAN_MS;

  const [inText, setInText] = useState("0:00");
  const [outText, setOutText] = useState(() => formatClock(defaultOutMs));
  const [errorKind, setErrorKind] = useState<"time" | "range" | null>(null);
  const [composing, setComposing] = useState(false);

  const submitQuickAdd = async () => {
    if (!item.available || adding) return;
    const checked = validateEpisodeRange(inText, outText, maxDurationMs);
    if (typeof checked === "string") {
      setErrorKind(checked);
      return;
    }
    setErrorKind(null);
    await props.onQuickAdd(item, checked.inMs, checked.outMs);
  };

  return (
    <div className="dock-rc-episode-quick" data-testid={`dock-rc-episode-form-${item.id}`}>
      <div className="dock-rc-episode-inputs">
        <label className="dock-rc-time-field">
          <span>{t("roughcut.clip.in")}</span>
          <input
            type="text"
            className="dock-rc-time-input"
            inputMode="decimal"
            spellCheck={false}
            data-testid={`dock-rc-ep-in-${item.id}`}
            value={inText}
            disabled={!item.available || adding}
            aria-invalid={errorKind ? true : undefined}
            onChange={(event) => {
              setInText(event.target.value);
              if (errorKind) setErrorKind(null);
            }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(event) => {
              if (isImeEvent(event, composing)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void submitQuickAdd();
              }
            }}
          />
        </label>
        <span className="dock-rc-time-dash" aria-hidden="true">–</span>
        <label className="dock-rc-time-field">
          <span>{t("roughcut.clip.out")}</span>
          <input
            type="text"
            className="dock-rc-time-input"
            inputMode="decimal"
            spellCheck={false}
            data-testid={`dock-rc-ep-out-${item.id}`}
            value={outText}
            disabled={!item.available || adding}
            aria-invalid={errorKind ? true : undefined}
            onChange={(event) => {
              setOutText(event.target.value);
              if (errorKind) setErrorKind(null);
            }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(event) => {
              if (isImeEvent(event, composing)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void submitQuickAdd();
              }
            }}
          />
        </label>
      </div>
      {errorKind ? (
        <p className="dock-rc-ep-error" role="alert" data-testid={`dock-rc-ep-error-${item.id}`}>
          {t(errorKind === "time" ? "roughcut.timeInvalid" : "roughcut.rangeInvalid")}
        </p>
      ) : null}
      <div className="dock-rc-actions">
        <button
          type="button"
          className="dock-card-btn"
          data-testid={`dock-rc-jump-${item.id}`}
          disabled={!item.available}
          title={item.available ? t("roughcut.bin.markInVideo") : t("roughcut.bin.unavailable")}
          onClick={() => props.onJump(item)}
        >
          <ArrowUpRight size={12} aria-hidden="true" />
          <span>{t("roughcut.bin.markInVideo")}</span>
        </button>
        <span className="flex-1" />
        <button
          type="button"
          className="dock-rc-add-btn"
          data-testid={`dock-rc-add-${item.id}`}
          disabled={!item.available || adding}
          title={item.available ? t("roughcut.bin.add") : t("roughcut.bin.unavailable")}
          onClick={() => void submitQuickAdd()}
        >
          <Plus size={12} aria-hidden="true" />
          <span>{t("roughcut.bin.add")}</span>
        </button>
      </div>
    </div>
  );
}

/**
 * Rough Cut right-sidebar 7-source Clip Bin: aggregates standalone clips, interval notes,
 * voice transcript segments, sibling rough-cut clips, point notes, video screenshots, and
 * project episodes via `roughcut.candidates`, enabling one-click addition into the open sequence.
 */
export function DockRoughcutClipsTab(props: DockRoughcutClipsTabProps): ReactNode {
  const s = useServices();
  const { t } = s;
  const { cutId, projectId, version, onAddedToCut } = props;

  const [source, setSource] = useState<SourceFilter>("all");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<RoughcutCandidate[]>([]);
  const [counts, setCounts] = useState<Record<SourceFilter, number>>(EMPTY_COUNTS);
  const [availableTags, setAvailableTags] = useState<Array<{ tag: string; count: number }>>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [addingId, setAddingId] = useState<string | null>(null);
  const addingRef = useRef(false);
  const requestRef = useRef(0);

  // Reset local filters when switching to a different rough cut sequence.
  useEffect(() => {
    setSource("all");
    setSelectedTag(null);
    setQuery("");
    setAddingId(null);
  }, [cutId]);

  const queryPayload = useMemo(() => ({
    cutId,
    ...(source !== "all" ? { source } : {}),
    ...(selectedTag ? { tag: selectedTag } : {}),
    ...(query.trim() ? { q: query.trim() } : {}),
    limit: 200,
  }), [cutId, source, selectedTag, query]);
  const payloadKey = JSON.stringify(queryPayload);
  const payloadRef = useRef(queryPayload);
  payloadRef.current = queryPayload;

  const reload = useCallback(async () => {
    if (!cutId) return;
    const mine = ++requestRef.current;
    const res = await attempt<RoughcutCandidatesResult>("roughcut.candidates", payloadRef.current);
    if (mine !== requestRef.current) return;
    if (!res.ok) {
      setStatus("error");
      s.setError(res.error.message);
      return;
    }
    setItems(asArray<RoughcutCandidate>(res.value.items));
    setCounts({ ...EMPTY_COUNTS, ...(res.value.counts ?? {}) });
    setAvailableTags(asArray<{ tag: string; count: number }>(res.value.availableTags));
    setStatus("ready");
  }, [cutId, payloadKey, s.setError]);

  useEffect(() => {
    setStatus((prev) => (prev === "error" ? "loading" : prev));
    void reload();
  }, [reload, version, s.shelfKey, s.listsVersion]);

  useEffect(() => {
    if (!cutId) return;
    const offLists = onListsChanged(() => { void reload(); }, 120);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const offNotice = window.manga?.onNotice?.((notice) => {
      if (!BIN_NOTICE_TOPICS.has(notice.topic)) return;
      if (notice.topic === "roughcut.changed") {
        const noticeCutId = notice.payload.cutId;
        const noticeProjectId = notice.payload.projectId;
        if (noticeCutId !== cutId && (!projectId || noticeProjectId !== projectId)) return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => { void reload(); }, 120);
    });
    return () => {
      offLists();
      clearTimeout(timer);
      offNotice?.();
    };
  }, [cutId, projectId, reload]);

  const addCandidateToCut = useCallback(async (
    item: RoughcutCandidate,
    inMs: number,
    outMs: number,
  ): Promise<boolean> => {
    if (!item.available || addingRef.current) return false;
    addingRef.current = true;
    setAddingId(item.id);
    try {
      const clipLabel = (item.title || item.unitLabel || item.resourceLabel || "").trim().slice(0, 200);
      const res = await attempt("roughcut.edit", {
        cutId,
        label: t("roughcut.op.add"),
        actions: [{
          type: "add",
          resourceId: item.resourceId,
          resourceRevisionId: item.resourceRevisionId,
          inMs,
          outMs,
          ...(clipLabel ? { label: clipLabel } : {}),
        }],
      });
      if (!res.ok) {
        const reason = (res.error.details as { reason?: string } | undefined)?.reason;
        s.setError(
          reason === "busy"
            ? t("roughcut.busy")
            : reason === "range"
              ? t("roughcut.rangeInvalid")
              : res.error.message,
        );
        return false;
      }
      if (item.source !== "episode") {
        setItems((prev) => prev.map((entry) => (entry.id === item.id ? { ...entry, alreadyInCut: true } : entry)));
      }
      s.setNotice(t("roughcut.bin.added"));
      onAddedToCut?.();
      void reload();
      return true;
    } finally {
      addingRef.current = false;
      setAddingId(null);
    }
  }, [cutId, t, s, onAddedToCut, reload]);

  const jumpToCandidate = useCallback((item: RoughcutCandidate) => {
    if (!item.available) return;
    if (item.source === "episode") {
      void s.open.resource(
        { resourceId: item.resourceId, mediaKind: "video", workId: item.workId },
        { title: item.unitLabel || item.resourceLabel },
      );
      return;
    }
    void s.open.anchor({
      resourceId: item.resourceId,
      resourceRevisionId: item.resourceRevisionId,
      locator: { kind: "temporal", startMs: item.inMs, endMs: item.outMs },
    });
  }, [s.open]);

  const tagOptions = useMemo(() => {
    if (!selectedTag || availableTags.some((entry) => entry.tag === selectedTag)) {
      return availableTags;
    }
    return [{ tag: selectedTag, count: 0 }, ...availableTags];
  }, [availableTags, selectedTag]);

  const hasActiveFilter = source !== "all" || Boolean(selectedTag) || Boolean(query.trim());

  return (
    <div className="dock-tab-pane dock-rc-bin" data-testid="dock-roughcut-clips-pane" data-cut-id={cutId}>
      <div className="dock-rc-controls" data-testid="dock-rc-controls">
        <div className="dock-rc-search-row">
          <label className="dock-search-wrap">
            <Search size={13} aria-hidden="true" />
            <input
              type="search"
              className="dock-search-input"
              data-testid="dock-rc-search"
              value={query}
              placeholder={t("roughcut.bin.searchPlaceholder")}
              aria-label={t("roughcut.bin.searchPlaceholder")}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {tagOptions.length > 0 ? (
            <select
              className="dock-state-select dock-rc-tag-select"
              data-testid="dock-rc-tag-filter"
              aria-label={t("dock.tags.filterLabel")}
              value={selectedTag ?? ""}
              onChange={(event) => setSelectedTag(event.target.value || null)}
            >
              <option value="">{t("dock.tags.all")}</option>
              {tagOptions.map((entry) => (
                <option key={entry.tag} value={entry.tag}>
                  {entry.count > 0 ? `${entry.tag} (${entry.count})` : entry.tag}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        <div className="dock-rc-filters" role="group" aria-label={t("dock.kind.label")} data-testid="dock-rc-filters">
          {SOURCE_FILTERS.map((key) => {
            const active = source === key;
            const count = counts[key] ?? 0;
            return (
              <button
                key={key}
                type="button"
                className={`dock-rc-filter-pill${active ? " is-active" : ""}`}
                data-testid={`dock-rc-filter-${key}`}
                aria-pressed={active}
                onClick={() => setSource(key)}
              >
                <span>{t(`roughcut.bin.filter.${key}` as MessageKey)}</span>
                {count > 0 ? (
                  <span className="dock-tab-count" data-testid={`dock-rc-filter-${key}-count`}>
                    {formatCount(count)}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <div className="dock-scroll-list" data-testid="dock-rc-list">
        {status === "loading" && items.length === 0 ? (
          <p className="dock-empty detail-muted">{t("status.loading")}</p>
        ) : items.length === 0 ? (
          <p className="dock-empty detail-muted" data-testid="dock-rc-empty">
            {hasActiveFilter ? t("roughcut.bin.filteredEmpty") : t("roughcut.bin.empty")}
          </p>
        ) : (
          items.map((item) => {
            const origin = [item.workTitle, item.unitLabel || item.resourceLabel].filter(Boolean).join(" · ");
            const isEpisode = item.source === "episode";
            const showPreview = Boolean(item.preview && item.preview.trim() && item.preview.trim() !== item.title.trim());
            const isAdding = addingId === item.id;
            const rangeText = `${formatClock(item.inMs)}–${formatClock(item.outMs)}`;
            const durationMs = isEpisode ? (item.sourceDurationMs ?? item.durationMs) : item.durationMs;

            return (
              <article
                key={item.id}
                className={`dock-card dock-rc-card${item.alreadyInCut ? " is-in-cut" : ""}${!item.available ? " is-unavailable" : ""}`}
                data-testid={`dock-rc-card-${item.id}`}
                data-source={item.source}
                data-in-cut={item.alreadyInCut ? "true" : undefined}
              >
                <header className="dock-rc-head">
                  <span
                    className={`dock-rc-source-badge is-${item.source}`}
                    data-testid={`dock-rc-source-${item.id}`}
                  >
                    {t(`roughcut.bin.source.${item.source}` as MessageKey)}
                  </span>
                  {origin ? (
                    <span className="dock-rc-origin truncate" title={origin}>{origin}</span>
                  ) : null}
                </header>

                <div className="dock-clip-time-row">
                  {!isEpisode ? (
                    <span className="dock-clip-range" data-testid={`dock-rc-range-${item.id}`}>
                      <Film size={11} aria-hidden="true" />
                      <span>{rangeText}</span>
                    </span>
                  ) : null}
                  {durationMs > 0 ? (
                    <span className="dock-clip-dur" data-testid={`dock-rc-duration-${item.id}`}>
                      {lengthText(durationMs)}
                    </span>
                  ) : null}
                  {item.isPointDefault ? (
                    <span className="dock-rc-point-hint" data-testid={`dock-rc-point-hint-${item.id}`}>
                      {t("roughcut.bin.pointWindow")}
                    </span>
                  ) : null}
                  {!item.available ? (
                    <span className="dock-clip-missing" data-testid={`dock-rc-unavailable-${item.id}`}>
                      <AlertTriangle size={10} aria-hidden="true" />
                      <span>{t("roughcut.bin.unavailable")}</span>
                    </span>
                  ) : null}
                </div>

                {item.title ? (
                  <strong className="dock-card-title truncate" title={item.title}>{item.title}</strong>
                ) : null}
                {showPreview ? (
                  <p className="dock-rc-preview" title={item.preview}>{item.preview}</p>
                ) : null}

                {item.tags.length > 0 ? (
                  <div className="dock-rc-tags">
                    {item.tags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className={`dock-rc-tag-btn${selectedTag === tag ? " is-active" : ""}`}
                        data-testid={`dock-rc-tag-${item.id}-${tag}`}
                        onClick={() => setSelectedTag((current) => (current === tag ? null : tag))}
                      >
                        <Tag size={10} aria-hidden="true" />
                        <span className="truncate">{tag}</span>
                      </button>
                    ))}
                  </div>
                ) : null}

                {isEpisode ? (
                  <EpisodeCandidateControls
                    t={t}
                    item={item}
                    adding={isAdding}
                    onJump={jumpToCandidate}
                    onQuickAdd={addCandidateToCut}
                  />
                ) : (
                  <div className="dock-rc-actions">
                    <button
                      type="button"
                      className="dock-card-btn"
                      data-testid={`dock-rc-jump-${item.id}`}
                      disabled={!item.available}
                      title={item.available ? t("roughcut.bin.openVideo") : t("roughcut.bin.unavailable")}
                      onClick={() => jumpToCandidate(item)}
                    >
                      <ArrowUpRight size={12} aria-hidden="true" />
                      <span>{t("roughcut.bin.openVideo")}</span>
                    </button>
                    <span className="flex-1" />
                    <button
                      type="button"
                      className={`dock-rc-add-btn${item.alreadyInCut ? " is-in-cut" : ""}`}
                      data-testid={`dock-rc-add-${item.id}`}
                      data-in-cut={item.alreadyInCut ? "true" : undefined}
                      disabled={item.alreadyInCut || !item.available || isAdding}
                      title={
                        !item.available
                          ? t("roughcut.bin.unavailable")
                          : item.alreadyInCut
                            ? t("roughcut.bin.inCut")
                            : t("roughcut.bin.add")
                      }
                      onClick={() => void addCandidateToCut(item, item.inMs, item.outMs)}
                    >
                      {item.alreadyInCut ? (
                        <>
                          <Check size={12} aria-hidden="true" />
                          <span>{t("roughcut.bin.inCut")}</span>
                        </>
                      ) : (
                        <>
                          <Plus size={12} aria-hidden="true" />
                          <span>{t("roughcut.bin.add")}</span>
                        </>
                      )}
                    </button>
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
