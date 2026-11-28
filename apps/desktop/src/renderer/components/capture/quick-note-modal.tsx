import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { GripHorizontal, PanelRightOpen, Send, TextQuote, X } from "lucide-react";
import type { QuickNotePosition } from "@manga/contracts/reading";
import type { Translator } from "@manga/i18n";
import type { NoteAnchor } from "../../lib/chat-model.ts";
import { FullscreenPortal, useFullscreenElement } from "../../lib/fullscreen-portal.tsx";
import { isImeEvent } from "../../lib/ime.ts";
import type { QuoteTag } from "../../lib/quote-tags.ts";

type T = Translator["t"];

const DEFAULT_MODAL_WIDTH = 460;
const DEFAULT_MODAL_HEIGHT = 180;
const VIEWPORT_MARGIN = 12;
const DRAG_THRESHOLD_PX = 3;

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
  onSave: (text: string, items: readonly FrozenQuickNoteItem[]) => Promise<boolean>;
  onExpandToDock?: (text: string, items: readonly FrozenQuickNoteItem[]) => void;
  onClose: () => void;
  /** Portal into `document.fullscreenElement` when active (defaults to true). */
  portalToFullscreen?: boolean;
  /** Saved dragged position (`null` renders at default centered placement; omit for uncontrolled local state). */
  savedPosition?: QuickNotePosition | null;
  /** Persists rounded integer coordinates on drag-end, or `null` when reset to default centered placement. */
  onPositionChange?: (position: QuickNotePosition | null) => void;
};

type RectBounds = { left: number; top: number; width: number; height: number };
type ModalSize = { width: number; height: number };

type DragSession = {
  pointerId: number;
  captureEl: HTMLElement | null;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  bounds: RectBounds;
  modalSize: ModalSize;
  moved: boolean;
  lastClientX: number;
  lastClientY: number;
  lastPos: QuickNotePosition | null;
};

/** Clamps a quick-note position inside the active container/viewport with a safe margin while keeping coordinates non-negative integers. */
export function clampQuickNotePosition(
  pos: QuickNotePosition,
  viewport: { width: number; height: number },
  modal: { width: number; height: number },
  margin = VIEWPORT_MARGIN,
): QuickNotePosition {
  const maxX = Math.max(0, viewport.width - modal.width - margin);
  const maxY = Math.max(0, viewport.height - modal.height - margin);
  const minX = Math.min(margin, maxX);
  const minY = Math.min(margin, maxY);
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, pos.x))),
    y: Math.round(Math.min(maxY, Math.max(minY, pos.y))),
  };
}

function measureContainerBounds(fullscreenEl: Element | null): RectBounds {
  if (fullscreenEl) {
    const rect = fullscreenEl.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    }
    if (fullscreenEl.clientWidth > 0 && fullscreenEl.clientHeight > 0) {
      return { left: 0, top: 0, width: fullscreenEl.clientWidth, height: fullscreenEl.clientHeight };
    }
  }
  const width = window.innerWidth || document.documentElement?.clientWidth || 1280;
  const height = window.innerHeight || document.documentElement?.clientHeight || 840;
  return { left: 0, top: 0, width, height };
}

function measureModalSize(node: HTMLElement | null, boundsWidth: number, measured: ModalSize | null): ModalSize {
  if (node) {
    const rect = node.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return { width: rect.width, height: rect.height };
    if (node.offsetWidth > 0 && node.offsetHeight > 0) return { width: node.offsetWidth, height: node.offsetHeight };
  }
  if (measured && measured.width > 0 && measured.height > 0) return measured;
  return {
    width: Math.min(DEFAULT_MODAL_WIDTH, Math.max(0, boundsWidth - 32)),
    height: DEFAULT_MODAL_HEIGHT,
  };
}

function defaultModalOrigin(bounds: RectBounds, modal: ModalSize): QuickNotePosition {
  const x = Math.round((bounds.width - modal.width) / 2);
  const y = Math.round(Math.min(280, Math.max(56, bounds.height * 0.29)));
  return clampQuickNotePosition({ x, y }, bounds, modal);
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("button, a, input, textarea, select, [role='button']") !== null;
}

