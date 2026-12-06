import { useCallback, useEffect, useRef, useState } from "react";
import { renderCreativeTab } from "../../pages/projects/creative-tabs.tsx";
import { ProjectPage, type CreativeObjectKind, type ProjectTab } from "../../pages/projects/project-page.tsx";
import { ProjectsPage } from "../../pages/projects/projects-page.tsx";
import { str } from "../model.ts";
import { useServices } from "../services.tsx";
import { useTabEnv, type TabEnv } from "../tab-env.tsx";

type Focus = { kind: string; id: string };

const CREATIVE_OBJECT_KINDS = new Set<string>(["whiteboard", "mindmap", "draft", "roughcut"]);

/** The project tab (A-94): a project's home, or — with no project named — the list of projects. */
export function ProjectTab() {
  const env = useTabEnv();
  const projectId = str(env.model?.target.projectId);
  return projectId ? <ProjectHome env={env} projectId={projectId} /> : <ProjectList />;
}

function ProjectList() {
  const s = useServices();
  return (
    <ProjectsPage
      t={s.t}
      formatDate={s.i18n.formatDate}
      version={s.projectsVersion}
      onOpen={(projectId) => void s.open.project(projectId)}
      onChanged={s.changedProjects}
      onError={(message) => s.setError(message)}
      onNotice={s.setNotice}
    />
  );
}

const connectionsOf = (settings: Record<string, unknown> | null) => (settings?.connections as Array<{ id: string; label: string; purpose: string; modelId?: string; account?: { available?: boolean } | null }> | undefined) ?? [];

function ProjectHome({ env, projectId }: { env: TabEnv; projectId: string }) {
  const s = useServices();
  const saved = str(env.model?.view.tab);
  const [tab, setTabState] = useState<ProjectTab>((saved || "materials") as ProjectTab);
  const [focus, setFocus] = useState<Focus | null>(null);
  const envRef = useRef(env);
  envRef.current = env;
  const openRef = useRef(s.open);
  openRef.current = s.open;
  // A request to show a tab of the project, or one of its objects: from a material, an embed, a search hit.
  useEffect(() => {
    const currentEnv = envRef.current;
    const launch = currentEnv.takeLaunch();
    if (!launch) return;
    const target = launch.focus as Focus | undefined;
    // Defensive redirect: creative objects open in their own standalone tabs (A-158).
    if (target && CREATIVE_OBJECT_KINDS.has(target.kind) && target.id) {
      void openRef.current.item({ open: { kind: target.kind as CreativeObjectKind, id: target.id }, contextId: projectId });
      return;
    }
    if (typeof launch.tab === "string") { setTabState(launch.tab as ProjectTab); currentEnv.controller.setView(currentEnv.tabId, { tab: launch.tab }); }
    if (target) setFocus(target);
  }, [env.launchN, projectId]);
  const onLoaded = useCallback((project: { id: string; name: string }) => env.controller.retitle(env.tabId, project.name), [env.controller, env.tabId]);
  const onOpenObject = useCallback(
    (kind: CreativeObjectKind, objectId: string, title?: string) => {
      void s.open.item({ open: { kind, id: objectId }, contextId: projectId, ...(title ? { title } : {}) });
    },
    [s.open, projectId],
  );
  return (
    <ProjectPage
      t={s.t}
      formatDate={s.i18n.formatDate}
      projectId={projectId}
      tab={tab}
      facets={s.facets}
      connections={connectionsOf(s.settings)}
      version={s.projectsVersion}
      listsVersion={s.listsVersion}
      focus={focus}
      onFocus={setFocus}
      onTab={(next) => { setTabState(next); setFocus(null); env.controller.setView(env.tabId, { tab: next }); }}
      onChanged={s.changedProjects}
      onLoaded={onLoaded}
      onOpenMaterial={s.open.projectMaterial}
      onOpenObject={onOpenObject}
      onOpenHit={s.open.semanticHit}
      onOpenSettings={s.open.settings}
      onError={(message) => s.setError(message)}
      onNotice={s.setNotice}
      renderTab={renderCreativeTab}
    />
  );
}

const OBJECT_TAB: Record<string, ProjectTab> = { whiteboard: "whiteboard", mindmap: "mindmap", draft: "draft", roughcut: "roughcut" };

/**
 * A board, a map, a draft or a rough cut of a project as a full-bleed tab of its own (A-158), with no embedded
 * object-list sidebar and a dynamic tab title tracking the object itself.
 */
export function ProjectObjectTab() {
  const env = useTabEnv();
  const s = useServices();
  const kind = env.model?.kind ?? "";
  const tab = OBJECT_TAB[kind] ?? "whiteboard";
  const projectId = str(env.model?.target.projectId) || env.contextId || "";
  const objectId = str(env.model?.target.objectId) || null;
  const onTitle = useCallback(
    (title: string) => { if (title) env.controller.retitle(env.tabId, title); },
    [env.controller, env.tabId],
  );
  const onRetarget = useCallback(
    (nextId: string, title?: string) => {
      env.controller.retarget(env.tabId, { objectId: nextId });
      if (title) env.controller.retitle(env.tabId, title);
    },
    [env.controller, env.tabId],
  );
  const onOpenProject = useCallback(
    () => { void s.open.project(projectId); },
    [s.open, projectId],
  );
  const onCloseTab = useCallback(
    () => { env.controller.closeTab(env.tabId); },
    [env.controller, env.tabId],
  );
  if (!projectId) return null;
  return (
    <ProjectPage
      t={s.t}
      formatDate={s.i18n.formatDate}
      projectId={projectId}
      tab={tab}
      only={tab}
      objectId={objectId}
      facets={s.facets}
      connections={connectionsOf(s.settings)}
      version={s.projectsVersion}
      listsVersion={s.listsVersion}
      focus={null}
      onFocus={() => undefined}
      onTab={() => undefined}
      onChanged={s.changedProjects}
      onTitle={onTitle}
      onRetarget={onRetarget}
      onOpenProject={onOpenProject}
      onCloseTab={onCloseTab}
      onOpenMaterial={s.open.projectMaterial}
      onOpenHit={s.open.semanticHit}
      onOpenSettings={s.open.settings}
      onError={(message) => s.setError(message)}
      onNotice={s.setNotice}
      renderTab={renderCreativeTab}
    />
  );
}
