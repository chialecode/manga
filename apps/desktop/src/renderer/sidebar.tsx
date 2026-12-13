import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight, Clock, Download, Film, Folder, FolderKanban, FolderOpen, Gauge, Hourglass, Inbox, LayoutGrid, Library, List, MessageSquarePlus, PauseCircle, Plus, Search, Settings, Share2, SquareStack } from "lucide-react";
import {
  ACQUISITION_STATUS_FILTERS, CONVERSATION_SIDEBAR_FILTERS, contextKey, isCoverView, itemTypeOfView,
  type AcquisitionStatusFilter, type ContextId, type ConversationSidebarFilter, type NoteSidebarFilter, type ObjectListKind, type RailView, type SidebarGroup, type SidebarItem, type SidebarItemType, type SidebarSection, type WorkspaceView,
} from "@manga/contracts";
import type { WorkspaceTab } from "@manga/contracts/workspace-state";
import type { WorkMediaKind } from "./lib/works.ts";
import type { MessageKey } from "@manga/i18n";
import { InlineRename } from "./components/inline-rename.tsx";
import { Modal } from "./components/modal.tsx";
import { attempt } from "./lib/api.ts";
import { portraitCoverRatio, useCovers } from "./lib/covers.ts";
import { formatSpeedLimits } from "./lib/download-model.ts";
import { OBJECT_SPEC } from "./lib/object-kinds.ts";
import { CoverImage } from "./pages/work-card.tsx";
import { sectionKey, shownOf, useRail, useSidebarData, openKeysOf } from "./sidebar-data.ts";
import { ContextMenu, type ContextItem } from "./workspace/context-menu.tsx";
import { useWorkspaceValue } from "./workspace/context.tsx";
import { useServices, type Openers } from "./workspace/services.tsx";

