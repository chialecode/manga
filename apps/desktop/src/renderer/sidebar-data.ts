import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  SIDEBAR_PAGE_MAX, contextFromKey, contextKey,
  type ContextId, type RailPatch, type RailPreference, type RailView, type SidebarItem, type SidebarSection, type SidebarView,
} from "@manga/contracts";
import { attempt } from "./lib/api.ts";
import { useServices } from "./workspace/services.tsx";

/**
 * What the sidebar and its cards read (A-99, A-153, 交互设计 2.10): the answer of `workspace.sidebar` for the active workspace and view,
 * cached by `<view>|<context>` so switching icons or workspaces draws immediately while refreshing in the background.
 */
export type SidebarCache = Map<string, SidebarView>;
export const createSidebarCache = (): SidebarCache => new Map();

/** The rail's own state, which the views read and change: hidden icons, icon order, display mode and active view. */
export const RailContext = createContext<{ rail: RailPreference; change: (patch: RailPatch) => void; cache: SidebarCache } | null>(null);

export function useRail() {
  const value = useContext(RailContext);
  if (!value) throw new Error("no rail around this component");
  return value;
}

export type More = { items: SidebarItem[]; next: string | null };
export type SidebarData = {
  data: SidebarView | null;
  status: "loading" | "ready" | "error";
  /** The pages "更多" has added to a section, by `<view>|<context>|<type>`. */
  more: Record<string, More>;
  loadMore: (contextId: ContextId, type: string, cursor: string | null) => Promise<void>;
  /** "收起": the section goes back to its first page. */
  collapse: (contextId: ContextId, type: string) => void;
  reload: () => void;
};

const cacheKeyOf = (view: RailView, contextId: ContextId) => (view === "downloads" ? "downloads" : `${view}|${contextKey(contextId)}`);
const sectionKey = (view: string, contextId: ContextId, type: string) => `${view}|${contextKey(contextId)}|${type}`;
const sectionParam = (type: string): { section?: "workspace" | "works" } => (type === "workspace" || type === "works" ? { section: type } : {});
export { sectionKey };

/**
 * The answer for one view of the active workspace (A-153). It reloads when the view, active workspace or underlying data change;
 * an answer that arrives after a newer request is dropped, and expanded "更多" pages are re-fetched to their current length.
 */
export function useSidebarData(view: RailView): SidebarData {
  const s = useServices();
  const { cache } = useRail();
  const activeContext = view === "downloads" ? null : s.currentContext;
  const cacheKey = cacheKeyOf(view, activeContext);
  const [data, setData] = useState<SidebarView | null>(() => cache.get(cacheKey) ?? null);
  const [status, setStatus] = useState<SidebarData["status"]>(() => (cache.has(cacheKey) ? "ready" : "loading"));
  const [more, setMore] = useState<Record<string, More>>({});
  const moreRef = useRef(more);
  moreRef.current = more;
  const latest = useRef(0);
  const loadingSections = useRef(new Set<string>());
  const [again, setAgain] = useState(0);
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
      const result = await attempt<SidebarView>("workspace.sidebar", { view, contextId: activeContext });
      if (mine !== latest.current) return;
      if (!result.ok || !Array.isArray(result.value?.groups)) { setStatus("error"); return; }
      cache.set(cacheKey, result.value);
      setData(result.value);
      setStatus("ready");
      const prefix = `${view}|${contextKey(activeContext)}|`;
      const kept = Object.entries(moreRef.current).filter(([key]) => key.startsWith(prefix));
      if (kept.length === 0) return;
      const refreshed: Record<string, More> = {};
      await Promise.all(kept.map(async ([key, before]) => {
        const [, ctx = "", type = ""] = key.split("|");
        const section = view === "downloads" && type === "download"
          ? result.value.downloads
          : result.value.groups.find((group) => contextKey(group.contextId) === ctx)?.sections.find((item) => item.type === type);
        if (!section || section.nextCursor === null) return;
        const size = Math.min(SIDEBAR_PAGE_MAX, Math.max(20, before.items.length));
        const page = await attempt<{ items: SidebarItem[]; nextCursor: string | null }>("workspace.items", {
          view, contextId: contextFromKey(ctx), ...sectionParam(type), limit: size, cursor: section.nextCursor,
        });
        if (page.ok) refreshed[key] = { items: page.value.items, next: page.value.nextCursor };
      }));
      if (mine === latest.current) setMore((current) => ({ ...Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(prefix))), ...refreshed }));
    })();
  }, [view, activeContext, cacheKey, cache, s.conversationVersion, s.projectsVersion, s.shelfKey, s.listsVersion, again]);

  const loadMore = useCallback(async (contextId: ContextId, type: string, cursor: string | null) => {
    if (cursor === null) return;
    const key = sectionKey(view, contextId, type);
    if (loadingSections.current.has(key)) return;
    loadingSections.current.add(key);
    const mine = latest.current;
    try {
      const page = await attempt<{ items: SidebarItem[]; nextCursor: string | null }>("workspace.items", {
        view, contextId, ...sectionParam(type), limit: 20, cursor,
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

  const collapse = useCallback((contextId: ContextId, type: string) => {
    const key = sectionKey(view, contextId, type);
    setMore((current) => Object.fromEntries(Object.entries(current).filter(([item]) => item !== key)));
  }, [view]);

  return { data, status, more, loadMore, collapse, reload: () => setAgain((value) => value + 1) };
}

/** The items a section shows: its first page and the pages "更多" added, and where the next page starts. */
export function shownOf(section: SidebarSection, more: More | undefined): { items: SidebarItem[]; next: string | null } {
  if (!more) return { items: section.items, next: section.nextCursor };
  return { items: [...section.items, ...more.items], next: more.next };
}
