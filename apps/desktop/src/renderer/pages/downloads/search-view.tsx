import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, ExternalLink, Filter, Globe, Plug, RefreshCw, Search, Settings2, X } from "lucide-react";
import type {
  AcquisitionResolution,
  AcquisitionSearchItem,
  AcquisitionSearchResult,
  AcquisitionSourceDescriptor,
  AcquisitionSubtitleTag,
} from "@manga/contracts/acquisition-source";
import type { MessageKey, Translator } from "@manga/i18n";
import { asArray, attempt, type CommandError } from "../../lib/api.ts";
import { bytesLabel, folderName, type DownloadJob, type LibraryPathOption } from "../../lib/download-model.ts";
import type { SettingsPageId } from "../../lib/shell-model.ts";
import type { DownloadsLaunchOptions } from "../../workspace/services.tsx";

type T = Translator["t"];
type LocalSortMode = "default" | "seeders" | "sizeDesc" | "sizeAsc" | "completed";
type ReleaseFilter = "" | "batch" | "single";

const SUBTITLE_OPTIONS: readonly AcquisitionSubtitleTag[] = ["chs", "cht", "bilingual", "softsub", "hardsub", "raw"];
const RESOLUTION_OPTIONS: readonly AcquisitionResolution[] = ["2160P", "1080P", "720P"];
const CONTAINER_OPTIONS = ["MKV", "MP4"] as const;
const LOCAL_SORT_OPTIONS: readonly LocalSortMode[] = ["default", "seeders", "sizeDesc", "sizeAsc", "completed"];
const KNOWN_ERROR_REASONS = new Set(["site-challenge", "rate-limited", "network-unreachable", "parse-failed", "plugin-disabled"]);

export type LocalFacetState = {
  fansub: string;
  resolution: "" | AcquisitionResolution;
  subtitle: "" | AcquisitionSubtitleTag;
  container: "" | "MKV" | "MP4";
  release: ReleaseFilter;
  onlySeeded: boolean;
  keyword: string;
  sort: LocalSortMode;
};

export const INITIAL_LOCAL_FACETS: LocalFacetState = {
  fansub: "",
  resolution: "",
  subtitle: "",
  container: "",
  release: "",
  onlySeeded: false,
  keyword: "",
  sort: "default",
};

/** Pure client-side smart filter & sort over a fetched search page (zero extra network calls). */
export function applyLocalFacets(items: readonly AcquisitionSearchItem[], state: LocalFacetState): AcquisitionSearchItem[] {
  const kw = state.keyword.normalize("NFKC").trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (state.fansub && (item.teamName ?? item.facets.fansub ?? "") !== state.fansub) return false;
    if (state.resolution && item.facets.resolution !== state.resolution) return false;
    if (state.subtitle && !item.facets.subtitles.includes(state.subtitle)) return false;
    if (state.container && item.facets.container !== state.container) return false;
    if (state.release === "batch" && !item.facets.isBatch) return false;
    if (state.release === "single" && item.facets.isBatch) return false;
    if (state.onlySeeded && (item.seeders === null || item.seeders <= 0)) return false;
    if (kw) {
      const rawHit = item.title.normalize("NFKC").toLowerCase().includes(kw) || (item.teamName ?? "").normalize("NFKC").toLowerCase().includes(kw);
      const simpHit = item.facets.normalizedTitle.includes(kw);
      const tradHit = (item.facets.normalizedTitleTrad ?? "").includes(kw);
      if (!rawHit && !simpHit && !tradHit) return false;
    }
    return true;
  });

  if (state.sort === "default") return filtered;
  const copy = filtered.slice();
  copy.sort((a, b) => {
    if (state.sort === "seeders") return (b.seeders ?? -1) - (a.seeders ?? -1);
    if (state.sort === "sizeDesc") return (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1);
    if (state.sort === "sizeAsc") return (a.sizeBytes ?? Number.MAX_SAFE_INTEGER) - (b.sizeBytes ?? Number.MAX_SAFE_INTEGER);
    return (b.completed ?? -1) - (a.completed ?? -1);
  });
  return copy;
}

function defaultCategoryFor(source: AcquisitionSourceDescriptor | undefined, mediaKind?: string): string {
  const cat = source?.filters.category;
  if (!cat) return "";
  if (mediaKind === "video" && cat.mediaDefaults?.video !== undefined) return cat.mediaDefaults.video;
  if (mediaKind === "comic" && cat.mediaDefaults?.comic !== undefined) return cat.mediaDefaults.comic;
  if (mediaKind === "novel" && cat.mediaDefaults?.novel !== undefined) return cat.mediaDefaults.novel;
  return cat.default ?? cat.options[0]?.value ?? "";
}

