import { benchPowerThrottlingOff } from "./power-throttling.ts";
import { app, BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";
import { MangaProductApp, type resolveLaunchLayout } from "@manga/app-core";
import { createId } from "@manga/contracts";
import { productWindow } from "../window-options.ts";
import type { AsrService } from "../asr-service.ts";
import { openLibrary, openRecords, openShelf, viewport, waitDrawn, waitFrames, waitUntil } from "./driver.ts";
import { actor, caller, capturePage, toRail } from "./common.ts";
import { runAgentSmoke } from "./agent.ts";
import { measurePaneBench, measureScaleWindowBench, measureWindowBench, type ScaleSpec } from "./bench-window.ts";
import { measureCanvasBench, type CanvasSpec } from "./bench-canvas.ts";
import { measureDanmakuBench, measureMemoryBench, measureOpenVideo, type DanmakuBenchSpec, type MemoryBenchSpec } from "./bench-reader.ts";
import { measureWorkspaceBench, measureWorkspaceMemory, type WorkspaceBenchSpec, type WorkspaceMemorySpec } from "./bench-workspace.ts";
import { runReadingLoopSmoke } from "./reading-loop.ts";
import { runFormatsSmoke } from "./formats.ts";
import { runMediaSmoke } from "./media.ts";
import { runWindowWalkSmoke } from "./window-walk.ts";
import { closeForReal, runClosedSmoke, runMigratedSmoke, runRestartSmoke } from "./workspace-restart.ts";
import { runCreativeSmoke } from "./creative-walk.ts";
import { runPluginsSmoke } from "./plugins-walk.ts";
import { runVoiceSmoke } from "./voice.ts";
import { runTraceSmoke } from "./trace-walk.ts";

/**
 * Packaged-window smoke and benchmark harness. Loaded only when the app starts with --manga-smoke
 * (see ../index.ts); a normal start never imports this module. Each phase lives in its own module; this file starts the window,
 * dispatches the phase named by MANGA_SMOKE_PHASE, writes its report and takes the screenshots that belong to it.
 */
type Layout = ReturnType<typeof resolveLaunchLayout>;

export async function runSmoke(input: { appService: MangaProductApp | undefined; ownerGrant: string | undefined; window: BrowserWindow; layout: Layout; asrService?: AsrService }): Promise<void> {
  const layout = input.layout;
  let appService = input.appService;
  const ownerGrant = input.ownerGrant;
  const window = input.window;
  try {
    await window.webContents.executeJavaScript(`new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        const text = document.body ? document.body.innerText : "";
        if (text && !text.includes("正在加载") && text.length > 8) resolve(true);
        else if (Date.now() - started > 8000) resolve(false);
        else setTimeout(tick, 50);
      };
      tick();
    })`);
  } catch {
    // screenshot may still be taken
  }
  const phaseName = process.env.MANGA_SMOKE_PHASE ?? "initial";
  const powerThrottling = benchPowerThrottlingOff(phaseName, layout.partitions.logs);
  const evidenceDir = process.env.MANGA_SMOKE_EVIDENCE_DIR;
  let markerRestored: boolean | undefined;
  const reportExtras: Record<string, unknown> = {};
  const merge = (flow: Record<string, unknown> & { ok: boolean }) => {
    markerRestored = flow.ok;
    Object.assign(reportExtras, flow);
  };
  let exitCode = 1;
  try {
    if (appService && ownerGrant) {
    if (phaseName !== "plugins") {
      const sites = ["loop", "creative"].includes(phaseName) ? ["webpage"] : [];
      if (process.env.MANGA_SMOKE_BANGUMI_ORIGIN) sites.push("bangumi");
      if (process.env.MANGA_SMOKE_DANDAN_ORIGIN) sites.push("dandanplay");
      for (const kind of sites) {
        const id = "manga.site-" + kind;
        if (!appService.plugins.list().plugins.some((plugin) => plugin.id === id)) {
          await appService.plugins.install({ path: appService.plugins.bundledFile(id) }, ["network"]);
        }
      }
    }
    if (phaseName === "initial") {
      await appService.call(actor, { commandId: "notes.create", idempotencyKey: "smoke-marker", input: { title: "smoke-marker", text: "written before restart" } }, ownerGrant);
    } else if (phaseName === "restart") {
      const ws = await appService.call(actor, { commandId: "workspace.get", idempotencyKey: createId("smoke"), input: {} }, ownerGrant);
      const notes = (ws.status === "ok" ? (ws.value as { notes?: Array<{ title: string }> }).notes : undefined) ?? [];
      markerRestored = notes.some((note) => note.title === "smoke-marker");
    } else if (phaseName === "agent" || phaseName === "agent-restart") {
      merge(await runAgentSmoke(appService, ownerGrant, window, phaseName));
    } else if (phaseName === "reading") {
      // The library is empty in this phase: the overview, which says so in place of its sections, is what the window can show.
      const opened = await toRail(window) && await openLibrary(window) && await waitDrawn(window, "shelf-empty", 8000);
      await window.setContentSize(productWindow.width, productWindow.height);
      await waitUntil(window, `window.innerWidth === ${productWindow.width} && window.innerHeight === ${productWindow.height}`, 2000);
      await waitFrames(window);
      const wide = await viewport(window);
      await window.setContentSize(720, 540);
      await waitUntil(window, `window.innerWidth === 720 && window.innerHeight === 540`, 2000);
      await waitFrames(window);
      const narrow = await viewport(window);
      await window.setContentSize(productWindow.width, productWindow.height);
      reportExtras.readingNav = opened;
      reportExtras.viewports = { wide, narrow };
      markerRestored = opened;
    } else if (phaseName === "reading-loop" || phaseName === "reading-loop-restart") {
      merge(await runReadingLoopSmoke(appService, ownerGrant, window, phaseName));
    } else if (phaseName === "media") {
      merge(await runMediaSmoke({ appService, grant: ownerGrant, view: window, evidenceDir }));
    } else if (phaseName === "voice") {
      merge(await runVoiceSmoke({ appService, grant: ownerGrant, view: window, evidenceDir }));
    } else if (phaseName === "dictation") {
      const { runDictationSmoke } = await import("./dictation-walk.ts");
      merge(await runDictationSmoke({ appService, grant: ownerGrant, view: window, evidenceDir, logsDir: layout.partitions.logs, asrService: input.asrService }));
    } else if (phaseName === "formats") {
      merge(await runFormatsSmoke(appService, ownerGrant, window, layout.partitions.logs));
    } else if (phaseName === "window-walk") {
      merge(await runWindowWalkSmoke({ appService, grant: ownerGrant, view: window, evidenceDir, logsDir: layout.partitions.logs }));
    } else if (phaseName === "workspace-restart") {
      merge(await runRestartSmoke({ view: window, call: caller(appService, ownerGrant), logsDir: layout.partitions.logs }));
    } else if (phaseName === "workspace-closed") {
      merge(await runClosedSmoke({ view: window, call: caller(appService, ownerGrant), logsDir: layout.partitions.logs }));
    } else if (phaseName === "workspace-migrated") {
      merge(await runMigratedSmoke({ view: window, call: caller(appService, ownerGrant), dataDir: layout.partitions.data }));
    } else if (phaseName === "creative") {
      merge(await runCreativeSmoke({ appService, grant: ownerGrant, view: window, evidenceDir, logsDir: layout.partitions.logs }));
    } else if (phaseName === "trace") {
      merge(await runTraceSmoke({ appService, grant: ownerGrant, view: window, evidenceDir, logsDir: layout.partitions.logs }));
    } else if (phaseName === "loop") {
      const { runLoopSmoke } = await import("./loop-walk.ts");
      merge(await runLoopSmoke({ appService, grant: ownerGrant, view: window, evidenceDir, logsDir: layout.partitions.logs, samples: process.env.MANGA_SMOKE_SAMPLES }));
    } else if (phaseName === "credentials-async" || phaseName === "credentials-async-restart") {
      const { runCredentialsSmoke } = await import("./stage-walks.ts");
      merge(await runCredentialsSmoke({ appService, grant: ownerGrant, view: window, evidenceDir, phase: phaseName }));
    } else if (phaseName === "migrate-v13" || phaseName === "migrate-v13-restart") {
      const { runMigrateSmoke } = await import("./stage-walks.ts");
      merge(await runMigrateSmoke({ appService, grant: ownerGrant, view: window, evidenceDir, phase: phaseName }));
    } else if (phaseName === "locations-seed" || phaseName === "locations") {
      const { runLocationsSmoke } = await import("./stage-walks.ts");
      merge(await runLocationsSmoke({ appService, grant: ownerGrant, view: window, evidenceDir, phase: phaseName, samples: process.env.MANGA_SMOKE_SAMPLES }));
    } else if (phaseName === "update") {
      const { runUpdateSmoke } = await import("./update-walk.ts");
      merge(await runUpdateSmoke({ appService, grant: ownerGrant, view: window, evidenceDir, logsDir: layout.partitions.logs }));
    } else if (phaseName === "deepseek") {
      const { runDeepSeekSmoke } = await import("./deepseek-walk.ts");
      merge(await runDeepSeekSmoke({ appService, grant: ownerGrant, view: window, evidenceDir, logsDir: layout.partitions.logs }));
    } else if (phaseName === "plugins") {
      merge(await runPluginsSmoke({ appService, grant: ownerGrant, view: window, logsDir: layout.partitions.logs }));
    } else if (phaseName === "bench-scale") {
      const spec = JSON.parse(fs.readFileSync(String(process.env.MANGA_SMOKE_SCALE_SPEC), "utf8")) as ScaleSpec;
      const measured = await measureScaleWindowBench(appService, ownerGrant, window, spec);
      reportExtras.scaleOk = measured.ok;
      markerRestored = measured.ok === true;
      fs.mkdirSync(layout.partitions.logs, { recursive: true });
      fs.writeFileSync(path.join(layout.partitions.logs, "bench-scale-window.json"), `${JSON.stringify(measured, null, 2)}\n`);
    } else if (phaseName === "bench-canvas") {
      const spec = JSON.parse(fs.readFileSync(String(process.env.MANGA_SMOKE_CANVAS_SPEC), "utf8")) as CanvasSpec;
      const measured = await measureCanvasBench(appService, ownerGrant, window, spec);
      reportExtras.canvasOk = measured.ok;
      markerRestored = measured.ok === true;
      fs.mkdirSync(layout.partitions.logs, { recursive: true });
      fs.writeFileSync(path.join(layout.partitions.logs, "bench-canvas-window.json"), `${JSON.stringify(measured, null, 2)}\n`);
    } else if (phaseName === "bench-danmaku" || phaseName === "bench-memory") {
      const spec = JSON.parse(fs.readFileSync(String(process.env.MANGA_SMOKE_READER_SPEC), "utf8")) as DanmakuBenchSpec & MemoryBenchSpec;
      const measured = phaseName === "bench-danmaku" ? await measureDanmakuBench(appService, ownerGrant, window, spec) : await measureMemoryBench(appService, ownerGrant, window, spec);
      reportExtras.readerOk = measured.ok;
      markerRestored = measured.ok === true;
      fs.mkdirSync(layout.partitions.logs, { recursive: true });
      fs.writeFileSync(path.join(layout.partitions.logs, `${phaseName}-window.json`), `${JSON.stringify(measured, null, 2)}
`);
    } else if (phaseName === "bench-open-video") {
      const measured = await measureOpenVideo(appService, ownerGrant, window, String(process.env.MANGA_SMOKE_OPEN_VIDEO));
      reportExtras.openVideoOk = measured.ok;
      markerRestored = measured.ok === true;
      fs.mkdirSync(layout.partitions.logs, { recursive: true });
      fs.writeFileSync(path.join(layout.partitions.logs, "bench-open-video-window.json"), `${JSON.stringify(measured, null, 2)}
`);
    } else if (phaseName === "bench-workspace" || phaseName === "bench-workspace-memory") {
      const spec = JSON.parse(fs.readFileSync(String(process.env.MANGA_SMOKE_WORKSPACE_SPEC), "utf8")) as WorkspaceBenchSpec & WorkspaceMemorySpec;
      const measured = phaseName === "bench-workspace" ? await measureWorkspaceBench(appService, ownerGrant, window, spec) : await measureWorkspaceMemory(appService, ownerGrant, window, spec);
      reportExtras.workspaceOk = measured.ok;
      markerRestored = measured.ok === true;
      fs.mkdirSync(layout.partitions.logs, { recursive: true });
      fs.writeFileSync(path.join(layout.partitions.logs, `${phaseName}-window.json`), `${JSON.stringify(measured, null, 2)}
`);
    } else if (phaseName === "bench-chat") {
      const { measureChatBench } = await import("./bench-chat.ts");
      const measured = await measureChatBench(appService, ownerGrant, window);
      markerRestored = measured.ok === true;
      fs.mkdirSync(layout.partitions.logs, { recursive: true });
      fs.writeFileSync(path.join(layout.partitions.logs, "bench-chat-window.json"), `${JSON.stringify(measured, null, 2)}\n`);
    } else if (phaseName === "bench-dictation") {
      const { measureDictationBench } = await import("./bench-dictation.ts");
      const spec = JSON.parse(fs.readFileSync(String(process.env.MANGA_SMOKE_DICTATION_SPEC), "utf8"));
      const measured = await measureDictationBench(appService, ownerGrant, window, input.asrService, spec);
      reportExtras.dictationOk = measured.ok;
      markerRestored = measured.ok === true;
      fs.mkdirSync(layout.partitions.logs, { recursive: true });
      fs.writeFileSync(path.join(layout.partitions.logs, "bench-dictation-window.json"), `${JSON.stringify(measured, null, 2)}\n`);
    } else if (phaseName === "bench-pane") {
      const spec = JSON.parse(fs.readFileSync(String(process.env.MANGA_SMOKE_PANE_SPEC), "utf8")) as { resourceId: string; messages: number };
      await toRail(window);
      const measured = await measurePaneBench(window, spec.resourceId, spec.messages);
      reportExtras.paneOk = measured.ok;
      markerRestored = measured.ok === true;
      fs.mkdirSync(layout.partitions.logs, { recursive: true });
      fs.writeFileSync(path.join(layout.partitions.logs, "bench-pane-window.json"), `${JSON.stringify(measured, null, 2)}\n`);
    } else if (phaseName === "bench") {
      const launchedAt = Number(process.env.MANGA_SMOKE_LAUNCHED_AT ?? Date.now());
      reportExtras.readyMs = Date.now() - launchedAt;
      const measured = await measureWindowBench(window);
      Object.assign(reportExtras, measured);
      markerRestored = measured.ok === true;
      fs.mkdirSync(layout.partitions.logs, { recursive: true });
      fs.writeFileSync(path.join(layout.partitions.logs, "bench-window.json"), `${JSON.stringify({
        readyMs: reportExtras.readyMs,
        interactionMs: measured.interactionMs,
        contentAvailableMs: measured.contentAvailableMs,
        saveReceiptMs: measured.saveReceiptMs,
        importToReadableMs: measured.importToReadableMs,
        waitedForContent: measured.waitedForContent === true,
        process: "electron",
        ok: measured.ok === true,
      }, null, 2)}\n`);
    }
  }
  const facets = appService ? [...appService.uiFacets] : [];
  const report = {
    writable: layout.writable,
    channel: layout.channel,
    uiFacets: facets,
    markerRestored,
    ...reportExtras,
    status: layout.writable && facets.length > 0 && markerRestored !== false && reportExtras.ok !== false ? "passed" : "failed",
  };
  fs.mkdirSync(layout.partitions.logs, { recursive: true });
  powerThrottling();
  fs.writeFileSync(path.join(layout.partitions.logs, `smoke-${phaseName}.json`), `${JSON.stringify(report, null, 2)}\n`);
  if (evidenceDir && phaseName !== "update") {
    await capturePage(window, evidenceDir, `ui-smoke-${phaseName}.png`);
    // The pages that belong to the phase, reached through the rail the way a person reaches them.
    if (phaseName === "initial" && await toRail(window) && await openLibrary(window)) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await capturePage(window, evidenceDir, "ui-smoke-initial-library.png");
    }
    // The conversation the phase ended on, as it is: opening another one would be what the next start comes back to.
    if ((phaseName === "agent" || phaseName === "agent-restart") && await waitDrawn(window, "page-agent", 8000)) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await capturePage(window, evidenceDir, `ui-smoke-${phaseName}-agent.png`);
    }
    if (phaseName === "reading-loop" || phaseName === "reading-loop-restart") {
      if (await toRail(window) && await openShelf(window, "novel")) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await capturePage(window, evidenceDir, `ui-smoke-${phaseName}-reading.png`);
      }
      if (await openRecords(window, "note")) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await capturePage(window, evidenceDir, `ui-smoke-${phaseName}-records.png`);
      }
    }
  }
  // The restart phase ends by really closing its window, after a change of the layout the next phase looks for (AT-128); its report is written already.
  if (phaseName === "workspace-restart" && report.status === "passed" && appService && ownerGrant) await closeForReal({ view: window, call: caller(appService, ownerGrant), logsDir: layout.partitions.logs });
  exitCode = report.status === "passed" ? 0 : 1;
  } catch (error) {
    console.error(`smoke ${phaseName} failed:`, error);
    exitCode = 1;
  } finally {
    powerThrottling();
    await appService?.acquisitionEngine.shutdown().catch(() => undefined);
    appService?.close();
    appService = undefined;
  }
  app.exit(exitCode);
}
