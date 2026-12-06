import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { isImeEvent, isTypingTarget } from "../../../lib/ime.ts";
import { useTab } from "../../../workspace/tab-context.tsx";

const OUTSIDE_CANVAS_SURFACE = ".shell-dock, .shell-sidebar, .shell-rail";

function isOutsideCanvasSurface(target: EventTarget | null): boolean {
  // Check nodeType rather than `instanceof Element` so elements from another window realm work too.
  if (typeof target !== "object" || target === null || (target as Node).nodeType !== 1) return false;
  return Boolean((target as Element).closest(OUTSIDE_CANVAS_SURFACE));
}

export type CanvasShortcutOptions = {
  /** Only listen once the board/map document has mounted. */
  enabled: boolean;
  /** Canvas wrapper element, used to resolve the owning document/window. */
  wrapperRef: RefObject<HTMLDivElement | null>;
  /** True while an inline node editor is open. */
  editing: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Optional Ctrl/Cmd+G handler (whiteboard grouping). */
  onGroup?: () => void;
};

/**
 * Registers window-level undo/redo (and optional group) shortcuts while this canvas tab is the
 * focused, visible tab, so shortcuts keep working after clicking the pane, leaving inline edit,
 * deleting a node, or disabling a toolbar button.
 */
export function useCanvasShortcuts(options: CanvasShortcutOptions): void {
  const tab = useTab();
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const active = tab.focused && tab.visible && options.enabled;

  // Bind in useLayoutEffect so a shortcut pressed immediately after focusing the tab is not missed.
  useLayoutEffect(() => {
    if (!active) return;
    const docNode = optionsRef.current.wrapperRef.current?.ownerDocument ?? document;
    const win = docNode.defaultView ?? window;
    const onKey = (event: KeyboardEvent) => {
      const current = optionsRef.current;
      if (event.defaultPrevented || event.altKey || isImeEvent(event) || isTypingTarget(event.target) || current.editing) return;
      if (!event.ctrlKey && !event.metaKey) return;
      const key = event.key.toLowerCase();
      const isUndoRedo = key === "z" || (key === "y" && !event.shiftKey);
      const isGroup = key === "g" && !event.shiftKey && Boolean(current.onGroup);
      if (!isUndoRedo && !isGroup) return;
      if (docNode.querySelector('[role="dialog"]')) return;
      if (isOutsideCanvasSurface(event.target)) return;
      event.preventDefault();
      if (key === "z") {
        if (event.shiftKey) {
          if (current.canRedo) current.onRedo();
        } else if (current.canUndo) {
          current.onUndo();
        }
      } else if (key === "y") {
        if (current.canRedo) current.onRedo();
      } else if (key === "g") {
        current.onGroup?.();
      }
    };
    win.addEventListener("keydown", onKey);
    return () => win.removeEventListener("keydown", onKey);
  }, [active]);
}

/**
 * Restores focus to the canvas wrapper when an action (leaving inline edit, deleting a focused node,
 * or clicking a toolbar button that just became disabled) drops focus to `document.body` or leaves it
 * on a disabled control inside the board. Never steals focus from another active control.
 */
export function useCanvasFocusRestore(
  wrapperRef: RefObject<HTMLDivElement | null>,
  boardRef: RefObject<HTMLDivElement | null>,
): () => void {
  const frameRef = useRef<{ win: Window; id: number } | null>(null);

  const restoreNow = useCallback(() => {
    const canvas = wrapperRef.current;
    if (!canvas) return;
    const docNode = canvas.ownerDocument;
    const active = docNode.activeElement;
    const dropped = !active || active === docNode.body;
    const disabledInBoard = Boolean(
      active
      && active.nodeType === 1
      && boardRef.current?.contains(active)
      && (active as HTMLButtonElement).disabled,
    );
    if (dropped || disabledInBoard) {
      canvas.focus({ preventScroll: true });
    }
  }, [wrapperRef, boardRef]);

  useEffect(() => () => {
    if (frameRef.current) {
      frameRef.current.win.cancelAnimationFrame(frameRef.current.id);
      frameRef.current = null;
    }
  }, []);

  return useCallback(() => {
    restoreNow();
    const win = wrapperRef.current?.ownerDocument.defaultView ?? window;
    if (frameRef.current) frameRef.current.win.cancelAnimationFrame(frameRef.current.id);
    const id = win.requestAnimationFrame(() => {
      frameRef.current = null;
      restoreNow();
    });
    frameRef.current = { win, id };
  }, [restoreNow, wrapperRef]);
}
