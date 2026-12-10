import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, Download, RotateCcw } from "lucide-react";
import { CAPTURE_STAGES } from "@manga/contracts/media";
import type { MessageKey, Translator } from "@manga/i18n";
import "../../styles-settings-agent.css";
import { useAsyncGuard } from "../../hooks/use-async-guard.ts";
import { asArray, attempt } from "../../lib/api.ts";
import { dayBounds, formatClockMs } from "../../lib/format.ts";
import { TraceDialog } from "../../components/trace-dialog.tsx";
import { Pager, SettingsPage, SettingsSection } from "./rows.tsx";

type T = Translator["t"];
export type UsageRow = {
  kind: "run" | "transcription" | "service";
  id: string;
  at: string;
  status: string;
  recorded: boolean;
  modelId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  durationMs: number | null;
  audioMs: number | null;
  sessionId: string | null;
  errorCode: string | null;
  estimated?: boolean;
  pricesCheckedAt?: string | null;
  problem?: "billing" | "busy" | null;
  service?: { name: string; task: string; unit: string; quantity: number };
};
export type UsageSummary = { key: string; runs: number; inputTokens: number; outputTokens: number; costUsd: number; durationMs: number; audioMs: number };
type Found = { rows: UsageRow[]; total: number; byDay: UsageSummary[]; byModel: UsageSummary[]; models: string[] };

const PAGE = 30;
const DAY_PREVIEW_COUNT = 7;
const RUN_STATUSES = new Set(["succeeded", "completed", "running", "queued", "waiting_input", "failed", "cancelled", "interrupted"]);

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

/** A figure the service may not have given: "not provided" for a run that was recorded without it, "not recorded" for one saved before the field existed. */
function figure(t: T, row: UsageRow, value: number | null, format: (value: number) => string): string {
  if (value !== null) return format(value);
  return row.recorded ? t("usage.notProvided") : t("usage.notRecorded");
}

const cost = (value: number) => `$${value < 0.01 && value > 0 ? value.toFixed(4) : value.toFixed(2)}`;

/** A cost from the provider's price list is an estimate (计划 4.9): it says so, and when its prices were checked. */
function costCell(t: T, row: UsageRow): string {
  if (row.costUsd === null) return figure(t, row, null, cost);
  return row.estimated ? t("usage.estimate", { cost: cost(row.costUsd) }) : cost(row.costUsd);
}

/** What a service use counted: seconds of audio, billed characters, or searches. */
function quantityOf(t: T, row: UsageRow, formatNumber: (value: number) => string): string {
  const use = row.service!;
  if (use.unit === "second") return t("usage.unit.seconds", { value: formatNumber(Math.round(use.quantity * 10) / 10) });
  if (use.unit === "char") return t("usage.unit.chars", { value: formatNumber(use.quantity) });
  return t("usage.unit.searches", { value: formatNumber(use.quantity) });
}

const SERVICE_KIND: Record<string, MessageKey> = {
  speech: "usage.kindSpeech",
  transcription: "usage.kindRecognition",
  search: "usage.kindSearch",
  "chat-search": "usage.kindSearch",
  fetch: "usage.kindFetch",
  ocr: "usage.kindOcr",
};

function modelGroupLabel(t: T, key: string): string {
  if (key.startsWith("service:")) return t(SERVICE_KIND[key.slice(8)] ?? "usage.kindSearch");
  if (key === "transcription") return t("usage.kindTranscription");
  if (!key || key === "unrecorded") return t("usage.noModel");
  return key;
}

function statusLabel(t: T, row: UsageRow): string {
  if (row.kind === "service") return row.status === "ok" ? t("usage.serviceOk") : t("usage.serviceError");
  if (row.kind === "transcription") {
    return (CAPTURE_STAGES as readonly string[]).includes(row.status)
      ? t(`review.stage.${row.status}` as MessageKey)
      : t("usage.status.other");
  }
  return RUN_STATUSES.has(row.status)
    ? t(`usage.status.${row.status}` as MessageKey)
    : t("usage.status.other");
}

