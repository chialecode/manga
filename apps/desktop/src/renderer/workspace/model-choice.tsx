import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { AgentChatSettings, ModelProfile, ReasoningEffort } from "@manga/contracts/models";
import type { MessageKey } from "@manga/i18n";
import type { ComposerThinkingControl } from "../components/chat/composer.tsx";
import { Menu, type MenuGroup, type MenuItem } from "../components/menu.tsx";
import { attempt } from "../lib/api.ts";
import { createPatchQueue } from "../lib/patch-queue.ts";
import { useServices } from "./services.tsx";

type Connection = { id: string; label?: string; modelId?: string; purpose?: string; baseUrl?: string; profile?: ModelProfile; providerModel?: string | null; account?: { id: string; label: string; providerRef: string; available: boolean } | null };
type CatalogModel = { id: string; name: string; contextWindow: number; inputTypes: string[]; reasoningLevels: string[] };
type Providers = { providers: Array<{ ref: string; name: string; models: CatalogModel[] }>; accounts: Array<{ id: string; providerRef: string; available: boolean }> };

const NO_CHOICE: AgentChatSettings = { connectionId: null, reasoningEffort: null, contextWindow: null };
/** The windows offered below the model's own, in tokens. */
const WINDOWS = [32_768, 65_536, 131_072, 262_144, 524_288];
const FALLBACK_LEVELS: ReasoningEffort[] = ["low", "medium", "high"];

type ChoiceSnapshot = { value: AgentChatSettings; loaded: boolean };
const UNLOADED_CHOICE: ChoiceSnapshot = { value: NO_CHOICE, loaded: false };

type SessionChoiceSnapshot = { value: AgentChatSettings | null; loaded: boolean };
const UNLOADED_SESSION: SessionChoiceSnapshot = { value: null, loaded: false };
const EMPTY_DRAFT_CHOICE: Partial<AgentChatSettings> = {};

function mergeChoice(base: AgentChatSettings, patch: Partial<AgentChatSettings>): AgentChatSettings {
  return {
    connectionId: patch.connectionId !== undefined ? patch.connectionId : base.connectionId,
    reasoningEffort: patch.reasoningEffort !== undefined ? patch.reasoningEffort : base.reasoningEffort,
    contextWindow: patch.contextWindow !== undefined ? patch.contextWindow : base.contextWindow,
  };
}

/**
 * Default model choice for new conversations (`settings.agent.chat`, A-151), written only by "设为默认"
 * and read once per host so pre-session and legacy conversations know the fallback default.
 */
const defaultChoiceStore = (() => {
  let hostRef: unknown = null;
  let snapshot: ChoiceSnapshot = UNLOADED_CHOICE;
  let lastError: string | undefined;
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const queue = createPatchQueue<AgentChatSettings, Partial<AgentChatSettings>>({
    initial: NO_CHOICE,
    apply: mergeChoice,
    send: async (patch) => {
      const result = await attempt<{ chat?: AgentChatSettings }>("settings.setAgent", { chat: patch });
      if (!result.ok) return { ok: false, error: result.error.message };
      const saved = result.value?.chat ? { ...NO_CHOICE, ...result.value.chat } : mergeChoice(snapshot.value, patch);
      return { ok: true, state: saved };
    },
    onState: (next) => {
      snapshot = { value: next, loaded: snapshot.loaded };
      notify();
    },
    onError: (message) => { lastError = message; },
  });
  const ensureHost = () => {
    const currentHost = typeof window !== "undefined" ? window.manga : null;
    if (hostRef !== currentHost) {
      hostRef = currentHost;
      snapshot = UNLOADED_CHOICE;
      queue.reset(NO_CHOICE);
    }
  };
  return {
    get: (): ChoiceSnapshot => (typeof window !== "undefined" && hostRef !== window.manga ? UNLOADED_CHOICE : snapshot),
    loaded: () => (typeof window !== "undefined" && hostRef === window.manga && snapshot.loaded),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async load() {
      ensureHost();
      const expectedHost = hostRef;
      const result = await attempt<{ chat?: AgentChatSettings }>("settings.getAgent");
      if (typeof window !== "undefined" && window.manga !== expectedHost) return;
      if (result.ok) {
        snapshot = { value: snapshot.value, loaded: true };
        queue.hydrate({ ...NO_CHOICE, ...result.value.chat });
      } else {
        snapshot = { value: snapshot.value, loaded: true };
        notify();
      }
    },
    async save(patch: Partial<AgentChatSettings>): Promise<string | null> {
      ensureHost();
      snapshot = { value: snapshot.value, loaded: true };
      lastError = undefined;
      const ok = await queue.enqueue(patch);
      return ok ? null : (lastError ?? "failed to save");
    },
  };
})();

