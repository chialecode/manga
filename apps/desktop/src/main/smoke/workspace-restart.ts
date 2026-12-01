import fs from "node:fs";
import path from "node:path";
import { app, ipcMain, type BrowserWindow } from "electron";
import { clickTestId, closeTabs, openFromShelf, openLibrary, openProjectsPage, pointerClick, pressKey, railTo, showTab, sleep, tabsOf, waitDrawn, waitForTestId, waitFrames, waitUntil, type TabFact } from "./driver.ts";
import { js, leaveSettings, toRail, type caller, type FlowResult } from "./common.ts";
import { chooseMenu, hostFacts, settledHost, waitContext } from "./workspace-walk.ts";
import { hideRailIcon, railHidden, railOrder } from "./rail-walk.ts";
import type { Observation } from "./window-walk.ts";

/**
 * What a restart and an upgrade leave of the workspace, in the packaged window (AT-110, plan 4.8, 7).
 *
 * `prepareRestart` ends the window walk: it puts two contexts into a known shape by the same menus and clicks a person uses, waits for the saves to reach the
 * library and writes down what the window showed. `runRestartSmoke` is the next start of the same Profile and compares: the context the window was left in,
 * the tabs of each context in order with the one in front, the columns, and a reader that really opens from its restored tab. `runMigratedSmoke` starts on
 * a synthetic v11 library of the two-mode shell (tests/helpers/legacy-v11.ts), made before the application had ever seen it, and checks that the
 * conversations and the open resources are where plan 4.8 puts them.
 */


/**
 * The reader's tab brought to the front with a real click. A window that has just come back on a display with another scale factor maps injected input
 * with the old one for a while (a click meant for 835 arrives at 669, written down in `bringForward` when it happened); then the tab is pressed in the
 * page, which is what this check is about (the restored tab shows its content), and the miss is written down as such.
 */
async function bringReaderForward(view: BrowserWindow, detail: Record<string, unknown>): Promise<boolean> {
  if (await showTab(view, { kind: "reader" })) return true;
  const pressed = await js<boolean>(view, `(() => {
    const host = document.querySelector('[data-testid="context-host"][data-active="true"]');
    const chip = host && [...host.querySelectorAll('[data-testid="tab"][data-kind="reader"]')].find((item) => !item.closest("[data-hidden-layer]"));
    if (!chip) return false;
    const b = chip.getBoundingClientRect();
    chip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: b.x + 10, clientY: b.y + b.height / 2 }));
    return true;
  })()`);
  const front = pressed && await waitUntil(view, `document.querySelector('[data-testid="context-host"][data-active="true"] [data-testid="tab"][data-kind="reader"][data-focused="true"]')`, 3000);
  detail.injectedClickMissed = { pressedInPage: pressed, front };
  return Boolean(front);
}

export const RESTART_OBSERVATION = "workspace-restart";
export const MIGRATED_OBSERVATION = "migrated-profile";
export const CLOSED_OBSERVATION = "close-saves-layout";

type Call = ReturnType<typeof caller>;
type Shape = { key: string; columns: number; tabs: Array<{ kind: string; title: string }>; focused: { kind: string; title: string } | null };
type Snapshot = {
  prepared: boolean; active: string; contexts: Shape[]; persisted: Array<{ key: string; kinds: string[]; focusedKind: string | null; preset: string }>; problems: string[];
  /** The comic view was turned to rows before the quit (AT-126). */
  comicRows?: boolean;
  /** The icons taken out of the rail before the quit, and the icons the rail drew then. */
  rail?: { hidden: string[]; icons: string[]; settingsPage: string | null };
};

const SNAPSHOT_FILE = "workspace-restart.json";
const CLOSED_FILE = "workspace-closed.json";

const shapeOf = async (view: BrowserWindow, key: string): Promise<Shape> => {
  const facts = await hostFacts(view);
  const chips = await tabsOf(view);
  const focused = chips.find((chip) => chip.focused);
  return { key, columns: facts?.columns ?? 0, tabs: chips.map((chip: TabFact) => ({ kind: chip.kind, title: chip.title })), focused: focused ? { kind: focused.kind, title: focused.title } : null };
};

