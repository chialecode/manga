import { DEFAULT_RAIL_PREFERENCE, applyRailPatch, sidebarShown, type RailPatch, type RailPreference, type RailView, type SidebarPlace, type SidebarProgress } from "@manga/contracts";
import { DEFAULT_SHELL_PREFERENCE, type ShellPreference } from "@manga/contracts/reading";

/** A synthetic host for the whole renderer: the commands the app asks, answered from small in-memory tables, with every call kept. */

export type Call = { commandId: string; input: Record<string, any> };
export type Handler = (input: Record<string, any>) => unknown;

export type SessionRow = Record<string, unknown>;

export const work = (id: string, kind: "video" | "comic", resourceId: string) => ({
  id, title: `作品 ${id}`, author: "合成作者", mediaKind: kind, shelf: "reading", coverId: null,
  lastResource: { id: resourceId, title: `作品 ${id}`, ordinalLabel: null, revisionId: `rev_${resourceId}` },
  progress: 0.25, finishedCount: 0, resourceCount: 2, linked: false, createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null,
});

/** The work's own page needs the whole record: fields, override, links, resources. */
export const workDetail = (id: string, kind: "video" | "comic", title: string, resources: Array<Record<string, unknown>>) => ({
  ...work(id, kind, String(resources[0]!.id)), title, originalTitle: title, fields: {}, override: { fields: {}, locked: [], cleared: [] }, links: [], snapshots: [], coverState: "auto", coverCount: 0, resources,
});

export type ContextRow = { contextId: string | null; kind: "recent" | "project"; name: string; status?: "active" | "archived"; conversationCount?: number; tabCount?: number; lastActivityAt?: string | null };

/** A thing the synthetic sidebar lists besides the conversations (which come from the session table): a work, a note, a whiteboard … */
export type HostItem = {
  type: "novel" | "comic" | "video" | "note" | "whiteboard" | "mindmap" | "draft" | "roughcut";
  id: string;
  title: string;
  contextId?: string | null;
  updatedAt?: string;
  detail?: string | null;
  coverId?: string | null;
  progress?: SidebarProgress | null;
  place?: SidebarPlace;
  workId?: string | null;
  workTitle?: string | null;
  mediaKind?: string | null;
};

const OPEN_KIND: Record<HostItem["type"], string> = { novel: "work", comic: "work", video: "work", note: "note", whiteboard: "whiteboard", mindmap: "mindmap", draft: "draft", roughcut: "roughcut" };
const ITEM_TYPES: ReadonlyArray<"conversation" | HostItem["type"]> = ["conversation", "novel", "comic", "video", "note", "whiteboard", "mindmap", "draft", "roughcut"];
const HOME_ITEM_TYPES: ReadonlyArray<"conversation" | HostItem["type"]> = ["conversation", "novel", "comic", "video", "whiteboard", "mindmap", "draft", "roughcut"];

export type HostOptions = {
  overrides?: Record<string, Handler>;
  facets?: string[];
  /** The things besides conversations that the sidebar lists. */
  items?: HostItem[];
  /** The projects the host knows (the "recent" context is always there). */
  projects?: Array<{ id: string; name: string }>;
  /** The saved tabs and layout of a context, by context id ("" for "recent"), as a profile that was used before would hold them. */
  workspaces?: Record<string, unknown>;
  /** The context the person was last in. */
  lastContext?: string | null;
  /** Saved dragged position of QuickNoteModal in shell preference. */
  quickNote?: ShellPreference["quickNote"];
  /** Initial dock preference (visible, width, tab) in shell preference. */
  dock?: Partial<ShellPreference["dock"]>;
  channel?: "release" | "development" | "test";
  appVersion?: string;
  buildInfo?: { version: string; channel: "release" | "development" | "test"; commit: string; builtAt: string; schemaVersion: number };
  /** The window has a tray icon (Windows). */
  tray?: boolean;
};

/**
 * What the renderer needs to run: one video work and one comic work, their pages and the position that is saved when the player reports it.
 * The saved position and the saved tabs of each context live here, so a test can leave a resource and come back to what was kept.
 */
