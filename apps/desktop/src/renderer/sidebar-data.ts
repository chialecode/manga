import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  SIDEBAR_PAGE_MAX, contextFromKey, contextKey,
  type ContextId, type ConversationSidebarFilter, type NoteSidebarFilter, type RailPatch, type RailPreference, type RailView, type SidebarItem, type SidebarSection, type SidebarView,
} from "@manga/contracts";
import { attempt } from "./lib/api.ts";
import { useServices } from "./workspace/services.tsx";

/**
 * What the sidebar and its cards read (A-99, A-157, 交互设计 2.10): the answer of `workspace.sidebar` for a view (and active Note/Conversation filter),
 * kept for the views already seen so that a click on an icon draws the list at once and the answer then replaces it, and the pages "更多" asks for.
 */
export type SidebarCache = Map<string, SidebarView>;
export const createSidebarCache = (): SidebarCache => new Map();

/** The rail's own state, which the views read and change: which groups are open in each, and (for the rail itself) which icons are out and which view is on. */
export const RailContext = createContext<{ rail: RailPreference; change: (patch: RailPatch) => void; cache: SidebarCache } | null>(null);

export function useRail() {
  const value = useContext(RailContext);
  if (!value) throw new Error("no rail around this component");
  return value;
}

/** The groups that are open in a view: the ones the person opened, else "最近"; the context on screen is always open. */
export function openKeysOf(rail: RailPreference, view: RailView, current: ContextId): string[] {
  const kept = rail.open[view] ?? [""];
  return [...new Set([...kept, contextKey(current)])];
}

export type SidebarFilters = {
  noteFilter?: NoteSidebarFilter;
  conversationFilter?: ConversationSidebarFilter;
};
export type LoadMoreExtra = {
  groupId?: string;
  conversationFilter?: ConversationSidebarFilter;
};
export type More = { items: SidebarItem[]; next: string | null };
export type SidebarData = {
  data: SidebarView | null;
  status: "loading" | "ready" | "error";
  /** The pages "更多" has added to a section, by `<view>|<context/group/filter>|<type>`. */
  more: Record<string, More>;
  loadMore: (contextId: ContextId, type: string, cursor: string | null, extra?: LoadMoreExtra) => Promise<void>;
  /** "收起": the section goes back to its first page. */
  collapse: (contextId: ContextId, type: string, extra?: LoadMoreExtra) => void;
  reload: () => void;
};

const sectionKey = (view: string, id: ContextId, type: string) => `${view}|${contextKey(id)}|${type}`;
/** The kind a page of the home is asked for: none for its one list of every kind (A-103). */
const kindOf = (view: RailView, type: string) => (view === "home" && type !== "all" ? { type } : {});
export { sectionKey };

/**
 * The answer for one view. It is asked again when the view, the groups that are open, the active filter, or the context on screen change, and when
 * something the lists show has changed (a conversation, a project, the shelf, or a command of `lib/lists-changed.ts`); an answer that comes after a
 * newer question is dropped. The sections that were opened with "更多" are asked for again, to the length they had, so a refresh does not close them.
 */
