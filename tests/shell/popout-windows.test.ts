import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const displays = vi.hoisted(() => ({ workAreas: [{ x: 0, y: 0, width: 1920, height: 1040 }] }));

vi.mock("electron", () => ({
  BrowserWindow: class {},
  screen: { getAllDisplays: () => displays.workAreas.map((workArea) => ({ workArea })) },
}));

import { PopoutWindows } from "../../apps/desktop/src/main/popouts.ts";
import { POPOUT_SIZE } from "../../apps/desktop/src/main/popout-model.ts";
import { startApp } from "../helpers/app.ts";

type Rect = { x: number; y: number; width: number; height: number };

/** Enough of a BrowserWindow for the popouts: its events, its place, whether it shows. */
class FakeWindow extends EventEmitter {
  bounds: Rect;
  visible = false;
  destroyed = false;
  shown: Array<"show" | "showInactive"> = [];
  openHandler: (() => unknown) | null = null;
  readonly contents = new EventEmitter();
  readonly webContents = Object.assign(this.contents, {
    setWindowOpenHandler: (handler: () => unknown) => { this.openHandler = handler; },
  });

  constructor(bounds: Rect) {
    super();
    this.bounds = bounds;
  }

  getBounds() { return { ...this.bounds }; }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  show() { this.visible = true; this.shown.push("show"); }
  showInactive() { this.visible = true; this.shown.push("showInactive"); }
  hide() { this.visible = false; }
  destroy() { this.destroyed = true; }
  setMenuBarVisibility() {}
}

const named = (kind: string) => ({ url: "about:blank", frameName: `manga-popout-${kind}` });

