import { useSyncExternalStore, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { chordLabel, chordOf } from "@manga/contracts/keys";
import { moveRailView, railOrder, type DockTab, type RailView, type RoughcutDockTab, type SessionRefInput } from "@manga/contracts";
import type { MessageKey } from "@manga/i18n";
import type { ShellPreference } from "@manga/contracts/reading";
import { MAIN_FLOOR } from "../../../../packages/app-core/src/domain/shell-layout.ts";
import { EdgeHandle } from "./components/capture/edge-handle.tsx";
import { AddToRoughcut } from "./components/add-to-roughcut.tsx";
import { QuickNoteModal, type FrozenQuickNoteItem } from "./components/capture/quick-note-modal.tsx";
import { Modal } from "./components/modal.tsx";
import { Toasts } from "./components/toast.tsx";
import { TitleActions } from "./components/title-actions.tsx";
import { DockPanel, scopeHeadingText } from "./dock/dock-panel.tsx";
import { DebugPanel, loadDebugView, saveDebugView, useNoticeLog, type DebugView } from "./pages/debug-panel.tsx";
import { DictationCapsule } from "./voice/dictation-capsule.tsx";
import { DictationPill } from "./voice/dictation-pill.tsx";
import { asArray, attempt, watchDeveloperMode, isContextDebugEnabled } from "./lib/api.ts";
import { CaptureActionsProvider, captureBridge, quickNoteSession, useFocusedScreenshot, type CaptureActions, type OpenQuickNoteRequest } from "./lib/capture-bridge.ts";
import { anchorFromContext } from "./lib/chat-model.ts";
import { FullscreenPortal } from "./lib/fullscreen-portal.tsx";
import { isElementLike, PopoutWindow } from "./lib/popout.tsx";
import { isTypingTarget } from "./lib/ime.ts";
import { createPatchQueue, type PatchQueue } from "./lib/patch-queue.ts";
import { useKeyTable } from "./lib/key-table.tsx";
import { quoteTags, type QuoteTag } from "./lib/quote-tags.ts";
import { readerContext, useReaderContext, type ReaderContext } from "./lib/reader-context.ts";
import { railViewsFor } from "./lib/shell-model.ts";
import { useVideoFacts } from "./lib/video-facts.ts";
import { useQuickCapture } from "./hooks/use-quick-capture.ts";
import { WindowFullscreenProvider, useWindowFullscreenKeys, type WindowFullscreen } from "./readers/window-fullscreen.tsx";
import { isHideable } from "./rail.tsx";
import { SettingsNav } from "./pages/settings/settings-nav.tsx";
import { SettingsPane } from "./pages/settings/settings-pane.tsx";
import { hiddenSettingsPages } from "./pages/settings/settings-view.tsx";
import { SearchBox } from "./search-box.tsx";
import { ShellFrame, type ShellControl, type ShellLabels, type ShellRail, type SidebarContent } from "./shell.tsx";
import { useShellState } from "./shell-state.ts";
import { useRail } from "./sidebar-data.ts";
import { Sidebar, VIEW_LABEL } from "./sidebar.tsx";
import { contextSurface, dockScopeOfTab, surfaceOfTab } from "./agent-surface.ts";
import { useWorkspace, useWorkspaceValue } from "./workspace/context.tsx";
import { DraftsContext, useDraft } from "./workspace/drafts.ts";
import { WorkspaceHosts } from "./workspace/host.tsx";
import { MIN_COLUMN_WIDTH } from "./workspace/layout.ts";
import { useServices } from "./workspace/services.tsx";
import { useAgent } from "./workspace/agent.tsx";
import { tabMarks } from "./workspace/marks.ts";
import { str } from "./workspace/model.ts";
import { useConversationTabBridge } from "./workspace/views/talk-tabs.tsx";
import { captureBus } from "./voice/capture-bus.ts";

export type Notice = { text: string; n: number; action?: { label: string; onClick: () => void } };

type Side = "sidebar" | "dock";
type ShellPatch = { kind: "side"; side: Side; patch: { visible?: boolean; width?: number; tab?: DockTab; roughcutTab?: RoughcutDockTab } };

const COLUMN_ACTIONS = ["global.column1", "global.column2", "global.column3", "global.column4"] as const;

function focusableComposer(container: Element): (Element & { focus(): void }) | null {
  const target = container.querySelector('[data-testid="agent-composer"]');
  if (!isElementLike(target) || !("focus" in target) || typeof target.focus !== "function") return null;
  return target as Element & { focus(): void };
}

/**
 * Mounts inside `PopoutWindow` once its portal host exists, focusing `agent-composer` for each monotonic
 * focus request without polling timers. If the composer mounts later, a scoped observer focuses it on arrival
 * and disconnects on completion or unmount.
 */
function ChatPopoutBody(props: { focusRequest: number; children: ReactNode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const handledRef = useRef(0);

  useEffect(() => {
    const request = props.focusRequest;
    if (request <= 0 || handledRef.current === request) return;
    const container = containerRef.current;
    if (!container) return;
    const tryFocus = () => {
      const input = focusableComposer(container);
      if (!input) return false;
      handledRef.current = request;
      input.focus();
      return true;
    };
    if (tryFocus()) return;
    if (typeof MutationObserver !== "function") return;
    const observer = new MutationObserver(() => {
      if (tryFocus()) observer.disconnect();
    });
    observer.observe(container, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [props.focusRequest]);

  return <div ref={containerRef} className="chat-popout">{props.children}</div>;
}

/**
 * What is on screen (A-94, A-136): the frame, the icon rail, the sidebar, the tabbed main area with the docks of the contexts kept alive, and the dock
 * that follows the tab in front. It reads the services every tab shares and the workspace controller; it holds no page state of its own beyond the
 * window's (full screen, the debug panel).
 */
export function Workbench(props: {
  notice?: Notice;
  error?: string;
  restartRequired: boolean;
  onCloseNotice: () => void;
  onCloseError: () => void;
  shotsDialog: ReactNode;
}) {
  const s = useServices();
  const { t } = s;
  const controller = useWorkspace();
  const keyTable = useKeyTable();
  const focused = useWorkspaceValue((c) => c.focusedTab());
  const columns = useWorkspaceValue((c) => c.columns());
  const context = s.currentContext;
  const [viewport, setViewport] = useState({ width: window.innerWidth || 1280, height: window.innerHeight || 840 });
  const chrome = useRef<ShellControl | null>(null);
  const { state: shellStore, snapshot } = useShellState();
  const { rail, change: changeRail } = useRail();
  const settingsOn = snapshot.settings.on;

  useLayoutEffect(() => {
    captureBridge.focus(focused?.id ?? null);
  }, [focused?.id]);

  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth || 1280, height: window.innerHeight || 840 });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // A recording that listens to a tab shows on that tab's title (A-95).
  useEffect(() => {
    let marked: string | null = null;
    return captureBus.onBinding((owner) => {
      if (marked) tabMarks.set(marked, "recording", false);
      marked = owner ? owner : null;
      if (marked) tabMarks.set(marked, "recording", true);
    });
  }, []);

  // ---- window full screen (A-78): it belongs to the reader in front and ends when the person leaves it --------------------------------
  const [windowFullscreen, setWindowFullscreen] = useState(false);
  const readerFront = focused?.kind === "reader" && !settingsOn;
  const immersive = windowFullscreen && readerFront;
  useEffect(() => { if (!readerFront) setWindowFullscreen(false); }, [readerFront]);
  const toggleWindowFullscreen = useCallback(() => setWindowFullscreen((on) => !on), []);
  const exitWindowFullscreen = useCallback(() => setWindowFullscreen(false), []);
  useWindowFullscreenKeys({ enabled: readerFront, active: immersive, toggleKeys: keyTable["global.windowFullscreen"] ?? [], toggle: toggleWindowFullscreen, exit: exitWindowFullscreen });
  const windowFullscreenState = useMemo<WindowFullscreen>(() => ({ active: immersive, toggle: toggleWindowFullscreen, exit: exitWindowFullscreen }), [immersive, toggleWindowFullscreen, exitWindowFullscreen]);

  // ---- the sidebar, dock, and quick-note popup position: shown at once, then saved in order -------------------------------------------
  const [pref, setPref] = useState<ShellPreference>(s.shell);
  const sRef = useRef(s);
  sRef.current = s;
  const sideQueueRef = useRef<PatchQueue<ShellPreference, ShellPatch> | null>(null);
  if (!sideQueueRef.current) {
    sideQueueRef.current = createPatchQueue<ShellPreference, ShellPatch>({
      initial: s.shell,
      apply: (state, item) => ({ ...state, [item.side]: { ...state[item.side], ...item.patch } }),
      send: async (item) => {
        const saved = await attempt("settings.setShell", { [item.side]: item.patch });
        return saved.ok ? { ok: true } : { ok: false, error: saved.error.message };
      },
      onState: setPref,
      onError: (message) => { if (message) sRef.current.setError(message); },
    });
  }
  const shellRef = useRef(s.shell);
  shellRef.current = s.shell;
  const sideSyncRef = useRef(0);
  const skippedHydrateRef = useRef(false);
  const [sideSyncDone, setSideSyncDone] = useState(0);
  const shellKey = JSON.stringify(s.shell);
  useEffect(() => {
    if (sideSyncRef.current === 0) {
      skippedHydrateRef.current = false;
      sideQueueRef.current?.hydrate(shellRef.current);
    } else {
      skippedHydrateRef.current = true;
    }
  }, [shellKey, sideSyncDone]);
  const changeSide = useCallback((side: Side, patch: { visible?: boolean; width?: number; tab?: DockTab; roughcutTab?: RoughcutDockTab }) => {
    const queue = sideQueueRef.current!;
    sideSyncRef.current += 1;
    void queue.enqueue({ kind: "side", side, patch })
      .then(async () => {
        if (!queue.hasPending()) await sRef.current.refresh();
      })
      .finally(() => {
        sideSyncRef.current = Math.max(0, sideSyncRef.current - 1);
        if (sideSyncRef.current === 0 && skippedHydrateRef.current) {
          skippedHydrateRef.current = false;
          setSideSyncDone((n) => n + 1);
        }
      });
  }, []);
  const rawDockTab = pref.dock.tab;
  const dockTab: DockTab = rawDockTab === "conversation" ? "chat" : (rawDockTab ?? "all");
  const setDockTab = useCallback((tab: DockTab) => {
    changeSide("dock", { tab });
  }, [changeSide]);
  const roughcutTab: RoughcutDockTab = pref.dock.roughcutTab ?? "clip";
  const setRoughcutTab = useCallback((tab: RoughcutDockTab) => {
    changeSide("dock", { roughcutTab: tab });
  }, [changeSide]);

  // Project display names for the right dock's scope header (`项目《…》`).
  const [projectNames, setProjectNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!context) return;
    let live = true;
    void attempt<{ contexts?: Array<{ contextId: string | null; name: string }> }>("workspace.contexts", {}).then((res) => {
      if (!live || !res.ok) return;
      const map: Record<string, string> = {};
      for (const row of asArray<{ contextId: string | null; name: string }>(res.value.contexts)) {
        if (row.contextId) map[row.contextId] = row.name;
      }
      setProjectNames(map);
    });
    return () => { live = false; };
  }, [context, s.projectsVersion]);

  // ---- the right dock (对话 / 全部): follows the focused tab's scope (including the 全部 content beside a full-screen conversation tab) ----
  const reading = useReaderContext();
  const readingResourceId = reading?.resourceId;
  const readingRevisionId = reading?.revisionId;
  const readingTitle = reading?.title;
  const readingWorkId = reading?.workId ?? null;
  const readingFacts = useMemo(
    () => (readingResourceId && readingRevisionId
      ? { resourceId: readingResourceId, revisionId: readingRevisionId, title: readingTitle ?? "", workId: readingWorkId }
      : null),
    [readingResourceId, readingRevisionId, readingTitle, readingWorkId],
  );
  const projectName = context ? projectNames[context] : undefined;
  const surface = useMemo(
    () => surfaceOfTab(focused, context, { reading: readingFacts, ...(projectName ? { projectName } : {}) }),
    [focused, context, readingFacts, projectName],
  );
  const focusedConvSessionId = focused?.kind === "conversation" ? (str(focused.target.sessionId) || null) : null;
  const convBridge = useConversationTabBridge(focusedConvSessionId);
  const dockScope = useMemo(
    () => dockScopeOfTab(
      focused,
      context,
      { reading: readingFacts, ...(projectName ? { projectName } : {}) },
      convBridge ? { scope: convBridge.scope, label: convBridge.label } : undefined,
    ),
    [focused, context, readingFacts, projectName, convBridge],
  );

  const [recordsVersion, setRecordsVersion] = useState(0);
  const [roughcutVersion, setRoughcutVersion] = useState(0);
  const bumpRecords = useCallback(() => setRecordsVersion((v) => v + 1), []);
  const bumpRoughcut = useCallback(() => setRoughcutVersion((v) => v + 1), []);

  useEffect(() => {
    return window.manga?.onNotice?.((notice) => {
      if (notice.topic === "clip.changed") {
        setRecordsVersion((v) => v + 1);
        setRoughcutVersion((v) => v + 1);
      } else if (notice.topic === "roughcut.changed") {
        setRoughcutVersion((v) => v + 1);
      }
    });
  }, []);
  const draftsStore = useContext(DraftsContext);
  const quickCapture = useQuickCapture({
    i18n: s.i18n,
    target: dockScope ? {
      scope: dockScope.scope,
      contextId: dockScope.contextId,
      resourceId: dockScope.resourceId,
      revisionId: dockScope.resourceRevisionId,
      workId: dockScope.workId,
      title: dockScope.label,
    } : null,
    bump: s.bump,
    onRecordsChanged: bumpRecords,
    onVoiceDeleted: (sessionId) => draftsStore.pruneRecording(sessionId),
    setError: s.setError,
    setNotice: s.setNotice,
  });

  const agent = useAgent(surface);
  useEffect(() => {
    tabMarks.set("__dock__", "running", agent.running);
    return () => tabMarks.set("__dock__", "running", false);
  }, [agent.running]);
  const hasDock = dockScope !== null;
  const shown = surface ?? contextSurface(context);
  const { composer } = useDraft(shown.draftKey);
  const focusedShot = useFocusedScreenshot();
  // 对话 in a tool window of its own (A-149): the dock's `对话` then says where it went and can take it back.
  const [chatOut, setChatOut] = useState(false);
  // 对话 hidden here (its conversation is the tab in front, or nothing has one) ends its window: coming back does not bring it up
  // again over the picture and take the keys from the player.
  const chatGone = !dockScope || dockScope.chatHidden;
  useEffect(() => { if (chatGone) setChatOut(false); }, [chatGone]);
  const chatOutFocusNext = useRef(0);
  const [chatOutFocusRequest, setChatOutFocusRequest] = useState(0);
  const openChatOut = useCallback(() => {
    chatOutFocusNext.current += 1;
    setChatOut(true);
    setChatOutFocusRequest(chatOutFocusNext.current);
  }, []);

  // ---- Centered Quick-Note Modal & Plan D capture triggers (decoupled from useAgent so they work from ANY dock tab) ----
  const quickNoteTargetKey = dockScope?.resourceId ?? dockScope?.workId ?? dockScope?.draftKey ?? shown.draftKey;
  const quickNoteDrafts = useRef(new Map<string, string>());
  const [quickNote, setQuickNote] = useState<{ open: boolean; nonce: number; targetKey: string | null; items: readonly FrozenQuickNoteItem[] }>({ open: false, nonce: 0, targetKey: null, items: [] });

  const closeQuickNote = useCallback(() => {
    setQuickNote((current) => (current.open ? { ...current, open: false, targetKey: null } : current));
    quickNoteSession.set(false, null);
  }, []);

  useEffect(() => () => { quickNoteSession.set(false, null); }, []);
  useEffect(() => {
    if (!quickNote.open) return;
    if (settingsOn || !quickCapture.noteable || (quickNote.targetKey !== null && quickNote.targetKey !== quickNoteTargetKey)) {
      closeQuickNote();
    }
  }, [quickNote.open, quickNote.targetKey, quickNoteTargetKey, settingsOn, quickCapture.noteable, closeQuickNote]);

  const openQuickNoteRef = useRef({ dockScope, quickNoteTargetKey, quickCapture, t, settingsOn });
  openQuickNoteRef.current = { dockScope, quickNoteTargetKey, quickCapture, t, settingsOn };

  const openQuickNote = useCallback((request?: OpenQuickNoteRequest) => {
    const cur = openQuickNoteRef.current;
    if (cur.settingsOn || !cur.quickCapture.noteable) return;
    const activeResId = cur.dockScope?.resourceId ?? null;
    const frozen: FrozenQuickNoteItem[] = [];
    if (request?.tag) {
      frozen.push({
        id: request.tag.id,
        kind: request.tag.kind,
        label: request.tag.label,
        title: request.tag.kind === "selection" ? request.tag.quote : request.tag.label,
        tag: request.tag,
      });
    } else if (request?.anchor) {
      frozen.push({
        id: "position",
        kind: "position",
        label: request.anchorLabel ?? cur.t("quickNote.anchor"),
        anchor: request.anchor,
      });
    } else {
      const pendingTag = activeResId ? captureBridge.getPendingTag(activeResId) : null;
      const resourceTags = activeResId ? quoteTags.all().filter((tag) => tag.resourceId === activeResId) : [];
      if (pendingTag) {
        frozen.push({
          id: pendingTag.id,
          kind: pendingTag.kind,
          label: pendingTag.label,
          title: pendingTag.kind === "selection" ? pendingTag.quote : pendingTag.label,
          tag: pendingTag,
        });
      } else if (resourceTags.length > 0) {
        for (const tag of resourceTags) {
          frozen.push({
            id: tag.id,
            kind: tag.kind,
            label: tag.label,
            title: tag.kind === "selection" ? tag.quote : tag.label,
            tag,
          });
        }
      } else {
        const live = readerContext.get();
        if (live && live.resourceId === activeResId) {
          const exactLive: ReaderContext = live.kind === "video"
            ? { ...live, positionMs: captureBridge.getExactVideoMs(live.resourceId) ?? live.positionMs }
            : live;
          const anchor = anchorFromContext(exactLive, cur.t);
          frozen.push({
            id: `position:${exactLive.resourceId}`,
            kind: "position",
            label: anchor.quoteText ?? cur.t("quickNote.anchor"),
            anchor,
          });
        }
      }
    }
    setQuickNote((current) => ({ open: true, nonce: current.nonce + 1, targetKey: cur.quickNoteTargetKey, items: frozen }));
    quickNoteSession.set(true, activeResId);
  }, []);

  const focusDockInput = useCallback((testId: "agent-composer" | "dock-note-input") => {
    requestAnimationFrame(() => {
      document.querySelector<HTMLTextAreaElement>(`[data-testid="shell-dock"] [data-testid="${testId}"]`)?.focus();
    });
  }, []);

  const dockModeRef = useRef(dockScope?.dockMode);
  dockModeRef.current = dockScope?.dockMode;
  const selectChatTab = useCallback(() => {
    if (dockModeRef.current === "roughcut") setRoughcutTab("chat");
    else setDockTab("chat");
  }, [setDockTab, setRoughcutTab]);

  // "问 Agent" with what was picked. In either full screen the right dock does not come over the picture (A-149): the
  // conversation opens in its own window, and the picture stays as it was.
  const askAgentWithTag = useCallback((tag: QuoteTag) => {
    agent.askWithTag(tag);
    if (immersive || document.fullscreenElement || chatOut) {
      openChatOut();
      return;
    }
    selectChatTab();
    chrome.current?.ensureDockVisible();
    focusDockInput("agent-composer");
  }, [agent, selectChatTab, focusDockInput, immersive, chatOut, openChatOut]);

  const saveQuickNote = useCallback(async (text: string, items: readonly FrozenQuickNoteItem[], tags?: readonly string[]): Promise<boolean> => {
    const frozenTags = items.map((item) => item.tag).filter((tag): tag is QuoteTag => tag !== undefined);
    const frozenPosition = items.find((item) => item.anchor)?.anchor ?? null;
    return quickCapture.sendNote(text, {
      frozenTags,
      frozenAnchor: frozenTags.length > 0 ? undefined : frozenPosition,
      ...(tags?.length ? { tags } : {}),
    });
  }, [quickCapture]);

  const citeToChat = useCallback((input: SessionRefInput, label: string) => {
    const targetCite = dockScope?.chatHidden && convBridge ? convBridge.citeRef : agent.citeRef;
    void targetCite(input, label).then((ok) => {
      if (!ok) return;
      if (dockScope?.chatHidden) {
        s.setNotice(t("dock.citedNotice", { label }));
      } else {
        s.setNotice(t("dock.citedNotice", { label }), {
          label: t("dock.citedGoChat"),
          onClick: () => {
            selectChatTab();
            focusDockInput("agent-composer");
          },
        });
      }
    });
  }, [dockScope?.chatHidden, convBridge, agent.citeRef, s, t, selectChatTab, focusDockInput]);

  const unciteFromChat = useCallback((input: SessionRefInput, label: string) => {
    const targetUncite = dockScope?.chatHidden && convBridge ? convBridge.unciteRef : agent.unciteRef;
    void targetUncite({ kind: input.kind, targetId: input.targetId }).then((ok) => {
      if (ok) s.setNotice(t("dock.uncitedNotice", { label }));
    });
  }, [dockScope?.chatHidden, convBridge, agent.unciteRef, s, t]);

  // A conversation row of the dock's `全部` list: continues it in the dock's `对话` tab without touching the main panel,
  // or, beside a full-screen conversation (where the dock has no `对话` tab), switches the main area to it.
  const openDockConversation = useCallback((sessionId: string, title: string) => {
    if (dockScope?.chatHidden) {
      if (sessionId !== dockScope.activeConversationSessionId) void s.open.conversation(sessionId, { contextId: dockScope.contextId, title });
      return;
    }
    if (sessionId !== agent.sessionId) void agent.selectSession(sessionId);
    selectChatTab();
    focusDockInput("agent-composer");
  }, [dockScope?.chatHidden, dockScope?.activeConversationSessionId, dockScope?.contextId, agent, s, selectChatTab, focusDockInput]);

  // What the home asked the dock to show at the place it opened (A-148): the conversation, which its place already takes as the current one, in `对话`;
  // the note, as its card in `笔记`. Each ask is shown once; one made before this workbench was drawn is not.
  const dockAsk = snapshot.dock;
  const shownDockAsk = useRef(dockAsk.n);
  const [noteAsk, setNoteAsk] = useState<{ id: string; nonce: number } | null>(null);
  const clipAskSeq = useRef(0);
  const [clipAsk, setClipAsk] = useState<{ id: string; nonce: number } | null>(null);
  useEffect(() => {
    if (dockAsk.n === shownDockAsk.current || !dockAsk.ask) return;
    shownDockAsk.current = dockAsk.n;
    const ask = dockAsk.ask;
    if (ask.kind === "conversation") {
      selectChatTab();
      chrome.current?.ensureDockVisible();
      focusDockInput("agent-composer");
      return;
    }
    setNoteAsk({ id: ask.objectId, nonce: dockAsk.n });
    chrome.current?.ensureDockVisible();
  }, [dockAsk, selectChatTab, focusDockInput]);

  // Focus right dock `片段` tab when requested (e.g. from the "存为片段" toast action in VideoPlayer).
  useEffect(() => {
    const onFocusClip = (event: Event) => {
      const detail = (event as CustomEvent<{ clipId?: string }>).detail;
      if (dockModeRef.current === "roughcut") setRoughcutTab("clip");
      else setDockTab("clip");
      chrome.current?.ensureDockVisible();
      if (detail?.clipId) {
        setClipAsk({ id: detail.clipId, nonce: ++clipAskSeq.current });
      }
    };
    window.addEventListener("manga:dock-focus-clip", onFocusClip);
    return () => window.removeEventListener("manga:dock-focus-clip", onFocusClip);
  }, [setDockTab, setRoughcutTab]);

  const toggleRecording = useCallback(() => {
    if (!s.voiceOn) return;
    if (s.recorder.state.phase === "idle") s.recorder.toggle();
    else if (s.recorder.state.phase === "recording") void s.recorder.stop("user");
  }, [s.voiceOn, s.recorder]);

  const captureActions = useMemo<CaptureActions>(() => ({
    openQuickNote,
    askAgentWithTag,
    toggleRecording,
    recordingActive: s.voiceOn && s.recorder.state.phase !== "idle",
    voiceEnabled: s.voiceOn,
    recordingToggleKey: s.recorder.settings.toggleKey,
    notify: (message: string) => s.setNotice(message),
  }), [openQuickNote, askAgentWithTag, toggleRecording, s.voiceOn, s.recorder.state.phase, s.recorder.settings.toggleKey, s.setNotice]);

  // ---- the debug panel (A-48; non-release channels only, #124) -------------------------------------------------------------------------
  const contextDebugEnabled = useSyncExternalStore(watchDeveloperMode, () => isContextDebugEnabled(s.host));
  const debugKey = shown.sessionId ?? shown.draftKey;
  const debugKeyRef = useRef(debugKey);
  const [debugView, setDebugView] = useState<DebugView>(() => loadDebugView(debugKey));
  useEffect(() => {
    if (debugKeyRef.current === debugKey) return;
    debugKeyRef.current = debugKey;
    setDebugView(loadDebugView(debugKey));
  }, [debugKey]);
  const debugOpen = contextDebugEnabled && debugView.open;
  const changeDebugView = (next: DebugView) => { if (!contextDebugEnabled) return; setDebugView(next); saveDebugView(debugKeyRef.current, next); };
  const toggleDebug = () => { if (!contextDebugEnabled) return; changeDebugView({ ...debugView, open: !debugView.open }); };
  const noticeLog = useNoticeLog(60, contextDebugEnabled);
  const videoNow = useVideoFacts();

  // ---- keys: the actions of the one key table ---------------------------------------------------------------------------------------------
  const latest = useRef({ s, controller, keyTable, toggleDebug, contextDebugEnabled, openQuickNote, noteable: quickCapture.noteable });
  latest.current = { s, controller, keyTable, toggleDebug, contextDebugEnabled, openQuickNote, noteable: quickCapture.noteable };
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const { s: services, controller: workspace, keyTable: table } = latest.current;
      // Alt + ← / → walk the tab in front back and forward (in the settings: the pages that were visited).
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        if (document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        if (shellStore.getSnapshot().settings.on) { if (event.key === "ArrowLeft") shellStore.back(); else shellStore.forward(); return; }
        if (event.key === "ArrowLeft") workspace.back(); else workspace.forward();
        return;
      }
      const chord = chordOf(event);
      if (chord === null) return;
      const is = (action: string) => (table[action] ?? []).includes(chord);
      // Moving to another tab or column hands the keyboard to its content, so the keys of a reader reach the one in front.
      const toContent = () => requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="tab-panel"][data-focused="true"]')?.focus({ preventScroll: true }));
      const columnAt = COLUMN_ACTIONS.findIndex(is);
      // The search box is a dialog itself: its own key closes it, any other dialog keeps the keyboard.
      if (is("global.search")) {
        if (shellStore.getSnapshot().search.open) { event.preventDefault(); shellStore.closeSearch(); return; }
        if (document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        services.open.search();
        return;
      }
      const inSettings = shellStore.getSnapshot().settings.on;
      const handled = (run: () => void) => {
        // A dialog owns the keyboard while it is open; the keys of the window wait.
        if (document.querySelector('[role="dialog"]')) return true;
        event.preventDefault();
        run();
        return true;
      };
      // What acts on the tabs in front waits while the settings are on: nothing is shown for it to act on.
      if (inSettings && (is("global.closeTab") || is("global.reopenTab") || is("global.nextTab") || is("global.prevTab") || columnAt >= 0 || is("global.splitToggle"))) handled(() => undefined);
      else if (is("global.settings")) handled(() => services.open.settings());
      else if (is("global.newTab")) handled(() => services.open.newTab());
      else if (is("global.closeTab")) handled(() => services.open.closeTab());
      else if (is("global.reopenTab")) handled(() => services.open.reopenTab());
      else if (is("global.nextTab")) handled(() => { workspace.step(1); toContent(); });
      else if (is("global.prevTab")) handled(() => { workspace.step(-1); toContent(); });
      else if (columnAt >= 0) handled(() => { workspace.focusColumn(columnAt + 1); toContent(); });
      else if (is("global.splitToggle")) handled(() => workspace.toggleSplit());
      else if (is("global.newConversation") && services.facets.has("agent")) handled(() => { void services.open.newConversation(); });
      else if (is("global.newProject") && services.facets.has("projects")) handled(() => services.open.newProject());
      else if (!inSettings && is("global.quickNote") && !isTypingTarget(event.target) && latest.current.noteable) handled(() => latest.current.openQuickNote());
      else if (latest.current.contextDebugEnabled && is("global.debug")) { event.preventDefault(); latest.current.toggleDebug(); }
    };
    window.addEventListener("keydown", onKey);
    // The back and forward buttons of a mouse.
    const onMouse = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      if (shellStore.getSnapshot().settings.on) { if (event.button === 3) shellStore.back(); else shellStore.forward(); return; }
      if (event.button === 3) latest.current.controller.back(); else latest.current.controller.forward();
    };
    window.addEventListener("mouseup", onMouse);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("mouseup", onMouse); };
  }, [shellStore]);

  const mainFloor = Math.max(MAIN_FLOOR, (columns >= 4 ? 2 : columns) * MIN_COLUMN_WIDTH);

  // ---- the rail and the sidebar (A-99, A-101) ------------------------------------------------------------------------------------------
  // The person's order of the icons (A-108): the home first, then theirs; the ones of a module that is off are left out.
  const railViews = useMemo(() => {
    const available = new Set(railViewsFor(s.facets));
    return ["home" as RailView, ...railOrder(rail.order).filter((view) => available.has(view))].filter((view) => available.has(view));
  }, [s.facets, rail.order]);
  const currentView: RailView = railViews.includes(rail.view) ? rail.view : "home";
  // The main area shows the view of the rail (A-107): its own layout, the tab it had in front, and the dock follows that tab.
  useLayoutEffect(() => { controller.showView(currentView); }, [controller, currentView]);
  const railProps: ShellRail = {
    entries: railViews.map((view) => ({ view, label: t(VIEW_LABEL[view]) })),
    hidden: rail.hidden,
    current: currentView,
    settings: s.facets.has("settings") ? { active: settingsOn, onSelect: () => s.open.settings() } : null,
    labels: {
      more: t("rail.more"), moreEmpty: t("rail.moreEmpty"), hide: t("rail.hide"), pin: t("rail.pin"), pinOf: (name) => t("rail.pinOf", { name }), settings: t("nav.settings"),
      moveUp: t("rail.moveUp"), moveDown: t("rail.moveDown"), moved: (name, n) => t("rail.moved", { name, n }),
    },
    onMove: (view, visible, to) => changeRail({ order: moveRailView(rail.order, visible, view, to) }),
    // A view of the rail leaves the settings, and the workspace is as it was.
    onSelect: (view) => { controller.showView(view); if (view !== rail.view) changeRail({ view }); if (settingsOn) shellStore.leaveSettings(); },
    onHide: (view) => { if (isHideable(view)) changeRail({ hidden: [...new Set([...rail.hidden, view])] }); },
    onPin: (view) => changeRail({ hidden: rail.hidden.filter((item) => item !== view) }),
  };
  const hiddenPages = useMemo(() => hiddenSettingsPages(s.facets), [s.facets]);
  const settingsPage = snapshot.settings.page;
  const sidebar = useCallback<SidebarContent>((view, options) => (view === "settings"
    ? <SettingsNav key="settings" t={t} page={settingsPage} hidden={hiddenPages} variant={options.variant} onPage={(page) => shellStore.goTo(page)} {...(options.onDone ? { onDone: options.onDone } : {})} />
    : <Sidebar key={view} view={view} variant={options.variant} {...(options.onDone ? { onDone: options.onDone } : {})} />),
  [t, settingsPage, hiddenPages, shellStore]);

  const labels: ShellLabels = {
    exitImmersive: t("window.fullscreen.exit"),
    showSidebar: t("shell.showSidebar"),
    hideSidebar: t("shell.hideSidebar"),
    showDock: t("shell.showDock"),
    hideDock: t("shell.hideDock"),
    stop: t("shell.stop"),
    rail: t("shell.rail"),
    sidebar: t("shell.sidebar"),
    dock: t("shell.dock"),
    resizeSidebar: t("shell.resizeSidebar"),
    resizeDock: t("shell.resizeDock"),
    window: { group: t("window.controls"), minimize: t("window.minimize"), maximize: t("window.maximize"), restore: t("window.restore"), close: t("window.close") },
  };

  const live = reading as ReaderContext | null;
  const busyItemsLabel = (s.update.busyDialog ?? [])
    .map((reason) => t(`update.busy.item.${reason}` as MessageKey))
    .join("、");
  const debugPanel = debugOpen ? (
    <DebugPanel
      t={t}
      enabled={contextDebugEnabled}
      view={debugView}
      onView={changeDebugView}
      scope={{ sessionId: agent.sessionId, resourceId: shown.resourceId, workId: shown.workId, page: shown.page }}
      video={videoNow && shown.resourceId === videoNow.resourceId ? videoNow : null}
      reading={live?.kind === "novel" && live.resourceId === shown.resourceId ? live.debug ?? null : null}
      live={{
        page: shown.page,
        context,
        tab: focused ? { id: focused.id, kind: focused.kind } : null,
        running: agent.running,
        readerContext: readerContext.get(),
        tags: quoteTags.all(),
        composer: { draftLength: composer.draft.length, images: composer.images.map((image) => ({ materialId: image.materialId, width: image.width, height: image.height, bytes: image.bytes, preview: image.preview })), allowNetwork: Boolean(composer.allowNetwork), refs: composer.pendingRefs?.length ?? 0 },
      }}
      events={noticeLog}
      version={s.shelfKey}
      onNotice={s.setNotice}
    />
  ) : null;

  const quickNoteChord = keyTable["global.quickNote"]?.[0] ? chordLabel(keyTable["global.quickNote"]![0]!) : undefined;
  const dockChord = keyTable["global.dock"]?.[0] ? chordLabel(keyTable["global.dock"]![0]!) : undefined;
  const edgeShot = focusedShot && shown.resourceId === focusedShot.resourceId
    ? {
      label: focusedShot.label,
      disabled: focusedShot.disabled,
      key: (keyTable[focusedShot.kind === "comic" ? "comic.screenshot" : "video.screenshot"]?.[0])
        ? chordLabel(keyTable[focusedShot.kind === "comic" ? "comic.screenshot" : "video.screenshot"]![0]!)
        : undefined,
      onTake: () => { void focusedShot.take(); },
    }
    : null;
  // The video in front can go to a rough cut from the handle when the dock is out of sight (A-147).
  // The dialog is drawn here, outside the handle, and opened on request (the handle's focus and pointer handling stay its own).
  const roughcutVideo = s.facets.has("roughcut") && readerFront && reading?.kind === "video" && shown.resourceId === reading.resourceId ? reading : null;
  const [roughcutAsk, setRoughcutAsk] = useState(0);
  const edgeRoughcutDialog = roughcutVideo ? (
    <AddToRoughcut
      key={roughcutVideo.resourceId}
      t={t}
      resourceId={roughcutVideo.resourceId}
      revisionId={roughcutVideo.revisionId}
      title={roughcutVideo.title}
      durationMs={roughcutVideo.durationMs}
      currentMs={roughcutVideo.positionMs}
      readCurrentMs={() => captureBridge.getExactVideoMs(roughcutVideo.resourceId)}
      interval={roughcutVideo.interval ?? null}
      contextId={context}
      onError={s.setError}
      onNotice={s.setNotice}
      onAdded={bumpRoughcut}
      trigger={null}
      openRequest={roughcutAsk}
    />
  ) : null;
  const edgeHandle = (
    <EdgeHandle
      t={t}
      mic={s.voiceOn ? {
        state: s.recorder.state,
        enabled: true,
        toggleKey: s.recorder.settings.toggleKey,
        onToggle: s.recorder.toggle,
        onStop: () => { void s.recorder.stop("user"); },
      } : null}
      noteable={quickCapture.noteable}
      quickNoteKey={quickNoteChord}
      onOpenQuickNote={() => openQuickNote()}
      screenshot={edgeShot}
      roughcut={roughcutVideo ? { onOpen: () => setRoughcutAsk((n) => n + 1) } : null}
      // In either full screen the handle does not open the dock over the picture (A-147); it opens 对话 in its own window instead, as its key does (A-149).
      dock={hasDock && !immersive ? { key: dockChord, onOpen: () => chrome.current?.openDockOverlay() } : null}
      chat={hasDock && !dockScope?.chatHidden ? { key: dockChord, onOpen: openChatOut } : null}
    />
  );
  const chatPopout = chatOut && dockScope && !dockScope.chatHidden ? (
    <PopoutWindow
      kind="chat"
      title={t("popout.chat.title", { scope: scopeHeadingText(t, dockScope) })}
      closeLabel={t("common.close")}
      onClose={() => setChatOut(false)}
      testId="chat-popout"
      escape="keep"
      role="region"
    >
      <ChatPopoutBody focusRequest={chatOutFocusRequest}>{agent.pane}</ChatPopoutBody>
    </PopoutWindow>
  ) : null;

  const dockNode = dockScope ? (
    <DockPanel
      dockScope={dockScope}
      activeTab={dockTab}
      onSelectTab={setDockTab}
      roughcutTab={roughcutTab}
      onSelectRoughcutTab={setRoughcutTab}
      chatPane={agent.pane}
      activeRefs={dockScope.chatHidden && convBridge ? convBridge.refs : agent.refs}
      quickCapture={quickCapture}
      onCiteToChat={citeToChat}
      onUnciteFromChat={unciteFromChat}
      recordsVersion={recordsVersion}
      roughcutVersion={roughcutVersion}
      onRoughcutChanged={bumpRoughcut}
      currentSessionId={(dockScope.chatHidden ? dockScope.activeConversationSessionId : agent.sessionId) ?? null}
      onOpenConversation={openDockConversation}
      chatAway={chatPopout ? { onBack: () => { setChatOut(false); focusDockInput("agent-composer"); } } : null}
      showNote={noteAsk}
      onNoteShown={() => setNoteAsk(null)}
      showClip={clipAsk}
      onClipShown={() => setClipAsk(null)}
    />
  ) : null;

  return (
    <WindowFullscreenProvider value={windowFullscreenState}>
      <CaptureActionsProvider value={captureActions}>
      <ShellFrame
        viewport={viewport}
        preference={pref}
        hasDock={hasDock}
        immersive={immersive}
        onExitImmersive={exitWindowFullscreen}
        running={agent.running}
        labels={labels}
        settings={settingsOn}
        rail={railProps}
        mainFloor={mainFloor}
        keys={{ sidebar: keyTable["global.sidebar"] ?? [], dock: keyTable["global.dock"] ?? [] }}
        onImmersiveDock={dockScope && !dockScope.chatHidden ? () => (chatOut ? setChatOut(false) : openChatOut()) : undefined}
        controlRef={chrome}
        onHide={(side) => changeSide(side, { visible: false })}
        onShow={(side) => changeSide(side, { visible: true })}
        onResize={(side, width) => changeSide(side, { width })}
        onPull={(side, width) => changeSide(side, { visible: true, width })}
        onStop={agent.stop}
        sidebar={sidebar}
        dock={dockNode}
        edgeHandle={edgeHandle}
        bottom={debugPanel}
        titleActions={(
          <TitleActions
            t={t}
            showDebug={contextDebugEnabled}
            debugOpen={debugOpen}
            onDebug={toggleDebug}
            recorder={s.voiceOn ? s.recorder.state : null}
            onStopRecording={() => void s.recorder.stop("user")}
            scan={s.scan.running}
            onScan={() => s.open.settings("library")}
            update={s.update}
          />
        )}
      >
        <Toasts
          notice={props.notice?.text}
          noticeAction={props.notice?.action}
          error={props.error}
          sticky={props.restartRequired ? t("settings.restartRequired") : undefined}
          closeLabel={t("common.close")}
          onCloseNotice={props.onCloseNotice}
          onCloseError={props.onCloseError}
        />
        {props.shotsDialog}
        {/* The settings stand over the main area; what is under them stays mounted and is told it is out of sight (A-101). */}
        <div className="workspace-area" data-testid="workspace-area" data-suspended={settingsOn ? "true" : "false"} {...(settingsOn ? { inert: true, "data-hidden-layer": "" } : {})}>
          <WorkspaceHosts />
        </div>
        {settingsOn ? (
          <div className="settings-area" data-testid="settings-area" data-page={snapshot.settings.page}>
            {/* No tabs here: an empty strip keeps the main area's part of the title bar (A-136). */}
            <div className="main-top-row shell-drag" aria-hidden="true" data-testid="settings-top" />
            <SettingsPane page={snapshot.settings.page} onPage={(page) => shellStore.goTo(page)} />
          </div>
        ) : null}
        {snapshot.search.open ? <SearchBox key={snapshot.search.n} initialQuery={snapshot.search.query} initialScope={snapshot.search.scope} onClose={() => shellStore.closeSearch()} /> : null}
        <QuickNoteModal
          t={t}
          open={quickNote.open}
          openNonce={quickNote.nonce}
          targetKey={quickNote.targetKey ?? quickNoteTargetKey}
          initialItems={quickNote.items}
          initialDraft={quickNoteDrafts.current.get(quickNote.targetKey ?? quickNoteTargetKey) ?? ""}
          onDraftChange={(key, value) => {
            if (value) quickNoteDrafts.current.set(key, value);
            else quickNoteDrafts.current.delete(key);
          }}
          onSave={saveQuickNote}
          onClose={closeQuickNote}
        />
        {edgeRoughcutDialog}
        {chatPopout}
        {s.dictation ? (
          <FullscreenPortal>
            <DictationCapsule
              t={t}
              active={s.dictation.active}
              stage={s.dictation.stage}
              mode={s.dictation.mode}
              elapsedMs={s.dictation.elapsedMs}
              level={s.dictation.level}
              anchor={s.dictation.anchor}
              onStop={() => void s.dictation!.stop("user")}
              onCancel={() => void s.dictation!.cancel()}
            />
            <DictationPill
              t={t}
              pill={s.dictation.pill}
              onRevert={() => s.dictation!.revertLast()}
              onDecideSuggestion={(id, action) => void s.dictation!.decideSuggestion(id, action)}
              onDismiss={() => s.dictation!.dismissPill()}
            />
          </FullscreenPortal>
        ) : null}
        {s.update.busyDialog ? (
          <Modal testId="update-busy-dialog" title={t("update.busy.title")} closeLabel={t("common.close")} onClose={() => s.update.cancelBusyRestart()}>
            <p data-testid="update-busy-body">{t("update.busy.body", { items: busyItemsLabel })}</p>
            <div className="msettings-actions mt-3">
              <button
                type="button"
                className="primary-button"
                data-testid="update-busy-confirm"
                onClick={() => void s.update.confirmBusyRestart()}
              >
                {t("update.busy.confirm")}
              </button>
              <button
                type="button"
                className="secondary-button"
                data-testid="update-busy-cancel"
                onClick={() => s.update.cancelBusyRestart()}
              >
                {t("update.busy.cancel")}
              </button>
            </div>
          </Modal>
        ) : null}
      </ShellFrame>
      </CaptureActionsProvider>
    </WindowFullscreenProvider>
  );
}