const sameShape = (a: Shape, b: Shape) => a.columns === b.columns && JSON.stringify(a.tabs) === JSON.stringify(b.tabs) && JSON.stringify(a.focused) === JSON.stringify(b.focused);

/** The state the library holds for a context, as the window has saved it. */
async function persistedOf(call: Call, key: string) {
  const got = (await call("workspace.loadContext", { contextId: key || null })).value as { state?: { tabs?: Array<{ id: string; kind: string }>; focusedTab?: string | null; preset?: string } } | undefined;
  const tabs = got?.state?.tabs ?? [];
  return { key, kinds: tabs.map((tab) => tab.kind), focusedKind: tabs.find((tab) => tab.id === got?.state?.focusedTab)?.kind ?? null, preset: String(got?.state?.preset ?? "") };
}

/** Called when the window walk is over: the shape the next start has to find. */
export async function prepareRestart(env: { view: BrowserWindow; call: Call; observe: (name: string, ok: boolean, detail: unknown) => boolean; logsDir: string; novelId: string | null; projectId: string }): Promise<void> {
  const { view, call, logsDir, novelId, projectId } = env;
  const problems: string[] = [];
  await toRail(view);
  await closeTabs(view, "all");
  // 最近: the library and a book side by side.
  if (!(await clickTestId(view, "context-open-recent", 5000)) || !(await waitContext(view, ""))) problems.push("the window did not go to 最近");
  await closeTabs(view, "all");
  const opened = novelId ? await openFromShelf(view, "novel", novelId, 10_000, []) : false;
  if (!opened) problems.push("the book did not open in 最近");
  if (!(await openLibrary(view, 4000))) problems.push("the library did not open in 最近");
  await clickTestId(view, "layout-menu", 3000);
  if (!(await clickTestId(view, "layout-two", 3000))) problems.push("the two-column layout was not offered");
  for (let i = 0; i < 40; i += 1) {
    const p = await persistedOf(call, "");
    if (p.preset === "two" && p.kinds.includes("reader") && p.kinds.includes("library")) break;
    await sleep(50); // real time: poll until debounced two-column layout of recent context saves to store
  }
  // The project: its own page, in one column, and the window is left in it.
  if (!(await clickTestId(view, `context-open-${projectId}`, 5000)) || !(await waitContext(view, projectId))) problems.push("the window did not go to the project");
  await closeTabs(view, "all");
  await openProjectsPage(view, 4000);
  await waitUntil(view, `document.querySelector('[data-testid="context-host"][data-active="true"] [data-testid="tab"][data-kind="project"]')`, 6000);
  for (let i = 0; i < 40; i += 1) {
    const p = await persistedOf(call, projectId);
    if (p.kinds.length === 1 && p.kinds[0] === "project") break;
    await sleep(50); // real time: poll until debounced project context layout saves to store
  }
  const contexts = [await shapeOf(view, projectId)];
  if (await clickTestId(view, "context-open-recent", 5000) && await waitContext(view, "")) contexts.unshift(await shapeOf(view, ""));
  if (await clickTestId(view, `context-open-${projectId}`, 5000)) await waitContext(view, projectId);
  await waitFrames(view, 2);
  const active = (await hostFacts(view))?.key ?? "";
  const persisted = [await persistedOf(call, ""), await persistedOf(call, projectId)];
  for (const shape of contexts) {
    const saved = persisted.find((row) => row.key === shape.key);
    if (!saved || JSON.stringify(saved.kinds.slice().sort()) !== JSON.stringify(shape.tabs.map((tab) => tab.kind).sort())) problems.push(`the saved tabs of ${shape.key || "最近"} are not the tabs on screen`);
  }
  const recent = contexts.find((shape) => shape.key === "");
  if (!recent || recent.columns !== 2 || !recent.tabs.some((tab) => tab.kind === "reader") || !recent.tabs.some((tab) => tab.kind === "library")) problems.push("最近 was not left with a book and the library in two columns");
  const project = contexts.find((shape) => shape.key === projectId);
  if (!project || !project.tabs.some((tab) => tab.kind === "project")) problems.push("the project was not left with its page");
  if (active !== projectId) problems.push("the window was not left in the project");
  // The comic view as rows, to be found so after the restart (AT-126).
  await railTo(view, "comic");
  await clickTestId(view, "sidebar-display", 3000);
  const comicRows = await waitUntil(view, `document.querySelector('[data-testid="sidebar-display"]')?.getAttribute("data-display") === "list"`, 2000);
  if (!comicRows) problems.push("the comic view could not be turned to rows");
  await railTo(view, "home");
  await waitFrames(view, 2);
  // An icon taken out of the rail with its menu is still out at the next start (A-99); the shell kept it, and "…" lists it.
  const iconsAll = await railOrder(view);
  if (!(await hideRailIcon(view, "whiteboard"))) problems.push("the whiteboard icon could not be taken out of the rail");
  const shell = (await call("settings.getShell", {})).value as { rail?: { settingsPage?: string | null } } | undefined;
  const rail = { hidden: await railHidden(call), icons: await railOrder(view), settingsPage: shell?.rail?.settingsPage ?? null };
  if (!rail.settingsPage) problems.push("the shell kept no settings page after the walk went through them");
  if (JSON.stringify(rail.hidden) !== JSON.stringify(["whiteboard"]) || rail.icons.length !== iconsAll.length - 1) problems.push(`the rail is ${JSON.stringify(rail.icons)} with ${JSON.stringify(rail.hidden)} kept as out`);
  const snapshot: Snapshot = { prepared: problems.length === 0, active, contexts, persisted, problems, comicRows, rail };
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(path.join(logsDir, SNAPSHOT_FILE), `${JSON.stringify(snapshot, null, 2)}\n`);
  env.observe("workspace-restart-prepared", problems.length === 0, { problems, contexts: contexts.map((shape) => ({ key: shape.key ? "project" : "recent", columns: shape.columns, tabs: shape.tabs.length })) });
}

