import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import type { MessageKey } from "@manga/i18n";
import { asArray, attempt } from "../../../lib/api.ts";
import { useAsyncGuard } from "../../../hooks/use-async-guard.ts";
import { InlineRename } from "../../../components/inline-rename.tsx";
import { Modal } from "../../../components/modal.tsx";
import type { CreativeObjectKind, ProjectTabContext } from "../project-page.tsx";

export type DocSummary = { id: string; title: string; updatedAt?: string };

/** What one kind of creative object (whiteboard, mind map, draft, rough cut) calls its commands and copy. */
export type DocKind<S extends DocSummary> = {
  /** Prefix of test ids and object kind name. */
  prefix: CreativeObjectKind;
  /** The word in the test id of one row: `board`, `map`, `draft`, or `cut`. */
  item: "board" | "map" | "draft" | "cut";
  commands: { list: string; create: string; rename: string; delete: string };
  idField: "boardId" | "mapId" | "draftId" | "cutId";
  listField: "boards" | "maps" | "drafts" | "cuts";
  createdField: "board" | "map" | "draft" | "cut";
  meta: (summary: S, ctx: ProjectTabContext) => string;
  defaultTitle: (n: number, ctx: ProjectTabContext) => string;
  words: { list: MessageKey; empty: MessageKey; create: MessageKey; rename: MessageKey; remove: MessageKey; confirm: MessageKey; titleLabel?: MessageKey };
};

/**
 * Context B (`ProjectHome` creative sub-tab, A-158): clean list of a project's whiteboards, mind maps, drafts or rough cuts.
 * Creating or clicking an item opens it in its own full-bleed standalone tab; rename and delete stay inline with confirmation.
 */
