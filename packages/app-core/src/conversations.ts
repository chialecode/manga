import {
  MangaError,
  contextFromKey,
  createId,
  type ContextId,
  type ConversationKind,
  type ConversationScope,
  type SessionRefInput,
  type SessionRefKind,
  type SessionRefView,
} from "@manga/contracts";
import type { AgentChatSettings } from "@manga/contracts/models";
import type { DrizzleStore } from "@manga/storage-drizzle";
import { conversationChoiceKey, initialConversationChoice, mergeChatChoice, readConversationChoice, writeConversationChoice } from "./agent-settings.ts";
import { describeObject, isObjectKind } from "./creative/objects.ts";
import type { ProjectService, ProjectSummary } from "./creative/projects.ts";
import { formatResourceDisplayName } from "./domain/resource-label.ts";
import { logicalUnitOfResource, resolveVirtualMediaTarget, resolveWorkFamily, workFamilyKey, type LogicalUnit } from "./domain/virtual-entry.ts";

export type ConversationView = {
  sessionId: string;
  title: string;
  contextId: ContextId;
  scope: ConversationScope;
  kind: ConversationKind;
  createdAt: string;
  updatedAt: string;
  runCount: number;
};
export type HistoryItem = ConversationView & { excerpt: string };

type Row = {
  id: string;
  title: string;
  kind: string;
  target_id: string | null;
  project_id: string | null;
  created_at: string;
  updated_at: string;
};

type RefRow = {
  id: string;
  session_id: string;
  kind: string;
  target_id: string;
  work_id: string | null;
  unit_kind: string | null;
  ordinal_type: string | null;
  ordinal_number: number | null;
  ordinal_label: string | null;
  added_at: string;
};

const TOPIC_KINDS = new Set<string>(["shared", "project", "work", "resource"]);

/** Converts a workspace context id (`null` = 最近, `string` = project id) into its conversation scope. */
export const scopeFromContextId = (contextId: ContextId): ConversationScope =>
  contextId ? { kind: "project", id: contextId } : { kind: "global" };

/** Extracts a canonical ConversationScope from a command input carrying either `scope` or `contextId`. */
export const scopeFromInput = (input: { scope?: ConversationScope; contextId?: ContextId }): ConversationScope =>
  input.scope ?? scopeFromContextId(input.contextId ?? null);

/** Derives the canonical ConversationScope of an `agent_sessions` row. */
export function scopeOfSessionRow(row: { kind: string; target_id: string | null; project_id: string | null }): ConversationScope {
  if (row.project_id) return { kind: "project", id: row.project_id };
  if (row.kind === "project" && row.target_id) return { kind: "project", id: row.target_id };
  if (row.kind === "work" && row.target_id) return { kind: "work", id: row.target_id };
  if (row.kind === "resource" && row.target_id) return { kind: "resource", id: row.target_id };
  return { kind: "global" };
}

/** Where the current general conversation of a context is recorded: "最近" and each project have their own. */
export const currentKey = (contextId: ContextId): string => (contextId ? `conversation.current.project.${contextId}` : "conversation.current.recent");

/** Canonical `schema_meta` key for the current conversation of any scope; Bangumi work siblings share one key. */
export function scopeCurrentKey(store: DrizzleStore, scope: ConversationScope): string {
  switch (scope.kind) {
    case "project": return `conversation.current.project.${scope.id}`;
    case "global": return "conversation.current.recent";
    case "work": return `conversation.current.entry.${workFamilyKey(store, scope.id)}`;
    case "resource": return `conversation.current.resource.${scope.id}`;
  }
}

const EXCERPT_CHARS = 80;
const TITLE_CHARS = 20;