/** The next start of the Profile the window walk used. */
export async function runRestartSmoke(input: { view: BrowserWindow; call: Call; logsDir: string }): Promise<FlowResult & { observations: Observation[] }> {
  const { view, call, logsDir } = input;
  const file = path.join(logsDir, SNAPSHOT_FILE);
  const observations: Observation[] = [];
  const observe = (name: string, ok: boolean, detail: unknown) => {
    observations.push({ name, status: ok ? "passed" : "failed", detail });
    console.error(`restart ${name}: ${ok ? "ok" : "FAILED"} ${JSON.stringify(detail ?? null).slice(0, 700)}`);
    return ok;
  };
  if (!fs.existsSync(file)) { observe(RESTART_OBSERVATION, false, { reason: "the walk before the restart left no record" }); return { ok: false, observations }; }
  const before = JSON.parse(fs.readFileSync(file, "utf8")) as Snapshot;
  const problems: string[] = [];
  const detail: Record<string, unknown> = {};
  if (!before.prepared) problems.push(`the state before the restart was not the one prepared (${before.problems.join("; ")})`);
  await toRail(view);
  // The window comes back in the context it was left in, with that context's tabs.
  const activeRestored = await waitContext(view, before.active, 10_000);
  detail.activeRestored = activeRestored;
  if (!activeRestored) problems.push("the window did not come back in the context it was left in");
  const now: Shape[] = [];
  let at = before.active;
  for (const wanted of before.contexts) {
    if (wanted.key !== at) {
      const switched = await clickTestId(view, wanted.key ? `context-open-${wanted.key}` : "context-open-recent", 5000) && await waitContext(view, wanted.key);
      if (!switched) { problems.push(`${wanted.key ? "the project" : "最近"} could not be opened after the restart`); continue; }
      at = wanted.key;
    }
    await waitUntil(view, `document.querySelector('[data-testid="context-host"][data-active="true"] [data-testid="tab"]')`, 4000);
    await waitFrames(view, 2);
    const shape = await shapeOf(view, wanted.key);
    now.push(shape);
    if (!sameShape(wanted, shape)) problems.push(`${wanted.key ? "the project's" : "最近's"} tabs are not as they were (${JSON.stringify(shape.tabs.map((tab) => tab.kind))}, ${shape.columns} columns, in front ${shape.focused?.kind ?? "nothing"})`);
  }
  detail.contexts = now.map((shape) => ({ key: shape.key ? "project" : "recent", columns: shape.columns, tabs: shape.tabs.map((tab) => tab.kind), focused: shape.focused?.kind ?? null }));
  // The saved state is the same as it was before the quit.
  const persisted = [await persistedOf(call, ""), await persistedOf(call, before.active || "")];
  for (const row of before.persisted) {
    const got = persisted.find((item) => item.key === row.key) ?? await persistedOf(call, row.key);
    if (JSON.stringify(got) !== JSON.stringify(row)) problems.push(`the saved state of ${row.key ? "the project" : "最近"} changed over the restart`);
  }
  // A tab that was not in front is brought up and shows its content, not an empty panel.
  const recent = before.contexts.find((shape) => shape.key === "");
  if (recent) {
    if (!(await clickTestId(view, "context-open-recent", 5000)) || !(await waitContext(view, ""))) problems.push("最近 could not be opened to show its reader");
    // The events the page gets from the click and the tab in focus after it, written down in case the tab does not come forward.
    else if (!(await js(view, `(() => {
      window.__walkClicks = [];
      const focused = () => document.querySelector('[data-testid="context-host"][data-active="true"] [data-testid="tab"][data-focused="true"]')?.getAttribute("data-kind") ?? "-";
      for (const type of ["pointerdown", "mousedown", "pointerup", "click"]) document.addEventListener(type, (event) => window.__walkClicks.push(type + ":" + (event.target?.getAttribute?.("data-testid") ?? event.target?.className?.toString().slice(0, 30) ?? "?") + ":" + focused() + "@" + Math.round(event.clientX) + "," + Math.round(event.clientY)), true);
      new MutationObserver(() => window.__walkClicks.push("focus:" + focused())).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-focused"] });
      return true;
    })()`)) || !(await settledHost(view)) || !(await bringReaderForward(view, detail))) {
      problems.push("the book's tab could not be brought forward");
      detail.bringForward = await js(view, `(() => {
        const host = document.querySelector('[data-testid="context-host"][data-active="true"]');
        const chips = [...(host?.querySelectorAll('[data-testid="tab"]') ?? [])].map((chip) => {
          const b = chip.getBoundingClientRect();
          const x = Math.round(b.left + Math.min(b.width / 2, 40)), y = Math.round(b.top + b.height / 2);
          const at = document.elementFromPoint(x, y);
          return { kind: chip.getAttribute("data-kind"), focused: chip.getAttribute("data-focused"), hidden: Boolean(chip.closest("[data-hidden-layer]")), x, y, at: at ? (at.getAttribute("data-testid") ?? at.tagName) : null, onChip: Boolean(at && chip.contains(at)) };
        });
        return { chips, events: window.__walkClicks.slice(0, 30), hasFocus: document.hasFocus(), inner: [window.innerWidth, window.innerHeight], dpr: window.devicePixelRatio, zoom: document.documentElement.style.zoom || getComputedStyle(document.documentElement).zoom };
      })()`);
    }
    else {
      const body = await waitForTestId(view, "reading-body", "data-present", null, 15_000);
      detail.readerBody = body;
      if (!body) problems.push("the book did not open from its restored tab");
    }
    // Each view has its own layout after the restart (AT-130): the novels' view holds the book and not the home's other tabs, the home still holds all of them in two columns.
    await railTo(view, "novel");
    await waitUntil(view, `Boolean(document.querySelector('[data-testid="context-host"][data-active="true"] [data-testid="view-dock"][data-view="novel"] [data-testid="tab"]'))`, 4000);
    await waitFrames(view, 2);
    const novelTabs = (await tabsOf(view)).map((tab) => tab.kind);
    const novelMain = await js<string | null>(view, `document.querySelector('[data-testid="context-host"][data-active="true"] [data-testid="view-dock"]')?.getAttribute("data-view") ?? null`);
    await railTo(view, "home");
    await waitUntil(view, `Boolean(document.querySelector('[data-testid="context-host"][data-active="true"] [data-testid="view-dock"][data-view="home"] [data-testid="tab"]'))`, 4000);
    await waitFrames(view, 2);
    const homeNow = await shapeOf(view, "");
    detail.views = { novelMain, novelTabs, homeColumns: homeNow.columns, homeTabs: homeNow.tabs.map((tab) => tab.kind) };
    if (novelMain !== "novel" || !novelTabs.includes("reader") || novelTabs.length >= recent.tabs.length) problems.push(`after the restart the novels' view shows ${novelMain} with ${JSON.stringify(novelTabs)}, not its own part of the ${recent.tabs.length} tabs of the home`);
    if (homeNow.columns !== recent.columns || homeNow.tabs.length !== recent.tabs.length) problems.push(`after the restart the home has ${homeNow.columns} columns with ${homeNow.tabs.length} tabs, it was left with ${recent.columns} and ${recent.tabs.length}`);
  }
  // The view turned to rows is rows after the restart.
  if (before.comicRows) {
    await railTo(view, "comic");
    await waitUntil(view, `document.querySelector('[data-testid="sidebar-display"]')?.getAttribute("data-display") === "list"`, 3000);
    const display = await js<string | null>(view, `document.querySelector('[data-testid="sidebar-display"]')?.getAttribute("data-display") ?? null`);
    detail.comicDisplay = display;
    if (display !== "list") problems.push(`after the restart the comic view is ${display}, it was left as rows`);
    await railTo(view, "home");
  }
  // The icon that was taken out of the rail is still out, "…" lists it with its pin, and the pin puts it back where it was.
  if (before.rail) {
    const icons = await railOrder(view);
    const kept = await railHidden(call);
    detail.rail = { icons: icons.length, kept };
    if (JSON.stringify(icons) !== JSON.stringify(before.rail.icons) || JSON.stringify(kept) !== JSON.stringify(before.rail.hidden)) problems.push(`after the restart the rail is ${JSON.stringify(icons)} with ${JSON.stringify(kept)} out, as it was before: ${JSON.stringify(before.rail.icons)}`);
    // The settings come up on the page that was used last (the shell kept it), outside any project's tabs; leaving them goes back to the context.
    const tabsIn = (await tabsOf(view)).map((tab) => tab.id).join(",");
    await pointerClick(view, "nav-settings", 3000);
    const settingsIn = await waitDrawn(view, "settings-area", 4000);
    const page = await js<string | null>(view, `document.querySelector('[data-testid="settings-area"]')?.getAttribute("data-page") ?? null`);
    await leaveSettings(view);
    detail.settingsPage = page;
    if (!settingsIn || page !== before.rail.settingsPage || (await tabsOf(view)).map((tab) => tab.id).join(",") !== tabsIn) problems.push(`after the restart the settings came up ${settingsIn ? `on ${page}, not on ${before.rail.settingsPage}` : "not at all"}, or left tabs changed`);
    if (!(await pointerClick(view, "rail-more", 3000)) || !(await waitDrawn(view, "rail-pin-whiteboard", 3000))) problems.push('"…" does not list the icon that was taken out');
    else {
      await pointerClick(view, "rail-pin-whiteboard", 3000);
      if (!(await waitDrawn(view, "nav-whiteboard", 3000))) problems.push("the pin did not put the icon back after the restart");
      await pressKey(view, "Escape");
    }
  }
  observe(RESTART_OBSERVATION, problems.length === 0, { problems, ...detail });
  return { ok: observations.every((row) => row.status === "passed"), observations };
}

