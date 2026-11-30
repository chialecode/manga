import fs from "node:fs";
import path from "node:path";

/**
 * The record the running app keeps about its main window, read by `stage install-dev` (A-139): it waits while the person can
 * see the window and installs at once while MANGA Dev is in the tray. The app's own word is right even where the installer cannot
 * see the person's desktop, and other windows of the process (the recording pill) do not count as the person using MANGA.
 */
export const RUNTIME_WINDOW_FILE = "runtime-window.json";

export type RuntimeWindowState = { pid: number; windowOpen: boolean; updatedAt: string };

/** Writes the record through a temporary file renamed over it, so a reader never sees half of it. Best effort. */
export function writeRuntimeWindowState(runtimeDir: string, windowOpen: boolean, pid: number = process.pid, now: Date = new Date()): void {
  const file = path.join(runtimeDir, RUNTIME_WINDOW_FILE);
  const tmp = `${file}.${pid}.tmp`;
  try {
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify({ pid, windowOpen, updatedAt: now.toISOString() } satisfies RuntimeWindowState)}\n`);
    fs.renameSync(tmp, file);
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
}

/** Removes the record when this process wrote it (a newer instance's record stays). */
export function clearRuntimeWindowState(runtimeDir: string, pid: number = process.pid): void {
  const file = path.join(runtimeDir, RUNTIME_WINDOW_FILE);
  try {
    const current = JSON.parse(fs.readFileSync(file, "utf8")) as { pid?: unknown };
    if (current.pid === pid) fs.rmSync(file, { force: true });
  } catch {
    // absent or unreadable: nothing of ours to remove
  }
}

type FollowedWindow = {
  isVisible(): boolean;
  isDestroyed(): boolean;
  on(event: "show" | "hide" | "closed", listener: () => void): unknown;
  removeListener(event: "show" | "hide" | "closed", listener: () => void): unknown;
};

/**
 * Keeps the record in step with the main window: open from the moment it is shown until it is hidden to the tray or closed. A
 * minimized window is still shown (the person can bring it back from the taskbar), so it stays open. Returns a function that stops
 * following the window.
 */
export function followMainWindow(win: FollowedWindow, write: (windowOpen: boolean) => void): () => void {
  let shown = !win.isDestroyed() && win.isVisible();
  let last: boolean | null = null;
  const report = () => {
    if (last === shown) return;
    last = shown;
    write(shown);
  };
  const onShow = () => { shown = true; report(); };
  const onHide = () => { shown = false; report(); };
  win.on("show", onShow);
  win.on("hide", onHide);
  win.on("closed", onHide);
  report();
  return () => {
    win.removeListener("show", onShow);
    win.removeListener("hide", onHide);
    win.removeListener("closed", onHide);
  };
}
