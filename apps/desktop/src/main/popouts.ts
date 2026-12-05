import { BrowserWindow, screen, type HandlerDetails, type WebContents, type WindowOpenHandlerResponse } from "electron";
import type { PopoutBounds, PopoutKind } from "@manga/contracts";
import { placePopout, popoutKindOf, POPOUT_SIZE } from "./popout-model.ts";

type PopoutDeps = {
  /** The app window the popouts belong to: they stay above it and go with it. */
  parent: () => BrowserWindow | undefined;
  backgroundColor: string;
  /** Keeps where a popout was left (its place and size), for the next time it opens. */
  save: (kind: PopoutKind, bounds: PopoutBounds) => void;
  /** Open every popout with `showInactive()` instead of `show()` (tests, test identities, `--manga-smoke`). */
  inactive?: boolean;
};

/**
 * The tool windows of the app window (A-149): 对话, 速记, the screenshot just taken and 加入粗剪. The page opens them itself
 * (`window.open` of a blank page with a popout's name) and draws into them, so they share its state and its commands; this
 * only lets those through, gives them their place, size and frame, keeps them from going anywhere else, and remembers
 * where each was left. They are owned by the app window: above it, hidden with it, closed with it, not on the taskbar.
 */
export class PopoutWindows {
  private readonly deps: PopoutDeps;
  private saved: Partial<Record<PopoutKind, PopoutBounds>> = {};
  private readonly windows = new Map<PopoutKind, BrowserWindow>();

  constructor(deps: PopoutDeps) {
    this.deps = deps;
  }

  /** Where each popout was left, read from the settings once they are there. */
  remember(saved: Partial<Record<PopoutKind, PopoutBounds>> | undefined): void {
    this.saved = { ...(saved ?? {}), ...this.saved };
  }

  owns(contents: WebContents | null | undefined): boolean {
    if (!contents) return false;
    for (const win of this.windows.values()) if (!win.isDestroyed() && win.webContents === contents) return true;
    return false;
  }

  /** The answer to the app window's `window.open`: a popout by name, or nothing. */
  answer(details: Pick<HandlerDetails, "url" | "frameName">): WindowOpenHandlerResponse {
    const kind = popoutKindOf(details);
    const parent = this.deps.parent();
    if (!kind || !parent || parent.isDestroyed()) return { action: "deny" };
    const size = POPOUT_SIZE[kind];
    const rect = placePopout(kind, this.saved[kind], screen.getAllDisplays().map((display) => display.workArea), parent.getBounds());
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        ...rect,
        minWidth: size.minWidth,
        minHeight: size.minHeight,
        parent,
        frame: false,
        show: false,
        skipTaskbar: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        autoHideMenuBar: true,
        backgroundColor: this.deps.backgroundColor,
        title: "MANGA",
      },
    };
  }

  /** A popout the page has just opened: shown (the screenshot, or any popout in test/smoke runs, without taking the keys), kept in place, remembered. */
  adopt(win: BrowserWindow, details: Pick<HandlerDetails, "url" | "frameName">): void {
    const kind = popoutKindOf(details);
    if (!kind) { win.destroy(); return; }
    this.windows.set(kind, win);
    win.setMenuBarVisibility(false);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const keep = () => {
      clearTimeout(timer);
      timer = undefined;
      if (win.isDestroyed()) return;
      const bounds = win.getBounds();
      const last = this.saved[kind];
      if (last && last.x === bounds.x && last.y === bounds.y && last.width === bounds.width && last.height === bounds.height) return;
      this.saved[kind] = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      this.deps.save(kind, this.saved[kind]!);
    };
    const soon = () => { clearTimeout(timer); timer = setTimeout(keep, 300); };
    win.on("move", soon);
    win.on("resize", soon);
    win.on("moved", keep);
    win.on("resized", keep);
    win.on("close", keep);
    win.on("closed", () => {
      clearTimeout(timer);
      if (this.windows.get(kind) === win) this.windows.delete(kind);
    });
    // Owned windows go with the app window when it is minimized, but not when it is hidden (closed to the tray): they hide
    // with it then, and come back without taking the keys when it is shown again.
    const parent = this.deps.parent();
    let hiddenWithParent = false;
    const parentHidden = () => {
      if (win.isDestroyed() || !win.isVisible()) return;
      hiddenWithParent = true;
      win.hide();
    };
    const parentShown = () => {
      if (!hiddenWithParent || win.isDestroyed()) return;
      hiddenWithParent = false;
      win.showInactive();
    };
    parent?.on("hide", parentHidden);
    parent?.on("show", parentShown);
    win.once("closed", () => {
      if (parent && !parent.isDestroyed()) {
        parent.removeListener("hide", parentHidden);
        parent.removeListener("show", parentShown);
      }
    });
    if (kind === "shot" || this.deps.inactive) win.showInactive();
    else win.show();
  }
}