type Closing = { key: string; from: string; to: string; storedBeforeClose: string; answeredMs: number | null; closedMs: number | null; problems: string[] };

/**
 * The real close of the window (AT-128, plan 4.8): it ends the restart phase, after its report is written. The layout of the context in front is changed and
 * the window is closed 60 ms later, inside the page's own pause before it saves, through the window's own `close` (`apps/desktop/src/main/index.ts`): the
 * save that reaches the library is the one the close asked for. The quit that follows the last window is held so the record is written; the caller exits.
 * `runClosedSmoke` is the next start of the Profile and finds the new layout.
 */
export async function closeForReal(input: { view: BrowserWindow; call: Call; logsDir: string }): Promise<void> {
  const { view, call, logsDir } = input;
  const problems: string[] = [];
  await railTo(view, "home");
  // Whatever the phase changed last has been saved by the usual pause.
  await sleep(600); // real time: wait past renderer layout save debounce before changing layout
  const key = (await hostFacts(view))?.key ?? "";
  const from = (await persistedOf(call, key)).preset;
  const to = from === "single" ? "two" : "single";
  if (!(await chooseMenu(view, "layout-menu", `layout-${to}`))) problems.push(`the layout ${to} could not be chosen`);
  await sleep(60); // real time: 60 ms window between layout change and window.close() inside debounce window
  // Not yet saved by the pause: otherwise this would not show that the close saves.
  const storedBeforeClose = (await persistedOf(call, key)).preset;
  // The person here chose that the close button quits (A-136); with the default it would put the window into the tray instead.
  await call("settings.setShell", { window: { closeToTray: false } });
  const contents = view.webContents;
  app.once("will-quit", (event) => event.preventDefault());
  const closing = await new Promise<{ answeredMs: number | null; closedMs: number | null }>((resolve) => {
    const started = Date.now();
    let answeredMs: number | null = null;
    const onSaved = (event: Electron.IpcMainEvent) => { if (event.sender === contents && answeredMs === null) answeredMs = Date.now() - started; };
    const finish = (closedMs: number | null) => { clearTimeout(timer); ipcMain.removeListener("manga:saved", onSaved); resolve({ answeredMs, closedMs }); };
    const timer = setTimeout(() => finish(null), 5000);
    ipcMain.on("manga:saved", onSaved);
    view.once("closed", () => finish(Date.now() - started));
    view.close();
  });
  const record: Closing = { key, from, to, storedBeforeClose, ...closing, problems };
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(path.join(logsDir, CLOSED_FILE), `${JSON.stringify(record, null, 2)}\n`);
  console.error(`restart close-for-real: ${JSON.stringify(record)}`);
}

