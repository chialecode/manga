import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp, ExternalLink, Search } from "lucide-react";
import { classifySearchInput } from "@manga/contracts/bangumi-ref";
import type { MessageKey, Translator } from "@manga/i18n";
import { Modal } from "../components/modal.tsx";
import { useAsyncGuard } from "../hooks/use-async-guard.ts";
import { asArray, attempt } from "../lib/api.ts";
import { useMetadataSources } from "../lib/use-metadata-sources.ts";
import type { WorkDetail, WorkMediaKind } from "../lib/works.ts";

type T = Translator["t"];

export type Candidate = {
  id: string;
  providerId: string;
  externalId: string;
  title: string;
  titleOriginal?: string;
  summary?: string;
  date?: string;
  platform?: string;
  subjectType: number;
  kindGuess: string | null;
  sourceUrl: string;
  state: string;
  image: { url: string; mediaType: string } | null;
  linkedElsewhere: string | null;
};

type Outcome = {
  searchId: string;
  results: Candidate[];
  failures: Array<{ providerId: string; code: string; message: string; retryable: boolean }>;
  partial: boolean;
  searchedAt: string;
};

type Value = string | number | string[] | null;

export type FieldPreview = {
  key: string;
  current: { value: Value; source: string | null; policy: string } | null;
  incoming: Value;
  status: "same" | "new" | "differs" | "remote-missing";
  protected: boolean;
  keepByDefault: boolean;
};

export type Preview = {
  workId: string;
  mode: "link" | "refresh";
  providerId: string;
  externalId: string;
  sourceUrl: string | null;
  entry: { title: string | null; titleOriginal: string | null; subjectType: number; episodes: number; related: number };
  kindMismatch: { expected: string; actual: string | null; subjectType: number } | null;
  linkedElsewhere: string | null;
  alreadyLinked: boolean;
  replacesLink: string | null;
  fields: FieldPreview[];
  cover: { current: { coverId: string; source: string } | null; state: string; incoming: { url: string; mediaType: string } | null; protected: boolean; willReplace: boolean };
  warnings: string[];
};

type Resolved = {
  providerId: string;
  externalId: string;
  entry: { title: string; titleOriginal?: string; date?: string; platform?: string; subjectType: number; sourceUrl: string; summary?: string };
  image: { url: string; mediaType: string } | null;
  kindMismatch: { expected: string; actual: string | null; subjectType: number } | null;
  linkedElsewhere: string | null;
  alreadyLinked: boolean;
};

const COVER_SOURCES = new Set(["file", "bangumi", "user"]);
const coverSourceLabel = (t: T, source: string): string => (
  COVER_SOURCES.has(source) ? t(`detail.coverSource.${source}` as MessageKey) : t("detail.coverSource.other")
);

const show = (value: Value | undefined): string => (Array.isArray(value) ? value.join("、") : value === null || value === undefined ? "" : String(value));

function PreviewText({ value, t }: { value: string; t: T }) {
  const text = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    const node = text.current;
    if (!node || expanded) return;
    const observer = new ResizeObserver(() => setClipped(node.scrollHeight > node.clientHeight + 1));
    observer.observe(node);
    return () => observer.disconnect();
  }, [value, expanded]);
  return (
    <>
      <p ref={text} className="match-value-text" data-expanded={expanded}>{value}</p>
      {expanded || clipped ? (
        <button type="button" className="link-button match-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t("match.collapse") : t("match.expand")}
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      ) : null}
    </>
  );
}

function FieldComparison(props: {
  t: T;
  name: string;
  label: string;
  provider: string;
  current: ReactNode;
  incoming: ReactNode;
  status?: FieldPreview["status"];
  stacked?: boolean;
  protected: boolean;
  disabled: boolean;
  keep: boolean;
  onKeep: (keep: boolean) => void;
}) {
  const { t, name, label, keep } = props;
  return (
    <section className="match-field" aria-label={label} data-testid={`match-field-${name}`} data-status={props.status} data-protected={props.protected}>
      <header className="match-field-head">
        <h3>{label}</h3>
        {props.protected ? <span className="chip chip-muted">{t("match.protected")}</span> : null}
        <label className="rp-check">
          <input type="checkbox" data-testid={`match-keep-${name}`} checked={keep} disabled={props.disabled}
            onChange={(event) => props.onKeep(event.target.checked)} />
          {t("match.keepLocal")}
        </label>
      </header>
      <div className="match-values" data-stacked={props.stacked}>
        <div className="match-value" data-selected={keep}>
          <div className="match-source">{t("match.col.current")}{keep ? <Check size={14} /> : null}</div>
          {props.current}
        </div>
        <div className="match-value" data-selected={!keep}>
          <div className="match-source">{props.provider}{keep ? null : <Check size={14} />}</div>
          {props.incoming}
        </div>
      </div>
    </section>
  );
}

