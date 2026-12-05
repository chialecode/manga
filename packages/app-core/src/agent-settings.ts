import { AgentChatSettingsSchema, AgentLimitsSchema, AgentMediaSettingsSchema, AgentTraceSettingsSchema, DEFAULT_AGENT_CHAT_SETTINGS, DEFAULT_AGENT_LIMITS, DEFAULT_AGENT_MEDIA_SETTINGS, DEFAULT_AGENT_TRACE_SETTINGS, type AgentChatSettings, type AgentLimits, type AgentMediaSettings, type AgentTraceSettings } from "@manga/contracts/models";
import type { DrizzleStore } from "@manga/storage-drizzle";
import { normalizeDisabledTools } from "./agent-tools.ts";

/** The limits of an agent task, disabled tools, and what is kept of its requests, as the person set them; a stored value that no longer fits is replaced by the default. */
export type AgentSettings = {
  limits: AgentLimits;
  trace: AgentTraceSettings;
  media: AgentMediaSettings;
  chat: AgentChatSettings;
  disabledTools: string[];
};

const KEY = "settings.agent";

/** `schema_meta` key for one conversation's saved model/thinking/window choice (A-151). */
export const conversationChoiceKey = (sessionId: string): string => `conversation.choice.${sessionId}`;

/** Tolerant reader for `AgentChatSettings`: drops unknown fields and replaces any invalid field with its default (downgrade-safe). */
function parseChatChoice(raw: unknown): AgentChatSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_AGENT_CHAT_SETTINGS };
  const obj = raw as Record<string, unknown>;
  const connectionId = AgentChatSettingsSchema.shape.connectionId.safeParse(obj.connectionId);
  const reasoningEffort = AgentChatSettingsSchema.shape.reasoningEffort.safeParse(obj.reasoningEffort);
  const contextWindow = AgentChatSettingsSchema.shape.contextWindow.safeParse(obj.contextWindow);
  return {
    connectionId: connectionId.success ? connectionId.data : DEFAULT_AGENT_CHAT_SETTINGS.connectionId,
    reasoningEffort: reasoningEffort.success ? reasoningEffort.data : DEFAULT_AGENT_CHAT_SETTINGS.reasoningEffort,
    contextWindow: contextWindow.success ? contextWindow.data : DEFAULT_AGENT_CHAT_SETTINGS.contextWindow,
  };
}

/** Merges a partial chat-choice patch over `base`, ignoring `undefined` keys while honoring explicit `null`. */
export function mergeChatChoice(base: AgentChatSettings, patch?: Partial<AgentChatSettings>): AgentChatSettings {
  if (!patch) return { ...base };
  return {
    connectionId: patch.connectionId !== undefined ? patch.connectionId : base.connectionId,
    reasoningEffort: patch.reasoningEffort !== undefined ? patch.reasoningEffort : base.reasoningEffort,
    contextWindow: patch.contextWindow !== undefined ? patch.contextWindow : base.contextWindow,
  };
}

export function readAgentSettings(store: DrizzleStore): AgentSettings {
  const fallback: AgentSettings = {
    limits: { ...DEFAULT_AGENT_LIMITS },
    trace: { ...DEFAULT_AGENT_TRACE_SETTINGS },
    media: { ...DEFAULT_AGENT_MEDIA_SETTINGS },
    chat: { ...DEFAULT_AGENT_CHAT_SETTINGS },
    disabledTools: [],
  };
  const raw = store.getMeta(KEY);
  if (!raw) return fallback;
  try {
    const value = JSON.parse(raw) as { limits?: unknown; trace?: unknown; media?: unknown; chat?: unknown; disabledTools?: unknown };
    const limits = AgentLimitsSchema.safeParse({ ...DEFAULT_AGENT_LIMITS, ...(value.limits as object | undefined) });
    const trace = AgentTraceSettingsSchema.safeParse({ ...DEFAULT_AGENT_TRACE_SETTINGS, ...(value.trace as object | undefined) });
    const media = AgentMediaSettingsSchema.safeParse({ ...DEFAULT_AGENT_MEDIA_SETTINGS, ...(value.media as object | undefined) });
    const chat = value.chat !== undefined ? parseChatChoice(value.chat) : fallback.chat;
    const disabledTools = Array.isArray(value.disabledTools) ? normalizeDisabledTools(value.disabledTools, { strict: false }) : [];
    return {
      limits: limits.success ? limits.data : fallback.limits,
      trace: trace.success ? trace.data : fallback.trace,
      media: media.success ? media.data : fallback.media,
      chat,
      disabledTools,
    };
  } catch {
    return fallback;
  }
}

