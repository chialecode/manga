import { useMemo, useRef, useState, type ReactNode } from "react";
import type { Translator } from "@manga/i18n";
import { useChat, type ChatDeps } from "../../hooks/use-chat.ts";
import type { DictationHandle } from "../../voice/use-dictation.ts";
import type { StreamNote, StreamState, StreamVoice } from "../../hooks/use-session-stream.ts";
import type { BubbleActions } from "./bubbles.tsx";
import type { ComposerContextToggle, ComposerMentionConfig, ComposerNetworkSwitch, ComposerProps, ComposerThinkingControl } from "./composer.tsx";
import { ChatPane } from "./chat-pane.tsx";
import { TraceDialog } from "../trace-dialog.tsx";

export type ChatViewProps = ChatDeps & {
  formatDate: (value: string) => string;
  dictation?: DictationHandle | null;
  noModel: boolean;
  onSettings: () => void;
  /** Agent tool IDs turned off in "设置 › 智能体" (#157): left out of the 联网 switch and shown as off for semantic search. */
  disabledTools?: ReadonlySet<string>;
  /** The model, thinking and window the next message goes with (A-137); absent where there is nothing to pick. */
  modelPicker?: ReactNode;
  /** Quick reasoning toggle pill shown beside the model picker. */
  thinking?: ComposerThinkingControl | null;
  /** The `@` references shown above the composer while there are any. */
  contextStrip?: ReactNode | ((stream: StreamState) => ReactNode);
  /** What the person is watching, carried with the question while the bar's pointer button is pressed. */
  context?: ComposerContextToggle | null;
  /** Optional `@` mention picker integration. */
  mention?: ComposerMentionConfig | ((stream: StreamState) => ComposerMentionConfig) | null;
  onStop: () => void;
  onRetry: (runId: string) => void;
  onRegenerate?: (runId: string) => void;
  onContinue?: (runId: string) => void;
  onEditUser?: (runId: string, text: string) => Promise<boolean>;
  onPickFile?: () => void;
  onDropFiles?: (files: File[]) => void;
  /** Whether Bangumi can be looked up by the 联网 switch (the metadata module). */
  online: boolean;
  /** Whether semantic search can be offered for the next task (the semantic module is on and an embedding connection is configured). */
  semantic?: boolean;
  /** Whether the 联网 switch also reads web pages (the research module is on and the conversation belongs to a project). */
  webpage?: boolean;
  /** Whether the 联网 switch can search the web (计划 4.4); when not, its hover text says why. */
  webSearch?: boolean;
  /** Whether finished answers can be read aloud (计划 4.7). */
  readAloud?: boolean;
  /** Whether WebSocket streaming TTS is available on the active speech service. */
  streamingTts?: boolean;
  onAttach: (what: "page" | "frame") => void;
  onJumpNote?: (note: StreamNote) => void;
  onJumpVoice?: (voice: StreamVoice, source?: StreamVoice["sources"][number]) => void;
  onOpenRecording?: (voice: StreamVoice) => void;
  empty: ReactNode;
  wide?: boolean;
  header?: ReactNode | ((stream: StreamState) => ReactNode);
};

/**
 * The one 联网 switch (A-146): web search, reading web pages and Bangumi, whichever can be reached here, on or off together for the
 * next question — as one switch in other chat apps covers searching and opening pages. Null where none of them exists.
 * `webSearch` false means search is known to be unavailable (the hover text says what it needs); undefined means it is not offered.
 * `off` names the ones turned off in 设置 › 智能体 (#157): they are not allowed, and the hover text says where they were turned off.
 */
export function networkSwitchFor(
  t: Translator["t"],
  can: { webSearch?: boolean; webpage?: boolean; online?: boolean },
  on: boolean,
  onToggle: () => void,
  off: { webSearch?: boolean; webpage?: boolean; online?: boolean } = {},
): ComposerNetworkSwitch | null {
  if (can.webSearch === undefined && !can.online && !can.webpage) return null;
  const parts = [
    { name: t("chat.network.webSearch"), offered: can.webSearch !== undefined, usable: Boolean(can.webSearch), off: Boolean(off.webSearch) },
    { name: t("chat.network.webpage"), offered: Boolean(can.webpage), usable: Boolean(can.webpage), off: Boolean(off.webpage) },
    { name: t("chat.network.metadata"), offered: Boolean(can.online), usable: Boolean(can.online), off: Boolean(off.online) },
  ];
  const allows = parts.filter((part) => part.usable && !part.off).map((part) => part.name);
  const turnedOff = parts.filter((part) => part.offered && part.off).map((part) => part.name);
  const missing = [
    can.webSearch === false && !off.webSearch ? t("chat.network.webSearchMissing") : "",
    turnedOff.length ? t("chat.network.offInSettings", { what: turnedOff.join("、") }) : "",
  ].filter(Boolean).join("\n");
  return {
    allows,
    on: on && allows.length > 0,
    webSearch: Boolean(can.webSearch) && !off.webSearch,
    ...(missing ? { missing } : {}),
    onToggle,
  };
}

/**
 * Pure AI chat view shared by the right-dock `对话` tab and full-screen conversation tabs:
 * message stream, `正在看` toggle and `@` reference strip, `@` mention picker, quick tasks, "+" menu, and in-app dictation.
 */