/** The start after the real close: the window and the library hold the layout chosen 60 ms before the window was closed. */
export async function runClosedSmoke(input: { view: BrowserWindow; call: Call; logsDir: string }): Promise<FlowResult & { observations: Observation[] }> {
  const { view, call, logsDir } = input;
  const observations: Observation[] = [];
  const observe = (name: string, ok: boolean, detail: unknown) => {
    observations.push({ name, status: ok ? "passed" : "failed", detail });
    console.error(`closed ${name}: ${ok ? "ok" : "FAILED"} ${JSON.stringify(detail ?? null).slice(0, 700)}`);
    return ok;
  };
  const file = path.join(logsDir, CLOSED_FILE);
  if (!fs.existsSync(file)) { observe(CLOSED_OBSERVATION, false, { reason: "the restart phase left no record of closing its window" }); return { ok: false, observations }; }
  const before = JSON.parse(fs.readFileSync(file, "utf8")) as Closing;
  const problems = [...before.problems];
  if (before.storedBeforeClose !== before.from) problems.push(`the layout was already stored as ${before.storedBeforeClose} before the close; the check shows nothing`);
  if (before.answeredMs === null) problems.push("the close did not ask the page to save, or the page did not answer");
  if (before.closedMs === null) problems.push("the window did not close within 5 s");
  else if (before.answeredMs !== null && before.closedMs < before.answeredMs) problems.push("the window closed before the page answered");
  else if (before.closedMs > 1500 + 500) problems.push(`the window took ${before.closedMs} ms to close`);
  await toRail(view);
  const back = await waitContext(view, before.key, 10_000);
  if (!back) problems.push("the window did not come back in the context it was closed in");
  await waitUntil(view, `document.querySelector('[data-testid="context-host"][data-active="true"] [data-testid="view-dock"]')`, 4000);
  await waitFrames(view, 2);
  const stored = (await persistedOf(call, before.key)).preset;
  const columns = (await hostFacts(view))?.columns ?? 0;
  if (stored !== before.to) problems.push(`the layout chosen just before the close is stored as ${stored}, not ${before.to}`);
  if (before.to === "single" && columns !== 1) problems.push(`the window shows ${columns} columns after the start, not the single column chosen before the close`);
  observe(CLOSED_OBSERVATION, problems.length === 0, { problems, from: before.from, to: before.to, answeredMs: before.answeredMs, closedMs: before.closedMs, stored, columns });
  return { ok: observations.every((row) => row.status === "passed"), observations };
}

