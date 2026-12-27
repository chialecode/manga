import { folderNames } from "./folder-names.ts";
import { useEffect, useState } from "react";
import { BellPlus, RefreshCw } from "lucide-react";
import { INITIAL_LOCAL_FACETS, type AcquisitionSourceDescriptor, type DownloadSubscription, type SubscriptionRule } from "@manga/contracts";
import { attempt } from "../../lib/api.ts";
import { Modal } from "../../components/modal.tsx";
import { DestinationFields, initialDestination, type DestinationProps } from "./destination.tsx";
import { FacetFields } from "./facets.tsx";

type Props = Omit<DestinationProps, "onClose"> & { onNotice: (message: string) => void };
type Match = { title: string; eligible: boolean };

function localTime(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "";
  return new Date(value - new Date(value).getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}

export function SubscriptionModal(props: Props & {
  id?: string;
  initial: Partial<SubscriptionRule>;
  sources: AcquisitionSourceDescriptor[];
  onClose: () => void;
}) {
  const { t, initial, id, sources } = props;
  const initialSource = sources.find(source => source.ref === initial.sourceRef) ?? sources[0];
  const comicCategory = initialSource?.filters.category?.mediaDefaults?.comic;
  const [rule, setRule] = useState<SubscriptionRule>(() => ({
    ...initialDestination(props), name: initial.query ?? "", sourceRef: sources[0]?.ref ?? "", query: "",
    category: sources[0]?.filters.category?.default ?? "", order: sources[0]?.filters.order?.default ?? "", teamId: "", teamName: "", filters: INITIAL_LOCAL_FACETS, exclude: "",
    start: Date.now(), end: null, interval: 30, files: initial.category && initial.category === comicCategory ? "all" : "media", fileInclude: "", fileExclude: "", ...initial,
  }));
  const [fromNow, setFromNow] = useState(!id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [matches, setMatches] = useState<Match[] | null>(null);
  const source = sources.find(item => item.ref === rule.sourceRef);
  const valid = Boolean(source && rule.name.trim() && rule.query.trim() && rule.pathId && Number.isFinite(rule.start)
    && rule.interval >= 5 && rule.interval <= 1440 && (rule.end === null || rule.end > rule.start));
  function patch(values: Partial<SubscriptionRule>) {
    setRule(current => ({ ...current, ...values }));
    setMatches(null);
    setError("");
  }
  async function submit(test: boolean) {
    if (busy || !valid) return;
    setBusy(true);
    setError("");
    const input = { ...rule, start: fromNow ? Date.now() : rule.start };
    if (input.end !== null && input.end <= input.start) {
      setError(t("downloads.rule.invalidTime"));
    } else if (test) {
      const result = await attempt<{ matches: Match[] }>("acquisition.testRule", { rule: input });
      if (result.ok) setMatches(result.value.matches);
      else setError(result.error.message);
    } else {
      const result = await attempt("acquisition.saveRule", { id, rule: input });
      if (result.ok) {
        props.onNotice(t("downloads.rule.saved"));
        props.onClose();
      } else setError(result.error.message);
    }
    setBusy(false);
  }
  return (
    <Modal testId="subscription-modal" title={t(id ? "downloads.rule.edit" : "downloads.rule.create")} closeLabel={t("common.close")}
      className="dl-add-modal ds-rule-modal" onClose={() => { if (!busy) props.onClose(); }} footer={(
        <>
          <button type="button" className="link-button" disabled={busy || !valid} onClick={() => void submit(true)}>{t("downloads.rule.test")}</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={props.onClose}>{t("common.cancel")}</button>
          <button type="button" className="primary-button" data-testid="subscription-confirm" disabled={busy || !valid} onClick={() => void submit(false)}>
            {t(id ? "downloads.rule.save" : "downloads.rule.confirm")}
          </button>
        </>
      )}>
      <fieldset className="dl-add-form" disabled={busy}>
        <div className="dl-add-grid">
          <label className="dl-field">{t("downloads.rule.name")}<input maxLength={200} value={rule.name} onChange={e => patch({ name: e.target.value })} /></label>
          <label className="dl-field">{t("downloads.rule.query")}<input maxLength={200} value={rule.query} onChange={e => patch({ query: e.target.value })} /></label>
        </div>
        <div className="ds-source-fields">
          <label className="dl-field">{t("downloads.search.sourceLabel")}
            <select value={rule.sourceRef} onChange={e => {
              const next = sources.find(item => item.ref === e.target.value);
              patch({ sourceRef: e.target.value, category: next?.filters.category?.default ?? "", order: next?.filters.order?.default ?? "", teamId: "", teamName: "" });
            }}>
              {!source && <option value={rule.sourceRef}>{t("downloads.rule.disabledSource")}</option>}
              {sources.map(item => <option key={item.ref} value={item.ref}>{item.name}</option>)}
            </select>
          </label>
          {source?.filters.category && <label className="dl-field">{t("downloads.search.category")}
            <select value={rule.category || source.filters.category.default} onChange={e => patch({ category: e.target.value })}>
              {source.filters.category.options.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>}
          {source?.filters.order && <label className="dl-field">{t("downloads.search.order")}
            <select value={rule.order} onChange={e => patch({ order: e.target.value })}>
              {source.filters.order.options.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>}
        </div>
        {rule.teamId && <button type="button" className="ds-chip-btn" onClick={() => patch({ teamId: "", teamName: "" })}>
          {t("downloads.search.teamActive", { name: rule.teamName })} ×
        </button>}
        <FacetFields t={t} localFacets={rule.filters} setLocalFacets={update => patch({ filters: update(rule.filters) })} />
        <div className="dl-add-grid">
          <label className="dl-field">{t("downloads.rule.include")}<input maxLength={200} value={rule.filters.keyword} onChange={e => patch({ filters: { ...rule.filters, keyword: e.target.value } })} /></label>
          <label className="dl-field">{t("downloads.rule.exclude")}<input maxLength={200} value={rule.exclude} onChange={e => patch({ exclude: e.target.value })} /></label>
          <label className="dl-field">{t("downloads.rule.start")}
            <input type="datetime-local" step={1} value={localTime(rule.start)} onChange={e => { setFromNow(false); patch({ start: Date.parse(e.target.value) }); }} />
          </label>
          <label className="dl-field">{t("downloads.rule.end")}
            <input type="datetime-local" step={1} value={localTime(rule.end)} onChange={e => patch({ end: e.target.value ? Date.parse(e.target.value) : null })} />
          </label>
          <label className="dl-field">{t("downloads.rule.interval")}
            <select value={rule.interval} onChange={e => patch({ interval: Number(e.target.value) })}>
              {[5, 15, 30, 60, 180, 360, 720, 1440].map(minutes => <option key={minutes} value={minutes}>{minutes}</option>)}
            </select>
          </label>
          <label className="dl-field">{t("downloads.rule.files")}
            <select value={rule.files} onChange={e => patch({ files: e.target.value as SubscriptionRule["files"] })}>
              <option value="media">{t("downloads.choose.presetMedia")}</option>
              <option value="video">{t("downloads.rule.video")}</option>
              <option value="all">{t("downloads.rule.all")}</option>
              <option value="custom">{t("downloads.rule.custom")}</option>
            </select>
          </label>
          {rule.files === "custom" && <>
            <label className="dl-field">{t("downloads.rule.fileInclude")}<input maxLength={200} value={rule.fileInclude} onChange={e => patch({ fileInclude: e.target.value })} /></label>
            <label className="dl-field">{t("downloads.rule.fileExclude")}<input maxLength={200} value={rule.fileExclude} onChange={e => patch({ fileExclude: e.target.value })} /></label>
          </>}
        </div>
        <div className="detail-muted">{t(fromNow ? "downloads.rule.fromNow" : "downloads.rule.window")}</div>
        {rule.end !== null && rule.end <= rule.start && <div role="alert">{t("downloads.rule.invalidTime")}</div>}
        {matches && <div className="ds-matches" role="status">
          <strong>{t("downloads.rule.preview", { count: matches.length })}</strong>
          {matches.map((match, index) => <div key={index}>{t(match.eligible ? "downloads.rule.eligible" : "downloads.rule.skipped")} · {match.title}</div>)}
        </div>}
        <DestinationFields {...props} value={rule} suggestions={folderNames(rule.query)} onChange={patch} />
        {error && <div className="ds-error-card" role="alert">{error}</div>}
      </fieldset>
    </Modal>
  );
}

export function SubscriptionList(props: Props & { onError: (message: string) => void }) {
  const { t } = props;
  const [items, setItems] = useState<DownloadSubscription[] | null>(null);
  const [sources, setSources] = useState<AcquisitionSourceDescriptor[]>([]);
  const [editing, setEditing] = useState<{ id?: string; rule: Partial<SubscriptionRule> } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  useEffect(() => {
    let sequence = 0;
    async function load() {
      const current = ++sequence;
      const result = await attempt<{ items: DownloadSubscription[] }>("acquisition.subscriptions", {});
      if (current !== sequence) return;
      if (result.ok) setItems(result.value.items);
      else props.onError(result.error.message);
    }
    async function loadSources() {
      const result = await attempt<{ sources: AcquisitionSourceDescriptor[] }>("acquisition.sources", {});
      if (result.ok) setSources(result.value.sources);
    }
    void load();
    void loadSources();
    const off = window.manga.onNotice?.(notice => {
      if (notice.topic === "acquisition.subscriptionsChanged") void load();
      if (notice.topic === "plugin.changed" || notice.topic === "acquisition.sourcesChanged") void loadSources();
    });
    return () => { sequence++; off?.(); };
  }, []);

  async function manage(id: string, action: string) {
    const result = await attempt("acquisition.manageRule", { id, action });
    if (!result.ok) props.onError(result.error.message);
    setDeleting(null);
  }
  return (
    <div className="ds-root" data-testid="download-subscriptions">
      <div className="ds-filter-row">
        <span className="detail-muted">{t("downloads.rule.hint")}</span>
        <button type="button" className="secondary-button ds-subscribe" data-testid="subscription-new" disabled={!sources.length} onClick={() => setEditing({ rule: {} })}><BellPlus size={15} />{t("downloads.rule.create")}</button>
      </div>
      {!sources.length && <button type="button" className="link-button" onClick={() => props.onOpenSettings("plugins")}>{t("downloads.search.openPlugins")}</button>}
      {!items && <span role="status">{t("status.loading")}</span>}
      {items?.map(item => {
        const { rule, id } = item;
        const state = !item.enabled ? t("downloads.rule.paused") : item.checking ? t("downloads.rule.checking")
          : item.nextCheck === null ? t("downloads.rule.expired") : t("downloads.rule.next", { time: new Date(item.nextCheck).toLocaleString() });
        return (
          <section key={id} className="ds-rule">
            <div className="ds-filter-row">
              <strong className="ds-wrap">{rule.name}</strong><span className="chip">{state}</span>
              <button type="button" className="secondary-button ds-subscribe" disabled={item.checking || !item.enabled || !item.nextCheck} onClick={() => void manage(id, "check")}>
                <RefreshCw size={14} />{t("downloads.rule.check")}
              </button>
              <button type="button" className="link-button" onClick={() => setEditing(item)}>{t("downloads.rule.edit")}</button>
              <button type="button" className="link-button" onClick={() => void manage(id, item.enabled ? "pause" : "resume")}>{t(item.enabled ? "downloads.rule.pause" : "downloads.rule.resume")}</button>
              <button type="button" className="link-button" onClick={() => deleting === id ? void manage(id, "delete") : setDeleting(id)}>{t(deleting === id ? "downloads.rule.deleteConfirm" : "downloads.rule.delete")}</button>
              {deleting === id && <button type="button" className="link-button" onClick={() => setDeleting(null)}>{t("common.cancel")}</button>}
            </div>
            <span className="detail-muted ds-wrap">{[sources.find(source => source.ref === rule.sourceRef)?.name ?? t("downloads.rule.disabledSource"),
              rule.query, rule.teamName, rule.filters.fansub, rule.filters.resolution, rule.filters.container,
              props.paths.find(path => path.id === rule.pathId)?.path, rule.subdir].filter(Boolean).join(" · ")}</span>
            {item.lastCheck && <span className="detail-muted">{t("downloads.rule.last", { time: new Date(item.lastCheck).toLocaleString() })}</span>}
            {item.error && <div className="ds-error-card">{item.error}</div>}
            {item.history.length > 0 && <details><summary>{t("downloads.rule.history")}</summary>
              {item.history.map((event, index) => <div className="ds-wrap" key={index}>{new Date(event.at).toLocaleString()} · {event.outcome} · {event.title}</div>)}
            </details>}
          </section>
        );
      })}
      {editing && <SubscriptionModal {...props} id={editing.id} sources={sources} initial={editing.rule} onClose={() => setEditing(null)} />}
    </div>
  );
}
