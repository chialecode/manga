import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Sparkles } from "lucide-react";
import {
  AGENT_STREAM_NOTICE_TOPIC,
  type AgentStreamEvent,
  type ConversationScope,
  type ProviderCapabilities,
  type SessionRefInput,
  type SessionRefView,
} from "@manga/contracts";
import { attempt, uid } from "../lib/api.ts";
import { contextSurface, type AgentSurface } from "../agent-surface.ts";
import { ConversationBar } from "../components/conversation-bar.tsx";
import { useChatView } from "../components/chat/chat-view.tsx";
import { mediaContextFor, readerContext, useReaderContext, type ReaderContext } from "../lib/reader-context.ts";
import { quoteTags, type QuoteTag } from "../lib/quote-tags.ts";
import type { AttachedImage, ComposerFileAttachment } from "../lib/types.ts";
import { formatClock } from "../readers/video-model.ts";
import { DockContextStrip, DockTopicBar, type ActiveConversationInfo } from "../dock/dock-chat-tab.tsx";
import { candidateToRefInput } from "../dock/mention-picker.tsx";
import type { AgentChatSettings } from "@manga/contracts/models";
import { useDraftMeta } from "./drafts.ts";
import { clearDraftChoice, hydrateSessionChoice, peekDraftChoice, useModelChoice } from "./model-choice.tsx";
import { useServices } from "./services.tsx";

const ACTIVE = ["queued", "running", "waiting_input"];
const EMPTY_REFS: readonly SessionRefView[] = [];
const MAX_ATTACH_FILES = 10;

export function refViewToInput(ref: SessionRefView): SessionRefInput {
  return {
    kind: ref.kind,
    targetId: ref.targetId,
    ...(ref.workId ? { workId: ref.workId } : {}),
    ...(ref.unitKind ? { unitKind: ref.unitKind } : {}),
    ...(ref.ordinalType ? { ordinalType: ref.ordinalType } : {}),
    ...(ref.ordinalNumber !== null ? { ordinalNumber: ref.ordinalNumber } : {}),
    ...(ref.ordinalLabel ? { ordinalLabel: ref.ordinalLabel } : {}),
  };
}

export function refInputToPendingView(input: SessionRefInput, label: string): SessionRefView {
  return {
    id: `pending:${input.kind}:${input.targetId}`,
    kind: input.kind,
    targetId: input.targetId,
    workId: input.workId ?? null,
    unitKind: input.unitKind ?? null,
    ordinalType: input.ordinalType ?? null,
    ordinalNumber: input.ordinalNumber ?? null,
    ordinalLabel: input.ordinalLabel ?? null,
    label,
    available: true,
    addedAt: new Date().toISOString(),
  };
}

export type AgentHandle = {
  pane: ReactNode;
  running: boolean;
  stop: () => void;
  sessionId: string | undefined;
  streamScope: ConversationScope | null;
  refs: readonly SessionRefView[];
  citeRef: (input: SessionRefInput, label: string) => Promise<boolean>;
  /** Takes a cited item back out of the conversation (the dock's cite buttons toggle). */
  unciteRef: (ref: Pick<SessionRefView, "kind" | "targetId">) => Promise<boolean>;
  askWithTag: (tag: QuoteTag) => void;
  reloadStream: () => Promise<void>;
  /** Switches the dock's conversation to another topic of the same scope (the dock's `全部` list), never touching the main panel. */
  selectSession: (sessionId: string) => Promise<void>;
  /** Starts a new topic in the dock's scope, keeping queued `@` refs (the dock's `全部` → `对话` list). */
  startNew: () => Promise<void>;
};

/**
 * Pure AI conversation controller for both the right-dock `对话` tab and full-screen conversation tabs.
 * Handles lazy session creation, in-dock topic switching without replacing main tabs, context references
 * (the toolbar's `正在看` toggle + persisted `@` ref chips, A-146), streaming answers, and isolated draft text state.
 */
