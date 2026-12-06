import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConversationScope, StreamAgent } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import type { QuickTask } from "@manga/contracts/quick-tasks";
import { asArray, attempt, call, messageOf } from "../lib/api.ts";
import { anchorFromContext, noteTitleOf, quickPageFor, quickValues, renderQuick } from "../lib/chat-model.ts";
import { quoteTags, useQuoteTags, type QuoteTag } from "../lib/quote-tags.ts";
import { autoAddMaterial } from "../lib/materials.ts";
import { mediaContextFor, readerContext, useReaderContext, type ReaderContext } from "../lib/reader-context.ts";
import type { AttachedImage, ComposerState } from "../lib/types.ts";
import { collectSources } from "../components/chat/citations.tsx";
import { useSessionStream } from "./use-session-stream.ts";

/** Which target the chat pane is talking about: the active scope, optional open reader, or a named conversation tab. */
export type ChatTarget = {
  /** The session whose messages are shown and which a send is bound to (undefined until lazily created). */
  sessionId: string | undefined;
  /** Canonical conversation scope for this chat surface. */
  scope?: ConversationScope;
  resourceId?: string;
  revisionId?: string;
  workId?: string | null;
  title?: string;
};

export type ChatDeps = {
  i18n: Translator;
  page: string;
  target: ChatTarget;
  composer: ComposerState;
  /** Optional isolated draft reader so typing does not re-render `useChat`. */
  getDraft?: () => string;
  draftKey?: string;
  patchComposer: (patch: Partial<ComposerState>) => void;
  updateComposer: (patch: (current: ComposerState) => Partial<ComposerState>) => void;
  /** Sends a question to the Agent in this surface's conversation. */
  sendAgent: (input: { text: string; attach?: "page" | "frame"; library?: boolean; quickTask?: { id: string | null; name: string }; tags: readonly QuoteTag[] }) => Promise<boolean>;
  running: boolean;
  version: number;
  bump: () => void;
  setError: (message?: string) => void;
  setNotice: (message?: string) => void;
  workTitle?: string | null;
  author?: string | null;
  prepareImage: (live: ReaderContext) => Promise<AttachedImage | null>;
  /** The context the pane is in: a saved answer note becomes a material of the project. */
  contextId: string | null;
  onTitle?: (title: string) => void;
};

/**
 * Pure AI conversation controller for both the right-dock `对话` tab and full-screen conversation tabs.
 * Quick notes, recordings, and screenshots are handled in their own dedicated dock tabs and `useQuickCapture`.
 */
export function useChat(deps: ChatDeps) {
  const { i18n, page, target, composer } = deps;
  const t = i18n.t;
  // Notes belong to works/files (A-152): never create work-less project notes from ProjectHome or non-work project tabs.
  const noteable = Boolean(target.resourceId || target.workId);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [scrollSignal, setScrollSignal] = useState(0);
  const [quickTasks, setQuickTasks] = useState<QuickTask[]>([]);
  const context = useReaderContext();
  const tags = useQuoteTags(target.resourceId);
  const stream = useSessionStream(target.sessionId, { scope: target.scope, version: deps.version, running: deps.running, onTitle: deps.onTitle });

  const readDraft = () => (deps.getDraft ? deps.getDraft() : composer.draft);

  // Quick tasks come from settings, for this page; the list is read again when settings change it.
  const quickPage = quickPageFor(page);
  useEffect(() => {
    let cancelled = false;
    void attempt<{ tasks?: QuickTask[] }>("quickTasks.list", { page: quickPage }).then((result) => {
      if (!cancelled) setQuickTasks(result.ok ? asArray<QuickTask>(result.value.tasks) : []);
    });
    return () => { cancelled = true; };
  }, [quickPage, deps.version]);

  const quickValuesNow = useCallback((userInput = "") => quickValues({
    workTitle: deps.workTitle, author: deps.author, context: readerContext.get(), tags: quoteTags.all().filter((tag) => tag.resourceId === target.resourceId), userInput, t,
  }), [deps.workTitle, deps.author, target.resourceId, t]);

  async function sendAsk(text: string, extra: { attach?: "page" | "frame"; library?: boolean; quickTask?: { id: string | null; name: string } } = {}): Promise<boolean> {
    const hasFiles = (composer.files?.length ?? 0) > 0;
    if (sendingRef.current || deps.running || (!text.trim() && !hasFiles)) return false;
    sendingRef.current = true;
    setSending(true);
    try {
      setScrollSignal((n) => n + 1);
      const sent = await deps.sendAgent({ text, ...extra, tags });
      if (sent) {
        for (const tag of tags) quoteTags.remove(tag.id);
        setScrollSignal((n) => n + 1);
        void stream.reload();
      }
      return sent;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  const send = () => sendAsk(readDraft());

  /** A quick task renders its template with what is on screen. Sent: it goes out as a visible message with the task's name. Filled: it lands in the input. */
  async function runQuick(task: QuickTask): Promise<void> {
    const rendered = renderQuick(task, quickValuesNow(readDraft()), t);
    if (task.sendMode === "fill") { deps.patchComposer({ draft: rendered.text }); return; }
    if (rendered.truncated.length) deps.setNotice(t("chat.quick.truncatedNotice"));
    await sendAsk(rendered.text, { attach: task.includeFrame ? (context?.kind === "comic" ? "page" : context?.kind === "video" ? "frame" : undefined) : undefined, library: task.includeLibrary, quickTask: { id: task.id, name: task.name } });
  }

  /** Save a finished assistant answer (with formatted sources when present) into notes for this surface. */
  async function saveAnswerAsNote(item: StreamAgent): Promise<boolean> {
    if (!noteable || !item.text.trim()) return false;
    const sources = collectSources(item.citations, item.search, item.serverToolSteps);
    const body = sources.length > 0
      ? `${item.text.trim()}\n\n---\n${t("chat.sources")}\n${sources.map((s) => `${s.index}. [${s.title}](${s.url})`).join("\n")}`
      : item.text.trim();
    const title = noteTitleOf(item.text, target.title ?? deps.workTitle ?? t("notes.newTitle"));
    const live = readerContext.get();
    const place = live && live.resourceId === target.resourceId ? live : null;
    const anchor = place ? anchorFromContext(place, t) : null;
    try {
      const created = await call<{ objectId?: string }>("notes.create", {
        title,
        text: body,
        ...(anchor ? { resourceId: anchor.resourceId, resourceRevisionId: anchor.resourceRevisionId, locator: anchor.locator } : target.resourceId ? { resourceId: target.resourceId } : {}),
        ...(target.workId ? { workId: target.workId } : {}),
      });
      if (created.objectId) void autoAddMaterial(deps.contextId, "note", created.objectId);
      deps.setNotice(t("chat.action.savedNote"));
      deps.bump();
      return true;
    } catch (error) {
      deps.setError(messageOf(error));
      return false;
    }
  }

  const quick = useMemo(() => quickTasks.filter((task) => task.enabled).map((task) => ({ task, label: task.name })), [quickTasks]);
  const bumpScroll = useCallback(() => setScrollSignal((n) => n + 1), []);

  return {
    stream, noteable, sending, send, sendAsk, runQuick, saveAnswerAsNote, quick, tags, context,
    scrollSignal, bumpScroll,
    mediaContextFor,
    removeTag: (id: string) => quoteTags.remove(id),
    removeImage: (materialId: string) => deps.updateComposer((current) => ({ images: current.images.filter((item) => item.materialId !== materialId) })),
    removeFile: (fileId: string) => deps.updateComposer((current) => ({ files: (current.files ?? []).filter((item) => item.id !== fileId) })),
  };
}
