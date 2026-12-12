import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import type { Translator } from "@manga/i18n";
import { attempt } from "../../lib/api.ts";
import { useAsyncGuard } from "../../hooks/use-async-guard.ts";
import type { SemanticHitView } from "../../lib/semantic-model.ts";
import { MaterialsTab, PendingNotesBanner, ProjectSettingsTab, TermsTab, type Material, type ProjectDetail } from "./project-parts.tsx";

type T = Translator["t"];

/** The tabs of a project, with the module that provides each one; a tab whose module is turned off is not offered. */
export const PROJECT_TABS = [
  { id: "materials", facet: null },
  { id: "whiteboard", facet: "whiteboard" },
  { id: "mindmap", facet: "mindmap" },
  { id: "draft", facet: "copywriting" },
  { id: "excerpt", facet: "research" },
  { id: "roughcut", facet: "roughcut" },
  { id: "terms", facet: null },
  { id: "settings", facet: null },
] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number]["id"];
export type CreativeObjectKind = "whiteboard" | "mindmap" | "draft" | "roughcut";

/** A passage of the project's research that a material or a search asked to show; boards, maps, drafts and cuts open in tabs of their own (A-158). */
export type ProjectFocus = { kind: "excerpt"; id: string };

/** What a tab provided by another module gets to draw with: the project, the shared version counter and the ways back into the app. */
export type ProjectTabContext = {
  t: T;
  formatDate: (value: string) => string;
  detail: ProjectDetail;
  /** Reads the project again (counts, materials) after the tab changed something. */
  reload: () => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  focus: ProjectFocus | null;
  onFocus: (focus: ProjectFocus | null) => void;
  /** The tab of this module for another module to switch to. */
  onTab: (tab: ProjectTab) => void;
  onOpenMaterial: (material: Pick<Material, "kind" | "targetId" | "label" | "opens">) => void;
  /** Opens a whiteboard, mindmap, draft or rough cut in its own standalone tab. */
  onOpenObject?: (kind: CreativeObjectKind, objectId: string, title?: string) => void;
  /** Context A (standalone object tab): true when rendered via `ProjectPage` `only` mode. */
  standalone?: boolean;
  /** Context A (standalone object tab): the concrete object id shown in this tab, if known. */
  objectId?: string | null;
  /** Context A (standalone object tab): updates the tab's title when the object loads or is renamed. */
  onTitle?: (title: string) => void;
  /** Context A (standalone object tab): binds a legacy tab with missing objectId to a concrete object. */
  onRetarget?: (objectId: string, title?: string) => void;
  /** Context A (standalone object tab): opens the parent project's home tab. */
  onOpenProject?: () => void;
  /** Context A (standalone object tab): closes this tab. */
  onCloseTab?: () => void;
  /** Changes when object lists may have changed elsewhere, so ProjectHome object lists refresh. */
  listsVersion?: number;
  /** Changes when the project or its objects may have changed elsewhere, so ProjectHome object lists refresh immediately. */
  projectVersion?: number;
  /** The modules that are on, for a tab to offer what depends on another one (searching by meaning needs the semantic index). */
  facets: ReadonlySet<string>;
  /** A passage the semantic search found, opened at its place: the book at the locator, the note at its block, the recording at its review. */
  onOpenHit?: (hit: SemanticHitView) => void;
  /** The settings page of the module, for a tab that finds it is not set up yet. */
  onOpenSettings?: (page: "semantic" | "models") => void;
  /** A web search service is configured (计划 4.5): the material search offers "搜索网页". */
  webSearch?: boolean;
};

/**
 * One project: its name and goal, the tabs, and the tab on show. The boards and maps fill the whole main panel; the Agent stays in the
 * right pane and is bound to this project's conversation, which reads only what the project refers to.
 */
