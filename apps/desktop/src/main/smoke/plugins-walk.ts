import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { BrowserWindow } from "electron";
import type { MangaProductApp } from "@manga/app-core";
import { clickTestId, setField, setSelect, viaSidebar, waitForTestId, waitUntil } from "./driver.ts";
import { caller, js, openSettingsPage, toRail, type FlowResult } from "./common.ts";

/**
 * Plugins and the built-in downloads, in the real window and the packaged build (A-160). The DeepSeek provider that comes with the application is
 * offered but not installed, installed by a person who confirms what it may do, and turned off and on again from the page. BitTorrent downloading is
 * not a plugin: the downloads page is there without installing anything, and a torrent is downloaded from a seed on the loopback address into a
 * library path through the bundled engine and its files imported; switching the download module off removes the page and stops the engine. The seed,
 * its tracker and the torrent come from the stage script (MANGA_SMOKE_BT_SPEC); the engine is told to use no public DHT, no LAN discovery and no port
 * mapping (MANGA_SMOKE_BT_LOOPBACK).
 */

export type BtSpec = {
  /** The magnet link of the torrent; it carries a tracker address and a secret in the tracker's query, which must never reach the page or the logs. */
  magnet: string;
  /** The secret inside the magnet's tracker address. */
  secret: string;
  libraryDir: string;
  subdir: string;
  files: Array<{ path: string; sha256: string; length: number }>;
};

type Step = { id: string; ok: boolean; detail?: unknown };
const PLUGIN_ID = "manga.provider-deepseek";

