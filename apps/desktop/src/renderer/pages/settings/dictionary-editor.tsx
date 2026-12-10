import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Ban, Check, Pencil, Trash2 } from "lucide-react";
import {
  DICTIONARY_CATEGORIES,
  type DictionaryAliasKind,
  type DictionaryCategory,
  type DictionarySuggestionItem,
} from "@manga/contracts";
import type { MessageKey, Translator } from "@manga/i18n";
import { useAsyncGuard } from "../../hooks/use-async-guard.ts";
import { asArray, attempt } from "../../lib/api.ts";
import { isImeEvent } from "../../lib/ime.ts";
import { WorkPicker } from "../../components/work-picker.tsx";
import { SettingsEmpty } from "./rows.tsx";

type T = Translator["t"];

export type DictionaryTerm = {
  id: string;
  scope: "global" | "work";
  workId: string | null;
  term: string;
  heard: string | null;
  source: string;
  auto: boolean;
  category?: DictionaryCategory | null;
  disabled?: boolean;
  blocked?: string[];
  aliases?: Array<{ alias: string; kind: DictionaryAliasKind }>;
};

/** `metadata:bangumi:character:123` -> "character"; a hand-written term uses its explicit category if set. */
export function sourceCategory(source: string): string | null {
  const parts = source.split(":");
  return parts[0] === "metadata" && parts[2] ? parts[2] : null;
}

