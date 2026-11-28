import { useMemo, useRef, useState, type ReactNode } from "react";
import { useChat, type ChatDeps } from "../../hooks/use-chat.ts";
import type { RecorderHandle } from "../../voice/use-recorder.ts";
import type { DictationHandle } from "../../voice/use-dictation.ts";
import type { StreamNote, StreamVoice } from "../../hooks/use-session-stream.ts";
import type { BubbleActions } from "./bubbles.tsx";
import type { ComposerProps, ComposerThinkingControl } from "./composer.tsx";
import { ChatPane } from "./chat-pane.tsx";
import { MaterialsDialog } from "./materials-dialog.tsx";
import { TraceDialog } from "../trace-dialog.tsx";

export type ChatViewProps = ChatDeps & {
  formatDate: (value: string) => string;
  /** The recording hook, when the voice module is on; the microphone is absent otherwise. */
  recorder: RecorderHandle | null;
  dictation?: DictationHandle | null;
  noModel: boolean;
  onSettings: () => void;
  /** Opens "设置 › 智能体" directly from the composer "+" menu. */
  onManageTools?: () => void;
  /** Agent tool IDs explicitly disabled in "设置 › 智能体", reflected on opt-in controls in the composer. */
  disabledTools?: ReadonlySet<string>;
  /** The model, thinking and window the next message goes with (A-137); absent where there is nothing to pick. */
  modelPicker?: ReactNode;
  /** Quick reasoning toggle pill shown beside the model picker. */
  thinking?: ComposerThinkingControl | null;
  onStop: () => void;
  onRetry: (runId: string) => void;
  onRegenerate?: (runId: string) => void;
  onContinue?: (runId: string) => void;
  onEditUser?: (runId: string, text: string) => Promise<boolean>;
  onPickFile?: () => void;
  onDropFiles?: (files: File[]) => void;
  /** Whether online search can be offered for the next task (the metadata module). */
  online: boolean;
  /** Whether semantic search can be offered for the next task (the semantic module is on and an embedding connection is configured). */
  semantic?: boolean;
  /** Whether webpage fetching can be offered for the next task (the research module is on and the conversation belongs to a project). */
  webpage?: boolean;
  /** Whether "联网搜索" can be used for the next task (计划 4.4); when not, the item says why. */
  webSearch?: boolean;
  /** Whether finished answers can be read aloud (计划 4.7). */
  readAloud?: boolean;
  /** Whether WebSocket streaming TTS is available on the active speech service. */
  streamingTts?: boolean;
  resources: Array<{ id: string; title: string }>;
  /** The open resource whose recordings can be taken along, when the voice module is on. */
  recordingsOf?: string | null;
  onAttach: (what: "page" | "frame") => void;
  screenshot?: ComposerProps["screenshot"];
  onJumpNote: (note: StreamNote) => void;
  onJumpVoice: (voice: StreamVoice, source?: StreamVoice["sources"][number]) => void;
  onOpenRecording: (voice: StreamVoice) => void;
  empty: ReactNode;
  wide?: boolean;
  header?: ReactNode;
};

/**
 * The conversation as the right pane and the chat page show it: the message list, the input with its tags, quick tasks,
 * screenshot trigger, "+" menu and pure-toggle microphone.
 */