export function useAgent(surface: AgentSurface | null, options: { wide?: boolean } = {}): AgentHandle {
  const s = useServices();
  const { i18n, t } = s;
  const active = surface !== null;
  const shown = surface ?? contextSurface(null);
  const scopeId = shown.scope.kind === "global" ? "" : shown.scope.id;
  const subject = `${shown.contextId ?? ""}|${shown.scope.kind}|${scopeId}|${shown.sessionId ?? ""}`;
  type BoundSessionState = {
    subject: string;
    sessionId: string | undefined;
    activeConv: ActiveConversationInfo | null;
    resolved: boolean;
  };
  const [sessionState, setSessionState] = useState<BoundSessionState>(() => ({
    subject,
    sessionId: active ? shown.sessionId : undefined,
    activeConv: active && shown.sessionId ? { sessionId: shown.sessionId, title: shown.label || "" } : null,
    resolved: !active || Boolean(shown.sessionId),
  }));
  // Synchronously bind sessionId/activeConv to the current `subject` so scope switches NEVER leak the prior
  // scope's sessionId into `adoptIfEmpty`, `ensureSession`, or `addRef` on the transition frame or async window.
  const sessionMatchesSubject = active && sessionState.subject === subject;
  const sessionId = !active
    ? undefined
    : shown.sessionId ?? (sessionMatchesSubject ? sessionState.sessionId : undefined);
  const sessionResolved = !active || Boolean(shown.sessionId) || (sessionMatchesSubject && sessionState.resolved);
  const activeConv: ActiveConversationInfo | null = !active
    ? null
    : sessionMatchesSubject
      ? sessionState.activeConv
      : (shown.sessionId ? { sessionId: shown.sessionId, title: shown.label || "" } : null);
  const [run, setRun] = useState<Record<string, unknown> | null>(null);
  const [liveTitle, setLiveTitle] = useState<string | undefined>();
  const [capabilities, setCapabilities] = useState<ProviderCapabilities | null>(null);
  const [disabledTools, setDisabledTools] = useState<ReadonlySet<string>>(() => new Set());
  const disabledToolsRef = useRef(disabledTools);
  disabledToolsRef.current = disabledTools;
  const [dismissedWatchingResource, setDismissedWatchingResource] = useState<string | null>(null);
  const surfaceRef = useRef(shown);
  surfaceRef.current = shown;
  const subjectRef = useRef(subject);
  subjectRef.current = subject;
  const sRef = useRef(s);
  sRef.current = s;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  const setBoundSession = useCallback((forSubject: string, nextSid: string | undefined, nextConv: ActiveConversationInfo | null) => {
    if (subjectRef.current !== forSubject) return;
    sessionIdRef.current = nextSid;
    setSessionState({ subject: forSubject, sessionId: nextSid, activeConv: nextConv, resolved: true });
  }, []);

  // Per-session in-memory draft preservation: once a sessionId resolves for the SAME subject, adopt any early draft from the surface key.
  const effectiveDraftKey = sessionId ? `session:${sessionId}` : shown.draftKey;
  const effectiveDraftKeyRef = useRef(effectiveDraftKey);
  effectiveDraftKeyRef.current = effectiveDraftKey;
  const { composer, getDraft, patch, update, drafts } = useDraftMeta(effectiveDraftKey);
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  useEffect(() => {
    if (sessionId && sessionMatchesSubject) drafts.adoptIfEmpty(shown.draftKey, `session:${sessionId}`);
  }, [sessionId, sessionMatchesSubject, shown.draftKey, drafts]);

  // Turn `正在看` back on whenever the user switches to a different resource/episode.
  useEffect(() => {
    if (dismissedWatchingResource && shown.resourceId !== dismissedWatchingResource) {
      setDismissedWatchingResource(null);
    }
  }, [shown.resourceId, dismissedWatchingResource]);

  // The conversation of the surface is always read lazily via read-only `conversation.current({ scope })`.
  // Mounting or focusing a work, episode, note, or project NEVER eagerly calls `session.open` or creates empty sessions.
  const currentVersion = s.conversationVersion;
  useEffect(() => {
    if (!active) {
      sessionIdRef.current = undefined;
      setSessionState({ subject, sessionId: undefined, activeConv: null, resolved: true });
      return;
    }
    const current = surfaceRef.current;
    if (current.sessionId) {
      setBoundSession(subject, current.sessionId, { sessionId: current.sessionId, title: current.label || "" });
      return;
    }
    let cancelled = false;
    void (async () => {
      const res = await attempt<{ conversation: { sessionId: string; title?: string; runCount?: number; updatedAt?: string } | null }>("conversation.current", {
        scope: current.scope,
        contextId: current.contextId,
      });
      if (cancelled || subjectRef.current !== subject) return;
      if (res.ok && res.value.conversation) {
        const conv = res.value.conversation;
        setBoundSession(subject, conv.sessionId, { sessionId: conv.sessionId, title: conv.title ?? "", runCount: conv.runCount, updatedAt: conv.updatedAt });
      } else {
        setBoundSession(subject, undefined, null);
      }
    })();
    return () => { cancelled = true; };
  }, [active, subject, currentVersion, setBoundSession]);

  // The pane starts without a task when it shows another conversation.
  const lastSession = useRef(sessionId);
  useEffect(() => {
    if (lastSession.current !== sessionId) {
      lastSession.current = sessionId;
      setRun(null);
      setLiveTitle(undefined);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) { setRun(null); return; }
    const runs = (s.workspace?.runs as Array<{ id: string; sessionId: string; status: string }> | undefined) ?? [];
    const own = runs.filter((entry) => entry.sessionId === sessionId);
    const found = own.find((entry) => ACTIVE.includes(entry.status) || entry.status === "interrupted") ?? own[0];
    if (!found) return;
    let cancelled = false;
    void attempt("agent.getRun", { runId: found.id }).then((result) => { if (!cancelled && result.ok) setRun(result.value); });
    return () => { cancelled = true; };
  }, [sessionId, s.workspace]);

  // Fast completion sync via live IPC `done` events so we don't wait for polling intervals.
  const lastRunPushAt = useRef(0);
  useEffect(() => {
    if (!sessionId) return;
    const handleEvent = (event: AgentStreamEvent) => {
      if (event.sessionId !== sessionId) return;
      lastRunPushAt.current = performance.now();
      if (event.kind === "done") {
        setRun((prev) => ({ ...(prev ?? {}), runId: event.runId, id: event.runId, sessionId: event.sessionId, status: event.status }));
      }
    };
    const offStream = window.manga?.onAgentStream?.(handleEvent);
    const offNotice = window.manga?.onNotice?.((notice) => {
      if (notice.topic !== AGENT_STREAM_NOTICE_TOPIC) return;
      const payload = notice.payload as unknown as AgentStreamEvent;
      if (payload && typeof payload.kind === "string" && typeof payload.sessionId === "string" && typeof payload.runId === "string") {
        handleEvent(payload);
      }
    });
    return () => { offStream?.(); offNotice?.(); };
  }, [sessionId]);

  useEffect(() => {
    const runId = String(run?.runId ?? run?.id ?? "");
    const status = String(run?.status ?? "");
    if (!runId || !ACTIVE.includes(status)) return;
    let cancelled = false;
    const tick = async () => {
      if (lastRunPushAt.current > 0 && performance.now() - lastRunPushAt.current < 4000) return;
      const result = await attempt("agent.getRun", { runId });
      if (!cancelled && result.ok) setRun(result.value);
    };
    const timer = window.setInterval(() => { void tick(); }, 400);
    void tick();
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [run?.runId, run?.id, run?.status]);

  const visibleRun = run && sessionId && String(run.sessionId ?? "") === sessionId ? run : null;
  const running = ACTIVE.includes(String(visibleRun?.status ?? ""));

  // When a task finishes for the same session (ACTIVE -> terminal), refresh messages and conversation lists.
  const visibleStatus = String(visibleRun?.status ?? "");
  const lastRunState = useRef<{ sessionId: string | undefined; status: string }>({ sessionId, status: visibleStatus });
  useEffect(() => {
    const prev = lastRunState.current;
    if (prev.sessionId === sessionId && ACTIVE.includes(prev.status) && visibleStatus !== "" && !ACTIVE.includes(visibleStatus)) {
      sRef.current.bump();
      sRef.current.conversationsChanged();
    }
    lastRunState.current = { sessionId, status: visibleStatus };
  }, [sessionId, visibleStatus]);

  /** Lazily creates a conversation only when sending a message (or explicit `+ 新对话`) — never on tab open or note save. */
  const ensureSession = useCallback(async (origin = surfaceRef.current, originSubject = subjectRef.current): Promise<string | undefined> => {
    if (origin.sessionId) return origin.sessionId;
    if (sessionIdRef.current && subjectRef.current === originSubject) return sessionIdRef.current;
    const pendingChoice = peekDraftChoice(origin.draftKey);
    const created = await attempt<{ sessionId: string; title?: string; choice?: AgentChatSettings }>("conversation.new", {
      scope: origin.scope,
      contextId: origin.contextId,
      ...(pendingChoice ? { choice: pendingChoice } : {}),
    });
    if (!created.ok) { sRef.current.setError(created.error.message); return undefined; }
    if (pendingChoice) clearDraftChoice(origin.draftKey);
    if (created.value.choice) hydrateSessionChoice(created.value.sessionId, created.value.choice);
    setBoundSession(originSubject, created.value.sessionId, {
      sessionId: created.value.sessionId,
      title: created.value.title ?? "",
      runCount: 0,
      updatedAt: new Date().toISOString(),
    });
    sRef.current.conversationsChanged();
    return created.value.sessionId;
  }, [setBoundSession]);

  /** In-dock topic actions (NEVER touch the main panel's active anime/manga/novel tab). */
  const startNewInDock = useCallback(async () => {
    const origin = surfaceRef.current;
    const originSubject = subjectRef.current;
    const queuedPending = !sessionIdRef.current ? (draftsRef.current.get(origin.draftKey).pendingRefs ?? []) : [];
    const pendingChoice = !sessionIdRef.current ? peekDraftChoice(origin.draftKey) : undefined;
    const created = await attempt<{ sessionId: string; title?: string; reused?: boolean; choice?: AgentChatSettings }>("conversation.new", {
      scope: origin.scope,
      contextId: origin.contextId,
      ...(pendingChoice ? { choice: pendingChoice } : {}),
    });
    if (!created.ok) { sRef.current.setError(created.error.message); return; }
    const newSid = created.value.sessionId;
    if (pendingChoice) clearDraftChoice(origin.draftKey);
    if (created.value.choice) hydrateSessionChoice(newSid, created.value.choice);
    // Persist any pre-session `@` refs BEFORE switching active sessionId so the initial `session.stream` reads them cleanly.
    if (queuedPending.length > 0) {
      const savedRefs = await attempt<{ refs: SessionRefView[] }>("conversation.setRefs", {
        sessionId: newSid,
        refs: queuedPending.map(refViewToInput),
      });
      if (savedRefs.ok) {
        draftsRef.current.patch(origin.draftKey, { pendingRefs: [] });
        draftsRef.current.patch(`session:${newSid}`, { pendingRefs: [] });
      }
    }
    setBoundSession(originSubject, newSid, {
      sessionId: newSid,
      title: created.value.title ?? "",
      runCount: 0,
      updatedAt: new Date().toISOString(),
    });
    sRef.current.conversationsChanged();
    sRef.current.setNotice(sRef.current.t("conversation.started"));
  }, [setBoundSession]);

  const selectSessionInDock = useCallback(async (nextSessionId: string) => {
    const originSubject = subjectRef.current;
    const resumed = await attempt<{ conversation: { sessionId: string; title: string; runCount?: number; updatedAt?: string } }>("conversation.resume", { sessionId: nextSessionId });
    if (!resumed.ok) { sRef.current.setError(resumed.error.message); return; }
    const conv = resumed.value.conversation;
    setBoundSession(originSubject, conv.sessionId, { sessionId: conv.sessionId, title: conv.title, runCount: conv.runCount, updatedAt: conv.updatedAt });
    sRef.current.conversationsChanged();
    sRef.current.setNotice(sRef.current.t("conversation.resumed", { title: conv.title }));
  }, [setBoundSession]);

  const renameSessionInDock = useCallback(async (targetId: string, title: string): Promise<boolean> => {
    const renamed = await attempt<{ conversation: { sessionId: string; title: string } }>("conversation.rename", { sessionId: targetId, title });
    if (!renamed.ok) { sRef.current.setError(renamed.error.message); return false; }
    const nextTitle = renamed.value.conversation?.title ?? title;
    if (sessionIdRef.current === targetId) {
      setLiveTitle(nextTitle);
      setSessionState((prev) => (prev.sessionId === targetId
        ? { ...prev, activeConv: prev.activeConv ? { ...prev.activeConv, title: nextTitle } : { sessionId: targetId, title: nextTitle } }
        : prev));
    }
    sRef.current.conversationsChanged();
    return true;
  }, []);

  const deleteSessionInDock = useCallback(async (targetId: string): Promise<boolean> => {
    const originSubject = subjectRef.current;
    const res = await attempt<{ removed?: string[]; skipped?: Array<{ sessionId: string; reason: string }> }>("conversation.delete", { sessionIds: [targetId] });
    if (!res.ok) { sRef.current.setError(res.error.message); return false; }
    if ((res.value.skipped?.length ?? 0) > 0 && !(res.value.removed?.includes(targetId))) {
      sRef.current.setError(sRef.current.t("dock.chat.deleteRunningError"));
      return false;
    }
    if (sessionIdRef.current === targetId) {
      setBoundSession(originSubject, undefined, null);
      setRun(null);
    }
    sRef.current.conversationsChanged();
    sRef.current.setNotice(sRef.current.t("dock.chat.deletedNotice"));
    return true;
  }, [setBoundSession]);

  const moveWorkSessionToProject = useCallback(async (targetSessionId: string, targetTitle: string): Promise<boolean> => {
    const projectId = surfaceRef.current.scope.kind === "project" ? surfaceRef.current.scope.id : null;
    if (!projectId) return false;
    const originSubject = subjectRef.current;
    const moved = await attempt("conversation.move", { sessionId: targetSessionId, scope: { kind: "project", id: projectId } });
    if (!moved.ok) { sRef.current.setError(moved.error.message); return false; }
    sRef.current.changedProjects();
    if (subjectRef.current === originSubject) await selectSessionInDock(targetSessionId);
    sRef.current.setNotice(sRef.current.t("dock.chat.workTopicMoved", { title: targetTitle }));
    return true;
  }, [selectSessionInDock]);

  const promoteConversationToProject = useCallback(async (targetSessionId: string): Promise<boolean> => {
    const res = await attempt<{ project: { id: string; name: string }; conversation: { sessionId: string } }>("conversation.promoteToProject", { sessionId: targetSessionId });
    if (!res.ok) { sRef.current.setError(res.error.message); return false; }
    sRef.current.changedProjects();
    sRef.current.conversationsChanged();
    await sRef.current.open.project(res.value.project.id);
    sRef.current.setNotice(sRef.current.t("dock.chat.promotedProject", { name: res.value.project.name }));
    return true;
  }, []);

  const moveOutsideSessionToProject = useCallback(async (targetSessionId: string, projectId: string, projectName: string): Promise<boolean> => {
    const originSubject = subjectRef.current;
    const moved = await attempt("conversation.move", { sessionId: targetSessionId, scope: { kind: "project", id: projectId } });
    if (!moved.ok) { sRef.current.setError(moved.error.message); return false; }
    if (sessionIdRef.current === targetSessionId) {
      setBoundSession(originSubject, undefined, null);
      setRun(null);
    }
    sRef.current.changedProjects();
    sRef.current.conversationsChanged();
    sRef.current.setNotice(sRef.current.t("dock.chat.movedToProject", { name: projectName }));
    return true;
  }, [setBoundSession]);

  /** A picture of the page, the framed region or the moment on screen, prepared for the next task. The bytes stay in the main process. */
  async function prepareImage(live: ReaderContext, region?: { pageId: string; region: { x: number; y: number; width: number; height: number } }): Promise<AttachedImage | null> {
    type Prepared = { materialId: string; mediaType: string; base64: string; width: number; height: number; bytes: number; extraction: string };
    if (live.kind === "novel") return null;
    const result = live.kind === "comic"
      ? await attempt<Prepared>("material.region", { resourceId: live.resourceId, resourceRevisionId: live.revisionId, pageId: region?.pageId ?? live.pageId, ...(region ? { region: region.region } : {}) })
      : await attempt<Prepared>("material.frame", { resourceId: live.resourceId, resourceRevisionId: live.revisionId, timeMs: Math.max(0, Math.round(live.positionMs)) });
    if (!result.ok) {
      s.setError(t("rp.attach.failed", { message: result.error.message }));
      return null;
    }
    const value = result.value;
    return {
      materialId: value.materialId, mediaType: value.mediaType, width: value.width, height: value.height, bytes: value.bytes, extraction: value.extraction,
      preview: `data:${value.mediaType};base64,${value.base64}`,
      ...(region ? { pageId: region.pageId, region: region.region } : {}),
    };
  }

  async function attachImage(what: "page" | "frame") {
    const live = readerContext.get();
    if (!live || live.kind === "novel" || (what === "page") !== (live.kind === "comic")) return;
    if (composer.images.length >= 4) { s.setNotice(t("rp.attach.max", { count: 4 })); return; }
    const image = await prepareImage(live);
    if (!image) return;
    update((current) => ({ images: [...current.images, image].slice(0, 4) }));
    s.setError(undefined);
    s.setNotice(t("rp.attach.done", { what: image.extraction }));
  }

  async function pickFile() {
    if (!window.manga?.pick) return;
    const picked = await window.manga.pick({ mode: "file", filter: "any" });
    if (!picked) return;
    const currentCount = composer.files?.length ?? 0;
    if (currentCount >= MAX_ATTACH_FILES) {
      s.setNotice(t("chat.attach.tooMany", { count: MAX_ATTACH_FILES }));
      return;
    }
    const isImage = /\.(png|jpe?g|webp|gif|bmp)$/i.test(picked.name);
    const attachment: ComposerFileAttachment = {
      id: uid(),
      pathHandle: picked.pathHandle,
      name: picked.name,
      kind: isImage ? "image" : "file",
    };
    update((current) => ({ files: [...(current.files ?? []), attachment].slice(0, MAX_ATTACH_FILES) }));
  }

  async function dropFiles(dropped: File[]) {
    if (!dropped.length) return;
    const stash = window.manga?.stashAttachment;
    if (!stash) {
      s.setNotice(t("chat.attach.unsupported"));
      return;
    }
    const existing = composer.files?.length ?? 0;
    const room = Math.max(0, MAX_ATTACH_FILES - existing);
    if (room === 0) {
      s.setNotice(t("chat.attach.tooMany", { count: MAX_ATTACH_FILES }));
      return;
    }
    const added: ComposerFileAttachment[] = [];
    for (const file of dropped.slice(0, room)) {
      try {
        const buffer = await file.arrayBuffer();
        const stashed = await stash({ name: file.name, mimeType: file.type || undefined, bytes: new Uint8Array(buffer) });
        if (!stashed) continue;
        const isImage = file.type.startsWith("image/");
        let preview: string | undefined;
        if (isImage && file.size <= 5 * 1024 * 1024) {
          preview = await new Promise<string | undefined>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : undefined);
            reader.onerror = () => resolve(undefined);
            reader.readAsDataURL(file);
          });
        }
        added.push({
          id: uid(),
          pathHandle: stashed.pathHandle,
          name: stashed.name || file.name,
          mimeType: stashed.mimeType || file.type || undefined,
          bytes: file.size,
          kind: isImage ? "image" : "file",
          ...(preview ? { preview } : {}),
        });
      } catch {
        // Skip unreadable file cleanly.
      }
    }
    if (added.length > 0) {
      update((current) => ({ files: [...(current.files ?? []), ...added].slice(0, MAX_ATTACH_FILES) }));
    }
  }

  const { picker: modelPicker, activeConnection, thinking, ready: modelReady } = useModelChoice({
    contextId: shown.contextId,
    sessionId,
    sessionResolved,
    draftKey: shown.draftKey,
  });
  const activeConnectionRef = useRef(activeConnection);
  activeConnectionRef.current = activeConnection;

  // Avoid passing a global/stale connectionId while the session/project choice is still loading (#92, A-151),
  // so main-process `providers.capabilities` resolves `sessionId` / `projectId` immediately without override.
  const activeConnId = modelReady ? (activeConnection?.id ?? null) : null;
  useEffect(() => {
    if (!active) return;
    let live = true;
    void attempt<ProviderCapabilities>("providers.capabilities", {
      projectId: shown.contextId,
      sessionId: sessionId ?? null,
      connectionId: activeConnId,
    }).then((res) => {
      if (!live) return;
      const valid = res.ok
        && typeof res.value?.hasAvailableTextModel === "boolean"
        && typeof res.value?.webSearchAvailable === "boolean";
      setCapabilities(valid ? res.value : null);
    });
    return () => { live = false; };
  }, [active, shown.contextId, sessionId, activeConnId, s.settings, s.shelfKey, s.projectsVersion]);

  // Keep what is turned off in 设置 › 智能体 (#157) in step, so the 联网 switch and semantic search in "+" show it.
  useEffect(() => {
    if (!active) return;
    let live = true;
    const loadDisabled = () => {
      void attempt<{ disabledTools?: string[] }>("settings.getAgent").then((res) => {
        if (!live || !res.ok) return;
        const list = Array.isArray(res.value.disabledTools) ? res.value.disabledTools : [];
        setDisabledTools(new Set(list));
      });
    };
    loadDisabled();
    const off = window.manga?.onNotice?.((notice) => {
      if (notice.topic === "settings.changed") loadDisabled();
    });
    return () => { live = false; off?.(); };
  }, [active, s.settings, s.shelfKey]);

  const buildAllowCommands = (origin: AgentSurface): string[] => {
    const conns = (s.settings?.connections as Array<Record<string, unknown>> | undefined) ?? [];
    const disabled = disabledToolsRef.current;
    const canSemantic = s.facets.has("semantic") && conns.some((item) => item.purpose === "embedding");
    const canWebpage = s.facets.has("research") && origin.contextId !== null;
    const canWebSearch = capabilities ? capabilities.webSearchAvailable : webSearchAvailable(conns, activeConnectionRef.current as Record<string, unknown> | null);
    const allowCommands: string[] = [];
    // The one 联网 switch (A-146) opens every outside lookup that can be reached here; semantic search keeps its own tick. A tool turned
    // off in 设置 › 智能体 (#157) is left out, so the switch still opens the others.
    if (composer.allowNetwork && s.facets.has("metadata") && !disabled.has("metadata.search")) allowCommands.push("metadata.search");
    if (composer.allowSemantic && canSemantic && !disabled.has("semantic.search")) allowCommands.push("semantic.search");
    if (composer.allowNetwork && canWebpage && !disabled.has("webpage.fetch")) allowCommands.push("webpage.fetch");
    if (composer.allowNetwork && canWebSearch && !disabled.has("web.search")) allowCommands.push("web.search");
    return allowCommands;
  };

  const dismissedWatchingRef = useRef(dismissedWatchingResource);
  dismissedWatchingRef.current = dismissedWatchingResource;

  async function sendAgent(input: { text: string; attach?: "page" | "frame"; library?: boolean; quickTask?: { id: string | null; name: string }; tags: readonly QuoteTag[] }): Promise<boolean> {
    const text = input.text;
    const files = composer.files ?? [];
    if (!text.trim() && files.length === 0) return false;
    const origin = surfaceRef.current;
    const originSubject = subjectRef.current;
    const originDraftKey = origin.draftKey;
    const pending = composer.pendingRefs ?? [];
    const sid = await ensureSession(origin, originSubject);
    if (!sid) return false;

    // Persist any `@` refs queued before session creation so `sendAgent` receives them on the very first turn.
    if (pending.length > 0) {
      const savedRefs = await attempt<{ refs: SessionRefView[] }>("conversation.setRefs", {
        sessionId: sid,
        refs: pending.map(refViewToInput),
      });
      if (savedRefs.ok) {
        if (sessionIdRef.current === sid) streamOpsRef.current.setRefs(savedRefs.value.refs);
        drafts.patch(originDraftKey, { pendingRefs: [] });
        drafts.patch(`session:${sid}`, { pendingRefs: [] });
      }
    }

    const watchingDismissed = Boolean(origin.resourceId && dismissedWatchingRef.current === origin.resourceId);
    const resources = (s.workspace?.resources as Array<{ id: string; title: string }> | undefined) ?? [];
    const readResourceIds = [...new Set([
      ...(input.library ? resources.map((item) => item.id) : []),
      ...(origin.resourceId && !watchingDismissed ? [origin.resourceId] : []),
    ])];
    const noteObjectIds = origin.noteObjectId ? [origin.noteObjectId] : [];
    const live = readerContext.get();
    const place = !watchingDismissed && live && live.kind !== "novel" && origin.resourceId === live.resourceId ? live : null;
    const mine = input.tags.filter((tag) => tag.resourceId === origin.resourceId);
    const selectionTag = mine.find((tag): tag is Extract<QuoteTag, { kind: "selection" }> => tag.kind === "selection");
    const regionTags = mine.filter((tag): tag is Extract<QuoteTag, { kind: "region" }> => tag.kind === "region");
    const intervalTag = mine.find((tag): tag is Extract<QuoteTag, { kind: "interval" }> => tag.kind === "interval");
    const imageIds = composer.images.map((image) => image.materialId);
    if (place?.kind === "comic") {
      for (const tag of regionTags.slice(0, Math.max(0, 4 - imageIds.length))) {
        const prepared = await prepareImage(place, { pageId: tag.pageId, region: tag.region });
        if (!prepared) return false;
        imageIds.push(prepared.materialId);
      }
    }
    if (input.attach && place && (input.attach === "page") === (place.kind === "comic") && imageIds.length < 4) {
      const prepared = await prepareImage(place);
      if (!prepared) return false;
      imageIds.push(prepared.materialId);
    }
    const framed = place?.kind === "comic" ? (regionTags.find((tag) => tag.pageId === place.pageId)?.region ?? composer.images.find((image) => image.pageId === place.pageId && image.region)?.region) : undefined;
    const placed = place?.kind === "video" && intervalTag ? { ...place, interval: { startMs: intervalTag.startMs, endMs: intervalTag.endMs } } : place;
    const mediaContext = placed ? mediaContextFor(placed, { region: framed }) : undefined;
    const allowCommands = buildAllowCommands(origin);
    const fileAttachments = files.map((file) => ({
      pathHandle: file.pathHandle,
      name: file.name,
      ...(file.mimeType ? { mimeType: file.mimeType } : {}),
      ...(file.purpose ? { purpose: file.purpose } : {}),
    }));
    const result = await attempt("agent.send", {
      sessionId: sid,
      text,
      readResourceIds,
      noteObjectIds,
      ...(mediaContext ? { mediaContext } : {}),
      ...(imageIds.length ? { imageMaterialIds: imageIds.slice(0, 4) } : {}),
      ...(fileAttachments.length ? { fileAttachments } : {}),
      ...(allowCommands.length ? { allowCommands } : {}),
      ...(input.quickTask ? { quickTask: input.quickTask } : {}),
      ...(selectionTag ? { selection: { resourceId: selectionTag.resourceId, resourceRevisionId: selectionTag.revisionId, partId: selectionTag.partId, start: selectionTag.start, end: selectionTag.end } } : {}),
    });
    if (!result.ok) { s.setError(result.error.message); return false; }
    if (subjectRef.current === originSubject || sessionIdRef.current === sid) setRun(result.value);
    // Clear BOTH the pre-session surface key and the resolved `session:${sid}` key so first sends
    // after `adoptIfEmpty` ALWAYS clear text, attachments, recordings, pendingRefs, and one-shot toggles.
    const keysToClear = new Set([originDraftKey, `session:${sid}`]);
    for (const key of keysToClear) {
      drafts.update(key, (cur) => ({
        ...(cur.draft === text ? { draft: "" } : {}),
        images: [],
        files: [],
        pendingRefs: [],
        allowSemantic: false,
        allowNetwork: false,
      }));
    }
    s.setError(undefined);
    s.conversationsChanged();
    await s.refresh();
    return true;
  }

  async function retry(runId: string) {
    const originSession = sessionIdRef.current;
    const result = await attempt("agent.retry", { runId });
    if (!result.ok) s.setError(result.error.message);
    else if (sessionIdRef.current === originSession) setRun(result.value);
    await s.refresh();
  }

  async function regenerate(runId: string) {
    const originSession = sessionIdRef.current;
    const allowCommands = buildAllowCommands(surfaceRef.current);
    const result = await attempt("agent.regenerateRun", { runId, ...(allowCommands.length ? { allowCommands } : {}) });
    if (!result.ok) {
      if (result.error.code === "UNKNOWN_COMMAND" || result.error.code === "COMMAND_UNAVAILABLE") {
        await retry(runId);
        return;
      }
      s.setError(result.error.message);
      return;
    }
    if (sessionIdRef.current === originSession) setRun(result.value);
    await s.refresh();
  }

  async function continueRun(runId: string) {
    const originSession = sessionIdRef.current;
    const result = await attempt("agent.continueRun", { runId });
    if (!result.ok) { s.setError(result.error.message); return; }
    if (sessionIdRef.current === originSession) setRun(result.value);
    await s.refresh();
  }

  async function editUser(runId: string, text: string): Promise<boolean> {
    const originSession = sessionIdRef.current;
    const allowCommands = buildAllowCommands(surfaceRef.current);
    const result = await attempt("agent.editAndResend", { runId, text, ...(allowCommands.length ? { allowCommands } : {}) });
    if (!result.ok) { s.setError(result.error.message); return false; }
    if (sessionIdRef.current === originSession) setRun(result.value);
    s.conversationsChanged();
    await s.refresh();
    return true;
  }

  async function stop() {
    const runId = String(visibleRun?.runId ?? visibleRun?.id ?? "");
    if (!runId) return;
    const originSession = sessionIdRef.current;
    await attempt("agent.cancel", { runId });
    const latest = await attempt("agent.getRun", { runId });
    if (latest.ok && sessionIdRef.current === originSession) setRun(latest.value);
  }

  const connections = (s.settings?.connections as Array<Record<string, unknown>> | undefined) ?? [];
  const hasAvailableText = capabilities
    ? capabilities.hasAvailableTextModel
    : hasAvailableTextModel(connections);
  const noModel = s.settings !== null && !hasAvailableText;
  const semantic = s.facets.has("semantic") && connections.some((item) => item.purpose === "embedding");
  const webpage = s.facets.has("research") && shown.contextId !== null;
  const webSearch = capabilities ? capabilities.webSearchAvailable : webSearchAvailable(connections, activeConnection as Record<string, unknown> | null);
  const readAloudOn = capabilities ? capabilities.speechAvailable : speechAvailable(connections);
  const streamingTts = Boolean(capabilities?.streamingTtsAvailable);
  const liveReader = useReaderContext();
  const mediaResourceId = shown.resourceId;
  const title = shown.page === "work" ? shown.label : shown.resourceTitle;

  const emptyState = options.wide ? (
    <div className="chat-welcome" data-testid="chat-welcome">
      <span className="chat-welcome-icon" aria-hidden="true"><Sparkles size={22} /></span>
      <h2 className="chat-welcome-title">{t("chat.empty.title")}</h2>
      <p className="detail-muted chat-welcome-hint">{t("chat.empty.page")}</p>
    </div>
  ) : (
    <p className="detail-muted">{t("chat.empty")}</p>
  );

  // What the person is watching goes with the question while the bar's pointer button is pressed (dock only, A-146).
  const watchingContext = useMemo(() => {
    if (options.wide || !shown.resourceId || !liveReader || liveReader.resourceId !== shown.resourceId) return null;
    let position = "";
    if (liveReader.kind === "video") position = formatClock(liveReader.positionMs);
    else if (liveReader.kind === "comic") position = t("chat.quick.positionComic", { page: liveReader.pageNumber, count: liveReader.pageCount });
    else if (liveReader.kind === "novel") position = liveReader.partTitle;
    const label = [liveReader.title || shown.resourceTitle || shown.label, position].filter(Boolean).join(" · ");
    if (!label) return null;
    const resourceId = shown.resourceId;
    return {
      label,
      on: dismissedWatchingResource !== resourceId,
      onToggle: () => setDismissedWatchingResource((current) => (current === resourceId ? null : resourceId)),
    };
  }, [options.wide, shown.resourceId, shown.resourceTitle, shown.label, liveReader, dismissedWatchingResource, t]);

  // Ref holder to wire `citeRef` & `removeRef` with `chatView.chat.stream` without circular hook ordering.
  const streamOpsRef = useRef<{ refs: SessionRefView[]; setRefs: (next: SessionRefView[]) => void; reload: () => Promise<void> }>({
    refs: [],
    setRefs: () => undefined,
    reload: async () => undefined,
  });

  const addRef = useCallback(async (input: SessionRefInput, label: string): Promise<boolean> => {
    const sid = sessionIdRef.current;
    if (sid) {
      const existing = streamOpsRef.current.refs;
      if (existing.some((r) => r.kind === input.kind && r.targetId === input.targetId)) return true;
      const nextInputs = [...existing.map(refViewToInput), input];
      const res = await attempt<{ refs: SessionRefView[] }>("conversation.setRefs", { sessionId: sid, refs: nextInputs });
      if (!res.ok) { sRef.current.setError(res.error.message); return false; }
      if (sessionIdRef.current === sid) streamOpsRef.current.setRefs(res.value.refs);
      return true;
    }
    const key = effectiveDraftKeyRef.current;
    const pendingView = refInputToPendingView(input, label);
    draftsRef.current.update(key, (current) => {
      const prev = current.pendingRefs ?? [];
      if (prev.some((r) => r.kind === input.kind && r.targetId === input.targetId)) return {};
      return { pendingRefs: [...prev, pendingView] };
    });
    return true;
  }, []);

  const removeRef = useCallback(async (ref: Pick<SessionRefView, "kind" | "targetId">): Promise<boolean> => {
    const sid = sessionIdRef.current;
    if (sid) {
      const nextInputs = streamOpsRef.current.refs
        .filter((item) => !(item.kind === ref.kind && item.targetId === ref.targetId))
        .map(refViewToInput);
      const res = await attempt<{ refs: SessionRefView[] }>("conversation.setRefs", { sessionId: sid, refs: nextInputs });
      if (!res.ok) { sRef.current.setError(res.error.message); return false; }
      if (sessionIdRef.current === sid) streamOpsRef.current.setRefs(res.value.refs);
      return true;
    }
    const key = effectiveDraftKeyRef.current;
    draftsRef.current.update(key, (current) => ({
      pendingRefs: (current.pendingRefs ?? []).filter((item) => !(item.kind === ref.kind && item.targetId === ref.targetId)),
    }));
    return true;
  }, []);

  const renderHeader = (stream: { scope: ConversationScope | null }) => {
    const effectiveScope = options.wide ? (stream.scope ?? shown.scope) : shown.scope;
    const effectiveContextId = effectiveScope.kind === "project" ? effectiveScope.id : shown.contextId;
    const canProjects = s.facets.has("projects");
    const canPromoteWide = Boolean(canProjects && sessionId && (effectiveScope.kind === "work" || effectiveScope.kind === "resource"));
    return options.wide ? (
      <ConversationBar
        t={t}
        contextId={effectiveContextId}
        scope={effectiveScope}
        title={shown.label || liveTitle || ""}
        version={s.conversationVersion}
        formatDate={i18n.formatDate}
        compact={false}
        onNew={() => s.open.newConversation(effectiveScope)}
        onResume={(id) => s.open.resumeConversation(id)}
        onPromoteToProject={canPromoteWide ? () => { void promoteConversationToProject(sessionId!); } : undefined}
        onError={s.setError}
      />
    ) : (
      <DockTopicBar
        key={`topic:${shown.contextId ?? ""}:${shown.scope.kind}:${scopeId}`}
        t={t}
        contextId={shown.contextId}
        scope={shown.scope}
        activeSession={sessionId ? {
          sessionId,
          title: liveTitle || activeConv?.title || "",
          runCount: activeConv?.runCount,
          updatedAt: activeConv?.updatedAt,
        } : null}
        fallbackTitle={shown.label || ""}
        version={s.conversationVersion}
        formatDate={i18n.formatDate}
        workId={shown.workId ?? null}
        resourceId={shown.resourceId ?? null}
        canProjects={canProjects}
        onSelectSession={selectSessionInDock}
        onNewSession={startNewInDock}
        onRenameSession={renameSessionInDock}
        onDeleteSession={deleteSessionInDock}
        onExpandToTab={(sid, tabTitle) => { void s.open.conversation(sid, { contextId: shown.contextId, title: tabTitle }); }}
        onCiteWorkSession={async (sid, topicTitle, wId) => {
          const ok = await addRef({ kind: "conversation", targetId: sid, ...(wId ? { workId: wId } : {}) }, topicTitle);
          if (ok) s.setNotice(t("dock.chat.workTopicCited", { title: topicTitle }));
        }}
        onMoveWorkSessionToProject={moveWorkSessionToProject}
        onPromoteToProject={(sid) => promoteConversationToProject(sid)}
        onMoveToProject={moveOutsideSessionToProject}
        onError={s.setError}
      />
    );
  };

  const pendingRefs = composer.pendingRefs ?? EMPTY_REFS;
  const renderContextStrip = (stream: { refs: SessionRefView[] }) => (
    <DockContextStrip
      t={t}
      refs={sessionId ? stream.refs : pendingRefs}
      onRemoveRef={(ref) => { void removeRef(ref); }}
      formatDate={i18n.formatDate}
    />
  );

  const renderMention = (stream: { scope: ConversationScope | null }) => ({
    scope: options.wide ? (stream.scope ?? shown.scope) : shown.scope,
    onSelect: (candidate: Parameters<typeof candidateToRefInput>[0]) => {
      void addRef(candidateToRefInput(candidate), candidate.label);
    },
  });

  const chatView = useChatView({
    i18n,
    page: shown.page,
    target: {
      sessionId,
      scope: shown.scope,
      resourceId: shown.resourceId,
      revisionId: shown.resourceRevisionId ?? (liveReader && liveReader.resourceId === shown.resourceId ? liveReader.revisionId : undefined),
      workId: shown.workId,
      title,
    },
    composer,
    getDraft,
    draftKey: effectiveDraftKey,
    patchComposer: patch,
    updateComposer: update,
    sendAgent,
    running,
    version: s.shelfKey,
    bump: s.bump,
    setError: s.setError,
    setNotice: s.setNotice,
    workTitle: title,
    author: shown.author ?? null,
    prepareImage: (live) => prepareImage(live),
    contextId: shown.contextId,
    onTitle: setLiveTitle,
    formatDate: i18n.formatDate,
    dictation: s.voiceOn ? s.dictation ?? null : null,
    noModel,
    modelPicker,
    thinking,
    contextStrip: renderContextStrip,
    context: watchingContext,
    mention: renderMention,
    onSettings: () => s.open.settings("models"),
    disabledTools,
    onStop: () => void stop(),
    onRetry: (runId) => void retry(runId),
    onRegenerate: (runId) => void regenerate(runId),
    onContinue: (runId) => void continueRun(runId),
    onEditUser: (runId, text) => editUser(runId, text),
    onPickFile: window.manga?.pick ? () => void pickFile() : undefined,
    onDropFiles: (files) => void dropFiles(files),
    online: s.facets.has("metadata"),
    semantic,
    webpage,
    webSearch,
    readAloud: readAloudOn,
    streamingTts,
    onAttach: (what) => void attachImage(what),
    onJumpNote: (note) => { if (note.resourceId && note.locator) void s.open.anchor({ resourceId: note.resourceId, resourceRevisionId: note.resourceRevisionId ?? undefined, locator: note.locator } as never); },
    onJumpVoice: (voice, source) => {
      const where = source ?? voice.sources[0];
      const resourceId = where?.resourceId ?? voice.resourceId;
      if (resourceId && where?.locator) void s.open.anchor({ resourceId, resourceRevisionId: undefined, locator: where.locator } as never);
      else s.reviewRecording({ sessionId: voice.id });
    },
    onOpenRecording: (voice) => s.reviewRecording({ sessionId: voice.id }),
    empty: emptyState,
    wide: options.wide,
    header: renderHeader,
  });

  streamOpsRef.current = {
    refs: chatView.chat.stream.refs,
    setRefs: chatView.chat.stream.setRefs,
    reload: chatView.chat.stream.reload,
  };
  const currentRefs = sessionId ? chatView.chat.stream.refs : pendingRefs;

  const askWithTag = useCallback((tag: QuoteTag) => {
    quoteTags.put(tag);
  }, []);

  return {
    pane: chatView.pane,
    running,
    stop: () => void stop(),
    sessionId,
    streamScope: chatView.chat.stream.scope,
    refs: currentRefs,
    citeRef: addRef,
    unciteRef: removeRef,
    askWithTag,
    reloadStream: chatView.chat.stream.reload,
    selectSession: selectSessionInDock,
    startNew: startNewInDock,
  };
}

