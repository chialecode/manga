import { useEffect, useState, useSyncExternalStore } from "react";
import type { ConversationScope, SessionRefInput, SessionRefView } from "@manga/contracts";
import { sessionSurface } from "../../agent-surface.ts";
import { asArray, attempt } from "../../lib/api.ts";
import { str } from "../model.ts";
import { useAgent } from "../agent.tsx";
import { tabMarks } from "../marks.ts";
import { useServices } from "../services.tsx";
import { useTabEnv } from "../tab-env.tsx";

export type ActiveConversationTabBridge = {
  sessionId: string;
  scope: ConversationScope;
  /** Entity name for the right dock's scope header (work/file title; null for project/global so projectName/default is used). */
  label: string | null;
  refs: readonly SessionRefView[];
  citeRef: (input: SessionRefInput, label: string) => Promise<boolean>;
  unciteRef: (ref: Pick<SessionRefView, "kind" | "targetId">) => Promise<boolean>;
};

const activeConvMap = new Map<string, ActiveConversationTabBridge>();
const convListeners = new Set<() => void>();
let convSnapshotVersion = 0;

function notifyConvBridge() {
  convSnapshotVersion += 1;
  for (const listener of [...convListeners]) listener();
}

/** Reads the live metadata and `citeRef` handler of a mounted full-screen conversation tab so the right dock can cite into it. */
export function useConversationTabBridge(sessionId: string | null): ActiveConversationTabBridge | null {
  useSyncExternalStore(
    (listener) => {
      convListeners.add(listener);
      return () => { convListeners.delete(listener); };
    },
    () => convSnapshotVersion,
    () => convSnapshotVersion,
  );
  return sessionId ? (activeConvMap.get(sessionId) ?? null) : null;
}

type SessionRowMeta = {
  title: string;
  scope: ConversationScope | null;
};

function scopeFromSessionRow(row: { kind?: string; targetId?: string | null; contextId?: string | null }): ConversationScope | null {
  if (row.kind === "project" && (row.contextId || row.targetId)) return { kind: "project", id: String(row.contextId ?? row.targetId) };
  if (row.kind === "work" && row.targetId) return { kind: "work", id: String(row.targetId) };
  if (row.kind === "resource" && row.targetId) return { kind: "resource", id: String(row.targetId) };
  if (row.kind === "shared") return { kind: "global" };
  return null;
}

/** The name and scope of a conversation, read again when the conversations may have changed (a rename, a new message). */
function useSessionMeta(contextId: string | null, sessionId: string, version: number): SessionRowMeta {
  const [meta, setMeta] = useState<SessionRowMeta>({ title: "", scope: null });
  useEffect(() => {
    let live = true;
    void attempt<unknown>("workspace.sessions", { contextId }).then((result) => {
      if (!live || !result.ok) return;
      const row = asArray<{ sessionId: string; title: string; kind?: string; targetId?: string | null; contextId?: string | null }>(result.value).find((item) => item.sessionId === sessionId);
      if (row) setMeta({ title: row.title, scope: scopeFromSessionRow(row) });
    });
    return () => { live = false; };
  }, [contextId, sessionId, version]);
  return meta;
}

/** Resolves the human-readable entity name (work title or file title) for a full-screen conversation tab's right dock header. */
function useScopeEntityLabel(scope: ConversationScope): string | null {
  const scopeKind = scope.kind;
  const scopeId = scope.kind === "global" ? "" : scope.id;
  const [entityLabel, setEntityLabel] = useState<string | null>(null);
  useEffect(() => {
    if (scopeKind !== "work" && scopeKind !== "resource") {
      setEntityLabel(null);
      return;
    }
    let live = true;
    setEntityLabel(null);
    if (scopeKind === "work") {
      void attempt<{ title?: string }>("works.get", { workId: scopeId }).then((res) => {
        if (live && res.ok && res.value.title) setEntityLabel(res.value.title);
      });
    } else {
      void attempt<{ title?: string }>("library.getResource", { resourceId: scopeId }).then((res) => {
        if (live && res.ok && res.value.title) setEntityLabel(res.value.title);
      });
    }
    return () => { live = false; };
  }, [scopeKind, scopeId]);
  return entityLabel;
}

/**
 * A conversation as a tab (AGENT-06): full width for reading a long exchange.
 * The right dock stays open beside it showing asset tabs (`笔记` / `录音` / `截图`) so the user can browse and cite
 * assets directly into this conversation without duplicating the chat view.
 */
export function ConversationTab() {
  const env = useTabEnv();
  const s = useServices();
  const sessionId = str(env.model?.target.sessionId);
  const meta = useSessionMeta(env.contextId, sessionId, s.conversationVersion);
  const title = meta.title;
  useEffect(() => { if (title) env.controller.retitle(env.tabId, title); }, [title, env.controller, env.tabId]);
  const agent = useAgent(sessionId ? sessionSurface(sessionId, env.contextId, title || undefined, meta.scope ?? undefined) : null, { wide: true });

  const resolvedScope: ConversationScope = agent.streamScope ?? meta.scope ?? (env.contextId ? { kind: "project", id: env.contextId } : { kind: "global" });
  const scopeEntityLabel = useScopeEntityLabel(resolvedScope);
  const scopeSig = resolvedScope.kind === "global" ? "global" : `${resolvedScope.kind}:${resolvedScope.id}`;
  useEffect(() => {
    if (!sessionId) return;
    activeConvMap.set(sessionId, {
      sessionId,
      scope: resolvedScope,
      label: scopeEntityLabel,
      refs: agent.refs,
      citeRef: agent.citeRef,
      unciteRef: agent.unciteRef,
    });
    notifyConvBridge();
    return () => {
      if (activeConvMap.get(sessionId)?.citeRef === agent.citeRef) {
        activeConvMap.delete(sessionId);
        notifyConvBridge();
      }
    };
  }, [sessionId, scopeSig, scopeEntityLabel, agent.refs, agent.citeRef, agent.unciteRef]);

  // An Agent task that is running shows on the tab's title (A-95).
  useEffect(() => {
    tabMarks.set(env.tabId, "running", agent.running);
    return () => tabMarks.set(env.tabId, "running", false);
  }, [agent.running, env.tabId]);
  if (!sessionId) return null;
  return <div className="page-host chat-page" data-testid="page-agent" data-session={sessionId}>{agent.pane}</div>;
}
