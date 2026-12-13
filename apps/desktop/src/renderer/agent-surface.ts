import { contextKey, type ConversationScope, type WorkspaceTab } from "@manga/contracts";
import { PROJECT_OBJECT_KINDS, str } from "./workspace/model.ts";

/**
 * Contextual scope binding for the right dock and conversation tabs:
 * - Focused work / reader / work-scoped note tabs bind directly to `{ kind: "work", id: workId }`
 *   (or `{ kind: "resource", id: resourceId }` for standalone files) EVEN when `contextId` is a Project,
 *   so work notes, screenshots, clips, recordings, and discussions travel with the work everywhere while
 *   `contextId` stays on `DockScope` for target dialogs (`加入粗剪` / `加入导图` / `截图目标`).
 * - Focused project home and creative object tabs (`whiteboard`, `mindmap`, `draft`, `roughcut`) bind to
 *   `{ kind: "project", id: projectId }`.
 * - Library overview, settings, records, downloads, etc. bind to `{ kind: "project", id: contextId }` when
 *   inside a project, or `{ kind: "global" }` in "最近".
 * Conversations are NEVER eagerly created on tab mount/focus; the dock reads `conversation.current({ scope })` and
 * lazily creates a session only when sending a message or clicking "+ 新对话".
 */

export type DockMode = "work" | "roughcut" | "whiteboard" | "mindmap" | "draft" | "project" | "standard";
export type DockMediaKind = "video" | "comic" | "novel";

export type AgentSurface = {
  /** The workspace context: a project id, or null for "最近". */
  contextId: string | null;
  /** Canonical conversation scope used for read-only lookup and lazy creation. */
  scope: ConversationScope;
  /** A conversation named exactly (a conversation tab). */
  sessionId?: string;
  /** What the pane's quick tasks and empty state are for: reading, comic, video, work, notes, projects, library or agent. */
  page: string;
  resourceId?: string;
  resourceRevisionId?: string;
  resourceTitle?: string;
  workId?: string;
  /** The author of the work the page is about, for the quick tasks' placeholders. */
  author?: string;
  noteObjectId?: string;
  /** The name shown at the top of the pane. */
  label?: string;
  /** Where the composer's text and chosen materials are kept: isolated per scope/session so switching never leaks drafts. */
  draftKey: string;
};

/** What the reader in a tab has said about its book, for the parts a tab's saved target does not hold. */
export type SurfaceFacts = {
  reading?: { resourceId: string; revisionId: string; title: string; workId?: string | null } | null;
  projectName?: string;
};

const PAGE_FOR_MEDIA: Record<string, string> = { novel: "reading", comic: "comic", video: "video" };

function normalizeMediaKind(raw: string | null | undefined): DockMediaKind | null {
  return raw === "video" || raw === "comic" || raw === "novel" ? raw : null;
}

const scopeKey = (scope: ConversationScope): string =>
  scope.kind === "global" ? "global" : `${scope.kind}:${scope.id}`;

const draftKeyOf = (contextId: string | null, subject: string): string => `${contextKey(contextId)}:${subject}`;

/** Computes the contextual `ConversationScope` for a tab in a workspace context. */
export function scopeOfTab(tab: WorkspaceTab | undefined, contextId: string | null, facts: SurfaceFacts = {}): ConversationScope {
  if (!tab) return contextId ? { kind: "project", id: contextId } : { kind: "global" };
  const target = tab.target;

  // Work / standalone-file focused surfaces bind directly to their own shared scope even inside a project.
  if (tab.kind === "reader") {
    const resourceId = str(target.resourceId);
    if (!resourceId) return contextId ? { kind: "project", id: contextId } : { kind: "global" };
    const live = facts.reading?.resourceId === resourceId ? facts.reading : null;
    const workId = str(target.workId) || live?.workId || "";
    return workId ? { kind: "work", id: workId } : { kind: "resource", id: resourceId };
  }
  if (tab.kind === "library" && target.page === "work" && str(target.workId)) {
    return { kind: "work", id: str(target.workId) };
  }
  if (tab.kind === "note") {
    const workId = str(target.workId);
    if (workId) return { kind: "work", id: workId };
    const resourceId = str(target.resourceId);
    if (resourceId) return { kind: "resource", id: resourceId };
  }

  const tabProjectId = tab.kind === "project" || (PROJECT_OBJECT_KINDS as readonly string[]).includes(tab.kind)
    ? str(target.projectId) || contextId
    : null;
  const effectiveProjectId = tabProjectId || contextId;
  if (effectiveProjectId) return { kind: "project", id: effectiveProjectId };

  return { kind: "global" };
}

