import { useCallback, useRef, useState } from "react";
import type { ConversationScope } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import { attempt, call, messageOf } from "../lib/api.ts";
import { anchorFromContext, anchorFromTag, noteTitleOf, type NoteAnchor } from "../lib/chat-model.ts";
import { autoAddMaterial } from "../lib/materials.ts";
import { quoteTags, type QuoteTag } from "../lib/quote-tags.ts";
import { readerContext } from "../lib/reader-context.ts";

export type QuickCaptureTarget = {
  scope: ConversationScope;
  contextId: string | null;
  resourceId?: string | null;
  revisionId?: string | null;
  workId?: string | null;
  title?: string | null;
};

export type QuickCaptureDeps = {
  i18n: Translator;
  target: QuickCaptureTarget | null;
  bump: () => void;
  onRecordsChanged?: () => void;
  onVoiceDeleted?: (sessionId: string) => void;
  setError: (message?: string) => void;
  setNotice: (message?: string, action?: { label: string; onClick: () => void }) => void;
};

export type QuickCaptureHandle = {
  /** True when the focused target has a work or resource to anchor a quick note popup (`N` / `EdgeHandle`); ProjectHome without a work is excluded (A-152). */
  noteable: boolean;
  sending: boolean;
  sendNote: (
    text: string,
    options?: {
      frozenAnchor?: NoteAnchor | null;
      frozenTags?: readonly QuoteTag[];
      allowStandalone?: boolean;
      tags?: readonly string[];
    },
  ) => Promise<boolean>;
  editNote: (noteId: string, text: string) => Promise<boolean>;
  tagNote: (noteId: string, tags: readonly string[]) => Promise<boolean>;
  deleteNote: (noteId: string) => Promise<boolean>;
  tagVoice: (sessionId: string, tags: readonly string[]) => Promise<boolean>;
  cleanVoice: (sessionId: string) => Promise<boolean>;
  deleteVoice: (sessionId: string) => Promise<boolean>;
  tagScreenshot: (screenshotId: string, tags: readonly string[]) => Promise<boolean>;
  deleteScreenshot: (screenshotId: string) => Promise<boolean>;
};

/**
 * Decoupled quick-capture actions (notes, voice cleanup/deletion, screenshot deletion) completely independent from `useAgent`.
 * Ensures `EdgeHandle`, `QuickNoteModal` (`N`), `SelectionBubble`, `F8`, `S`, and the right-dock asset tabs work from ANY dock tab
 * and with ZERO AI models configured, without ever spawning a conversation session.
 */
