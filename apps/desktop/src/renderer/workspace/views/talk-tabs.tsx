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
  label: string;
  refs: readonly SessionRefView[];
  citeRef: (input: SessionRefInput, label: string) => Promise<boolean>;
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

/** The name of a conversation, read again when the conversations may have changed (a rename, a new message). */
function useSessionTitle(contextId: string | null, sessionId: string, version: number): string {
  const [title, setTitle] = useState("");
  useEffect(() => {
    let live = true;
    void attempt<unknown>("workspace.sessions", { contextId }).then((result) => {
      if (!live || !result.ok) return;
      const row = asArray<{ sessionId: string; title: string }>(result.value).find((item) => item.sessionId === sessionId);
      if (row) setTitle(row.title);
    });
    return () => { live = false; };
  }, [contextId, sessionId, version]);
  return title;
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
  const title = useSessionTitle(env.contextId, sessionId, s.conversationVersion);
  useEffect(() => { if (title) env.controller.retitle(env.tabId, title); }, [title, env.controller, env.tabId]);
  const agent = useAgent(sessionId ? sessionSurface(sessionId, env.contextId, title || undefined) : null, { wide: true });

  const resolvedScope: ConversationScope = agent.streamScope ?? (env.contextId ? { kind: "project", id: env.contextId } : { kind: "global" });
  const scopeSig = resolvedScope.kind === "global" ? "global" : `${resolvedScope.kind}:${resolvedScope.id}`;
  useEffect(() => {
    if (!sessionId) return;
    activeConvMap.set(sessionId, {
      sessionId,
      scope: resolvedScope,
      label: title,
      refs: agent.refs,
      citeRef: agent.citeRef,
    });
    notifyConvBridge();
    return () => {
      if (activeConvMap.get(sessionId)?.citeRef === agent.citeRef) {
        activeConvMap.delete(sessionId);
        notifyConvBridge();
      }
    };
  }, [sessionId, scopeSig, title, agent.refs, agent.citeRef]);

  // An Agent task that is running shows on the tab's title (A-95).
  useEffect(() => {
    tabMarks.set(env.tabId, "running", agent.running);
    return () => tabMarks.set(env.tabId, "running", false);
  }, [agent.running, env.tabId]);
  if (!sessionId) return null;
  return <div className="page-host chat-page" data-testid="page-agent" data-session={sessionId}>{agent.pane}</div>;
}
