import { folderNames } from "./folder-names.ts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Download, ExternalLink, Copy, Plug, RefreshCw, Search, BellPlus, X } from "lucide-react";
import {
  applyLocalFacets, INITIAL_LOCAL_FACETS, type LocalFacetState, type SubscriptionRule,
  type AcquisitionSearchItem,
  type AcquisitionSearchResult,
  type AcquisitionSourceDescriptor,
} from "@manga/contracts/acquisition-source";
import type { MessageKey, Translator } from "@manga/i18n";
import { asArray, attempt, type CommandError } from "../../lib/api.ts";
import { bytesLabel, type DownloadJob, type LibraryPathOption } from "../../lib/download-model.ts";
import { AddDownloadModal } from "./add-download-modal.tsx";
import { SubscriptionModal } from "./subscriptions.tsx";
import { FacetFields } from "./facets.tsx";
import type { SettingsPageId } from "../../lib/shell-model.ts";
import type { DownloadsLaunchOptions } from "../../workspace/services.tsx";

type T = Translator["t"];
type LocalSortMode = LocalFacetState["sort"];
type SearchSession = {
  selectedRef: string;
  query: string;
  category: string;
  order: string;
  team: { id: string; name: string } | null;
  page: number;
  workContext: { workId?: string; workTitle?: string; mediaKind?: string; candidates: string[]; ownedOrdinals: Set<number> } | null;
  result: AcquisitionSearchResult | null;
  searchError: ReturnType<typeof searchErrorCopy> | null;
  searching: boolean;
  localFacets: LocalFacetState;
};

// A search belongs to this window. In-flight answers can finish while a different page is mounted.
let session: SearchSession = {
  selectedRef: "", query: "", category: "", order: "", team: null, page: 1, workContext: null,
  result: null, searchError: null, searching: false, localFacets: INITIAL_LOCAL_FACETS,
};
let searchSeq = 0;
let scrollPosition = 0;
const subscribers = new Set<() => void>();
function subscribeSearch(callback: () => void) {
  subscribers.add(callback);
  return () => { subscribers.delete(callback); };
}
function updateSearch(values: Partial<SearchSession>) {
  session = { ...session, ...values };
  for (const callback of subscribers) callback();
}
function setLocalFacets(value: LocalFacetState | ((previous: LocalFacetState) => LocalFacetState)) {
  updateSearch({ localFacets: typeof value === "function" ? value(session.localFacets) : value });
}

function changeSource(selectedRef: string) {
  searchSeq++;
  scrollPosition = 0;
  updateSearch({ selectedRef, result: null, searchError: null, searching: false, team: null, page: 1, localFacets: INITIAL_LOCAL_FACETS });
}

const LOCAL_SORT_OPTIONS: readonly LocalSortMode[] = ["default", "seeders", "sizeDesc", "sizeAsc", "completed"];
const KNOWN_ERROR_REASONS = new Set(["site-challenge", "rate-limited", "network-unreachable", "parse-failed", "plugin-disabled"]);

