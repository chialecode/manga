/** @vitest-environment jsdom */
import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "@manga/i18n";
import { QuickNoteModal } from "../../apps/desktop/src/renderer/components/capture/quick-note-modal.tsx";
import { Modal } from "../../apps/desktop/src/renderer/components/modal.tsx";
import { Popup } from "../../apps/desktop/src/renderer/components/popup.tsx";
import { ConversationBar } from "../../apps/desktop/src/renderer/components/conversation-bar.tsx";
import { isTypingTarget } from "../../apps/desktop/src/renderer/lib/ime.ts";
import { focusedDocument, listenEverywhere, PopoutWindow, setPopoutOpener } from "../../apps/desktop/src/renderer/lib/popout.tsx";
import { captureEditableTarget, type EditableTargetHandle } from "../../apps/desktop/src/renderer/voice/editable-target.ts";
import { computePaneAnchor, computePillAnchor } from "../../apps/desktop/src/renderer/voice/use-dictation.ts";

const { t } = createTranslator("zh-CN");

type Opened = { kind: string; frame: HTMLIFrameElement; win: Window; closed: () => boolean; focus: ReturnType<typeof vi.fn> };

/** A window of its own for each popout, as the app window's `window.open` gives one: here an iframe's, closable from outside. */
function openInFrames(): Opened[] {
  const opened: Opened[] = [];
  setPopoutOpener((kind) => {
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    const win = frame.contentWindow!;
    let closed = false;
    Object.defineProperty(win, "closed", { configurable: true, get: () => closed });
    win.close = () => { closed = true; };
    const focus = vi.fn();
    win.focus = focus;
    opened.push({ kind, frame, win, closed: () => closed, focus });
    return win;
  });
  return opened;
}

beforeEach(() => {
  const style = document.createElement("style");
  style.id = "probe-style";
  style.textContent = ".probe { color: red; }";
  document.head.appendChild(style);
  document.documentElement.setAttribute("data-theme", "light");
});

afterEach(() => {
  cleanup();
  setPopoutOpener(null);
  Reflect.deleteProperty(window, "manga");
  vi.restoreAllMocks();
  document.getElementById("probe-style")?.remove();
  document.documentElement.removeAttribute("data-theme");
  for (const frame of Array.from(document.querySelectorAll("iframe"))) frame.remove();
});