export function ProjectObjectList<S extends DocSummary>(props: { ctx: ProjectTabContext; kind: DocKind<S> }) {
  const { ctx, kind } = props;
  const { t, detail } = ctx;
  const projectId = detail.project.id;
  const [docs, setDocs] = useState<S[] | null>(null);
  const [confirming, setConfirming] = useState<S | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const guard = useAsyncGuard();
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const kindRef = useRef(kind);
  kindRef.current = kind;

  const reload = useCallback(async () => {
    const token = guard.next();
    const result = await attempt<Record<string, unknown>>(kindRef.current.commands.list, { projectId });
    if (!guard.isCurrent(token)) return;
    if (!result.ok) { ctxRef.current.onError(result.error.message); setDocs([]); return; }
    const list = asArray<S>(result.value[kindRef.current.listField]);
    setDocs(list);
    setRenaming((current) => (current && list.some((doc) => doc.id === current) ? current : null));
  }, [projectId, guard]);

  useEffect(() => { void reload(); }, [reload, ctx.listsVersion, ctx.projectVersion]);

  useEffect(() => {
    const off = window.manga?.onNotice?.((notice) => {
      if (notice.topic === "object.changed" && notice.payload.kind === kindRef.current.prefix && (!notice.payload.projectId || notice.payload.projectId === projectId)) {
        void reload();
      } else if (notice.topic === "proposal.changed" && notice.payload.status === "applied" && (!notice.payload.projectId || notice.payload.projectId === projectId)) {
        void reload();
      } else if (kindRef.current.prefix === "mindmap" && notice.topic === "mindmap.changed" && (!notice.payload.projectId || notice.payload.projectId === projectId)) {
        void reload();
      } else if (kindRef.current.prefix === "whiteboard" && notice.topic === "whiteboard.changed" && (!notice.payload.projectId || notice.payload.projectId === projectId)) {
        void reload();
      } else if (kindRef.current.prefix === "draft" && notice.topic === "draft.changed" && (!notice.payload.projectId || notice.payload.projectId === projectId)) {
        void reload();
      }
    });
    return () => { off?.(); };
  }, [reload, projectId]);

  // Defensive redirect if a legacy focus targeting this creative kind reaches the list.
  const focusId = ctx.focus?.kind === kind.prefix ? ctx.focus.id : null;
  useEffect(() => {
    if (!focusId) return;
    ctxRef.current.onFocus(null);
    ctxRef.current.onOpenObject?.(kindRef.current.prefix, focusId);
  }, [focusId]);

  async function create() {
    if (busy) return;
    setBusy(true);
    const result = await attempt<Record<string, unknown>>(kind.commands.create, { projectId, title: kind.defaultTitle((docs?.length ?? 0) + 1, ctx) });
    if (!guard.isAlive()) return;
    setBusy(false);
    if (!result.ok) { ctx.onError(result.error.message); return; }
    const created = result.value[kind.createdField] as S | undefined;
    await reload();
    if (!guard.isAlive()) return;
    ctx.reload();
    if (created?.id) ctx.onOpenObject?.(kind.prefix, created.id, created.title);
  }

  async function rename(doc: S, title: string) {
    setRenaming(null);
    if (busy || !title.trim() || title.trim() === doc.title) return;
    setBusy(true);
    const result = await attempt(kind.commands.rename, { [kind.idField]: doc.id, title: title.trim() });
    if (!guard.isAlive()) return;
    setBusy(false);
    if (!result.ok) { ctx.onError(result.error.message); return; }
    await reload();
  }

  async function remove(doc: S) {
    if (busy) return;
    setBusy(true);
    const result = await attempt(kind.commands.delete, { [kind.idField]: doc.id });
    if (!guard.isAlive()) return;
    setBusy(false);
    setConfirming(null);
    if (!result.ok) { ctx.onError(result.error.message); return; }
    await reload();
    if (guard.isAlive()) ctx.reload();
  }

  const p = kind.prefix;
  if (!docs) return <div className="project-doc-tab" data-testid={`${p}-tab`} aria-busy="true" />;
  return (
    <div className="project-doc-tab" data-testid={`${p}-tab`}>
      <div className="project-doc-head">
        <button type="button" className="primary-button" data-testid={`${p}-new`} disabled={busy} onClick={() => void create()}>
          <Plus size={15} aria-hidden="true" /> {t(kind.words.create)}
        </button>
      </div>
      {docs.length === 0 ? (
        <p className="detail-muted" data-testid={`${p}-empty`}>{t(kind.words.empty)}</p>
      ) : (
        <ul className="project-doc-list" aria-label={t(kind.words.list)}>
          {docs.map((doc) => (
            <li key={doc.id} className="project-doc-row">
              {renaming === doc.id ? (
                <div className="project-doc-main">
                  <InlineRename
                    initialValue={doc.title}
                    ariaLabel={kind.words.titleLabel ? t(kind.words.titleLabel) : t(kind.words.rename)}
                    testId={`${p}-rename-input`}
                    formClassName="project-doc-rename"
                    inputClassName="project-doc-rename-input"
                    selectOnMount
                    onCommit={(title) => rename(doc, title)}
                    onCancel={() => setRenaming(null)}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  className="project-doc-open"
                  data-testid={`${p}-${kind.item}-${doc.id}`}
                  onClick={() => ctx.onOpenObject?.(kind.prefix, doc.id, doc.title)}
                >
                  <span className="project-doc-title">{doc.title}</span>
                  <small className="detail-muted project-doc-meta">
                    {[kind.meta(doc, ctx), doc.updatedAt ? ctx.formatDate(doc.updatedAt) : null].filter(Boolean).join(" · ")}
                  </small>
                </button>
              )}
              <div className="project-doc-actions">
                <button type="button" className="secondary-button" data-testid={`${p}-rename-${doc.id}`} disabled={busy} onClick={() => setRenaming(doc.id)}>
                  {t(kind.words.rename)}
                </button>
                <button type="button" className="link-button" data-testid={`${p}-delete-${doc.id}`} disabled={busy} onClick={() => setConfirming(doc)}>
                  {t(kind.words.remove)}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {confirming ? (
        <Modal
          title={t(kind.words.remove)}
          closeLabel={t("whiteboard.cancel")}
          onClose={() => { if (!busy) setConfirming(null); }}
          testId={`${p}-delete-dialog`}
          footer={(
            <>
              <button type="button" disabled={busy} onClick={() => setConfirming(null)}>{t("whiteboard.cancel")}</button>
              <button type="button" className="danger-button" data-testid={`${p}-delete-confirm`} disabled={busy} onClick={() => void remove(confirming)}>{t("whiteboard.deleteDo")}</button>
            </>
          )}
        >
          <p>{t(kind.words.confirm, { name: confirming.title })}</p>
        </Modal>
      ) : null}
    </div>
  );
}

/** Shared missing-object fallback for standalone creative tabs when `*.get` returns `NOT_FOUND`. */
export function CreativeObjectMissing(props: { ctx: ProjectTabContext; prefix: CreativeObjectKind }) {
  const { ctx, prefix } = props;
  const { t } = ctx;
  return (
    <div className="project-doc-fallback" data-testid={`${prefix}-missing`}>
      <p className="detail-muted">{t("objects.missing")}</p>
      <div className="project-doc-fallback-actions">
        {ctx.onOpenProject ? (
          <button type="button" className="secondary-button" data-testid={`${prefix}-open-project`} onClick={ctx.onOpenProject}>
            {t("objects.openProject")}
          </button>
        ) : null}
        {ctx.onCloseTab ? (
          <button type="button" className="secondary-button" data-testid={`${prefix}-close-tab`} onClick={ctx.onCloseTab}>
            {t("tab.close")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Shared standalone-tab wrapper (Context A, A-158): renders the single object full-bleed inside `.wb-stage`,
 * and gracefully recovers legacy/malformed tabs with empty `objectId` by retargeting to the project's first
 * object or showing an empty fallback with `+ 新建` / `打开项目主页` / `关闭标签`.
 */
export function CreativeObjectShell<S extends DocSummary>(props: {
  ctx: ProjectTabContext;
  kind: DocKind<S>;
  objectId: string | null;
  render: (id: string) => ReactNode;
}) {
  const { ctx, kind } = props;
  const { t, detail } = ctx;
  const projectId = detail.project.id;
  const [resolvedId, setResolvedId] = useState<string | null>(props.objectId || null);
  const [resolving, setResolving] = useState(!props.objectId);
  const [busy, setBusy] = useState(false);
  const guard = useAsyncGuard();
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const kindRef = useRef(kind);
  kindRef.current = kind;

  const activeId = props.objectId || resolvedId;

  useEffect(() => {
    if (props.objectId) {
      setResolvedId(props.objectId);
      setResolving(false);
      return;
    }
    setResolvedId(null);
    setResolving(true);
    const token = guard.next();
    void attempt<Record<string, unknown>>(kindRef.current.commands.list, { projectId }).then((result) => {
      if (!guard.isCurrent(token)) return;
      setResolving(false);
      if (!result.ok) {
        ctxRef.current.onError(result.error.message);
        return;
      }
      const list = asArray<S>(result.value[kindRef.current.listField]);
      const first = list[0];
      if (first) {
        setResolvedId(first.id);
        ctxRef.current.onRetarget?.(first.id, first.title);
      }
    });
  }, [props.objectId, projectId, guard]);

  async function createAndRetarget() {
    if (busy) return;
    setBusy(true);
    const result = await attempt<Record<string, unknown>>(kind.commands.create, { projectId, title: kind.defaultTitle(1, ctx) });
    if (!guard.isAlive()) return;
    setBusy(false);
    if (!result.ok) { ctx.onError(result.error.message); return; }
    const created = result.value[kind.createdField] as S | undefined;
    if (created?.id) {
      setResolvedId(created.id);
      ctx.onRetarget?.(created.id, created.title);
      ctx.reload();
    }
  }

  if (activeId) return <div className="wb-stage">{props.render(activeId)}</div>;
  if (resolving) return <div className="wb-stage" aria-busy="true" />;
  const p = kind.prefix;
  return (
    <div className="wb-stage">
      <div className="project-doc-fallback" data-testid={`${p}-empty`}>
        <p className="detail-muted">{t(kind.words.empty)}</p>
        <div className="project-doc-fallback-actions">
          <button type="button" className="primary-button" data-testid={`${p}-new`} disabled={busy} onClick={() => void createAndRetarget()}>
            <Plus size={15} aria-hidden="true" /> {t(kind.words.create)}
          </button>
          {ctx.onOpenProject ? (
            <button type="button" className="secondary-button" data-testid={`${p}-open-project`} onClick={ctx.onOpenProject}>
              {t("objects.openProject")}
            </button>
          ) : null}
          {ctx.onCloseTab ? (
            <button type="button" className="secondary-button" data-testid={`${p}-close-tab`} onClick={ctx.onCloseTab}>
              {t("tab.close")}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
