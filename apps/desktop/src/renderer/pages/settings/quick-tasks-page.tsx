import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Copy, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import type { MessageKey, Translator } from "@manga/i18n";
import { QUICK_NAME_MAX, QUICK_PAGES, QUICK_PLACEHOLDERS, QUICK_TEMPLATE_MAX, unknownPlaceholders, type QuickPage, type QuickTask } from "@manga/contracts/quick-tasks";
import "../../styles-settings-agent.css";
import { useAsyncGuard } from "../../hooks/use-async-guard.ts";
import { asArray, attempt } from "../../lib/api.ts";
import { Modal } from "../../components/modal.tsx";
import { SettingsPage, SettingsSection } from "./rows.tsx";

type T = Translator["t"];
type Draft = { id?: string; name: string; template: string; pages: QuickPage[]; includeFrame: boolean; sendMode: "send" | "fill"; enabled: boolean };

const blank = (): Draft => ({ name: "", template: "", pages: ["library", "work", "novel", "comic", "video", "chat"], includeFrame: false, sendMode: "send", enabled: true });
const draftOf = (task: QuickTask): Draft => ({ id: task.id, name: task.name, template: task.template, pages: [...task.pages], includeFrame: task.includeFrame, sendMode: task.sendMode, enabled: task.enabled });

const SLOT_DESC_KEYS: readonly MessageKey[] = [
  "quick.slotDesc.work",
  "quick.slotDesc.author",
  "quick.slotDesc.position",
  "quick.slotDesc.selection",
  "quick.slotDesc.subtitles",
  "quick.slotDesc.input",
];

/** Why a draft cannot be saved yet, in words; null when it can. */
export function draftProblem(t: T, draft: Draft): string | null {
  if (!draft.name.trim()) return t("quick.errName");
  if (!draft.template.trim()) return t("quick.errTemplate");
  const unknown = unknownPlaceholders(draft.template);
  if (unknown.length) return t("quick.errUnknown", { names: unknown.join("、") });
  if (!draft.pages.length) return t("quick.errPages");
  return null;
}

/** Highlights recognized `{placeholder}` tokens inside the template preview. */
function TemplatePreview(props: { template: string }) {
  const parts = props.template.split(/(\{[^}]+\})/g);
  return (
    <span className="detail-muted quick-task-template">
      {parts.map((part, index) => {
        if (part.startsWith("{") && part.endsWith("}")) {
          const inner = part.slice(1, -1);
          if ((QUICK_PLACEHOLDERS as readonly string[]).includes(inner)) {
            return <span key={index} className="quick-slot-token">{part}</span>;
          }
        }
        return <span key={index}>{part}</span>;
      })}
    </span>
  );
}

