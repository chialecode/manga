import { useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight, BookOpen, BookText, ChevronDown, ChevronRight, Clapperboard, FileText,
  Film, FolderOpen, HardDrive, Image, Layers, Mic, RefreshCw, Search, Wrench, X,
} from "lucide-react";
import type { MessageKey, Translator } from "@manga/i18n";
import { formatBytes, formatClockMs } from "../lib/format.ts";
import { Pager } from "./settings/rows.tsx";
import "../styles-settings-data.css";

type I18n = Translator;
type Row = Record<string, unknown>;

const FILTERS = ["all", "novel", "comic", "video", "recording", "cover", "note", "storage"] as const;
type Filter = (typeof FILTERS)[number] | "resource";
type SortKey = "default" | "name" | "sizeDesc" | "sizeAsc" | "status";

const MEDIA = ["novel", "comic", "video"] as const;
const PARTITIONS = ["backups", "cache", "attachments", "resources", "works", "downloads", "exports"] as const;
const KINDS = ["resource", "note", "partition", "attachment", "work-folder", "indexed-root", "cover", "play-copy"] as const;
const PAGE_SIZE = 50;

const isOf = <T extends string>(list: readonly T[], value: unknown): value is T => list.includes(value as T);

/** Which filter an overview row belongs to; a resource goes with its medium, and the flat storage rows (partitions, attachments, folders) share one. */
function groupOf(item: Row): Filter {
  if (item.kind === "resource") return isOf(MEDIA, item.mediaKind) ? item.mediaKind : "resource";
  if (item.kind === "note") return "note";
  if (item.kind === "recording") return "recording";
  if (item.kind === "cover") return "cover";
  if (item.kind === "play-copy") return "video";
  if (item.kind === "media-category") return item.category === "playCopy" ? "video" : (String(item.category) as Filter);
  return "storage";
}

function categoryIcon(id: string) {
  switch (id) {
    case "novel": return <BookText size={14} aria-hidden="true" />;
    case "comic": return <BookOpen size={14} aria-hidden="true" />;
    case "video": return <Film size={14} aria-hidden="true" />;
    case "recording": return <Mic size={14} aria-hidden="true" />;
    case "cover": return <Image size={14} aria-hidden="true" />;
    case "playCopy": return <Clapperboard size={14} aria-hidden="true" />;
    default: return <HardDrive size={14} aria-hidden="true" />;
  }
}

function rowIcon(item: Row) {
  if (item.kind === "resource" && isOf(MEDIA, item.mediaKind)) return categoryIcon(item.mediaKind);
  if (item.kind === "recording") return <Mic size={14} className="sd-inv-row-icon" aria-hidden="true" />;
  if (item.kind === "cover") return <Image size={14} className="sd-inv-row-icon" aria-hidden="true" />;
  if (item.kind === "play-copy") return <Clapperboard size={14} className="sd-inv-row-icon" aria-hidden="true" />;
  if (item.kind === "note") return <FileText size={14} className="sd-inv-row-icon" aria-hidden="true" />;
  return <HardDrive size={14} className="sd-inv-row-icon" aria-hidden="true" />;
}

function statusRank(item: Row): number {
  if (item.available === false) return 0;
  if (item.moduleEnabled === false) return 1;
  if (item.status === "cleaned") return 2;
  return 3;
}

