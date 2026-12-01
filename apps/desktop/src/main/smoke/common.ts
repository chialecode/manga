import fs from "node:fs";
import path from "node:path";
import type { BrowserWindow, Event as ElectronEvent, WebContentsConsoleMessageEventParams } from "electron";
import type { MangaProductApp } from "@manga/app-core";
import { createId } from "@manga/contracts";
import { DRAWN, PICK, clickTestId, pressChord, trustedClick, waitFrames, waitUntil, waitWindowFullscreen } from "./driver.ts";

/** What every smoke flow shares: who calls, how a command is issued, how the evidence is written. */

export const actor = { kind: "user" as const, id: "desktop-user" };

export type FlowResult = Record<string, unknown> & { ok: boolean };
export type SmokeCall = ReturnType<typeof caller>;
export type SmokeObservation = { name: string; status: "passed" | "failed"; detail: unknown };

/** A command issued as the window's owner, with a fresh idempotency key unless one is given. */
export function caller(appService: MangaProductApp, grant: string) {
  return (commandId: string, input: Record<string, unknown>, key = createId("smoke")) => appService.call(actor, { commandId, idempotencyKey: key, input }, grant);
}

/** Issue a smoke command and unwrap its value, throwing a concise diagnostic if it fails. */
export async function callOk<T>(call: SmokeCall, commandId: string, input: Record<string, unknown>): Promise<T> {
  const result = await call(commandId, input);
  if (result.status !== "ok") throw new Error(`${commandId}: ${JSON.stringify(result.error ?? null).slice(0, 300)}`);
  return result.value as T;
}

/** Resolve a generated synthetic sample from a samples root's `manifest.json`, or null when unavailable. */
export function readSamplePath(root: string | undefined, id: string): string | null {
  if (!root) return null;
  const manifestFile = path.join(root, "manifest.json");
  if (!fs.existsSync(manifestFile)) return null;
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as { samples: Array<{ id: string; path: string; status: string }> };
  const entry = manifest.samples.find((item) => item.id === id && item.status === "generated");
  return entry ? path.join(root, entry.path) : null;
}

/** Resolve a required generated sample from `manifest.json`, throwing if absent. */
export function requireSamplePath(root: string, id: string): string {
  const found = readSamplePath(root, id);
  if (!found) throw new Error(`sample ${id} is not available`);
  return found;
}

/** Record named pass/fail smoke observations and mirror them to stderr. */
export function makeObserver(prefix: string, maxDetailChars = 700): {
  observations: SmokeObservation[];
  observe: (name: string, ok: boolean, detail: unknown) => boolean;
} {
  const observations: SmokeObservation[] = [];
  const observe = (name: string, ok: boolean, detail: unknown) => {
    observations.push({ name, status: ok ? "passed" : "failed", detail });
    console.error(`${prefix} ${name}: ${ok ? "ok" : "FAILED"} ${JSON.stringify(detail ?? null).slice(0, maxDetailChars)}`);
    return ok;
  };
  return { observations, observe };
}

/** Keep the renderer's actual error with the failing smoke step; Electron otherwise returns only "Script failed to execute". */
export async function js<T>(view: BrowserWindow, code: string): Promise<T> {
  let rendererError: string | undefined;
  const onMessage = (details: ElectronEvent<WebContentsConsoleMessageEventParams>) => {
    if (details.level === "error") rendererError = details.message.slice(0, 1000);
  };
  view.webContents.on("console-message", onMessage);
  try {
    return await view.webContents.executeJavaScript(code) as T;
  } catch (error) {
    const message = rendererError ?? (error instanceof Error ? error.message : String(error));
    throw new Error(`${message}; smoke script: ${code.slice(0, 240)}`, { cause: error });
  } finally {
    view.webContents.off("console-message", onMessage);
  }
}

/**
 * The window a tool window (A-149: 对话, 速记, the screenshot just taken, 加入粗剪) is drawn in: one of its own, a child of the app window, or
 * the app window itself when the page could not open one and drew it inside. `inner` asks for something in it as well. `null` when it is in
 * neither within the time.
 */