function Editor(props: { t: T; draft: Draft; onChange: (draft: Draft) => void; onSave: () => void; onClose: () => void; saving: boolean }) {
  const { t, draft } = props;
  const area = useRef<HTMLTextAreaElement>(null);
  const [touched, setTouched] = useState(Boolean(draft.id));
  const problem = draftProblem(t, draft);

  const edit = (next: Draft) => {
    setTouched(true);
    props.onChange(next);
  };

  function insert(name: string) {
    const element = area.current;
    const slot = `{${name}}`;
    setTouched(true);
    if (!element) { props.onChange({ ...draft, template: draft.template + slot }); return; }
    const start = element.selectionStart ?? draft.template.length;
    const end = element.selectionEnd ?? start;
    const next = draft.template.slice(0, start) + slot + draft.template.slice(end);
    props.onChange({ ...draft, template: next });
    window.requestAnimationFrame(() => { element.focus(); element.setSelectionRange(start + slot.length, start + slot.length); });
  }

  const allPagesSelected = QUICK_PAGES.every((page) => draft.pages.includes(page));

  return (
    <Modal testId="quick-editor" title={draft.id ? t("quick.edit") : t("quick.new")} closeLabel={t("common.close")} onClose={props.onClose}
      footer={
        <>
          <button type="button" className="secondary-button" onClick={props.onClose}>{t("common.cancel")}</button>
          <button type="button" className="primary-button" data-testid="quick-save" disabled={Boolean(problem) || props.saving} onClick={props.onSave}>{t("common.save")}</button>
        </>
      }
    >
      <form className="quick-form" onSubmit={(event) => { event.preventDefault(); setTouched(true); if (!problem) props.onSave(); }}>
        <label className="quick-field">
          <span className="quick-field-head">
            <span>{t("quick.name")}</span>
            <span className="quick-char-count">{draft.name.length} / {QUICK_NAME_MAX}</span>
          </span>
          <input data-testid="quick-name" maxLength={QUICK_NAME_MAX} value={draft.name} onChange={(event) => edit({ ...draft, name: event.target.value })} />
        </label>

        <label className="quick-field">
          <span className="quick-field-head">
            <span>{t("quick.template")}</span>
            <span className="quick-char-count">{draft.template.length} / {QUICK_TEMPLATE_MAX}</span>
          </span>
          <textarea ref={area} data-testid="quick-template" rows={6} maxLength={QUICK_TEMPLATE_MAX} value={draft.template} onChange={(event) => edit({ ...draft, template: event.target.value })} />
        </label>

        <div className="quick-slots-card">
          <div className="quick-slots" role="group" aria-label={t("quick.placeholders")} data-testid="quick-slots">
            <span className="detail-muted">{t("quick.placeholders")}</span>
            {QUICK_PLACEHOLDERS.map((name, index) => (
              <button
                key={name}
                type="button"
                className="chip chip-accent chip-button"
                data-testid={`quick-slot-${name}`}
                title={SLOT_DESC_KEYS[index] ? t(SLOT_DESC_KEYS[index]!) : undefined}
                onClick={() => insert(name)}
              >
                {`{${name}}`}
              </button>
            ))}
          </div>
          <p className="detail-muted">{t("quick.slotsHint")}</p>
        </div>

        <fieldset className="quick-pages-fieldset" data-testid="quick-pages">
          <div className="quick-pages-head">
            <legend>{t("quick.pages")}</legend>
            <button
              type="button"
              className="ghost-button btn-sm"
              onClick={() => edit({ ...draft, pages: allPagesSelected ? [] : [...QUICK_PAGES] })}
            >
              {allPagesSelected ? t("quick.pagesClearAll") : t("quick.pagesSelectAll")}
            </button>
          </div>
          <div className="conn-pill-checks">
            {QUICK_PAGES.map((page) => (
              <label key={page} className="conn-pill-check">
                <input type="checkbox" data-testid={`quick-page-${page}`} checked={draft.pages.includes(page)} onChange={(event) => edit({ ...draft, pages: event.target.checked ? [...draft.pages, page] : draft.pages.filter((item) => item !== page) })} />
                <span>{t(`quick.page.${page}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <label className="quick-switch-row">
          <span>{t("quick.includeFrame")}</span>
          <input type="checkbox" role="switch" data-testid="quick-frame" checked={draft.includeFrame} onChange={(event) => edit({ ...draft, includeFrame: event.target.checked })} />
        </label>

        <label className="quick-field">
          <span className="quick-field-head"><span>{t("quick.sendMode")}</span></span>
          <select data-testid="quick-send-mode" value={draft.sendMode} onChange={(event) => edit({ ...draft, sendMode: event.target.value as Draft["sendMode"] })}>
            <option value="send">{t("quick.sendNow")}</option>
            <option value="fill">{t("quick.sendFill")}</option>
          </select>
        </label>

        <p className="detail-muted">{t("quick.authorityHint")}</p>
        {problem ? (
          <p
            role={touched ? "alert" : "status"}
            className={touched ? "quick-problem quick-problem-error" : "quick-problem quick-problem-hint"}
            data-testid="quick-error"
          >
            {problem}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

/**
 * Quick tasks (A-52): the prompt templates the right pane and the chat page offer. They can be made, edited, copied, deleted, put in
 * order, switched off and brought back to the defaults. A template can only use the listed placeholders, and cannot change what the
 * Agent may do.
 */
export function QuickTasksPage(props: { t: T; onChanged: () => void; onError: (message: string) => void; onNotice: (message: string) => void }) {
  const { t } = props;
  const [tasks, setTasks] = useState<QuickTask[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] = useState<"all" | QuickPage>("all");
  const [query, setQuery] = useState("");
  const guard = useAsyncGuard();
  const callbacksRef = useRef({ onChanged: props.onChanged, onError: props.onError, onNotice: props.onNotice });
  callbacksRef.current = { onChanged: props.onChanged, onError: props.onError, onNotice: props.onNotice };

  const load = useCallback(async () => {
    const token = guard.next();
    const result = await attempt<{ tasks: QuickTask[] }>("quickTasks.list", { includeDisabled: true });
    if (!guard.isCurrent(token)) return;
    if (result.ok) setTasks(asArray<QuickTask>(result.value.tasks));
    else callbacksRef.current.onError(result.error.message);
  }, [guard]);
  useEffect(() => { void load(); }, [load]);

  async function save(next: Draft, done?: string) {
    if (saving) return false;
    setSaving(true);
    try {
      const result = await attempt("quickTasks.save", { ...(next.id ? { id: next.id } : {}), name: next.name.trim(), template: next.template.trim(), pages: next.pages, includeFrame: next.includeFrame, sendMode: next.sendMode, enabled: next.enabled });
      if (!guard.isAlive()) return false;
      if (!result.ok) { callbacksRef.current.onError(result.error.message); return false; }
      if (done) callbacksRef.current.onNotice(done);
      await load();
      callbacksRef.current.onChanged();
      return true;
    } finally {
      if (guard.isAlive()) setSaving(false);
    }
  }

  async function move(index: number, by: -1 | 1) {
    if (!tasks || saving) return;
    const target = index + by;
    if (target < 0 || target >= tasks.length) return;
    const ids = tasks.map((task) => task.id);
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    setSaving(true);
    try {
      const result = await attempt<{ tasks: QuickTask[] }>("quickTasks.reorder", { ids });
      if (!guard.isAlive()) return;
      if (!result.ok) { callbacksRef.current.onError(result.error.message); return; }
      setTasks(asArray<QuickTask>(result.value.tasks));
      callbacksRef.current.onChanged();
    } finally {
      if (guard.isAlive()) setSaving(false);
    }
  }

  async function remove(task: QuickTask) {
    if (saving) return;
    setRemoving(null);
    setSaving(true);
    try {
      const result = await attempt("quickTasks.delete", { id: task.id });
      if (!guard.isAlive()) return;
      if (!result.ok) { callbacksRef.current.onError(result.error.message); return; }
      callbacksRef.current.onNotice(t("quick.deleted"));
      await load();
      callbacksRef.current.onChanged();
    } finally {
      if (guard.isAlive()) setSaving(false);
    }
  }

  async function restore() {
    if (saving) return;
    setSaving(true);
    try {
      const result = await attempt<{ restored?: string[] }>("quickTasks.restore", {});
      if (!guard.isAlive()) return;
      if (!result.ok) { callbacksRef.current.onError(result.error.message); return; }
      callbacksRef.current.onNotice(t("quick.restored", { count: asArray<string>(result.value.restored).length }));
      await load();
      callbacksRef.current.onChanged();
    } finally {
      if (guard.isAlive()) setSaving(false);
    }
  }

  const allTasks = tasks ?? [];
  const queryNorm = query.trim().toLowerCase();
  const isFiltered = scopeFilter !== "all" || Boolean(queryNorm);
  const visibleTasks = useMemo(() => allTasks.filter((task) => {
    if (scopeFilter !== "all" && !task.pages.includes(scopeFilter)) return false;
    if (queryNorm && !task.name.toLowerCase().includes(queryNorm) && !task.template.toLowerCase().includes(queryNorm)) return false;
    return true;
  }), [allTasks, scopeFilter, queryNorm]);

  return (
    <SettingsPage id="quick" title={t("settings.page.quick")} hint={t("quick.hint")}>
      <SettingsSection
        title={t("quick.listTitle", { count: allTasks.length })}
        testId="quick-list"
        actions={
          <>
            <button type="button" className="secondary-button" title={t("quick.restoreHint")} data-testid="quick-restore" disabled={saving} onClick={() => void restore()}><RotateCcw size={14} aria-hidden="true" />{t("quick.restore")}</button>
            <button type="button" className="primary-button" data-testid="quick-new" disabled={saving} onClick={() => setDraft(blank())}><Plus size={15} aria-hidden="true" />{t("quick.new")}</button>
          </>
        }
      >
        {allTasks.length > 0 ? (
          <div className="settings-toolbar quick-toolbar">
            <div className="settings-toolbar-pills" role="group" aria-label={t("quick.pages")}>
              <button type="button" className="settings-pill" aria-pressed={scopeFilter === "all"} onClick={() => setScopeFilter("all")}>
                {t("quick.filterAll")}
              </button>
              {QUICK_PAGES.map((page) => (
                <button key={page} type="button" className="settings-pill" aria-pressed={scopeFilter === page} onClick={() => setScopeFilter(page)}>
                  {t(`quick.page.${page}`)}
                </button>
              ))}
            </div>
            {allTasks.length > 4 ? (
              <input
                type="search"
                className="settings-toolbar-search"
                aria-label={t("quick.search")}
                placeholder={t("quick.search")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            ) : null}
          </div>
        ) : null}

        {tasks && tasks.length === 0 ? <p className="detail-muted settings-empty" data-testid="quick-empty">{t("quick.empty")}</p> : null}
        {tasks && tasks.length > 0 && visibleTasks.length === 0 ? (
          <div className="agent-tools-empty detail-muted">
            <span>{t("quick.emptyFilter")}</span>
            <button type="button" className="secondary-button btn-sm" onClick={() => { setScopeFilter("all"); setQuery(""); }}>
              {t("quick.resetFilter")}
            </button>
          </div>
        ) : null}

        <ul className="quick-tasks">
          {visibleTasks.map((task) => {
            const key = task.builtinKey ?? task.id;
            const realIndex = allTasks.findIndex((item) => item.id === task.id);
            return (
              <li key={task.id} className="quick-task" data-testid={`quick-task-${key}`} data-enabled={task.enabled ? "true" : "false"}>
                <div className="quick-row-body">
                  <div className="quick-task-main">
                    <div className="quick-row-head">
                      <strong className="quick-row-name">{task.name}</strong>
                      {task.builtin ? <span className="chip chip-neutral">{t("quick.builtin")}</span> : null}
                      {task.includeFrame ? <span className="chip chip-accent">{t("quick.includeFrameShort")}</span> : null}
                      {task.sendMode === "fill" ? <span className="chip chip-accent">{t("quick.sendFillShort")}</span> : null}
                    </div>
                    <TemplatePreview template={task.template} />
                    <div className="quick-row-scopes">
                      <span>{t("quick.scopesLabel")}</span>
                      {task.pages.map((page) => <span key={page} className="quick-scope-tag">{t(`quick.page.${page}`)}</span>)}
                    </div>
                  </div>
                  <div className="quick-task-actions">
                    <label className="quick-switch-label">
                      <input type="checkbox" role="switch" aria-label={t("quick.enabled", { name: task.name })} data-testid={`quick-enabled-${key}`} disabled={saving} checked={task.enabled} onChange={(event) => void save({ ...draftOf(task), enabled: event.target.checked })} />
                      <span>{t("quick.enabledShort")}</span>
                    </label>
                    <span className="quick-action-group">
                      <button type="button" className="icon-button" aria-label={t("quick.up", { name: task.name })} title={isFiltered ? t("quick.reorderHint") : t("quick.up", { name: task.name })} data-testid={`quick-up-${key}`} disabled={saving || isFiltered || realIndex <= 0} onClick={() => void move(realIndex, -1)}><ArrowUp size={14} /></button>
                      <button type="button" className="icon-button" aria-label={t("quick.down", { name: task.name })} title={isFiltered ? t("quick.reorderHint") : t("quick.down", { name: task.name })} data-testid={`quick-down-${key}`} disabled={saving || isFiltered || realIndex < 0 || realIndex === allTasks.length - 1} onClick={() => void move(realIndex, 1)}><ArrowDown size={14} /></button>
                      <button type="button" className="icon-button" aria-label={t("quick.edit")} title={t("quick.edit")} data-testid={`quick-edit-${key}`} disabled={saving} onClick={() => setDraft(draftOf(task))}><Pencil size={14} /></button>
                      <button type="button" className="icon-button" aria-label={t("quick.copy")} title={t("quick.copy")} data-testid={`quick-copy-${key}`} disabled={saving} onClick={() => { const { id: _id, ...rest } = draftOf(task); void _id; void save({ ...rest, name: `${task.name} ${t("quick.copySuffix")}`.slice(0, QUICK_NAME_MAX) }, t("quick.copied")); }}><Copy size={14} /></button>
                      <button type="button" className="icon-button" aria-label={t("quick.delete")} title={t("quick.delete")} data-testid={`quick-delete-${key}`} disabled={saving} onClick={() => setRemoving(task.id)}><Trash2 size={14} /></button>
                    </span>
                  </div>
                </div>
                {removing === task.id ? (
                  <div role="group" aria-label={t("quick.deleteConfirm", { name: task.name })} className="settings-inline-confirm">
                    <span>{t("quick.deleteConfirm", { name: task.name })}</span>
                    <span className="settings-inline-confirm-actions">
                      <button type="button" className="secondary-button btn-sm" disabled={saving} onClick={() => setRemoving(null)}>{t("common.cancel")}</button>
                      <button type="button" className="danger-button btn-sm" data-testid={`quick-delete-confirm-${key}`} disabled={saving} onClick={() => void remove(task)}>{t("quick.delete")}</button>
                    </span>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </SettingsSection>
      {draft ? (
        <Editor t={t} draft={draft} saving={saving} onChange={setDraft} onClose={() => { if (!saving) setDraft(null); }} onSave={() => void save(draft, t("quick.saved")).then((ok) => { if (ok) setDraft(null); })} />
      ) : null}
    </SettingsPage>
  );
}