/**
 * Per-conversation model/thinking/window choice store (A-151), keyed by `sessionId` and scoped to the active host.
 * Both the right dock and a full-screen conversation tab reading the same `sessionId` stay synchronized without affecting any other conversation.
 */
const sessionChoiceStore = (() => {
  type Entry = {
    snapshot: SessionChoiceSnapshot;
    loading: boolean;
    version: number;
    queue?: ReturnType<typeof createPatchQueue<AgentChatSettings, Partial<AgentChatSettings>>>;
    lastError?: string;
  };
  let hostRef: unknown = null;
  const map = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const ensureHost = () => {
    const currentHost = typeof window !== "undefined" ? window.manga : null;
    if (hostRef !== currentHost) {
      hostRef = currentHost;
      map.clear();
    }
  };
  const entryOf = (sessionId: string): Entry => {
    ensureHost();
    let entry = map.get(sessionId);
    if (!entry) {
      entry = { snapshot: UNLOADED_SESSION, loading: false, version: 0 };
      map.set(sessionId, entry);
    }
    return entry;
  };
  return {
    get: (sessionId: string): SessionChoiceSnapshot => {
      if (typeof window !== "undefined" && hostRef !== window.manga) return UNLOADED_SESSION;
      return map.get(sessionId)?.snapshot ?? UNLOADED_SESSION;
    },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async load(sessionId: string) {
      const entry = entryOf(sessionId);
      if (entry.snapshot.loaded || entry.loading) return;
      const expectedHost = hostRef;
      const expectedVersion = entry.version;
      entry.loading = true;
      const result = await attempt<{ choice?: AgentChatSettings | null }>("conversation.getChoice", { sessionId });
      if (typeof window !== "undefined" && window.manga !== expectedHost) return;
      const current = map.get(sessionId);
      if (!current || current !== entry) return;
      current.loading = false;
      if (current.version !== expectedVersion) return;
      const value = result.ok && result.value && "choice" in result.value && result.value.choice
        ? { ...NO_CHOICE, ...result.value.choice }
        : null;
      current.snapshot = { value, loaded: true };
      if (current.queue && value) current.queue.hydrate(value);
      notify();
    },
    hydrate(sessionId: string, choice: AgentChatSettings | null) {
      const entry = entryOf(sessionId);
      entry.version += 1;
      entry.loading = false;
      const normalized = choice ? { ...NO_CHOICE, ...choice } : null;
      entry.snapshot = { value: normalized, loaded: true };
      if (entry.queue && normalized) entry.queue.hydrate(normalized);
      notify();
    },
    forget(sessionIds: string[]) {
      ensureHost();
      let changed = false;
      for (const id of sessionIds) {
        if (map.delete(id)) changed = true;
      }
      if (changed) notify();
    },
    async save(sessionId: string, patch: Partial<AgentChatSettings>, baseFallback: AgentChatSettings): Promise<string | null> {
      const entry = entryOf(sessionId);
      entry.version += 1;
      entry.loading = false;
      if (!entry.queue) {
        const initialBase = entry.snapshot.value ?? baseFallback;
        entry.queue = createPatchQueue<AgentChatSettings, Partial<AgentChatSettings>>({
          initial: initialBase,
          apply: mergeChoice,
          send: async (delta, nextState) => {
            const result = await attempt<{ choice?: AgentChatSettings }>("conversation.setChoice", { sessionId, choice: delta });
            if (!result.ok) return { ok: false, error: result.error.message };
            const saved = result.value?.choice ? { ...NO_CHOICE, ...result.value.choice } : nextState;
            return { ok: true, state: saved };
          },
          onState: (next) => {
            entry.snapshot = { value: next, loaded: true };
            notify();
          },
          onError: (message) => { entry.lastError = message; },
        });
      }
      entry.lastError = undefined;
      const ok = await entry.queue.enqueue(patch);
      return ok ? null : (entry.lastError ?? "failed to save");
    },
  };
})();