export async function popoutHost(view: BrowserWindow, testId: string, timeoutMs = 8000, inner?: string): Promise<BrowserWindow | null> {
  const selector = `[data-testid="${testId}"]${inner ? ` [data-testid="${inner}"]` : ""}`;
  const probe = `Boolean(document.querySelector(${JSON.stringify(selector)}))`;
  const started = Date.now();
  for (;;) {
    for (const child of view.getChildWindows()) {
      if (child.isDestroyed()) continue;
      if (await child.webContents.executeJavaScript(probe).catch(() => false)) return child;
    }
    if (await js<boolean>(view, probe)) return view;
    if (Date.now() - started > timeoutMs) return null;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Closes a tool window with its close button and waits until it is gone, from its own window or from the page. */
export async function closePopout(view: BrowserWindow, host: BrowserWindow, testId: string, closeTestId: string, timeoutMs = 3000): Promise<boolean> {
  if (!await clickTestId(host, closeTestId, 1500)) return false;
  if (host === view) return waitUntil(view, `!document.querySelector('[data-testid="${testId}"]')`, timeoutMs);
  const started = Date.now();
  while (!host.isDestroyed()) {
    if (Date.now() - started > timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

/** Poll a renderer expression until it is truthy; returns its value, or null on timeout. */
export async function until<T>(view: BrowserWindow, expression: string, timeoutMs = 15_000): Promise<T | null> {
  return js<T | null>(view, `new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      let value = null;
      try { value = (${expression}); } catch { value = null; }
      if (value) resolve(value);
      else if (Date.now() - started > ${timeoutMs}) resolve(null);
      else setTimeout(tick, 25);
    };
    tick();
  })`);
}

/**
 * A screenshot is evidence, not a pass condition: a hidden window only yields frames with stayAwake (Electron 44 rejects a plain
 * capture with UnknownVizError), so it is retried and then given up on, and the process always exits.
 *
 * A picture is only the page the walk is about when that page is on screen and has been painted: `mark` is the test id of the page's own element,
 * waited for as the observation waited for it, and two animation frames go by before the capture, so the picture is not the frame before the page.
 */
export async function capturePage(view: BrowserWindow, evidenceDir: string | undefined, name: string, mark?: string): Promise<void> {
  if (!evidenceDir) return;
  fs.mkdirSync(evidenceDir, { recursive: true });
  if (mark) await waitUntil(view, `${DRAWN}(${PICK}(${JSON.stringify(mark)}))`, 4000);
  // Two frames so the latest layout is painted. A window that is hidden or that Windows reports as covered gets no frames, and a capture then hands back
  // the last frame it drew (another page): the window is shown without taking the focus and repainted, and the wait is tried again; the wait is bounded.
  const painted = () => view.webContents.executeJavaScript("new Promise((resolve) => { setTimeout(() => resolve(false), 1000); requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))); })").catch(() => false) as Promise<boolean>;
  if (!(await painted())) {
    if (!view.isVisible()) view.showInactive();
    view.webContents.invalidate();
    if (!(await painted())) {
      console.error(`screenshot ${name}: the window gave no frames, so no picture was taken (it would show an earlier frame)`);
      return;
    }
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const png = await view.webContents.capturePage(undefined, { stayAwake: true });
      fs.writeFileSync(path.join(evidenceDir, name), png.toPNG());
      return;
    } catch (error) {
      if (attempt === 2) console.error(`screenshot ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
      else await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}

/** The dock (the Agent's column) is shown and switched to its Chat tab when needed so the composer is drawn when this answers true. */
export async function ensureDock(view: BrowserWindow): Promise<boolean> {
  const panelDrawn = `${DRAWN}(document.querySelector('[data-testid="shell-dock"] [data-testid="dock-panel"]'))`;
  const composerDrawn = `${DRAWN}(document.querySelector('[data-testid="shell-dock"] [data-testid="agent-composer"]'))`;
  if (!(await waitUntil(view, panelDrawn, 1500))) {
    await clickTestId(view, "shell-dock-toggle", 1500);
    if (!(await waitUntil(view, panelDrawn, 4000))) return false;
  }
  if (await waitUntil(view, composerDrawn, 300)) return true;
  const hasChatTab = await js<boolean>(view, `Boolean(document.querySelector('[data-testid="shell-dock"] [data-testid="dock-tab-chat"]'))`);
  if (hasChatTab) await clickTestId(view, "dock-tab-chat", 2000);
  return waitUntil(view, composerDrawn, 4000);
}

/** The first element whose test id starts with a prefix gets a click (a list row whose id is not known to the smoke). */
export async function clickFirst(view: BrowserWindow, prefix: string, timeoutMs = 4000): Promise<boolean> {
  return waitUntil(view, `(() => {
    const el = document.querySelector('[data-testid^="${prefix}"]');
    if (!el || el.disabled) return false;
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, cancelable: true }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, cancelable: true }));
    return true;
  })()`, timeoutMs);
}

/** The rail is there once the window has read its settings; wait until the active context host (or settings view) is mounted and settled. */
export async function toRail(view: BrowserWindow): Promise<boolean> {
  const ready = await waitUntil(view, `Boolean(document.querySelector('[data-testid="nav-home"]')) && Boolean(document.querySelector('[data-testid="context-host"][data-active="true"]') || document.querySelector('[data-testid="settings-area"]'))`, 10_000);
  if (ready) await waitFrames(view);
  return ready && await waitUntil(view, `Boolean(document.querySelector('[data-testid="nav-home"]'))`, 6000);
}

/**
 * Open a settings page the way a person does: the rail's settings entry (the settings view takes the window's place, the workspace stays mounted under it),
 * then the page's own entry in the view's directory.
 */
export async function openSettingsPage(view: BrowserWindow, page: string): Promise<boolean> {
  if (!(await clickTestId(view, "nav-settings"))) return false;
  if (!(await clickTestId(view, `settings-nav-${page}`))) return false;
  return waitUntil(view, `${DRAWN}(document.querySelector('[data-testid="settings-page-${page}"]'))`, 6000);
}

/** Back to the workspace from the settings view, with Alt + ← (it walks the pages visited, and the first page leaves; A-136); true once the settings view is gone. */
export async function leaveSettings(view: BrowserWindow): Promise<boolean> {
  for (let step = 0; step < 14; step += 1) {
    if (!(await js<boolean>(view, `Boolean(document.querySelector('[data-testid="settings-area"]'))`))) return true;
    await pressChord(view, "Left", ["alt"]);
    await waitFrames(view);
  }
  return waitUntil(view, `!document.querySelector('[data-testid="settings-area"]')`, 3000);
}

/**
 * Full screen the way a person asks for it: a real click on the reader's button must put the page and the window into full
 * screen, the reader must fill the screen, and Esc must bring everything back. `rootTestId` is the element that goes full screen.
 */
export async function fullscreenRoundTrip(view: BrowserWindow, input: { button: string; root: string; evidenceDir?: string; shot?: string }): Promise<FlowResult> {
  const wasFull = view.isFullScreen();
  const clicked = await trustedClick(view, input.button);
  const entered = clicked && await waitUntil(view, `document.fullscreenElement !== null`, 4000);
  await waitFrames(view, 3);
  const windowFull = entered && await waitWindowFullscreen(view, true);
  const state = await js<{ element: string | null; rootBox: { width: number; height: number } | null; inner: { width: number; height: number }; pressed: string | null }>(view, `(() => {
    const root = document.querySelector('[data-testid="${input.root}"]');
    const box = root ? root.getBoundingClientRect() : null;
    return {
      element: document.fullscreenElement ? (document.fullscreenElement.getAttribute("data-testid") ?? document.fullscreenElement.tagName) : null,
      rootBox: box ? { width: Math.round(box.width), height: Math.round(box.height) } : null,
      inner: { width: window.innerWidth, height: window.innerHeight },
      pressed: document.querySelector('[data-testid="${input.button}"]')?.getAttribute("aria-pressed") ?? null,
    };
  })()`);
  if (input.shot) await capturePage(view, input.evidenceDir, input.shot);
  // Within a pixel of the screen on both axes: the reader is the full-screen element, not a small box inside it.
  const fills = Boolean(state.rootBox) && Math.abs(state.rootBox!.width - state.inner.width) <= 1 && Math.abs(state.rootBox!.height - state.inner.height) <= 1;
  const { restored, leftBy } = await exitScreenFullscreen(view, wasFull, input.button);
  return { ok: Boolean(entered) && windowFull && fills && restored, entered: Boolean(entered), windowFull, fills, restored, leftBy, state };
}

/** Esc leaves the browser first, then the native window. A lagging native exit must never trigger a click that enters fullscreen again. */
export async function exitScreenFullscreen(view: BrowserWindow, wasFull: boolean, button: string): Promise<{ left: boolean; restored: boolean; leftBy: string }> {
  view.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  view.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
  let left = await waitUntil(view, `document.fullscreenElement === null`, 3000);
  let leftBy = "escape";
  if (!left) {
    await trustedClick(view, button);
    left = await waitUntil(view, `document.fullscreenElement === null`, 3000);
    leftBy = "button";
  }
  const restored = left && await waitWindowFullscreen(view, wasFull);
  await waitFrames(view, 3);
  return { left, restored, leftBy };
}