describe("a tool window of its own (A-149)", () => {
  it("draws into its own window with the app's styles and theme, under its title, and closes it when it goes", async () => {
    const opened = openInFrames();
    const onClose = vi.fn();
    const view = render(<PopoutWindow kind="chat" title="对话 · 作品《合成动画》" closeLabel="关闭" onClose={onClose} testId="probe-popout"><p data-testid="probe-content">里面的东西</p></PopoutWindow>);
    await waitFor(() => expect(opened).toHaveLength(1));
    const doc = opened[0]!.win.document;
    expect(opened[0]!.kind).toBe("chat");
    // Not in the app window's page: in the window's own document.
    expect(screen.queryByTestId("probe-content")).toBeNull();
    await waitFor(() => expect(within(doc.body).getByTestId("probe-content").textContent).toBe("里面的东西"));
    expect(within(doc.body).getByTestId("probe-popout").getAttribute("data-windowed")).toBe("true");
    expect(doc.title).toBe("对话 · 作品《合成动画》");
    expect(Array.from(doc.head.querySelectorAll("style"), (style) => style.textContent).join(" ")).toContain(".probe { color: red; }");
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
    // The theme follows the settings while it is open.
    document.documentElement.setAttribute("data-theme", "dark");
    await waitFor(() => expect(doc.documentElement.getAttribute("data-theme")).toBe("dark"));
    // Escape pressed in it closes it.
    fireEvent.keyDown(within(doc.body).getByTestId("probe-content"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(opened[0]!.closed()).toBe(true);
    expect(opened[0]!.win.name).toBe("");
  });

  it("lets go of it when its window is closed from outside (Alt+F4), and its close button closes it", async () => {
    const opened = openInFrames();
    function Host() {
      const [open, setOpen] = useState(true);
      return open ? <PopoutWindow kind="roughcut" title="加入粗剪" closeLabel="关闭" onClose={() => setOpen(false)} testId="probe-popout"><p>粗剪</p></PopoutWindow> : <p data-testid="gone">没有了</p>;
    }
    render(<Host />);
    await waitFor(() => expect(opened).toHaveLength(1));
    act(() => { opened[0]!.win.dispatchEvent(new Event("pagehide")); });
    expect(await screen.findByTestId("gone")).toBeTruthy();

    cleanup();
    render(<Host />);
    await waitFor(() => expect(opened).toHaveLength(2));
    const doc = opened[1]!.win.document;
    await waitFor(() => expect(within(doc.body).getByTestId("probe-popout-close")).toBeTruthy());
    fireEvent.click(within(doc.body).getByTestId("probe-popout-close"));
    expect(await screen.findByTestId("gone")).toBeTruthy();
    expect(opened[1]!.closed()).toBe(true);
  });

  it("leaves Escape to what is in it when told to, or while it says so", async () => {
    const opened = openInFrames();
    const onClose = vi.fn();
    let composing = true;
    render(<>
      <PopoutWindow kind="chat" title="对话" closeLabel="关闭" onClose={onClose} testId="keep-popout" escape="keep"><p data-testid="in-chat">对话</p></PopoutWindow>
      <PopoutWindow kind="note" title="速记" closeLabel="关闭" onClose={onClose} testId="held-popout" holdEscape={() => composing}><p data-testid="in-note">速记</p></PopoutWindow>
    </>);
    await waitFor(() => expect(opened).toHaveLength(2));
    const chatDoc = opened.find((item) => item.kind === "chat")!.win.document;
    const noteDoc = opened.find((item) => item.kind === "note")!.win.document;
    await waitFor(() => expect(within(noteDoc.body).getByTestId("in-note")).toBeTruthy());
    fireEvent.keyDown(within(chatDoc.body).getByTestId("in-chat"), { key: "Escape" });
    fireEvent.keyDown(within(noteDoc.body).getByTestId("in-note"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    composing = false;
    fireEvent.keyDown(within(noteDoc.body).getByTestId("in-note"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes the window of the same kind that is open before it opens another (加入粗剪 from a second place)", async () => {
    const opened = openInFrames();
    const firstClosed = vi.fn();
    const pair = (first: boolean, second: boolean) => (
      <>
        {first ? <PopoutWindow kind="roughcut" title="加入粗剪" closeLabel="关闭" onClose={firstClosed} testId="first-popout"><p>第一个</p></PopoutWindow> : null}
        {second ? <PopoutWindow kind="roughcut" title="加入粗剪" closeLabel="关闭" onClose={() => undefined} testId="second-popout"><p data-testid="second-content">第二个</p></PopoutWindow> : null}
      </>
    );
    const view = render(pair(true, false));
    await waitFor(() => expect(opened).toHaveLength(1));
    view.rerender(pair(true, true));
    await waitFor(() => expect(opened).toHaveLength(2));
    expect(firstClosed).toHaveBeenCalledTimes(1);
    expect(opened[0]!.closed()).toBe(true);
    expect(opened[0]!.win.name).toBe("");
    // The second has a window of its own, and the first going away afterwards does not close it.
    await waitFor(() => expect(within(opened[1]!.win.document.body).getByTestId("second-content")).toBeTruthy());
    view.rerender(pair(false, true));
    expect(opened).toHaveLength(2);
    expect(opened[1]!.closed()).toBe(false);
  });

  it("puts a dialog opened inside in its window, and closes a menu there on a click elsewhere in it", async () => {
    const opened = openInFrames();
    const menuClosed = vi.fn();
    function Inside() {
      const anchor = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" ref={anchor} data-testid="menu-anchor">+</button>
          <Popup anchor={anchor} onClose={menuClosed} testId="inside-menu"><p>菜单</p></Popup>
          <p data-testid="elsewhere">别处</p>
          <Modal title="删除这段对话？" closeLabel="取消" onClose={() => undefined} testId="inside-confirm"><p>确认</p></Modal>
        </>
      );
    }
    render(<PopoutWindow kind="chat" title="对话" closeLabel="关闭" onClose={() => undefined} testId="probe-popout" role="region" escape="keep"><Inside /></PopoutWindow>);
    await waitFor(() => expect(opened).toHaveLength(1));
    const doc = opened[0]!.win.document;
    await waitFor(() => expect(within(doc.body).getByTestId("inside-confirm")).toBeTruthy());
    expect(screen.queryByTestId("inside-confirm")).toBeNull();
    expect(within(doc.body).getByTestId("inside-menu")).toBeTruthy();
    fireEvent.pointerDown(within(doc.body).getByTestId("menu-anchor"));
    expect(menuClosed).not.toHaveBeenCalled();
    fireEvent.pointerDown(within(doc.body).getByTestId("elsewhere"));
    expect(menuClosed).toHaveBeenCalledTimes(1);
  });

  it("takes the focus into a dialog opened in its window, keeps Tab inside, and gives it back there when it closes", async () => {
    const opened = openInFrames();
    function Inside() {
      const [asking, setAsking] = useState(false);
      return (
        <>
          <button type="button" data-testid="ask" onClick={() => setAsking(true)}>删除</button>
          {asking ? (
            <Modal title="删除这段对话？" closeLabel="取消" onClose={() => setAsking(false)} testId="inside-confirm"
              footer={<><button type="button" data-testid="confirm-cancel" onClick={() => setAsking(false)}>取消</button><button type="button" data-testid="confirm-ok">删除</button></>}>
              <p>不能撤销。</p>
            </Modal>
          ) : null}
        </>
      );
    }
    render(<PopoutWindow kind="chat" title="对话" closeLabel="关闭" onClose={() => undefined} testId="probe-popout" role="region" escape="keep"><Inside /></PopoutWindow>);
    await waitFor(() => expect(opened).toHaveLength(1));
    const doc = opened[0]!.win.document;
    const ask = await waitFor(() => within(doc.body).getByTestId("ask"));
    ask.focus();
    fireEvent.click(ask);
    const dialog = await waitFor(() => within(doc.body).getByTestId("inside-confirm"));
    // In: the dialog's first control has the focus in this window.
    await waitFor(() => expect(doc.activeElement).toBe(within(dialog).getByTestId("inside-confirm-close")));
    // Tab past the last control comes round to the first, Shift+Tab before the first to the last.
    within(dialog).getByTestId("confirm-ok").focus();
    fireEvent.keyDown(within(dialog).getByTestId("confirm-ok"), { key: "Tab" });
    expect(doc.activeElement).toBe(within(dialog).getByTestId("inside-confirm-close"));
    fireEvent.keyDown(within(dialog).getByTestId("inside-confirm-close"), { key: "Tab", shiftKey: true });
    expect(doc.activeElement).toBe(within(dialog).getByTestId("confirm-ok"));
    // Out: closed, the focus is back on what opened it.
    fireEvent.click(within(dialog).getByTestId("confirm-cancel"));
    await waitFor(() => expect(within(doc.body).queryByTestId("inside-confirm")).toBeNull());
    await waitFor(() => expect(doc.activeElement).toBe(ask));
  });

  it("closes the conversation history on a click or Escape elsewhere in its window, and knows a field there is for typing", async () => {
    const opened = openInFrames();
    render(
      <PopoutWindow kind="chat" title="对话" closeLabel="关闭" onClose={() => undefined} testId="probe-popout" role="region" escape="keep">
        <ConversationBar t={t} contextId={null} title="当前对话" version={0} formatDate={(value) => value} onNew={() => undefined} onResume={() => undefined} onError={() => undefined} />
        <p data-testid="elsewhere">别处</p>
        <textarea data-testid="field" />
      </PopoutWindow>,
    );
    await waitFor(() => expect(opened).toHaveLength(1));
    const doc = opened[0]!.win.document;
    const history = await waitFor(() => within(doc.body).getByTestId("conversation-history"));
    fireEvent.click(history);
    expect(history.getAttribute("aria-expanded")).toBe("true");
    fireEvent.mouseDown(within(doc.body).getByTestId("elsewhere"));
    await waitFor(() => expect(history.getAttribute("aria-expanded")).toBe("false"));
    fireEvent.click(history);
    expect(history.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(within(doc.body).getByTestId("elsewhere"), { key: "Escape" });
    await waitFor(() => expect(history.getAttribute("aria-expanded")).toBe("false"));
    // A field made by that window is a typing target, though it is not an instance of the app window's element types.
    const field = within(doc.body).getByTestId("field");
    expect(field instanceof HTMLElement).toBe(false);
    expect(isTypingTarget(field)).toBe(true);
    expect(isTypingTarget(within(doc.body).getByTestId("elsewhere"))).toBe(false);
  });

  it("keeps the dictation capsule and pill in their default place for an input in another window", async () => {
    const opened = openInFrames();
    render(<PopoutWindow kind="note" title="速记" closeLabel="关闭" onClose={() => undefined} testId="probe-popout"><div className="dock-pane"><textarea data-testid="far-field" /></div></PopoutWindow>);
    await waitFor(() => expect(opened).toHaveLength(1));
    const win = opened[0]!.win as Window & typeof globalThis;
    const far = await waitFor(() => within(win.document.body).getByTestId("far-field") as HTMLElement);
    const rect = { left: 40, top: 300, right: 440, bottom: 400, width: 400, height: 100, x: 40, y: 300, toJSON: () => ({}) } as DOMRect;
    vi.spyOn(win.HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
    // The same shape in the app window is measured; the one in the tool window is not.
    const pane = document.createElement("div");
    pane.className = "dock-pane";
    const near = document.createElement("textarea");
    pane.appendChild(near);
    document.body.appendChild(pane);
    try {
      expect(computePaneAnchor(near)).not.toBeNull();
      expect(computePaneAnchor(far)).toBeNull();
      const handle = (element: HTMLElement) => ({ element, getRect: () => element.getBoundingClientRect() }) as unknown as EditableTargetHandle;
      expect(computePillAnchor(handle(near))).not.toBeNull();
      expect(computePillAnchor(handle(far))).toBeNull();
    } finally {
      pane.remove();
    }
  });

  it("is drawn inside the page when no window can be opened", async () => {
    render(<PopoutWindow kind="note" title="速记" closeLabel="关闭" onClose={() => undefined} testId="probe-popout"><p data-testid="probe-content">里面</p></PopoutWindow>);
    const frame = await screen.findByTestId("probe-popout");
    expect(frame.getAttribute("data-windowed")).toBe("false");
    expect(frame.closest(".popout-inline")).toBeTruthy();
    expect(screen.getByTestId("probe-content")).toBeTruthy();
  });

  it("hears the dictation key in a tool window, and dictation writes into the quick note there", async () => {
    const opened = openInFrames();
    const keys: string[] = [];
    const off = listenEverywhere("keydown", (event) => keys.push(event.key), true);
    const drafts: string[] = [];
    render(
      <QuickNoteModal
        t={t}
        open
        openNonce={1}
        targetKey="r1"
        initialItems={[]}
        initialDraft=""
        onDraftChange={(_key, text) => drafts.push(text)}
        onSave={async () => true}
        onClose={() => undefined}
      />,
    );
    await waitFor(() => expect(opened).toHaveLength(1));
    const win = opened[0]!.win;
    const input = await waitFor(() => within(win.document.body).getByTestId("quick-note-input") as HTMLTextAreaElement);
    // The quick note has no way to the right dock (A-149).
    expect(within(win.document.body).queryByTestId("quick-note-expand")).toBeNull();
    // A key pressed in the note's window reaches a handler of the app window's.
    fireEvent.keyDown(input, { key: "AltRight" });
    expect(keys).toContain("AltRight");
    off();
    fireEvent.keyDown(input, { key: "x" });
    expect(keys).not.toContain("x");
    // While that window has the focus, dictation writes into its input, and the note sees the text as typed.
    vi.spyOn(win.document, "hasFocus").mockReturnValue(true);
    input.focus();
    expect(focusedDocument()).toBe(win.document);
    const target = captureEditableTarget();
    expect(target?.kind).toBe("native");
    expect(target?.element).toBe(input);
    act(() => { target?.insert("听写进来的字"); });
    expect(input.value).toBe("听写进来的字");
    expect(drafts.at(-1)).toBe("听写进来的字");
    target?.dispose();
  });

  it("focuses popout windows in normal user modes, and skips win.focus() and window.focus() in test/smoke mode (#186)", async () => {
    const appFocus = vi.spyOn(window, "focus").mockImplementation(() => undefined);

    // Normal release and development modes: chat & note focus the popout window; shot focuses the app window.
    for (const channel of ["release", "development"] as const) {
      (window as unknown as { manga: unknown }).manga = { popouts: true, channel };
      const opened = openInFrames();
      appFocus.mockClear();
      const view = render(
        <>
          <PopoutWindow kind="chat" title="对话" closeLabel="关闭" onClose={() => undefined} testId="normal-chat"><p>对话</p></PopoutWindow>
          <PopoutWindow kind="note" title="速记" closeLabel="关闭" onClose={() => undefined} testId="normal-note"><p>速记</p></PopoutWindow>
          <PopoutWindow kind="shot" title="截图" closeLabel="关闭" onClose={() => undefined} testId="normal-shot" focus={false}><p>截图</p></PopoutWindow>
        </>,
      );
      await waitFor(() => expect(opened).toHaveLength(3));
      expect(opened.find((item) => item.kind === "chat")!.focus, `${channel}:chat`).toHaveBeenCalledTimes(1);
      expect(opened.find((item) => item.kind === "note")!.focus, `${channel}:note`).toHaveBeenCalledTimes(1);
      expect(opened.find((item) => item.kind === "shot")!.focus, `${channel}:shot`).not.toHaveBeenCalled();
      expect(appFocus, `${channel}:app`).toHaveBeenCalledTimes(1);
      view.unmount();
    }

    // Test/smoke identities (preload sets `popoutsInactive: true`) and `channel: "test"`: never call `win.focus()` or `window.focus()`.
    for (const bridge of [
      { popouts: true, popoutsInactive: true, channel: "release" },
      { popouts: true, popoutsInactive: true, channel: "development" },
      { popouts: true, channel: "test" },
    ]) {
      (window as unknown as { manga: unknown }).manga = bridge;
      const opened = openInFrames();
      appFocus.mockClear();
      const view = render(
        <>
          <PopoutWindow kind="chat" title="对话" closeLabel="关闭" onClose={() => undefined} testId="quiet-chat"><p>对话</p></PopoutWindow>
          <PopoutWindow kind="note" title="速记" closeLabel="关闭" onClose={() => undefined} testId="quiet-note"><p>速记</p></PopoutWindow>
          <PopoutWindow kind="roughcut" title="加入粗剪" closeLabel="关闭" onClose={() => undefined} testId="quiet-roughcut"><p>粗剪</p></PopoutWindow>
          <PopoutWindow kind="shot" title="截图" closeLabel="关闭" onClose={() => undefined} testId="quiet-shot" focus={false}><p>截图</p></PopoutWindow>
        </>,
      );
      await waitFor(() => expect(opened).toHaveLength(4));
      for (const item of opened) expect(item.focus, `${JSON.stringify(bridge)}:${item.kind}`).not.toHaveBeenCalled();
      expect(appFocus, `${JSON.stringify(bridge)}:app`).not.toHaveBeenCalled();
      view.unmount();
    }
  });
});
