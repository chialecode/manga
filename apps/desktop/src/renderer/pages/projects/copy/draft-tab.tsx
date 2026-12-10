import { useCallback, useEffect, useRef, useState } from "react";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { CommandError, asArray, attempt } from "../../../lib/api.ts";
import { registerDraftBridge, type DraftBridgeInsertResult } from "../../../lib/creative-tab-bridge.ts";
import { isObjectDeleted } from "../../../lib/deleted-objects.ts";
import { useAsyncGuard } from "../../../hooks/use-async-guard.ts";
import type { ProjectTabContext } from "../project-page.tsx";
import { CreativeObjectMissing, CreativeObjectShell, ProjectObjectList, type DocKind } from "../canvas/doc-list.tsx";
import { DraftEditor, type DraftEditorHandle } from "./draft-editor.tsx";
import { SuggestForm, SuggestionList, SuggestionView } from "./draft-suggestions.tsx";
import { VersionsPanel } from "./draft-versions.tsx";
import type { DraftDoc, DraftSummary, Range, SuggestionItem, VersionItem } from "./draft-model.ts";

const SAVE_DELAY_MS = 900;
const POLL_MS = 1500;

const DRAFT_KIND: DocKind<DraftSummary> = {
  prefix: "draft", item: "draft",
  commands: { list: "draft.list", create: "draft.create", rename: "draft.rename", delete: "draft.delete" },
  idField: "draftId", listField: "drafts", createdField: "draft",
  meta: (draft, ctx) => ctx.t("draft.counts", { chars: draft.chars, version: draft.version }) + (draft.pending ? ` · ${ctx.t("draft.status.pending")} ${draft.pending}` : ""),
  defaultTitle: (n, ctx) => ctx.t("draft.defaultTitle", { n }),
  words: { list: "draft.drafts", empty: "draft.empty", create: "draft.new", rename: "draft.rename", remove: "draft.delete", confirm: "draft.deleteConfirm" },
};

/** Context B (`ProjectHome`): the project's list of drafts; clicking or creating opens a standalone draft tab (A-158). */
export function DraftTab({ ctx }: { ctx: ProjectTabContext }) {
  return <ProjectObjectList ctx={ctx} kind={DRAFT_KIND} />;
}

/** Context A (standalone tab): a single draft rendered full-bleed with no embedded object-list sidebar (A-158). */
export function DraftView({ ctx, draftId }: { ctx: ProjectTabContext; draftId?: string | null }) {
  return (
    <CreativeObjectShell
      ctx={ctx}
      kind={DRAFT_KIND}
      objectId={draftId ?? ctx.objectId ?? null}
      render={(id) => <DraftPane key={id} ctx={ctx} draftId={id} />}
    />
  );
}

type Loaded = { draft: DraftDoc; versions: VersionItem[]; suggestions: SuggestionItem[] };

/**
 * One draft: the text on the left, which saves itself as it is typed, and on the right the suggestions asked for and the versions kept. A
 * suggestion only ever shows a difference; the text changes when it is taken, and taking it can be undone.
 */