/** Why a reference was refused. A badly formed reference comes back from the main process with its reason already in words. */
export function refFailureText(t: T, error: { code: string; message: string; details?: unknown }): string {
  const reason = (error.details as { reason?: string } | undefined)?.reason;
  if (error.code === "NOT_FOUND") return t("match.ref.notFound");
  if (error.code === "VALIDATION_ERROR" && reason) return error.message;
  if (error.code === "CAPABILITY_UNAVAILABLE") return t("match.off");
  if (error.code === "PROVIDER_UNAVAILABLE" || error.code === "RATE_LIMITED") return t("match.offline");
  return t("match.ref.failed", { message: error.message });
}

/**
 * Matching a work with an online entry (A-51, A-62). One box takes a name, an entry number or an entry link: a name is searched, a
 * number gives the entry with that number and the search by that text (a title can be a number), a link or `subject/<number>`
 * names the entry. Before anything is written the dialog shows what would change, field by field and the cover, and the user keeps
 * the local value wherever they want. Nothing is linked or refreshed until "confirm"; closing the dialog writes nothing.
 */
export function MatchDialog(props: {
  t: T;
  detail?: WorkDetail;
  initialKind?: WorkMediaKind;
  providerId?: string;
  onCreated?: (workId: string) => void;
  /** Start straight at the preview of the entry the work is linked to (refresh). */
  refresh?: boolean;
  formatDate?: (value: string | Date) => string;
  onClose: () => void;
  onApplied: (message: string) => void;
  onOpenExternal: (url: string) => void;
  onError: (message: string) => void;
}) {
  const { t, detail } = props;
  const sources = useMetadataSources(true);
  const [selection, setSelection] = useState(props.providerId ?? "");
  const source = selection ? sources.find(item => item.id === selection) : sources[0];
  const providerName = (id: string) => sources.find(item => item.id === id)?.displayName ?? t("match.source");
  const workId = detail?.id;
  const linked = detail?.links.find(item => item.linkState === "linked" && item.providerId === source?.id);
  const [kind, setKind] = useState<WorkMediaKind>(props.initialKind ?? "video");
  const [query, setQuery] = useState(detail?.suggestedQuery ?? detail?.title ?? "");
  const [state, setState] = useState<"idle" | "searching" | "done" | "failed">("idle");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // The entry a number, path or link names, looked up directly; shown above the name search results.
  const [direct, setDirect] = useState<{ state: "looking" | "found" | "failed"; externalId: string; value?: Resolved; error?: string } | null>(null);
  const [searchedName, setSearchedName] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [keepCover, setKeepCover] = useState(false);
  const [busy, setBusy] = useState(false);
  const [candidateId, setCandidateId] = useState<string | undefined>();
  const composing = useRef(false);
  const guard = useAsyncGuard();
  const previewGuard = useAsyncGuard();
  function resetSelection() {
    guard.invalidate();
    previewGuard.invalidate();
    setPreviewing(false);
    setOutcome(null);
    setDirect(null);
    setState("idle");
  }
  const callbacksRef = useRef({ onError: props.onError, onApplied: props.onApplied });
  callbacksRef.current = { onError: props.onError, onApplied: props.onApplied };

  // Candidates kept from an earlier "find missing" run are shown before the user searches.
  useEffect(() => {
    if (!source || !workId || linked || props.refresh) return;
    const mine = guard.next();
    void attempt<{ candidates: Candidate[] }>("metadata.candidates", { workId }).then((result) => {
      if (!guard.isCurrent(mine) || !result.ok) return;
      const open = asArray<Candidate>(result.value.candidates).filter((candidate) => candidate.state === "open" && candidate.providerId === source.id);
      if (open.length) setOutcome({ searchId: "", results: open, failures: [], partial: false, searchedAt: "" });
    });
    return guard.invalidate;
  }, [workId, linked, source, props.refresh, guard]);

  const showPreview = useCallback(async (providerId: string, externalId: string, candidate?: string) => {
    const mine = previewGuard.next();
    setPreviewing(true);
    setCandidateId(candidate);
    const result = await attempt<Preview>("metadata.preview", { workId, kind, providerId, externalId });
    if (!previewGuard.isCurrent(mine)) return;
    setPreviewing(false);
    if (!result.ok) { callbacksRef.current.onError(refFailureText(t, result.error)); return; }
    setPreview(result.value);
    // Fields the user already owns, and ones the source left out, start as kept: the dialog never offers to overwrite them silently.
    setKeep(new Set(result.value.fields.filter((field) => field.keepByDefault).map((field) => field.key)));
    setKeepCover(result.value.cover.protected);
  }, [workId, kind, previewGuard, t]);

  const startedRefresh = useRef(false);
  useEffect(() => {
    if (startedRefresh.current || !props.refresh || !linked) return;
    startedRefresh.current = true;
    void showPreview(linked.providerId, linked.externalId);
  }, [props.refresh, linked, showPreview]);

  /** The entry with this number, looked up directly. A failure here never hides the name search that runs beside it. */
  async function lookupEntry(text: string, externalId: string, mine: number) {
    setDirect({ state: "looking", externalId });
    const result = await attempt<Resolved>("metadata.resolveRef", { ref: text, workId, kind, providerId: source?.id });
    if (!guard.isCurrent(mine)) return;
    setDirect(result.ok ? { state: "found", externalId, value: result.value } : { state: "failed", externalId, error: refFailureText(t, result.error) });
  }

  async function searchByName(text: string, mine: number) {
    setState("searching");
    setFailure(null);
    setSearchedName(text);
    const result = await attempt<Outcome>("metadata.search", {
      workId, query: text, kind: detail?.mediaKind ?? kind, providerIds: source ? [source.id] : undefined, mode: "single", limit: 12,
    });
    if (!guard.isCurrent(mine)) return;
    if (!result.ok) {
      // A failure is not an empty result: the user is told which, and the cached data stays on screen.
      setState("failed");
      setFailure(result.error.code === "CAPABILITY_UNAVAILABLE" ? t("match.off") : result.error.code === "PROVIDER_UNAVAILABLE" || result.error.code === "RATE_LIMITED" ? t("match.offline") : t("match.failed", { message: result.error.message }));
      return;
    }
    setOutcome(result.value);
    setState("done");
  }

  /** The one box: what it holds decides whether to search, look the entry up, or both (see `classifySearchInput`). */
  async function submit() {
    if (composing.current) return;
    if (!source) return;
    const intent = source.namespace === "bangumi:subject" ? classifySearchInput(query)
      : /^https?:/i.test(query.trim()) ? { type: "entry" as const, externalId: query.trim() }
      : /^\d+$/.test(query.trim()) ? { type: "number" as const, externalId: query.trim(), query: query.trim() }
      : { type: "name" as const, query: query.trim() };
    if (intent.type === "empty") return;
    previewGuard.invalidate();
    setPreviewing(false);
    const mine = guard.next();
    setDirect(null);
    if (intent.type === "refused") {
      setSearchedName(null);
      setState("idle");
      setOutcome(null);
      setDirect({ state: "failed", externalId: "", error: t(`match.ref.reason.${intent.reason}` as MessageKey) });
      return;
    }
    if (intent.type === "entry") {
      setSearchedName(null);
      setState("idle");
      setOutcome(null);
      await lookupEntry(query.trim(), intent.externalId, mine);
      return;
    }
    if (intent.type === "number") void lookupEntry(intent.externalId, intent.externalId, mine);
    await searchByName(intent.query, mine);
  }

  async function apply() {
    if (!preview || busy) return;
    setBusy(true);
    if (!workId) {
      const created = await attempt<{ workId: string }>("metadata.createWork", { providerId: preview.providerId, externalId: preview.externalId, kind });
      if (!guard.isAlive()) return;
      setBusy(false);
      if (created.ok) props.onCreated?.(created.value.workId);
      else props.onError(created.error.message);
      return;
    }
    const common = { workId, providerId: preview.providerId, keepFields: [...keep], ...(keepCover ? { keepCover: true } : {}) };
    const result = preview.mode === "refresh"
      ? await attempt("metadata.refresh", common)
      : await attempt("metadata.link", { ...common, externalId: preview.externalId, ...(candidateId ? { candidateId } : {}) });
    if (!guard.isAlive()) return;
    setBusy(false);
    if (!result.ok) { callbacksRef.current.onError(result.error.message); return; }
    if (preview.mode === "refresh" && !asArray(result.value.refreshed).length) {
      callbacksRef.current.onError(t("match.refreshFailed"));
      return;
    }
    callbacksRef.current.onApplied(preview.mode === "refresh" ? t("match.refreshed") : t("match.linkedDone", { title: preview.entry.title ?? preview.externalId }));
  }

  const toggle = (key: string, checked: boolean) => setKeep((current) => { const next = new Set(current); if (checked) next.add(key); else next.delete(key); return next; });

  return (
    <Modal
      testId="work-match"
      className={preview ? "match-dialog" : undefined}
      footer={preview ? (
        <div className="match-actions">
          <button type="button" className="primary-button" data-testid="match-apply" disabled={busy || !sources.some(row => row.id === preview.providerId)} onClick={() => void apply()}>{!detail ? t(preview.linkedElsewhere ? "match.openExisting" : "match.create") : preview.mode === "refresh" ? t("match.refresh") : t("match.confirm")}</button>
          <button type="button" className="secondary-button" data-testid="match-preview-back" disabled={busy} onClick={() => (props.refresh ? props.onClose() : setPreview(null))}>{props.refresh ? t("common.cancel") : t("match.back")}</button>
          {preview.sourceUrl ? <button type="button" className="link-button" onClick={() => props.onOpenExternal(preview.sourceUrl!)}>{t("match.openPage")}<ExternalLink size={12} /></button> : null}
        </div>
      ) : null}
      title={detail ? t("match.dialogTitle", { title: detail.title }) : t("match.create")}
      closeLabel={t("common.close")}
      onClose={props.onClose}
    >
      {preview ? (
        <section className="match-preview" data-testid="match-preview" data-mode={preview.mode}>
          <p><strong>{preview.entry.title ?? preview.externalId}</strong>{preview.entry.titleOriginal && preview.entry.titleOriginal !== preview.entry.title ? <span className="detail-muted"> · {preview.entry.titleOriginal}</span> : null}</p>
          <p className="detail-muted">{t(detail ? "match.preview.intro" : "match.preview.create", { provider: providerName(preview.providerId), kind: t(("shelf.kind." + kind) as MessageKey) })}</p>
          {preview.kindMismatch ? <p role="status" className="match-warn" data-testid="match-kind-mismatch">{t("match.kindMismatch")}</p> : null}
          {preview.linkedElsewhere ? <p role="status" className="match-warn" data-testid="match-elsewhere">{t("match.confirmElsewhere")}</p> : null}
          {preview.replacesLink ? <p role="status" className="match-warn" data-testid="match-replaces">{t("match.replacesLink")}</p> : null}
          {preview.warnings.map((warning) => <p key={warning} className="detail-muted">{warning}</p>)}
          {!detail ? <div className="match-diff" data-testid="match-diff">
            {preview.cover.incoming && <img src={preview.cover.incoming.url} alt="" width={110} />}
            {preview.fields.map(field => <div key={field.key} className="match-field"><strong>{t(("detail.field." + field.key) as MessageKey)}</strong><PreviewText t={t} value={show(field.incoming)} /></div>)}
          </div> : <div className="match-diff" data-testid="match-diff">
            {preview.fields.filter((field) => field.status !== "same").map((field) => {
              const local = show(field.current?.value);
              const incoming = show(field.incoming);
              const fixed = field.protected || field.status === "remote-missing";
              const stacked = field.key === "summary" || [local, incoming].some((text) => text.length > 48 || text.includes("\n"));
              return (
                <FieldComparison
                  key={field.key}
                  t={t}
                  name={field.key}
                  label={t(`detail.field.${field.key}` as MessageKey)}
                  provider={providerName(preview.providerId)}
                  current={local ? <PreviewText value={local} t={t} /> : <span className="detail-muted">{t("detail.fieldEmpty")}</span>}
                  incoming={field.status === "remote-missing" ? <span className="detail-muted">{t("match.remoteMissing")}</span> : <PreviewText value={incoming} t={t} />}
                  stacked={stacked}
                  status={field.status}
                  protected={field.protected}
                  disabled={busy || fixed}
                  keep={fixed || keep.has(field.key)}
                  onKeep={(checked) => toggle(field.key, checked)}
                />
              );
            })}
            <FieldComparison
              t={t}
              name="cover"
              label={t("card.cover")}
              provider={providerName(preview.providerId)}
              current={preview.cover.current ? t("match.cover.current", { source: coverSourceLabel(t, preview.cover.current.source) }) : t("detail.fieldEmpty")}
              incoming={preview.cover.incoming ? <img className="match-cover" src={preview.cover.incoming.url} alt={t("card.cover")} width={64} /> : <span className="detail-muted">{t("match.remoteMissing")}</span>}
              protected={preview.cover.protected}
              disabled={busy || preview.cover.protected || !preview.cover.willReplace}
              keep={preview.cover.protected || keepCover || !preview.cover.willReplace}
              onKeep={setKeepCover}
            />
          </div>}
          {preview.fields.every((field) => field.status === "same") ? <p className="detail-muted" data-testid="match-nochange">{t("match.nochange")}</p> : null}
        </section>
      ) : (
        <section data-testid="match-choose">
          {previewing ? <p role="status" data-testid="match-previewing">{t("match.previewing")}</p> : null}
          <form className="match-search" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <label className="search-box">
              <Search size={14} />
              <input data-testid="match-query" value={query} placeholder={t("match.input.placeholder")} aria-label={t("match.input.label")} onChange={(event) => setQuery(event.target.value)} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} />
            </label>
            {!detail && <select value={kind} aria-label={t("match.kind")} onChange={event => { resetSelection(); setKind(event.target.value as WorkMediaKind); }}>
              {(["video", "comic", "novel"] as const).map(value => <option key={value} value={value}>{t(('shelf.kind.' + value) as MessageKey)}</option>)}
            </select>}
            {sources.length > 1 && <select data-testid="match-source" aria-label={t("match.source")} value={source?.id} onChange={event => {
              resetSelection();
              setSelection(event.target.value);
            }}>
              {sources.map(item => <option key={item.id} value={item.id}>{item.displayName}</option>)}
            </select>}
            <button type="submit" className="primary-button" data-testid="match-search" disabled={!source || state === "searching" || direct?.state === "looking" || !query.trim()}>{t("match.search")}</button>
          </form>
          <p className="detail-muted" data-testid="match-input-hint">{source?.displayName} · {t("match.input.hint")}</p>

          {direct?.state === "failed" ? <p role="alert" className="shelf-error" data-testid="match-direct-error">{direct.error}</p> : null}
          {direct?.state === "looking" ? <p role="status" data-testid="match-direct-looking">{t("match.searching")}</p> : null}
          {direct?.state === "found" && direct.value ? (
            <div className="match-row" data-testid="match-direct">
              <span className="match-thumb" aria-hidden="true">{direct.value.image ? <img src={direct.value.image.url} alt="" /> : null}</span>
              <span className="match-text">
                <span className="chip chip-muted" data-testid="match-direct-tag">{t("match.direct.tag", { id: direct.value.externalId })}</span>
                <strong>{direct.value.entry.title}</strong>
                {direct.value.entry.titleOriginal && direct.value.entry.titleOriginal !== direct.value.entry.title ? <span className="detail-muted"> · {direct.value.entry.titleOriginal}</span> : null}
                <span className="detail-muted">{[direct.value.entry.date, direct.value.entry.platform, providerName(direct.value.providerId)].filter(Boolean).join(" · ")}</span>
                {direct.value.kindMismatch ? <span className="match-warn" data-testid="match-direct-mismatch">{t("match.kindMismatch")}</span> : null}
                {direct.value.alreadyLinked ? <span className="chip chip-muted">{t("match.alreadyLinked")}</span> : null}
                {direct.value.linkedElsewhere ? <span className="chip chip-muted">{t("match.linkedElsewhere")}</span> : null}
              </span>
              <span className="match-buttons">
                <button type="button" className="primary-button" data-testid="match-direct-choose" disabled={previewing} onClick={() => void showPreview(direct.value!.providerId, direct.value!.externalId)}>{t("match.preview.show")}</button>
                {direct.value.entry.sourceUrl ? <button type="button" className="link-button" onClick={() => props.onOpenExternal(direct.value!.entry.sourceUrl)}>{t("match.openPage")}<ExternalLink size={12} /></button> : null}
              </span>
            </div>
          ) : null}

          {state === "searching" ? <p role="status" data-testid="match-searching">{t("match.searching")}</p> : null}
          {state === "failed" && failure ? <p role="alert" className="shelf-error" data-testid="match-failed">{failure}{linked ? ` ${t("match.cachedKept")}` : ""}</p> : null}
          {outcome && outcome.failures.length ? <p role="status" className="detail-muted" data-testid="match-partial">{t("match.partial", { sources: outcome.failures.map((item) => `${providerName(item.providerId)}（${item.message}）`).join("、") })}</p> : null}
          {outcome && outcome.results.length === 0 && state === "done" && outcome.failures.length === 0 ? <p data-testid="match-empty">{t("match.empty")}</p> : null}
          {direct && searchedName !== null && outcome && outcome.results.length ? <h4 className="match-by-name" data-testid="match-by-name">{t("match.byName", { query: searchedName })}</h4> : null}
          {outcome && outcome.results.length ? (
            <ul className="match-results" data-testid="match-results">
              {outcome.results.map((candidate) => (
                <li key={`${candidate.providerId}:${candidate.externalId}`} className="match-row" data-testid={`match-candidate-${candidate.externalId}`}>
                  <span className="match-thumb" aria-hidden="true">{candidate.image ? <img src={candidate.image.url} alt="" loading="lazy" /> : null}</span>
                  <span className="match-text">
                    <strong>{candidate.title}</strong>
                    {candidate.titleOriginal && candidate.titleOriginal !== candidate.title ? <span className="detail-muted"> · {candidate.titleOriginal}</span> : null}
                    <span className="detail-muted">{[candidate.date, candidate.platform, providerName(candidate.providerId)].filter(Boolean).join(" · ")}</span>
                    {candidate.summary ? <span className="match-summary">{candidate.summary}</span> : null}
                    {candidate.linkedElsewhere ? <span className="chip chip-muted">{t("match.linkedElsewhere")}</span> : null}
                  </span>
                  <span className="match-buttons">
                    <button type="button" className="primary-button" data-testid={`match-choose-${candidate.externalId}`} disabled={previewing} onClick={() => void showPreview(candidate.providerId, candidate.externalId, candidate.id || undefined)}>{t("match.choose")}</button>
                    {candidate.sourceUrl ? <button type="button" className="link-button" onClick={() => props.onOpenExternal(candidate.sourceUrl)}>{t("match.openPage")}<ExternalLink size={12} /></button> : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      )}
    </Modal>
  );
}

/**
 * The dialog for a work that is not on screen: the reader's "match" button and the import notice open it from anywhere. It loads the
 * work's own record first, and shows nothing until that has arrived.
 */
export function MatchHost(props: {
  t: T;
  workId: string;
  formatDate?: (value: string | Date) => string;
  onClose: () => void;
  onApplied: (message: string) => void;
  onOpenExternal: (url: string) => void;
  onError: (message: string) => void;
}) {
  const [detail, setDetail] = useState<WorkDetail | null>(null);
  const guard = useAsyncGuard();
  const callbacksRef = useRef({ onClose: props.onClose, onError: props.onError });
  callbacksRef.current = { onClose: props.onClose, onError: props.onError };
  useEffect(() => {
    const token = guard.next();
    void attempt<WorkDetail>("works.get", { workId: props.workId }).then((result) => {
      if (!guard.isCurrent(token)) return;
      if (result.ok) setDetail(result.value);
      else { callbacksRef.current.onError(result.error.message); callbacksRef.current.onClose(); }
    });
  }, [props.workId, guard]);
  if (!detail) return null;
  return <MatchDialog t={props.t} detail={detail} formatDate={props.formatDate} onClose={props.onClose} onApplied={props.onApplied} onOpenExternal={props.onOpenExternal} onError={props.onError} />;
}