export function ProjectPage(props: {
  t: T;
  formatDate: (value: string) => string;
  projectId: string;
  tab: ProjectTab;
  facets: ReadonlySet<string>;
  connections: Array<{ id: string; label: string; purpose: string; modelId?: string; account?: { available?: boolean } | null }>;
  /** Changes when something outside the page may have changed the project (a material added from another page). */
  version: number;
  focus: ProjectFocus | null;
  onFocus: (focus: ProjectFocus | null) => void;
  onTab: (tab: ProjectTab) => void;
  /** Back to the list of projects; a project that is a tab of its own has no list to go back to and asks for none. */
  onBack?: () => void;
  /** The page shows this one tab of the project and nothing else — no name, no strip of tabs: a board, a map, a draft or a cut that stands as a tab of its own. */
  only?: ProjectTab;
  /** The concrete object shown when `only` is set. */
  objectId?: string | null;
  /** Changes when object lists may have changed elsewhere. */
  listsVersion?: number;
  onChanged: () => void;
  onOpenMaterial: (material: Pick<Material, "kind" | "targetId" | "label" | "opens">) => void;
  onOpenObject?: (kind: CreativeObjectKind, objectId: string, title?: string) => void;
  onTitle?: (title: string) => void;
  onRetarget?: (objectId: string, title?: string) => void;
  onOpenProject?: () => void;
  onCloseTab?: () => void;
  onOpenHit?: (hit: SemanticHitView) => void;
  onOpenSettings?: (page: "semantic" | "models") => void;
  /** Told once the project is read, so the title bar and the conversation can name it. */
  onLoaded?: (project: { id: string; name: string }) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  /** The tabs other modules provide, drawn by the app so the page needs no knowledge of them. */
  renderTab?: (tab: ProjectTab, context: ProjectTabContext) => ReactNode;
}) {
  const { t } = props;
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const guard = useAsyncGuard();
  const onErrorRef = useRef(props.onError);
  onErrorRef.current = props.onError;

  const load = useCallback(async () => {
    const token = guard.next();
    const result = await attempt<ProjectDetail>("project.get", { projectId: props.projectId });
    if (!guard.isCurrent(token)) return;
    if (result.ok) {
      if (result.value?.project?.id) { setDetail(result.value); setMissing(false); }
    } else if (result.error.code === "NOT_FOUND") setMissing(true);
    else onErrorRef.current(result.error.message);
  }, [props.projectId, guard]);
  useEffect(() => { void load(); }, [load, props.version]);

  const { onLoaded } = props;
  const loadedId = detail?.project?.id;
  const loadedName = detail?.project?.name;
  useEffect(() => { if (loadedId && loadedName !== undefined) onLoaded?.({ id: loadedId, name: loadedName }); }, [loadedId, loadedName, onLoaded]);
  const reload = () => { void load(); props.onChanged(); };
  const tabs = PROJECT_TABS.filter((item) => !item.facet || props.facets.has(item.facet));
  const tab = props.only ?? (tabs.some((item) => item.id === props.tab) ? props.tab : "materials");

  if (missing) {
    return (
      <section className="project-page" data-testid="page-project">
        {props.onBack ? <button type="button" className="link-button" data-testid="project-back" onClick={props.onBack}><ArrowLeft size={15} aria-hidden="true" /> {t("projects.back")}</button> : null}
        <p className="detail-muted" data-testid="project-missing">{t("projects.missing")}</p>
      </section>
    );
  }
  if (!detail) return <section className="project-page" data-testid="page-project" aria-busy="true" />;

  const context: ProjectTabContext = {
    t, formatDate: props.formatDate, detail, reload, onError: props.onError, onNotice: props.onNotice,
    focus: props.focus, onFocus: props.onFocus, onTab: props.onTab, onOpenMaterial: props.onOpenMaterial,
    onOpenObject: props.onOpenObject, standalone: Boolean(props.only), objectId: props.objectId ?? null,
    onTitle: props.onTitle, onRetarget: props.onRetarget, onOpenProject: props.onOpenProject, onCloseTab: props.onCloseTab,
    listsVersion: props.listsVersion, projectVersion: props.version,
    facets: props.facets, onOpenHit: props.onOpenHit, onOpenSettings: props.onOpenSettings,
    webSearch: props.connections.some((connection) => connection.purpose === "search" && connection.account?.available !== false),
  };
  const body = tab === "materials"
    ? <MaterialsTab t={t} projectId={detail.project.id} materials={detail.materials} onChanged={reload} onOpen={props.onOpenMaterial} onError={props.onError} onNotice={props.onNotice} />
    : tab === "terms"
      ? <TermsTab t={t} projectId={detail.project.id} terms={detail.terms} onChanged={reload} onError={props.onError} onNotice={props.onNotice} />
      : tab === "settings"
        ? <ProjectSettingsTab t={t} detail={detail} connections={props.connections} onChanged={reload} onError={props.onError} onNotice={props.onNotice} />
        : props.renderTab?.(tab, context) ?? null;
  const wide = Boolean(props.only);

  if (props.only) {
    return (
      <section className={`project-page project-page-only${wide ? " project-page-wide" : ""}`} data-testid="page-project" data-project={detail.project.id} data-tab={tab}>
        <div className="project-body" data-testid="project-body">{body}</div>
      </section>
    );
  }
  return (
    <section className={`project-page${wide ? " project-page-wide" : ""}`} data-testid="page-project" data-project={detail.project.id} data-tab={tab} aria-labelledby="project-title">
      <header className="project-head">
        {props.onBack ? <button type="button" className="link-button" data-testid="project-back" onClick={props.onBack}><ArrowLeft size={15} aria-hidden="true" /> {t("projects.back")}</button> : null}
        <h2 id="project-title" data-testid="project-title">{detail.project.name}</h2>
        {detail.project.status === "archived" ? <span className="chip">{t("projects.archived")}</span> : null}
        {detail.project.goal ? <p className="detail-muted project-goal" data-testid="project-goal-text">{detail.project.goal}</p> : null}
      </header>
      <PendingNotesBanner
        t={t}
        projectId={detail.project.id}
        notes={detail.pendingNotes ?? []}
        canConvertDraft={props.facets.has("copywriting")}
        onOpenNote={(note) => props.onOpenMaterial({ kind: "note", targetId: note.objectId, label: note.title })}
        onChanged={reload}
        onError={props.onError}
        onNotice={props.onNotice}
      />
      <div className="project-tabs" role="tablist" aria-label={detail.project.name} data-testid="project-tabs">
        {tabs.map((item) => (
          <button key={item.id} type="button" role="tab" id={`project-tab-${item.id}`} aria-selected={tab === item.id} aria-controls="project-tabpanel" data-testid={`project-tab-${item.id}`} onClick={() => props.onTab(item.id)}>{t(`projects.tab.${item.id}`)}</button>
        ))}
      </div>
      <div className="project-body" role="tabpanel" id="project-tabpanel" aria-labelledby={`project-tab-${tab}`} data-testid="project-body">{body}</div>
    </section>
  );
}
