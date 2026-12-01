import { useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { usePopoutDocument } from "../lib/popout.tsx";

const TABBABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** What Tab moves between in a dialog: enabled, not taken out of the order, not hidden. */
function tabbables(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(TABBABLE)).filter((el) =>
    !(el as HTMLButtonElement).disabled && el.getAttribute("tabindex") !== "-1" && el.getAttribute("aria-hidden") !== "true" && !el.closest("[hidden]"));
}

/**
 * A modal or side drawer on Radix Dialog: focus is trapped and restored, Escape closes, and the page behind is inert.
 * An input method that is still composing keeps its Escape (it cancels the composition, not the dialog).
 */
export function Modal(props: {
  title: string;
  description?: string;
  closeLabel: string;
  onClose: () => void;
  testId: string;
  /** `drawer` slides in from the right edge; `dialog` is centered. */
  variant?: "dialog" | "drawer";
  /** An extra class on the panel, for a page that needs more room than the default. */
  className?: string;
  children: ReactNode;
  footer?: ReactNode;
  /**
   * Where the dialog is put instead of the page's body: the element in screen full screen, so the dialog shows over the picture.
   * Opened from inside a tool window of its own (A-149), it is put in that window by default.
   */
  container?: Element | null;
}) {
  const drawer = props.variant === "drawer";
  const popoutDoc = usePopoutDocument();
  // In a tool window of its own Radix's focus handling looks at the app window's document, where nothing in this window ever
  // has the focus: this dialog takes the focus in, keeps Tab inside and gives the focus back in its own window instead.
  const ownWindow = !props.container && popoutDoc ? popoutDoc : null;
  const content = useRef<HTMLDivElement>(null);
  const returnTo = useRef<Element | null>(null);

  const takeFocus = (event: Event) => {
    if (!ownWindow) return;
    event.preventDefault();
    returnTo.current = ownWindow.activeElement;
    const [first] = tabbables(content.current);
    (first ?? content.current)?.focus();
  };
  const giveFocusBack = (event: Event) => {
    if (!ownWindow) return;
    event.preventDefault();
    const back = returnTo.current as HTMLElement | null;
    returnTo.current = null;
    if (back?.isConnected) back.focus();
  };
  const keepTab = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!ownWindow || event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    const items = tabbables(content.current);
    if (items.length === 0) { event.preventDefault(); return; }
    const focused = ownWindow.activeElement;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const inside = Boolean(focused && content.current?.contains(focused));
    if (event.shiftKey && (!inside || focused === first)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (!inside || focused === last)) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <Dialog.Portal container={props.container ?? popoutDoc?.body ?? undefined}>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          ref={content}
          className={`${drawer ? "modal-content modal-drawer" : "modal-content modal-dialog"}${props.className ? ` ${props.className}` : ""}`}
          data-testid={props.testId}
          onEscapeKeyDown={(event) => { if ((event as KeyboardEvent).isComposing) event.preventDefault(); }}
          onOpenAutoFocus={takeFocus}
          onCloseAutoFocus={giveFocusBack}
          onKeyDown={keepTab}
        >
          <header className="modal-head">
            <Dialog.Title className="modal-title">{props.title}</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label={props.closeLabel} data-testid={`${props.testId}-close`}><X size={18} /></Dialog.Close>
          </header>
          {props.description ? <Dialog.Description className="modal-description">{props.description}</Dialog.Description> : <Dialog.Description className="sr-only">{props.title}</Dialog.Description>}
          <div className="modal-body">{props.children}</div>
          {props.footer ? <footer className="modal-foot">{props.footer}</footer> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