export function writeAgentSettings(
  store: DrizzleStore,
  patch: {
    limits?: Partial<AgentLimits>;
    trace?: Partial<AgentTraceSettings>;
    media?: Partial<AgentMediaSettings>;
    chat?: Partial<AgentChatSettings>;
    disabledTools?: string[];
  },
): AgentSettings {
  const current = readAgentSettings(store);
  // The input schema checked each field; the whole is checked again here so a partial patch cannot leave a pair that does not fit.
  const next: AgentSettings = {
    limits: AgentLimitsSchema.parse({ ...current.limits, ...(patch.limits ?? {}) }),
    trace: AgentTraceSettingsSchema.parse({ ...current.trace, ...(patch.trace ?? {}) }),
    media: AgentMediaSettingsSchema.parse({ ...current.media, ...(patch.media ?? {}) }),
    chat: AgentChatSettingsSchema.parse(mergeChatChoice(current.chat, patch.chat)),
    disabledTools: patch.disabledTools !== undefined
      ? normalizeDisabledTools(patch.disabledTools, { strict: true })
      : current.disabledTools,
  };
  store.setMeta(KEY, JSON.stringify(next));
  return next;
}

/** Reads the model/thinking/window choice stored on one conversation, or null when it has none and should inherit defaults. */
export function readConversationChoice(store: DrizzleStore, sessionId: string): AgentChatSettings | null {
  const raw = store.getMeta(conversationChoiceKey(sessionId));
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parseChatChoice(parsed);
  } catch {
    return null;
  }
}

/** Persists one conversation's model/thinking/window choice in `schema_meta` with strict write validation. */
export function writeConversationChoice(store: DrizzleStore, sessionId: string, next: AgentChatSettings): AgentChatSettings {
  const validated = AgentChatSettingsSchema.parse(next);
  store.setMeta(conversationChoiceKey(sessionId), JSON.stringify(validated));
  return validated;
}

/** Initial choice for a newly created conversation (A-151): project's configured model seeds `connectionId` when set, else `settings.agent.chat`, else first text model. */
export function initialConversationChoice(store: DrizzleStore, projectId: string | null): AgentChatSettings {
  const defaults = readAgentSettings(store).chat;
  const textConn = (id: string | null): string | null => {
    if (!id) return null;
    const hit = store.sqlite.prepare("SELECT id FROM provider_connections WHERE id = ? AND purpose = 'text'").get(id) as { id: string } | undefined;
    return hit?.id ?? null;
  };
  const projectRow = projectId
    ? store.sqlite.prepare("SELECT p.model_connection_id AS id FROM projects p JOIN provider_connections c ON c.id = p.model_connection_id WHERE p.id = ? AND c.purpose = 'text'").get(projectId) as { id: string } | undefined
    : undefined;
  const firstText = store.sqlite.prepare("SELECT id FROM provider_connections WHERE purpose = 'text' ORDER BY rowid LIMIT 1").get() as { id: string } | undefined;
  return {
    connectionId: projectRow?.id ?? textConn(defaults.connectionId) ?? firstText?.id ?? null,
    reasoningEffort: defaults.reasoningEffort,
    contextWindow: defaults.contextWindow,
  };
}