/** The surface of the focused tab; null when the dock has nothing to show (a conversation tab, or no tab). */
export function surfaceOfTab(tab: WorkspaceTab | undefined, contextId: string | null, facts: SurfaceFacts = {}): AgentSurface | null {
  if (!tab) return null;
  if (tab.kind === "conversation") return null;
  const target = tab.target;
  const scope = scopeOfTab(tab, contextId, facts);
  const effectiveContextId = scope.kind === "project" ? scope.id : contextId;
  const draftContextId = scope.kind === "work" || scope.kind === "resource" ? null : effectiveContextId;

  if (tab.kind === "reader") {
    const resourceId = str(target.resourceId);
    if (!resourceId) return contextSurface(effectiveContextId);
    const live = facts.reading?.resourceId === resourceId ? facts.reading : null;
    const workId = str(target.workId) || live?.workId || undefined;
    return {
      contextId: effectiveContextId,
      scope,
      page: PAGE_FOR_MEDIA[str(target.mediaKind)] ?? "reading",
      resourceId,
      ...(live ? { resourceRevisionId: live.revisionId } : {}),
      resourceTitle: live?.title ?? tab.title,
      ...(workId ? { workId } : {}),
      label: live?.title ?? tab.title,
      draftKey: draftKeyOf(draftContextId, scopeKey(scope)),
    };
  }
  if (tab.kind === "library" && target.page === "work" && str(target.workId)) {
    const workId = str(target.workId);
    const author = str(target.author);
    return {
      contextId: effectiveContextId,
      scope,
      page: "work",
      workId,
      ...(author ? { author } : {}),
      label: tab.title,
      draftKey: draftKeyOf(draftContextId, scopeKey(scope)),
    };
  }
  if (tab.kind === "note" && str(target.objectId)) {
    const objectId = str(target.objectId);
    const resourceId = str(target.resourceId);
    const workId = str(target.workId);
    return {
      contextId: effectiveContextId,
      scope,
      page: "notes",
      noteObjectId: objectId,
      ...(resourceId ? { resourceId } : {}),
      ...(workId ? { workId } : {}),
      label: tab.title,
      draftKey: draftKeyOf(draftContextId, `note:${objectId}`),
    };
  }
  if (scope.kind === "project" && (tab.kind === "project" || (PROJECT_OBJECT_KINDS as readonly string[]).includes(tab.kind))) {
    return {
      contextId: scope.id,
      scope,
      page: "projects",
      label: tab.kind === "roughcut" ? (tab.title || facts.projectName) : (facts.projectName ?? (tab.kind === "project" ? tab.title : undefined)),
      draftKey: draftKeyOf(scope.id, scopeKey(scope)),
    };
  }
  return contextSurface(effectiveContextId);
}

/** The context's current conversation: where the library, search, records, downloads and settings talk. */
export function contextSurface(contextId: string | null, label?: string): AgentSurface {
  const scope: ConversationScope = contextId ? { kind: "project", id: contextId } : { kind: "global" };
  return { contextId, scope, page: "library", ...(label ? { label } : {}), draftKey: draftKeyOf(contextId, scopeKey(scope)) };
}

/** A conversation named exactly: what a conversation tab shows. */
export function sessionSurface(sessionId: string, contextId: string | null, label?: string, scope?: ConversationScope): AgentSurface {
  const effectiveScope: ConversationScope = scope ?? (contextId ? { kind: "project", id: contextId } : { kind: "global" });
  return { contextId, scope: effectiveScope, sessionId, page: "agent", ...(label ? { label } : {}), draftKey: draftKeyOf(contextId, `session:${sessionId}`) };
}

/** Whether the surface is the same conversation as another: a change of surface that is not one keeps the pane's session and run. */
export function sameSurface(a: AgentSurface | null, b: AgentSurface | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.draftKey === b.draftKey && a.contextId === b.contextId && scopeKey(a.scope) === scopeKey(b.scope);
}

/**
 * Contextual right-dock scope metadata derived for ANY focused tab, including full-screen `conversation` and `roughcut` tabs.
 * `contextId` preserves the active project workspace even when `scope` binds to a work/resource so target dialogs
 * (`加入粗剪` / `加入导图` / `截图目标`) default to the active project.
 */
