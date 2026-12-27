import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, Download, ExternalLink, RefreshCw, RotateCcw } from "lucide-react";
import type { MessageKey, Translator } from "@manga/i18n";
import "../../styles-settings-agent.css";
import { TraceDialog } from "../../components/trace-dialog.tsx";
import { useAsyncGuard, useDebouncedSearch } from "../../hooks/use-async-guard.ts";
import { asArray, attempt } from "../../lib/api.ts";
import { dayBounds } from "../../lib/format.ts";
import { SettingsPage } from "./rows.tsx";

type T = Translator["t"];
export type LogEntry = {
  id: number;
  at: string;
  actorKind: "user" | "agent" | "system";
  actorId: string | null;
  runId: string | null;
  category: string;
  action: string;
  objectKind: string | null;
  objectId: string | null;
  objectLabel: string | null;
  summaryKey: string;
  summaryParams: Record<string, string | number>;
  outcome: "ok" | "error";
  errorCode: string | null;
  requestId: string | null;
};

type Found = { installedAt?: string; entries: LogEntry[]; nextBefore: number | null; total: number; categories: string[]; retention?: { days: number; rows: number } };
const PAGE = 50;

const pad2 = (value: number) => String(value).padStart(2, "0");
function localDateString(offsetDays = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function triggerJsonDownload(filename: string, payload: unknown): boolean {
  if (typeof document === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return false;
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/** A line the person can read: the catalog's sentence for the entry, or the command's name when this build has no sentence for it. */
export function logSummary(t: T, entry: LogEntry): string {
  const key = entry.summaryKey as MessageKey;
  const text = t(key, entry.summaryParams);
  return text === entry.summaryKey ? entry.action : text;
}

const categoryLabel = (t: T, category: string) => {
  const key = `log.category.${category}` as MessageKey;
  const text = t(key);
  return text === key ? category : text;
};

function actorChipClass(actorKind: LogEntry["actorKind"]): string {
  if (actorKind === "agent") return "chip-accent";
  if (actorKind === "user") return "chip-neutral";
  return "logs-actor-system";
}

const defaultFormatNumber = (value: number) => value.toLocaleString("zh-CN");

/**
 * The operation log (A-49): what the user, the Agent and the app itself changed, newest first, with filters for the category, who did
 * it, how it ended, a keyword and a date range. It is read-only; entries carry no text of the user's notes and no credentials.
 */
export function LogsPage(props: {
  t: T;
  formatDate: (value: string) => string;
  formatNumber?: (value: number) => string;
  onError: (message: string) => void;
  onNotice?: (message: string) => void;
}) {
  const { t } = props;
  const [category, setCategory] = useState("");
  const [actor, setActor] = useState("");
  const [outcome, setOutcome] = useState("");
  const search = useDebouncedSearch("", 250);
  const [installed, setInstalled] = useState<string>();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [total, setTotal] = useState(0);
  const [categories, setCategories] = useState<string[]>([]);
  const [retention, setRetention] = useState<Found["retention"]>();
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportedFlash, setExportedFlash] = useState(false);
  const [traceRun, setTraceRun] = useState<string | null>(null);
  const guard = useAsyncGuard();
  const loadingMoreRef = useRef(false);
  const onErrorRef = useRef(props.onError);
  onErrorRef.current = props.onError;

  const input = useCallback((before?: number) => {
    const fromIso = from === installed ? installed : from ? dayBounds(from).from : undefined;
    const toIso = to ? dayBounds(to).to : undefined;
    return {
      ...(category ? { category } : {}),
      ...(actor ? { actorKind: actor } : {}),
      ...(outcome ? { outcome } : {}),
      ...(search.query ? { q: search.query } : {}),
      ...(fromIso ? { from: fromIso } : {}),
      ...(toIso ? { to: toIso } : {}),
      limit: PAGE,
      ...(before ? { before } : {}),
    };
  }, [category, actor, outcome, search.query, from, to, installed]);

  const load = useCallback(async () => {
    const request = guard.next();
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setStatus("loading");
    const result = await attempt<Found>("log.query", input());
    if (!guard.isCurrent(request)) return;
    if (!result.ok) { setStatus("error"); onErrorRef.current(result.error.message); return; }
    setEntries(asArray<LogEntry>(result.value.entries));
    setNext(result.value.nextBefore ?? null);
    setTotal(Number(result.value.total ?? 0));
    setCategories(asArray<string>(result.value.categories));
    setInstalled(result.value.installedAt);
    setRetention(result.value.retention);
    setStatus("ready");
  }, [input, guard]);

  useEffect(() => { void load(); }, [load]);

  async function more() {
    if (next === null || loadingMoreRef.current) return;
    const request = guard.next();
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const result = await attempt<Found>("log.query", input(next));
      if (!guard.isCurrent(request)) return;
      if (!result.ok) { onErrorRef.current(result.error.message); return; }
      const incoming = asArray<LogEntry>(result.value.entries);
      setEntries((current) => {
        const seen = new Set(current.map((item) => item.id));
        const unique = incoming.filter((item) => !seen.has(item.id));
        return unique.length ? [...current, ...unique] : current;
      });
      setNext(result.value.nextBefore ?? null);
    } finally {
      if (guard.isCurrent(request)) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }

  const actorName = (entry: LogEntry) => entry.actorKind === "agent" ? t("logs.actorAgent") : entry.actorKind === "user" ? t("logs.actorUser") : t("logs.actorSystem");
  const today = localDateString(0);
  const last7 = localDateString(-6);
  const isLast7 = from === last7 && to === today;
  const hasFilter = Boolean(category || actor || outcome || search.text || from || to);

  const resetFilters = () => {
    setCategory("");
    setActor("");
    setOutcome("");
    setFrom("");
    setTo("");
    search.reset("");
  };

  const toggleExpand = (id: number) => {
    setExpandedIds((current) => {
      const nextSet = new Set(current);
      if (nextSet.has(id)) nextSet.delete(id);
      else nextSet.add(id);
      return nextSet;
    });
  };

  const copyDetail = async (entry: LogEntry) => {
    const detail = {
      id: entry.id,
      at: entry.at,
      actorKind: entry.actorKind,
      actorId: entry.actorId,
      category: entry.category,
      action: entry.action,
      summary: logSummary(t, entry),
      diagnostics: entry.summaryParams,
      objectKind: entry.objectKind,
      objectId: entry.objectId,
      objectLabel: entry.objectLabel,
      outcome: entry.outcome,
      errorCode: entry.errorCode,
      requestId: entry.requestId,
      runId: entry.runId,
    };
    if (!navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(detail, null, 2));
      setCopiedId(entry.id);
      props.onNotice?.(t("logs.detail.copied"));
      window.setTimeout(() => setCopiedId((current) => (current === entry.id ? null : current)), 1600);
    } catch { /* ignore clipboard refusal */ }
  };

  const exportJson = async () => {
    setExporting(true);
    try {
      const rows = [...entries];
      let before = next;
      while (before !== null) {
        const page = await attempt<Found>("log.query", { ...input(before), limit: 200 });
        if (!guard.isAlive()) return;
        if (!page.ok) { onErrorRef.current(page.error.message); return; }
        rows.push(...page.value.entries);
        before = page.value.nextBefore;
      }
      const payload = {
        exportedAt: new Date().toISOString(),
        filters: { category: category || null, actorKind: actor || null, outcome: outcome || null, q: search.query || null, from: from || null, to: to || null },
        total,
        shown: rows.length,
        entries: rows,
      };
      if (!triggerJsonDownload(`manga-logs-${localDateString(0)}.json`, payload)) return;
      props.onNotice?.(t("logs.exported"));
      setExportedFlash(true);
      window.setTimeout(() => setExportedFlash(false), 1600);
    } finally {
      if (guard.isAlive()) setExporting(false);
    }
  };

  return (
    <SettingsPage id="logs" title={t("settings.page.logs")} hint={t("logs.hint", { days: retention?.days ?? 180, rows: retention?.rows ?? 50_000 })} wide>
      <div className="logs-toolbar-card" role="search" data-testid="logs-filters">
        <div className="logs-toolbar-row">
          <input type="search" aria-label={t("logs.search")} placeholder={t("logs.search")} data-testid="logs-search" {...search.inputProps} />
          <div className="settings-toolbar-pills" role="group" aria-label={t("logs.outcome")}>
            <button type="button" className="settings-pill" data-testid="logs-quick-all" aria-pressed={!outcome} onClick={() => setOutcome("")}>
              {t("logs.quickAll")}
            </button>
            <button type="button" className="settings-pill" data-testid="logs-quick-errors" aria-pressed={outcome === "error"} onClick={() => setOutcome(outcome === "error" ? "" : "error")}>
              {t("logs.quickErrors")}
            </button>
            <button
              type="button"
              className="settings-pill"
              data-testid="logs-quick-7d"
              aria-pressed={isLast7}
              onClick={() => {
                if (isLast7) { setFrom(""); setTo(""); }
                else { setFrom(last7); setTo(today); }
              }}
            >
              {t("logs.quick7d")}
            </button>
            {installed && <button type="button" className="settings-pill" aria-pressed={from === installed} onClick={() => {
              setFrom(from === installed ? "" : installed);
              setTo("");
            }}>{t("logs.install")}</button>}
          </div>
          <div className="settings-toolbar-actions">
            <button type="button" className="ghost-button btn-sm" data-testid="logs-refresh" disabled={status === "loading"} onClick={() => void load()}>
              <RefreshCw size={13} className={status === "loading" ? "spin" : undefined} aria-hidden="true" />
              <span>{t("logs.refresh")}</span>
            </button>
            {hasFilter ? (
              <button type="button" className="ghost-button btn-sm" data-testid="logs-reset" onClick={resetFilters}>
                <RotateCcw size={13} aria-hidden="true" />
                <span>{t("logs.reset")}</span>
              </button>
            ) : null}
            <button type="button" className="secondary-button btn-sm" data-testid="logs-export-json" disabled={status !== "ready" || exporting || entries.length === 0} onClick={exportJson}>
              {exportedFlash ? <Check size={13} aria-hidden="true" /> : <Download size={13} aria-hidden="true" />}
              <span>{t(exporting ? "status.loading" : "logs.exportJson")}</span>
            </button>
          </div>
        </div>

        <div className="logs-toolbar-row">
          <select aria-label={t("logs.category")} data-testid="logs-category" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">{t("logs.categoryAll")}</option>
            {categories.map((item) => <option key={item} value={item}>{categoryLabel(t, item)}</option>)}
          </select>
          <select aria-label={t("logs.actor")} data-testid="logs-actor" value={actor} onChange={(event) => setActor(event.target.value)}>
            <option value="">{t("logs.actorAll")}</option>
            <option value="user">{t("logs.actorUser")}</option>
            <option value="agent">{t("logs.actorAgent")}</option>
            <option value="system">{t("logs.actorSystem")}</option>
          </select>
          <select aria-label={t("logs.outcome")} data-testid="logs-outcome" value={outcome} onChange={(event) => setOutcome(event.target.value)}>
            <option value="">{t("logs.outcomeAll")}</option>
            <option value="ok">{t("logs.outcomeOk")}</option>
            <option value="error">{t("logs.outcomeError")}</option>
          </select>
          <label className="records-date"><span>{t("logs.from")}</span><input type="date" data-testid="logs-from" value={from === installed ? "" : from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} /></label>
          <label className="records-date"><span>{t("logs.to")}</span><input type="date" data-testid="logs-to" value={to} min={from === installed ? undefined : from || undefined} onChange={(event) => setTo(event.target.value)} /></label>
        </div>
      </div>

      {status === "loading" && !entries.length ? <p role="status" className="detail-muted">{t("status.loading")}</p> : null}
      {status === "ready" && entries.length === 0 ? <p className="detail-muted settings-empty" data-testid="logs-empty">{t("logs.empty")}</p> : null}
      <ol className="logs-list" data-testid="logs-list" aria-busy={status === "loading" || loadingMore}>
        {entries.map((entry) => {
          const isExpanded = expandedIds.has(entry.id);
          const objectRef = [entry.objectKind, entry.objectId].filter(Boolean).join(" / ");
          return (
            <li key={entry.id} className="log-row logs-grid-row" data-testid={`log-${entry.id}`} data-outcome={entry.outcome} data-actor={entry.actorKind} data-category={entry.category}>
              <div className="logs-row-head" onClick={() => toggleExpand(entry.id)}>
                <time className="log-time logs-row-time detail-muted" dateTime={entry.at}>{props.formatDate(entry.at)}</time>
                <span className={`chip ${actorChipClass(entry.actorKind)}`} data-testid={`log-actor-${entry.id}`}>{actorName(entry)}</span>
                <span className="chip chip-quiet">{categoryLabel(t, entry.category)}</span>
                <div className="logs-row-content">
                  <span className="log-summary">{logSummary(t, entry)}</span>
                  {entry.objectLabel ? <span className="log-object" title={entry.objectLabel}>{entry.objectLabel}</span> : null}
                  {entry.outcome === "error" ? <span className="chip chip-danger log-error" data-testid={`log-error-${entry.id}`}>{t("logs.failed", { code: entry.errorCode ?? "—" })}</span> : null}
                </div>
                <button
                  type="button"
                  className="icon-button logs-expand-btn"
                  data-testid={`log-expand-${entry.id}`}
                  aria-expanded={isExpanded}
                  aria-label={isExpanded ? t("logs.collapse") : t("logs.expand")}
                  title={isExpanded ? t("logs.collapse") : t("logs.expand")}
                  onClick={(event) => { event.stopPropagation(); toggleExpand(entry.id); }}
                >
                  {isExpanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                </button>
              </div>
              {isExpanded ? (
                <div className="logs-detail-panel" data-testid={`log-detail-${entry.id}`}>
                  <dl className="logs-detail-grid">
                    <div className="logs-detail-item">
                      <dt>{t("logs.detail.at")}</dt>
                      <dd>{entry.at}</dd>
                    </div>
                    <div className="logs-detail-item">
                      <dt>{t("logs.detail.action")}</dt>
                      <dd>{entry.action}</dd>
                    </div>
                    {objectRef ? (
                      <div className="logs-detail-item">
                        <dt>{t("logs.detail.object")}</dt>
                        <dd>{objectRef}</dd>
                      </div>
                    ) : null}
                    {entry.objectLabel ? (
                      <div className="logs-detail-item">
                        <dt>{t("logs.detail.objectLabel")}</dt>
                        <dd>{entry.objectLabel}</dd>
                      </div>
                    ) : null}
                    {entry.requestId ? (
                      <div className="logs-detail-item">
                        <dt>{t("logs.detail.requestId")}</dt>
                        <dd>{entry.requestId}</dd>
                      </div>
                    ) : null}
                    {entry.errorCode && Object.keys(entry.summaryParams).length > 0 && <>
                      <dt>{t("logs.diagnostics")}</dt>
                      <dd>{Object.entries(entry.summaryParams).map(([key, value]) => key + "=" + value).join(" · ")}</dd>
                    </>}
                    {entry.errorCode ? (
                      <div className="logs-detail-item">
                        <dt>{t("logs.detail.errorCode")}</dt>
                        <dd>{entry.errorCode}</dd>
                      </div>
                    ) : null}
                    {entry.runId ? (
                      <div className="logs-detail-item">
                        <dt>{t("logs.detail.runId")}</dt>
                        <dd>{entry.runId}</dd>
                      </div>
                    ) : null}
                  </dl>
                  <div className="logs-detail-actions">
                    <button type="button" className="secondary-button btn-sm" data-testid={`log-copy-${entry.id}`} onClick={() => void copyDetail(entry)}>
                      {copiedId === entry.id ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                      <span>{copiedId === entry.id ? t("logs.detail.copied") : t("logs.detail.copy")}</span>
                    </button>
                    {entry.runId ? (
                      <button type="button" className="secondary-button btn-sm" data-testid={`log-trace-${entry.id}`} onClick={() => setTraceRun(entry.runId)}>
                        <ExternalLink size={12} aria-hidden="true" />
                        <span>{t("logs.detail.trace")}</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      <div className="settings-pager">
        <span className="detail-muted" data-testid="logs-total">{t("logs.total", { shown: entries.length, total })}</span>
        {next !== null ? <button type="button" className="secondary-button" data-testid="logs-more" disabled={loadingMore} onClick={() => void more()}>{t("logs.more")}</button> : null}
      </div>
      {traceRun ? (
        <TraceDialog
          t={t}
          runId={traceRun}
          formatNumber={props.formatNumber ?? defaultFormatNumber}
          onNotice={props.onNotice ?? (() => undefined)}
          onClose={() => setTraceRun(null)}
        />
      ) : null}
    </SettingsPage>
  );
}