export async function runPluginsSmoke(input: { appService: MangaProductApp; grant: string; view: BrowserWindow; logsDir: string }): Promise<FlowResult & { steps: Step[] }> {
  const { appService, grant, view } = input;
  const call = caller(appService, grant);
  const steps: Step[] = [];
  const record = (id: string, ok: boolean, detail?: unknown) => { steps.push({ id, ok, ...(detail !== undefined ? { detail } : {}) }); console.error(`plugins step ${id}: ${ok ? "ok" : "FAILED"} ${JSON.stringify(detail ?? null).slice(0, 600)}`); return ok; };
  const specFile = process.env.MANGA_SMOKE_BT_SPEC;
  if (!specFile || !fs.existsSync(specFile) || process.env.MANGA_SMOKE_BT_LOOPBACK !== "1") return { ok: false, notRun: true, reason: "MANGA_SMOKE_BT_SPEC and MANGA_SMOKE_BT_LOOPBACK=1 are needed", steps };
  const spec = JSON.parse(fs.readFileSync(specFile, "utf8")) as BtSpec;
  const bodyText = () => js<string>(view, `document.body.innerText`);
  type Listed = { plugins?: Array<{ id: string; state: string; enabled: boolean; trust: string; permissions: string[]; facets?: string[]; provides?: Array<{ slot: string }> }> };

  await call("settings.skipAi", {});
  await toRail(view);

  // ---- 1. offered, not installed: the packages are there, nothing is installed until a person says so ----
  const before = await call("plugin.bundled", {}) as { status: string; value?: { bundled?: Array<{ id: string; installed?: boolean }> } };
  const offered = (before.value?.bundled ?? []).find((item) => item.id === PLUGIN_ID);
  const dmhyOffered = (before.value?.bundled ?? []).find((item) => item.id === "manga.source-dmhy");
  const retired = (before.value?.bundled ?? []).some((item) => item.id === "manga.acquisition-bt");
  record("offered-not-installed", before.status === "ok" && Boolean(offered) && offered?.installed !== true && Boolean(dmhyOffered) && dmhyOffered?.installed !== true && !retired, { bundled: (before.value?.bundled ?? []).map((item) => ({ id: item.id, installed: item.installed })) });
  const nothingYet = ((await call("plugin.list", {})).value as Listed | undefined)?.plugins?.length === 0;
  record("nothing-installed-by-itself", nothingYet);

  // ---- 2. the downloads are built in: their icon is in the rail with no plugin installed ----
  const railIcon = await waitUntil(view, `Boolean(document.querySelector('[data-testid="nav-downloads"]'))`, 8000);
  const engineView = ((await call("acquisition.list", {})).value as { engine?: { available: boolean; running: boolean; reason: string | null } } | undefined)?.engine;
  record("downloads-built-in-without-plugin", Boolean(railIcon) && nothingYet && engineView?.available === true && engineView.running === true, { railIcon, engine: engineView });

  // ---- 3. the provider installed from the settings page, with its permission confirmed ----
  const onPage = await openSettingsPage(view, "plugins");
  const clickedInstall = onPage && await clickTestId(view, `plugin-bundled-${PLUGIN_ID}-install`, 8000);
  const dialog = clickedInstall && await waitForTestId(view, "plugin-install-do", "data-testid", "plugin-install-do", 10_000);
  const trust = dialog ? await js<string>(view, `document.querySelector('[data-testid="plugin-install-trust"]')?.textContent ?? ""`) : "";
  const blockedUntilConfirmed = dialog ? await js<boolean>(view, `document.querySelector('[data-testid="plugin-install-do"]')?.disabled === true`) : false;
  await clickTestId(view, "plugin-confirm-network", 3000);
  await js(view, `(() => { const box = document.querySelector('[data-testid="plugin-install-enable"]'); if (box && !box.checked) box.click(); })()`);
  const readyToInstall = await waitUntil(view, `document.querySelector('[data-testid="plugin-install-do"]') && !document.querySelector('[data-testid="plugin-install-do"]').disabled`, 4000);
  record("install-dialog", Boolean(dialog) && blockedUntilConfirmed && readyToInstall, { trust, blockedUntilConfirmed, readyToInstall });
  const installed = readyToInstall && await clickTestId(view, "plugin-install-do", 3000);
  const row = installed && await waitForTestId(view, `plugin-${PLUGIN_ID}-state`, "data-testid", `plugin-${PLUGIN_ID}-state`, 30_000);
  const enabledChip = row && await waitUntil(view, `(() => { const chip = document.querySelector('[data-testid="plugin-${PLUGIN_ID}-state"]'); return chip && /已启用/.test(chip.textContent || ""); })()`, 30_000);
  const listed = (await call("plugin.list", {})).value as Listed | undefined;
  const plugin = listed?.plugins?.find((item) => item.id === PLUGIN_ID);
  record("installed-and-enabled", Boolean(enabledChip) && plugin?.enabled === true && plugin?.state === "enabled" && plugin?.trust === "first-party", { state: plugin?.state, enabled: plugin?.enabled, trust: plugin?.trust, permissions: plugin?.permissions });

  // ---- 4. a library path to receive the download; the downloads page offers the built-in engine ----
  fs.mkdirSync(spec.libraryDir, { recursive: true });
  const added = await call("library.paths.add", { pathHandle: appService.registerPath("directory", spec.libraryDir), mediaKind: "novel", autoScan: false }) as { status: string; value?: { path?: { id: string } } };
  const pathId = added.value?.path?.id ?? "";
  record("library-path", added.status === "ok" && Boolean(pathId));
  await toRail(view);
  const onDownloads = await viaSidebar(view, "downloads", "sidebar-manage", 8000) && await waitForTestId(view, "page-downloads", "data-testid", "page-downloads", 8000);
  const engineRunning = onDownloads && await waitForTestId(view, "downloads-engine", "data-running", "yes", 20_000);
  record("downloads-page-engine-running", Boolean(engineRunning));

  // ---- 5. a magnet link in the page, the files chosen, the download run to its end and the files imported ----
  const opened = await clickTestId(view, "downloads-add", 4000);
  const typed = opened && await setField(view, "downloads-add-magnet", spec.magnet);
  const pathSet = typed && await waitUntil(view, `document.querySelector('[data-testid="downloads-add-path"]')`, 4000) && await setSelect(view, "downloads-add-path", pathId);
  await setField(view, "downloads-add-subdir", spec.subdir);
  const submitted = Boolean(pathSet) && await clickTestId(view, "downloads-add-submit", 4000);
  const cardId = submitted ? await js<string | null>(view, `new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      const card = document.querySelector('[data-testid^="download-"][data-state]');
      if (card) resolve(card.getAttribute("data-testid").slice("download-".length));
      else if (Date.now() - started > 20000) resolve(null);
      else setTimeout(tick, 50);
    };
    tick();
  })`) : null;
  record("job-added-from-magnet", Boolean(cardId), { cardId });
  const choosing = cardId ? await waitUntil(view, `document.querySelector('[data-testid="download-${cardId}"]')?.getAttribute("data-state") === "choosing"`, 60_000) : false;
  record("files-offered-to-choose", choosing, choosing ? undefined : { engine: appService.acquisitionEngine.state() });
  const pickedAll = choosing && await clickTestId(view, `download-${cardId}-all`, 4000);
  const started = pickedAll && await clickTestId(view, `download-${cardId}-start`, 4000);
  const done = started && await waitUntil(view, `document.querySelector('[data-testid="download-${cardId}"]')?.getAttribute("data-state") === "done"`, 120_000);
  const finalState = cardId ? await js<string | null>(view, `document.querySelector('[data-testid="download-${cardId}"]')?.getAttribute("data-state")`) : null;
  record("download-done", Boolean(done), { finalState });

  // The files are where the library path keeps them, whole, and the library holds them as books.
  const published = spec.files.map((file) => {
    const target = path.join(spec.libraryDir, spec.subdir, ...file.path.split("/"));
    if (!fs.existsSync(target)) return { path: file.path, present: false, sha256Matches: false };
    return { path: file.path, present: true, sha256Matches: createHash("sha256").update(fs.readFileSync(target)).digest("hex") === file.sha256 };
  });
  record("files-published-whole", published.every((file) => file.present && file.sha256Matches), { published: published.length });
  // Every file the job published was imported, and the library shows what they made (the three chapter files of one folder make one work).
  const job = cardId ? (await call("acquisition.get", { jobId: cardId })).value as { job?: { state: string; counts?: Record<string, number> } } | undefined : undefined;
  const works = (await call("works.list", { limit: 200 })).value as { items?: Array<{ id: string; title: string }> } | undefined;
  const shown = (works?.items ?? []).length;
  record("files-imported-as-works", job?.job?.counts?.imported === spec.files.length && shown >= 1, { imported: job?.job?.counts?.imported, expected: spec.files.length, works: shown });
  const stagingLeft = cardId ? fs.existsSync(path.join(appService.acquisition.stagingOf(cardId), "data")) : true;
  record("no-staging-left", !stagingLeft && job?.job?.state === "done", { state: job?.job?.state, stagingLeft });

  // The tracker's address carries a secret; it is not on the page, in the job as the page sees it, nor in the operation log.
  const text = await bodyText();
  const jobJson = JSON.stringify((await call("acquisition.list", {})).value ?? {});
  const logRows = JSON.stringify(appService.store.sqlite.prepare("SELECT * FROM operation_log").all());
  const leaked = [text.includes(spec.secret), jobJson.includes(spec.secret), logRows.includes(spec.secret)];
  record("magnet-secret-never-shown-or-logged", leaked.every((item) => item === false), { page: leaked[0], job: leaked[1], log: leaked[2] });

  // ---- 6. the provider stopped and started again from the page ----
  await openSettingsPage(view, "plugins");
  const off = await clickTestId(view, `plugin-${PLUGIN_ID}-toggle`, 4000);
  const stopped = off && await waitUntil(view, `(document.querySelector('[data-testid="plugin-${PLUGIN_ID}-toggle"]')?.textContent || "").includes("启用")`, 15_000);
  const afterOff = (await call("plugin.list", {})).value as Listed | undefined;
  const offPlugin = afterOff?.plugins?.find((item) => item.id === PLUGIN_ID);
  record("disabled-from-the-page", Boolean(stopped) && offPlugin?.enabled === false && offPlugin?.state === "disabled", { state: offPlugin?.state, enabled: offPlugin?.enabled });
  await waitUntil(view, `!document.querySelector('[data-testid="plugin-${PLUGIN_ID}-toggle"]')?.disabled`, 4000);
  const on = await clickTestId(view, `plugin-${PLUGIN_ID}-toggle`, 4000);
  const again = on && await waitUntil(view, `(document.querySelector('[data-testid="plugin-${PLUGIN_ID}-toggle"]')?.textContent || "").includes("停用")`, 30_000);
  const afterOn = (await call("plugin.list", {})).value as Listed | undefined;
  const onPlugin = afterOn?.plugins?.find((item) => item.id === PLUGIN_ID);
  record("enabled-again", Boolean(again) && onPlugin?.enabled === true && onPlugin?.state === "enabled", { state: onPlugin?.state });

  // ---- 7. the download module switched off: the page goes and the engine's process ends; switched on, the page is back ----
  const switchedOff = await call("settings.setModule", { featureId: "acquisition", enabled: false }) as { status: string };
  await toRail(view);
  const iconGone = await waitUntil(view, `!document.querySelector('[data-testid="nav-downloads"]')`, 8000);
  const engineStopped = await waitUntilHost(() => appService.acquisitionEngine.state().state !== "running", 15_000);
  record("module-off-stops-engine", switchedOff.status === "ok" && Boolean(iconGone) && engineStopped, { iconGone, engine: appService.acquisitionEngine.state().state });
  const switchedOn = await call("settings.setModule", { featureId: "acquisition", enabled: true }) as { status: string };
  const iconBack = await waitUntil(view, `Boolean(document.querySelector('[data-testid="nav-downloads"]'))`, 8000);
  const doneKept = cardId ? ((await call("acquisition.get", { jobId: cardId })).value as { job?: { state: string } } | undefined)?.job?.state === "done" : false;
  record("module-on-again", switchedOn.status === "ok" && Boolean(iconBack) && doneKept, { iconBack, doneKept });

  const failed = steps.filter((step) => !step.ok).map((step) => step.id);
  return { ok: failed.length === 0, steps, failed };
}

/** Waits for something the host knows (not the page) to become true. */
async function waitUntilHost(check: () => boolean, ms: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return check();
}