function sanitizeSubdirSuggestion(raw: string | undefined): string {
  if (!raw) return "";
  return raw.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

function searchErrorCopy(t: T, error: CommandError): { message: string; browseUrl: string | null } {
  const details = (error.details ?? {}) as { reason?: string; browseUrl?: string };
  const reasonCode = details.reason && KNOWN_ERROR_REASONS.has(details.reason) ? details.reason : "other";
  const browseUrl = typeof details.browseUrl === "string" && /^https?:\/\//i.test(details.browseUrl) ? details.browseUrl : null;
  return {
    message: t(`downloads.search.error.${reasonCode}` as MessageKey, { message: error.message }),
    browseUrl,
  };
}

function hasSearchLaunchPayload(launch: DownloadsLaunchOptions | null | undefined): boolean {
  if (!launch) return false;
  return (
    launch.query !== undefined
    || (Array.isArray(launch.candidates) && launch.candidates.length > 0)
    || launch.workId !== undefined
    || launch.workTitle !== undefined
    || launch.mediaKind !== undefined
    || (Array.isArray(launch.ownedOrdinals) && launch.ownedOrdinals.length > 0)
    || launch.sourceId !== undefined
  );
}

/**
 * Search & smart-filtering view for enabled declarative `acquisition.source` plugins (ACQ-04, A-161).
 * Keeps server-side queries (keyword, category, order, team_id, pagination) clearly separate from
 * instant client-side facet filtering (fansub, resolution, subtitles, container, batch/single, seeders).
 */
export function DownloadSearchView(props: {
  t: T;
  paths: LibraryPathOption[];
  defaultLibraryPathId?: string | null;
  engineRunning: boolean;
  launch: (DownloadsLaunchOptions & { n: number }) | null;
  onConsumeLaunch?: (n: number) => void;
  onEnsureDefault: (mediaKind: string) => Promise<string | null>;
  onOpenSettings: (page: SettingsPageId) => void;
  onAdded: (job: DownloadJob) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  failure: (error: CommandError) => string;
}) {
  const { t } = props;
  const [sources, setSources] = useState<AcquisitionSourceDescriptor[] | null>(null);
  const [selectedRef, setSelectedRef] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [order, setOrder] = useState("");
  const [team, setTeam] = useState<{ id: string; name: string } | null>(null);
  const [page, setPage] = useState(1);

  const [workContext, setWorkContext] = useState<{
    workId?: string;
    workTitle?: string;
    mediaKind?: string;
    candidates: string[];
    ownedOrdinals: Set<number>;
  } | null>(null);

  const [result, setResult] = useState<AcquisitionSearchResult | null>(null);
  const [searchError, setSearchError] = useState<{ message: string; browseUrl: string | null } | null>(null);
  const [searching, setSearching] = useState(false);

  const [localFacets, setLocalFacets] = useState<LocalFacetState>(INITIAL_LOCAL_FACETS);
  const [pathId, setPathId] = useState("");
  const [subdir, setSubdir] = useState("");
  const [addingId, setAddingId] = useState<string | null>(null);

  const [mirrorOpen, setMirrorOpen] = useState(false);
  const [mirrorInput, setMirrorInput] = useState("");
  const [savingMirror, setSavingMirror] = useState(false);

  const alive = useRef(true);
  const searchSeq = useRef(0);
  const handledLaunchN = useRef(0);
  const onConsumeLaunchRef = useRef(props.onConsumeLaunch);
  onConsumeLaunchRef.current = props.onConsumeLaunch;
  useEffect(() => () => { alive.current = false; }, []);

  const activeSource = useMemo(
    () => (sources ?? []).find((item) => item.ref === selectedRef) ?? (sources ?? [])[0],
    [sources, selectedRef],
  );

  const chosenPath = useMemo(
    () => props.paths.find((item) => item.id === pathId && item.reachable)?.id
      ?? (props.defaultLibraryPathId ? props.paths.find((item) => item.id === props.defaultLibraryPathId && item.reachable)?.id : undefined)
      ?? props.paths.find((item) => item.reachable && workContext?.mediaKind && item.mediaKind === workContext.mediaKind)?.id
      ?? props.paths.find((item) => item.reachable)?.id
      ?? "",
    [props.paths, pathId, props.defaultLibraryPathId, workContext?.mediaKind],
  );

  const loadSources = useCallback(async () => {
    const res = await attempt<{ sources: AcquisitionSourceDescriptor[] }>("acquisition.sources", {});
    if (!alive.current) return null;
    if (!res.ok) {
      setSources([]);
      return [];
    }
    const listed = asArray<AcquisitionSourceDescriptor>(res.value.sources);
    setSources(listed);
    setSelectedRef((current) => {
      if (current && listed.some((item) => item.ref === current)) return current;
      return listed[0]?.ref ?? "";
    });
    return listed;
  }, []);

  useEffect(() => { void loadSources(); }, [loadSources]);

  useEffect(() => {
    const off = window.manga.onNotice?.((notice) => {
      if (notice.topic === "plugin.changed" || notice.topic === "acquisition.sourcesChanged") {
        void loadSources();
      }
    });
    return () => { off?.(); };
  }, [loadSources]);

  useEffect(() => {
    if (!activeSource) return;
    setMirrorInput(activeSource.customBaseUrl ?? "");
    setCategory((current) => {
      const options = activeSource.filters.category?.options ?? [];
      if (current && options.some((opt) => opt.value === current)) return current;
      return defaultCategoryFor(activeSource, workContext?.mediaKind);
    });
    setOrder((current) => {
      const options = activeSource.filters.order?.options ?? [];
      if (current && options.some((opt) => opt.value === current)) return current;
      return activeSource.filters.order?.default ?? options[0]?.value ?? "";
    });
  }, [activeSource, workContext?.mediaKind]);

  const runSearch = useCallback(async (params: {
    sourceRef: string;
    query: string;
    category: string;
    order: string;
    teamId?: string;
    page: number;
    bypassCache?: boolean;
  }) => {
    if (!params.sourceRef) return;
    const seq = ++searchSeq.current;
    setSearching(true);
    setSearchError(null);
    const res = await attempt<AcquisitionSearchResult>("acquisition.search", {
      sourceRef: params.sourceRef,
      query: params.query.trim(),
      ...(params.category ? { category: params.category } : {}),
      ...(params.order ? { order: params.order } : {}),
      ...(params.teamId ? { teamId: params.teamId } : {}),
      page: params.page,
      ...(params.bypassCache ? { bypassCache: true } : {}),
    });
    if (!alive.current || seq !== searchSeq.current) return;
    setSearching(false);
    if (!res.ok) {
      setSearchError(searchErrorCopy(t, res.error));
      return;
    }
    setResult(res.value);
    setPage(res.value.page);
  }, [t]);

  // Apply one-shot launch payload from WorkHome ("搜索资源") once sources have loaded.
  useEffect(() => {
    const launch = props.launch;
    if (!launch || launch.n === handledLaunchN.current || sources === null) return;
    handledLaunchN.current = launch.n;
    onConsumeLaunchRef.current?.(launch.n);
    if (!hasSearchLaunchPayload(launch)) return;

    const preferredSource = (launch.sourceId ? sources.find((item) => item.sourceId === launch.sourceId || item.ref === launch.sourceId) : undefined) ?? sources[0];
    if (preferredSource) setSelectedRef(preferredSource.ref);

    const candidates = asArray<string>(launch.candidates).filter(Boolean);
    const nextQuery = (launch.query ?? candidates[0] ?? "").trim();
    const nextCategory = defaultCategoryFor(preferredSource, launch.mediaKind);
    const nextOrder = preferredSource?.filters.order?.default ?? preferredSource?.filters.order?.options[0]?.value ?? "";

    setQuery(nextQuery);
    setCategory(nextCategory);
    setOrder(nextOrder);
    setTeam(null);
    setPage(1);
    setLocalFacets(INITIAL_LOCAL_FACETS);
    setSubdir(sanitizeSubdirSuggestion(launch.workTitle));
    setWorkContext(launch.workId || launch.workTitle || candidates.length > 0 ? {
      workId: launch.workId,
      workTitle: launch.workTitle,
      mediaKind: launch.mediaKind,
      candidates,
      ownedOrdinals: new Set(asArray<number>(launch.ownedOrdinals).filter((n) => typeof n === "number")),
    } : null);

    if (preferredSource && nextQuery) {
      void runSearch({
        sourceRef: preferredSource.ref,
        query: nextQuery,
        category: nextCategory,
        order: nextOrder,
        page: 1,
      });
    }
  }, [props.launch, sources, runSearch]);

  const submitSearch = (overrides?: Partial<{ query: string; category: string; order: string; team: { id: string; name: string } | null; page: number; bypassCache: boolean }>) => {
    if (!activeSource) return;
    const nextQuery = overrides?.query ?? query;
    const nextCategory = overrides?.category ?? category;
    const nextOrder = overrides?.order ?? order;
    const nextTeam = overrides && "team" in overrides ? overrides.team ?? null : team;
    const nextPage = overrides?.page ?? 1;
    if (overrides?.query !== undefined) setQuery(nextQuery);
    if (overrides?.category !== undefined) setCategory(nextCategory);
    if (overrides?.order !== undefined) setOrder(nextOrder);
    if (overrides && "team" in overrides) setTeam(nextTeam);
    setPage(nextPage);
    void runSearch({
      sourceRef: activeSource.ref,
      query: nextQuery,
      category: nextCategory,
      order: nextOrder,
      teamId: nextTeam?.id,
      page: nextPage,
      bypassCache: overrides?.bypassCache,
    });
  };

  async function saveMirror(nextUrl: string | null) {
    if (!activeSource || savingMirror) return;
    setSavingMirror(true);
    const res = await attempt<{ source: AcquisitionSourceDescriptor }>("acquisition.setSourceConfig", {
      sourceRef: activeSource.ref,
      customBaseUrl: nextUrl,
    });
    if (!alive.current) return;
    setSavingMirror(false);
    if (!res.ok) {
      props.onError(res.error.message);
      return;
    }
    setSources((prev) => (prev ?? []).map((item) => (item.ref === res.value.source.ref ? res.value.source : item)));
    setMirrorInput(res.value.source.customBaseUrl ?? "");
    setMirrorOpen(false);
    props.onNotice(t(nextUrl ? "downloads.search.mirrorSaved" : "downloads.search.mirrorResetDone"));
  }

  async function downloadItem(item: AcquisitionSearchItem) {
    if (addingId) return;
    setAddingId(item.id);
    try {
      let targetPathId = chosenPath;
      if (!targetPathId) {
        const defaultKind = workContext?.mediaKind ?? "video";
        const created = await props.onEnsureDefault(defaultKind);
        if (!alive.current) return;
        if (!created) return;
        targetPathId = created;
        setPathId(created);
      }
      const res = await attempt<{ job: DownloadJob }>("acquisition.add", {
        magnet: item.magnet,
        pathId: targetPathId,
        ...(subdir.trim() ? { subdir: subdir.trim() } : {}),
        ...(workContext?.workId ? { workId: workContext.workId } : {}),
        ...(activeSource ? { sourceId: activeSource.ref } : {}),
        ...(item.id ? { externalRef: item.id } : {}),
        ...(item.detailUrl && /^https?:\/\//i.test(item.detailUrl) ? { externalUrl: item.detailUrl } : {}),
      });
      if (!alive.current) return;
      if (!res.ok) {
        props.onError(props.failure(res.error));
        return;
      }
      props.onAdded(res.value.job);
      props.onNotice(t("downloads.search.addedNotice"));
    } finally {
      if (alive.current) setAddingId(null);
    }
  }

  const allItems = result?.items ?? [];
  const visibleItems = useMemo(() => applyLocalFacets(allItems, localFacets), [allItems, localFacets]);
  const fansubChoices = useMemo(() => {
    const names = new Set<string>();
    for (const item of allItems) {
      const name = item.teamName ?? item.facets.fansub;
      if (name) names.add(name);
    }
    return [...names].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  }, [allItems]);

  const hasActiveLocalFilters = Boolean(
    localFacets.fansub || localFacets.resolution || localFacets.subtitle || localFacets.container
    || localFacets.release || localFacets.onlySeeded || localFacets.keyword.trim() || localFacets.sort !== "default",
  );

  const batchCategoryOption = activeSource?.filters.category?.options.find((opt) => opt.batch === true);

  if (sources === null) {
    return <p className="detail-muted" role="status">{t("status.loading")}</p>;
  }

  if (sources.length === 0) {
    return (
      <section className="ds-empty-card" data-testid="download-search-no-sources">
        <Plug size={20} aria-hidden="true" />
        <h3>{t("downloads.search.noSourcesTitle")}</h3>
        <p className="detail-muted">{t("downloads.search.noSourcesHint")}</p>
        <div className="downloads-row">
          <button type="button" className="primary-button" data-testid="download-search-open-plugins" onClick={() => props.onOpenSettings("plugins")}>
            {t("downloads.search.openPlugins")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="ds-root" data-testid="download-search-view">
      {workContext?.workTitle ? (
        <div className="ds-work-banner" data-testid="download-search-work-banner">
          <span>{t("downloads.search.workBanner", { title: workContext.workTitle })}</span>
          <button
            type="button"
            className="link-button"
            data-testid="download-search-work-clear"
            onClick={() => { setWorkContext(null); setSubdir(""); }}
          >
            {t("downloads.search.workClear")}
          </button>
        </div>
      ) : null}

      <section className="ds-panel">
        <div className="ds-source-bar">
          <label className="ds-inline-field">
            <span className="detail-muted">{t("downloads.search.sourceLabel")}</span>
            <select
              data-testid="download-search-source"
              value={activeSource?.ref ?? ""}
              onChange={(event) => {
                setSelectedRef(event.target.value);
                setTeam(null);
                setPage(1);
                setResult(null);
                setSearchError(null);
              }}
            >
              {sources.map((src) => <option key={src.ref} value={src.ref}>{src.name}</option>)}
            </select>
          </label>
          {activeSource ? <span className="chip chip-muted ds-host-chip"><Globe size={12} aria-hidden="true" /> {activeSource.baseUrl}</span> : null}
          {activeSource?.allowCustomBaseUrl ? (
            <button
              type="button"
              className="secondary-button ds-compact-btn"
              data-testid="download-search-mirror-toggle"
              aria-expanded={mirrorOpen}
              onClick={() => setMirrorOpen((open) => !open)}
            >
              <Settings2 size={14} aria-hidden="true" /> {t("downloads.search.mirrorToggle")}
            </button>
          ) : null}
        </div>

        {mirrorOpen && activeSource?.allowCustomBaseUrl ? (
          <div className="ds-mirror-box" data-testid="download-search-mirror-panel">
            <p className="ds-mirror-title">{t("downloads.search.mirrorTitle")}</p>
            <p className="detail-muted">{t("downloads.search.mirrorHint", { url: activeSource.defaultBaseUrl })}</p>
            <div className="downloads-row">
              <input
                className="ds-mirror-input"
                data-testid="download-search-mirror-input"
                value={mirrorInput}
                placeholder={t("downloads.search.mirrorPlaceholder")}
                onChange={(event) => setMirrorInput(event.target.value)}
              />
              <button
                type="button"
                className="primary-button ds-compact-btn"
                data-testid="download-search-mirror-save"
                disabled={savingMirror || !mirrorInput.trim()}
                onClick={() => void saveMirror(mirrorInput.trim())}
              >
                {t("downloads.search.mirrorSave")}
              </button>
              {activeSource.customBaseUrl ? (
                <button
                  type="button"
                  className="secondary-button ds-compact-btn"
                  data-testid="download-search-mirror-reset"
                  disabled={savingMirror}
                  onClick={() => void saveMirror(null)}
                >
                  {t("downloads.search.mirrorReset")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <form
          className="ds-search-form"
          data-testid="download-search-form"
          onSubmit={(event) => { event.preventDefault(); submitSearch({ page: 1 }); }}
        >
          <input
            className="ds-query-input"
            data-testid="download-search-input"
            value={query}
            placeholder={t("downloads.search.queryPlaceholder")}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button type="submit" className="primary-button" data-testid="download-search-submit" disabled={searching}>
            <Search size={15} aria-hidden="true" /> {searching ? t("downloads.search.searching") : t("downloads.search.submit")}
          </button>
          <button
            type="button"
            className="secondary-button"
            data-testid="download-search-refresh"
            disabled={searching}
            title={t("downloads.search.refresh")}
            onClick={() => submitSearch({ page, bypassCache: true })}
          >
            <RefreshCw size={14} aria-hidden="true" /> {t("downloads.search.refresh")}
          </button>
        </form>

        {workContext && workContext.candidates.length > 1 ? (
          <div className="ds-candidates" data-testid="download-search-candidates">
            <span className="detail-muted">{t("downloads.search.candidatesLabel")}</span>
            {workContext.candidates.map((candidate) => {
              const active = query.trim() === candidate;
              return (
                <button
                  key={candidate}
                  type="button"
                  className={`ds-chip-btn${active ? " is-active" : ""}`}
                  data-testid="download-search-candidate"
                  aria-pressed={active}
                  onClick={() => submitSearch({ query: candidate, page: 1 })}
                >
                  {candidate}
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="ds-filter-row" data-testid="download-search-server-filters">
          {activeSource?.filters.category ? (
            <label className="ds-inline-field">
              <span className="detail-muted">{t("downloads.search.category")}</span>
              <select
                data-testid="download-search-category"
                value={category}
                onChange={(event) => submitSearch({ category: event.target.value, page: 1 })}
              >
                {activeSource.filters.category.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </label>
          ) : null}

          {batchCategoryOption ? (
            <button
              type="button"
              className={`ds-chip-btn${category === batchCategoryOption.value ? " is-active" : ""}`}
              data-testid="download-search-quick-batch"
              aria-pressed={category === batchCategoryOption.value}
              onClick={() => {
                const next = category === batchCategoryOption.value
                  ? defaultCategoryFor(activeSource, workContext?.mediaKind)
                  : batchCategoryOption.value;
                submitSearch({ category: next, page: 1 });
              }}
            >
              {t("downloads.search.quickBatch")}
            </button>
          ) : null}

          {activeSource?.filters.order ? (
            <label className="ds-inline-field">
              <span className="detail-muted">{t("downloads.search.order")}</span>
              <select
                data-testid="download-search-order"
                value={order}
                onChange={(event) => submitSearch({ order: event.target.value, page: 1 })}
              >
                {activeSource.filters.order.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </label>
          ) : null}

          {team ? (
            <span className="chip chip-accent ds-active-team" data-testid="download-search-active-team">
              {t("downloads.search.teamActive", { name: team.name })}
              <button
                type="button"
                className="icon-button"
                aria-label={t("downloads.search.teamClear")}
                data-testid="download-search-clear-team"
                onClick={() => submitSearch({ team: null, page: 1 })}
              >
                <X size={12} />
              </button>
            </span>
          ) : null}
        </div>

        <div className="ds-target-row">
          <label className="ds-inline-field">
            <span className="detail-muted">{t("downloads.search.targetPath")}</span>
            {props.paths.length > 0 ? (
              <select data-testid="download-search-path" value={chosenPath} onChange={(event) => setPathId(event.target.value)}>
                {props.paths.map((item) => (
                  <option key={item.id} value={item.id} disabled={!item.reachable}>
                    {folderName(item.path)} · {t(`shelf.kind.${item.mediaKind}` as "shelf.kind.novel")}
                  </option>
                ))}
              </select>
            ) : (
              <span className="detail-muted">{t("downloads.search.targetDefault")}</span>
            )}
          </label>
          <label className="ds-inline-field ds-subdir-field">
            <span className="detail-muted">{t("downloads.search.targetSubdir")}</span>
            <input
              data-testid="download-search-subdir"
              maxLength={200}
              placeholder={t("downloads.add.subdirHint")}
              value={subdir}
              onChange={(event) => setSubdir(event.target.value)}
            />
          </label>
        </div>
      </section>

      {allItems.length > 0 ? (
        <section className="ds-facets-bar" data-testid="download-search-facets" aria-label={t("downloads.search.facetsTitle")}>
          <div className="ds-filter-row">
            <span className="ds-facets-label"><Filter size={13} aria-hidden="true" /> {t("downloads.search.facetsTitle")}</span>
            <select
              aria-label={t("downloads.search.facetFansub")}
              data-testid="download-search-facet-fansub"
              value={localFacets.fansub}
              onChange={(event) => setLocalFacets((cur) => ({ ...cur, fansub: event.target.value }))}
            >
              <option value="">{t("downloads.search.facetFansub")}</option>
              {fansubChoices.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <select
              aria-label={t("downloads.search.facetResolution")}
              data-testid="download-search-facet-resolution"
              value={localFacets.resolution}
              onChange={(event) => setLocalFacets((cur) => ({ ...cur, resolution: event.target.value as LocalFacetState["resolution"] }))}
            >
              <option value="">{t("downloads.search.facetResolution")}</option>
              {RESOLUTION_OPTIONS.map((resOpt) => <option key={resOpt} value={resOpt}>{resOpt}</option>)}
            </select>
            <select
              aria-label={t("downloads.search.facetSubtitle")}
              data-testid="download-search-facet-subtitle"
              value={localFacets.subtitle}
              onChange={(event) => setLocalFacets((cur) => ({ ...cur, subtitle: event.target.value as LocalFacetState["subtitle"] }))}
            >
              <option value="">{t("downloads.search.facetSubtitle")}</option>
              {SUBTITLE_OPTIONS.map((sub) => (
                <option key={sub} value={sub}>{t(`downloads.search.sub.${sub}` as MessageKey)}</option>
              ))}
            </select>
            <select
              aria-label={t("downloads.search.facetContainer")}
              data-testid="download-search-facet-container"
              value={localFacets.container}
              onChange={(event) => setLocalFacets((cur) => ({ ...cur, container: event.target.value as LocalFacetState["container"] }))}
            >
              <option value="">{t("downloads.search.facetContainer")}</option>
              {CONTAINER_OPTIONS.map((container) => <option key={container} value={container}>{container}</option>)}
            </select>
            <select
              aria-label={t("downloads.search.facetRelease")}
              data-testid="download-search-facet-release"
              value={localFacets.release}
              onChange={(event) => setLocalFacets((cur) => ({ ...cur, release: event.target.value as ReleaseFilter }))}
            >
              <option value="">{t("downloads.search.facetRelease")}</option>
              <option value="batch">{t("downloads.search.releaseBatch")}</option>
              <option value="single">{t("downloads.search.releaseSingle")}</option>
            </select>
            <button
              type="button"
              className={`ds-chip-btn${localFacets.onlySeeded ? " is-active" : ""}`}
              data-testid="download-search-facet-seeded"
              aria-pressed={localFacets.onlySeeded}
              onClick={() => setLocalFacets((cur) => ({ ...cur, onlySeeded: !cur.onlySeeded }))}
            >
              {t("downloads.search.onlySeeded")}
            </button>
          </div>
          <div className="ds-filter-row">
            <input
              className="ds-local-input"
              data-testid="download-search-local-filter"
              placeholder={t("downloads.search.localFilterPlaceholder")}
              value={localFacets.keyword}
              onChange={(event) => setLocalFacets((cur) => ({ ...cur, keyword: event.target.value }))}
            />
            <select
              data-testid="download-search-local-sort"
              value={localFacets.sort}
              onChange={(event) => setLocalFacets((cur) => ({ ...cur, sort: event.target.value as LocalSortMode }))}
            >
              {LOCAL_SORT_OPTIONS.map((mode) => (
                <option key={mode} value={mode}>{t(`downloads.search.localSort.${mode}` as MessageKey)}</option>
              ))}
            </select>
            {hasActiveLocalFilters ? (
              <button
                type="button"
                className="link-button"
                data-testid="download-search-clear-facets"
                onClick={() => setLocalFacets(INITIAL_LOCAL_FACETS)}
              >
                {t("downloads.search.clearFacets")}
              </button>
            ) : null}
            <span className="detail-muted ds-count" data-testid="download-search-count">
              {t("downloads.search.count", { shown: visibleItems.length, total: allItems.length })}
            </span>
          </div>
        </section>
      ) : null}

      {searchError ? (
        <div className="ds-error-card" role="alert" data-testid="download-search-error">
          <p>{searchError.message}</p>
          <div className="downloads-row">
            <button type="button" className="secondary-button ds-compact-btn" data-testid="download-search-retry" onClick={() => submitSearch({ page, bypassCache: true })}>
              {t("downloads.search.retry")}
            </button>
            {searchError.browseUrl ? (
              <button
                type="button"
                className="primary-button ds-compact-btn"
                data-testid="download-search-open-browser"
                onClick={() => { void window.manga.openExternal?.(searchError.browseUrl!); }}
              >
                <ExternalLink size={14} aria-hidden="true" /> {t("downloads.search.openBrowser")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {!searching && !searchError && result === null ? (
        <p className="detail-muted" data-testid="download-search-prompt">{t("downloads.search.emptyPrompt")}</p>
      ) : null}

      {!searching && !searchError && result !== null && visibleItems.length === 0 ? (
        <p className="detail-muted" data-testid="download-search-empty">{t("downloads.search.emptyResults")}</p>
      ) : null}

      {visibleItems.length > 0 ? (
        <ul className="ds-results" data-testid="download-search-results">
          {visibleItems.map((item) => {
            const fansubLabel = item.teamName ?? item.facets.fansub;
            const ep = item.facets.episode;
            const ownedState = ep !== null && workContext && workContext.ownedOrdinals.size > 0
              ? (workContext.ownedOrdinals.has(ep) ? "owned" : "missing")
              : null;
            return (
              <li key={item.id} className="ds-item" data-testid="download-search-item">
                <div className="ds-item-main">
                  <div className="ds-item-head">
                    {item.categoryLabel ? <span className="chip chip-muted">{item.categoryLabel}</span> : null}
                    {fansubLabel ? (
                      <button
                        type="button"
                        className="chip ds-team-chip"
                        data-testid="download-search-item-team"
                        onClick={() => {
                          if (activeSource?.filters.team && item.teamId) {
                            submitSearch({ team: { id: item.teamId, name: fansubLabel }, page: 1 });
                          } else {
                            setLocalFacets((cur) => ({ ...cur, fansub: cur.fansub === fansubLabel ? "" : fansubLabel }));
                          }
                        }}
                      >
                        {fansubLabel}
                      </button>
                    ) : null}
                    {item.facets.resolution ? <span className="chip">{item.facets.resolution}</span> : null}
                    {item.facets.subtitles.map((sub) => (
                      <span key={sub} className="chip">{t(`downloads.search.sub.${sub}` as MessageKey)}</span>
                    ))}
                    {item.facets.container ? <span className="chip chip-muted">{item.facets.container}</span> : null}
                    {item.facets.tags.map((tag) => <span key={tag} className="chip chip-muted">{tag}</span>)}
                    {item.facets.isBatch ? <span className="chip chip-accent">{t("downloads.search.batchBadge")}</span> : null}
                    {ep !== null ? <span className="chip">{t("downloads.search.episodeBadge", { ep })}</span> : null}
                    {ownedState === "owned" ? <span className="chip ds-chip-owned" data-testid="download-search-owned">{t("downloads.search.ownedBadge")}</span> : null}
                    {ownedState === "missing" ? <span className="chip ds-chip-missing" data-testid="download-search-missing">{t("downloads.search.missingBadge")}</span> : null}
                  </div>
                  <h4 className="ds-item-title">{item.title}</h4>
                  <p className="detail-muted ds-item-meta">
                    {[
                      item.sizeText ?? (item.sizeBytes ? bytesLabel(item.sizeBytes) : null),
                      item.seeders !== null || item.leechers !== null || item.completed !== null
                        ? t("downloads.search.stats", {
                          seeders: item.seeders ?? "-",
                          leechers: item.leechers ?? "-",
                          completed: item.completed ?? "-",
                        })
                        : null,
                      item.publishedLabel,
                    ].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="ds-item-actions">
                  <button
                    type="button"
                    className="primary-button ds-compact-btn"
                    data-testid="download-search-add"
                    disabled={!props.engineRunning || addingId !== null}
                    onClick={() => void downloadItem(item)}
                  >
                    <Download size={14} aria-hidden="true" /> {addingId === item.id ? t("downloads.search.adding") : t("downloads.search.download")}
                  </button>
                  {item.detailUrl ? (
                    <button
                      type="button"
                      className="secondary-button ds-compact-btn"
                      data-testid="download-search-detail"
                      onClick={() => { void window.manga.openExternal?.(item.detailUrl!); }}
                    >
                      <ExternalLink size={13} aria-hidden="true" /> {t("downloads.search.detail")}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      {result ? (
        <nav className="ds-pager" data-testid="download-search-pager">
          <button
            type="button"
            className="secondary-button ds-compact-btn"
            data-testid="download-search-prev"
            disabled={searching || page <= 1}
            onClick={() => submitSearch({ page: page - 1 })}
          >
            {t("downloads.search.prevPage")}
          </button>
          <span className="detail-muted" data-testid="download-search-page">{t("downloads.search.pageNum", { page })}</span>
          <button
            type="button"
            className="secondary-button ds-compact-btn"
            data-testid="download-search-next"
            disabled={searching || !result.hasNextPage}
            onClick={() => submitSearch({ page: page + 1 })}
          >
            {t("downloads.search.nextPage")}
          </button>
          <button
            type="button"
            className="link-button ds-browse-link"
            data-testid="download-search-browse"
            onClick={() => { void window.manga.openExternal?.(result.browseUrl); }}
          >
            <ExternalLink size={13} aria-hidden="true" /> {t("downloads.search.openBrowser")}
          </button>
        </nav>
      ) : null}
    </div>
  );
}