export function contextHandlers(options: Pick<HostOptions, "facets" | "projects" | "workspaces" | "lastContext" | "quickNote" | "dock" | "items"> & { sessions?: SessionRow[] } = {}) {
  const state = {
    /** context id ("" for "recent") → the saved tabs and layout, as `workspace.saveContext` last got them. */
    workspaces: new Map<string, unknown>(Object.entries(options.workspaces ?? {})),
    lastContext: options.lastContext ?? null,
    /** What the shell kept of the rail (the icons out, the view, the groups open), as `settings.setShell` last got it. */
    rail: structuredClone(DEFAULT_RAIL_PREFERENCE) as RailPreference,
    /** Saved viewport position of QuickNoteModal, as `settings.setShell` last got it. */
    quickNote: (options.quickNote ?? null) as ShellPreference["quickNote"],
    /** Saved dock panel preferences (visible, width, tab), as `settings.setShell` last got them. */
    dock: { ...DEFAULT_SHELL_PREFERENCE.dock, ...(options.dock ?? {}) } as ShellPreference["dock"],
    /** Active conversation id per scope key (e.g. `global`, `project:p1`, `work:w1`, `resource:r1`). */
    currentByScope: new Map<string, string>(),
    /** Persisted `@` references per sessionId. */
    sessionRefs: new Map<string, unknown[]>(),
    /** Persisted model/thinking/window choice per sessionId (A-151). */
    sessionChoices: new Map<string, { connectionId: string | null; reasoningEffort: string | null; contextWindow: number | null }>(),
  };
  const sessions: SessionRow[] = options.sessions ?? [
    { sessionId: "ses_shared", title: "会话 1", kind: "shared", targetId: null, contextId: null, runCount: 0, activeRunId: null, activeRunStatus: null },
  ];
  const facets = options.facets ?? ["agent", "library", "settings", "comic", "video", "notes"];
  const shellOf = (): ShellPreference => ({ ...DEFAULT_SHELL_PREFERENCE, dock: { ...state.dock }, lastContext: state.lastContext, rail: state.rail, quickNote: state.quickNote });
  const scopeKeyOf = (scope?: { kind: "global" | "project" | "work" | "resource"; id?: string }, contextId?: string | null) => {
    if (scope) return scope.kind === "global" ? "global" : `${scope.kind}:${scope.id ?? ""}`;
    return contextId ? `project:${contextId}` : "global";
  };
  const matchesScope = (row: SessionRow, scope?: { kind: "global" | "project" | "work" | "resource"; id?: string }, contextId?: string | null) => {
    if (scope) {
      if (scope.kind === "global") return row.kind === "shared" && (row.contextId ?? null) === null;
      if (scope.kind === "project") return row.kind === "project" && row.contextId === scope.id;
      return row.kind === scope.kind && row.targetId === scope.id && (row.contextId ?? null) === null;
    }
    return (row.kind === "shared" || row.kind === "project") && (row.contextId ?? null) === (contextId ?? null);
  };
  const contexts = (): ContextRow[] => [
    { contextId: null, kind: "recent", name: "最近", status: "active", conversationCount: sessions.filter((row) => row.contextId === null).length, tabCount: 0, lastActivityAt: null },
    ...(options.projects ?? []).map((project) => ({ contextId: project.id, kind: "project" as const, name: project.name, status: "active" as const, conversationCount: sessions.filter((row) => row.contextId === project.id).length, tabCount: 0, lastActivityAt: null })),
  ];

  // ---- what the sidebar lists: the conversations of the session table, and the items the test gave ----
  const projectName = (id: string | null) => (options.projects ?? []).find((project) => project.id === id)?.name ?? null;
  const itemOf = (type: (typeof ITEM_TYPES)[number], id: string, includeOwner = false) => {
    if (type === "conversation") {
      const row = sessions.find((session) => session.sessionId === id)!;
      const contextId = (row.contextId as string | null) ?? null;
      const kind = String(row.kind);
      const isTopic = kind === "shared" || kind === "project" || (contextId === null && (kind === "work" || kind === "resource"));
      const owner = includeOwner
        ? ((row.owner as { kind: "project" | "work" | "free"; label: string | null } | undefined)
          ?? (contextId !== null
            ? { kind: "project" as const, label: projectName(contextId) }
            : kind === "work" || kind === "resource"
              ? { kind: "work" as const, label: (row.detail as string | null | undefined) ?? String(row.title) }
              : { kind: "free" as const, label: null }))
        : undefined;
      return {
        key: `conversation:${id}`, type, title: String(row.title), detail: (row.detail as string | null | undefined) ?? null,
        ...(owner ? { owner } : {}),
        open: { kind: "conversation", id, general: isTopic, ...(row.place ? { place: row.place as SidebarPlace } : {}) }, contextId, contextName: projectName(contextId),
        updatedAt: String(row.updatedAt ?? "2026-01-01T00:00:00.000Z"), running: row.activeRunStatus === "running", materialId: null, coverId: null, progress: null,
      };
    }
    const found = (options.items ?? []).find((item) => item.type === type && item.id === id)!;
    const contextId = found.contextId ?? null;
    return {
      key: `${type}:${id}`, type, title: found.title, detail: found.detail ?? null,
      open: { kind: OPEN_KIND[type], id, ...(OPEN_KIND[type] === "work" ? { mediaKind: type } : {}), ...(found.place ? { place: found.place } : {}) }, contextId, contextName: projectName(contextId),
      updatedAt: found.updatedAt ?? "2026-01-01T00:00:00.000Z", running: false, materialId: contextId ? `mat_${id}` : null, coverId: found.coverId ?? null, progress: found.progress ?? null,
    };
  };
  /** The ids of one kind in one context, newest first. Home (`homeOnly`) keeps only top-level project/free conversations and excludes notes (A-157). */
  const idsOf = (type: (typeof ITEM_TYPES)[number], contextId: string | null, homeOnly = false) => {
    if (type === "conversation") {
      return sessions
        .filter((row) => {
          if (((row.contextId as string | null) ?? null) !== contextId) return false;
          if (row.openState === "outside") return false;
          if (homeOnly) {
            if (contextId !== null && row.kind !== "project") return false;
            if (contextId === null && row.kind !== "shared") return false;
          }
          return row.kind === "shared" || row.kind === "project" || (contextId === null && (row.kind === "work" || row.kind === "resource")) || Number(row.runCount ?? 0) > 0;
        })
        .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))
        .map((row) => String(row.sessionId));
    }
    if (homeOnly && type === "note") return [];
    return (options.items ?? []).filter((item) => item.type === type && (item.contextId ?? null) === contextId).sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""))).map((item) => item.id);
  };
  /** The things of a list: one kind, or (`all`, the home) top-level kinds by latest activity (A-103, A-157). */
  const listOf = (type: (typeof ITEM_TYPES)[number] | "all", contextId: string | null, homeOnly = false) => (type === "all"
    ? HOME_ITEM_TYPES.flatMap((kind) => idsOf(kind, contextId, true).map((id) => itemOf(kind, id))).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.key.localeCompare(b.key))
    : idsOf(type, contextId, homeOnly).map((id) => itemOf(type, id)));
  const noteBuckets = (noteFilter: string, contextId: string | null) => {
    const filterByProject = noteFilter === "project" && Boolean(contextId);
    const allowedWorks = new Set<string>();
    if (filterByProject && contextId) {
      for (const item of options.items ?? []) {
        if ((item.contextId ?? null) !== contextId) continue;
        if (item.type === "novel" || item.type === "comic" || item.type === "video") {
          allowedWorks.add(item.workId ?? item.id);
        }
      }
    }
    const seen = new Set<string>();
    const workBuckets = new Map<string, { groupId: string; kind: "work"; mediaKind: string | null; name: string; items: ReturnType<typeof itemOf>[] }>();
    const scratchpad: ReturnType<typeof itemOf>[] = [];
    for (const item of options.items ?? []) {
      if (item.type !== "note" || seen.has(item.id)) continue;
      seen.add(item.id);
      const workId = item.workId ?? (item.place?.kind === "work" ? item.place.id : null);
      const mediaKind = item.mediaKind ?? (item.place?.kind === "work" ? (item.place.mediaKind ?? null) : null);
      const workName = item.workTitle ?? item.detail ?? (workId ? `作品 ${workId}` : null);
      const built = {
        ...itemOf("note", item.id),
        contextId: null,
        contextName: null,
        materialId: null,
        detail: workId ? workName : null,
      };
      if (workId) {
        if (filterByProject && !allowedWorks.has(workId)) continue;
        const bucket = workBuckets.get(workId) ?? { groupId: workId, kind: "work" as const, mediaKind, name: workName ?? workId, items: [] };
        bucket.items.push(built);
        workBuckets.set(workId, bucket);
      } else if (!filterByProject) {
        scratchpad.push(built);
      }
    }
    const sortNotes = (list: ReturnType<typeof itemOf>[]) => list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.key.localeCompare(b.key));
    const groups: Array<{ groupId: string; kind: "work" | "scratchpad"; mediaKind: string | null; name: string; items: ReturnType<typeof itemOf>[] }> = [];
    for (const bucket of workBuckets.values()) {
      sortNotes(bucket.items);
      groups.push(bucket);
    }
    groups.sort((a, b) => String(b.items[0]?.updatedAt ?? "").localeCompare(String(a.items[0]?.updatedAt ?? "")) || a.groupId.localeCompare(b.groupId));
    if (scratchpad.length > 0) {
      sortNotes(scratchpad);
      groups.push({ groupId: "scratchpad", kind: "scratchpad", mediaKind: null, name: "随手记", items: scratchpad });
    }
    return groups;
  };
  const conversationList = (filter: string) => {
    const activeIds = new Set((options.projects ?? []).map((p) => p.id));
    return sessions
      .filter((row) => {
        const ctx = (row.contextId as string | null) ?? null;
        if (ctx !== null && !activeIds.has(ctx)) return false;
        if (row.openState === "outside") return false;
        return row.kind === "shared" || row.kind === "project" || (ctx === null && (row.kind === "work" || row.kind === "resource")) || Number(row.runCount ?? 0) > 0;
      })
      .map((row) => itemOf("conversation", String(row.sessionId), true))
      .filter((item) => filter === "all" || item.owner?.kind === filter)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.key.localeCompare(b.key));
  };
  const sectionOf = (type: (typeof ITEM_TYPES)[number] | "all", contextId: string | null, wanted: boolean, perGroup: number, homeOnly = false) => {
    const all = listOf(type, contextId, homeOnly);
    const first = all.slice(0, perGroup);
    return { type, total: all.length, items: wanted ? first : [], loaded: wanted || all.length === 0, nextCursor: wanted && all.length > first.length ? String(first.length) : null };
  };
  const sidebar = (input: Record<string, any>) => {
    const view = String(input.view);
    const perGroup = Number(input.perGroup ?? sidebarShown(view as RailView));
    const open = input.open as Array<string | null> | undefined;
    if (view === "downloads") return { view, groups: [], conversations: null, downloads: { type: "download", total: 0, items: [], loaded: true, nextCursor: null } };
    if (view === "note") {
      const buckets = noteBuckets(String(input.noteFilter ?? "all"), (input.contextId as string | null | undefined) ?? null);
      return {
        view,
        groups: buckets.map((bucket) => {
          const first = bucket.items.slice(0, perGroup);
          return {
            contextId: null,
            kind: bucket.kind,
            groupId: bucket.groupId,
            ...(bucket.kind === "work" ? { mediaKind: bucket.mediaKind } : {}),
            name: bucket.name,
            sections: [{ type: "note", total: bucket.items.length, items: first, loaded: true, nextCursor: bucket.items.length > first.length ? String(first.length) : null }],
          };
        }),
        conversations: null,
        downloads: null,
      };
    }
    if (view === "conversation") {
      const all = conversationList(String(input.conversationFilter ?? "all"));
      const first = all.slice(0, perGroup);
      return {
        view,
        groups: [],
        conversations: { type: "conversation", total: all.length, items: first, loaded: true, nextCursor: all.length > first.length ? String(first.length) : null },
        projects: options.projects ?? [],
        downloads: null,
      };
    }
    const type = view === "home" ? "all" as const : (view as (typeof ITEM_TYPES)[number]);
    const homeOnly = view === "home";
    const place = (contextId: string | null, kind: "recent" | "project", name: string) => {
      const wanted = !open || open.some((key) => (key ?? null) === contextId);
      return { contextId, kind, name, sections: [sectionOf(type, contextId, wanted, perGroup, homeOnly)] };
    };
    const isObject = ["whiteboard", "mindmap", "draft", "roughcut"].includes(view);
    const projectGroups = (options.projects ?? []).map((project) => place(project.id, "project", project.name));
    return { view, groups: isObject ? projectGroups : [...projectGroups, place(null, "recent", "最近")], conversations: null, downloads: null };
  };
  const handlers: Record<string, Handler> = {
    "workspace.sidebar": sidebar,
    "workspace.items": (input) => {
      const view = String(input.view);
      const start = Number(input.cursor ?? 0);
      const limit = Number(input.limit ?? 20);
      if (view === "note") {
        const groupId = input.groupId ? String(input.groupId) : "";
        const bucket = groupId ? noteBuckets("all", null).find((item) => item.groupId === groupId) : undefined;
        const all = bucket?.items ?? [];
        const page = all.slice(start, start + limit);
        return { type: "note", total: all.length, items: page, nextCursor: start + page.length < all.length ? String(start + page.length) : null };
      }
      if (view === "conversation") {
        const all = conversationList(String(input.conversationFilter ?? "all"));
        const page = all.slice(start, start + limit);
        return { type: "conversation", total: all.length, items: page, nextCursor: start + page.length < all.length ? String(start + page.length) : null };
      }
      const type = (input.type ?? (view === "home" ? "all" : view)) as (typeof ITEM_TYPES)[number] | "all";
      const all = listOf(type, (input.contextId as string | null) ?? null, view === "home");
      const page = all.slice(start, start + limit);
      return { type, total: all.length, items: page, nextCursor: start + page.length < all.length ? String(start + page.length) : null };
    },
    "workspace.objects": () => ({ items: [], total: 0, nextOffset: null }),
    "workspace.dismissRecent": (input) => ({ key: String(input.key), dismissedAt: new Date().toISOString(), previousDismissedAt: null }),
    "workspace.undismissRecent": (input) => ({ key: String(input.key), restored: true }),
    "workspace.find": (input) => {
      const q = String(input.q).toLowerCase();
      const only = input.view && input.view !== "home" ? String(input.view) : null;
      const perType = Number(input.perType ?? 4);
      const groups: Array<{ type: string; items: unknown[] }> = [];
      const projects = (options.projects ?? []).filter((project) => !only && project.name.toLowerCase().includes(q));
      if (projects.length) groups.push({ type: "project", items: projects.slice(0, perType).map((project) => ({ key: `project:${project.id}`, type: "project", title: project.name, detail: null, open: { kind: "project", id: project.id }, contextId: project.id, contextName: project.name, updatedAt: null, running: false, materialId: null })) });
      for (const type of ITEM_TYPES) {
        if (only && only !== type) continue;
        const ids = [...new Set([null, ...(options.projects ?? []).map((project) => project.id)].flatMap((contextId) => idsOf(type, contextId)))];
        // What is found by name opens where the person is, unless it has a place of its own (a conversation, a project's object).
        const placed = type === "conversation" || ["whiteboard", "mindmap", "draft", "roughcut"].includes(type);
        const hits = ids.map((id) => itemOf(type, id)).filter((item) => item.title.toLowerCase().includes(q)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, perType)
          .map(({ contextId, ...rest }) => (placed || contextId ? { ...rest, contextId } : rest));
        if (hits.length) groups.push({ type, items: hits });
      }
      return { groups };
    },
    "workspace.get": () => ({ uiFacets: facets, sessions: [], runs: [], notes: [], resources: [], shell: shellOf() }),
    "workspace.sessions": (input) => sessions.filter((row) => !("contextId" in input) || row.contextId === (input.contextId ?? null)),
    "workspace.contexts": () => ({ contexts: contexts() }),
    "workspace.loadContext": (input) => ({ contextId: input.contextId ?? null, state: state.workspaces.get(String(input.contextId ?? "")) ?? null, updatedAt: null, damaged: false }),
    "workspace.saveContext": (input) => { state.workspaces.set(String(input.contextId ?? ""), input.state); return { contextId: input.contextId ?? null, trimmed: false, bytes: 0, updatedAt: "2026-01-01T00:00:00.000Z" }; },
    "workspace.setLastContext": (input) => { state.lastContext = (input.contextId as string | null) ?? null; return {}; },
    "conversation.current": (input) => {
      const scope = input.scope as { kind: "global" | "project" | "work" | "resource"; id?: string } | undefined;
      const contextId = (input.contextId as string | null | undefined) ?? null;
      const key = scopeKeyOf(scope, contextId);
      const pinned = state.currentByScope.get(key);
      if (pinned) {
        const hit = sessions.find((row) => row.sessionId === pinned);
        if (hit) return { conversation: hit };
      }
      return { conversation: sessions.find((row) => matchesScope(row, scope, contextId)) ?? null };
    },
    "conversation.new": (input) => {
      const scope = input.scope as { kind: "global" | "project" | "work" | "resource"; id?: string } | undefined;
      const contextId = scope
        ? (scope.kind === "project" ? scope.id! : null)
        : ((input.contextId as string | null | undefined) ?? null);
      const kind = scope ? (scope.kind === "global" ? "shared" : scope.kind) : (contextId ? "project" : "shared");
      const targetId = scope ? (scope.kind === "global" ? null : scope.id!) : contextId;
      const key = scopeKeyOf(scope, contextId);
      const baseId = kind === "shared"
        ? `ses_shared_${sessions.length + 1}`
        : `ses_${contextId ?? "recent"}_${kind}_${String(targetId)}`;
      const incomingChoice = input.choice as { connectionId?: string | null; reasoningEffort?: string | null; contextWindow?: number | null } | undefined;
      const existing = sessions.find((row) => row.sessionId === baseId && Number(row.runCount ?? 0) === 0);
      if (existing) {
        const sid = String(existing.sessionId);
        state.currentByScope.set(key, sid);
        if (incomingChoice) {
          const prev = state.sessionChoices.get(sid) ?? { connectionId: null, reasoningEffort: null, contextWindow: null };
          state.sessionChoices.set(sid, {
            connectionId: incomingChoice.connectionId !== undefined ? incomingChoice.connectionId : prev.connectionId,
            reasoningEffort: incomingChoice.reasoningEffort !== undefined ? incomingChoice.reasoningEffort : prev.reasoningEffort,
            contextWindow: incomingChoice.contextWindow !== undefined ? incomingChoice.contextWindow : prev.contextWindow,
          });
        }
        return { sessionId: sid, title: String(existing.title), kind, targetId, contextId, ...(state.sessionChoices.has(sid) ? { choice: state.sessionChoices.get(sid) } : {}), reused: true };
      }
      const id = sessions.some((row) => row.sessionId === baseId) ? `${baseId}_${sessions.length + 1}` : baseId;
      const title = kind === "shared" ? `对话 ${sessions.length + 1}` : `${String(targetId)} 对话 ${sessions.length + 1}`;
      sessions.push({ sessionId: id, title, kind, targetId, contextId, runCount: 0, activeRunId: null, activeRunStatus: null });
      state.currentByScope.set(key, id);
      if (incomingChoice) {
        state.sessionChoices.set(id, {
          connectionId: incomingChoice.connectionId ?? null,
          reasoningEffort: incomingChoice.reasoningEffort ?? null,
          contextWindow: incomingChoice.contextWindow ?? null,
        });
      }
      return { sessionId: id, title, kind, targetId, contextId, ...(state.sessionChoices.has(id) ? { choice: state.sessionChoices.get(id) } : {}), reused: false };
    },
    "conversation.history": (input) => {
      const scope = input.scope as { kind: "global" | "project" | "work" | "resource"; id?: string } | undefined;
      const contextId = (input.contextId as string | null | undefined) ?? null;
      const key = scopeKeyOf(scope, contextId);
      const matching = sessions.filter((row) => matchesScope(row, scope, contextId));
      const currentId = state.currentByScope.get(key) ?? (matching[0] ? String(matching[0].sessionId) : null);
      return {
        current: currentId,
        items: matching
          .filter((row) => String(row.sessionId) !== currentId)
          .map((row) => ({
            sessionId: String(row.sessionId),
            title: String(row.title),
            excerpt: String(row.excerpt ?? ""),
            runCount: Number(row.runCount ?? 0),
            updatedAt: String(row.updatedAt ?? "2026-01-01T00:00:00.000Z"),
          })),
      };
    },
    "conversation.resume": (input) => {
      const id = String(input.sessionId);
      const found = sessions.find((row) => row.sessionId === id);
      if (!found) return { conversation: null };
      const scope = found.kind === "shared"
        ? { kind: "global" as const }
        : found.kind === "project"
          ? { kind: "project" as const, id: String(found.contextId ?? found.targetId ?? "") }
          : { kind: found.kind as "work" | "resource", id: String(found.targetId ?? "") };
      state.currentByScope.set(scopeKeyOf(scope, (found.contextId as string | null) ?? null), id);
      return { conversation: found };
    },
    "conversation.rename": (input) => {
      const id = String(input.sessionId);
      const title = String(input.title ?? "").trim();
      const found = sessions.find((row) => row.sessionId === id);
      if (found && title) found.title = title;
      return { conversation: { sessionId: id, title } };
    },
    "conversation.delete": (input) => {
      const ids = new Set((input.sessionIds as string[] | undefined) ?? []);
      for (let i = sessions.length - 1; i >= 0; i -= 1) {
        if (ids.has(String(sessions[i]!.sessionId))) sessions.splice(i, 1);
      }
      for (const [k, v] of state.currentByScope.entries()) {
        if (ids.has(v)) state.currentByScope.delete(k);
      }
      for (const id of ids) state.sessionChoices.delete(id);
      return { removed: [...ids], skipped: [], counts: {}, replaced: {} };
    },
    "conversation.setRefs": (input) => {
      const sessionId = String(input.sessionId);
      const refs = ((input.refs as Array<Record<string, unknown>> | undefined) ?? []).map((ref, idx) => ({
        id: `ref_${idx}_${String(ref.targetId)}`,
        kind: String(ref.kind),
        targetId: String(ref.targetId),
        label: String(ref.label ?? ref.ordinalLabel ?? ref.targetId),
        ...(ref.workId ? { workId: String(ref.workId) } : {}),
        ...(ref.ordinalType ? { ordinalType: ref.ordinalType } : {}),
        ...(ref.ordinalNumber !== undefined ? { ordinalNumber: ref.ordinalNumber } : {}),
        ...(ref.ordinalLabel ? { ordinalLabel: ref.ordinalLabel } : {}),
        available: true,
      }));
      state.sessionRefs.set(sessionId, refs);
      return { sessionId, refs };
    },
    "conversation.getChoice": (input) => {
      const sessionId = String(input.sessionId);
      return { sessionId, choice: state.sessionChoices.get(sessionId) ?? null };
    },
    "conversation.setChoice": (input) => {
      const sessionId = String(input.sessionId);
      const patch = (input.choice ?? {}) as { connectionId?: string | null; reasoningEffort?: string | null; contextWindow?: number | null };
      const prev = state.sessionChoices.get(sessionId) ?? { connectionId: null, reasoningEffort: null, contextWindow: null };
      const next = {
        connectionId: patch.connectionId !== undefined ? patch.connectionId : prev.connectionId,
        reasoningEffort: patch.reasoningEffort !== undefined ? patch.reasoningEffort : prev.reasoningEffort,
        contextWindow: patch.contextWindow !== undefined ? patch.contextWindow : prev.contextWindow,
      };
      state.sessionChoices.set(sessionId, next);
      return { sessionId, choice: next };
    },
    "scope.mentionCandidates": (input) => ({ scope: input.scope, items: [] }),
    "settings.setShell": (input) => {
      state.rail = applyRailPatch(state.rail, input.rail as RailPatch | undefined);
      if ("quickNote" in input) state.quickNote = (input.quickNote as ShellPreference["quickNote"]) ?? null;
      if (input.dock && typeof input.dock === "object") {
        state.dock = { ...state.dock, ...(input.dock as Partial<ShellPreference["dock"]>) };
      }
      return {};
    },
  };
  return { handlers, state, sessions };
}