function effectiveCategory(item: DictionaryTerm): DictionaryCategory | null {
  if (item.category) return item.category;
  const src = sourceCategory(item.source);
  if (src === "character" || src === "actor" || src === "work" || src === "term" || src === "other") return src;
  if (src === "person") return "other";
  return null;
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function categoryLabel(t: T, category: DictionaryCategory): string {
  return t(`voice.dictionary.category.${category}` as MessageKey);
}

/**
 * The voice dictionary (A-66, X1, H1): global and per-work terms, aliases, categories, search & category filters,
 * disabled toggle, blocked forms, batch import, Bangumi detail enrichment with cancellation, and learned suggestions.
 */
export function DictionaryEditor(props: {
  t: T;
  initialWorkId?: string | null;
  onChanged?: () => void;
  onWork?: (workId: string | null) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const { t } = props;
  const [scope, setScope] = useState<"global" | "work">(props.initialWorkId ? "work" : "global");
  const [workId, setWorkId] = useState<string | null>(props.initialWorkId ?? null);
  const [terms, setTerms] = useState<DictionaryTerm[] | null>(null);
  const [suggestions, setSuggestions] = useState<DictionarySuggestionItem[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"all" | DictionaryCategory>("all");
  const composingRef = useRef(false);
  const [draft, setDraft] = useState<{ term: string; heard: string; category: string; aliases: string; blocked: string }>({
    term: "",
    heard: "",
    category: "",
    aliases: "",
    blocked: "",
  });
  const [editing, setEditing] = useState<{
    id: string;
    term: string;
    heard: string;
    category: string;
    aliases: string;
    blocked: string;
    hadExtra: boolean;
  } | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchText, setBatchText] = useState("");
  const [batchCategory, setBatchCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [enriching, setEnriching] = useState<{ done: number; total: number } | null>(null);
  const [removed, setRemoved] = useState<Array<{ workId: string; title: string; terms: number }>>([]);
  const ready = scope === "global" || Boolean(workId);
  const { onWork } = props;
  const termsGuard = useAsyncGuard();
  const suggestionsGuard = useAsyncGuard();
  const removedGuard = useAsyncGuard();
  const callbacksRef = useRef({ onChanged: props.onChanged, onError: props.onError, onNotice: props.onNotice });
  callbacksRef.current = { onChanged: props.onChanged, onError: props.onError, onNotice: props.onNotice };

  useEffect(() => {
    onWork?.(scope === "work" ? workId : null);
  }, [scope, workId, onWork]);

  useEffect(() => {
    if (scope !== "work") return;
    const token = removedGuard.next();
    void attempt<{ works: Array<{ workId: string; title: string; terms: number }> }>("dictionary.removedWorks", {}).then((result) => {
      if (removedGuard.isCurrent(token) && result.ok) setRemoved(asArray(result.value.works));
    });
  }, [scope, terms?.length, removedGuard]);

  const loadSuggestions = useCallback(async () => {
    const token = suggestionsGuard.next();
    const result = await attempt<{ suggestions?: DictionarySuggestionItem[]; items?: DictionarySuggestionItem[] } | DictionarySuggestionItem[]>(
      "dictionary.suggestions.list",
      scope === "work" && workId ? { workId, status: "pending" } : { status: "pending" },
    );
    if (!suggestionsGuard.isCurrent(token)) return;
    if (result.ok) {
      const list = Array.isArray(result.value) ? result.value : (result.value.suggestions ?? result.value.items);
      setSuggestions(asArray<DictionarySuggestionItem>(list));
    }
  }, [scope, workId, suggestionsGuard]);

  const load = useCallback(async () => {
    if (!ready) {
      termsGuard.invalidate();
      suggestionsGuard.invalidate();
      setTerms([]);
      setSuggestions([]);
      return;
    }
    const token = termsGuard.next();
    const result = await attempt<{ terms: DictionaryTerm[] }>("dictionary.list", scope === "global" ? { scope } : { scope, workId: workId! });
    if (!termsGuard.isCurrent(token)) return;
    if (result.ok) setTerms(asArray<DictionaryTerm>(result.value.terms));
    else callbacksRef.current.onError(result.error.message);
    void loadSuggestions();
  }, [scope, workId, ready, loadSuggestions, termsGuard, suggestionsGuard]);

  useEffect(() => {
    setTerms(null);
    setSearchQuery("");
    setCategoryFilter("all");
    void load();
  }, [load]);

  // Listen for Bangumi enrichment progress or suggestion updates.
  useEffect(() => {
    const off = window.manga?.onNotice?.((notice) => {
      if (notice.topic === "dictionary.importProgress") {
        const targetWork = typeof notice.payload.workId === "string" ? notice.payload.workId : null;
        if (!targetWork || targetWork === workId) {
          const done = Number(notice.payload.done ?? notice.payload.completed ?? 0);
          const total = Number(notice.payload.total ?? 0);
          setEnriching(total > 0 && done < total ? { done, total } : null);
        }
      }
      if (notice.topic === "dictionary.changed") {
        void load();
      }
    });
    return () => { off?.(); };
  }, [load, workId]);

  const filteredTerms = useMemo(() => {
    if (!terms) return null;
    const needle = searchQuery.trim().toLowerCase();
    return terms.filter((item) => {
      if (categoryFilter !== "all" && effectiveCategory(item) !== categoryFilter) return false;
      if (!needle) return true;
      const aliasText = asArray<{ alias: string }>(item.aliases).map((entry) => entry.alias).join(" ");
      const blockedText = asArray<string>(item.blocked).join(" ");
      return `${item.term} ${item.heard ?? ""} ${aliasText} ${blockedText}`.toLowerCase().includes(needle);
    });
  }, [terms, searchQuery, categoryFilter]);

  async function run(commandId: string, input: Record<string, unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    try {
      const result = await attempt(commandId, input);
      if (!termsGuard.isAlive()) return false;
      if (!result.ok) {
        callbacksRef.current.onError(result.error.message);
        return false;
      }
      await load();
      callbacksRef.current.onChanged?.();
      return true;
    } finally {
      if (termsGuard.isAlive()) setBusy(false);
    }
  }

  async function add() {
    const term = draft.term.trim();
    if (!term || !ready) return;
    const aliases = parseCommaList(draft.aliases).map((alias) => ({ alias, kind: "alias" as const }));
    const blocked = parseCommaList(draft.blocked);
    const input: Record<string, unknown> = {
      scope,
      ...(scope === "work" ? { workId } : {}),
      term,
      ...(draft.heard.trim() ? { heard: draft.heard.trim() } : {}),
      ...(draft.category ? { category: draft.category } : {}),
      ...(aliases.length > 0 ? { aliases } : {}),
      ...(blocked.length > 0 ? { blocked } : {}),
    };
    const done = await run("dictionary.add", input);
    if (done) setDraft({ term: "", heard: "", category: "", aliases: "", blocked: "" });
  }

  async function importFromSource(options?: { enrichDetails?: boolean; refresh?: boolean }) {
    if (!workId) return;
    setBusy(true);
    if (options?.enrichDetails) setEnriching({ done: 0, total: 1 });
    const input: Record<string, unknown> = {
      workId,
      ...(options?.enrichDetails ? { enrichDetails: true } : {}),
      ...(options?.refresh ? { refresh: true } : {}),
    };
    const result = await attempt<{ added: number; removed: number; kept: number; manualWins: number }>("dictionary.importMetadata", input);
    setBusy(false);
    setEnriching(null);
    if (!result.ok) {
      props.onError(result.error.code === "VALIDATION_ERROR" ? t("voice.dictionary.importUnlinked") : result.error.message);
      return;
    }
    props.onNotice(t("voice.dictionary.importDone", result.value));
    await load();
    props.onChanged?.();
  }

  async function cancelEnrich() {
    if (!workId) return;
    await attempt("dictionary.cancelImportMetadata", { workId });
    setEnriching(null);
  }

  async function submitBatch() {
    const text = batchText.trim();
    if (!text || !ready) return;
    setBusy(true);
    const result = await attempt<{ added?: number; skipped?: number }>("dictionary.importBatch", {
      scope,
      ...(scope === "work" && workId ? { workId } : {}),
      text,
      ...(batchCategory ? { category: batchCategory } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      props.onError(result.error.message);
      return;
    }
    const added = Number(result.value.added ?? 0);
    const skipped = Number(result.value.skipped ?? 0);
    props.onNotice(t("voice.dictionary.batchDone", { added, skipped }));
    setBatchText("");
    setBatchOpen(false);
    await load();
    props.onChanged?.();
  }

  async function saveEdit() {
    if (!editing || !editing.term.trim()) return;
    const aliases = parseCommaList(editing.aliases).map((alias) => ({ alias, kind: "alias" as const }));
    const blocked = parseCommaList(editing.blocked);
    const includeExtra = editing.hadExtra || Boolean(editing.category) || aliases.length > 0 || blocked.length > 0;
    const input: Record<string, unknown> = {
      termId: editing.id,
      term: editing.term.trim(),
      heard: editing.heard.trim() || null,
      ...(includeExtra
        ? {
          ...(editing.category ? { category: editing.category } : {}),
          aliases,
          blocked,
        }
        : {}),
    };
    const done = await run("dictionary.update", input);
    if (done) setEditing(null);
  }

  async function decideSuggestion(suggestionId: string, action: "accept" | "ignore") {
    if (busy) return;
    setBusy(true);
    try {
      const result = await attempt("dictionary.suggestions.decide", { suggestionId, action });
      if (!termsGuard.isAlive()) return;
      if (!result.ok) {
        callbacksRef.current.onError(result.error.message);
        return;
      }
      await load();
      callbacksRef.current.onChanged?.();
    } finally {
      if (termsGuard.isAlive()) setBusy(false);
    }
  }

  const filterActive = searchQuery.trim() !== "" || categoryFilter !== "all";

  return (
    <div className="dictionary-editor" data-testid="dictionary-editor">
      <div className="svoice-dict-bar">
        <div className="svoice-dict-scope">
          <div className="svoice-segmented" role="group" aria-label={t("voice.dictionary")}>
            <button type="button" className="settings-pill" aria-pressed={scope === "global"} data-testid="dictionary-scope-global" onClick={() => setScope("global")}>{t("voice.dictionary.global")}</button>
            <button type="button" className="settings-pill" aria-pressed={scope === "work"} data-testid="dictionary-scope-work" onClick={() => setScope("work")}>{t("voice.dictionary.work")}</button>
          </div>
          {scope === "work" ? <WorkPicker t={t} value={workId} onChange={setWorkId} label={t("voice.dictionary.pickWork")} placeholder={t("voice.dictionary.pickWork")} testId="dictionary-work" /> : null}
          {scope === "work" && removed.length ? (
            <select aria-label={t("voice.dictionary.removedWorks")} data-testid="dictionary-removed" value={removed.some((item) => item.workId === workId) ? workId ?? "" : ""} onChange={(event) => setWorkId(event.target.value || null)}>
              <option value="">{t("voice.dictionary.removedWorks")}</option>
              {removed.map((item) => <option key={item.workId} value={item.workId}>{t("voice.dictionary.removedOption", { title: item.title, count: item.terms })}</option>)}
            </select>
          ) : null}
        </div>
        {ready ? (
          <div className="svoice-dict-tools">
            <button type="button" className="secondary-button btn-sm" data-testid="dictionary-batch-toggle" aria-expanded={batchOpen} onClick={() => setBatchOpen((open) => !open)}>{t("voice.dictionary.batchToggle")}</button>
            {scope === "work" ? (
              <>
                <button type="button" className="secondary-button btn-sm" data-testid="dictionary-import" title={t("voice.dictionary.importHint")} disabled={busy} onClick={() => void importFromSource()}>{t("voice.dictionary.import")}</button>
                <button type="button" className="secondary-button btn-sm" data-testid="dictionary-import-enrich" disabled={busy} onClick={() => void importFromSource({ enrichDetails: true })}>{t("voice.dictionary.enrich")}</button>
                <button type="button" className="secondary-button btn-sm" data-testid="dictionary-import-refresh" disabled={busy} onClick={() => void importFromSource({ enrichDetails: true, refresh: true })}>{t("voice.dictionary.refresh")}</button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      {suggestions.length > 0 ? (
        <div className="settings-callout settings-callout-info svoice-suggestions" data-testid="dictionary-suggestions">
          <div className="svoice-suggestions-head">
            <strong>{t("voice.dictionary.suggestionsTitle")}</strong>
            <span className="chip chip-accent">{suggestions.length}</span>
          </div>
          <ul className="svoice-suggestions-list">
            {suggestions.map((item) => (
              <li key={item.id} className="svoice-suggestions-row" data-testid={`dictionary-suggestion-${item.id}`}>
                <span>{t("voice.dictionary.suggestionRow", { heard: item.heard, term: item.term })}</span>
                <span className="msettings-actions">
                  <button type="button" className="secondary-button btn-sm" data-testid={`dictionary-suggestion-accept-${item.id}`} disabled={busy} onClick={() => void decideSuggestion(item.id, "accept")}>{t("voice.dictionary.suggestionAccept")}</button>
                  <button type="button" className="ghost-button btn-sm" data-testid={`dictionary-suggestion-ignore-${item.id}`} disabled={busy} onClick={() => void decideSuggestion(item.id, "ignore")}>{t("voice.dictionary.suggestionIgnore")}</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {!ready ? <SettingsEmpty text={t("voice.dictionary.noWork")} testId="dictionary-no-work" /> : (
        <>
          <form className="svoice-dict-form" onSubmit={(event) => { event.preventDefault(); void add(); }}>
            <div className="svoice-dict-form-primary">
              <input type="text" data-testid="dictionary-term" aria-label={t("voice.dictionary.term")} placeholder={t("voice.dictionary.term")} maxLength={128} value={draft.term} onChange={(event) => setDraft({ ...draft, term: event.target.value })} />
              <input type="text" data-testid="dictionary-heard" aria-label={t("voice.dictionary.heard")} placeholder={t("voice.dictionary.heard")} maxLength={128} value={draft.heard} onChange={(event) => setDraft({ ...draft, heard: event.target.value })} />
              <button type="submit" className="primary-button btn-sm" data-testid="dictionary-add" disabled={busy || !draft.term.trim()}>{t("voice.dictionary.add")}</button>
            </div>
            <div className="svoice-dict-form-extra">
              <select aria-label={t("voice.dictionary.category")} data-testid="dictionary-category" value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value })}>
                <option value="">{t("voice.dictionary.category.none")}</option>
                {DICTIONARY_CATEGORIES.map((cat) => <option key={cat} value={cat}>{categoryLabel(t, cat)}</option>)}
              </select>
              <input type="text" data-testid="dictionary-aliases" aria-label={t("voice.dictionary.aliases")} placeholder={t("voice.dictionary.aliases")} value={draft.aliases} onChange={(event) => setDraft({ ...draft, aliases: event.target.value })} />
              <input type="text" data-testid="dictionary-blocked" aria-label={t("voice.dictionary.blocked")} placeholder={t("voice.dictionary.blocked")} value={draft.blocked} onChange={(event) => setDraft({ ...draft, blocked: event.target.value })} />
            </div>
          </form>

          {enriching ? (
            <div className="settings-callout settings-callout-info" role="status" data-testid="dictionary-import-progress">
              <span>{t("voice.dictionary.importProgress", { done: enriching.done, total: enriching.total })}</span>
              <button type="button" className="secondary-button btn-sm" data-testid="dictionary-import-cancel" onClick={() => void cancelEnrich()}>{t("voice.dictionary.cancelImport")}</button>
            </div>
          ) : null}

          {batchOpen ? (
            <div className="svoice-dict-batch" data-testid="dictionary-batch">
              <p className="detail-muted">{t("voice.dictionary.batchHint")}</p>
              <textarea
                data-testid="dictionary-batch-text"
                aria-label={t("voice.dictionary.batchToggle")}
                placeholder={t("voice.dictionary.batchPlaceholder")}
                value={batchText}
                onChange={(event) => setBatchText(event.target.value)}
              />
              <div className="msettings-actions">
                <select aria-label={t("voice.dictionary.category")} data-testid="dictionary-batch-category" value={batchCategory} onChange={(event) => setBatchCategory(event.target.value)}>
                  <option value="">{t("voice.dictionary.category.none")}</option>
                  {DICTIONARY_CATEGORIES.map((cat) => <option key={cat} value={cat}>{categoryLabel(t, cat)}</option>)}
                </select>
                <button type="button" className="primary-button btn-sm" data-testid="dictionary-batch-submit" disabled={busy || !batchText.trim()} onClick={() => void submitBatch()}>{t("voice.dictionary.batchSubmit")}</button>
                <button type="button" className="secondary-button btn-sm" onClick={() => setBatchOpen(false)}>{t("voice.dictionary.cancel")}</button>
              </div>
            </div>
          ) : null}

          {terms !== null && terms.length > 0 ? (
            <div className="settings-toolbar" data-testid="dictionary-toolbar">
              <input
                type="search"
                className="settings-toolbar-search"
                data-testid="dictionary-search"
                aria-label={t("voice.dictionary.search")}
                placeholder={t("voice.dictionary.search")}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={() => { composingRef.current = false; }}
                onKeyDown={(event) => {
                  if (isImeEvent(event, composingRef.current)) return;
                  if (event.key === "Escape" && searchQuery) {
                    event.preventDefault();
                    event.stopPropagation();
                    setSearchQuery("");
                  }
                }}
              />
              <div className="settings-toolbar-pills" role="group" aria-label={t("voice.dictionary.category")}>
                <button
                  type="button"
                  className="settings-pill"
                  data-testid="dictionary-filter-all"
                  aria-pressed={categoryFilter === "all"}
                  onClick={() => setCategoryFilter("all")}
                >
                  {t("voice.dictionary.filterAll")}
                </button>
                {DICTIONARY_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className="settings-pill"
                    data-testid={`dictionary-filter-${cat}`}
                    aria-pressed={categoryFilter === cat}
                    onClick={() => setCategoryFilter(cat)}
                  >
                    {categoryLabel(t, cat)}
                  </button>
                ))}
              </div>
              <span className="settings-toolbar-count" data-testid="dictionary-count">
                {filterActive
                  ? t("voice.dictionary.filteredCount", { shown: filteredTerms?.length ?? 0, total: terms.length })
                  : t("voice.dictionary.count", { count: terms.length })}
              </span>
            </div>
          ) : null}

          {terms === null ? null : terms.length === 0 ? (
            <SettingsEmpty text={t("voice.dictionary.empty")} testId="dictionary-empty" />
          ) : filteredTerms && filteredTerms.length === 0 ? (
            <div className="svoice-filter-empty" role="status" data-testid="dictionary-filter-empty">
              <span>{t("voice.dictionary.filterEmpty")}</span>
              <button
                type="button"
                className="ghost-button btn-sm"
                data-testid="dictionary-filter-clear"
                onClick={() => { setSearchQuery(""); setCategoryFilter("all"); }}
              >
                {t("voice.dictionary.clearFilter")}
              </button>
            </div>
          ) : (
            <ul className="svoice-dict-list" data-testid="dictionary-list">
              {(filteredTerms ?? []).map((item) => {
                const srcCategory = sourceCategory(item.source);
                const open = editing?.id === item.id;
                const aliasList = asArray<{ alias: string; kind: DictionaryAliasKind }>(item.aliases).map((entry) => entry.alias);
                const blockedList = asArray<string>(item.blocked);
                const isDisabled = item.disabled === true;
                return (
                  <li
                    key={item.id}
                    className="svoice-dict-row"
                    data-testid={`dictionary-term-${item.id}`}
                    data-auto={item.auto ? "true" : "false"}
                    data-disabled={isDisabled ? "true" : "false"}
                  >
                    {open ? (
                      <form className="svoice-dict-edit" onSubmit={(event) => { event.preventDefault(); void saveEdit(); }}>
                        <input type="text" data-testid="dictionary-edit-term" aria-label={t("voice.dictionary.term")} maxLength={128} value={editing.term} onChange={(event) => setEditing({ ...editing, term: event.target.value })} />
                        <input type="text" data-testid="dictionary-edit-heard" aria-label={t("voice.dictionary.heard")} maxLength={128} value={editing.heard} onChange={(event) => setEditing({ ...editing, heard: event.target.value })} />
                        <select aria-label={t("voice.dictionary.category")} data-testid="dictionary-edit-category" value={editing.category} onChange={(event) => setEditing({ ...editing, category: event.target.value })}>
                          <option value="">{t("voice.dictionary.category.none")}</option>
                          {DICTIONARY_CATEGORIES.map((cat) => <option key={cat} value={cat}>{categoryLabel(t, cat)}</option>)}
                        </select>
                        <input type="text" data-testid="dictionary-edit-aliases" aria-label={t("voice.dictionary.aliases")} placeholder={t("voice.dictionary.aliases")} value={editing.aliases} onChange={(event) => setEditing({ ...editing, aliases: event.target.value })} />
                        <input type="text" data-testid="dictionary-edit-blocked" aria-label={t("voice.dictionary.blocked")} placeholder={t("voice.dictionary.blocked")} value={editing.blocked} onChange={(event) => setEditing({ ...editing, blocked: event.target.value })} />
                        <div className="svoice-dict-edit-actions">
                          <button type="submit" className="primary-button btn-sm" data-testid="dictionary-edit-save" disabled={busy || !editing.term.trim()}>{t("voice.dictionary.save")}</button>
                          <button type="button" className="secondary-button btn-sm" onClick={() => setEditing(null)}>{t("voice.dictionary.cancel")}</button>
                          {item.auto ? <span className="detail-muted">{t("voice.dictionary.editedManual")}</span> : null}
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="svoice-dict-row-main">
                          <strong>{item.term}</strong>
                          {item.heard ? <span className="detail-muted">{`← ${item.heard}`}</span> : null}
                          {aliasList.length > 0 ? <span className="detail-muted" data-testid={`dictionary-aliases-${item.id}`}>{`· ${aliasList.join(", ")}`}</span> : null}
                        </div>
                        <div className="svoice-dict-row-badges">
                          {blockedList.length > 0 ? <span className="chip chip-warn" data-testid={`dictionary-blocked-${item.id}`}>{t("voice.dictionary.blockedBadge", { list: blockedList.join(", ") })}</span> : null}
                          {item.category && !srcCategory ? <span className="chip chip-neutral">{categoryLabel(t, item.category)}</span> : null}
                          {isDisabled ? <span className="chip chip-neutral" data-testid={`dictionary-disabled-${item.id}`}>{t("voice.dictionary.disabledBadge")}</span> : null}
                          <span className={`chip ${item.auto ? "chip-accent" : "chip-neutral"}`} data-testid={`dictionary-source-${item.id}`}>
                            {item.auto ? `${t("voice.dictionary.auto")}${srcCategory ? ` · ${t(`voice.dictionary.source.${srcCategory}` as "voice.dictionary.source.work")}` : ""}` : t("voice.dictionary.manual")}
                          </span>
                        </div>
                        <span className="dictionary-actions">
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={isDisabled ? t("voice.dictionary.enable") : t("voice.dictionary.disable")}
                            title={isDisabled ? t("voice.dictionary.enable") : t("voice.dictionary.disable")}
                            data-testid={`dictionary-toggle-${item.id}`}
                            disabled={busy}
                            onClick={() => void run("dictionary.update", { termId: item.id, disabled: !isDisabled })}
                          >
                            {isDisabled ? <Check size={15} /> : <Ban size={15} />}
                          </button>
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={t("voice.dictionary.edit")}
                            title={t("voice.dictionary.edit")}
                            data-testid={`dictionary-edit-${item.id}`}
                            onClick={() => setEditing({
                              id: item.id,
                              term: item.term,
                              heard: item.heard ?? "",
                              category: item.category ?? "",
                              aliases: aliasList.join(", "),
                              blocked: blockedList.join(", "),
                              hadExtra: Boolean(item.category) || aliasList.length > 0 || blockedList.length > 0,
                            })}
                          >
                            <Pencil size={15} />
                          </button>
                          <button type="button" className="icon-button svoice-danger-icon" aria-label={t("voice.dictionary.remove")} title={t("voice.dictionary.remove")} data-testid={`dictionary-remove-${item.id}`} disabled={busy} onClick={() => void run("dictionary.remove", { termId: item.id })}><Trash2 size={15} /></button>
                        </span>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