describe("the main process side of the tool windows (A-149)", () => {
  let parent: FakeWindow;
  let saved: Array<[string, Rect]>;
  let popouts: PopoutWindows;

  beforeEach(() => {
    vi.useFakeTimers();
    displays.workAreas = [{ x: 0, y: 0, width: 1920, height: 1040 }];
    parent = new FakeWindow({ x: 200, y: 100, width: 1400, height: 820 });
    saved = [];
    popouts = new PopoutWindows({
      parent: () => parent as never,
      backgroundColor: "#ffffff",
      save: (kind, bounds) => { saved.push([kind, bounds]); },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens only a tool window, owned by the app window, frameless and off the taskbar, where it was left", () => {
    expect(popouts.answer({ url: "https://example.com/", frameName: "manga-popout-chat" })).toEqual({ action: "deny" });
    expect(popouts.answer({ url: "about:blank", frameName: "other" })).toEqual({ action: "deny" });
    popouts.remember({ note: { x: 300, y: 200, width: 500, height: 300 } });
    const answer = popouts.answer(named("note"));
    expect(answer.action).toBe("allow");
    const options = (answer as { overrideBrowserWindowOptions: Record<string, unknown> }).overrideBrowserWindowOptions;
    expect(options).toMatchObject({
      x: 300, y: 200, width: 500, height: 300,
      minWidth: POPOUT_SIZE.note.minWidth,
      minHeight: POPOUT_SIZE.note.minHeight,
      frame: false, show: false, skipTaskbar: true, minimizable: false, maximizable: false, fullscreenable: false,
    });
    expect(options.parent).toBe(parent);
    // No app window (closing, or not there yet): nothing opens.
    const orphan = new PopoutWindows({ parent: () => undefined, backgroundColor: "#fff", save: () => undefined });
    expect(orphan.answer(named("chat"))).toEqual({ action: "deny" });
  });

  it("keeps an adopted window from opening or going anywhere, and remembers where it is moved", () => {
    const child = new FakeWindow({ x: 300, y: 200, width: 460, height: 260 });
    popouts.adopt(child as never, named("note"));
    expect(child.shown).toEqual(["show"]);
    expect(popouts.owns(child.webContents as never)).toBe(true);
    expect(child.openHandler?.()).toEqual({ action: "deny" });
    const navigation = { preventDefault: vi.fn() };
    child.contents.emit("will-navigate", navigation);
    expect(navigation.preventDefault).toHaveBeenCalled();

    // Dragging: saved once it rests, not on every step.
    child.bounds = { x: 320, y: 210, width: 460, height: 260 };
    child.emit("move");
    child.bounds = { x: 340, y: 220, width: 460, height: 260 };
    child.emit("move");
    expect(saved).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(saved).toEqual([["note", { x: 340, y: 220, width: 460, height: 260 }]]);
    // The end of a move is saved at once; the same place is not saved again.
    child.bounds = { x: 400, y: 220, width: 520, height: 300 };
    child.emit("resized");
    child.emit("close");
    expect(saved.at(-1)).toEqual(["note", { x: 400, y: 220, width: 520, height: 300 }]);
    expect(saved).toHaveLength(2);
    // Opened again: where it was left.
    const again = (popouts.answer(named("note")) as { overrideBrowserWindowOptions: Rect }).overrideBrowserWindowOptions;
    expect({ x: again.x, y: again.y, width: again.width, height: again.height }).toEqual({ x: 400, y: 220, width: 520, height: 300 });
    child.emit("closed");
    expect(popouts.owns(child.webContents as never)).toBe(false);
  });

  it("shows the screenshot without taking the keys, and refuses a window it did not ask for", () => {
    const shot = new FakeWindow({ x: 0, y: 0, width: 380, height: 440 });
    popouts.adopt(shot as never, named("shot"));
    expect(shot.shown).toEqual(["showInactive"]);
    const stranger = new FakeWindow({ x: 0, y: 0, width: 300, height: 300 });
    popouts.adopt(stranger as never, { url: "about:blank", frameName: "manga-popout-dock" });
    expect(stranger.destroyed).toBe(true);
    expect(popouts.owns(stranger.webContents as never)).toBe(false);
  });

  it("hides with the app window when it goes to the tray, and comes back without taking the keys", () => {
    const chat = new FakeWindow({ x: 1000, y: 200, width: 420, height: 640 });
    popouts.adopt(chat as never, named("chat"));
    expect(chat.visible).toBe(true);
    parent.emit("hide");
    expect(chat.visible).toBe(false);
    parent.emit("show");
    expect(chat.visible).toBe(true);
    expect(chat.shown).toEqual(["show", "showInactive"]);
    // Closed, it no longer follows the app window.
    chat.emit("closed");
    expect(parent.listenerCount("hide")).toBe(0);
    expect(parent.listenerCount("show")).toBe(0);
  });

  it("shows every popout with showInactive when configured inactive for test/smoke runs, while normal mode still shows chat, note and roughcut active (#186)", () => {
    // Normal mode (`inactive` omitted/false): chat, note, roughcut call `show()`, shot calls `showInactive()`.
    for (const kind of ["chat", "note", "roughcut"] as const) {
      const win = new FakeWindow({ x: 0, y: 0, width: 420, height: 300 });
      popouts.adopt(win as never, named(kind));
      expect(win.shown, `normal:${kind}`).toEqual(["show"]);
      win.emit("closed");
    }

    // Test/smoke mode (`inactive: true`): every kind opens with `showInactive()` and never steals focus.
    const quiet = new PopoutWindows({
      parent: () => parent as never,
      backgroundColor: "#ffffff",
      save: (kind, bounds) => { saved.push([kind, bounds]); },
      inactive: true,
    });
    for (const kind of ["chat", "note", "roughcut", "shot"] as const) {
      const win = new FakeWindow({ x: 0, y: 0, width: 420, height: 300 });
      quiet.adopt(win as never, named(kind));
      expect(win.shown, `inactive:${kind}`).toEqual(["showInactive"]);
      parent.emit("hide");
      parent.emit("show");
      expect(win.shown, `inactive-restore:${kind}`).toEqual(["showInactive", "showInactive"]);
      win.emit("closed");
    }
  });
});

describe("where the tool windows were left is kept with the shell preference (A-149)", () => {
  it("saves one kind's place without losing the others'", async () => {
    vi.useRealTimers();
    const { app, actor, grant } = await startApp();
    try {
      const call = (key: string, input: unknown) => app.call(actor, { commandId: "settings.setShell", idempotencyKey: key, input }, grant.handle);
      const first = await call("popout-note", { popouts: { note: { x: 10, y: 20, width: 460, height: 260 } } });
      expect(first.status).toBe("ok");
      const second = await call("popout-chat", { popouts: { chat: { x: -1200, y: 300, width: 420, height: 640 } } });
      expect((second.value as { popouts: Record<string, Rect> }).popouts).toEqual({
        note: { x: 10, y: 20, width: 460, height: 260 },
        chat: { x: -1200, y: 300, width: 420, height: 640 },
      });
      const read = await app.call(actor, { commandId: "settings.getShell", idempotencyKey: "popout-read", input: {} }, grant.handle);
      expect((read.value as { popouts: Record<string, Rect> }).popouts.note).toEqual({ x: 10, y: 20, width: 460, height: 260 });
    } finally {
      app.close();
    }
  });
});