function resultOf(t: T, row: UsageRow): string {
  if (row.problem === "billing") return t("usage.problem.billing");
  if (row.problem === "busy") return t("usage.problem.busy");
  const status = statusLabel(t, row);
  return row.errorCode ? `${status} · ${row.errorCode}` : status;
}

function resultChipClass(row: UsageRow): string {
  if (row.problem === "billing") return "chip-danger";
  if (row.problem === "busy") return "chip-warn";
  if (row.kind === "service") return row.status === "ok" ? "chip-success" : "chip-danger";
  if (row.status === "succeeded" || row.status === "completed" || row.status === "done") return "chip-success";
  if (row.status === "failed") return "chip-danger";
  if (row.status === "running" || row.status === "queued" || row.status === "transcribing" || row.status === "filtering" || row.status === "recording") return "chip-accent";
  if (row.status === "waiting_input" || row.status === "interrupted" || row.status === "awaiting_asr" || row.status === "pending") return "chip-warn";
  return "chip-neutral";
}

const seconds = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

function SummaryTable(props: {
  t: T;
  title: string;
  rows: UsageSummary[];
  testId: string;
  label: (key: string) => string;
  formatNumber: (value: number) => string;
  collapsibleDays?: boolean;
}) {
  const { t } = props;
  const [expanded, setExpanded] = useState(false);
  if (!props.rows.length) return null;
  const canFold = Boolean(props.collapsibleDays && props.rows.length > DAY_PREVIEW_COUNT);
  const shownRows = canFold && !expanded ? props.rows.slice(0, DAY_PREVIEW_COUNT) : props.rows;
  return (
    <SettingsSection title={props.title} testId={props.testId}>
      <div className="table-scroll">
        <table className="usage-table settings-table">
          <thead>
            <tr>
              <th scope="col">{t("usage.group")}</th>
              <th scope="col" className="settings-table-num">{t("usage.runs")}</th>
              <th scope="col" className="settings-table-num">{t("usage.input")}</th>
              <th scope="col" className="settings-table-num">{t("usage.output")}</th>
              <th scope="col" className="settings-table-num">{t("usage.cost")}</th>
              <th scope="col" className="settings-table-num">{t("usage.duration")}</th>
              <th scope="col" className="settings-table-num">{t("usage.audio")}</th>
            </tr>
          </thead>
          <tbody>
            {shownRows.map((row) => (
              <tr key={row.key} data-testid={`${props.testId}-${row.key}`}>
                <th scope="row">{props.label(row.key)}</th>
                <td className="settings-table-num">{props.formatNumber(row.runs)}</td>
                <td className="settings-table-num">{props.formatNumber(row.inputTokens)}</td>
                <td className="settings-table-num">{props.formatNumber(row.outputTokens)}</td>
                <td className="settings-table-num">{cost(row.costUsd)}</td>
                <td className="settings-table-num">{seconds(row.durationMs)}</td>
                <td className={`settings-table-num${row.audioMs ? "" : " usage-table-muted"}`}>{row.audioMs ? formatClockMs(row.audioMs) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canFold ? (
        <div className="usage-by-day-foot">
          <button type="button" className="ghost-button btn-sm" data-testid="usage-by-day-toggle" onClick={() => setExpanded((current) => !current)}>
            {expanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
            <span>{expanded ? t("usage.byDay.showRecent") : t("usage.byDay.showAll", { count: props.rows.length })}</span>
          </button>
        </div>
      ) : null}
    </SettingsSection>
  );
}

/**
 * What each Agent run, transcription and service call used (A-49): the model, the tokens and cost the service reported, how long it took and how it
 * ended, summarised by day and by model. A figure the service did not provide says so instead of showing zero.
 */
export function UsagePage(props: { t: T; formatDate: (value: string) => string; formatNumber: (value: number) => string; onError: (message: string) => void; onNotice?: (message: string) => void }) {
  const { t } = props;
  const [model, setModel] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [found, setFound] = useState<Found | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [traceRun, setTraceRun] = useState<string | null>(null);
  const [exportedFlash, setExportedFlash] = useState(false);
  const guard = useAsyncGuard();
  const onErrorRef = useRef(props.onError);
  onErrorRef.current = props.onError;

  const load = useCallback(async () => {
    const request = guard.next();
    const fromIso = from ? dayBounds(from).from : undefined;
    const toIso = to ? dayBounds(to).to : undefined;
    const result = await attempt<Found>("usage.query", {
      ...(model ? { modelId: model } : {}),
      ...(fromIso ? { from: fromIso } : {}),
      ...(toIso ? { to: toIso } : {}),
      limit: PAGE,
      offset,
    });
    if (!guard.isCurrent(request)) return;
    if (!result.ok) { setStatus("error"); onErrorRef.current(result.error.message); return; }
    setFound({ rows: asArray<UsageRow>(result.value.rows), total: Number(result.value.total ?? 0), byDay: asArray<UsageSummary>(result.value.byDay), byModel: asArray<UsageSummary>(result.value.byModel), models: asArray<string>(result.value.models) });
    setStatus("ready");
  }, [model, from, to, offset, guard]);

  useEffect(() => { void load(); }, [load]);

  const patch = (apply: () => void) => { apply(); setOffset(0); };
  const number = props.formatNumber;
  const today = localDateString(0);
  const last7 = localDateString(-6);
  const last30 = localDateString(-29);
  const preset: "all" | "7d" | "30d" | "custom" = !from && !to ? "all" : (from === last7 && to === today) ? "7d" : (from === last30 && to === today) ? "30d" : "custom";
  const hasFilter = Boolean(model || from || to);

  const kpi = useMemo(() => {
    if (!found) return null;
    if (found.byModel.length > 0) {
      let runs = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let costUsd = 0;
      let durationMs = 0;
      let audioMs = 0;
      const hasCaptureTranscription = found.byModel.some((item) => item.key === "transcription");
      for (const item of found.byModel) {
        runs += item.runs;
        inputTokens += item.inputTokens;
        outputTokens += item.outputTokens;
        costUsd += item.costUsd;
        durationMs += item.durationMs;
        if (!(hasCaptureTranscription && item.key === "service:transcription")) audioMs += item.audioMs;
      }
      return { runs, inputTokens, outputTokens, costUsd, durationMs, audioMs };
    }
    if (found.rows.length > 0) {
      let inputTokens = 0;
      let outputTokens = 0;
      let costUsd = 0;
      let durationMs = 0;
      let audioMs = 0;
      for (const row of found.rows) {
        inputTokens += row.inputTokens ?? 0;
        outputTokens += row.outputTokens ?? 0;
        costUsd += row.costUsd ?? 0;
        durationMs += row.durationMs ?? 0;
        audioMs += row.audioMs ?? 0;
      }
      return { runs: found.total || found.rows.length, inputTokens, outputTokens, costUsd, durationMs, audioMs };
    }
    return null;
  }, [found]);

  const hasEstimated = Boolean(found?.rows.some((row) => row.estimated));

  const exportJson = () => {
    if (!found) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      filters: { modelId: model || null, from: from || null, to: to || null },
      total: found.total,
      byModel: found.byModel,
      byDay: found.byDay,
      rows: found.rows,
    };
    triggerJsonDownload(`manga-usage-${localDateString(0)}.json`, payload);
    props.onNotice?.(t("usage.exported"));
    setExportedFlash(true);
    window.setTimeout(() => setExportedFlash(false), 1600);
  };

  return (
    <SettingsPage id="usage" title={t("settings.page.usage")} hint={t("usage.hint")} wide>
      <div className="settings-toolbar usage-toolbar-bar" role="search" data-testid="usage-filters">
        <div className="usage-toolbar-row">
          <div className="settings-toolbar-pills" role="group" aria-label={t("usage.time")}>
            <button type="button" className="settings-pill" data-testid="usage-preset-all" aria-pressed={preset === "all"} onClick={() => patch(() => { setFrom(""); setTo(""); })}>
              {t("usage.preset.all")}
            </button>
            <button type="button" className="settings-pill" data-testid="usage-preset-7d" aria-pressed={preset === "7d"} onClick={() => patch(() => { setFrom(last7); setTo(today); })}>
              {t("usage.preset.7d")}
            </button>
            <button type="button" className="settings-pill" data-testid="usage-preset-30d" aria-pressed={preset === "30d"} onClick={() => patch(() => { setFrom(last30); setTo(today); })}>
              {t("usage.preset.30d")}
            </button>
          </div>
          <select aria-label={t("usage.model")} data-testid="usage-model" value={model} onChange={(event) => patch(() => setModel(event.target.value))}>
            <option value="">{t("usage.modelAll")}</option>
            {(found?.models ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
          <label className="records-date"><span>{t("logs.from")}</span><input type="date" data-testid="usage-from" value={from} max={to || undefined} onChange={(event) => patch(() => setFrom(event.target.value))} /></label>
          <label className="records-date"><span>{t("logs.to")}</span><input type="date" data-testid="usage-to" value={to} min={from || undefined} onChange={(event) => patch(() => setTo(event.target.value))} /></label>
          <div className="settings-toolbar-actions">
            {hasFilter ? (
              <button type="button" className="ghost-button btn-sm" data-testid="usage-reset" onClick={() => patch(() => { setModel(""); setFrom(""); setTo(""); })}>
                <RotateCcw size={13} aria-hidden="true" />
                <span>{t("usage.reset")}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="secondary-button btn-sm"
              data-testid="usage-export-json"
              disabled={!found || (found.rows.length === 0 && found.byModel.length === 0)}
              onClick={exportJson}
            >
              {exportedFlash ? <Check size={13} aria-hidden="true" /> : <Download size={13} aria-hidden="true" />}
              <span>{t("usage.exportJson")}</span>
            </button>
          </div>
        </div>
      </div>

      {status === "loading" && !found ? <p role="status" className="detail-muted">{t("status.loading")}</p> : null}
      {found && found.rows.length === 0 && offset === 0 ? <p className="detail-muted settings-empty" data-testid="usage-empty">{t("usage.empty")}</p> : null}

      {kpi ? (
        <div className="settings-kpi-grid usage-kpi-strip" data-testid="usage-kpi">
          <div className="settings-kpi-card">
            <span className="settings-kpi-label">{t("usage.kpi.runs")}</span>
            <strong className="settings-kpi-value">{number(kpi.runs)}</strong>
          </div>
          <div className="settings-kpi-card">
            <span className="settings-kpi-label">{t("usage.kpi.tokens")}</span>
            <strong className="settings-kpi-value">{number(kpi.inputTokens + kpi.outputTokens)}</strong>
            <span className="settings-kpi-meta">{t("usage.kpi.tokensSub", { input: number(kpi.inputTokens), output: number(kpi.outputTokens) })}</span>
          </div>
          <div className="settings-kpi-card">
            <span className="settings-kpi-label usage-kpi-head">
              <span>{t("usage.kpi.cost")}</span>
              {hasEstimated ? <span className="chip chip-warn">{t("usage.kpi.estimated")}</span> : null}
            </span>
            <strong className="settings-kpi-value">{cost(kpi.costUsd)}</strong>
          </div>
          <div className="settings-kpi-card">
            <span className="settings-kpi-label">{kpi.audioMs > 0 ? t("usage.kpi.audio") : t("usage.kpi.duration")}</span>
            <strong className="settings-kpi-value">{kpi.audioMs > 0 ? formatClockMs(kpi.audioMs) : seconds(kpi.durationMs)}</strong>
          </div>
        </div>
      ) : null}

      {hasEstimated ? (
        <p className="settings-callout settings-callout-info" data-testid="usage-estimate-note">
          {t("usage.estimateNote", { date: found!.rows.find((row) => row.pricesCheckedAt)?.pricesCheckedAt ?? "—" })}
        </p>
      ) : null}

      {found ? <SummaryTable t={t} title={t("usage.byModel")} rows={found.byModel} testId="usage-by-model" label={(key) => modelGroupLabel(t, key)} formatNumber={number} /> : null}
      {found ? <SummaryTable t={t} title={t("usage.byDay")} rows={found.byDay} testId="usage-by-day" label={(key) => key} formatNumber={number} collapsibleDays /> : null}

      {found && found.rows.length ? (
        <SettingsSection title={t("usage.details")} testId="usage-details">
          <div className="table-scroll">
            <table className="usage-table settings-table" data-testid="usage-rows">
              <thead>
                <tr>
                  <th scope="col">{t("usage.time")}</th>
                  <th scope="col">{t("usage.kind")}</th>
                  <th scope="col">{t("usage.model")}</th>
                  <th scope="col" className="settings-table-num">{t("usage.input")}</th>
                  <th scope="col" className="settings-table-num">{t("usage.output")}</th>
                  <th scope="col" className="settings-table-num">{t("usage.cost")}</th>
                  <th scope="col" className="settings-table-num">{t("usage.duration")}</th>
                  <th scope="col">{t("usage.result")}</th>
                  <th scope="col"><span className="sr-only">{t("usage.trace")}</span></th>
                </tr>
              </thead>
              <tbody>
                {found.rows.map((row) => {
                  const inputText = row.kind === "service" ? "—" : figure(t, row, row.inputTokens, number);
                  const outputText = row.kind === "service" ? "—" : figure(t, row, row.outputTokens, number);
                  const durationText = row.kind === "service" ? "—" : row.kind === "transcription" && row.audioMs !== null ? t("usage.audioLength", { time: formatClockMs(row.audioMs) }) : figure(t, row, row.durationMs, seconds);
                  const modelText = row.kind === "service" ? quantityOf(t, row, number) : row.modelId ?? (row.recorded ? t("usage.notProvided") : t("usage.notRecorded"));
                  return (
                    <tr key={`${row.kind}:${row.id}`} data-testid={`usage-row-${row.id}`} data-recorded={row.recorded ? "true" : "false"} data-kind={row.kind} data-problem={row.problem ?? undefined}>
                      <td>{props.formatDate(row.at)}</td>
                      <td><span className="chip chip-neutral">{row.kind === "run" ? t("usage.kindRun") : row.kind === "service" ? t(SERVICE_KIND[row.service!.name] ?? "usage.kindSearch") : t("usage.kindTranscription")}</span></td>
                      <td className={`usage-model-cell${row.kind !== "service" && !row.modelId ? " usage-table-muted" : ""}`} title={modelText}>{modelText}</td>
                      <td className={`settings-table-num${row.kind === "service" || row.inputTokens === null ? " usage-table-muted" : ""}`}>{inputText}</td>
                      <td className={`settings-table-num${row.kind === "service" || row.outputTokens === null ? " usage-table-muted" : ""}`}>{outputText}</td>
                      <td className={`settings-table-num${row.costUsd === null ? " usage-table-muted" : ""}`} title={row.estimated && row.pricesCheckedAt ? t("usage.estimateTitle", { date: row.pricesCheckedAt }) : undefined} data-testid={`usage-cost-${row.id}`}>{costCell(t, row)}</td>
                      <td className={`settings-table-num${row.kind === "service" || (row.durationMs === null && row.audioMs === null) ? " usage-table-muted" : ""}`}>{durationText}</td>
                      <td><span className={`chip ${resultChipClass(row)}`}>{resultOf(t, row)}</span></td>
                      <td>{row.kind === "run" ? <button type="button" className="link-button" data-testid={`usage-trace-${row.id}`} onClick={() => setTraceRun(row.id)}>{t("usage.trace")}</button> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pager testId="usage-pager" offset={offset} limit={PAGE} total={found.total} onPage={setOffset} previous={t("pager.previous")} next={t("pager.next")} label={(a, b, count) => t("pager.range", { from: a, to: b, total: count })} />
        </SettingsSection>
      ) : null}
      {traceRun ? <TraceDialog t={t} runId={traceRun} formatNumber={number} onNotice={props.onNotice ?? (() => undefined)} onClose={() => setTraceRun(null)} /> : null}
    </SettingsPage>
  );
}