export function InventoryPane(props: {
  i18n: I18n;
  inventory: Record<string, unknown> | null;
  onScan: () => void;
  onCancel: () => void;
  onReveal: (id: string) => void;
  onRepair: (id: string) => void;
  /** Opens the shelf that manages a category; the recording, cover and copy categories have no page of their own. */
  onOpenCategory?: (category: "comic" | "video") => void;
}) {
  const { t } = props.i18n;
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("default");
  const [groupByWork, setGroupByWork] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [offset, setOffset] = useState(0);
  const [scanning, setScanning] = useState(false);

  useEffect(() => { setScanning(false); }, [props.inventory]);
  useEffect(() => { setOffset(0); }, [filter, query, sort, groupByWork]);

  const items = (props.inventory?.items as Array<Row> | undefined) ?? [];
  const totals = props.inventory?.totals as Record<string, { count?: number; bytes?: number }> | undefined;
  const categories = useMemo(() => items.filter((item) => item.kind === "media-category"), [items]);
  const nonCategories = useMemo(() => items.filter((item) => item.kind !== "media-category"), [items]);

  const filterCounts = useMemo(() => {
    const counts: Record<string, number> = { all: nonCategories.length };
    for (const item of nonCategories) {
      const grp = groupOf(item);
      counts[grp] = (counts[grp] ?? 0) + 1;
    }
    return counts;
  }, [nonCategories]);

  /** What a row is, in words: a resource by its medium, a storage partition by its name, never the identifier the program keeps. */
  const describe = (item: Row): string => {
    if (item.kind === "recording") return t("inv.recording.item", { duration: formatClockMs(Number(item.durationMs ?? 0)) });
    if (item.kind === "resource" && isOf(MEDIA, item.mediaKind)) return t(`inv.filter.${item.mediaKind}`);
    return isOf(KINDS, item.kind) ? t(`inv.kind.${item.kind}`) : t("inv.kind.other");
  };
  const nameOf = (item: Row): string => (item.kind === "partition" && isOf(PARTITIONS, item.id) ? t(`inv.partition.${item.id}`) : String(item.title));

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = nonCategories.filter((item) => {
      if (filter !== "all" && groupOf(item) !== filter) return false;
      if (!q) return true;
      const title = nameOf(item).toLowerCase();
      const work = typeof item.workTitle === "string" ? item.workTitle.toLowerCase() : "";
      return title.includes(q) || work.includes(q);
    });
    if (sort === "default") return list;
    const copy = [...list];
    if (sort === "name") copy.sort((a, b) => nameOf(a).localeCompare(nameOf(b), "zh-CN"));
    else if (sort === "sizeDesc") copy.sort((a, b) => Number(b.bytes ?? 0) - Number(a.bytes ?? 0));
    else if (sort === "sizeAsc") copy.sort((a, b) => Number(a.bytes ?? 0) - Number(b.bytes ?? 0));
    else if (sort === "status") copy.sort((a, b) => statusRank(a) - statusRank(b) || Number(b.bytes ?? 0) - Number(a.bytes ?? 0));
    return copy;
  }, [nonCategories, filter, query, sort, t]);

  const filteredBytes = useMemo(() => filtered.reduce((sum, item) => sum + Math.max(0, Number(item.bytes ?? 0)), 0), [filtered]);
  const paged = useMemo(() => filtered.slice(offset, offset + PAGE_SIZE), [filtered, offset]);
  const listedResources = useMemo(() => nonCategories.filter((item) => item.kind === "resource").length, [nonCategories]);

  const workGroups = useMemo(() => {
    if (!groupByWork) return [];
    const map = new Map<string, { key: string; title: string; bytes: number; rows: Row[] }>();
    for (const item of paged) {
      const workTitle = typeof item.workTitle === "string" && item.workTitle.trim() ? item.workTitle.trim() : null;
      const key = workTitle ? `work:${String(item.workId ?? workTitle)}` : "__other__";
      const current = map.get(key) ?? { key, title: workTitle ?? t("inv.groupOther"), bytes: 0, rows: [] };
      current.bytes += Math.max(0, Number(item.bytes ?? 0));
      current.rows.push(item);
      map.set(key, current);
    }
    return [...map.values()];
  }, [groupByWork, paged, t]);

  const renderRow = (item: Row, showWorkSubtitle: boolean) => {
    const id = String(item.id);
    const title = nameOf(item);
    const workTitle = typeof item.workTitle === "string" && item.workTitle.trim() && item.workTitle !== title ? item.workTitle : null;
    const isUnavailable = item.available === false;
    const isDisabled = item.moduleEnabled === false;
    const isCleaned = item.status === "cleaned";

    return (
      <li key={id} className="sd-inv-row">
        <div className="sd-inv-row-main">
          {rowIcon(item)}
          <div className="sd-inv-row-titles">
            <span className="sd-inv-row-title" title={title}>{title}</span>
            {showWorkSubtitle && workTitle ? <span className="sd-inv-row-work" title={workTitle}>{workTitle}</span> : null}
          </div>
        </div>
        <div className="sd-inv-row-kind">
          <span className="chip chip-neutral">{describe(item)}</span>
          <span className="sd-sr-only"> · </span>
        </div>
        <div className="sd-inv-row-status">
          {isUnavailable ? (
            <span className="chip chip-danger">{t("library.unavailable")}</span>
          ) : isCleaned ? (
            <span className="chip chip-neutral">{t("inv.recording.cleaned")}</span>
          ) : !isDisabled ? (
            <span className="chip chip-success">{t("library.available")}</span>
          ) : null}
          {isDisabled ? (
            <span className="chip chip-warn">{t("inv.category.disabled")}</span>
          ) : null}
        </div>
        <div className="sd-inv-row-size">{formatBytes(Number(item.bytes ?? 0))}</div>
        <div className="sd-inv-row-actions">
          {item.revealable ? (
            <button type="button" className="ghost-button btn-sm" onClick={() => props.onReveal(id)}>
              <FolderOpen size={13} aria-hidden="true" />
              <span>{t("library.reveal")}</span>
            </button>
          ) : null}
          {isUnavailable ? (
            <button type="button" className="secondary-button btn-sm" onClick={() => props.onRepair(id)}>
              <Wrench size={13} aria-hidden="true" />
              <span>{t("library.repair")}</span>
            </button>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <section className="sd-inv-root">
      <div className="sd-inv-header">
        <div className="sd-inv-summary-wrap">
          <p className="sd-inv-summary" data-testid="inventory-summary">
            {t("inv.summaryFiltered", { count: filtered.length, bytes: formatBytes(filteredBytes) })}
          </p>
          {totals && Number(totals.resource?.count ?? 0) > listedResources ? (
            <p className="sd-inv-window" data-testid="library-window">
              {t("library.recentWindow", { listed: listedResources, count: Number(totals.resource?.count ?? 0) })}
            </p>
          ) : null}
        </div>
        <div className="sd-inv-header-actions">
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid="inventory-scan"
            title={t("library.scan")}
            onClick={() => { setScanning(true); props.onScan(); }}
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>{scanning ? t("inv.scanning") : t("inv.scan")}</span>
          </button>
          {scanning ? (
            <button
              type="button"
              className="ghost-button btn-sm"
              data-testid="inventory-cancel-scan"
              onClick={() => { setScanning(false); props.onCancel(); }}
            >
              <X size={13} aria-hidden="true" />
              <span>{t("library.cancelScan")}</span>
            </button>
          ) : null}
        </div>
      </div>

      {categories.length ? (
        <section className="sd-inv-kpi-section" data-testid="inventory-categories" aria-label={t("inv.categories")}>
          <ul className="sd-inv-kpi-grid">
            {categories.map((item) => {
              const id = String(item.category);
              const targetFilter = (id === "playCopy" ? "video" : id) as Filter;
              const active = filter === targetFilter && !(id === "playCopy" && categories.some((c) => c.category === "video"));
              const managed = id === "comic" || id === "video";
              const missing = Number(item.missing ?? 0);
              const disabled = item.moduleEnabled === false;
              const catName = t(`inv.category.${id}` as MessageKey);
              const count = Number(item.count ?? 0);
              const bytes = Number(item.bytes ?? 0);
              const statusTone = missing > 0 ? "chip chip-warn" : disabled ? "chip chip-neutral" : "chip chip-success";
              const statusText = missing > 0 ? t("inv.status.missing") : disabled ? t("inv.status.disabled") : t("inv.status.ready");
              return (
                <li
                  key={String(item.id)}
                  className="sd-inv-kpi-card"
                  data-testid={`inv-cat-${id}`}
                  data-status={String(item.status)}
                  data-active={active ? "true" : undefined}
                >
                  <button
                    type="button"
                    className="sd-inv-kpi-main"
                    data-testid={`inv-filter-${id}`}
                    aria-pressed={active}
                    title={t("inv.show")}
                    onClick={() => setFilter((current) => (current === targetFilter && id !== "playCopy" ? "all" : targetFilter))}
                  >
                    <div className="sd-inv-kpi-top">
                      <span className="sd-inv-kpi-title">
                        <span className="sd-inv-kpi-icon">{categoryIcon(id)}</span>
                        <span>{catName}</span>
                      </span>
                      <span className={statusTone}>{statusText}</span>
                    </div>
                    <div className="sd-inv-kpi-size">{formatBytes(bytes)}</div>
                    <div className="sd-inv-kpi-meta" data-testid={`inv-cat-${id}-summary`}>
                      {t("inv.category.summary", { count, bytes: formatBytes(bytes) })}
                    </div>
                    {disabled || missing > 0 ? (
                      <div className="sd-inv-kpi-alerts">
                        {disabled ? <span className="chip chip-neutral" data-testid={`inv-cat-${id}-disabled`}>{t("inv.category.disabled")}</span> : null}
                        {missing > 0 ? <span className="chip chip-warn" role="status" data-testid={`inv-cat-${id}-missing`}>{t("inv.category.missing", { count: missing })}</span> : null}
                      </div>
                    ) : null}
                  </button>
                  <div className="sd-inv-kpi-foot">
                    <span className="sd-inv-kpi-foot-hint">{t("inv.cardHint")}</span>
                    {managed && !disabled && props.onOpenCategory ? (
                      <button type="button" className="ghost-button btn-sm" data-testid={`inv-open-${id}`} onClick={() => props.onOpenCategory!(id as "comic" | "video")}>
                        <span>{t("inv.open")}</span>
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                    {item.revealable ? (
                      <button type="button" className="ghost-button btn-sm" data-testid={`inv-reveal-${id}`} onClick={() => props.onReveal(String(item.id))}>
                        <FolderOpen size={12} aria-hidden="true" />
                        <span>{t("library.reveal")}</span>
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <div className="sd-inv-toolbar">
        <div className="settings-toolbar-pills" role="group" aria-label={t("inv.filter")} data-testid="inventory-filters">
          {FILTERS.map((name) => (
            <button
              key={name}
              type="button"
              className="settings-pill"
              aria-pressed={filter === name}
              data-testid={`inv-filter-chip-${name}`}
              onClick={() => setFilter(name)}
            >
              <span>{t(`inv.filter.${name}`)}</span>
              <span className="sd-inv-pill-count">{filterCounts[name] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="sd-inv-toolbar-controls">
          <div className="sd-inv-search-wrap">
            <Search size={14} className="sd-inv-search-icon" aria-hidden="true" />
            <input
              type="search"
              data-testid="inventory-search"
              aria-label={t("inv.searchPlaceholder")}
              placeholder={t("inv.searchPlaceholder")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <select aria-label={t("inv.sortLabel")} data-testid="inventory-sort" value={sort} onChange={(event) => setSort(event.target.value as SortKey)}>
            <option value="default">{t("inv.sort.default")}</option>
            <option value="name">{t("inv.sort.name")}</option>
            <option value="sizeDesc">{t("inv.sort.sizeDesc")}</option>
            <option value="sizeAsc">{t("inv.sort.sizeAsc")}</option>
            <option value="status">{t("inv.sort.status")}</option>
          </select>
          <button
            type="button"
            className="settings-pill"
            data-testid="inventory-group-toggle"
            aria-pressed={groupByWork}
            onClick={() => setGroupByWork((value) => !value)}
          >
            <Layers size={13} aria-hidden="true" />
            <span>{t("inv.groupByWork")}</span>
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="sd-inv-table-card">
          <p className="sd-inv-empty" data-testid="inventory-empty">{query.trim() || filter !== "all" ? t("inv.emptyFiltered") : t("status.empty")}</p>
        </div>
      ) : (
        <div className="sd-inv-table-card">
          <div className="sd-inv-table-head" aria-hidden="true">
            <span>{t("inv.col.name")}</span>
            <span>{t("inv.col.type")}</span>
            <span>{t("inv.col.status")}</span>
            <span className="sd-inv-col-num">{t("inv.col.size")}</span>
            <span className="sd-inv-col-actions">{t("inv.col.actions")}</span>
          </div>
          {groupByWork ? (
            <div className="sd-inv-groups" data-testid="inventory-list">
              {workGroups.map((group) => {
                const isCollapsed = Boolean(collapsed[group.key]);
                return (
                  <div key={group.key} className="sd-inv-group">
                    <button
                      type="button"
                      className="sd-inv-group-head"
                      aria-expanded={!isCollapsed}
                      onClick={() => setCollapsed((prev) => ({ ...prev, [group.key]: !prev[group.key] }))}
                    >
                      <span className="sd-inv-group-left">
                        {isCollapsed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                        <span>{group.title}</span>
                      </span>
                      <span className="sd-inv-group-meta">{t("inv.groupSummary", { count: group.rows.length, bytes: formatBytes(group.bytes) })}</span>
                    </button>
                    {!isCollapsed ? (
                      <ul className="sd-inv-list">{group.rows.map((item) => renderRow(item, false))}</ul>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <ul className="sd-inv-list" data-testid="inventory-list">
              {paged.map((item) => renderRow(item, true))}
            </ul>
          )}
        </div>
      )}

      {filtered.length > PAGE_SIZE ? (
        <Pager
          offset={offset}
          limit={PAGE_SIZE}
          total={filtered.length}
          onPage={setOffset}
          label={(from, to, total) => t("inv.page.range", { from, to, total })}
          previous={t("inv.page.prev")}
          next={t("inv.page.next")}
          testId="inventory-pager"
        />
      ) : null}
    </section>
  );
}
