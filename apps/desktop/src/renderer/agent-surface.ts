import { contextKey, type ConversationScope, type WorkspaceTab } from "@manga/contracts";
import { PROJECT_OBJECT_KINDS, str } from "./workspace/model.ts";

/**
 * Two-layer conversation scope binding for the right dock and conversation tabs:
 * - Explicit Project layer: any tab inside a project (`contextId !== null`) or any project/creative object tab binds to
 *   `{ kind: "project", id: projectId }`.
 * - Implicit Work / File layer (outside any project, i.e., "最近"):
 *   - Reading any episode/volume of a work or viewing the work's detail page binds to `{ kind: "work", id: workId }`,
 *     so switching episodes continues one topic conversation seamlessly.
 *   - Reading a standalone file with no work binds to `{ kind: "resource", id: resourceId }`.
 *   - Library overview, settings, records, downloads, etc. bind to `{ kind: "global" }`.
 * Conversations are NEVER eagerly created on tab mount/focus; the dock reads `conversation.current({ scope })` and
 * lazily creates a session only when sending a message or clicking "+ 新对话".
 */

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

const scopeKey = (scope: ConversationScope): string =>
  scope.kind === "global" ? "global" : `${scope.kind}:${scope.id}`;

const draftKeyOf = (contextId: string | null, subject: string): string => `${contextKey(contextId)}:${subject}`;

/** Computes the canonical two-layer `ConversationScope` for a tab in a workspace context. */
export function scopeOfTab(tab: WorkspaceTab | undefined, contextId: string | null, facts: SurfaceFacts = {}): ConversationScope {
  if (!tab) return contextId ? { kind: "project", id: contextId } : { kind: "global" };
  const target = tab.target;
  const tabProjectId = tab.kind === "project" || (PROJECT_OBJECT_KINDS as readonly string[]).includes(tab.kind)
    ? str(target.projectId) || contextId
    : null;
  const effectiveProjectId = tabProjectId || contextId;
  if (effectiveProjectId) return { kind: "project", id: effectiveProjectId };

  if (tab.kind === "reader") {
    const resourceId = str(target.resourceId);
    if (!resourceId) return { kind: "global" };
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
  return { kind: "global" };
}

/** The surface of the focused tab; null when the dock has nothing to show (a conversation tab, or no tab). */
export function surfaceOfTab(tab: WorkspaceTab | undefined, contextId: string | null, facts: SurfaceFacts = {}): AgentSurface | null {
  if (!tab) return null;
  if (tab.kind === "conversation") return null;
  const target = tab.target;
  const scope = scopeOfTab(tab, contextId, facts);
  const effectiveContextId = scope.kind === "project" ? scope.id : contextId;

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
      draftKey: draftKeyOf(effectiveContextId, scopeKey(scope)),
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
      draftKey: draftKeyOf(effectiveContextId, scopeKey(scope)),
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
      draftKey: draftKeyOf(effectiveContextId, `note:${objectId}`),
    };
  }
  if (scope.kind === "project" && (tab.kind === "project" || (PROJECT_OBJECT_KINDS as readonly string[]).includes(tab.kind))) {
    return {
      contextId: scope.id,
      scope,
      page: "projects",
      label: facts.projectName ?? (tab.kind === "project" ? tab.title : undefined),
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