/**
 * Centered Spotlight-style Quick-Note Modal:
 * - No dark full-screen backdrop so video/subtitles remain legible while typing.
 * - Freezes the anchor/quote tags at the exact instant of opening.
 * - Preserves unsent drafts per target across Esc/close.
 * - Draggable via its header bar with persisted position, runtime viewport/fullscreen clamping,
 *   double-click header reset, and Esc drag-cancel without closing the modal.
 * - Captures Esc at top priority so closing never exits window fullscreen (W) or screen fullscreen (F).
 */
export function QuickNoteModal(props: QuickNoteModalProps) {
  const { t, open, openNonce, targetKey } = props;
  const isControlled = props.savedPosition !== undefined;
  const [uncontrolledPosition, setUncontrolledPosition] = useState<QuickNotePosition | null>(null);
  const [text, setText] = useState(props.initialDraft);
  const [items, setItems] = useState<FrozenQuickNoteItem[]>(() => [...props.initialItems]);
  const [busy, setBusy] = useState(false);
  const [composing, setComposing] = useState(false);
  const [dragPos, setDragPos] = useState<QuickNotePosition | null>(null);
  const [dragging, setDragging] = useState(false);
  const [measuredSize, setMeasuredSize] = useState<ModalSize | null>(null);
  const [, setLayoutTick] = useState(0);

  const modalRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  const composingRef = useRef(false);
  composingRef.current = composing;

  const fullscreenRaw = useFullscreenElement();
  const activeFullscreenEl = props.portalToFullscreen === false ? null : fullscreenRaw;

  const callbacksRef = useRef({
    onClose: props.onClose,
    onDraftChange: props.onDraftChange,
    onPositionChange: props.onPositionChange,
  });
  callbacksRef.current = {
    onClose: props.onClose,
    onDraftChange: props.onDraftChange,
    onPositionChange: props.onPositionChange,
  };

  const cancelDrag = useCallback(() => {
    const active = dragRef.current;
    dragRef.current = null;
    if (active) {
      try { active.captureEl?.releasePointerCapture?.(active.pointerId); } catch { /* ignore */ }
    }
    setDragPos(null);
    setDragging(false);
  }, []);

  const commitPosition = useCallback((next: QuickNotePosition | null) => {
    if (!isControlled) setUncontrolledPosition(next);
    callbacksRef.current.onPositionChange?.(next);
  }, [isControlled]);

  const restoreTextareaFocus = useCallback(() => {
    const node = areaRef.current;
    if (!node || document.activeElement === node) return;
    if (modalRef.current?.contains(document.activeElement)) return;
    node.focus({ preventScroll: true });
  }, []);

  // Re-hydrate frozen anchor items and target draft each time the modal opens or target switches while open.
  const initRef = useRef({ initialDraft: props.initialDraft, initialItems: props.initialItems });
  initRef.current = { initialDraft: props.initialDraft, initialItems: props.initialItems };
  useEffect(() => {
    if (!open) {
      cancelDrag();
      return;
    }
    setText(initRef.current.initialDraft);
    setItems([...initRef.current.initialItems]);
    setBusy(false);
  }, [open, openNonce, targetKey, cancelDrag]);

  // Cancel any in-flight drag if the portal target switches (entering/exiting screen fullscreen).
  useEffect(() => {
    if (dragRef.current) cancelDrag();
  }, [activeFullscreenEl, cancelDrag]);

  // Auto-focus textarea on open and place caret at the end of any restored draft.
  useEffect(() => {
    if (!open) return;
    const node = areaRef.current;
    if (!node) return;
    node.focus();
    const len = node.value.length;
    try { node.setSelectionRange(len, len); } catch { /* ignore in environments without selection range */ }
  }, [open, openNonce, targetKey]);

  // Measure rendered modal dimensions before paint and re-clamp on window resize, fullscreen change, or modal size changes.
  useLayoutEffect(() => {
    if (!open) return;
    const node = modalRef.current;
    if (!node) return;
    const syncSize = (forceTick: boolean) => {
      const rect = node.getBoundingClientRect();
      const width = rect.width > 0 ? Math.round(rect.width) : node.offsetWidth;
      const height = rect.height > 0 ? Math.round(rect.height) : node.offsetHeight;
      if (width > 0 && height > 0) {
        setMeasuredSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
      }
      if (forceTick) setLayoutTick((tick) => tick + 1);
    };
    syncSize(false);
    const onLayoutChange = () => syncSize(true);
    window.addEventListener("resize", onLayoutChange);
    document.addEventListener("fullscreenchange", onLayoutChange);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(onLayoutChange) : null;
    observer?.observe(node);
    if (activeFullscreenEl) observer?.observe(activeFullscreenEl);
    return () => {
      window.removeEventListener("resize", onLayoutChange);
      document.removeEventListener("fullscreenchange", onLayoutChange);
      observer?.disconnect();
    };
  }, [open, openNonce, activeFullscreenEl, items.length]);

  // Abort an active drag cleanly if the window loses focus mid-drag.
  useEffect(() => {
    if (!dragging) return;
    window.addEventListener("blur", cancelDrag);
    return () => window.removeEventListener("blur", cancelDrag);
  }, [dragging, cancelDrag]);

  // Capture-phase Escape: cancels an active drag first (restoring pre-drag position without closing),
  // otherwise closes this modal without leaking to window fullscreen (W), screen fullscreen (F), or reader Esc handlers.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key !== "Escape") return;
      if (isImeEvent(event, composingRef.current)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (dragRef.current) {
        cancelDrag();
        restoreTextareaFocus();
        return;
      }
      callbacksRef.current.onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, cancelDrag, restoreTextareaFocus]);

  if (!open) return null;

  const effectiveSaved = isControlled ? (props.savedPosition ?? null) : uncontrolledPosition;
  const bounds = measureContainerBounds(activeFullscreenEl);
  const modalSize = measureModalSize(modalRef.current, bounds.width, measuredSize);
  const clampedSaved = effectiveSaved ? clampQuickNotePosition(effectiveSaved, bounds, modalSize) : null;
  const renderedPos = dragPos ?? clampedSaved;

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
      const saved = await props.onSave(text, items);
      if (saved) {
        setText("");
        props.onDraftChange(targetKey, "");
        props.onClose();
      }
    } finally {
      setBusy(false);
    }
  }

  function expand() {
    if (!props.onExpandToDock) return;
    const currentText = text;
    const currentItems = items;
    setText("");
    props.onDraftChange(targetKey, "");
    props.onExpandToDock(currentText, currentItems);
  }

  const onHeadMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || isInteractiveTarget(event.target)) return;
    // Prevent focus from leaving the textarea (keeps IME & RightAlt dictation continuity and avoids text selection).
    event.preventDefault();
  };

  const onHeadPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || isInteractiveTarget(event.target)) return;
    const currentBounds = measureContainerBounds(activeFullscreenEl);
    const node = modalRef.current;
    const currentSize = measureModalSize(node, currentBounds.width, measuredSize);
    let origin: QuickNotePosition;
    if (renderedPos) {
      origin = renderedPos;
    } else if (node) {
      const rect = node.getBoundingClientRect();
      origin = rect.width > 0 && rect.height > 0
        ? { x: Math.round(rect.left - currentBounds.left), y: Math.round(rect.top - currentBounds.top) }
        : defaultModalOrigin(currentBounds, currentSize);
    } else {
      origin = defaultModalOrigin(currentBounds, currentSize);
    }
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    dragRef.current = {
      pointerId: event.pointerId,
      captureEl: event.currentTarget,
      startX: event.clientX,
      startY: event.clientY,
      originX: origin.x,
      originY: origin.y,
      bounds: currentBounds,
      modalSize: currentSize,
      moved: false,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      lastPos: null,
    };
  };

  const onHeadPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    if (!active.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    active.moved = true;
    active.lastClientX = event.clientX;
    active.lastClientY = event.clientY;
    const next = clampQuickNotePosition(
      { x: active.originX + dx, y: active.originY + dy },
      active.bounds,
      active.modalSize,
    );
    active.lastPos = next;
    setDragging(true);
    setDragPos(next);
  };

  const onHeadPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try { event.currentTarget.releasePointerCapture?.(event.pointerId); } catch { /* ignore */ }
    setDragPos(null);
    setDragging(false);

    const hasFiniteCoords = Number.isFinite(event.clientX) && Number.isFinite(event.clientY);
    const missingSyntheticCoords = active.moved
      && active.lastPos !== null
      && event.clientX === 0
      && event.clientY === 0
      && Math.hypot(active.lastClientX, active.lastClientY) > 20;

    const commitBounds = measureContainerBounds(activeFullscreenEl);
    let finalPos: QuickNotePosition | null = null;
    if (missingSyntheticCoords) {
      finalPos = clampQuickNotePosition(active.lastPos!, commitBounds, active.modalSize);
    } else if (hasFiniteCoords) {
      const dx = event.clientX - active.startX;
      const dy = event.clientY - active.startY;
      if (active.moved || Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
        finalPos = clampQuickNotePosition(
          { x: active.originX + dx, y: active.originY + dy },
          commitBounds,
          active.modalSize,
        );
      }
    } else if (active.moved && active.lastPos) {
      finalPos = clampQuickNotePosition(active.lastPos, commitBounds, active.modalSize);
    }

    if (finalPos) {
      commitPosition(finalPos);
    }
    restoreTextareaFocus();
  };

  const onHeadPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      cancelDrag();
      restoreTextareaFocus();
    }
  };

  const onHeadLostPointerCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      cancelDrag();
      restoreTextareaFocus();
    }
  };

  const onHeadDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (isInteractiveTarget(event.target)) return;
    cancelDrag();
    if (effectiveSaved !== null) commitPosition(null);
    restoreTextareaFocus();
  };

  const positionStyle = renderedPos ? { left: `${renderedPos.x}px`, top: `${renderedPos.y}px` } : undefined;

  const dialog = (
    <div
      ref={modalRef}
      className="quick-note-modal"
      data-testid="quick-note-modal"
      data-positioned={renderedPos ? "true" : "false"}
      data-dragging={dragging ? "true" : "false"}
      role="dialog"
      aria-modal="false"
      aria-label={t("quickNote.title")}
      style={positionStyle}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <div
        className="quick-note-head"
        data-testid="quick-note-head"
        title={t("quickNote.dragHint")}
        onMouseDown={onHeadMouseDown}
        onPointerDown={onHeadPointerDown}
        onPointerMove={onHeadPointerMove}
        onPointerUp={onHeadPointerUp}
        onPointerCancel={onHeadPointerCancel}
        onLostPointerCapture={onHeadLostPointerCapture}
        onDragStart={(event) => event.preventDefault()}
        onDoubleClick={onHeadDoubleClick}
      >
        <span className="quick-note-head-drag">
          <GripHorizontal size={14} className="quick-note-grip" aria-hidden="true" />
          <span className="quick-note-title">{t("quickNote.title")}</span>
        </span>
        <button
          type="button"
          className="icon-button quick-note-close"
          data-testid="quick-note-close"
          aria-label={t("chat.cancel")}
          title={t("chat.cancel")}
          onClick={props.onClose}
        >
          <X size={15} />
        </button>
      </div>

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
        ref={areaRef}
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

      <div className="quick-note-foot">
        {props.onExpandToDock ? (
          <button
            type="button"
            className="link-button quick-note-expand"
            data-testid="quick-note-expand"
            onClick={expand}
          >
            <PanelRightOpen size={14} aria-hidden="true" />
            <span>{t("quickNote.expand")}</span>
          </button>
        ) : <span className="quick-note-hint">{t("quickNote.hint")}</span>}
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
  );

  if (props.portalToFullscreen === false) return dialog;
  return <FullscreenPortal>{dialog}</FullscreenPortal>;
}