export function useChatView(props: ChatViewProps) {
  const { i18n, composer, recorder } = props;
  const t = i18n.t;
  const chat = useChat(props);
  const [materials, setMaterials] = useState(false);
  const [traceRun, setTraceRun] = useState<string | null>(null);
  const context = chat.context;

  // Keep latest handlers in a ref so `BubbleActions` stays referentially stable for `React.memo` bubbles.
  const latestRef = useRef({ props, chat });
  latestRef.current = { props, chat };

  const actions = useMemo<BubbleActions>(() => ({
    onJumpNote: (note) => latestRef.current.props.onJumpNote(note),
    onJumpVoice: (voice, source) => latestRef.current.props.onJumpVoice(voice, source),
    onEditNote: (note, text) => latestRef.current.chat.editNote(note.id, text),
    onDeleteNote: (note) => latestRef.current.chat.deleteNote(note.id),
    onCleanVoice: (voice) => latestRef.current.chat.cleanVoice(voice.id),
    onDeleteVoice: (voice) => latestRef.current.chat.deleteVoice(voice.id),
    onQuoteNote: (note) => latestRef.current.chat.quoteNote(note),
    onOpenRecording: (voice) => latestRef.current.props.onOpenRecording(voice),
    onRetry: (runId) => latestRef.current.props.onRetry(runId),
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

  const mic: ComposerProps["mic"] = recorder
    ? {
      t,
      state: recorder.state,
      enabled: true,
      toggleKey: recorder.settings.toggleKey,
      onToggle: recorder.toggle,
      onStop: () => { void recorder.stop("user"); },
    }
    : null;

  const attach: "page" | "frame" | null = context?.kind === "comic" ? "page" : context?.kind === "video" ? "frame" : null;
  const onlineDisabled = Boolean(props.disabledTools?.has("metadata.search"));
  const semanticDisabled = Boolean(props.disabledTools?.has("semantic.search"));
  const webpageDisabled = Boolean(props.disabledTools?.has("webpage.fetch"));
  const webSearchDisabled = Boolean(props.disabledTools?.has("web.search"));
  const composerProps: ComposerProps = {
    t,
    ...(props.draftKey !== undefined
      ? { draftKey: props.draftKey }
      : { value: composer.draft, onChange: (value) => props.patchComposer({ draft: value }) }),
    mode: chat.mode,
    onMode: chat.setMode,
    canNote: chat.noteable,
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
      online: props.online,
      semantic: Boolean(props.semantic),
      webpage: Boolean(props.webpage),
      webSearch: props.webSearch,
      onlineDisabledInSettings: onlineDisabled,
      semanticDisabledInSettings: semanticDisabled,
      webpageDisabledInSettings: webpageDisabled,
      webSearchDisabledInSettings: webSearchDisabled,
      subtitle: context?.kind === "video",
      allowOnline: composer.allowOnline && !onlineDisabled,
      allowSemantic: Boolean(composer.allowSemantic) && Boolean(props.semantic) && !semanticDisabled,
      allowWebpage: Boolean(composer.allowWebpage) && Boolean(props.webpage) && !webpageDisabled,
      allowWebSearch: Boolean(composer.allowWebSearch) && Boolean(props.webSearch) && !webSearchDisabled,
      subtitleAheadMin: composer.subtitleAheadMin,
      materials: composer.materials.length + composer.noteMaterials.length + composer.recordings.length,
    },
    onAttach: props.onAttach,
    onToggleOnline: () => props.updateComposer((current) => ({ allowOnline: !current.allowOnline })),
    onToggleSemantic: () => props.updateComposer((current) => ({ allowSemantic: !current.allowSemantic })),
    onToggleWebpage: () => props.updateComposer((current) => ({ allowWebpage: !current.allowWebpage })),
    onToggleWebSearch: () => props.updateComposer((current) => ({ allowWebSearch: !current.allowWebSearch })),
    onSubtitleAhead: (minutes) => props.patchComposer({ subtitleAheadMin: minutes }),
    onMaterials: () => setMaterials(true),
    onManageTools: props.onManageTools,
    screenshot: props.screenshot ?? null,
    mic,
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
        header={props.header}
        empty={props.empty}
        composer={composerProps}
        actions={actions}
        scrollSignal={chat.scrollSignal}
      />
      {materials ? (
        <MaterialsDialog
          t={t}
          resources={props.resources}
          materials={composer.materials}
          noteMaterials={composer.noteMaterials}
          onMaterials={(ids) => props.patchComposer({ materials: ids })}
          onNoteMaterials={(ids) => props.patchComposer({ noteMaterials: ids })}
          recordingsOf={props.recordingsOf}
          recordings={composer.recordings}
          onRecordings={(ids) => props.patchComposer({ recordings: ids })}
          formatDate={props.formatDate}
          onClose={() => setMaterials(false)}
        />
      ) : null}
      {traceRun ? <TraceDialog t={t} runId={traceRun} formatNumber={i18n.formatNumber} onNotice={props.setNotice} onClose={() => setTraceRun(null)} /> : null}
    </>
  );

  return { chat, pane };
}
