import { useEffect, useRef, useState } from "react";
import { Send, TextQuote, X } from "lucide-react";
import type { Translator } from "@manga/i18n";
import type { NoteAnchor } from "../../lib/chat-model.ts";
import { TagStrip } from "../../dock/tag-picker.tsx";
import { isImeEvent } from "../../lib/ime.ts";
import { PopoutWindow } from "../../lib/popout.tsx";
import type { QuoteTag } from "../../lib/quote-tags.ts";

type T = Translator["t"];

export type FrozenQuickNoteItem = {
  id: string;
  kind: "selection" | "region" | "interval" | "position";
  label: string;
  title?: string;
  tag?: QuoteTag;
  anchor?: NoteAnchor;
};

export type QuickNoteModalProps = {
  t: T;
  open: boolean;
  /** Increments on every open so frozen items and draft hydrate cleanly for each session. */
  openNonce: number;
  targetKey: string;
  initialItems: readonly FrozenQuickNoteItem[];
  initialDraft: string;
  onDraftChange: (targetKey: string, text: string) => void;
  onSave: (text: string, items: readonly FrozenQuickNoteItem[], tags?: readonly string[]) => Promise<boolean>;
  onClose: () => void;
};

/**
 * The quick note (速记), a tool window of its own (A-149): it can be moved anywhere, off the app window and onto another screen,
 * and opens where it was left. It holds what was there when it opened (the moment of the video, the passage, the region),
 * keeps an unsent draft per target across closing, saves with Enter, and closes with Escape (which never leaves the app
 * window's full screen). Nothing in it opens the right dock (A-149).
 */
export function QuickNoteModal(props: QuickNoteModalProps) {
  const { t, open, openNonce, targetKey } = props;
  const [text, setText] = useState(props.initialDraft);
  const [items, setItems] = useState<FrozenQuickNoteItem[]>(() => [...props.initialItems]);
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [composing, setComposing] = useState(false);
  const composingRef = useRef(false);
  composingRef.current = composing;
  const tagPopoverOpen = useRef(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  // What was there and the draft come back each time it opens, or when the target changes while it is open.
  const initRef = useRef({ initialDraft: props.initialDraft, initialItems: props.initialItems });
  initRef.current = { initialDraft: props.initialDraft, initialItems: props.initialItems };
  useEffect(() => {
    if (!open) return;
    setText(initRef.current.initialDraft);
    setItems([...initRef.current.initialItems]);
    setTags([]);
    tagPopoverOpen.current = false;
    setBusy(false);
  }, [open, openNonce, targetKey]);

  // The input takes the keys, with the caret after a draft that came back. Its window is drawn a moment after it opens, so the
  // input may come after this asks: then it takes them as it comes (`placeArea`).
  const wantsFocus = useRef(false);
  const focusArea = (node: HTMLTextAreaElement) => {
    wantsFocus.current = false;
    node.focus();
    const len = node.value.length;
    try { node.setSelectionRange(len, len); } catch { /* ignore in environments without selection range */ }
  };
  const placeArea = (node: HTMLTextAreaElement | null) => {
    areaRef.current = node;
    if (node && wantsFocus.current) focusArea(node);
  };
  useEffect(() => {
    if (!open) return;
    wantsFocus.current = true;
    if (areaRef.current) focusArea(areaRef.current);
  }, [open, openNonce, targetKey]);

  if (!open) return null;

  const hasQuoteTag = items.some((item) => item.tag !== undefined);
  const canSend = !busy && (text.trim().length > 0 || hasQuoteTag);

  const updateText = (next: string) => {
    setText(next);
    props.onDraftChange(targetKey, next);
  };

  const removeItem = (id: string) => {
    setItems((current) => current.filter((item) => item.id !== id));
    areaRef.current?.focus();
  };

  async function save() {
    if (!canSend) return;
    setBusy(true);
    try {
      const saved = await props.onSave(text, items, tags);
      if (saved) {
        setText("");
        setTags([]);
        tagPopoverOpen.current = false;
        props.onDraftChange(targetKey, "");
        props.onClose();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <PopoutWindow
      kind="note"
      title={t("quickNote.title")}
      closeLabel={t("chat.cancel")}
      onClose={props.onClose}
      testId="quick-note-modal"
      closeTestId="quick-note-close"
      escape="anywhere"
      holdEscape={() => composingRef.current || tagPopoverOpen.current}
    >
      <div
        className="quick-note-modal"
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.stopPropagation()}
      >
        {items.length > 0 ? (
          <ul className="chat-tags quick-note-tags" data-testid="quick-note-tags" aria-label={t("quickNote.anchor")}>
            {items.map((item) => (
              <li key={item.id} className="chat-tag" data-testid={`quick-note-tag-${item.kind}`}>
                <TextQuote size={12} aria-hidden="true" />
                <span className="chat-tag-label" title={item.title ?? item.label}>{item.label}</span>
                <button
                  type="button"
                  className="icon-button"
                  data-testid={`quick-note-tag-remove-${item.kind}`}
                  aria-label={t("chat.tag.remove")}
                  title={t("chat.tag.remove")}
                  onClick={() => removeItem(item.id)}
                >
                  <X size={12} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        <textarea
          ref={placeArea}
          className="quick-note-input"
          data-testid="quick-note-input"
          aria-label={t("chat.placeholder.note")}
          placeholder={t("chat.placeholder.note")}
          rows={3}
          value={text}
          onChange={(event) => updateText(event.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={(event) => {
            if (isImeEvent(event, composing)) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void save();
            }
          }}
        />

        <TagStrip
          t={t}
          tags={tags}
          testIdPrefix="quick-note-tag"
          disabled={busy}
          onOpenChange={(isOpen) => { tagPopoverOpen.current = isOpen; }}
          onChange={(next) => { setTags(next); }}
        />

        <div className="quick-note-foot">
          <span className="quick-note-hint">{t("quickNote.hint")}</span>
          <span className="flex-1" />
          <button
            type="button"
            className="chat-send"
            data-testid="quick-note-send"
            aria-label={t("chat.send.note")}
            title={t("chat.send.note")}
            disabled={!canSend}
            onClick={() => void save()}
          >
            <Send size={14} />
          </button>
        </div>
      </div>
    </PopoutWindow>
  );
}