export type DockScope = {
  scope: ConversationScope;
  contextId: string | null;
  /** Contextual right-dock layout mode (`work`, `roughcut`, `whiteboard`, `mindmap`, `draft`, `project`, or `standard`). */
  dockMode: DockMode;
  /** Human-readable name for the scope header (project name, roughcut title, work title, file title, or empty for global). */
  label: string;
  /** Active work id when focused on a work page, reader episode, or work-scoped note. */
  workId: string | null;
  /** Active resource id when focused on a media reader or note with a source resource. */
  resourceId: string | null;
  /** Active revision id when focused on a live reader. */
  resourceRevisionId: string | null;
  /** Active media kind when focused on a reader, work home, or work-scoped note (`video` | `comic` | `novel`). */
  mediaKind: DockMediaKind | null;
  /** Focused object id for contextual tabs (e.g. `cutId` on a Rough Cut tab, or `objectId` on a creative/note tab). */
  activeObjectId: string | null;
  /** Focused object title for contextual tabs (`whiteboard`, `mindmap`, `draft`, `roughcut`, or `note`). */
  activeObjectTitle: string | null;
  /** True when the main area focuses a full-screen conversation tab so the dock hides its duplicate `对话` tab. */
  chatHidden: boolean;
  /** Active full-screen conversation session id when `chatHidden` is true, so asset cards can cite directly into it. */
  activeConversationSessionId: string | null;
  /** Stable draft key for quick-note input in this scope. */
  draftKey: string;
};

/** Derives the right dock's contextual scope for any focused tab (null when no tab exists, or on full-width Downloads tabs). */
export function dockScopeOfTab(
  tab: WorkspaceTab | undefined,
  contextId: string | null,
  facts: SurfaceFacts = {},
  conversationScope?: { scope?: ConversationScope | null; label?: string | null },
): DockScope | null {
  if (!tab || tab.kind === "downloads") return null;
  if (tab.kind === "conversation") {
    const sessionId = str(tab.target.sessionId) || null;
    const scope: ConversationScope = conversationScope?.scope ?? (contextId ? { kind: "project", id: contextId } : { kind: "global" });
    const effectiveContextId = scope.kind === "project" ? scope.id : contextId;
    const label = scope.kind === "project"
      ? (facts.projectName ?? conversationScope?.label ?? "")
      : (conversationScope?.label ?? "");
    return {
      scope,
      contextId: effectiveContextId,
      dockMode: "standard",
      label,
      workId: scope.kind === "work" ? scope.id : null,
      resourceId: scope.kind === "resource" ? scope.id : null,
      resourceRevisionId: null,
      mediaKind: null,
      activeObjectId: sessionId,
      activeObjectTitle: null,
      chatHidden: true,
      activeConversationSessionId: sessionId,
      draftKey: draftKeyOf(effectiveContextId, scopeKey(scope)),
    };
  }
  const surface = surfaceOfTab(tab, contextId, facts);
  if (!surface) return null;
  const target = tab.target;
  const isWorkHome = tab.kind === "library" && target.page === "work" && Boolean(str(target.workId));
  const isWorkScopedNote = tab.kind === "note" && (surface.scope.kind === "work" || surface.scope.kind === "resource");
  const isRoughcut = tab.kind === "roughcut";
  const isWhiteboard = tab.kind === "whiteboard";
  const isMindmap = tab.kind === "mindmap";
  const isDraft = tab.kind === "draft";
  const isProjectSurface = tab.kind === "project" && Boolean(str(target.projectId));

  let dockMode: DockMode = "standard";
  if (isRoughcut) dockMode = "roughcut";
  else if (isWhiteboard) dockMode = "whiteboard";
  else if (isMindmap) dockMode = "mindmap";
  else if (isDraft) dockMode = "draft";
  else if (tab.kind === "reader" || isWorkHome || isWorkScopedNote) dockMode = "work";
  else if (isProjectSurface) dockMode = "project";

  let mediaKind: DockMediaKind | null = null;
  if (tab.kind === "reader") {
    mediaKind = normalizeMediaKind(str(target.mediaKind));
  } else if (isWorkHome) {
    mediaKind = normalizeMediaKind(str(target.kind) || str(target.mediaKind));
  } else if (isWorkScopedNote) {
    mediaKind = normalizeMediaKind(str(target.mediaKind) || str(target.kind));
  }

  const activeObjectId = isRoughcut || (PROJECT_OBJECT_KINDS as readonly string[]).includes(tab.kind) || tab.kind === "note"
    ? (str(target.objectId) || null)
    : null;

  const activeObjectTitle = activeObjectId && tab.title.trim() ? tab.title.trim() : null;

  const label = isRoughcut
    ? (tab.title || facts.projectName || "")
    : surface.scope.kind === "project"
      ? (facts.projectName ?? surface.label ?? "")
      : (surface.label ?? surface.resourceTitle ?? "");

  return {
    scope: surface.scope,
    contextId: surface.contextId,
    dockMode,
    label,
    workId: surface.workId ?? (surface.scope.kind === "work" ? surface.scope.id : null),
    resourceId: surface.resourceId ?? (surface.scope.kind === "resource" ? surface.scope.id : null),
    resourceRevisionId: surface.resourceRevisionId ?? null,
    mediaKind,
    activeObjectId,
    activeObjectTitle,
    chatHidden: false,
    activeConversationSessionId: null,
    draftKey: surface.draftKey,
  };
}