export function installHost(options: HostOptions = {}) {
  const calls: Call[] = [];
  const noticeListeners = new Set<(notice: { topic: string; payload: Record<string, unknown> }) => void>();
  const channel = options.channel ?? "test";
  const appVersion = options.appVersion ?? options.buildInfo?.version ?? "0.1.0";
  const buildInfo = options.buildInfo ?? {
    version: appVersion,
    channel,
    commit: "c79f49a",
    builtAt: "2026-11-08T08:00:00.000Z",
    schemaVersion: 20,
  };
  let updateSettings = { autoCheck: true, autoDownload: true };
  const context = contextHandlers(options);
  const { sessions } = context;
  const state = Object.assign(context.state, {
    /** resourceId → saved time of a video. */
    times: new Map<string, number>(),
    /** resourceId → last page of a comic. */
    pages: new Map<string, string>(),
  });
  const handlers: Record<string, Handler> = {
    ...context.handlers,
    "inventory.overview": () => ({ items: [], totals: {} }),
    "settings.get": () => ({ needsSetup: false, recoveryJobs: [], aiRuntime: "native", connections: [{ purpose: "text" }], appVersion, buildInfo }),
    "update.status": () => ({
      version: buildInfo.version,
      channel: buildInfo.channel,
      commit: buildInfo.commit,
      builtAt: buildInfo.builtAt,
      schemaVersion: buildInfo.schemaVersion,
      state: buildInfo.channel === "release" ? "idle" : "unavailable",
      lastCheckedAt: null,
      availableVersion: null,
      releaseNotes: null,
      targetSchemaVersion: null,
      willUpgradeSchema: false,
      downloadedBytes: 0,
      totalBytes: 0,
      usedDifferential: false,
      error: null,
      errorCode: null,
      settings: updateSettings,
      justUpdated: null,
      skippedVersion: null,
    }),
    "update.settings.get": () => updateSettings,
    "update.settings.set": (input) => {
      updateSettings = { ...updateSettings, ...(input as Partial<typeof updateSettings>) };
      return updateSettings;
    },
    "update.check": () => ({
      version: buildInfo.version,
      channel: buildInfo.channel,
      commit: buildInfo.commit,
      builtAt: buildInfo.builtAt,
      schemaVersion: buildInfo.schemaVersion,
      state: buildInfo.channel === "release" ? "idle" : "unavailable",
      lastCheckedAt: "2026-11-08T10:00:00.000Z",
      availableVersion: null,
      releaseNotes: null,
      targetSchemaVersion: null,
      willUpgradeSchema: false,
      downloadedBytes: 0,
      totalBytes: 0,
      usedDifferential: false,
      error: null,
      errorCode: null,
      settings: updateSettings,
      justUpdated: null,
      skippedVersion: null,
    }),
    "update.restartToUpdate": () => ({ status: "restarting", restarted: true, busyReasons: [], version: null }),
    "notes.list": () => [],
    "quickTasks.list": () => ({ tasks: [] }),
    "session.open": (input) => {
      const contextId = (input.contextId as string | null | undefined) ?? null;
      const id = `ses_${contextId ?? "recent"}_${String(input.kind)}_${String(input.targetId)}`;
      if (!sessions.some((row) => row.sessionId === id)) sessions.push({ sessionId: id, title: String(input.targetId), kind: input.kind, targetId: input.targetId, contextId, runCount: 0, activeRunId: null, activeRunStatus: null });
      return { id, kind: input.kind, targetId: input.targetId };
    },
    "session.stream": (input) => {
      const sid = String(input.sessionId ?? "ses");
      const found = sessions.find((row) => row.sessionId === sid);
      const scope = !found || found.kind === "shared"
        ? { kind: "global" }
        : found.kind === "project"
          ? { kind: "project", id: String(found.contextId ?? found.targetId ?? "") }
          : { kind: String(found.kind), id: String(found.targetId ?? "") };
      return {
        items: [],
        hasMore: false,
        session: { id: sid, kind: String(found?.kind ?? "work"), targetId: found?.targetId ?? null, workId: found?.kind === "work" ? found.targetId : null, resourceId: found?.kind === "resource" ? found.targetId : null },
        scope,
        refs: state.sessionRefs.get(sid) ?? [],
      };
    },
    "scope.records": (input) => ({ scope: input.scope, items: [], total: 0, counts: { all: 0, note: 0, recording: 0, screenshot: 0 }, availableTags: [] }),
    "tags.recent": () => ({ tags: [] }),
    "screenshot.tags": (input) => ({ screenshot: { id: String(input.screenshotId ?? "shot_1"), tags: Array.isArray(input.tags) ? input.tags : [] } }),
    "capture.tags": (input) => ({ session: { id: String(input.sessionId ?? "cap_1"), tags: Array.isArray(input.tags) ? input.tags : [] } }),
    "screenshot.image": (input) => ({ url: `manga-media://h/shot/${String(input.screenshotId ?? input.id ?? "1")}`, mediaType: "image/png" }),
    "screenshot.delete": () => ({ deleted: true }),
    "works.list": (input) => {
      const items = input.kind === "video" || !input.kind ? [work("wv", "video", "res_v1")] : input.kind === "comic" ? [work("wc", "comic", "res_c1")] : [];
      return { items, total: items.length, nextCursor: null };
    },
    "works.open": () => ({ workId: "wv", shelf: "reading", promoted: false }),
    "works.get": (input) => input.workId === "wc"
      ? workDetail("wc", "comic", "合成漫画", [{ id: "res_c1", title: "漫画一", kind: "comic", ordinalLabel: "第 1 话", available: true }])
      : workDetail("wv", "video", "合成动画", [
        { id: "res_v1", title: "开场", kind: "video", ordinalLabel: "第 1 话", available: true },
        { id: "res_v2", title: "后续", kind: "video", ordinalLabel: "第 2 话", available: true },
        { id: "res_c1", title: "漫画一", kind: "comic", ordinalLabel: "第 1 话", available: true },
      ]),
    "covers.list": () => ({ workId: "wv", state: "auto", coverId: null, covers: [] }),
    "video.probe": (input) => ({ resourceId: input.resourceId, revisionId: `rev_${String(input.resourceId)}`, available: true, probe: { durationMs: 120_000 } }),
    "video.audioTracks": () => ({ audio: [] }),
    "video.subtitles": () => ({ subtitles: [] }),
    "video.playbackPlan": () => ({ available: true, plan: { decision: "direct", reasons: [], detail: "" }, copy: null }),
    "video.handle": () => ({ url: "manga-media://h/v", mediaType: "video/mp4", bytes: 1, startMs: 0 }),
    "video.frameIndex": () => { throw Object.assign(new Error("none"), { code: "CAPABILITY_UNAVAILABLE" }); },
    "settings.getMedia": () => ({}),
    "progress.get": (input) => {
      const resourceId = String(input.resourceId);
      const page = state.pages.get(resourceId);
      if (page) return { locator: { kind: "image", pageId: page }, completion: "in_progress" };
      const time = state.times.get(resourceId);
      return { locator: time !== undefined ? { kind: "temporal", startMs: time } : null, completion: "in_progress" };
    },
    "progress.setTime": (input) => { state.times.set(String(input.resourceId), Number(input.timeMs)); return {}; },
    "progress.setPage": (input) => { state.pages.set(String(input.resourceId), String(input.pageId)); return {}; },
    "comic.pages": (input) => ({
      resourceId: input.resourceId, revisionId: "rev_res_c1", title: "合成漫画", direction: null, available: true, warnings: [],
      pages: Array.from({ length: 6 }, (_, index) => ({ id: `p${index}`, index, name: `${index}.png`, width: 800, height: 1200, spread: false, ok: true })),
    }),
    "comic.pageHandles": (input) => ({ pages: (input.pageIds as string[]).map((pageId) => ({ pageId, available: true, kind: "image", url: `manga-media://h/${pageId}`, handle: pageId, mediaType: "image/png", width: 800, height: 1200 })) }),
    ...options.overrides,
  };
  (window as unknown as { manga: unknown }).manga = {
    async state() { return { layout: { channel, pointerPath: "pointer.json", partitions: { data: "d" }, writable: true, recovery: "none" }, writable: true, vaultAvailable: true, appVersion, buildInfo, ...(options.tray ? { tray: true } : {}) }; },
    async command(payload: { commandId: string; input?: Record<string, unknown> }) {
      const input = payload.input ?? {};
      calls.push({ commandId: payload.commandId, input });
      const handler = handlers[payload.commandId];
      if (!handler) return { status: "ok", value: {} };
      try { return { status: "ok", value: handler(input) }; } catch (error) {
        const failure = error as { code?: string; message?: string };
        return { status: "error", error: { code: failure.code ?? "INTERNAL", message: failure.message ?? "failed" } };
      }
    },
    onNotice: (listener: (notice: { topic: string; payload: Record<string, unknown> }) => void) => {
      noticeListeners.add(listener);
      return () => { noticeListeners.delete(listener); };
    },
    async chooseDirectory() { return null; }, async chooseFile() { return null; }, async chooseAudio() { return null; }, async stashSecret() { return null; },
    async reveal() { return { status: "ok", value: {} }; },
  };
  return {
    calls,
    state,
    sessions,
    of: (id: string) => calls.filter((call) => call.commandId === id),
    emitNotice: (topic: string, payload: Record<string, unknown>) => {
      for (const listener of [...noticeListeners]) listener({ topic, payload });
    },
  };
}

/** The page history keeps a place the person stayed on for a moment; a test that goes back stays on each place for that moment. */
export const stay = () => new Promise<void>((resolve) => { setTimeout(resolve, 140); });