export function useChatView(props: ChatViewProps) {
  const { i18n, composer } = props;
  const t = i18n.t;
  const chat = useChat(props);
  const off = props.disabledTools;
  const networkSwitch = networkSwitchFor(
    t,
    { webSearch: props.webSearch, webpage: props.webpage, online: props.online },
    Boolean(composer.allowNetwork),
    () => props.updateComposer((current) => ({ allowNetwork: !current.allowNetwork })),
    { webSearch: Boolean(off?.has("web.search")), webpage: Boolean(off?.has("webpage.fetch")), online: Boolean(off?.has("metadata.search")) },
  );
  const [traceRun, setTraceRun] = useState<string | null>(null);
  const context = chat.context;

  // Keep latest handlers in a ref so `BubbleActions` stays referentially stable for `React.memo` bubbles.
  const latestRef = useRef({ props, chat });
  latestRef.current = { props, chat };

  const actions = useMemo<BubbleActions>(() => ({
    onJumpNote: (note) => latestRef.current.props.onJumpNote?.(note),
    onJumpVoice: (voice, source) => latestRef.current.props.onJumpVoice?.(voice, source),
    onEditNote: async () => false,
    onDeleteNote: async () => undefined,
    onQuoteNote: () => undefined,
    onOpenRecording: (voice) => latestRef.current.props.onOpenRecording?.(voice),
    onRetry: (runId) => {
      latestRef.current.chat.bumpScroll();
      latestRef.current.props.onRetry(runId);
    },
    onRegenerate: props.onRegenerate ? (runId) => {
      latestRef.current.chat.bumpScroll();
      latestRef.current.props.onRegenerate?.(runId);
    } : undefined,
    onContinue: props.onContinue ? (runId) => {
      latestRef.current.chat.bumpScroll();
      latestRef.current.props.onContinue?.(runId);
    } : undefined,
    onEditUser: props.onEditUser ? async (runId, text) => {
      latestRef.current.chat.bumpScroll();
      return (await latestRef.current.props.onEditUser?.(runId, text)) ?? false;
    } : undefined,
    onSaveNote: (item) => latestRef.current.chat.saveAnswerAsNote(item),
    onOpenSettings: () => latestRef.current.props.onSettings(),
    onOpenTrace: (runId) => setTraceRun(runId),
    onProposalChanged: () => {
      void latestRef.current.chat.stream.reload();
      latestRef.current.props.bump();
    },
    readAloud: props.readAloud ?? false,
    streamingTts: props.streamingTts ?? false,
    canSaveNote: chat.noteable,
  }), [
    props.readAloud,
    props.streamingTts,
    chat.noteable,
    Boolean(props.onRegenerate),
    Boolean(props.onContinue),
    Boolean(props.onEditUser),
  ]);

  const attach: "page" | "frame" | null = context?.kind === "comic" ? "page" : context?.kind === "video" ? "frame" : null;
  const semanticOff = Boolean(props.disabledTools?.has("semantic.search"));
  const composerProps: ComposerProps = {
    t,
    ...(props.draftKey !== undefined
      ? { draftKey: props.draftKey }
      : { value: composer.draft, onChange: (value) => props.patchComposer({ draft: value }) }),
    contextStrip: typeof props.contextStrip === "function" ? props.contextStrip(chat.stream) : props.contextStrip,
    mention: typeof props.mention === "function" ? props.mention(chat.stream) : (props.mention ?? null),
    tags: chat.tags,
    images: composer.images,
    files: composer.files ?? [],
    onRemoveTag: chat.removeTag,
    onRemoveImage: chat.removeImage,
    onRemoveFile: chat.removeFile,
    onPickFile: props.onPickFile,
    onDropFiles: props.onDropFiles,
    quick: chat.quick,
    onQuick: (task) => { void chat.runQuick(task); },
    noModel: props.noModel,
    onSettings: props.onSettings,
    modelPicker: props.modelPicker,
    thinking: props.thinking,
    running: props.running,
    onStop: props.onStop,
    onSend: () => { void chat.send(); },
    sending: chat.sending,
    plus: {
      attach,
      semantic: Boolean(props.semantic),
      allowSemantic: Boolean(composer.allowSemantic) && Boolean(props.semantic) && !semanticOff,
      semanticDisabledInSettings: semanticOff,
    },
    onAttach: props.onAttach,
    onToggleSemantic: () => props.updateComposer((current) => ({ allowSemantic: !current.allowSemantic })),
    context: props.context ?? null,
    network: networkSwitch,
    dictation: props.dictation
      ? {
        active: props.dictation.active,
        onToggle: (target) => props.dictation!.toggleFromButton(target, props.target.workId ?? null),
      }
      : null,
  };

  const pane = (
    <>
      <ChatPane
        t={t}
        memoryKey={props.target.sessionId}
        stream={chat.stream}
        formatDate={props.formatDate}
        wide={props.wide}
        header={typeof props.header === "function" ? props.header(chat.stream) : props.header}
        empty={props.empty}
        composer={composerProps}
        actions={actions}
        scrollSignal={chat.scrollSignal}
      />
      {traceRun ? <TraceDialog t={t} runId={traceRun} formatNumber={i18n.formatNumber} onNotice={props.setNotice} onClose={() => setTraceRun(null)} /> : null}
    </>
  );

  return { chat, pane };
}
