import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import Document from "@tiptap/extension-document";
import Text from "@tiptap/extension-text";
import { Node, mergeAttributes } from "@tiptap/core";
import { closeHistory, history, redo, undo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import { Fragment, Slice } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { DraftBridgeInsertResult } from "../../../lib/creative-tab-bridge.ts";
import { contentOf, type Range } from "./draft-model.ts";
import { registerTiptapEditor } from "../../../voice/editable-target.ts";

const DraftBlock = Node.create({
  name: "draftBlock",
  group: "block",
  content: "text*",
  parseHTML: () => [{ tag: "p" }],
  renderHTML: ({ HTMLAttributes }) => ["p", mergeAttributes(HTMLAttributes), 0],
});

const DraftDocument = Document.extend({
  content: "draftBlock+",
  addProseMirrorPlugins() {
    return [history(), keymap({ "Mod-z": undo, "Mod-y": redo, "Shift-Mod-z": redo })];
  },
});

type PmDoc = { forEach: (fn: (node: { textContent: string; content: { size: number } }, pos: number) => void) => void };
export const textOf = (doc: PmDoc): string => {
  const lines: string[] = [];
  doc.forEach((node) => lines.push(node.textContent));
  return lines.join("\n");
};

/** The selection as offsets into the draft's text (paragraphs joined by one line break), or `null` when nothing is selected. */
export function selectedRange(doc: PmDoc, selection: { from: number; to: number; empty: boolean }): Range | null {
  if (selection.empty) return null;
  let offset = 0;
  let start = -1;
  let end = -1;
  doc.forEach((node, pos) => {
    const inner = pos + 1;
    const length = node.content.size;
    if (start < 0 && selection.from >= inner && selection.from <= inner + length) start = offset + (selection.from - inner);
    if (end < 0 && selection.to >= inner && selection.to <= inner + length) end = offset + (selection.to - inner);
    offset += length + 1;
  });
  const total = offset - 1;
  // A selection that begins or ends between paragraphs (select all) runs to that end of the text.
  if (start < 0) start = 0;
  if (end < 0) end = total;
  return end > start ? { start, end } : null;
}

export type DraftEditorHandle = {
  /** Inserts plain/Markdown multi-paragraph text in one undoable transaction at the tracked cursor or end. */
  insertAtCursor: (markdown: string) => DraftBridgeInsertResult;
};

export type DraftEditorProps = {
  text: string;
  epoch: number;
  label: string;
  onChange: (text: string) => void;
  onSelection: (range: Range | null) => void;
  onReadyChange?: (ready: boolean) => void;
};

/**
 * The text of a draft as paragraphs. `epoch` changes when the text was replaced from outside (a suggestion taken, a version restored); an
 * ordinary edit only reports itself, so typing is never overwritten by what the page has already saved.
 */
export const DraftEditor = forwardRef<DraftEditorHandle, DraftEditorProps>(function DraftEditor(props, ref) {
  const change = useRef(props.onChange);
  const selection = useRef(props.onSelection);
  const readyChange = useRef(props.onReadyChange);
  change.current = props.onChange;
  selection.current = props.onSelection;
  readyChange.current = props.onReadyChange;
  const composing = useRef(false);
  const pendingComposition = useRef(false);
  const lastEmitted = useRef(props.text);
  const lastSelection = useRef<{ from: number; to: number } | null>(null);
  const suppressSelectionTrack = useRef(false);

  const emitIfChanged = (next: string) => {
    if (next === lastEmitted.current) return;
    lastEmitted.current = next;
    change.current(next);
  };

  const editor = useEditor({
    extensions: [DraftDocument, DraftBlock, Text],
    content: contentOf(props.text),
    editorProps: { attributes: { "data-testid": "draft-surface", role: "textbox", "aria-multiline": "true", "aria-label": props.label, class: "draft-surface" } },
    onFocus: ({ editor: instance }) => {
      if (!suppressSelectionTrack.current) {
        lastSelection.current = { from: instance.state.selection.from, to: instance.state.selection.to };
      }
    },
    onBlur: ({ editor: instance }) => {
      if (!suppressSelectionTrack.current && lastSelection.current !== null) {
        lastSelection.current = { from: instance.state.selection.from, to: instance.state.selection.to };
      }
    },
    onUpdate: ({ editor: instance }) => {
      if (!suppressSelectionTrack.current && lastSelection.current !== null) {
        lastSelection.current = { from: instance.state.selection.from, to: instance.state.selection.to };
      }
      if (composing.current || instance.view.composing) {
        pendingComposition.current = true;
        return;
      }
      pendingComposition.current = false;
      emitIfChanged(textOf(instance.state.doc));
    },
    onSelectionUpdate: ({ editor: instance }) => {
      if (!suppressSelectionTrack.current) {
        lastSelection.current = { from: instance.state.selection.from, to: instance.state.selection.to };
      }
      selection.current(selectedRange(instance.state.doc, instance.state.selection));
    },
  });
  useEffect(() => registerTiptapEditor(() => editor, { kind: "draft" }), [editor]);
  useEffect(() => {
    readyChange.current?.(Boolean(editor && !editor.isDestroyed));
    return () => {
      readyChange.current?.(false);
    };
  }, [editor]);
  useImperativeHandle(ref, () => ({
    insertAtCursor(markdown: string): DraftBridgeInsertResult {
      if (!editor || editor.isDestroyed) {
        return { ok: false, placement: "end", error: "editor not ready" };
      }
      const normalized = markdown.replace(/\r\n?/g, "\n");
      if (!normalized) {
        return { ok: false, placement: "end", error: "empty text" };
      }
      const { state, view } = editor;
      const { doc, schema } = state;
      const blockType = schema.nodes.draftBlock;
      if (!blockType) {
        return { ok: false, placement: "end", error: "missing draftBlock schema" };
      }
      const makeBlock = (line: string) => (line ? blockType.create(null, schema.text(line)) : blockType.create());
      const lines = normalized.split("\n");

      if (!view.composing) {
        composing.current = false;
        pendingComposition.current = false;
      }

      const tracked = lastSelection.current;
      const maxPos = doc.content.size;
      const useCursor = Boolean(tracked && tracked.from >= 0 && tracked.to >= tracked.from && tracked.to <= maxPos);

      suppressSelectionTrack.current = true;
      try {
        let tr = closeHistory(state.tr);
        if (useCursor && tracked) {
          const safeFrom = TextSelection.near(doc.resolve(tracked.from), 1).from;
          const resolvedTo = tracked.to === tracked.from
            ? safeFrom
            : TextSelection.near(doc.resolve(tracked.to), -1).to;
          const safeTo = Math.max(safeFrom, resolvedTo);
          if (lines.length === 1) {
            tr = tr.insertText(lines[0]!, safeFrom, safeTo);
          } else {
            const slice = new Slice(Fragment.from(lines.map(makeBlock)), 1, 1);
            tr = tr.replaceRange(safeFrom, safeTo, slice);
          }
          const endPos = Math.min(tr.mapping.map(safeTo, 1), tr.doc.content.size);
          const nextSel = TextSelection.near(tr.doc.resolve(endPos), -1);
          tr = tr.setSelection(nextSel).scrollIntoView();
          view.dispatch(tr);
          view.dispatch(closeHistory(editor.state.tr));
          lastSelection.current = { from: nextSel.from, to: nextSel.to };
          return { ok: true, placement: "cursor" };
        }

        const blocks = lines.map(makeBlock);
        const isEmptyDoc = doc.childCount === 1 && doc.firstChild !== null && doc.firstChild.textContent === "";
        if (isEmptyDoc) {
          tr = tr.replaceWith(0, doc.content.size, Fragment.from(blocks));
        } else if (doc.lastChild !== null && doc.lastChild.textContent === "") {
          tr = tr.insert(doc.content.size, Fragment.from(blocks));
        } else {
          tr = tr.insert(doc.content.size, Fragment.from([makeBlock(""), ...blocks]));
        }
        tr = tr.setSelection(TextSelection.atEnd(tr.doc)).scrollIntoView();
        view.dispatch(tr);
        view.dispatch(closeHistory(editor.state.tr));
        return { ok: true, placement: "end" };
      } finally {
        suppressSelectionTrack.current = false;
      }
    },
  }), [editor]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const dom = editor.view.dom;
    const onCompositionStart = () => { composing.current = true; };
    const onCompositionEnd = () => {
      composing.current = false;
      if (!pendingComposition.current || editor.isDestroyed) return;
      pendingComposition.current = false;
      emitIfChanged(textOf(editor.state.doc));
    };
    dom.addEventListener("compositionstart", onCompositionStart);
    dom.addEventListener("compositionend", onCompositionEnd);
    return () => {
      dom.removeEventListener("compositionstart", onCompositionStart);
      dom.removeEventListener("compositionend", onCompositionEnd);
    };
  }, [editor]);
  const shown = useRef(props.epoch);
  useEffect(() => {
    if (!editor || editor.isDestroyed || shown.current === props.epoch) return;
    shown.current = props.epoch;
    composing.current = false;
    pendingComposition.current = false;
    lastEmitted.current = props.text;
    suppressSelectionTrack.current = true;
    try {
      editor.commands.setContent(contentOf(props.text), { emitUpdate: false });
    } finally {
      suppressSelectionTrack.current = false;
    }
    lastSelection.current = null;
    selection.current(null);
  }, [editor, props.epoch, props.text]);
  return <EditorContent editor={editor} className="draft-editor" />;
});
