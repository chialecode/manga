import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, Clock, EyeOff, FolderKanban, FolderOpen, LayoutGrid, Library, List, MessageSquarePlus, Plus, RotateCcw, Search, SquareStack } from "lucide-react";
import {
  contextKey, isCoverView, itemTypeOfView, type ContextId, type ObjectListKind, type RailView, type SidebarGroup, type SidebarItem, type SidebarItemType, type SidebarLeafItem, type SidebarSection, type SidebarWorkspaceEntry, type WorkspaceView,
} from "@manga/contracts";
import type { WorkspaceTab } from "@manga/contracts/workspace-state";
import type { WorkMediaKind } from "./lib/works.ts";
import type { MessageKey } from "@manga/i18n";
import { InlineRename } from "./components/inline-rename.tsx";
import { Modal } from "./components/modal.tsx";
import { attempt } from "./lib/api.ts";
import { portraitCoverRatio, useCovers } from "./lib/covers.ts";
import { OBJECT_SPEC } from "./lib/object-kinds.ts";
import { CoverImage } from "./pages/work-card.tsx";
import { sectionKey, shownOf, useRail, useSidebarData } from "./sidebar-data.ts";
import { ContextMenu, type ContextItem } from "./workspace/context-menu.tsx";
import { useWorkspaceValue } from "./workspace/context.tsx";
import { useServices, type Openers } from "./workspace/services.tsx";

/** The management entry of a feature view (the sidebar's entry and the empty view's button): the shelf of a medium, the records, the objects, the downloads. */
export function manageAction(view: WorkspaceView, open: Openers): (() => void) | null {
  if (view === "conversation") return () => open.records({ type: "conversation" });
  if (view === "note") return () => open.records({ type: "note" });
  if (view === "novel" || view === "comic" || view === "video") return () => open.library(view);
  if (view === "whiteboard" || view === "mindmap" || view === "draft" || view === "roughcut") return () => open.objects(view);
  if (view === "downloads") return () => open.downloads();
  return null;
}

/** The words for a kind of thing and for a view (the rail's own labels). */
export const VIEW_LABEL: Record<RailView, MessageKey> = {
  home: "nav.home",
  conversation: "nav.conversation",
  novel: "nav.novel",
  comic: "nav.comic",
  video: "nav.video",
  note: "nav.note",
  whiteboard: "nav.whiteboard",
  mindmap: "nav.mindmap",
  draft: "nav.draft",
  roughcut: "nav.roughcut",
  downloads: "nav.downloads",
};
const EMPTY_KEY: Record<SidebarItemType | "download", MessageKey> = {
  conversation: "sidebar.empty.conversation",
  novel: "sidebar.empty.novel",
  comic: "sidebar.empty.comic",
  video: "sidebar.empty.video",
  note: "sidebar.empty.note",
  whiteboard: "sidebar.empty.whiteboard",
  mindmap: "sidebar.empty.mindmap",
  draft: "sidebar.empty.draft",
  roughcut: "sidebar.empty.roughcut",
  download: "sidebar.empty.download",
};
const OBJECT_VIEWS: readonly RailView[] = ["whiteboard", "mindmap", "draft", "roughcut"];
const isObjectView = (view: RailView): view is ObjectListKind => (OBJECT_VIEWS as readonly string[]).includes(view);
const isMediaType = (type: SidebarItem["type"]): type is "novel" | "comic" | "video" => type === "novel" || type === "comic" || type === "video";
const TIP_MS = 450;

/** The Home mixed-list pill: works (and merged "最近" works) keep the medium label, while standalone episodes show 剧集/单话/分卷. */
export function sidebarPillKey(item: SidebarLeafItem): MessageKey {
  if (item.open.kind === "resource" && !item.key.startsWith("work:") && isMediaType(item.type)) {
    return `sidebar.pill.episode.${item.type}` as MessageKey;
  }
  return VIEW_LABEL[(item.type === "download" ? "downloads" : item.type) as RailView];
}

type Target = { kind: "project"; contextId: string; name: string } | { kind: "item"; item: SidebarLeafItem };
type Renaming = { type: "project" | "conversation" | "object"; id: string; objectKind?: ObjectListKind; text: string };
type Tip = { item: SidebarLeafItem; left: number; top: number };

const str = (value: unknown) => (typeof value === "string" ? value : "");
export type TabShowsOptions = {
  /** Whether the active context's rendered items already contain an explicit resource row for the focused reader tab. */
  hasExplicitResource?: boolean;
};

/** Whether a tab shows a thing of the sidebar: the row of what is in front of the main area is marked (A-107). A work of "最近" is shown by any of its resources. */
export function tabShows(
  tab: Pick<WorkspaceTab, "kind" | "target"> | undefined,
  item: SidebarLeafItem,
  currentContext?: ContextId,
  options?: TabShowsOptions,
): boolean {
  if (!tab) return false;
  if (currentContext !== undefined && contextKey(item.contextId) !== contextKey(currentContext)) return false;
  const target = tab.target ?? {};
  const { open } = item;
  switch (open.kind) {
    case "conversation": return tab.kind === "conversation" && str(target.sessionId) === open.id;
    case "resource": return tab.kind === "reader" && (str(target.resourceId) === open.id || (item.key.startsWith("work:") && Boolean(open.workId) && str(target.workId) === open.workId));
    case "work":
      if (tab.kind === "library" && str(target.page) === "work" && str(target.workId) === open.id) return true;
      return options?.hasExplicitResource === false && tab.kind === "reader" && Boolean(open.id) && str(target.workId) === open.id;
    case "note": return tab.kind === "note" && str(target.objectId) === open.id;
    case "download": case "project": return false;
    default: return tab.kind === open.kind && str(target.objectId) === open.id;
  }
}