/**
 * In-memory pre-session model/thinking/window choice per `draftKey` (before lazy `conversation.new` runs).
 * Never mutates global defaults or project settings; persisted onto the newly created session on first send or `+ 新对话`.
 */
const draftChoiceStore = (() => {
  let hostRef: unknown = null;
  const map = new Map<string, Partial<AgentChatSettings>>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const ensureHost = () => {
    const currentHost = typeof window !== "undefined" ? window.manga : null;
    if (hostRef !== currentHost) {
      hostRef = currentHost;
      map.clear();
    }
  };
  return {
    get: (draftKey: string): Partial<AgentChatSettings> => {
      if (typeof window !== "undefined" && hostRef !== window.manga) return EMPTY_DRAFT_CHOICE;
      return map.get(draftKey) ?? EMPTY_DRAFT_CHOICE;
    },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    patch(draftKey: string, delta: Partial<AgentChatSettings>) {
      ensureHost();
      const prev = map.get(draftKey) ?? {};
      map.set(draftKey, { ...prev, ...delta });
      notify();
    },
    peek(draftKey: string): Partial<AgentChatSettings> | undefined {
      ensureHost();
      const existing = map.get(draftKey);
      if (!existing) return undefined;
      return Object.keys(existing).length ? { ...existing } : undefined;
    },
    clear(draftKey: string) {
      ensureHost();
      if (map.delete(draftKey)) notify();
    },
  };
})();

/** Reads any unsaved pre-session model choice for `draftKey` so `conversation.new` can persist it atomically. */
export const peekDraftChoice = (draftKey: string): Partial<AgentChatSettings> | undefined => draftChoiceStore.peek(draftKey);
/** Clears the pre-session model choice after `conversation.new` has persisted it on the new session. */
export const clearDraftChoice = (draftKey: string): void => draftChoiceStore.clear(draftKey);
/** Hydrates the per-session choice cache right after `conversation.new` returns so the UI transitions without flicker. */
export const hydrateSessionChoice = (sessionId: string, choice: AgentChatSettings): void => sessionChoiceStore.hydrate(sessionId, choice);

/** 131072 → "128K", 1048576 → "1M". */
export function windowLabel(tokens: number): string {
  if (tokens >= 1_048_576 && tokens % 1_048_576 === 0) return `${tokens / 1_048_576}M`;
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  return `${Math.round(tokens / 1024)}K`;
}

/** The model's own name, without the account's in front ("DeepSeek · DeepSeek V4.1 Flash" → "DeepSeek V4.1 Flash"). */
function modelName(connection: Connection): string {
  const label = connection.label || connection.providerModel || connection.modelId || connection.id;
  const parts = label.split(" · ");
  return connection.account && parts.length > 1 ? parts.slice(1).join(" · ") : label;
}