/** Whether at least one usable text model is available (fixes #92 when a provider plugin is disabled). */
export function hasAvailableTextModel(connections: Array<Record<string, unknown>>): boolean {
  return connections.some((item) => item.purpose === "text" && (item.account as { available?: boolean } | null | undefined)?.available !== false);
}

/** Whether answers and novels can be read aloud (计划 4.7): a speech connection whose plugin is on. */
export function speechAvailable(connections: Array<Record<string, unknown>>): boolean {
  return connections.some((item) => item.purpose === "speech" && (item.account as { available?: boolean } | null | undefined)?.available !== false);
}

/**
 * Whether "联网搜索" can be offered (计划 4.4): the active conversation model searches by itself (a DeepSeek model whose profile says so), or a web search
 * service from a provider is configured and its plugin is on.
 */
export function webSearchAvailable(connections: Array<Record<string, unknown>>, activeConnection?: Record<string, unknown> | null): boolean {
  const usable = (item: Record<string, unknown>) => { const account = item.account as { available?: boolean } | null | undefined; return !account || account.available !== false; };
  const text = activeConnection !== undefined
    ? (activeConnection && usable(activeConnection) ? activeConnection : undefined)
    : connections.find((item) => item.purpose === "text" && usable(item));
  const profile = (text?.profile ?? {}) as { capabilities?: string[]; dialect?: string };
  let deepseekHost = false;
  try { deepseekHost = new URL(String(text?.baseUrl ?? "")).hostname === "api.deepseek.com"; } catch { /* not an address */ }
  const modelKey = String(text?.providerModel ?? text?.modelId ?? "").toLowerCase();
  const isV4Pro = modelKey === "deepseek-v4-pro";
  if (text && !isV4Pro && profile.capabilities?.includes("web_search") && (profile.dialect === "deepseek" || deepseekHost)) return true;
  return connections.some((item) => item.purpose === "search" && usable(item));
}
