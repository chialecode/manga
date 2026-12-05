import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { PopoutKind } from "@manga/contracts/reading";
import { FullscreenPortal } from "./fullscreen-portal.tsx";

/** The name a popout's window is opened with: the prefix and the kind (the main process lets only these through, `main/popout-model.ts`). */
export const POPOUT_FRAME_PREFIX = "manga-popout-";

/** Opens the window of a popout; `null` when the page cannot, and the popout is then drawn inside the page. */
export type PopoutOpener = (kind: PopoutKind) => Window | null;

/** Whether popouts must not call `focus()` on opening (tests, test installation identities, and `--manga-smoke`). */
function popoutsInactive(): boolean {
  return typeof window !== "undefined" && (window.manga?.popoutsInactive === true || window.manga?.channel === "test");
}

const openWindow: PopoutOpener = (kind) => {
  if (typeof window === "undefined" || !window.manga?.popouts) return null;
  try {
    return window.open("about:blank", `${POPOUT_FRAME_PREFIX}${kind}`) ?? null;
  } catch {
    return null;
  }
};

let opener: PopoutOpener = openWindow;

/** Tests stand a window of their own in (an iframe's); `null` puts the app's back. */
export function setPopoutOpener(next: PopoutOpener | null): void {
  opener = next ?? openWindow;
}

/** The windows of the popouts open now: listeners of `listenEverywhere` are on each of them as well. */
const popoutWindows = new Set<Window>();
type Listening = { type: string; listener: EventListener; capture: boolean };
const listening = new Set<Listening>();

/**
 * Listens on the app window and on every popout's window, open now or later: a key pressed in a popout (dictation's hold key
 * while the quick note has the keys) reaches the same handler as in the app window.
 */
export function listenEverywhere<K extends keyof WindowEventMap>(type: K, listener: (event: WindowEventMap[K]) => void, capture = false): () => void {
  const entry: Listening = { type, listener: listener as EventListener, capture };
  listening.add(entry);
  window.addEventListener(type, entry.listener, capture);
  for (const win of popoutWindows) win.addEventListener(type, entry.listener, capture);
  return () => {
    listening.delete(entry);
    window.removeEventListener(type, entry.listener, capture);
    for (const win of popoutWindows) win.removeEventListener(type, entry.listener, capture);
  };
}

function adopt(win: Window): void {
  popoutWindows.add(win);
  for (const entry of listening) win.addEventListener(entry.type, entry.listener, entry.capture);
}

function release(win: Window): void {
  popoutWindows.delete(win);
  for (const entry of listening) {
    try { win.removeEventListener(entry.type, entry.listener, entry.capture); } catch { /* the window is gone */ }
  }
}

/** The document the person is working in: a popout's while its window has the focus, otherwise the app window's. */
export function focusedDocument(): Document {
  for (const win of popoutWindows) {
    try {
      if (!win.closed && win.document.hasFocus()) return win.document;
    } catch { /* the window is gone */ }
  }
  return document;
}

/** Whether a value is an element, from whichever window it was made in (`instanceof` only knows one window's). */
export function isElementLike(value: unknown): value is Element {
  return typeof value === "object" && value !== null && (value as Node).nodeType === 1;
}

/** Whether a value is a node, from whichever window it was made in. */
export function isNodeLike(value: unknown): value is Node {
  return typeof value === "object" && value !== null && typeof (value as Node).nodeType === "number";
}

/** The window an element is shown in: a popout's, or the app window. */
export function windowOf(node: Node | null | undefined): Window {
  return node?.ownerDocument?.defaultView ?? window;
}

/** The app window's styles and theme, kept the same in a popout's document while it is open. */
function mirrorStyles(from: Document, to: Document): () => void {
  let copies: Node[] = [];
  const copyStyles = () => {
    for (const node of copies) node.parentNode?.removeChild(node);
    copies = [];
    for (const node of Array.from(from.head.querySelectorAll('link[rel="stylesheet"], style'))) {
      let copy: HTMLElement;
      if (node.tagName === "LINK") {
        const link = to.createElement("link");
        link.rel = "stylesheet";
        link.href = (node as HTMLLinkElement).href;
        copy = link;
      } else {
        copy = to.createElement("style");
        copy.textContent = node.textContent;
      }
      to.head.appendChild(copy);
      copies.push(copy);
    }
  };
  const copyTheme = () => {
    const source = from.documentElement;
    const target = to.documentElement;
    for (const attr of Array.from(target.attributes)) if (!source.hasAttribute(attr.name)) target.removeAttribute(attr.name);
    for (const attr of Array.from(source.attributes)) target.setAttribute(attr.name, attr.value);
  };
  copyStyles();
  copyTheme();
  if (typeof MutationObserver !== "function") return () => undefined;
  // The page's styles change while it runs only in development (a style replaced on the fly); the theme changes with the settings.
  let queued = false;
  const styles = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; copyStyles(); });
  });
  styles.observe(from.head, { childList: true, subtree: true, characterData: true });
  const theme = new MutationObserver(copyTheme);
  theme.observe(from.documentElement, { attributes: true });
  return () => { styles.disconnect(); theme.disconnect(); };
}

/**
 * The document of the tool window something is drawn in, `null` in the app window: a dialog opened from inside (对话's
 * confirmations) is put there, over what it belongs to, instead of in the app window behind it.
 */
const PopoutDocument = createContext<Document | null>(null);

export function usePopoutDocument(): Document | null {
  return useContext(PopoutDocument);
}

/** The one open window of each kind: opening another of the same kind (加入粗剪 from a second place) closes this one first. */
const holders = new Map<PopoutKind, () => void>();