const stamp = (date: Date): string => {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** The name a new conversation is made with: "对话" and the minute it was made, in local time. */
export const autoName = (createdAt: string): string => `对话 ${stamp(new Date(createdAt))}`;

/** The name the first message gives: its first line that has text, with the spaces run together, 20 characters at most; "…" when it was longer. */
export function titleFrom(text: string): string {
  const line = text.split(/\r?\n/).map((item) => item.replace(/\s+/g, " ").trim()).find((item) => item.length > 0) ?? "";
  const chars = [...line];
  return chars.length > TITLE_CHARS ? `${chars.slice(0, TITLE_CHARS).join("")}…` : line;
}

const asScope = (target: ContextId | ConversationScope): ConversationScope =>
  typeof target === "object" && target !== null ? target : scopeFromContextId(target);

function columnsOfScope(scope: ConversationScope): { kind: ConversationKind; targetId: string | null; projectId: string | null } {
  switch (scope.kind) {
    case "project": return { kind: "project", targetId: scope.id, projectId: scope.id };
    case "work": return { kind: "work", targetId: scope.id, projectId: null };
    case "resource": return { kind: "resource", targetId: scope.id, projectId: null };
    case "global": return { kind: "shared", targetId: null, projectId: null };
  }
}

/**
 * Scope-aware topic conversation service (two-layer scope model).
 * - Explicit project scopes (`project`) own `kind = 'project'` sessions (`project_id = projectId`).
 * - Implicit work scopes (`work`) aggregate `kind = 'work'` sessions (`project_id IS NULL`) across `resolveWorkFamily`
 *   so switching episodes or Bangumi sibling versions stays on one continuous conversation thread.
 * - Standalone files (`resource`) own `kind = 'resource'` sessions (`project_id IS NULL`).
 * - Global / library / home (`global`) owns `kind = 'shared'` sessions (`project_id IS NULL`).
 * Every topic conversation is lazily created (never on tab open), resumable, renamable, movable across scopes,
 * and deletable without ever auto-spawning an empty replacement.
 */
export class ConversationService {
  private readonly store: DrizzleStore;

  constructor(store: DrizzleStore) {
    this.store = store;
  }

  private assertScopeExists(scope: ConversationScope): void {
    if (scope.kind === "project") {
      if (!this.store.sqlite.prepare("SELECT 1 FROM projects WHERE id = ?").get(scope.id)) {
        throw new MangaError("NOT_FOUND", "the project does not exist");
      }
    } else if (scope.kind === "work") {
      const exists = this.store.sqlite.prepare("SELECT 1 FROM works WHERE id = ?").get(scope.id)
        || this.store.sqlite.prepare("SELECT 1 FROM removed_works WHERE id = ?").get(scope.id);
      if (!exists) throw new MangaError("NOT_FOUND", "the work does not exist");
    } else if (scope.kind === "resource") {
      if (!this.store.sqlite.prepare("SELECT 1 FROM resources WHERE id = ?").get(scope.id)) {
        throw new MangaError("NOT_FOUND", "the resource does not exist");
      }
    }
  }

  private sessionsInScope(scope: ConversationScope): Row[] {
    if (scope.kind === "project") {
      return this.store.sqlite.prepare(
        "SELECT id, title, kind, target_id, project_id, created_at, updated_at FROM agent_sessions WHERE kind = 'project' AND project_id = ? ORDER BY updated_at DESC, rowid DESC",
      ).all(scope.id) as Row[];
    }
    if (scope.kind === "global") {
      return this.store.sqlite.prepare(
        "SELECT id, title, kind, target_id, project_id, created_at, updated_at FROM agent_sessions WHERE kind = 'shared' AND project_id IS NULL ORDER BY updated_at DESC, rowid DESC",
      ).all() as Row[];
    }
    if (scope.kind === "work") {
      const family = resolveWorkFamily(this.store, scope.id);
      const marks = family.map(() => "?").join(",");
      return this.store.sqlite.prepare(
        `SELECT id, title, kind, target_id, project_id, created_at, updated_at FROM agent_sessions WHERE kind = 'work' AND project_id IS NULL AND target_id IN (${marks}) ORDER BY updated_at DESC, rowid DESC`,
      ).all(...family) as Row[];
    }
    return this.store.sqlite.prepare(
      "SELECT id, title, kind, target_id, project_id, created_at, updated_at FROM agent_sessions WHERE kind = 'resource' AND project_id IS NULL AND target_id = ? ORDER BY updated_at DESC, rowid DESC",
    ).all(scope.id) as Row[];
  }

  private view(row: Row): ConversationView {
    const runs = this.store.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE session_id = ?").get(row.id) as { n: number };
    return {
      sessionId: row.id,
      title: row.title,
      contextId: contextFromKey(row.project_id),
      scope: scopeOfSessionRow(row),
      kind: row.kind as ConversationKind,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      runCount: runs.n,
    };
  }

  scopeOfSession(sessionId: string): ConversationScope | null {
    const row = this.store.sqlite.prepare("SELECT kind, target_id, project_id FROM agent_sessions WHERE id = ?").get(sessionId) as Pick<Row, "kind" | "target_id" | "project_id"> | undefined;
    return row ? scopeOfSessionRow(row) : null;
  }

  /** The current conversation of the scope or context, or null when there is none yet (never creates one). */
  current(target: ContextId | ConversationScope): ConversationView | null {
    const scope = asScope(target);
    const rows = this.sessionsInScope(scope);
    const key = scopeCurrentKey(this.store, scope);
    const recorded = this.store.getMeta(key);
    const row = rows.find((item) => item.id === recorded) ?? rows[0];
    if (!row) return null;
    if (row.id !== recorded) this.store.setMeta(key, row.id);
    return this.view(row);
  }

  private assertTextConnection(connectionId: string | null | undefined): void {
    if (!connectionId) return;
    if (!this.store.sqlite.prepare("SELECT 1 FROM provider_connections WHERE id = ? AND purpose = 'text'").get(connectionId)) {
      throw new MangaError("VALIDATION_ERROR", "the chosen model is not a text connection", { details: { field: "choice.connectionId" } });
    }
  }

  /**
   * Starts a new current conversation for the scope or context. The one that was current moves into the history as it is.
   * A conversation that has no messages yet is reused instead, so pressing "+ 新对话" twice never leaves empty clutter.
   * Seeds `conversation.choice.<sessionId>` from the project's model (if any) or `settings.agent.chat` (A-151), merged with any pre-session `choice`.
   */
  start(target: ContextId | ConversationScope, grantHandle: string, choicePatch?: Partial<AgentChatSettings>): ConversationView & { reused: boolean; choice: AgentChatSettings } {
    const scope = asScope(target);
    this.assertScopeExists(scope);
    this.assertTextConnection(choicePatch?.connectionId);
    const hasPatch = Boolean(choicePatch && (choicePatch.connectionId !== undefined || choicePatch.reasoningEffort !== undefined || choicePatch.contextWindow !== undefined));
    const current = this.current(scope);
    if (current && current.runCount === 0) {
      const choice = hasPatch
        ? this.setChoice(current.sessionId, choicePatch!)
        : (readConversationChoice(this.store, current.sessionId) ?? initialConversationChoice(this.store, current.contextId));
      return { ...current, choice, reused: true };
    }
    const id = createId("ses");
    const now = new Date().toISOString();
    const title = autoName(now);
    const { kind, targetId, projectId } = columnsOfScope(scope);
    const key = scopeCurrentKey(this.store, scope);
    let savedChoice!: AgentChatSettings;
    this.store.sqlite.transaction(() => {
      this.store.sqlite.prepare("INSERT INTO agent_sessions(id, title, grant_handle, kind, target_id, project_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
        .run(id, title, grantHandle, kind, targetId, projectId, now, now);
      this.store.setMeta(key, id);
      savedChoice = writeConversationChoice(this.store, id, mergeChatChoice(initialConversationChoice(this.store, projectId), choicePatch));
    })();
    return { sessionId: id, title, contextId: contextFromKey(projectId), scope, kind, createdAt: now, updatedAt: now, runCount: 0, choice: savedChoice, reused: false };
  }

  /** Reads the saved model/thinking/window choice for a conversation, or null when inheriting defaults. */
  getChoice(sessionId: string): AgentChatSettings | null {
    if (!this.store.sqlite.prepare("SELECT 1 FROM agent_sessions WHERE id = ?").get(sessionId)) {
      throw new MangaError("NOT_FOUND", "the conversation does not exist");
    }
    return readConversationChoice(this.store, sessionId);
  }

  /** Saves a model/thinking/window choice onto this conversation only (A-151), never mutating defaults or project settings. */
  setChoice(sessionId: string, patch: Partial<AgentChatSettings>): AgentChatSettings {
    const row = this.store.sqlite.prepare("SELECT id, project_id FROM agent_sessions WHERE id = ?").get(sessionId) as { id: string; project_id: string | null } | undefined;
    if (!row) throw new MangaError("NOT_FOUND", "the conversation does not exist");
    this.assertTextConnection(patch.connectionId);
    const base = readConversationChoice(this.store, sessionId) ?? initialConversationChoice(this.store, row.project_id);
    return writeConversationChoice(this.store, sessionId, mergeChatChoice(base, patch));
  }

  private scopeLabelOf(scope: ConversationScope): string | null {
    if (scope.kind === "work") {
      const row = (this.store.sqlite.prepare("SELECT title FROM works WHERE id = ?").get(scope.id)
        ?? this.store.sqlite.prepare("SELECT title FROM removed_works WHERE id = ?").get(scope.id)) as { title: string } | undefined;
      return row?.title ?? null;
    }
    if (scope.kind === "resource") {
      const row = this.store.sqlite.prepare("SELECT title FROM resources WHERE id = ?").get(scope.id) as { title: string } | undefined;
      return row?.title ?? null;
    }
    if (scope.kind === "project") {
      const row = this.store.sqlite.prepare("SELECT name FROM projects WHERE id = ?").get(scope.id) as { name: string } | undefined;
      return row?.name ?? null;
    }
    return null;
  }

  /** The other conversations of the scope or context, newest first, each with the start of what was said first. */
  history(target: ContextId | ConversationScope, limit = 50): { current: string | null; scopeLabel: string | null; items: HistoryItem[] } {
    const scope = asScope(target);
    const current = this.current(scope);
    const rows = this.sessionsInScope(scope).filter((row) => row.id !== current?.sessionId).slice(0, limit);
    const first = this.store.sqlite.prepare(`SELECT m.text AS text FROM agent_messages m JOIN agent_runs r ON r.id = m.run_id
      WHERE r.session_id = ? AND m.role = 'user' ORDER BY r.created_at, m.rowid LIMIT 1`);
    return {
      current: current?.sessionId ?? null,
      scopeLabel: this.scopeLabelOf(scope),
      items: rows.map((row) => {
        const text = (first.get(row.id) as { text: string } | undefined)?.text ?? "";
        const clean = text.replace(/\s+/g, " ").trim();
        return { ...this.view(row), excerpt: [...clean].length > EXCERPT_CHARS ? `${[...clean].slice(0, EXCERPT_CHARS).join("")}…` : clean };
      }),
    };
  }

  /** Continue any topic conversation (`shared`, `project`, `work`, `resource`) from history: it becomes the current one of its scope. */
  resume(sessionId: string): ConversationView {
    const row = this.store.sqlite.prepare("SELECT id, title, kind, target_id, project_id, created_at, updated_at FROM agent_sessions WHERE id = ?").get(sessionId) as Row | undefined;
    if (!row) throw new MangaError("NOT_FOUND", "the conversation does not exist");
    if (!TOPIC_KINDS.has(row.kind)) throw new MangaError("VALIDATION_ERROR", "only a topic conversation can be continued from the history", { details: { reason: "kind" } });
    const now = new Date().toISOString();
    const scope = scopeOfSessionRow(row);
    this.store.setMeta(scopeCurrentKey(this.store, scope), row.id);
    this.store.sqlite.prepare("UPDATE agent_sessions SET updated_at = ? WHERE id = ?").run(now, row.id);
    return this.view({ ...row, updated_at: now });
  }

  /**
   * The first thing said in a topic conversation names it (A-127): while its name is still the timestamp auto-name,
   * the name becomes the start of the first line of the message (20 chars max). Manual names and multi-turn chats stay untouched.
   */
  autoTitle(sessionId: string, text: string): string | null {
    const row = this.store.sqlite.prepare("SELECT id, title, kind, created_at FROM agent_sessions WHERE id = ?").get(sessionId) as Pick<Row, "id" | "title" | "kind" | "created_at"> | undefined;
    if (!row || !TOPIC_KINDS.has(row.kind)) return null;
    if (row.title !== autoName(row.created_at)) return null;
    const spoken = this.store.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE session_id = ?").get(sessionId) as { n: number };
    if (spoken.n > 1) return null;
    const name = titleFrom(text);
    if (!name) return null;
    const changed = this.store.sqlite.prepare("UPDATE agent_sessions SET title = ? WHERE id = ? AND title = ?").run(name, sessionId, row.title).changes;
    return changed ? name : null;
  }

  /** Whether this topic conversation is still untitled on its first turn and eligible for model-generated inline titling. */
  isEligibleForInlineTitle(sessionId: string): boolean {
    const row = this.store.sqlite.prepare("SELECT id, title, kind, created_at FROM agent_sessions WHERE id = ?").get(sessionId) as Pick<Row, "id" | "title" | "kind" | "created_at"> | undefined;
    if (!row || !TOPIC_KINDS.has(row.kind)) return false;
    if (row.title !== autoName(row.created_at)) return false;
    const spoken = this.store.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE session_id = ?").get(sessionId) as { n: number };
    return spoken.n <= 1;
  }

  /**
   * Persists a model-generated inline title for an untitled topic conversation, leaving any manual user rename untouched.
   * Accepts replacing either the original timestamp auto-name or the synchronous first-line fallback title from `autoTitle`.
   */
  applyGeneratedTitle(sessionId: string, title: string, fallbackTitle?: string | null): string | null {
    const cleaned = title.replace(/\s+/g, " ").trim();
    if (!cleaned) return null;
    const chars = [...cleaned];
    const name = chars.length > 60 ? chars.slice(0, 60).join("").trim() : cleaned;
    if (!name) return null;
    const row = this.store.sqlite.prepare("SELECT id, title, kind, created_at FROM agent_sessions WHERE id = ?").get(sessionId) as Pick<Row, "id" | "title" | "kind" | "created_at"> | undefined;
    if (!row || !TOPIC_KINDS.has(row.kind)) return null;
    const matchesAuto = row.title === autoName(row.created_at);
    const matchesFallback = Boolean(fallbackTitle && row.title === fallbackTitle);
    if (!matchesAuto && !matchesFallback) return null;
    const changed = this.store.sqlite.prepare("UPDATE agent_sessions SET title = ? WHERE id = ? AND title = ?").run(name, sessionId, row.title).changes;
    return changed ? name : null;
  }

  /** A new name for a conversation of any kind. */
  rename(sessionId: string, title: string): ConversationView {
    const name = title.replace(/\s+/g, " ").trim();
    if (!name) throw new MangaError("VALIDATION_ERROR", "a conversation needs a name", { details: { reason: "title" } });
    const row = this.store.sqlite.prepare("SELECT id, title, kind, target_id, project_id, created_at, updated_at FROM agent_sessions WHERE id = ?").get(sessionId) as Row | undefined;
    if (!row) throw new MangaError("NOT_FOUND", "the conversation does not exist");
    this.store.sqlite.prepare("UPDATE agent_sessions SET title = ? WHERE id = ?").run(name, sessionId);
    return this.view({ ...row, title: name });
  }

  /** Seeds an idempotent `agent_session_refs` row for a moved/promoted work or resource session so context stays attached. */
  private seedMovedOriginRef(sessionId: string, oldKind: string, oldTargetId: string | null, now: string): void {
    if (!oldTargetId || (oldKind !== "work" && oldKind !== "resource")) return;
    const sqlite = this.store.sqlite;
    let refKind: "work" | "unit" | "resource";
    let workId: string | null = null;
    let unitKind: "ordinal" | "sole" | null = null;
    let ordinalType: string | null = null;
    let ordinalNumber: number | null = null;
    let ordinalLabel: string | null = null;
    if (oldKind === "work") {
      refKind = "work";
      workId = oldTargetId;
    } else {
      const res = sqlite.prepare("SELECT work_id FROM resources WHERE id = ?").get(oldTargetId) as { work_id: string | null } | undefined;
      if (res?.work_id) {
        refKind = "unit";
        workId = res.work_id;
        const unit = logicalUnitOfResource(this.store, oldTargetId);
        if (unit) {
          unitKind = unit.kind;
          if (unit.kind === "ordinal") {
            ordinalType = unit.type ?? null;
            ordinalNumber = unit.number ?? null;
            ordinalLabel = unit.label ?? null;
          } else {
            ordinalLabel = unit.label ?? null;
          }
        }
      } else {
        refKind = "resource";
      }
    }
    if (sqlite.prepare("SELECT 1 FROM agent_session_refs WHERE session_id = ? AND kind = ? AND target_id = ? LIMIT 1").get(sessionId, refKind, oldTargetId)) return;
    sqlite.prepare(
      "INSERT INTO agent_session_refs(id, session_id, kind, target_id, work_id, unit_kind, ordinal_type, ordinal_number, ordinal_label, added_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(createId("sref"), sessionId, refKind, oldTargetId, workId, unitKind, ordinalType, ordinalNumber, ordinalLabel, now);
  }

  /** Ensures a moved work/resource conversation's live target is present in the destination project's materials (manual origin, A-152/A-157). */
  private ensureProjectMaterialForOrigin(projectId: string, oldKind: string, oldTargetId: string | null, now: string): void {
    if (!oldTargetId || (oldKind !== "work" && oldKind !== "resource")) return;
    const sqlite = this.store.sqlite;
    let matKind: "work" | "resource" | null = null;
    let matTargetId: string | null = null;
    let label = "";
    if (oldKind === "work") {
      const work = sqlite.prepare("SELECT title FROM works WHERE id = ?").get(oldTargetId) as { title: string } | undefined;
      if (work) { matKind = "work"; matTargetId = oldTargetId; label = work.title; }
    } else {
      const res = sqlite.prepare("SELECT title, work_id FROM resources WHERE id = ?").get(oldTargetId) as { title: string; work_id: string | null } | undefined;
      if (res?.work_id) {
        const work = sqlite.prepare("SELECT title FROM works WHERE id = ?").get(res.work_id) as { title: string } | undefined;
        if (work) { matKind = "work"; matTargetId = res.work_id; label = work.title; }
      }
      if (!matKind && res) { matKind = "resource"; matTargetId = oldTargetId; label = res.title; }
    }
    if (!matKind || !matTargetId) return;
    if (sqlite.prepare("SELECT 1 FROM project_materials WHERE project_id = ? AND kind = ? AND target_id = ? LIMIT 1").get(projectId, matKind, matTargetId)) return;
    const order = (sqlite.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM project_materials WHERE project_id = ?").get(projectId) as { n: number }).n;
    sqlite.prepare("INSERT INTO project_materials(id, project_id, kind, target_id, label, sort_order, added_at, origin) VALUES (?,?,?,?,?,?,?,?)")
      .run(createId("pmt"), projectId, matKind, matTargetId, label.slice(0, 200), order, now, "manual");
    sqlite.prepare("DELETE FROM project_material_exclusions WHERE project_id = ? AND kind = ? AND target_id = ?").run(projectId, matKind, matTargetId);
    sqlite.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, projectId);
  }

  /**
   * Moves any topic conversation (`shared`, `project`, `work`, `resource`) to another scope or context.
   * - Leaving a project atomically marks pending `agent_proposals` belonging to that session as `stale`.
   * - Moving an outside-project `work`/`resource` conversation into a project seeds an `agent_session_refs` row and
   *   adds its live work/resource to `project_materials` (`manual`) so the project's Agent can read it immediately (A-152/A-157).
   */
  move(sessionId: string, target: ContextId | ConversationScope): ConversationView {
    const sqlite = this.store.sqlite;
    const row = sqlite.prepare("SELECT id, title, kind, target_id, project_id, created_at, updated_at FROM agent_sessions WHERE id = ?").get(sessionId) as Row | undefined;
    if (!row) throw new MangaError("NOT_FOUND", "the conversation does not exist");
    if (!TOPIC_KINDS.has(row.kind)) throw new MangaError("VALIDATION_ERROR", "only a topic conversation can be moved to another scope", { details: { reason: "kind" } });
    const toScope = asScope(target);
    this.assertScopeExists(toScope);
    const fromScope = scopeOfSessionRow(row);
    const { kind, targetId, projectId } = columnsOfScope(toScope);
    if (row.kind === kind && (row.target_id ?? null) === targetId && (row.project_id ?? null) === projectId) {
      return this.view(row);
    }
    const fromKey = scopeCurrentKey(this.store, fromScope);
    const now = new Date().toISOString();
    sqlite.transaction(() => {
      sqlite.prepare("UPDATE agent_sessions SET kind = ?, target_id = ?, project_id = ? WHERE id = ?").run(kind, targetId, projectId, sessionId);
      if (this.store.getMeta(fromKey) === sessionId) this.store.setMeta(fromKey, "");
      if (row.project_id === null && projectId !== null && (row.kind === "work" || row.kind === "resource")) {
        this.seedMovedOriginRef(sessionId, row.kind, row.target_id, now);
        this.ensureProjectMaterialForOrigin(projectId, row.kind, row.target_id, now);
      }
      if (row.project_id !== null && row.project_id !== projectId) {
        sqlite.prepare(
          "UPDATE agent_proposals SET status = 'stale', decided_at = ?, result_json = ? WHERE session_id = ? AND status = 'pending'",
        ).run(now, JSON.stringify({ code: "session_moved", reason: "对话已移出原项目，提议已失效" }), sessionId);
      }
    })();
    return this.view({ ...row, kind, target_id: targetId, project_id: projectId });
  }

  /**
   * Atomically promotes ONE outside-project conversation (typically a work or standalone resource conversation in "最近")
   * into a brand-new project: creates the project, adds ONLY this conversation's live work/resource as manual material,
   * moves ONLY this session into the new project (seeding `agent_session_refs` and setting it as the new project's current
   * conversation), and leaves every other conversation of that work untouched in "最近" (A-152, A-157).
   */
  promoteToProject(
    sessionId: string,
    input: { name?: string; goal?: string },
    projects: Pick<ProjectService, "create" | "addMaterial" | "get">,
  ): { project: ProjectSummary; conversation: ConversationView } {
    const sqlite = this.store.sqlite;
    const row = sqlite.prepare("SELECT id, title, kind, target_id, project_id, created_at, updated_at FROM agent_sessions WHERE id = ?").get(sessionId) as Row | undefined;
    if (!row) throw new MangaError("NOT_FOUND", "the conversation does not exist");
    if (!TOPIC_KINDS.has(row.kind)) throw new MangaError("VALIDATION_ERROR", "only a topic conversation can be promoted to a project", { details: { reason: "kind" } });
    if (row.project_id !== null) throw new MangaError("VALIDATION_ERROR", "this conversation already belongs to a project", { details: { reason: "already-in-project" } });

    const fromScope = scopeOfSessionRow(row);
    const fromKey = scopeCurrentKey(this.store, fromScope);

    let materialKind: "work" | "resource" | null = null;
    let materialTargetId: string | null = null;
    let originTitle: string | null = null;

    if (row.kind === "work" && row.target_id) {
      const liveWork = sqlite.prepare("SELECT title FROM works WHERE id = ?").get(row.target_id) as { title: string } | undefined;
      if (liveWork) {
        materialKind = "work";
        materialTargetId = row.target_id;
        originTitle = liveWork.title;
      } else {
        const removedWork = sqlite.prepare("SELECT title FROM removed_works WHERE id = ?").get(row.target_id) as { title: string } | undefined;
        originTitle = removedWork?.title ?? null;
      }
    } else if (row.kind === "resource" && row.target_id) {
      const res = sqlite.prepare("SELECT title, work_id FROM resources WHERE id = ?").get(row.target_id) as { title: string; work_id: string | null } | undefined;
      if (res?.work_id) {
        const liveWork = sqlite.prepare("SELECT title FROM works WHERE id = ?").get(res.work_id) as { title: string } | undefined;
        if (liveWork) {
          materialKind = "work";
          materialTargetId = res.work_id;
          originTitle = liveWork.title;
        }
      }
      if (!materialKind && res) {
        materialKind = "resource";
        materialTargetId = row.target_id;
        originTitle = res.title;
      }
    }

    const projectName = (input.name?.trim() || originTitle?.trim() || row.title.trim() || "新项目").slice(0, 120);
    const now = new Date().toISOString();

    return sqlite.transaction(() => {
      const created = projects.create({ name: projectName, ...(input.goal !== undefined ? { goal: input.goal } : {}) });
      if (materialKind && materialTargetId) {
        projects.addMaterial({ projectId: created.id, kind: materialKind, targetId: materialTargetId, origin: "manual" });
      }
      sqlite.prepare("UPDATE agent_sessions SET kind = 'project', target_id = ?, project_id = ?, updated_at = ? WHERE id = ?")
        .run(created.id, created.id, now, sessionId);
      this.seedMovedOriginRef(sessionId, row.kind, row.target_id, now);
      this.store.setMeta(currentKey(created.id), sessionId);
      if (this.store.getMeta(fromKey) === sessionId) this.store.setMeta(fromKey, "");
      return {
        project: projects.get(created.id).project,
        conversation: this.view({ ...row, kind: "project", target_id: created.id, project_id: created.id, updated_at: now }),
      };
    })();
  }

  // ---------------------------------------------------------------------------------------------------- session refs

  private refView(row: RefRow): SessionRefView {
    const kind = row.kind as SessionRefKind;
    let label = row.target_id;
    let available = false;

    if (kind === "unit") {
      const unit: LogicalUnit | null = row.unit_kind === "ordinal"
        ? { kind: "ordinal", type: row.ordinal_type, number: row.ordinal_number, label: row.ordinal_label }
        : row.unit_kind === "sole"
          ? { kind: "sole", label: row.ordinal_label }
          : null;
      const resolved = resolveVirtualMediaTarget(this.store, {
        resourceId: row.target_id,
        workId: row.work_id,
        unit,
      }, { mode: "logical" });
      available = resolved.status !== "unavailable";
      const resId = resolved.resourceId ?? row.target_id;
      const res = this.store.sqlite.prepare(
        `SELECT r.title AS title, r.ordinal_label AS ordinalLabel, r.ordinal_number AS ordinalNumber, r.ordinal_type AS ordinalType,
                COALESCE(w.title, rw.title) AS workTitle
         FROM resources r LEFT JOIN works w ON w.id = r.work_id LEFT JOIN removed_works rw ON rw.id = r.work_id
         WHERE r.id = ?`,
      ).get(resId) as { title: string; ordinalLabel: string | null; ordinalNumber: number | null; ordinalType: string | null; workTitle: string | null } | undefined;
      if (res) {
        label = formatResourceDisplayName({
          resourceTitle: res.title,
          workTitle: res.workTitle,
          ordinalLabel: res.ordinalLabel,
        });
      } else {
        const workTitle = row.work_id
          ? ((this.store.sqlite.prepare("SELECT title FROM works WHERE id = ?").get(row.work_id)
            ?? this.store.sqlite.prepare("SELECT title FROM removed_works WHERE id = ?").get(row.work_id)) as { title: string } | undefined)?.title ?? null
          : null;
        const unitText = row.ordinal_label || (row.ordinal_number !== null ? `#${row.ordinal_number}` : null);
        label = [workTitle, unitText].filter(Boolean).join(" · ") || row.target_id;
      }
    } else if (kind === "work") {
      const family = resolveWorkFamily(this.store, row.target_id);
      const marks = family.map(() => "?").join(",");
      const work = (this.store.sqlite.prepare(`SELECT title FROM works WHERE id IN (${marks}) ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, COALESCE(last_opened_at, '') DESC LIMIT 1`).get(...family, row.target_id)
        ?? this.store.sqlite.prepare("SELECT title FROM removed_works WHERE id = ?").get(row.target_id)) as { title: string } | undefined;
      label = work?.title ?? row.target_id;
      available = Boolean(work);
    } else if (kind === "resource") {
      const res = this.store.sqlite.prepare(
        `SELECT r.title AS title, r.ordinal_label AS ordinalLabel, COALESCE(w.title, rw.title) AS workTitle
         FROM resources r LEFT JOIN works w ON w.id = r.work_id LEFT JOIN removed_works rw ON rw.id = r.work_id
         WHERE r.id = ?`,
      ).get(row.target_id) as { title: string; ordinalLabel: string | null; workTitle: string | null } | undefined;
      if (res) {
        label = formatResourceDisplayName({ resourceTitle: res.title, workTitle: res.workTitle, ordinalLabel: res.ordinalLabel });
        available = true;
      }
    } else if (kind === "conversation") {
      const ses = this.store.sqlite.prepare("SELECT title FROM agent_sessions WHERE id = ?").get(row.target_id) as { title: string } | undefined;
      label = ses?.title || row.target_id;
      available = Boolean(ses);
    } else if (isObjectKind(kind)) {
      const described = describeObject(this.store, kind, row.target_id);
      label = described.label || row.target_id;
      available = described.exists;
    }

    return {
      id: row.id,
      kind,
      targetId: row.target_id,
      workId: row.work_id,
      unitKind: row.unit_kind === "ordinal" || row.unit_kind === "sole" ? row.unit_kind : null,
      ordinalType: row.ordinal_type,
      ordinalNumber: row.ordinal_number,
      ordinalLabel: row.ordinal_label,
      label,
      available,
      addedAt: row.added_at,
    };
  }

  /** Explicit `@` reference chips persisted on a conversation session. */
  getRefs(sessionId: string): SessionRefView[] {
    if (!this.store.sqlite.prepare("SELECT 1 FROM agent_sessions WHERE id = ?").get(sessionId)) {
      throw new MangaError("NOT_FOUND", "the conversation does not exist");
    }
    const rows = this.store.sqlite.prepare(
      "SELECT id, session_id, kind, target_id, work_id, unit_kind, ordinal_type, ordinal_number, ordinal_label, added_at FROM agent_session_refs WHERE session_id = ? ORDER BY added_at, rowid",
    ).all(sessionId) as RefRow[];
    return rows.map((row) => this.refView(row));
  }

  /** Replaces the explicit `@` reference chips persisted on a conversation session. */
  setRefs(sessionId: string, refs: SessionRefInput[]): SessionRefView[] {
    const sqlite = this.store.sqlite;
    if (!sqlite.prepare("SELECT 1 FROM agent_sessions WHERE id = ?").get(sessionId)) {
      throw new MangaError("NOT_FOUND", "the conversation does not exist");
    }
    const now = new Date().toISOString();
    const seen = new Set<string>();
    const normalized: Array<{
      id: string;
      kind: SessionRefKind;
      targetId: string;
      workId: string | null;
      unitKind: string | null;
      ordinalType: string | null;
      ordinalNumber: number | null;
      ordinalLabel: string | null;
    }> = [];

    for (const ref of refs) {
      const dedupeKey = `${ref.kind}:${ref.targetId}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      let workId = ref.workId ?? null;
      let unitKind: string | null = ref.unitKind ?? null;
      let ordinalType: string | null = ref.ordinalType ?? null;
      let ordinalNumber: number | null = ref.ordinalNumber ?? null;
      let ordinalLabel: string | null = ref.ordinalLabel ?? null;

      if (ref.kind === "unit" || ref.kind === "resource") {
        const res = sqlite.prepare("SELECT work_id FROM resources WHERE id = ?").get(ref.targetId) as { work_id: string | null } | undefined;
        if (workId === null && res?.work_id) workId = res.work_id;
        if (ref.kind === "unit" && !unitKind) {
          const derived = logicalUnitOfResource(this.store, ref.targetId);
          if (derived) {
            unitKind = derived.kind;
            if (derived.kind === "ordinal") {
              ordinalType ??= derived.type ?? null;
              ordinalNumber ??= derived.number ?? null;
              ordinalLabel ??= derived.label ?? null;
            } else {
              ordinalLabel ??= derived.label ?? null;
            }
          }
        }
      } else if (ref.kind === "work") {
        workId ??= ref.targetId;
      } else if (ref.kind === "clip") {
        const clip = sqlite.prepare("SELECT work_id, unit_kind, unit_type, unit_number, unit_label FROM video_clips WHERE id = ?").get(ref.targetId) as
          { work_id: string | null; unit_kind: string | null; unit_type: string | null; unit_number: number | null; unit_label: string | null } | undefined;
        if (clip) {
          workId ??= clip.work_id;
          unitKind ??= clip.unit_kind;
          ordinalType ??= clip.unit_type;
          ordinalNumber ??= clip.unit_number;
          ordinalLabel ??= clip.unit_label;
        }
      }

      normalized.push({
        id: createId("sref"),
        kind: ref.kind,
        targetId: ref.targetId,
        workId,
        unitKind,
        ordinalType,
        ordinalNumber,
        ordinalLabel,
      });
    }

    sqlite.transaction(() => {
      sqlite.prepare("DELETE FROM agent_session_refs WHERE session_id = ?").run(sessionId);
      const insert = sqlite.prepare(
        "INSERT INTO agent_session_refs(id, session_id, kind, target_id, work_id, unit_kind, ordinal_type, ordinal_number, ordinal_label, added_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      );
      for (const item of normalized) {
        insert.run(
          item.id,
          sessionId,
          item.kind,
          item.targetId,
          item.workId,
          item.unitKind,
          item.ordinalType,
          item.ordinalNumber,
          item.ordinalLabel,
          now,
        );
      }
    })();

    return this.getRefs(sessionId);
  }

  // ---------------------------------------------------------------------------------------------------- the records page (A-89)

  private recordWhere(filter: ConversationFilter): { where: string; params: Array<string | number> } {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (filter.contextId === null) where.push("s.project_id IS NULL");
    else if (filter.contextId) { where.push("s.project_id = ?"); params.push(filter.contextId); }
    if (filter.kind) { where.push("s.kind = ?"); params.push(filter.kind); }
    if (filter.after) { where.push(`${LAST_AT} >= ?`); params.push(filter.after); }
    if (filter.before) { where.push(`${LAST_AT} < ?`); params.push(filter.before); }
    if (filter.q) {
      where.push(`(s.title LIKE ? ESCAPE '\\' OR ${OWNER_TITLE} LIKE ? ESCAPE '\\')`);
      const needle = `%${filter.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
      params.push(needle, needle);
    }
    return { where: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
  }

  /**
   * Every conversation there is, newest activity first (the settings "records" page): the general ones of each context, and the ones scoped to a resource,
   * a work, a project or a note, with the project each belongs to.
   */
  list(filter: ConversationFilter & { limit?: number; offset?: number } = {}, isLive: LiveRun = () => false): { items: ConversationRecord[]; total: number } {
    const { where, params } = this.recordWhere(filter);
    const total = (this.store.sqlite.prepare(`SELECT COUNT(*) AS n FROM agent_sessions s ${where}`).get(...params) as { n: number }).n;
    const limit = Math.min(100, filter.limit ?? 30);
    const rows = this.store.sqlite.prepare(`SELECT s.id AS id, s.title AS title, s.kind AS kind, s.project_id AS projectId, s.target_id AS targetId, s.created_at AS createdAt,
        ${LAST_AT} AS lastAt, ${OWNER_TITLE} AS ownerTitle, (SELECT p.name FROM projects p WHERE p.id = s.project_id) AS projectName,
        (SELECT COUNT(*) FROM agent_runs r WHERE r.session_id = s.id) AS runCount
      FROM agent_sessions s ${where} ORDER BY lastAt DESC, s.rowid DESC LIMIT ? OFFSET ?`).all(...params, limit, filter.offset ?? 0) as Array<{
      id: string; title: string; kind: string; projectId: string | null; targetId: string | null; createdAt: string; lastAt: string; ownerTitle: string | null; projectName: string | null; runCount: number;
    }>;
    const first = this.store.sqlite.prepare(`SELECT m.text AS text FROM agent_messages m JOIN agent_runs r ON r.id = m.run_id
      WHERE r.session_id = ? AND m.role = 'user' ORDER BY r.created_at, m.rowid LIMIT 1`);
    const active = this.store.sqlite.prepare("SELECT id FROM agent_runs WHERE session_id = ? AND status IN ('queued','running','waiting_input')");
    const items = rows.map((row): ConversationRecord => {
      const text = ((first.get(row.id) as { text: string } | undefined)?.text ?? "").replace(/\s+/g, " ").trim();
      const contextId = contextFromKey(row.projectId);
      const scope = scopeOfSessionRow({ kind: row.kind, target_id: row.targetId, project_id: row.projectId });
      return {
        sessionId: row.id, title: row.title, kind: row.kind as ConversationKind, contextId, contextName: contextId ? row.projectName ?? "" : "最近", targetId: row.targetId, ownerTitle: row.ownerTitle,
        runCount: row.runCount, createdAt: row.createdAt, lastAt: row.lastAt,
        excerpt: [...text].length > EXCERPT_CHARS ? `${[...text].slice(0, EXCERPT_CHARS).join("")}…` : text,
        current: TOPIC_KINDS.has(row.kind) && this.store.getMeta(scopeCurrentKey(this.store, scope)) === row.id,
        running: (active.all(row.id) as Array<{ id: string }>).some((run) => isLive(run.id)),
      };
    });
    return { items, total };
  }

  /** The ids of the conversations a filter matches, for "delete all". */
  idsMatching(filter: ConversationFilter): string[] {
    const { where, params } = this.recordWhere(filter);
    return (this.store.sqlite.prepare(`SELECT s.id AS id FROM agent_sessions s ${where}`).all(...params) as Array<{ id: string }>).map((row) => row.id);
  }

  /**
   * Deletes conversations with everything that belongs to them (A-89): the runs, the messages, the tool events, the record of what was sent to the
   * models, the checkpoints and the frozen material that live in the run, explicit refs, and the authorization each run was given.
   * What the agent wrote into the library (notes, boards, drafts) is not part of a conversation and stays. Deleting a current conversation clears its
   * scope pointer and never respawns an empty replacement.
   */
  remove(sessionIds: string[], _grantHandle: string, isLive: LiveRun = () => false): ConversationRemoval {
    const unique = [...new Set(sessionIds)];
    const sqlite = this.store.sqlite;
    const exists = sqlite.prepare("SELECT id, kind, target_id, project_id FROM agent_sessions WHERE id = ?");
    const runsOf = sqlite.prepare("SELECT id FROM agent_runs WHERE session_id = ?");
    const found: Array<{ id: string; kind: string; scope: ConversationScope }> = [];
    const skipped: ConversationRemoval["skipped"] = [];
    for (const id of unique) {
      const row = exists.get(id) as { id: string; kind: string; target_id: string | null; project_id: string | null } | undefined;
      if (!row) { skipped.push({ sessionId: id, reason: "missing" }); continue; }
      if ((runsOf.all(id) as Array<{ id: string }>).some((run) => isLive(run.id))) { skipped.push({ sessionId: id, reason: "running" }); continue; }
      found.push({ id, kind: row.kind, scope: scopeOfSessionRow(row) });
    }
    const counts = { sessions: 0, runs: 0, messages: 0, toolEvents: 0, requests: 0, grants: 0 };
    const replaced: ConversationRemoval["replaced"] = {};
    sqlite.transaction(() => {
      for (const item of found) {
        for (const run of runsOf.all(item.id) as Array<{ id: string }>) {
          counts.messages += sqlite.prepare("DELETE FROM agent_messages WHERE run_id = ?").run(run.id).changes;
          counts.toolEvents += sqlite.prepare("DELETE FROM agent_tool_events WHERE run_id = ?").run(run.id).changes;
          counts.requests += sqlite.prepare("DELETE FROM agent_requests WHERE run_id = ?").run(run.id).changes;
          // The authorization a task was given names what it could read; it goes with the task. The owner's own authorization is never touched.
          counts.grants += sqlite.prepare("DELETE FROM grants WHERE run_id = ? AND access <> 'owner'").run(run.id).changes;
          sqlite.prepare("DELETE FROM command_requests WHERE run_id = ?").run(run.id);
        }
        sqlite.prepare("DELETE FROM agent_session_refs WHERE session_id = ?").run(item.id);
        sqlite.prepare("DELETE FROM agent_proposals WHERE session_id = ?").run(item.id);
        sqlite.prepare("DELETE FROM schema_meta WHERE key = ?").run(conversationChoiceKey(item.id));
        counts.runs += sqlite.prepare("DELETE FROM agent_runs WHERE session_id = ?").run(item.id).changes;
        counts.sessions += sqlite.prepare("DELETE FROM agent_sessions WHERE id = ?").run(item.id).changes;
      }
      const keys = new Set<string>();
      for (const item of found) {
        if (TOPIC_KINDS.has(item.kind)) keys.add(scopeCurrentKey(this.store, item.scope));
      }
      for (const key of keys) {
        const recorded = this.store.getMeta(key);
        if (!recorded || exists.get(recorded)) continue;
        this.store.setMeta(key, "");
      }
    })();
    return { removed: found.map((item) => item.id), skipped, counts, replaced };
  }
}

/** `contextId`: a project, null for "最近", left out for every context. */
export type ConversationFilter = { contextId?: ContextId; kind?: ConversationKind; after?: string; before?: string; q?: string };
export type ConversationRecord = {
  sessionId: string;
  title: string;
  kind: ConversationKind;
  contextId: ContextId;
  /** The project's name, or "最近". */
  contextName: string;
  targetId: string | null;
  /** The title of what a scoped conversation is about: the resource, the work, the project or the note. */
  ownerTitle: string | null;
  runCount: number;
  createdAt: string;
  lastAt: string;
  excerpt: string;
  /** The current conversation of its scope. */
  current: boolean;
  /** A task of this conversation is in progress, so it cannot be deleted now. */
  running: boolean;
};
export type ConversationRemoval = {
  removed: string[];
  skipped: Array<{ sessionId: string; reason: "missing" | "running" }>;
  counts: { sessions: number; runs: number; messages: number; toolEvents: number; requests: number; grants: number };
  /** Kept for notice/return shape compatibility; deleting a current conversation no longer spawns an empty replacement. */
  replaced: { recent?: ConversationView };
};
/** Whether a run is being carried out by this process right now. */
export type LiveRun = (runId: string) => boolean;

/** When a conversation was last spoken in: the later of its own mark and its newest task. */
const LAST_AT = "COALESCE((SELECT MAX(r.updated_at) FROM agent_runs r WHERE r.session_id = s.id), s.updated_at)";
/** The title of what a scoped conversation is about. */
const OWNER_TITLE = `(CASE s.kind
  WHEN 'resource' THEN (SELECT x.title FROM resources x WHERE x.id = s.target_id)
  WHEN 'work' THEN COALESCE((SELECT x.title FROM works x WHERE x.id = s.target_id), (SELECT x.title FROM removed_works x WHERE x.id = s.target_id))
  WHEN 'project' THEN (SELECT x.name FROM projects x WHERE x.id = s.project_id)
  WHEN 'note' THEN (SELECT x.title FROM content_objects x WHERE x.id = s.target_id)
  ELSE NULL END)`;