/** The management entry of a feature view (the sidebar's entry and the empty view's button): the shelf of a medium, the records, the objects, the downloads. */
export function manageAction(view: WorkspaceView, open: Openers): (() => void) | null {
  if (view === "conversation") return () => open.records({ type: "conversation" });
  if (view === "note") return () => open.records({ type: "note" });
  if (view === "novel" || view === "comic" || view === "video") return () => open.library(view);
  if (view === "whiteboard" || view === "mindmap" || view === "draft" || view === "roughcut") return () => open.objects(view);
  if (view === "downloads") return () => open.downloads({ filter: "all", workId: null, tab: "tasks" });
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
export function sidebarPillKey(item: SidebarItem): MessageKey {
  if (item.open.kind === "resource" && !item.key.startsWith("work:") && isMediaType(item.type)) {
    return `sidebar.pill.episode.${item.type}` as MessageKey;
  }
  return VIEW_LABEL[(item.type === "download" ? "downloads" : item.type) as RailView];
}

type Target =
  | { kind: "project"; group: SidebarGroup }
  | { kind: "workGroup"; workId: string; name: string; mediaKind: string | null }
  | { kind: "item"; item: SidebarItem };
type Renaming = { type: "project" | "conversation" | "object"; id: string; objectKind?: ObjectListKind; text: string };
type Tip = { item: SidebarItem; left: number; top: number };

const str = (value: unknown) => (typeof value === "string" ? value : "");
export type TabShowsOptions = {
  /** Whether the active context's rendered items already contain an explicit resource row for the focused reader tab. */
  hasExplicitResource?: boolean;
};

/** Whether a tab shows a thing of the sidebar: the row of what is in front of the main area is marked (A-107). A work of "最近" is shown by any of its resources. */
export function tabShows(
  tab: Pick<WorkspaceTab, "kind" | "target"> | undefined,
  item: SidebarItem,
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
 * One view of the sidebar (A-99, A-157, 交互设计 2.10): the view's name and the search button, its own entries (the management tab, a new one),
 * then: on Home/media/objects, all active projects (collapsible folders, current context highlighted and open) and "最近"; on Note view, notes
 * grouped by work + bottom "随手记" with `全部 | 当前项目` filter; on Conversation view, flat recency timeline with `全部 | 项目 | 作品 | 自由`
 * filter and lightweight ownership badges. The same component fills the docked sidebar and the hover card (`variant`).
 */
export function Sidebar(props: { view: RailView; variant: "dock" | "card"; onDone?: () => void }) {
  const s = useServices();
  const { t } = s;
  const { view } = props;
  const { rail, change } = useRail();
  const current = s.currentContext;
  const currentKey = contextKey(current);
  const [noteFilter, setNoteFilter] = useState<NoteSidebarFilter>("all");
  const [convFilter, setConvFilter] = useState<ConversationSidebarFilter>("all");
  const [collapsedNoteGroups, setCollapsedNoteGroups] = useState<Record<string, boolean>>({});
  const effectiveNoteFilter: NoteSidebarFilter = current === null ? "all" : noteFilter;
  const { data, status, more, loadMore, collapse, reload } = useSidebarData(view, {
    noteFilter: effectiveNoteFilter,
    conversationFilter: convFilter,
  });
  const display = isCoverView(view) ? (rail.display[view] ?? "cover") : "list";
  const focusedTab = useWorkspaceValue((c) => c.focusedTab());
  const activeResourceId = focusedTab?.kind === "reader" ? str(focusedTab.target?.resourceId) : "";
  const currentGroup = (data?.groups ?? []).find((group) => (group.kind === "project" || group.kind === "recent") && contextKey(group.contextId) === currentKey);
  const hasExplicitResource = Boolean(
    activeResourceId && currentGroup?.sections.some((section) =>
      shownOf(section, more[sectionKey(view, currentGroup.contextId, section.type)]).items.some(
        (entry) => entry.open.kind === "resource" && entry.open.id === activeResourceId,
      )),
  );
  const shows = (item: SidebarItem) => (view === "note" || view === "conversation")
    ? tabShows(focusedTab, item, undefined, { hasExplicitResource })
    : contextKey(item.contextId) === currentKey && tabShows(focusedTab, item, current, { hasExplicitResource });
  const coverIds = display === "cover" ? (data?.groups ?? []).flatMap((group) => group.sections.flatMap((section) => shownOf(section, more[sectionKey(view, group.contextId, section.type)]).items.map((item) => item.coverId))) : [];
  const cover = useCovers(coverIds, "grid");
  const coverRatio = display === "cover" ? portraitCoverRatio(coverIds, "grid", 4 / 3) : 4 / 3;
  const coverStyle = coverRatio !== 4 / 3 ? { aspectRatio: `1 / ${coverRatio}` } : undefined;
  const own = itemTypeOfView(view);
  const [menu, setMenu] = useState<{ x: number; y: number; target: Target } | null>(null);
  const [chooser, setChooser] = useState<{ x: number; y: number; kind: ObjectListKind } | null>(null);
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [asking, setAsking] = useState<SidebarItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);
  const tipTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(tipTimer.current), []);

  const opened = openKeysOf(rail, view, current);
  const isOpen = (key: string) => opened.includes(key);
  const toggle = (key: string) => {
    const next = new Set(opened);
    if (next.has(key)) next.delete(key); else next.add(key);
    change({ open: { [view]: [...next] } });
  };

  const done = () => props.onDone?.();
  /**
   * Opens a thing in the context it belongs to; a card goes first, so it is not left standing over what opens. In Home, project items
   * (including project conversations) open directly in the main area (A-159), while work/resource companion items open at their place
   * with the right dock focused on them; dedicated left-rail kind views always open in the main area, and so does "在后台打开".
   */
  const open = (item: SidebarItem, options?: { background?: boolean }) => {
    done();
    if (view === "note") {
      // Notes in Note view are cross-context shared by work (A-157): open in the current workspace without switching context.
      void s.open.item({ open: item.open, contextId: undefined, title: item.title }, options);
      return;
    }
    const found = { open: item.open, contextId: item.contextId, title: item.title };
    if (view === "home" && item.open.place && item.open.place.kind !== "project" && !options?.background) { void s.open.atPlace(found); return; }
    void s.open.item(found, options);
  };

  // ---------------------------------------------------------------------------------------------------------------------- the entries
  type Entry = { id: string; testId: string; label: string; icon: ReactNode; run: (event: ReactMouseEvent<HTMLButtonElement>) => void };
  const entries: Entry[] = [];
  const entry = (id: string, testId: string, label: string, icon: ReactNode, run: Entry["run"]) => entries.push({ id, testId, label, icon, run });
  const newConversation = () => { done(); void s.open.newConversation(); };
  // The home has no "新对话" (A-110): the conversation view and Ctrl+N make one; a project is made from the "+" of the projects' title.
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
    if (view === "downloads") {
      entry("downloads-search", "sidebar-downloads-search", t("downloads.tab.search"), <Search size={16} aria-hidden="true" />, () => { done(); s.open.downloads({ tab: "search" }); });
    }
  }

  async function createObject(kind: ObjectListKind, anchor: HTMLElement) {
    if (current) { done(); await s.open.createObject(kind, current); return; }
    // In "最近" there is no project to make it in: the person says which.
    const rect = anchor.getBoundingClientRect();
    if (!data?.groups.some((group) => group.kind === "project")) { s.setNotice(t("sidebar.noProjects")); return; }
    setChooser({ x: rect.left, y: rect.bottom + 2, kind });
  }

  // ------------------------------------------------------------------------------------------------------------------------- changes
  const projects = (data?.groups ?? []).filter((group) => group.kind === "project");

  async function commitRename(done: Renaming, text: string) {
    setRenaming(null);
    const result = done.type === "project"
      ? await attempt("project.update", { projectId: done.id, name: text })
      : done.type === "conversation"
        ? await attempt("conversation.rename", { sessionId: done.id, title: text })
        : await attempt(OBJECT_SPEC[done.objectKind!].rename, { [OBJECT_SPEC[done.objectKind!].idField]: done.id, title: text });
    if (!result.ok) { s.setError(result.error.message); return; }
    if (done.type === "conversation") s.conversationsChanged(); else s.changedProjects();
  }

  async function archive(group: SidebarGroup) {
    if (!group.contextId) return;
    const result = await attempt("project.update", { projectId: group.contextId, status: "archived" });
    if (!result.ok) { s.setError(result.error.message); return; }
    s.changedProjects();
    if (group.contextId === current) await s.open.switchContext(null);
    s.setNotice(t("sidebar.archived", { name: group.name }));
  }

  async function move(item: SidebarItem, contextId: ContextId) {
    const result = await attempt("conversation.move", { sessionId: item.open.id, contextId });
    if (!result.ok) { s.setError(result.error.message); return; }
    if (contextId) s.changedProjects();
    s.conversationsChanged();
  }

  async function promoteToProject(item: SidebarItem) {
    const result = await attempt<{ project: { id: string; name: string } }>("conversation.promoteToProject", { sessionId: item.open.id });
    if (!result.ok) { s.setError(result.error.message); return; }
    s.changedProjects();
    s.conversationsChanged();
    done();
    await s.open.project(result.value.project.id);
    s.setNotice(t("dock.chat.promotedProject", { name: result.value.project.name }));
  }

  async function removeFromProject(item: SidebarItem) {
    if (!item.contextId || !item.materialId) return;
    const result = await attempt("project.removeMaterial", { projectId: item.contextId, materialId: item.materialId });
    if (!result.ok) { s.setError(result.error.message); return; }
    s.changedProjects();
    s.setNotice(t("sidebar.removed", { name: item.contextName ?? "", title: item.title }));
  }

  async function removeFromRecent(item: SidebarItem) {
    const result = await attempt<{ key: string; dismissedAt: string; previousDismissedAt: string | null }>("workspace.dismissRecent", { key: item.key });
    if (!result.ok) { s.setError(result.error.message); return; }
    reload();
    const { previousDismissedAt } = result.value;
    s.setNotice(t("sidebar.removedFromRecent", { title: item.title }), {
      label: t("menu.undo"),
      onClick: () => {
        void attempt("workspace.undismissRecent", { key: item.key, previousDismissedAt }).then((undone) => {
          if (!undone.ok) { s.setError(undone.error.message); return; }
          reload();
        });
      },
    });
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
      const group = target.group;
      return [
        { id: "open", label: t("sidebar.menu.home"), onSelect: () => { done(); void s.open.project(group.contextId); } },
        { id: "rename", label: t("sidebar.menu.rename"), onSelect: () => setRenaming({ type: "project", id: group.contextId ?? "", text: group.name }) },
        { id: "archive", label: t("sidebar.menu.archive"), onSelect: () => void archive(group) },
      ];
    }
    if (target.kind === "workGroup") {
      return [
        { id: "work-page", label: t("sidebar.menu.workPage"), onSelect: () => { done(); s.open.work(target.workId, { kind: (target.mediaKind ?? null) as WorkMediaKind | null, title: target.name }); } },
      ];
    }
    const item = target.item;
    if (item.type === "conversation") {
      const items: ContextItem[] = [
        { id: "open", label: t("sidebar.menu.open"), onSelect: () => open(item) },
        { id: "rename", label: t("sidebar.menu.rename"), onSelect: () => setRenaming({ type: "conversation", id: item.open.id, text: item.title }) },
      ];
      if (item.open.place?.kind === "work") {
        const workPlace = item.open.place;
        items.push({
          id: "work-page",
          label: t("sidebar.menu.workPage"),
          onSelect: () => { done(); s.open.work(workPlace.id, { kind: (workPlace.mediaKind ?? null) as WorkMediaKind | null, title: item.owner?.label ?? item.detail ?? item.title }); },
        });
      }
      if (item.open.general) {
        const canPromote = item.contextId === null && s.facets.has("projects")
          && (item.owner?.kind === "work" || item.open.place?.kind === "work" || item.open.place?.kind === "resource");
        if (canPromote) {
          items.push({ id: "promote-project", label: t("sidebar.menu.promoteProject"), separatorBefore: true, onSelect: () => void promoteToProject(item) });
        }
        const moveProjects = data?.projects ?? projects.map((group) => ({ id: group.contextId!, name: group.name }));
        const targets: Array<{ id: ContextId; name: string }> = [{ id: null, name: t("sidebar.recent") }, ...moveProjects.map((project) => ({ id: project.id, name: project.name }))];
        targets.filter((place) => place.id !== item.contextId).slice(0, 12).forEach((place, index) => {
          items.push({ id: `move-${index}`, label: t("sidebar.menu.moveTo", { name: place.name }), separatorBefore: index === 0 && !canPromote, onSelect: () => void move(item, place.id) });
        });
      }
      items.push({ id: "delete", label: t("sidebar.menu.delete"), danger: true, separatorBefore: true, onSelect: () => setAsking(item) });
      return items;
    }
    const items: ContextItem[] = [
      { id: "open", label: t("sidebar.menu.openItem"), onSelect: () => open(item) },
      { id: "background", label: t("sidebar.menu.openBehind"), onSelect: () => open(item, { background: true }) },
    ];
    // A work, a work of "最近" that opens the episode last watched (A-105), or a work note in Note view (A-156) also opens its work page.
    const workId = item.open.kind === "work"
      ? null
      : item.key.startsWith("work:")
        ? item.open.workId ?? null
        : item.open.place?.kind === "work"
          ? item.open.place.id
          : null;
    const workKind = item.open.mediaKind ?? (item.open.place?.kind === "work" ? item.open.place.mediaKind : null) ?? null;
    const workName = item.type === "note" ? (item.detail ?? item.title) : item.title;
    if (workId) items.push({ id: "work-page", label: t("sidebar.menu.workPage"), onSelect: () => { done(); s.open.work(workId, { kind: workKind as WorkMediaKind | null, title: workName }); } });
    if (isObjectView(item.type as RailView)) {
      items.push({ id: "rename", label: t("sidebar.menu.rename"), separatorBefore: true, onSelect: () => setRenaming({ type: "object", id: item.open.id, objectKind: item.type as ObjectListKind, text: item.title }) });
      items.push({ id: "delete", label: t("sidebar.menu.deleteObject"), danger: true, onSelect: () => setAsking(item) });
    } else if (item.materialId && item.contextId) {
      items.push({ id: "remove", label: t("sidebar.menu.removeFromProject"), separatorBefore: true, onSelect: () => void removeFromProject(item) });
    } else if (item.contextId === null && (item.type === "novel" || item.type === "comic" || item.type === "video")) {
      items.push({ id: "remove-recent", label: t("sidebar.menu.removeFromRecent"), separatorBefore: true, onSelect: () => void removeFromRecent(item) });
    }
    return items;
  }

  const onMenu = (event: ReactMouseEvent, target: Target) => { event.preventDefault(); setTip(null); setMenu({ x: event.clientX, y: event.clientY, target }); };
  const closeMenu = useCallback(() => setMenu(null), []);

  // ------------------------------------------------------------------------------------------------------------------- the info card
  const tipOn = (item: SidebarItem, element: HTMLElement) => {
    window.clearTimeout(tipTimer.current);
    tipTimer.current = window.setTimeout(() => {
      const rect = element.getBoundingClientRect();
      const left = rect.right + 8 + 280 > window.innerWidth ? Math.max(8, rect.left - 288) : rect.right + 8;
      setTip({ item, left, top: Math.max(8, Math.min(rect.top, window.innerHeight - 120)) });
    }, TIP_MS);
  };
  const tipOff = () => { window.clearTimeout(tipTimer.current); setTip(null); };

  // ------------------------------------------------------------------------------------------------------------------------ the rows
  /** The small line under a cover, and after a name in a row of a medium (A-105): how far the person got. */
  const progressText = (item: SidebarItem): string | null => {
    if (item.type !== "novel" && item.type !== "comic" && item.type !== "video") return null;
    const progress = item.progress;
    if (!progress) return t("sidebar.progress.none");
    if (progress.episode) return t("sidebar.progress.episode", { episode: progress.episode });
    return t(item.type === "video" ? "sidebar.progress.watched" : "sidebar.progress.read", { n: progress.percent ?? 0 });
  };
  const rowProps = (item: SidebarItem) => ({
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

  function renderItem(item: SidebarItem) {
    const isRenaming = renaming && ((renaming.type === "conversation" && item.type === "conversation") || (renaming.type === "object" && renaming.objectKind === item.type)) && renaming.id === item.open.id;
    const progress = own ? progressText(item) : null;
    const ownerTag = view === "conversation" && item.owner && item.owner.kind !== "free" && item.owner.label ? item.owner : null;
    return (
      <li key={item.key}>
        {isRenaming ? (
          <InlineRename
            initialValue={renaming.text}
            formClassName="sidebar-rename"
            ariaLabel={t(item.type === "conversation" ? "sidebar.rename.conversation" : "objects.name")}
            testId="sidebar-rename"
            maxLength={200}
            onCommit={(text) => commitRename(renaming, text)}
            onCancel={() => setRenaming(null)}
          />
        ) : (
          <button type="button" className="sidebar-row" {...rowProps(item)}>
            <span className="truncate">{item.title}</span>
            {/* Lightweight ownership tag in flat Conversation view (A-157). */}
            {ownerTag ? <span className="sidebar-owner-tag" data-testid="sidebar-owner-tag" data-owner-kind={ownerTag.kind} title={ownerTag.label ?? undefined}>{ownerTag.label}</span> : null}
            {/* The kind, after the name, only where kinds are mixed (A-103). */}
            {own ? null : <span className="sidebar-pill" data-testid="sidebar-pill">{t(sidebarPillKey(item))}</span>}
            {progress ? <span className="sidebar-row-note">{progress}</span> : null}
            {item.running ? <span className="tab-mark" data-mark="running" role="img" aria-label={t("tab.mark.running")} /> : null}
          </button>
        )}
      </li>
    );
  }

  /** A thing of a medium as a cover (A-105): the cover, the name in at most two lines, and how far the person got. */
  function renderCover(item: SidebarItem) {
    const progress = progressText(item) ?? "";
    return (
      <li key={item.key}>
        <button type="button" className="sidebar-cover" aria-label={`${item.title}，${progress}`} {...rowProps(item)}>
          <span className="sidebar-cover-image" style={coverStyle}>
            <CoverImage url={cover(item.coverId)} coverId={item.coverId} kind={item.type as "novel" | "comic" | "video"} title={item.title} />
          </span>
          <span className="sidebar-cover-title">{item.title}</span>
          <span className="sidebar-cover-note">{progress}</span>
        </button>
      </li>
    );
  }

  function renderSection(group: SidebarGroup, section: SidebarSection) {
    const key = contextKey(group.contextId);
    const name = key || "recent";
    const added = more[sectionKey(view, group.contextId, section.type)];
    const shown = shownOf(section, added);
    const rest = section.total - shown.items.length;
    const covers = display === "cover";
    return (
      <div key={section.type} className="sidebar-section" data-testid={`sidebar-section-${name}-${section.type}`}>
        {section.loaded && section.total === 0 ? <p className="sidebar-empty" data-testid={`sidebar-empty-${name}`}>{t(section.type === "all" ? "sidebar.empty.all" : EMPTY_KEY[section.type])}</p> : null}
        {section.loaded ? (
          <>
            <ul className={covers ? "sidebar-covers" : "sidebar-rows"} data-testid={covers ? `sidebar-covers-${name}` : undefined}>
              {shown.items.map(covers ? renderCover : renderItem)}
            </ul>
            {(shown.next !== null && rest > 0) || added ? (
              <div className="sidebar-more-row">
                {shown.next !== null && rest > 0 ? <button type="button" className="sidebar-more" data-testid={`sidebar-more-${name}`} onClick={() => void loadMore(group.contextId, section.type, shown.next)}>{t("sidebar.more", { n: rest })}</button> : null}
                {added ? <button type="button" className="sidebar-more" data-testid={`sidebar-less-${name}`} onClick={() => collapse(group.contextId, section.type)}>{t("sidebar.less")}</button> : null}
              </div>
            ) : null}
          </>
        ) : <p className="sidebar-empty">{section.total} · {t("sidebar.loading")}</p>}
      </div>
    );
  }

  /**
   * A context: its title (a folder that is open or closed for a project, a clock for "最近", either one the button that opens and closes the group, A-110)
   * and, when open, its list hanging from a guide line.
   */
  function renderGroup(group: SidebarGroup) {
    const key = contextKey(group.contextId);
    const opened = isOpen(key);
    const isCurrent = key === currentKey;
    const project = group.kind === "project";
    const name = key || "recent";
    const label = project ? group.name : t("sidebar.recent");
    const Icon = project ? (opened ? FolderOpen : Folder) : Clock;
    return (
      <div key={name} className="sidebar-context" data-testid={`context-${name}`} data-current={isCurrent ? "true" : "false"} data-open={opened ? "true" : "false"}>
        <div className="sidebar-context-head" onContextMenu={project ? (event) => onMenu(event, { kind: "project", group }) : undefined}>
          <button type="button" className="sidebar-folder" data-testid={`context-toggle-${name}`} aria-expanded={opened} aria-label={t(opened ? "sidebar.collapse" : "sidebar.expand", { name: label })} title={t(opened ? "sidebar.collapse" : "sidebar.expand", { name: label })} disabled={isCurrent} onClick={() => toggle(key)}>
            <Icon size={15} aria-hidden="true" />
          </button>
          {renaming?.type === "project" && renaming.id === group.contextId ? (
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
            <button type="button" className="sidebar-context-name" data-testid={`context-open-${name}`} aria-current={isCurrent ? "true" : undefined} title={label} onClick={() => { done(); void s.open.switchContext(group.contextId); }}>
              <span className="truncate">{label}</span>
            </button>
          )}
        </div>
        {opened ? (
          <div className="sidebar-context-body" data-testid={`guide-${name}`}>
            {group.sections.length === 0 ? <p className="sidebar-empty" data-testid={`sidebar-empty-${name}`}>{t("sidebar.empty.all")}</p> : group.sections.map((section) => renderSection(group, section))}
          </div>
        ) : null}
      </div>
    );
  }

  /** A work or "随手记" group in Note view (A-157 / #210): expanded by default, collapsible, with pagination. */
  function renderNoteGroup(group: SidebarGroup) {
    const gid = group.groupId ?? (group.kind === "scratchpad" ? "scratchpad" : contextKey(group.contextId) || "recent");
    const section = group.sections[0];
    const expanded = collapsedNoteGroups[gid] !== true;
    const toggleNoteGroup = () => setCollapsedNoteGroups((prev) => ({ ...prev, [gid]: expanded }));
    const added = section ? more[sectionKey(view, gid, section.type)] : undefined;
    const shown = section ? shownOf(section, added) : { items: [], next: null };
    const rest = section ? section.total - shown.items.length : 0;
    const isLiveWork = group.kind === "work" && Boolean(group.mediaKind);
    const label = group.kind === "scratchpad" ? t("sidebar.notes.scratchpad") : group.name;
    return (
      <div key={gid} className="sidebar-note-group" data-testid={`note-group-${gid}`} data-kind={group.kind} data-open={expanded ? "true" : "false"}>
        <div
          className="sidebar-note-group-head"
          onContextMenu={isLiveWork ? (event) => onMenu(event, { kind: "workGroup", workId: gid, name: label, mediaKind: group.mediaKind ?? null }) : undefined}
        >
          <button
            type="button"
            className="sidebar-note-toggle"
            data-testid={`note-group-toggle-${gid}`}
            aria-expanded={expanded}
            title={label}
            onClick={toggleNoteGroup}
          >
            {expanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
            <span className="truncate">{label}</span>
            {section ? <span className="sidebar-note-count">{section.total}</span> : null}
          </button>
        </div>
        {expanded && section ? (
          <div className="sidebar-context-body">
            <ul className="sidebar-rows">
              {shown.items.map(renderItem)}
            </ul>
            {(shown.next !== null && rest > 0) || added ? (
              <div className="sidebar-more-row">
                {shown.next !== null && rest > 0 ? <button type="button" className="sidebar-more" data-testid={`sidebar-more-${gid}`} onClick={() => void loadMore(null, section.type, shown.next, { groupId: gid })}>{t("sidebar.more", { n: rest })}</button> : null}
                {added ? <button type="button" className="sidebar-more" data-testid={`sidebar-less-${gid}`} onClick={() => collapse(null, section.type, { groupId: gid })}>{t("sidebar.less")}</button> : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  const recent = data?.groups.find((group) => group.kind === "recent");
  const body = (() => {
    if (!data) {
      return status === "error"
        ? <button type="button" className="sidebar-retry" data-testid="sidebar-retry" onClick={reload}>{t("sidebar.failed")}</button>
        : <p className="sidebar-empty" role="status" data-testid="sidebar-loading">{t("sidebar.loading")}</p>;
    }
    if (view === "downloads") {
      const summary = data.downloadSummary ?? {
        counts: { all: data.downloads?.total ?? 0, active: 0, queued: 0, paused: 0, seeding: 0, done: 0, problem: 0 },
        works: [],
        speedLimits: { downKbps: 0, upKbps: 0 },
      };
      const dlTarget = focusedTab?.kind === "downloads" ? (focusedTab.target ?? {}) : {};
      const activeTab: "tasks" | "search" = dlTarget.tab === "search" ? "search" : "tasks";
      const activeFilter: AcquisitionStatusFilter = typeof dlTarget.filter === "string" && (ACQUISITION_STATUS_FILTERS as readonly string[]).includes(dlTarget.filter)
        ? (dlTarget.filter as AcquisitionStatusFilter)
        : "all";
      const activeWorkId = typeof dlTarget.workId === "string" && dlTarget.workId ? dlTarget.workId : null;
      const filterIcon = (filter: AcquisitionStatusFilter) => {
        switch (filter) {
          case "all": return <Inbox size={14} aria-hidden="true" />;
          case "active": return <Download size={14} aria-hidden="true" />;
          case "queued": return <Hourglass size={14} aria-hidden="true" />;
          case "paused": return <PauseCircle size={14} aria-hidden="true" />;
          case "seeding": return <Share2 size={14} aria-hidden="true" />;
          case "done": return <CheckCircle2 size={14} aria-hidden="true" />;
          case "problem": return <AlertCircle size={14} aria-hidden="true" />;
        }
      };
      return (
        <div className="sidebar-downloads-nav" data-testid="sidebar-downloads">
          <section className="sidebar-group" aria-label={t("sidebar.downloads.statusTitle")} data-testid="sidebar-downloads-filters">
            <h2 className="sidebar-group-title">{t("sidebar.downloads.statusTitle")}</h2>
            <ul className="sidebar-dl-list">
              {ACQUISITION_STATUS_FILTERS.map((filter) => {
                const count = summary.counts[filter] ?? 0;
                const currentItem = focusedTab?.kind === "downloads" && activeTab === "tasks" && !activeWorkId && activeFilter === filter;
                return (
                  <li key={filter}>
                    <button
                      type="button"
                      className="sidebar-dl-filter"
                      data-testid={`sidebar-downloads-filter-${filter}`}
                      aria-current={currentItem ? "true" : undefined}
                      onClick={() => { done(); s.open.downloads({ filter, workId: null, tab: "tasks" }); }}
                    >
                      {filterIcon(filter)}
                      <span className="truncate">{t(`downloads.filter.${filter}` as MessageKey)}</span>
                      <span className="sidebar-dl-count" data-testid={`sidebar-downloads-count-${filter}`}>{count}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
          {summary.works.length > 0 ? (
            <section className="sidebar-group" aria-label={t("sidebar.downloads.worksTitle")} data-testid="sidebar-downloads-works">
              <h2 className="sidebar-group-title">{t("sidebar.downloads.worksTitle")}</h2>
              <ul className="sidebar-dl-list">
                {summary.works.map((work) => (
                  <li key={work.workId}>
                    <button
                      type="button"
                      className="sidebar-dl-filter"
                      data-testid={`sidebar-downloads-work-${work.workId}`}
                      aria-current={focusedTab?.kind === "downloads" && activeTab === "tasks" && activeWorkId === work.workId ? "true" : undefined}
                      onClick={() => { done(); s.open.downloads({ filter: "all", workId: work.workId, tab: "tasks" }); }}
                    >
                      <Film size={14} aria-hidden="true" />
                      <span className="truncate">{work.title}</span>
                      <span className="sidebar-dl-count">{work.count}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      );
    }
    if (view === "note") {
      return (
        <section className="sidebar-group sidebar-notes" data-testid="sidebar-notes">
          {data.groups.length === 0
            ? <p className="sidebar-empty" data-testid="sidebar-empty-note">{t(effectiveNoteFilter === "project" ? "sidebar.empty.note.project" : "sidebar.empty.note")}</p>
            : data.groups.map(renderNoteGroup)}
        </section>
      );
    }
    if (view === "conversation") {
      const convs = data.conversations;
      const added = more[sectionKey(view, convFilter, "conversation")];
      const shown = convs ? shownOf(convs, added) : { items: [], next: null };
      const rest = convs ? convs.total - shown.items.length : 0;
      return (
        <section className="sidebar-group" data-testid="sidebar-conversations">
          {convs && convs.total === 0 ? <p className="sidebar-empty" data-testid="sidebar-empty-conversation">{t("sidebar.empty.conversation")}</p> : null}
          <ul className="sidebar-rows sidebar-rows-flat">
            {shown.items.map(renderItem)}
          </ul>
          {(shown.next !== null && rest > 0) || added ? (
            <div className="sidebar-more-row">
              {shown.next !== null && rest > 0 ? <button type="button" className="sidebar-more" data-testid="sidebar-more-conversation" onClick={() => void loadMore(null, "conversation", shown.next, { conversationFilter: convFilter })}>{t("sidebar.more", { n: rest })}</button> : null}
              {added ? <button type="button" className="sidebar-more" data-testid="sidebar-less-conversation" onClick={() => collapse(null, "conversation", { conversationFilter: convFilter })}>{t("sidebar.less")}</button> : null}
            </div>
          ) : null}
        </section>
      );
    }
    return (
      <>
        {s.facets.has("projects") ? (
          <section className="sidebar-group" aria-label={t("sidebar.projects")} data-testid="sidebar-projects">
            <div className="sidebar-group-head">
              <h2 className="sidebar-group-title">{t("sidebar.projects")}</h2>
              <button type="button" className="sidebar-group-add" data-testid="sidebar-new-project" aria-label={t("sidebar.newProject")} title={t("sidebar.newProject")} onClick={() => { done(); s.open.newProject(); }}><Plus size={14} aria-hidden="true" /></button>
            </div>
            {projects.length === 0 ? <p className="sidebar-empty" data-testid="sidebar-no-projects">{t("sidebar.noProjects")}</p> : projects.map(renderGroup)}
          </section>
        ) : null}
        {/* "最近" has one title: its own context row (A-110). */}
        {recent ? <section className="sidebar-group" aria-label={t("sidebar.recent")} data-testid="sidebar-recent">{renderGroup(recent)}</section> : null}
      </>
    );
  })();

  const viewName = t(VIEW_LABEL[view]);
  return (
    <div className="sidebar" data-testid="sidebar" data-view={view} data-variant={props.variant} onScroll={tipOff}>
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
      {entries.length ? (
        <div className="sidebar-actions" data-testid="sidebar-entries">
          {entries.map((item) => <button key={item.id} type="button" className="sidebar-action" data-testid={item.testId} onClick={item.run}>{item.icon}{item.label}</button>)}
        </div>
      ) : null}
      {view === "note" ? (
        <div className="sidebar-filter-bar" role="group" aria-label={t("nav.note")} data-testid="sidebar-note-filters">
          <button type="button" className="sidebar-filter-pill" data-testid="sidebar-filter-note-all" aria-pressed={effectiveNoteFilter === "all"} onClick={() => setNoteFilter("all")}>{t("sidebar.filter.all")}</button>
          <button type="button" className="sidebar-filter-pill" data-testid="sidebar-filter-note-project" aria-pressed={effectiveNoteFilter === "project"} disabled={current === null} onClick={() => setNoteFilter("project")}>{t("sidebar.filter.currentProject")}</button>
        </div>
      ) : null}
      {view === "conversation" ? (
        <div className="sidebar-filter-bar" role="group" aria-label={t("nav.conversation")} data-testid="sidebar-conversation-filters">
          {CONVERSATION_SIDEBAR_FILTERS.map((filter) => (
            <button key={filter} type="button" className="sidebar-filter-pill" data-testid={`sidebar-filter-conversation-${filter}`} aria-pressed={convFilter === filter} onClick={() => setConvFilter(filter)}>
              {t(filter === "all" ? "sidebar.filter.all" : (`sidebar.filter.${filter}` as MessageKey))}
            </button>
          ))}
        </div>
      ) : null}
      <div className="sidebar-scroll" data-testid="sidebar-scroll" onScroll={tipOff}>{body}</div>
      {view === "downloads" ? (
        <footer className="sidebar-dl-footer" data-testid="sidebar-downloads-footer">
          <button
            type="button"
            className="sidebar-dl-speed"
            data-testid="sidebar-downloads-speed"
            onClick={() => { done(); s.open.settings("downloads"); }}
          >
            <Gauge size={14} aria-hidden="true" />
            <span className="truncate">{formatSpeedLimits(t, data?.downloadSummary?.speedLimits ?? { downKbps: 0, upKbps: 0 })}</span>
          </button>
          <button
            type="button"
            className="sidebar-dl-settings"
            data-testid="sidebar-downloads-settings"
            onClick={() => { done(); s.open.settings("downloads"); }}
          >
            <Settings size={14} aria-hidden="true" />
            <span>{t("sidebar.downloads.settings")}</span>
          </button>
        </footer>
      ) : null}
      {tip ? (
        <div className="sidebar-tip" role="tooltip" data-testid="sidebar-tip" style={{ left: tip.left, top: tip.top }}>
          <strong>{tip.item.title}</strong>
          {tip.item.detail && tip.item.type !== "download" && tip.item.type !== "note" ? <span>{tip.item.detail}</span> : null}
          {tip.item.type === "download"
            ? <span>{t("sidebar.card.download", { state: tip.item.detail ?? "" })}</span>
            : tip.item.type === "note"
              ? <span>{tip.item.detail ?? t("sidebar.notes.scratchpad")}</span>
              : tip.item.owner
                ? <span>{tip.item.owner.kind === "project" ? t("sidebar.card.project", { name: tip.item.owner.label ?? "" }) : tip.item.owner.kind === "work" ? (tip.item.owner.label ?? t("sidebar.card.recent")) : t("sidebar.card.recent")}</span>
                : <span>{tip.item.contextId ? t("sidebar.card.project", { name: tip.item.contextName ?? "" }) : t("sidebar.card.recent")}</span>}
          {tip.item.updatedAt ? <span>{t("sidebar.card.updated", { time: s.i18n.formatDate(tip.item.updatedAt) })}</span> : null}
          {tip.item.running ? <span>{t("sidebar.card.running")}</span> : null}
        </div>
      ) : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} label={menu.target.kind === "project" ? menu.target.group.name : menu.target.kind === "workGroup" ? menu.target.name : menu.target.item.title} items={menuItems(menu.target)} onClose={closeMenu} testId="sidebar-menu" /> : null}
      {chooser ? (
        <ContextMenu
          x={chooser.x}
          y={chooser.y}
          label={t("sidebar.newWhere")}
          items={projects.slice(0, 20).map((group, index) => ({ id: `project-${index}`, label: group.name, onSelect: () => { done(); void s.open.createObject(chooser.kind, group.contextId!); } }))}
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