function defaultCategoryFor(source: AcquisitionSourceDescriptor | undefined, mediaKind?: string): string {
  const cat = source?.filters.category;
  if (!cat) return "";
  if (mediaKind === "video" && cat.mediaDefaults?.video !== undefined) return cat.mediaDefaults.video;
  if (mediaKind === "comic" && cat.mediaDefaults?.comic !== undefined) return cat.mediaDefaults.comic;
  if (mediaKind === "novel" && cat.mediaDefaults?.novel !== undefined) return cat.mediaDefaults.novel;
  return cat.default ?? cat.options[0]?.value ?? "";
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
  const state = useSyncExternalStore(subscribeSearch, () => session);
  const { selectedRef, query, category, order, team, page, workContext, result, searchError, searching, localFacets } = state;
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    let parent = root.current?.parentElement;
    while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement;
    if (!parent) return;
    const scroller = parent;
    scroller.scrollTop = scrollPosition;
    const save = () => { scrollPosition = scroller.scrollTop; };
    scroller.addEventListener("scroll", save);
    return () => scroller.removeEventListener("scroll", save);
  }, [sources, result]);
  const [download, setDownload] = useState<AcquisitionSearchItem | null>(null);
  const [rule, setRule] = useState<Partial<SubscriptionRule> | null>(null);
  const alive = useRef(true);
  const handledLaunchN = useRef(0);
  const onConsumeLaunchRef = useRef(props.onConsumeLaunch);
  onConsumeLaunchRef.current = props.onConsumeLaunch;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const activeSource = useMemo(
    () => (sources ?? []).find((item) => item.ref === selectedRef) ?? (sources ?? [])[0],
    [sources, selectedRef],
  );

  const loadSources = useCallback(async () => {
    const res = await attempt<{ sources: AcquisitionSourceDescriptor[] }>("acquisition.sources", {});
    if (!alive.current) return null;
    if (!res.ok) {
      setSources([]);
      return [];
    }
    const listed = asArray<AcquisitionSourceDescriptor>(res.value.sources);
    if (!listed.some(item => item.ref === session.selectedRef)) changeSource(listed[0]?.ref ?? "");
    setSources(listed);
    return listed;
  }, []);

  useEffect(() => { void loadSources(); }, [loadSources]);

  useEffect(() => {
    const off = window.manga.onNotice?.((notice) => {
      if (notice.topic === "plugin.changed" || notice.topic === "acquisition.sourcesChanged") {
        if (notice.topic === "acquisition.sourcesChanged") changeSource(session.selectedRef);
        void loadSources();
      }
    });
    return () => { off?.(); };
  }, [loadSources]);

  useEffect(() => {
    if (!activeSource) return;
    const { category, order } = activeSource.filters;
    const nextCategory = category?.options.some(opt => opt.value === session.category)
      ? session.category : defaultCategoryFor(activeSource, workContext?.mediaKind);
    const nextOrder = order?.options.some(opt => opt.value === session.order)
      ? session.order : order?.default ?? order?.options[0]?.value ?? "";
    if (session.category !== nextCategory || session.order !== nextOrder) updateSearch({ category: nextCategory, order: nextOrder });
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
    const seq = ++searchSeq;
    scrollPosition = 0;
    updateSearch({ result: null, searching: true, searchError: null });
    const res = await attempt<AcquisitionSearchResult>("acquisition.search", {
      sourceRef: params.sourceRef,
      query: params.query.trim(),
      ...(params.category ? { category: params.category } : {}),
      ...(params.order ? { order: params.order } : {}),
      ...(params.teamId ? { teamId: params.teamId } : {}),
      page: params.page,
      ...(params.bypassCache ? { bypassCache: true } : {}),
    });
    if (seq !== searchSeq) return;
    updateSearch(res.ok
      ? { searching: false, result: res.value, page: res.value.page }
      : { searching: false, searchError: searchErrorCopy(t, res.error) });
  }, [t]);

  // Apply one-shot launch payload from WorkHome ("搜索资源") once sources have loaded.
  useEffect(() => {
    const launch = props.launch;
    if (!launch || launch.n === handledLaunchN.current || sources === null) return;
    handledLaunchN.current = launch.n;
    onConsumeLaunchRef.current?.(launch.n);
    if (!hasSearchLaunchPayload(launch)) return;

    const preferredSource = (launch.sourceId ? sources.find((item) => item.sourceId === launch.sourceId || item.ref === launch.sourceId) : undefined) ?? sources[0];
    changeSource(preferredSource?.ref ?? "");

    const candidates = asArray<string>(launch.candidates).filter(Boolean);
    const nextQuery = (launch.query ?? candidates[0] ?? "").trim();
    const nextCategory = defaultCategoryFor(preferredSource, launch.mediaKind);
    const nextOrder = preferredSource?.filters.order?.default ?? preferredSource?.filters.order?.options[0]?.value ?? "";

    const context = launch.workId || launch.workTitle || candidates.length > 0 ? {
      workId: launch.workId,
      workTitle: launch.workTitle,
      mediaKind: launch.mediaKind,
      candidates,
      ownedOrdinals: new Set(asArray<number>(launch.ownedOrdinals).filter((n) => typeof n === "number")),
    } : null;
    updateSearch({ query: nextQuery, category: nextCategory, order: nextOrder, workContext: context });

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
    updateSearch({ query: nextQuery, category: nextCategory, order: nextOrder, team: nextTeam, page: nextPage,
      localFacets: nextQuery.trim() === result?.query ? localFacets : INITIAL_LOCAL_FACETS });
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

  async function copyLink(item: AcquisitionSearchItem) {
    try {
      await navigator.clipboard.writeText(item.magnet);
      props.onNotice(t("downloads.search.copied"));
    } catch {
      props.onError(t("downloads.search.copyFailed"));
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
    <div ref={root} className="ds-root" data-testid="download-search-view">
      {workContext?.workTitle ? (
        <div className="ds-work-banner" data-testid="download-search-work-banner">
          <span>{t("downloads.search.workBanner", { title: workContext.workTitle })}</span>
          <button
            type="button"
            className="link-button"
            data-testid="download-search-work-clear"
            onClick={() => { updateSearch({ workContext: null }); }}
          >
            {t("downloads.search.workClear")}
          </button>
        </div>
      ) : null}

      <section className="ds-panel">
        <form
          className="ds-search-form"
          data-testid="download-search-form"
          onSubmit={(event) => { event.preventDefault(); submitSearch({ page: 1 }); }}
        >
          <label className="ds-query">
            <Search size={19} aria-hidden="true" />
            <input type="search" aria-label={t("downloads.tab.search")} maxLength={200}
              className="ds-query-input" data-testid="download-search-input" value={query}
              placeholder={t("downloads.search.queryPlaceholder")} onChange={event => updateSearch({ query: event.target.value })} />
          </label>
          <button type="submit" className="primary-button" data-testid="download-search-submit" disabled={searching}>
            {searching ? t("downloads.search.searching") : t("downloads.search.submit")}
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
          <label className="ds-inline-field">
            <span className="detail-muted">{t("downloads.search.sourceLabel")}</span>
            <select
              data-testid="download-search-source"
              value={activeSource?.ref ?? ""}
              onChange={(event) => {
                changeSource(event.target.value);
              }}
            >
              {sources.map((src) => <option key={src.ref} value={src.ref}>{src.name}</option>)}
            </select>
          </label>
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
          <button type="button" className="secondary-button ds-compact-btn ds-subscribe" data-testid="download-search-subscribe"
            disabled={!activeSource || !query.trim() || searching} onClick={() => setRule({
              sourceRef: activeSource!.ref, query: query.trim(), category, order,
              teamId: team?.id ?? "", teamName: team?.name ?? "", filters: localFacets,
              workId: workContext?.workId, subdir: localFacets.release === "batch" ? "" : folderNames(workContext?.workTitle ?? "")[0] ?? "",
            })}>
            <BellPlus size={15} aria-hidden="true" />{t("downloads.rule.create")}
          </button>
        </div>
      </section>

      {allItems.length > 0 ? (
        <section className="ds-facets-bar" data-testid="download-search-facets" aria-label={t("downloads.search.facetsTitle")}>
          <FacetFields t={t} localFacets={localFacets} setLocalFacets={setLocalFacets} fansubChoices={fansubChoices} />
          <div className="ds-filter-row">
            <input
              className="ds-local-input" maxLength={200}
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
          <button type="button" className="link-button" onClick={() => props.onOpenSettings("downloads")}>{t("downloads.openSettings")}</button>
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
        <p className="detail-muted" data-testid="download-search-empty">{t(allItems.length ? "downloads.search.filteredEmpty" : "downloads.search.emptyResults")}</p>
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
                    disabled={!props.engineRunning}
                    onClick={() => setDownload(item)}
                  >
                    <Download size={14} aria-hidden="true" /> {t("downloads.search.download")}
                  </button>
                  <button type="button" className="secondary-button ds-compact-btn" data-testid="download-search-copy" onClick={() => void copyLink(item)}>
                    <Copy size={14} aria-hidden="true" />{t("downloads.search.copy")}
                  </button>
                  {item.detailUrl ? (
                    <button
                      type="button"
                      className="link-button ds-compact-btn"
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

      {download && <AddDownloadModal {...props} enabled={props.engineRunning} initialWorkId={workContext?.workId}
        search={{ item: download, workTitle: workContext?.workTitle, mediaKind: workContext?.mediaKind }}
        onAdded={jobs => { jobs.forEach(props.onAdded); props.onNotice(t("downloads.search.addedNotice")); }} onClose={() => setDownload(null)} />}
      {rule && <SubscriptionModal {...props} initial={rule} sources={sources} onClose={() => setRule(null)} />}
      {result && (allItems.length > 0 || page > 1) ? (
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