function DraftPane({ ctx, draftId }: { ctx: ProjectTabContext; draftId: string }) {
  const { t } = ctx;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [missing, setMissing] = useState(false);
  const [isDeleted, setIsDeleted] = useState(false);
  const [sideOpen, setSideOpen] = useState(true);
  const [editorReady, setEditorReady] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [panel, setPanelState] = useState<"suggest" | "versions">("suggest");
  const panelRef = useRef<"suggest" | "versions">("suggest");
  const setPanel = (next: "suggest" | "versions") => { panelRef.current = next; setPanelState(next); void load(false); };
  const [open, setOpen] = useState<string | null>(null);
  const [state, setState] = useState<"saved" | "saving" | "error" | "conflict">("saved");
  const stateRef = useRef(state);
  stateRef.current = state;
  const [selection, setSelection] = useState<Range | null>(null);
  const editorRef = useRef<DraftEditorHandle | null>(null);
  const localEditUntil = useRef(0);
  const bridgeDisposerRef = useRef<(() => void) | null>(null);
  const text = useRef("");
  const version = useRef(0);
  const dirty = useRef(false);
  const initialized = useRef(false);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const alive = useRef(true);
  const deleted = useRef(false);
  const draftIdRef = useRef(draftId);
  draftIdRef.current = draftId;
  const loadGuard = useAsyncGuard();
  const onErrorRef = useRef(ctx.onError);
  onErrorRef.current = ctx.onError;
  const onTitleRef = useRef(ctx.onTitle);
  onTitleRef.current = ctx.onTitle;

  const load = useCallback(async (resetText: boolean, syncIfClean = false) => {
    const token = loadGuard.next();
    const result = await attempt<Loaded>("draft.get", { draftId });
    if (!loadGuard.isCurrent(token)) return;
    if (!result.ok) {
      if (result.error.code === "NOT_FOUND") {
        deleted.current = true;
        dirty.current = false;
        window.clearTimeout(timer.current);
        setIsDeleted(true);
        setMissing(true);
        return;
      }
      onErrorRef.current(result.error.message);
      return;
    }
    setMissing(false);
    setIsDeleted(false);
    const value = { draft: result.value.draft, versions: asArray<VersionItem>(result.value.versions), suggestions: asArray<SuggestionItem>(result.value.suggestions) };
    setLoaded(value);
    onTitleRef.current?.(value.draft.title);
    const cleanExternalChange = syncIfClean
      && !dirty.current
      && !inFlight.current
      && (value.draft.version !== version.current || value.draft.text !== text.current);
    if (resetText || (!initialized.current && !dirty.current) || cleanExternalChange) {
      initialized.current = true;
      window.clearTimeout(timer.current);
      text.current = value.draft.text; version.current = value.draft.version; dirty.current = false;
      setEpoch((current) => current + 1);
      setState("saved");
    }
  }, [draftId, loadGuard]);
  useEffect(() => { void load(true); }, [load]);

  /** Writes the text that is on screen. Resolves false when it could not be saved, so a suggestion is never made from text the server does not have. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (deleted.current || isObjectDeleted("draft", draftId)) return false;
    window.clearTimeout(timer.current);
    while (inFlight.current) await inFlight.current;
    if (deleted.current || isObjectDeleted("draft", draftId)) return false;
    if (!dirty.current) return stateRef.current !== "conflict" && stateRef.current !== "error";
    const attemptSave = (async () => {
      const sent = text.current;
      if (alive.current) setState("saving");
      localEditUntil.current = Date.now() + 300;
      const result = await attempt<{ draft: DraftDoc }>("draft.save", { draftId, expectedVersion: version.current, text: sent });
      localEditUntil.current = Date.now() + 300;
      if (!result.ok) {
        if (alive.current) setState(result.error instanceof CommandError && result.error.code === "REVISION_CONFLICT" ? "conflict" : "error");
        return false;
      }
      // Keep version and dirty up to date even after unmount so a queued unmount flush cannot reuse a stale version.
      version.current = result.value.draft.version;
      dirty.current = text.current !== sent;
      if (!alive.current) return true;
      if (dirty.current) { timer.current = window.setTimeout(() => { void flushRef.current(); }, SAVE_DELAY_MS); setState("saving"); } else setState("saved");
      setLoaded((current) => current ? { ...current, draft: { ...current.draft, version: result.value.draft.version, text: sent } } : current);
      // The list of versions follows the text while it is on show (the version being edited is the one marked current).
      if (panelRef.current === "versions") void load(false);
      return true;
    })();
    inFlight.current = attemptSave;
    try { return await attemptSave; } finally { if (inFlight.current === attemptSave) inFlight.current = null; }
  }, [draftId, load]);
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const stableFlush = useCallback(() => flushRef.current(), []);

  useEffect(() => {
    alive.current = true;
    return () => {
      window.clearTimeout(timer.current);
      alive.current = false;
      if (dirty.current && !deleted.current && !isObjectDeleted("draft", draftIdRef.current)) void flushRef.current();
    };
  }, []);

  function typed(next: string) {
    text.current = next;
    dirty.current = true;
    if (stateRef.current !== "conflict") setState("saving");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void flushRef.current(); }, SAVE_DELAY_MS);
  }

  /** The text was replaced on the server (a suggestion taken, a version restored): show it, and keep its version number for the next save. */
  function replaced(draft: DraftDoc) {
    window.clearTimeout(timer.current);
    localEditUntil.current = Date.now() + 300;
    text.current = draft.text; version.current = draft.version; dirty.current = false;
    setEpoch((current) => current + 1);
    setState("saved");
    setLoaded((current) => current ? { ...current, draft: { ...current.draft, ...draft } } : current);
  }

  const reload = useCallback(async () => { await load(false); }, [load]);

  const insertText = useCallback((markdown: string): DraftBridgeInsertResult => {
    if (!alive.current || deleted.current || isObjectDeleted("draft", draftIdRef.current)) {
      return { ok: false, placement: "end", error: t("objects.missing") };
    }
    if (stateRef.current === "conflict") {
      return { ok: false, placement: "end", error: t("draft.conflict") };
    }
    const handle = editorRef.current;
    if (!handle) {
      return { ok: false, placement: "end", error: t("dock.creative.draft.notReady") };
    }
    const res = handle.insertAtCursor(markdown);
    return res.ok ? res : { ...res, error: res.error || t("dock.creative.draft.notReady") };
  }, [t]);

  useEffect(() => () => {
    bridgeDisposerRef.current?.();
    bridgeDisposerRef.current = null;
  }, [draftId]);

  const bridgeReady = Boolean(loaded && loaded.draft.id === draftId && !missing && !isDeleted && state !== "conflict" && editorReady);
  useEffect(() => {
    if (missing || isDeleted) {
      bridgeDisposerRef.current?.();
      bridgeDisposerRef.current = null;
      return;
    }
    bridgeDisposerRef.current = registerDraftBridge({
      draftId,
      title: loaded && loaded.draft.id === draftId ? loaded.draft.title : "",
      ready: bridgeReady,
      insertText,
    });
  }, [draftId, loaded, missing, isDeleted, bridgeReady, insertText]);

  // A suggestion being written reports itself; a slow poll covers a notice that never arrived.
  // Rename/delete notices update title in memory without clobbering dirty editor text or firing doomed saves on unmount.
  const running = loaded?.suggestions.some((item) => item.status === "running") ?? false;
  useEffect(() => {
    let syncTimer: number | undefined;
    const off = window.manga?.onNotice?.((notice) => {
      if (notice.topic === "draft.suggestion" && notice.payload.draftId === draftId) {
        void load(false);
        return;
      }
      if (notice.topic === "draft.changed" && notice.payload.draftId === draftId) {
        const action = notice.payload.action;
        if (action === "renamed") return;
        if (action === "deleted") {
          window.clearTimeout(syncTimer);
          deleted.current = true;
          dirty.current = false;
          window.clearTimeout(timer.current);
          setIsDeleted(true);
          return;
        }
        if (dirty.current || inFlight.current || deleted.current || Date.now() < localEditUntil.current) return;
        window.clearTimeout(syncTimer);
        syncTimer = window.setTimeout(() => {
          if (dirty.current || inFlight.current || deleted.current) return;
          void load(false, true);
        }, 80);
        return;
      }
      if (notice.topic === "object.changed" && notice.payload.kind === "draft" && notice.payload.id === draftId) {
        if (notice.payload.action === "renamed" && typeof notice.payload.title === "string") {
          const title = notice.payload.title;
          window.clearTimeout(syncTimer);
          localEditUntil.current = Date.now() + 200;
          setLoaded((current) => (current ? { ...current, draft: { ...current.draft, title } } : current));
          onTitleRef.current?.(title);
        } else if (notice.payload.action === "deleted") {
          window.clearTimeout(syncTimer);
          deleted.current = true;
          dirty.current = false;
          window.clearTimeout(timer.current);
          setIsDeleted(true);
        }
      }
    });
    return () => {
      window.clearTimeout(syncTimer);
      off?.();
    };
  }, [draftId, load]);
  useEffect(() => {
    if (!running) return;
    const poll = window.setInterval(() => { void load(false); }, POLL_MS);
    return () => window.clearInterval(poll);
  }, [running, load]);

  if (missing) return <CreativeObjectMissing ctx={ctx} prefix="draft" />;
  if (!loaded) return <div className="draft-view" aria-busy="true" data-testid="draft-view" />;
  const stamp = (id: string) => { const item = loaded.suggestions.find((candidate) => candidate.id === id); return item ? `${item.status}:${item.updatedAt}` : ""; };
  return (
    <div className="draft-view" data-testid="draft-view" data-save-state={state}>
      {/* The view is the container the two columns are measured against: where it is narrow (both side columns open), the panel goes under the editor. */}
      <div className={`draft-grid${sideOpen ? "" : " is-side-hidden"}`}>
        <section className="draft-main" aria-label={loaded.draft.title}>
          <header className="draft-head">
            <h2>{loaded.draft.title}</h2>
            <span className="detail-muted" role="status" data-testid="draft-state">
              {state === "saving" ? t("draft.saving") : state === "saved" ? t("draft.saved") : state === "conflict" ? t("draft.conflict") : t("draft.saveFailed")}
            </span>
            {state === "error" ? <button type="button" data-testid="draft-retry" onClick={() => void flush()}>{t("draft.retry")}</button> : null}
            {state === "conflict" ? <button type="button" data-testid="draft-reload" onClick={() => void load(true)}>{t("draft.reload")}</button> : null}
            <button
              type="button"
              className="draft-side-toggle"
              data-testid="draft-side-toggle"
              aria-expanded={sideOpen}
              aria-label={sideOpen ? t("draft.side.hide") : t("draft.side.show")}
              title={sideOpen ? t("draft.side.hide") : t("draft.side.show")}
              onClick={() => setSideOpen((prev) => !prev)}
            >
              {sideOpen ? <PanelRightClose size={14} aria-hidden="true" /> : <PanelRightOpen size={14} aria-hidden="true" />}
              <span>{t("draft.side.toggle")}</span>
            </button>
          </header>
          <DraftEditor ref={editorRef} text={loaded.draft.text} epoch={epoch} label={t("draft.editor")} onChange={typed} onSelection={setSelection} onReadyChange={setEditorReady} />
        </section>
        {sideOpen ? (
          <aside className="draft-side">
            <div role="tablist" className="draft-tabs">
              <button type="button" role="tab" aria-selected={panel === "suggest"} data-testid="draft-panel-suggest" onClick={() => setPanel("suggest")}>{t("draft.tab.suggest")}</button>
              <button type="button" role="tab" aria-selected={panel === "versions"} data-testid="draft-panel-versions" onClick={() => setPanel("versions")}>{t("draft.tab.versions")}</button>
            </div>
            {panel === "versions" ? (
              <VersionsPanel t={t} formatDate={ctx.formatDate} draft={loaded.draft} versions={loaded.versions} flush={stableFlush} onChanged={reload} onDraft={replaced} onError={ctx.onError} />
            ) : open ? (
              <SuggestionView t={t} id={open} draft={loaded.draft} stamp={stamp(open)} flush={stableFlush} onBack={() => { setOpen(null); void load(false); }} onChanged={reload} onDraft={replaced} onOpen={setOpen} onError={ctx.onError} />
            ) : (
              <>
                <SuggestForm t={t} projectId={ctx.detail.project.id} draftId={draftId} selection={selection} flush={stableFlush} onError={ctx.onError}
                  onStarted={(suggestion) => { void reload().then(() => setOpen(suggestion.id)); }} />
                <SuggestionList t={t} formatDate={ctx.formatDate} items={loaded.suggestions} onOpen={setOpen} />
              </>
            )}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