export function useQuickCapture(deps: QuickCaptureDeps): QuickCaptureHandle {
  const { i18n, target } = deps;
  const t = i18n.t;
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const depsRef = useRef(deps);
  depsRef.current = deps;

  const noteable = Boolean(target && (target.resourceId || target.workId));

  const sendNote = useCallback(async (
    text: string,
    options?: {
      frozenAnchor?: NoteAnchor | null;
      frozenTags?: readonly QuoteTag[];
      allowStandalone?: boolean;
      tags?: readonly string[];
    },
  ): Promise<boolean> => {
    const cur = depsRef.current;
    const tgt = cur.target;
    const projectWithoutWork = Boolean(tgt && tgt.scope.kind === "project" && !tgt.workId && !tgt.resourceId);
    const canSave = Boolean(tgt && !projectWithoutWork && (tgt.resourceId || tgt.workId || options?.allowStandalone));
    if (sendingRef.current || !canSave || !tgt) return false;
    const body = text.trim();
    const live = readerContext.get();
    const activeTags = tgt.resourceId ? quoteTags.all().filter((tag) => tag.resourceId === tgt.resourceId) : [];
    const tag = options?.frozenTags !== undefined ? options.frozenTags[0] : activeTags[0];
    if (!body && !tag) return false;
    sendingRef.current = true;
    setSending(true);
    try {
      const place = live && tgt.resourceId && live.resourceId === tgt.resourceId ? live : null;
      const anchor = tag
        ? anchorFromTag(tag, cur.i18n.t)
        : options && "frozenAnchor" in options
          ? (options.frozenAnchor ?? null)
          : place
            ? anchorFromContext(place, cur.i18n.t)
            : null;
      const title = noteTitleOf(body, tgt.title || cur.i18n.t("notes.newTitle"));
      const created = await call<{ objectId?: string }>("notes.create", {
        title,
        text: body,
        ...(anchor
          ? { resourceId: anchor.resourceId, resourceRevisionId: anchor.resourceRevisionId, locator: anchor.locator, ...(anchor.quoteText ? { quoteText: anchor.quoteText } : {}) }
          : (tgt.resourceId ? { resourceId: tgt.resourceId } : {})),
        ...(tgt.workId ? { workId: tgt.workId } : {}),
        ...(options?.tags?.length ? { tags: [...options.tags] } : {}),
      });
      if (created.objectId) await autoAddMaterial(tgt.contextId, "note", created.objectId);
      if (tag) quoteTags.remove(tag.id);
      cur.setError(undefined);
      cur.bump();
      cur.onRecordsChanged?.();
      return true;
    } catch (error) {
      cur.setError(messageOf(error));
      return false;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, []);

  const editNote = useCallback(async (noteId: string, text: string): Promise<boolean> => {
    const cur = depsRef.current;
    try {
      const doc = await call<{ revision: number; document?: { blocks?: Array<{ id: string; type: string }> } }>("notes.get", { objectId: noteId });
      const blocks = doc.document?.blocks ?? [];
      const own = blocks.find((block) => block.type !== "quote");
      if (own) await call("notes.update", { objectId: noteId, expectedRevision: doc.revision, blockId: own.id, text });
      else if (text.trim()) await call("notes.insert", { objectId: noteId, expectedRevision: doc.revision, atIndex: blocks.length, blockType: "paragraph", text });
      cur.setError(undefined);
      cur.bump();
      cur.onRecordsChanged?.();
      return true;
    } catch (error) {
      cur.setError(messageOf(error));
      return false;
    }
  }, []);

  const tagNote = useCallback(async (noteId: string, tags: readonly string[]): Promise<boolean> => {
    const cur = depsRef.current;
    try {
      const doc = await call<{ revision: number }>("notes.get", { objectId: noteId });
      await call("notes.tags", { objectId: noteId, expectedRevision: doc.revision, tags: [...tags] });
      cur.setError(undefined);
      cur.bump();
      cur.onRecordsChanged?.();
      return true;
    } catch (error) {
      cur.setError(messageOf(error));
      return false;
    }
  }, []);

  const deleteNote = useCallback(async (noteId: string): Promise<boolean> => {
    const cur = depsRef.current;
    const result = await attempt("notes.delete", { objectId: noteId });
    if (!result.ok) { cur.setError(result.error.message); return false; }
    cur.setError(undefined);
    cur.bump();
    cur.onRecordsChanged?.();
    cur.setNotice(cur.i18n.t("chat.note.deleted"), {
      label: cur.i18n.t("dock.undo"),
      onClick: () => {
        void attempt("notes.undelete", { objectId: noteId }).then((restored) => {
          if (!restored.ok) { cur.setError(restored.error.message); return; }
          cur.setNotice(cur.i18n.t("dock.note.restored"));
          cur.bump();
          cur.onRecordsChanged?.();
        });
      },
    });
    return true;
  }, []);

  const tagVoice = useCallback(async (sessionId: string, tags: readonly string[]): Promise<boolean> => {
    const cur = depsRef.current;
    const result = await attempt("capture.tags", { sessionId, tags: [...tags] });
    if (!result.ok) { cur.setError(result.error.message); return false; }
    cur.setError(undefined);
    cur.bump();
    cur.onRecordsChanged?.();
    return true;
  }, []);

  const cleanVoice = useCallback(async (sessionId: string): Promise<boolean> => {
    const cur = depsRef.current;
    const result = await attempt("capture.retain", { sessionId, action: "discard" });
    if (!result.ok) { cur.setError(result.error.message); return false; }
    cur.setError(undefined);
    cur.setNotice(cur.i18n.t("chat.voice.cleanedDone"));
    cur.bump();
    cur.onRecordsChanged?.();
    return true;
  }, []);

  const deleteVoice = useCallback(async (sessionId: string): Promise<boolean> => {
    const cur = depsRef.current;
    const result = await attempt("capture.delete", { sessionId });
    if (!result.ok) { cur.setError(result.error.message); return false; }
    cur.setError(undefined);
    cur.setNotice(cur.i18n.t("chat.voice.deleted"));
    cur.onVoiceDeleted?.(sessionId);
    cur.bump();
    cur.onRecordsChanged?.();
    return true;
  }, []);

  const tagScreenshot = useCallback(async (screenshotId: string, tags: readonly string[]): Promise<boolean> => {
    const cur = depsRef.current;
    const result = await attempt("screenshot.tags", { screenshotId, tags: [...tags] });
    if (!result.ok) { cur.setError(result.error.message); return false; }
    cur.setError(undefined);
    cur.bump();
    cur.onRecordsChanged?.();
    return true;
  }, []);

  const deleteScreenshot = useCallback(async (screenshotId: string): Promise<boolean> => {
    const cur = depsRef.current;
    const result = await attempt("screenshot.delete", { screenshotId, deleteFile: true });
    if (!result.ok) { cur.setError(result.error.message); return false; }
    cur.setError(undefined);
    cur.setNotice(cur.i18n.t("dock.screenshot.deleted"));
    cur.bump();
    cur.onRecordsChanged?.();
    return true;
  }, []);

  void t;
  return { noteable, sending, sendNote, editNote, tagNote, deleteNote, tagVoice, cleanVoice, deleteVoice, tagScreenshot, deleteScreenshot };
}