/**
 * Per-conversation model picker (A-151) plus the effective active text connection and quick thinking toggle:
 * - Picking a model, thinking effort, or context window affects ONLY this conversation (or its pre-session draft before first send),
 *   never mutating global defaults (`settings.agent.chat`) or the project's configured model (`projects.model_connection_id`).
 * - Clicking "设为默认" saves the current choice to `settings.agent.chat` as the initial value for newly started conversations.
 * - A project with its own model seeds new conversations in that project; project settings are the only place that edits it.
 */
export function useModelChoice(params: {
  contextId: string | null;
  sessionId: string | undefined;
  sessionResolved: boolean;
  draftKey: string;
}): {
  picker: ReactNode;
  activeConnection: Connection | null;
  thinking: ComposerThinkingControl | null;
  /** False while defaults, session choice, or the active project's model override is still loading. */
  ready: boolean;
} {
  const { contextId, sessionId, sessionResolved, draftKey } = params;
  const s = useServices();
  const t = s.t;
  const defaultSnap = useSyncExternalStore(defaultChoiceStore.subscribe, defaultChoiceStore.get, defaultChoiceStore.get);
  const defaultChoice = defaultSnap.value;
  const getSessionSnap = useCallback(
    () => (sessionId ? sessionChoiceStore.get(sessionId) : UNLOADED_SESSION),
    [sessionId],
  );
  const sessionSnap = useSyncExternalStore(sessionChoiceStore.subscribe, getSessionSnap, () => UNLOADED_SESSION);
  const getDraftChoice = useCallback(
    () => (!sessionId ? draftChoiceStore.get(draftKey) : EMPTY_DRAFT_CHOICE),
    [sessionId, draftKey],
  );
  const draftChoice = useSyncExternalStore(draftChoiceStore.subscribe, getDraftChoice, () => EMPTY_DRAFT_CHOICE);
  const [providers, setProviders] = useState<Providers | null>(null);
  const [projectState, setProjectState] = useState<{ contextId: string; version: number; modelId: string | null } | null>(null);
  const projectReady = !contextId || (projectState !== null && projectState.contextId === contextId && projectState.version === s.projectsVersion);
  const projectModel = contextId && projectReady ? projectState!.modelId : null;
  const connections = useMemo(
    () => ((s.settings?.connections as Connection[] | undefined) ?? []).filter(
      (item) => item.purpose === "text" && typeof item.id === "string" && item.account?.available !== false,
    ),
    [s.settings],
  );
  const sRef = useRef(s);
  sRef.current = s;

  useEffect(() => { if (!defaultChoiceStore.loaded()) void defaultChoiceStore.load(); }, []);
  useEffect(() => {
    if (sessionId && !sessionSnap.loaded) void sessionChoiceStore.load(sessionId);
  }, [sessionId, sessionSnap.loaded]);
  useEffect(() => {
    const off = window.manga?.onNotice?.((notice) => {
      if (notice.topic === "settings.changed") void defaultChoiceStore.load();
      else if (notice.topic === "conversation.choiceChanged") {
        const sid = typeof notice.payload.sessionId === "string" ? notice.payload.sessionId : null;
        const choice = notice.payload.choice as AgentChatSettings | null | undefined;
        if (sid && choice) sessionChoiceStore.hydrate(sid, choice);
      } else if (notice.topic === "conversation.deleted") {
        const ids = Array.isArray(notice.payload.sessionIds) ? notice.payload.sessionIds.filter((id): id is string => typeof id === "string") : [];
        if (ids.length) sessionChoiceStore.forget(ids);
      }
    });
    return () => { off?.(); };
  }, []);
  useEffect(() => {
    if (!s.facets.has("plugins") && !connections.some((item) => item.account)) { setProviders(null); return; }
    let live = true;
    void attempt<Providers>("providers.list").then((result) => { if (live && result.ok) setProviders(result.value); });
    return () => { live = false; };
  }, [s.facets, connections]);
  useEffect(() => {
    if (!contextId) { setProjectState(null); return; }
    const version = s.projectsVersion;
    let live = true;
    void attempt<{ project?: { modelConnectionId?: string | null } }>("project.get", { projectId: contextId }).then((result) => {
      if (live) setProjectState({ contextId, version, modelId: result.ok ? result.value.project?.modelConnectionId ?? null : null });
    });
    return () => { live = false; };
  }, [contextId, s.projectsVersion]);

  const valid = (id: string | null | undefined) => (id && connections.some((item) => item.id === id) ? id : null);
  const baseConnectionId = connections.length
    ? (valid(projectModel) ?? valid(defaultChoice.connectionId) ?? connections[0]!.id)
    : null;
  const baseChoice: AgentChatSettings = {
    connectionId: baseConnectionId,
    reasoningEffort: defaultChoice.reasoningEffort,
    contextWindow: defaultChoice.contextWindow,
  };
  const baseChoiceRef = useRef(baseChoice);
  baseChoiceRef.current = baseChoice;

  const saveChoice = useCallback(async (patch: Partial<AgentChatSettings>) => {
    if (sessionId) {
      const error = await sessionChoiceStore.save(sessionId, patch, baseChoiceRef.current);
      if (error) sRef.current.setError(error);
      return;
    }
    draftChoiceStore.patch(draftKey, patch);
  }, [sessionId, draftKey]);

  const chooseConnection = useCallback(async (connectionId: string) => {
    await saveChoice({ connectionId });
  }, [saveChoice]);

  const addAndChoose = useCallback(async (providerRef: string, accountId: string, model: CatalogModel) => {
    const added = await attempt<{ connections: Array<{ id: string; purpose: string; modelId: string }> }>("providers.add", { providerRef, accountId, models: [model.id], services: [] });
    if (!added.ok) { sRef.current.setError(added.error.message); return; }
    const made = added.value.connections.find((item) => item.purpose === "text");
    await sRef.current.refresh();
    if (made) await chooseConnection(made.id);
    sRef.current.setNotice(t("chat.model.added", { name: model.name }));
  }, [chooseConnection, t]);

  if (!connections.length) return { picker: null, activeConnection: null, thinking: null, ready: true };
  const sessionReady = sessionResolved && (!sessionId || sessionSnap.loaded);
  const ready = defaultSnap.loaded && projectReady && sessionReady;
  const ownChoice = sessionId ? sessionSnap.value : null;
  const activeChoice: AgentChatSettings = sessionId
    ? (ownChoice ?? baseChoice)
    : {
      connectionId: draftChoice.connectionId !== undefined ? draftChoice.connectionId : baseChoice.connectionId,
      reasoningEffort: draftChoice.reasoningEffort !== undefined ? draftChoice.reasoningEffort : baseChoice.reasoningEffort,
      contextWindow: draftChoice.contextWindow !== undefined ? draftChoice.contextWindow : baseChoice.contextWindow,
    };

  const currentId = valid(activeChoice.connectionId) ?? baseConnectionId!;
  const current = connections.find((item) => item.id === currentId)!;
  const profile = current.profile;

  const modelItems: MenuItem[] = connections.map((item) => ({
    id: item.id,
    testId: `chat-model-${item.id}`,
    label: item.id === projectModel ? t("chat.model.project", { name: modelName(item) }) : modelName(item),
    checked: item.id === currentId,
    onSelect: () => { void chooseConnection(item.id); },
  }));
  // The models a provider's account could add: offered under the ones there are, once each.
  for (const account of providers?.accounts ?? []) {
    if (!account.available) continue;
    const provider = providers!.providers.find((item) => item.ref === account.providerRef);
    for (const model of provider?.models ?? []) {
      if (connections.some((item) => item.account?.id === account.id && item.providerModel === model.id)) continue;
      modelItems.push({ id: `add-${account.id}-${model.id}`, testId: `chat-model-add-${model.id}`, label: t("chat.model.add", { name: model.name }), onSelect: () => { void addAndChoose(account.providerRef, account.id, model); } });
    }
  }
  modelItems.push({ id: "manage", testId: "chat-model-manage", label: t("chat.model.manage"), onSelect: () => s.open.settings("models") });
  const groups: MenuGroup[] = [{ id: "models", title: t("chat.model.models"), items: modelItems }];

  // How hard it thinks: the model's own levels (and off), only for a model that reasons.
  const reasons = Boolean(profile?.capabilities.includes("reasoning"));
  const levels = (profile?.reasoningLevels?.length ? profile.reasoningLevels : FALLBACK_LEVELS) as ReasoningEffort[];
  const chosenEffort = activeChoice.reasoningEffort === "off" || (activeChoice.reasoningEffort && levels.includes(activeChoice.reasoningEffort)) ? activeChoice.reasoningEffort : null;
  const effort: ReasoningEffort | "off" = chosenEffort ?? profile?.reasoningEffort ?? "off";
  if (reasons) {
    groups.push({
      id: "effort",
      title: t("chat.model.effort"),
      items: (["off", ...levels] as const).map((level) => ({
        id: level, testId: `chat-effort-${level}`, label: t(`models.effort.${level}` as MessageKey), checked: effort === level, onSelect: () => { void saveChoice({ reasoningEffort: level }); },
      })),
    });
  }

  // The window: the model's whole one, or less.
  const whole = profile?.contextWindow ?? 128_000;
  const contextSize = activeChoice.contextWindow && activeChoice.contextWindow < whole ? activeChoice.contextWindow : whole;
  groups.push({
    id: "window",
    title: t("chat.model.window"),
    items: [
      ...WINDOWS.filter((size) => size < whole).map((size) => ({ id: String(size), testId: `chat-window-${size}`, label: windowLabel(size), checked: contextSize === size, onSelect: () => { void saveChoice({ contextWindow: size }); } })),
      { id: "whole", testId: "chat-window-whole", label: t("chat.model.windowAll", { size: windowLabel(whole) }), checked: contextSize === whole, onSelect: () => { void saveChoice({ contextWindow: null }); } },
    ],
  });

  const summary = [modelName(current), reasons ? t(`models.effort.${effort}` as MessageKey) : null, windowLabel(contextSize)].filter(Boolean).join(" · ");
  const setAsDefault = async () => {
    const nextDefault: AgentChatSettings = {
      connectionId: currentId,
      reasoningEffort: reasons ? chosenEffort : null,
      contextWindow: contextSize < whole ? contextSize : null,
    };
    const error = await defaultChoiceStore.save(nextDefault);
    if (error) sRef.current.setError(error);
    else sRef.current.setNotice(t("chat.model.defaultSaved", { summary }));
  };
  groups.push({
    id: "actions",
    title: "",
    items: [{
      id: "set-default",
      testId: "chat-model-set-default",
      label: t("chat.model.setDefault"),
      onSelect: () => { void setAsDefault(); },
    }],
  });

  const picker = (
    <Menu
      label={t("chat.model")}
      testId="chat-model"
      className="chat-model"
      placement="above"
      groups={groups}
      trigger={<><span className="chat-model-name" data-testid="chat-model-summary">{summary}</span><ChevronDown size={13} aria-hidden="true" /></>}
    />
  );

  const defaultOnLevel: ReasoningEffort = profile?.reasoningEffort && levels.includes(profile.reasoningEffort)
    ? profile.reasoningEffort
    : levels[0] ?? "low";
  const thinking: ComposerThinkingControl | null = reasons
    ? {
      supported: true,
      enabled: effort !== "off",
      levelLabel: effort !== "off" ? t(`models.effort.${effort}` as MessageKey) : "",
      onToggle: () => {
        void saveChoice({ reasoningEffort: effort === "off" ? defaultOnLevel : "off" });
      },
    }
    : null;

  return { picker, activeConnection: current, thinking, ready };
}