export function useSidebarData(view: RailView, filters?: SidebarFilters): SidebarData {
  const s = useServices();
  const { rail, cache } = useRail();
  const noteFilter: NoteSidebarFilter = filters?.noteFilter ?? "all";
  const conversationFilter: ConversationSidebarFilter = filters?.conversationFilter ?? "all";
  const cacheKey = view === "note"
    ? `note|${noteFilter}|${noteFilter === "project" ? contextKey(s.currentContext) : ""}`
    : view === "conversation"
      ? `conversation|${conversationFilter}`
      : view;
  const [data, setData] = useState<SidebarView | null>(() => cache.get(cacheKey) ?? null);
  const [status, setStatus] = useState<SidebarData["status"]>(() => (cache.has(cacheKey) ? "ready" : "loading"));
  const [more, setMore] = useState<Record<string, More>>({});
  const moreRef = useRef(more);
  moreRef.current = more;
  const latest = useRef(0);
  const loadingSections = useRef(new Set<string>());
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (view !== "downloads") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        setAgain((value) => value + 1);
      }, 160);
    };
    const off = window.manga?.onNotice?.((notice) => {
      if (
        notice.topic === "acquisition.changed"
        || notice.topic === "acquisition.done"
        || notice.topic === "acquisition.seedStopped"
        || notice.topic === "acquisition.settingsChanged"
      ) {
        schedule();
      }
    });
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      off?.();
    };
  }, [view]);
  const open = useMemo(() => openKeysOf(rail, view, s.currentContext), [rail, view, s.currentContext]);
  const openRef = useRef(open);
  openRef.current = open;
  const wanted = view === "note" || view === "conversation" || view === "downloads" ? "" : open.join("\n");
  const noteContext = view === "note" && noteFilter === "project" ? s.currentContext : null;
  const versionKey = `${s.conversationVersion}|${s.projectsVersion}|${s.shelfKey}|${s.listsVersion}`;
  const seenVersion = useRef(versionKey);
  const setErrorRef = useRef(s.setError);
  setErrorRef.current = s.setError;

  useEffect(() => {
    if (seenVersion.current === versionKey) return;
    seenVersion.current = versionKey;
    for (const key of cache.keys()) {
      if (key !== cacheKey) cache.delete(key);
    }
  }, [versionKey, cacheKey, cache]);

  useEffect(() => {
    const kept = cache.get(cacheKey) ?? null;
    setData(kept);
    setStatus(kept ? "ready" : "loading");
    setMore({});
  }, [cacheKey, cache]);

  useEffect(() => {
    const mine = ++latest.current;
    void (async () => {
      const payload: Record<string, unknown> = { view };
      if (view === "note") {
        payload.noteFilter = noteFilter;
        payload.contextId = noteContext;
      } else if (view === "conversation") {
        payload.conversationFilter = conversationFilter;
      } else if (view !== "downloads") {
        payload.open = openRef.current.map((key) => contextFromKey(key));
      }
      const result = await attempt<SidebarView>("workspace.sidebar", payload);
      if (mine !== latest.current) return;
      if (!result.ok || !Array.isArray(result.value?.groups)) { setStatus("error"); return; }
      cache.set(cacheKey, result.value);
      setData(result.value);
      setStatus("ready");
      // The sections that were opened with "更多" are read again, to the length they had.
      const kept = Object.entries(moreRef.current).filter(([key]) => key.startsWith(`${view}|`));
      if (kept.length === 0) return;
      const refreshed: Record<string, More> = {};
      await Promise.all(kept.map(async ([key, before]) => {
        const [, idKey = "", type = ""] = key.split("|");
        if (view === "conversation") {
          if (idKey !== conversationFilter) return;
          const section = result.value.conversations;
          if (!section || section.nextCursor === null) return;
          const size = Math.min(SIDEBAR_PAGE_MAX, Math.max(20, before.items.length));
          const page = await attempt<{ items: SidebarItem[]; nextCursor: string | null }>("workspace.items", {
            view, contextId: null, conversationFilter, limit: size, cursor: section.nextCursor,
          });
          if (page.ok) refreshed[key] = { items: page.value.items, next: page.value.nextCursor };
          return;
        }
        if (view === "note") {
          const section = result.value.groups.find((group) => group.groupId === idKey)?.sections.find((item) => item.type === type);
          if (!section || section.nextCursor === null) return;
          const size = Math.min(SIDEBAR_PAGE_MAX, Math.max(20, before.items.length));
          const page = await attempt<{ items: SidebarItem[]; nextCursor: string | null }>("workspace.items", {
            view, contextId: null, groupId: idKey, limit: size, cursor: section.nextCursor,
          });
          if (page.ok) refreshed[key] = { items: page.value.items, next: page.value.nextCursor };
          return;
        }
        const section = view === "downloads" && type === "download"
          ? result.value.downloads
          : result.value.groups.find((group) => contextKey(group.contextId) === idKey)?.sections.find((item) => item.type === type);
        if (!section || section.nextCursor === null) return;
        const size = Math.min(SIDEBAR_PAGE_MAX, Math.max(20, before.items.length));
        const page = await attempt<{ items: SidebarItem[]; nextCursor: string | null }>("workspace.items", {
          view, contextId: contextFromKey(idKey), ...kindOf(view, type), limit: size, cursor: section.nextCursor,
        });
        if (page.ok) refreshed[key] = { items: page.value.items, next: page.value.nextCursor };
      }));
      if (mine === latest.current) setMore((current) => ({ ...Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${view}|`))), ...refreshed }));
    })();
  }, [view, wanted, noteFilter, noteContext, conversationFilter, cacheKey, cache, s.conversationVersion, s.projectsVersion, s.shelfKey, s.listsVersion, again]);

  const loadMore = useCallback(async (contextId: ContextId, type: string, cursor: string | null, extra?: LoadMoreExtra) => {
    if (cursor === null) return;
    const idKey = extra?.groupId ?? extra?.conversationFilter ?? contextId;
    const key = sectionKey(view, idKey, type);
    if (loadingSections.current.has(key)) return;
    loadingSections.current.add(key);
    const mine = latest.current;
    try {
      const page = await attempt<{ items: SidebarItem[]; nextCursor: string | null }>("workspace.items", {
        view,
        contextId,
        ...kindOf(view, type),
        ...(extra?.groupId ? { groupId: extra.groupId } : {}),
        ...(extra?.conversationFilter ? { conversationFilter: extra.conversationFilter } : {}),
        limit: 20,
        cursor,
      });
      if (mine !== latest.current) return;
      if (!page.ok) { setErrorRef.current(page.error.message); return; }
      setMore((current) => {
        const prev = current[key]?.items ?? [];
        const known = new Set(prev.map((item) => item.key));
        return { ...current, [key]: { items: [...prev, ...page.value.items.filter((item) => !known.has(item.key))], next: page.value.nextCursor } };
      });
    } finally {
      loadingSections.current.delete(key);
    }
  }, [view]);

  const collapse = useCallback((contextId: ContextId, type: string, extra?: LoadMoreExtra) => {
    const idKey = extra?.groupId ?? extra?.conversationFilter ?? contextId;
    const key = sectionKey(view, idKey, type);
    setMore((current) => Object.fromEntries(Object.entries(current).filter(([item]) => item !== key)));
  }, [view]);

  return { data, status, more, loadMore, collapse, reload: () => setAgain((value) => value + 1) };
}

/** The items a section shows: its first page and the pages "更多" added, and where the next page starts. */
export function shownOf(section: SidebarSection, more: More | undefined): { items: SidebarItem[]; next: string | null } {
  if (!more) return { items: section.items, next: section.nextCursor };
  return { items: [...section.items, ...more.items], next: more.next };
}