export type PopoutWindowProps = {
  kind: PopoutKind;
  /** The window's title and the words on its top row. */
  title: string;
  closeLabel: string;
  onClose: () => void;
  testId: string;
  /** The close button's test id; by default the popout's with `-close`. */
  closeTestId?: string;
  /**
   * What Escape does: closes it when pressed in it (default); `anywhere` also when it is drawn inside the page and the key is
   * pressed elsewhere there (the quick note); `keep` leaves the key to what is in it (对话's input).
   */
  escape?: "inside" | "anywhere" | "keep";
  /** While this says so, Escape is left alone (an input method is composing in it: the key ends that, not the window). */
  holdEscape?: () => boolean;
  /** Comes to the front and takes the keys when it opens (default); the screenshot leaves them with the picture. */
  focus?: boolean;
  /**
   * `dialog` (default): drawn inside the page it holds the page's keys back while it is there, as a dialog does. `region` does not
   * (对话 and the screenshot, which stay open beside the picture). In a window of its own neither touches the app window's keys.
   */
  role?: "dialog" | "region";
  /** More buttons on the top row, before the close button. */
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
};

type Host = { win: Window; root: HTMLElement | null };

/**
 * A tool window of the app window (A-149): 对话, 速记, the screenshot just taken, 加入粗剪. It is a window of its own, so it can be
 * moved anywhere, off the app window and onto another screen; the main process remembers where it was left. What is in it is
 * part of this page (drawn into the window's document), so it shares the page's state and commands. A page that cannot open
 * one (tests, a page outside the app window) draws it inside, over the right of the page.
 */
export function PopoutWindow(props: PopoutWindowProps) {
  const { kind } = props;
  const [host, setHost] = useState<Host | null>(null);
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;
  const holdRef = useRef(props.holdEscape);
  holdRef.current = props.holdEscape;
  const focusRef = useRef(props.focus !== false);
  focusRef.current = props.focus !== false;

  useEffect(() => {
    // A window opened under a name that is still open is that window: the one there goes first, so this gets a new one.
    holders.get(kind)?.();
    const win = opener(kind);
    if (!win) {
      setHost({ win: window, root: null });
      return;
    }
    const doc = win.document;
    doc.body.replaceChildren();
    doc.body.classList.add("popout-body");
    const stopMirror = mirrorStyles(document, doc);
    const root = doc.createElement("div");
    root.className = "popout-root";
    root.dataset.popout = kind;
    doc.body.appendChild(root);
    adopt(win);
    let done = false;
    let shut = false;
    const shutDown = () => {
      if (shut) return;
      shut = true;
      window.clearInterval(watch);
      win.removeEventListener("pagehide", lost);
      release(win);
      stopMirror();
      if (holders.get(kind) === handOver) holders.delete(kind);
      // A window opened again at once under the same name must be a new one, not this one on its way out.
      try { win.name = ""; } catch { /* the window is gone */ }
      win.close();
    };
    // Closed from outside (Alt+F4, the app window closing): the page lets go of it as if its close button had been pressed.
    const lost = () => {
      if (done) return;
      done = true;
      closeRef.current();
    };
    // Another of this kind is opening: this one closes its window now and tells its owner it is gone.
    const handOver = () => {
      shutDown();
      lost();
    };
    win.addEventListener("pagehide", lost);
    const watch = window.setInterval(() => { if (win.closed) lost(); }, 500);
    holders.set(kind, handOver);
    setHost({ win, root });
    if (!popoutsInactive()) {
      if (focusRef.current) win.focus();
      else window.focus();
    }
    return () => {
      done = true;
      shutDown();
    };
  }, [kind]);

  useEffect(() => {
    if (host?.root) host.win.document.title = props.title;
  }, [host, props.title]);

  const escape = props.escape ?? "inside";
  useEffect(() => {
    if (!host || escape === "keep") return;
    const inPage = !host.root;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || holdRef.current?.()) return;
      if (inPage && escape !== "anywhere") {
        const frame = host.win.document.querySelector(`[data-testid="${props.testId}"]`);
        if (!frame || !isNodeLike(event.target) || !frame.contains(event.target)) return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      closeRef.current();
    };
    host.win.addEventListener("keydown", onKey, true);
    return () => host.win.removeEventListener("keydown", onKey, true);
  }, [host, escape, props.testId]);

  if (!host) return null;
  const windowed = Boolean(host.root);
  const frame = (
    <div
      className="popout-frame"
      data-testid={props.testId}
      data-popout={kind}
      data-windowed={windowed ? "true" : "false"}
      role={props.role ?? "dialog"}
      aria-modal={(props.role ?? "dialog") === "dialog" ? "false" : undefined}
      aria-label={props.title}
    >
      <header className="popout-head">
        <span className="popout-title" title={props.title}>{props.title}</span>
        {props.actions}
        <button
          type="button"
          className="icon-button popout-close"
          data-testid={props.closeTestId ?? `${props.testId}-close`}
          aria-label={props.closeLabel}
          title={props.closeLabel}
          onClick={() => closeRef.current()}
        >
          <X size={15} />
        </button>
      </header>
      <div className="popout-content">{props.children}</div>
      {props.footer ? <footer className="popout-foot">{props.footer}</footer> : null}
    </div>
  );
  if (host.root) {
    return createPortal(<PopoutDocument.Provider value={host.win.document}>{frame}</PopoutDocument.Provider>, host.root);
  }
  return (
    <FullscreenPortal container={typeof document !== "undefined" ? document.body : null}>
      <div className="popout-inline" data-popout={kind}>{frame}</div>
    </FullscreenPortal>
  );
}