/** The synthetic v11 library of tests/helpers/legacy-v11.ts, started on by the application for the first time. */
export async function runMigratedSmoke(input: { view: BrowserWindow; call: Call; dataDir: string }): Promise<FlowResult & { observations: Observation[] }> {
  const { view, call, dataDir } = input;
  const observations: Observation[] = [];
  const observe = (name: string, ok: boolean, detail: unknown) => {
    observations.push({ name, status: ok ? "passed" : "failed", detail });
    console.error(`migrated ${name}: ${ok ? "ok" : "FAILED"} ${JSON.stringify(detail ?? null).slice(0, 700)}`);
    return ok;
  };
  const problems: string[] = [];
  const detail: Record<string, unknown> = {};
  const rows = async (contextId: string | null) => ((await call("workspace.sessions", { contextId })).value as Array<{ sessionId: string; title: string; kind: string; contextId: string | null }> | undefined) ?? [];
  await toRail(view);

  // The library is v12 and the version before it was kept whole beside it, once.
  const backups = fs.readdirSync(dataDir).filter((name) => name.includes("premigrate"));
  detail.backups = backups.length;
  if (backups.length !== 1 || backups[0] !== "manga.sqlite.premigrate-v11") problems.push(`${backups.length} backups beside the library, not the one of v11`);

  // The window opens in the project the person was working in (the shell preference kept it), with the project's page as its tab.
  const inProject = await waitContext(view, "proj-a", 10_000);
  detail.startedInProject = inProject;
  if (!inProject) problems.push("the window did not open in the project the person was working in");
  else {
    const projectTabMounted = await waitUntil(view, `document.querySelector('[data-testid="context-host"][data-active="true"] [data-testid="tab"]')`, 4000);
    if (!projectTabMounted) problems.push("the project tab did not mount in the active context host");
    const tabs = await tabsOf(view);
    detail.projectTabs = tabs.map((tab) => tab.kind);
    if (tabs.length !== 1 || tabs[0]!.kind !== "project" || !tabs[0]!.title.includes("项目甲")) problems.push(`the project's tabs are ${JSON.stringify(tabs.map((tab) => `${tab.kind}:${tab.title}`))}, not its page`);
  }
  // The columns of the entertainment mode were kept: the sidebar 300 wide and the dock folded.
  const columns = await js<{ sidebar: number | null; dock: boolean }>(view, `({ sidebar: document.querySelector('[data-testid="shell-sidebar"]')?.getBoundingClientRect().width ?? null, dock: Boolean(document.querySelector('[data-testid="shell-dock"]')?.getClientRects().length) })`);
  detail.columns = columns;
  if (columns.sidebar === null || Math.abs(columns.sidebar - 300) > 3) problems.push(`the sidebar is ${columns.sidebar === null ? "gone" : Math.round(columns.sidebar)}px wide, not the 300 the old layout kept`);
  if (columns.dock) problems.push("the dock is open although the old layout had folded it");

  // Conversations: those with turns and the general and project ones stay, the two of one target in two modes are one and a general conversation, the
  // project's belong to it; the bound conversations without a single turn are cleaned on the way to v18 (domain model, Schema v18), like the unit test of
  // the same library (`tests/library/schema-v12-migration.test.ts`).
  const recent = await rows(null);
  const projectA = await rows("proj-a");
  const projectB = await rows("proj-b");
  const byId = (list: typeof recent, id: string) => list.find((row) => row.sessionId === id);
  detail.counts = { recent: recent.length, projectA: projectA.length, projectB: projectB.length };
  if (recent.length !== 4 || projectA.length !== 1 || projectB.length !== 1) problems.push(`conversations by context are ${recent.length}, ${projectA.length}, ${projectB.length}, not 4, 1, 1`);
  const older = byId(recent, "ses-cre-res");
  if (!older || older.kind !== "shared" || older.title !== "书（工作）（原工作模式）") problems.push("the older conversation of the book is not a general conversation that says where it came from");
  if (!byId(recent, "ses-work-ent") || !byId(recent, "ses-shared-ent") || !byId(recent, "ses-shared-cre")) problems.push("a general conversation of the old library is gone");
  if (!byId(projectA, "ses-proj-a") || !byId(projectB, "ses-proj-b")) problems.push("a project lost its own conversation");
  const kept = [...recent, ...projectA, ...projectB].map((row) => row.sessionId);
  const empty = ["ses-ent-res", "ses-closed-res", "ses-work-cre", "ses-note"].filter((id) => kept.includes(id));
  if (empty.length) problems.push(`bound conversations without a turn are still listed: ${empty.join(", ")}`);

  // In 最近: the book that was open comes back as a tab, and the conversations are on the sidebar.
  if (!(await clickTestId(view, "context-open-recent", 5000)) || !(await waitContext(view, ""))) problems.push("最近 could not be opened");
  else {
    const projectTabMounted = await waitUntil(view, `document.querySelector('[data-testid="context-host"][data-active="true"] [data-testid="tab"]')`, 4000);
    if (!projectTabMounted) problems.push("the project tab did not mount in the active context host");
    const tabs = await tabsOf(view);
    detail.recentTabs = tabs.map((tab) => `${tab.kind}`);
    const book = tabs.find((tab) => tab.kind === "reader");
    if (tabs.length !== 1 || !book || !book.title.includes("旧库作品")) problems.push(`最近 has ${JSON.stringify(tabs.map((tab) => `${tab.kind}:${tab.title}`))}, not the book that was open`);
    const listed = await js<string[]>(view, `[...document.querySelectorAll('[data-testid="sidebar-recent"] [data-testid^="session-open-"]')].map((el) => el.getAttribute("data-testid").slice("session-open-".length))`);
    detail.sidebarRows = listed.length;
    for (const id of ["ses-cre-res", "ses-shared-cre"]) if (!listed.includes(id) && !(await rows(null)).some((row) => row.sessionId === id)) problems.push(`${id} is not among the conversations of 最近`);
    // The book opens from its tab and the position it had in the old library is where it is read (percent and place were moved to 最近).
    if (book && await showTab(view, { kind: "reader" })) {
      const body = await waitForTestId(view, "reading-body", "data-present", null, 15_000);
      detail.bookOpens = body;
      if (!body) problems.push("the book did not open from the tab the old library's rail became");
    }
  }
  // Positions: the same rows, now the positions of 最近, and the second resource keeps its 40 percent.
  const position = (await call("progress.get", { contextId: null, resourceId: "res-legacy-2" })).value as { percent?: number } | undefined;
  detail.secondPercent = position?.percent ?? null;
  if (!position || Math.abs((position.percent ?? 0) - 0.4) > 1e-9) problems.push(`the second resource's position is ${position?.percent ?? "gone"}, not 0.4`);
  const noneInProject = (await call("progress.get", { contextId: "proj-a", resourceId: "res-legacy-2" })).value as { percent?: number } | undefined;
  if (noneInProject && (noneInProject.percent ?? 0) > 0) problems.push("a position of 最近 shows in the project");

  // The archived project is not among the contexts the person switches between, and the closed project still is.
  const contexts = ((await call("workspace.contexts", {})).value as { contexts?: Array<{ contextId: string | null; name: string }> } | undefined)?.contexts ?? [];
  detail.contexts = contexts.map((row) => row.contextId ?? "");
  if (contexts.some((row) => row.contextId === "proj-c")) problems.push("the archived project is among the contexts");
  if (!contexts.some((row) => row.contextId === "proj-b")) problems.push("the project closed from the old rail is gone");
  if (!(await waitDrawn(view, "shell-sidebar", 3000)) && columns.sidebar !== null) problems.push("the sidebar is not on screen");
  observe(MIGRATED_OBSERVATION, problems.length === 0, { problems, ...detail });
  return { ok: observations.every((row) => row.status === "passed"), observations };
}