/**
 * One view of the single-workspace sidebar (A-99, A-153, 交互设计 2.10):
 * - Top workspace switcher ("最近" and active projects ordered by most recent use).
 * - Inside the active workspace, an upper section ("仅本项目" / "不属于作品") and a lower section ("作品") separated by a divider.
 * - Works expand 1 level to list all notes about that work (and, in "最近", its work conversations).
 * - Feature views filter the same workspace tree; "最近" includes a "已隐藏 N 部" footer to restore hidden works.
 */
export function Sidebar(props: { view: RailView; variant: "dock" | "card"; onDone?: () => void }) {
  const s = useServices();
  const { t } = s;
  const { view } = props;
  const { rail, change } = useRail();
  const { data, status, more, loadMore, collapse, reload } = useSidebarData(view);
  const display = isCoverView(view) ? (rail.display[view] ?? "cover") : "list";
  const focusedTab = useWorkspaceValue((c) => c.focusedTab());
  const current = s.currentContext;
  const currentKey = contextKey(current);
  const activeGroup: SidebarGroup | undefined = data?.groups[0];
  const activeContextId: ContextId = activeGroup ? activeGroup.contextId : current;
  const activeKey = contextKey(activeContextId) || "recent";
  const activeResourceId = focusedTab?.kind === "reader" ? str(focusedTab.target?.resourceId) : "";
  const hasExplicitResource = Boolean(
    activeResourceId && activeGroup?.sections.some((section) =>
      shownOf(section, more[sectionKey(view, activeGroup.contextId, section.type)]).items.some(
        (entry) => entry.open.kind === "resource" && entry.open.id === activeResourceId,
      )),
  );
  const shows = (item: SidebarLeafItem) => contextKey(item.contextId) === currentKey && tabShows(focusedTab, item, current, { hasExplicitResource });
  const coverIds = display === "cover" ? (activeGroup?.sections ?? []).flatMap((section) => shownOf(section, more[sectionKey(view, activeGroup!.contextId, section.type)]).items.map((item) => item.coverId)) : [];
  const cover = useCovers(coverIds, "grid");
  const coverRatio = display === "cover" ? portraitCoverRatio(coverIds, "grid", 4 / 3) : 4 / 3;
  const coverStyle = coverRatio !== 4 / 3 ? { aspectRatio: `1 / ${coverRatio}` } : undefined;
  const own = itemTypeOfView(view);

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const [expandedWorks, setExpandedWorks] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<{ x: number; y: number; target: Target } | null>(null);
  const [chooser, setChooser] = useState<{ x: number; y: number; kind: ObjectListKind } | null>(null);
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [asking, setAsking] = useState<SidebarLeafItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);
  const tipTimer = useRef<number | undefined>(undefined);
  const switcherRef = useRef<HTMLDivElement>(null);
  const switcherBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => () => window.clearTimeout(tipTimer.current), []);
  useEffect(() => {
    setSwitcherOpen(false);
    setHiddenOpen(false);
  }, [currentKey, view]);

  useEffect(() => {
    if (!switcherOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(event.target as Node)) setSwitcherOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setSwitcherOpen(false);
        switcherBtnRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [switcherOpen]);

  const defaultExpanded = view === "note" || view === "conversation";
  const isWorkExpanded = (item: SidebarItem): boolean => {
    const key = `${activeKey}|${view}|${item.key}`;
    const explicit = expandedWorks[key];
    if (explicit !== undefined) return explicit;
    if (defaultExpanded) return true;
    return (item.children ?? []).some((child) => shows(child));
  };
  const toggleWork = (item: SidebarItem) => {
    const key = `${activeKey}|${view}|${item.key}`;
    setExpandedWorks((prev) => ({ ...prev, [key]: !isWorkExpanded(item) }));
  };

  const done = () => props.onDone?.();
  /**
   * Opens a thing in the active workspace; a card goes first, so it is not left standing over what opens. The home opens a conversation or a note
   * at its place, with the thing in the right dock (A-148, A-153); feature views and "在后台打开" open it in the main area.
   */
  const open = (item: SidebarLeafItem, options?: { background?: boolean }) => {
    done();
    const found = { open: item.open, contextId: item.contextId, title: item.title };
    if (view === "home" && item.open.place && !options?.background) { void s.open.atPlace(found); return; }
    void s.open.item(found, options);
  };

  const workspaces: SidebarWorkspaceEntry[] = data?.workspaces ?? [
    { contextId: null, kind: "recent", name: t("sidebar.recent"), lastActivityAt: null },
  ];
  const projects = workspaces.filter((entry) => entry.kind === "project");
  const activeWorkspace = workspaces.find((entry) => contextKey(entry.contextId) === contextKey(activeContextId))
    ?? (activeGroup ? { contextId: activeGroup.contextId, kind: activeGroup.kind, name: activeGroup.name, lastActivityAt: null } : { contextId: null, kind: "recent" as const, name: t("sidebar.recent"), lastActivityAt: null });

  // ---------------------------------------------------------------------------------------------------------------------- the entries
  type Entry = { id: string; testId: string; label: string; icon: ReactNode; run: (event: ReactMouseEvent<HTMLButtonElement>) => void };
  const entries: Entry[] = [];
  const entry = (id: string, testId: string, label: string, icon: ReactNode, run: Entry["run"]) => entries.push({ id, testId, label, icon, run });
  const newConversation = () => { done(); void s.open.newConversation(); };
  if (view === "conversation") {
    if (s.facets.has("agent")) entry("new-conversation", "sidebar-new-conversation", t("sidebar.newConversation"), <MessageSquarePlus size={16} aria-hidden="true" />, newConversation);
  }
  if (view === "home") {
    if (s.facets.has("library") || s.facets.has("inventory")) entry("library", "sidebar-entry-library", t("sidebar.entry.library"), <Library size={16} aria-hidden="true" />, () => { done(); s.open.library("overview"); });
    if (s.facets.has("projects")) entry("projects", "sidebar-entry-projects", t("sidebar.entry.projects"), <FolderKanban size={16} aria-hidden="true" />, () => { done(); void s.open.project(null); });
  } else {
    if (isObjectView(view)) {
      entry("new-object", "sidebar-new-object", t(`sidebar.new.${view}` as MessageKey), <Plus size={16} aria-hidden="true" />, (event) => void createObject(view, event.currentTarget));
    }
    const manage = manageAction(view, s.open);
    if (manage) entry("manage", "sidebar-manage", t(`sidebar.manage.${view}` as MessageKey), <SquareStack size={16} aria-hidden="true" />, () => { done(); manage(); });
  }

  async function createObject(kind: ObjectListKind, anchor: HTMLElement) {
    if (current) { done(); await s.open.createObject(kind, current); return; }
    const rect = anchor.getBoundingClientRect();
    if (projects.length === 0) { s.setNotice(t("sidebar.noProjects")); return; }
    setChooser({ x: rect.left, y: rect.bottom + 2, kind });
  }

  // ------------------------------------------------------------------------------------------------------------------------- changes
  async function commitRename(target: Renaming, text: string) {
    setRenaming(null);
    const result = target.type === "project"
      ? await attempt("project.update", { projectId: target.id, name: text })
      : target.type === "conversation"
        ? await attempt("conversation.rename", { sessionId: target.id, title: text })
        : await attempt(OBJECT_SPEC[target.objectKind!].rename, { [OBJECT_SPEC[target.objectKind!].idField]: target.id, title: text });
    if (!result.ok) { s.setError(result.error.message); return; }
    if (target.type === "conversation") s.conversationsChanged(); else s.changedProjects();
  }

  async function archive(contextId: string, name: string) {
    const result = await attempt("project.update", { projectId: contextId, status: "archived" });
    if (!result.ok) { s.setError(result.error.message); return; }
    s.changedProjects();
    if (contextId === current) await s.open.switchContext(null);
    s.setNotice(t("sidebar.archived", { name }));
  }

  async function move(item: SidebarLeafItem, contextId: ContextId) {
    const result = await attempt("conversation.move", { sessionId: item.open.id, contextId });
    if (!result.ok) { s.setError(result.error.message); return; }
    s.conversationsChanged();
  }

  async function removeFromProject(item: SidebarLeafItem) {
    if (!item.contextId || !item.materialId) return;
    const result = await attempt("project.removeMaterial", { projectId: item.contextId, materialId: item.materialId });
    if (!result.ok) { s.setError(result.error.message); return; }
    s.changedProjects();
    s.setNotice(t("sidebar.removed", { name: item.contextName ?? "", title: item.title }));
  }

  async function hideFromRecent(item: SidebarLeafItem) {
    const result = await attempt<{ key: string; dismissedAt: string; previousDismissedAt: string | null }>("workspace.dismissRecent", { key: item.key });
    if (!result.ok) { s.setError(result.error.message); return; }
    reload();
    const { previousDismissedAt } = result.value;
    s.setNotice(t("sidebar.hiddenFromRecent", { title: item.title }), {
      label: t("menu.undo"),
      onClick: () => {
        void attempt("workspace.undismissRecent", { key: item.key, previousDismissedAt }).then((undone) => {
          if (!undone.ok) { s.setError(undone.error.message); return; }
          reload();
        });
      },
    });
  }

  async function restoreHidden(item: SidebarLeafItem) {
    const result = await attempt("workspace.undismissRecent", { key: item.key });
    if (!result.ok) { s.setError(result.error.message); return; }
    if ((data?.hiddenRecent?.total ?? 0) <= 1) setHiddenOpen(false);
    reload();
    s.setNotice(t("sidebar.hiddenRestored", { title: item.title }));
  }

  async function remove() {
    if (!asking) return;
    setBusy(true);
    const item = asking;
    const objectKind = (OBJECT_VIEWS as readonly string[]).includes(item.open.kind) ? (item.open.kind as ObjectListKind) : null;
    const result = objectKind
      ? await attempt(OBJECT_SPEC[objectKind].delete, { [OBJECT_SPEC[objectKind].idField]: item.open.id })
      : await attempt<{ removed: string[]; skipped: Array<{ reason?: string }> }>("conversation.delete", { sessionIds: [item.open.id] });
    setBusy(false);
    setAsking(null);
    if (!result.ok) { s.setError(result.error.message); return; }
    if (objectKind) { s.changedProjects(); return; }
    const value = result.value as { removed: string[]; skipped?: Array<{ reason?: string }> };
    const running = (value.skipped ?? []).filter((entry) => entry.reason === "running").length;
    if (value.removed.length) s.setNotice(t("records.conv.done", { count: value.removed.length }));
    else if (running) s.setNotice(t("records.conv.skipped", { count: running }));
    s.conversationsChanged();
  }

  function menuItems(target: Target): ContextItem[] {
    if (target.kind === "project") {
      return [
        { id: "open", label: t("sidebar.menu.home"), onSelect: () => { done(); void s.open.project(target.contextId); } },
        { id: "rename", label: t("sidebar.menu.rename"), onSelect: () => setRenaming({ type: "project", id: target.contextId, text: target.name }) },
        { id: "archive", label: t("sidebar.menu.archive"), onSelect: () => void archive(target.contextId, target.name) },
      ];
    }
    const item = target.item;
    if (item.type === "conversation") {
      const items: ContextItem[] = [
        { id: "open", label: t("sidebar.menu.open"), onSelect: () => open(item) },
        { id: "rename", label: t("sidebar.menu.rename"), onSelect: () => setRenaming({ type: "conversation", id: item.open.id, text: item.title }) },
      ];
      if (item.open.general) {
        const targets: Array<{ id: ContextId; name: string }> = [{ id: null, name: t("sidebar.recent") }, ...projects.map((entry) => ({ id: entry.contextId, name: entry.name }))];
        targets.filter((place) => place.id !== item.contextId).slice(0, 12).forEach((place, index) => {
          items.push({ id: `move-${index}`, label: t("sidebar.menu.moveTo", { name: place.name }), separatorBefore: index === 0, onSelect: () => void move(item, place.id) });
        });
      }
      items.push({ id: "delete", label: t("sidebar.menu.delete"), danger: true, separatorBefore: true, onSelect: () => setAsking(item) });
      return items;
    }
    const items: ContextItem[] = [
      { id: "open", label: t("sidebar.menu.openItem"), onSelect: () => open(item) },
      { id: "background", label: t("sidebar.menu.openBehind"), onSelect: () => open(item, { background: true }) },
    ];
    const workId = item.open.kind === "work" ? null : item.key.startsWith("work:") ? item.open.workId ?? null : null;
    if (workId) items.push({ id: "work-page", label: t("sidebar.menu.workPage"), onSelect: () => { done(); s.open.work(workId, { kind: (item.open.mediaKind ?? null) as WorkMediaKind | null, title: item.title }); } });
    if (isObjectView(item.type as RailView)) {
      items.push({ id: "rename", label: t("sidebar.menu.rename"), separatorBefore: true, onSelect: () => setRenaming({ type: "object", id: item.open.id, objectKind: item.type as ObjectListKind, text: item.title }) });
      items.push({ id: "delete", label: t("sidebar.menu.deleteObject"), danger: true, onSelect: () => setAsking(item) });
    } else if (item.materialId && item.contextId) {
      items.push({ id: "remove", label: t("sidebar.menu.removeFromProject"), separatorBefore: true, onSelect: () => void removeFromProject(item) });
    } else if (item.contextId === null && (item.type === "novel" || item.type === "comic" || item.type === "video")) {
      items.push({ id: "remove-recent", label: t("sidebar.menu.removeFromRecent"), separatorBefore: true, onSelect: () => void hideFromRecent(item) });
    }
    return items;
  }

  const onMenu = (event: ReactMouseEvent, target: Target) => { event.preventDefault(); setTip(null); setMenu({ x: event.clientX, y: event.clientY, target }); };
  const closeMenu = useCallback(() => setMenu(null), []);

  // ------------------------------------------------------------------------------------------------------------------- the info card
  const tipOn = (item: SidebarLeafItem, element: HTMLElement) => {
    window.clearTimeout(tipTimer.current);
    tipTimer.current = window.setTimeout(() => {
      const rect = element.getBoundingClientRect();
      const left = rect.right + 8 + 280 > window.innerWidth ? Math.max(8, rect.left - 288) : rect.right + 8;
      setTip({ item, left, top: Math.max(8, Math.min(rect.top, window.innerHeight - 120)) });
    }, TIP_MS);
  };
  const tipOff = () => { window.clearTimeout(tipTimer.current); setTip(null); };

  // ------------------------------------------------------------------------------------------------------------------------ the rows
  const progressText = (item: SidebarLeafItem): string | null => {
    if (item.type !== "novel" && item.type !== "comic" && item.type !== "video") return null;
    const progress = item.progress;
    if (!progress) return t("sidebar.progress.none");
    if (progress.episode) return t("sidebar.progress.episode", { episode: progress.episode });
    return t(item.type === "video" ? "sidebar.progress.watched" : "sidebar.progress.read", { n: progress.percent ?? 0 });
  };
  const rowProps = (item: SidebarLeafItem) => ({
    "data-testid": item.type === "conversation" ? `session-open-${item.open.id}` : `sidebar-item-${item.open.kind}-${item.open.id}`,
    "data-opens": true,
    "data-active": item.running,
    "data-type": item.type,
    "aria-current": shows(item) ? ("true" as const) : undefined,
    onClick: () => open(item),
    onAuxClick: (event: ReactMouseEvent) => { if (event.button === 1) { event.preventDefault(); open(item, { background: true }); } },
    onMouseDown: (event: ReactMouseEvent) => { if (event.button === 1) event.preventDefault(); },
    onContextMenu: (event: ReactMouseEvent) => onMenu(event, { kind: "item", item }),
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
        event.preventDefault();
        setTip(null);
        const rect = event.currentTarget.getBoundingClientRect();
        setMenu({ x: Math.round(rect.left + Math.min(24, rect.width / 2)), y: Math.round(rect.bottom), target: { kind: "item", item } });
      }
    },
    onMouseEnter: (event: ReactMouseEvent<HTMLElement>) => tipOn(item, event.currentTarget),
    onMouseLeave: tipOff,
    onFocus: tipOff,
  });

  function renderLeafRow(item: SidebarLeafItem) {
    const isRenaming = renaming && ((renaming.type === "conversation" && item.type === "conversation") || (renaming.type === "object" && renaming.objectKind === item.type)) && renaming.id === item.open.id;
    const progress = own ? progressText(item) : null;
    if (isRenaming) {
      return (
        <InlineRename
          initialValue={renaming.text}
          formClassName="sidebar-rename"
          ariaLabel={t(item.type === "conversation" ? "sidebar.rename.conversation" : "objects.name")}
          testId="sidebar-rename"
          maxLength={200}
          onCommit={(text) => commitRename(renaming, text)}
          onCancel={() => setRenaming(null)}
        />
      );
    }
    return (
      <button type="button" className="sidebar-row" {...rowProps(item)}>
        <span className="truncate">{item.title}</span>
        {item.autoAdded ? <span className="sidebar-auto-badge" data-testid="sidebar-auto-badge">{t("sidebar.autoAdded")}</span> : null}
        {/* The kind pill appears on mixed views (Home), never on single-kind feature views (A-103). */}
        {own ? null : <span className="sidebar-pill" data-testid="sidebar-pill">{t(sidebarPillKey(item))}</span>}
        {progress ? <span className="sidebar-row-note">{progress}</span> : null}
        {item.running ? <span className="tab-mark" data-mark="running" role="img" aria-label={t("tab.mark.running")} /> : null}
      </button>
    );
  }

  function renderItem(item: SidebarItem, allowExpand = false) {
    const children = allowExpand ? (item.children ?? []) : [];
    const hasChildren = children.length > 0;
    const expanded = hasChildren && isWorkExpanded(item);
    const expandId = item.open.workId ?? item.open.id;
    return (
      <li key={item.key} className={allowExpand ? "sidebar-tree-item" : undefined}>
        {allowExpand ? (
          <div className="sidebar-tree-row">
            {hasChildren ? (
              <button
                type="button"
                className="sidebar-expand"
                data-testid={`work-expand-${expandId}`}
                aria-expanded={expanded}
                aria-label={t(expanded ? "sidebar.collapse" : "sidebar.expand", { name: item.title })}
                title={t(expanded ? "sidebar.collapse" : "sidebar.expand", { name: item.title })}
                onClick={() => toggleWork(item)}
              >
                {expanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
              </button>
            ) : (
              <span className="sidebar-expand-spacer" aria-hidden="true" />
            )}
            {renderLeafRow(item)}
          </div>
        ) : renderLeafRow(item)}
        {expanded ? (
          <ul className="sidebar-children" data-testid={`work-children-${expandId}`}>
            {children.map((child) => (
              <li key={child.key}>{renderLeafRow(child)}</li>
            ))}
          </ul>
        ) : null}
      </li>
    );
  }

  /** A thing of a medium as a cover (A-105): the cover, the name in at most two lines, and how far the person got. */
  function renderCover(item: SidebarItem) {
    const progress = progressText(item) ?? "";
    const autoLabel = item.autoAdded ? t("sidebar.autoAdded") : "";
    return (
      <li key={item.key}>
        <button type="button" className="sidebar-cover" aria-label={autoLabel ? `${item.title}，${autoLabel}，${progress}` : `${item.title}，${progress}`} {...rowProps(item)}>
          <span className="sidebar-cover-image" style={coverStyle}>
            <CoverImage url={cover(item.coverId)} coverId={item.coverId} kind={item.type as "novel" | "comic" | "video"} title={item.title} />
            {autoLabel ? <span className="sidebar-cover-badge" data-testid="sidebar-auto-badge">{autoLabel}</span> : null}
          </span>
          <span className="sidebar-cover-title">{item.title}</span>
          <span className="sidebar-cover-note">{progress}</span>
        </button>
      </li>
    );
  }

  function emptyMessageFor(group: SidebarGroup, section: SidebarSection): string {
    if (section.type === "works") {
      if (own && isMediaType(own)) return t(EMPTY_KEY[own]);
      return t("sidebar.empty.works");
    }
    if (section.type === "workspace") {
      if (own && !isMediaType(own)) return t(EMPTY_KEY[own]);
      return t(group.kind === "project" ? "sidebar.empty.projectOnly" : "sidebar.empty.unattached");
    }
    if (section.type === "all") return t("sidebar.empty.all");
    return t(EMPTY_KEY[section.type]);
  }

  function renderSection(group: SidebarGroup, section: SidebarSection, showHeading: boolean) {
    const added = more[sectionKey(view, group.contextId, section.type)];
    const shown = shownOf(section, added);
    const rest = section.total - shown.items.length;
    const isWorks = section.type === "works";
    const covers = isWorks && display === "cover";
    const allowExpand = isWorks && !covers;
    const heading = isWorks
      ? t("sidebar.section.works")
      : t(group.kind === "project" ? "sidebar.section.projectOnly" : "sidebar.section.unattached");
    return (
      <section key={section.type} className="sidebar-section" data-testid={`sidebar-section-${section.type}`}>
        {showHeading ? <h2 className="sidebar-section-heading" data-testid={`sidebar-heading-${section.type}`}>{heading}</h2> : null}
        {section.loaded && section.total === 0 ? <p className="sidebar-empty" data-testid={`sidebar-empty-${section.type}`}>{emptyMessageFor(group, section)}</p> : null}
        {section.loaded ? (
          <>
            <ul className={covers ? "sidebar-covers" : "sidebar-rows sidebar-rows-flat"} data-testid={covers ? "sidebar-covers" : undefined}>
              {shown.items.map((item) => (covers ? renderCover(item) : renderItem(item, allowExpand)))}
            </ul>
            {(shown.next !== null && rest > 0) || added ? (
              <div className="sidebar-more-row">
                {shown.next !== null && rest > 0 ? <button type="button" className="sidebar-more" data-testid={`sidebar-more-${section.type}`} onClick={() => void loadMore(group.contextId, section.type, shown.next)}>{t("sidebar.more", { n: rest })}</button> : null}
                {added ? <button type="button" className="sidebar-more" data-testid={`sidebar-less-${section.type}`} onClick={() => collapse(group.contextId, section.type)}>{t("sidebar.less")}</button> : null}
              </div>
            ) : null}
          </>
        ) : <p className="sidebar-empty">{section.total} · {t("sidebar.loading")}</p>}
      </section>
    );
  }

  function selectWorkspace(entry: SidebarWorkspaceEntry) {
    setSwitcherOpen(false);
    done();
    void s.open.switchContext(entry.contextId);
  }

  const hiddenRecent = activeContextId === null && view !== "downloads" ? data?.hiddenRecent ?? null : null;
  const body = (() => {
    if (!data) {
      return status === "error"
        ? <button type="button" className="sidebar-retry" data-testid="sidebar-retry" onClick={reload}>{t("sidebar.failed")}</button>
        : <p className="sidebar-empty" role="status" data-testid="sidebar-loading">{t("sidebar.loading")}</p>;
    }
    if (view === "downloads") {
      const downloads = data.downloads;
      const shown = downloads ? shownOf(downloads, more[sectionKey(view, null, "download")]) : { items: [], next: null };
      return (
        <section className="sidebar-group" data-testid="sidebar-downloads">
          {downloads && downloads.total === 0 ? <p className="sidebar-empty" data-testid="sidebar-empty-downloads">{t("sidebar.empty.download")}</p> : null}
          <ul className="sidebar-rows sidebar-rows-flat">
            {shown.items.map((item) => renderItem(item, false))}
            {downloads && shown.next !== null && downloads.total > shown.items.length ? <li><button type="button" className="sidebar-more" data-testid="sidebar-more-downloads" onClick={() => void loadMore(null, "download", shown.next)}>{t("sidebar.more", { n: downloads.total - shown.items.length })}</button></li> : null}
          </ul>
        </section>
      );
    }
    if (!activeGroup) return <p className="sidebar-empty" data-testid="sidebar-empty-all">{t("sidebar.empty.all")}</p>;
    const hasSplit = activeGroup.sections.length > 1;
    return (
      <div className="sidebar-workspace-body" data-testid={`workspace-body-${activeKey}`} data-context={activeKey}>
        {activeGroup.sections.length === 0 ? <p className="sidebar-empty" data-testid="sidebar-empty-all">{t("sidebar.empty.all")}</p> : activeGroup.sections.map((section, index) => (
          <div key={section.type}>
            {index > 0 ? <hr className="sidebar-divider" data-testid="sidebar-divider" /> : null}
            {renderSection(activeGroup, section, hasSplit)}
          </div>
        ))}
      </div>
    );
  })();

  const viewName = t(VIEW_LABEL[view]);
  const isActiveProject = activeWorkspace.kind === "project" && Boolean(activeWorkspace.contextId);
  return (
    <div className="sidebar" data-testid="sidebar" data-view={view} data-variant={props.variant} data-context={activeKey} onScroll={tipOff}>
      <div className="sidebar-head">
        <h1 className="sidebar-title" data-testid="sidebar-title">{viewName}</h1>
        <span className="flex-1" />
        {isCoverView(view) ? (
          <button
            type="button"
            className="shell-icon"
            data-testid="sidebar-display"
            data-display={display}
            aria-label={t(display === "cover" ? "sidebar.display.list" : "sidebar.display.cover")}
            title={t(display === "cover" ? "sidebar.display.list" : "sidebar.display.cover")}
            onClick={() => change({ display: { [view]: display === "cover" ? "list" : "cover" } })}
          >
            {display === "cover" ? <List size={17} aria-hidden="true" /> : <LayoutGrid size={17} aria-hidden="true" />}
          </button>
        ) : null}
        <button type="button" className="shell-icon" data-testid="sidebar-search" aria-label={t("sidebar.search")} title={t("sidebar.search")} onClick={() => { done(); s.open.search(undefined, view === "home" || view === "downloads" ? null : view); }}><Search size={17} aria-hidden="true" /></button>
      </div>

      {view !== "downloads" ? (
        <div className="sidebar-workspace-bar" ref={switcherRef}>
          {renaming?.type === "project" ? (
            <InlineRename
              initialValue={renaming.text}
              formClassName="sidebar-rename"
              ariaLabel={t("sidebar.rename.project")}
              testId="sidebar-rename"
              maxLength={120}
              onCommit={(text) => commitRename(renaming, text)}
              onCancel={() => setRenaming(null)}
            />
          ) : (
            <button
              ref={switcherBtnRef}
              type="button"
              className="sidebar-switcher"
              data-testid="workspace-switcher"
              data-context={activeKey}
              aria-haspopup="menu"
              aria-expanded={switcherOpen}
              aria-label={`${t("sidebar.workspace.switch")}：${activeWorkspace.name}`}
              title={activeWorkspace.name}
              onClick={() => setSwitcherOpen((openNow) => !openNow)}
              onContextMenu={isActiveProject ? (event) => onMenu(event, { kind: "project", contextId: activeWorkspace.contextId!, name: activeWorkspace.name }) : undefined}
            >
              {isActiveProject ? <FolderOpen size={15} aria-hidden="true" /> : <Clock size={15} aria-hidden="true" />}
              <span className="truncate" data-testid="workspace-switcher-label">{activeWorkspace.name}</span>
              <ChevronDown size={14} className="sidebar-switcher-caret" aria-hidden="true" />
            </button>
          )}
          {s.facets.has("projects") ? (
            <button type="button" className="sidebar-group-add" data-testid="sidebar-new-project" aria-label={t("sidebar.newProject")} title={t("sidebar.newProject")} onClick={() => { setSwitcherOpen(false); done(); s.open.newProject(); }}><Plus size={14} aria-hidden="true" /></button>
          ) : null}
          {switcherOpen ? (
            <div className="sidebar-switcher-menu" role="menu" aria-label={t("sidebar.workspace.options")} data-testid="workspace-switcher-menu">
              <button
                type="button"
                role="menuitem"
                className="sidebar-switcher-option"
                data-testid="workspace-option-recent"
                data-current={activeContextId === null ? "true" : "false"}
                aria-current={activeContextId === null ? "true" : undefined}
                onClick={() => selectWorkspace(workspaces[0] ?? { contextId: null, kind: "recent", name: t("sidebar.recent"), lastActivityAt: null })}
              >
                <Clock size={14} aria-hidden="true" />
                <span className="truncate">{t("sidebar.recent")}</span>
                {activeContextId === null ? <Check size={13} className="sidebar-switcher-check" aria-hidden="true" /> : null}
              </button>
              {s.facets.has("projects") ? (
                <>
                  <div className="sidebar-switcher-sep" role="separator" />
                  <p className="sidebar-switcher-heading">{t("sidebar.projects")}</p>
                  {projects.length === 0 ? (
                    <p className="sidebar-switcher-empty" data-testid="sidebar-no-projects">{t("sidebar.noProjects")}</p>
                  ) : projects.map((project) => {
                    const selected = project.contextId === activeContextId;
                    return (
                      <button
                        key={project.contextId}
                        type="button"
                        role="menuitem"
                        className="sidebar-switcher-option"
                        data-testid={`workspace-option-${project.contextId}`}
                        data-current={selected ? "true" : "false"}
                        aria-current={selected ? "true" : undefined}
                        onClick={() => selectWorkspace(project)}
                        onContextMenu={(event) => { setSwitcherOpen(false); onMenu(event, { kind: "project", contextId: project.contextId!, name: project.name }); }}
                      >
                        <FolderOpen size={14} aria-hidden="true" />
                        <span className="truncate">{project.name}</span>
                        {selected ? <Check size={13} className="sidebar-switcher-check" aria-hidden="true" /> : null}
                      </button>
                    );
                  })}
                  <div className="sidebar-switcher-sep" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    className="sidebar-switcher-option sidebar-switcher-add"
                    data-testid="workspace-option-new"
                    onClick={() => { setSwitcherOpen(false); done(); s.open.newProject(); }}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>{t("sidebar.newProject")}</span>
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {entries.length ? (
        <div className="sidebar-actions" data-testid="sidebar-entries">
          {entries.map((item) => <button key={item.id} type="button" className="sidebar-action" data-testid={item.testId} onClick={item.run}>{item.icon}{item.label}</button>)}
        </div>
      ) : null}

      <div className="sidebar-scroll" data-testid="sidebar-scroll" onScroll={tipOff}>{body}</div>

      {hiddenRecent && hiddenRecent.total > 0 ? (
        <div className="sidebar-hidden-footer" data-testid="sidebar-hidden-footer">
          {hiddenOpen ? (
            <div className="sidebar-hidden-popover" data-testid="sidebar-hidden-list">
              <p className="sidebar-hidden-title">{t("sidebar.hiddenTitle")}</p>
              <ul className="sidebar-hidden-items">
                {hiddenRecent.items.map((item) => (
                  <li key={item.key} className="sidebar-hidden-row">
                    <span className="truncate">{item.title}</span>
                    <button
                      type="button"
                      className="link-button sidebar-hidden-restore"
                      data-testid={`sidebar-hidden-restore-${item.key}`}
                      onClick={() => void restoreHidden(item)}
                    >
                      <RotateCcw size={12} aria-hidden="true" />
                      <span>{t("sidebar.hiddenRestore")}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <button
            type="button"
            className="sidebar-hidden-toggle"
            data-testid="sidebar-hidden-toggle"
            aria-expanded={hiddenOpen}
            onClick={() => setHiddenOpen((openNow) => !openNow)}
          >
            <EyeOff size={13} aria-hidden="true" />
            <span>{t("sidebar.hiddenCount", { n: hiddenRecent.total })}</span>
          </button>
        </div>
      ) : null}

      {tip ? (
        <div className="sidebar-tip" role="tooltip" data-testid="sidebar-tip" style={{ left: tip.left, top: tip.top }}>
          <strong>{tip.item.title}</strong>
          {tip.item.detail && tip.item.type !== "download" ? <span>{tip.item.detail}</span> : null}
          {tip.item.type === "download" ? <span>{t("sidebar.card.download", { state: tip.item.detail ?? "" })}</span> : <span>{tip.item.contextId ? t("sidebar.card.project", { name: tip.item.contextName ?? "" }) : t("sidebar.card.recent")}</span>}
          {tip.item.updatedAt ? <span>{t("sidebar.card.updated", { time: s.i18n.formatDate(tip.item.updatedAt) })}</span> : null}
          {tip.item.autoAdded ? <span>{t("sidebar.card.autoAdded")}</span> : null}
          {tip.item.running ? <span>{t("sidebar.card.running")}</span> : null}
        </div>
      ) : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} label={menu.target.kind === "project" ? menu.target.name : menu.target.item.title} items={menuItems(menu.target)} onClose={closeMenu} testId="sidebar-menu" /> : null}
      {chooser ? (
        <ContextMenu
          x={chooser.x}
          y={chooser.y}
          label={t("sidebar.newWhere")}
          items={projects.slice(0, 20).map((project, index) => ({ id: `project-${index}`, label: project.name, onSelect: () => { done(); void s.open.createObject(chooser.kind, project.contextId!); } }))}
          onClose={() => setChooser(null)}
          testId="sidebar-choose-project"
        />
      ) : null}
      {asking ? (
        <Modal
          variant="dialog"
          testId="sidebar-delete-confirm"
          title={asking.type === "conversation" ? t("records.conv.confirm.title", { count: 1 }) : t("sidebar.deleteObject.title", { name: asking.title })}
          closeLabel={t("common.close")}
          onClose={() => { if (!busy) setAsking(null); }}
          footer={(
            <>
              <button type="button" className="secondary-button" data-testid="sidebar-delete-cancel" disabled={busy} onClick={() => setAsking(null)}>{t("common.cancel")}</button>
              <button type="button" className="danger-button" data-testid="sidebar-delete-ok" disabled={busy} onClick={() => void remove()}>{busy ? t("records.conv.confirm.working") : asking.type === "conversation" ? t("records.conv.confirm.ok") : t("whiteboard.deleteDo")}</button>
            </>
          )}
        >
          {asking.type === "conversation" ? (
            <div className="delete-entry">
              <p><strong>{asking.title}</strong></p>
              <section><h3>{t("records.conv.confirm.removesTitle")}</h3><p>{t("records.conv.confirm.removes")}</p><p>{t("records.conv.confirm.usage")}</p></section>
              <section><h3>{t("records.conv.confirm.keepsTitle")}</h3><p>{t("records.conv.confirm.keeps")}</p></section>
              <p><strong>{t("records.conv.confirm.irreversible")}</strong></p>
            </div>
          ) : <p>{t(OBJECT_SPEC[asking.type as ObjectListKind].confirm, { name: asking.title })}</p>}
        </Modal>
      ) : null}
    </div>
  );
}
