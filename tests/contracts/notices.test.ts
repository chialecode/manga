import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  AGENT_STREAM_NOTICE_TOPIC,
  createAppNotice,
  matchNotice,
  type AcquisitionChangedNotice,
  type AcquisitionDoneNotice,
  type AcquisitionEngineErrorNotice,
  type AcquisitionSeedStoppedNotice,
  type AcquisitionSettingsChangedNotice,
  type AcquisitionSourcesChangedNotice,
  type AgentStreamEvent,
  type AppNotice,
  type AsrModelChangedNotice,
  type DictationChangedNotice,
  type NoticeEmitter,
  type NoticePayload,
  type NoticePayloadMap,
  type RoughcutExportView,
  type ScanJob,
  type UpdateStatus,
} from "@manga/contracts";
import { startApp } from "../helpers/app.ts";
import { testTempRoot } from "../helpers/global-temp.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tscJs = path.join(repoRoot, "node_modules/typescript/bin/tsc");

const SAMPLE_UPDATE_STATUS: UpdateStatus = {
  version: "0.1.1",
  channel: "release",
  commit: "1111111",
  builtAt: "2026-11-08T08:00:00.000Z",
  schemaVersion: 21,
  state: "ready",
  lastCheckedAt: "2026-11-08T09:00:00.000Z",
  availableVersion: "0.1.2",
  releaseNotes: "修复通知类型",
  targetSchemaVersion: 21,
  willUpgradeSchema: false,
  downloadedBytes: 1024,
  totalBytes: 2048,
  usedDifferential: true,
  error: null,
  errorCode: null,
  settings: { autoCheck: true, autoDownload: true },
  justUpdated: null,
  skippedVersion: null,
};

const SAMPLE_ROUGHCUT_EXPORT: RoughcutExportView = {
  id: "exp_1",
  cutId: "cut_1",
  state: "running",
  step: "cutting",
  done: 1,
  total: 2,
  plan: {
    cutId: "cut_1",
    options: { mode: "merge" },
    compatible: true,
    separable: true,
    extension: ".mp4",
    totalMs: 4000,
    estimatedFrames: 96,
    clips: [],
    problems: [],
  },
  mode: "merge",
  destination: "folder",
  folder: null,
  fileName: null,
  files: [],
  bytes: null,
  check: null,
  commands: [],
  timing: null,
  error: null,
  createdAt: "2026-11-08T08:00:00.000Z",
  updatedAt: "2026-11-08T08:00:01.000Z",
};

describe("typed notice payload contracts", () => {
  const closers: Array<() => void> = [];

  afterEach(() => {
    while (closers.length > 0) {
      try { closers.pop()!(); } catch { /* ignore cleanup error */ }
    }
  });

  it("maps structured topics and falls back to Record<string, unknown> for unregistered topics", () => {
    expectTypeOf<NoticePayload<"roughcut.export">>().toEqualTypeOf<RoughcutExportView>();
    expectTypeOf<NoticePayload<"update.changed">>().toEqualTypeOf<UpdateStatus>();
    expectTypeOf<NoticePayload<"dictation.changed">>().toEqualTypeOf<DictationChangedNotice>();
    expectTypeOf<NoticePayload<"asrModel.changed">>().toEqualTypeOf<AsrModelChangedNotice>();
    expectTypeOf<NoticePayload<typeof AGENT_STREAM_NOTICE_TOPIC>>().toEqualTypeOf<AgentStreamEvent>();
    expectTypeOf<NoticePayload<"scan.finished">>().toEqualTypeOf<{ job: ScanJob }>();
    expectTypeOf<NoticePayload<"acquisition.changed">>().toEqualTypeOf<AcquisitionChangedNotice>();
    expectTypeOf<NoticePayload<"acquisition.done">>().toEqualTypeOf<AcquisitionDoneNotice>();
    expectTypeOf<NoticePayload<"acquisition.seedStopped">>().toEqualTypeOf<AcquisitionSeedStoppedNotice>();
    expectTypeOf<NoticePayload<"acquisition.engineError">>().toEqualTypeOf<AcquisitionEngineErrorNotice>();
    expectTypeOf<NoticePayload<"acquisition.settingsChanged">>().toEqualTypeOf<AcquisitionSettingsChangedNotice>();
    expectTypeOf<NoticePayload<"acquisition.sourcesChanged">>().toEqualTypeOf<AcquisitionSourcesChangedNotice>();
    expectTypeOf<NoticePayload<"acquisition.futureEvent">>().toEqualTypeOf<Record<string, unknown>>();
    expectTypeOf<NoticePayload<"custom.unregistered">>().toEqualTypeOf<Record<string, unknown>>();
    expectTypeOf<NoticePayloadMap["update.changed"]>().toEqualTypeOf<UpdateStatus>();

    const updateNotice = createAppNotice("update.changed", SAMPLE_UPDATE_STATUS);
    expect(updateNotice).toEqual({ topic: "update.changed", payload: SAMPLE_UPDATE_STATUS });
    expect(matchNotice(updateNotice, "update.changed")).toEqual(SAMPLE_UPDATE_STATUS);
    expect(matchNotice(updateNotice, "roughcut.export")).toBeNull();

    const customNotice = createAppNotice("acquisition.futureEvent", { jobId: "job_1", speed: 512 });
    expect(customNotice).toEqual({ topic: "acquisition.futureEvent", payload: { jobId: "job_1", speed: 512 } });
    expect(matchNotice(customNotice, "acquisition.futureEvent")).toEqual({ jobId: "job_1", speed: 512 });
    expect(matchNotice(customNotice, "update.changed")).toBeNull();
  });

  it("delivers typed and fallback notices through MangaProductApp, isolates errors, and forwards roughcut.export", async () => {
    const ctx = await startApp();
    closers.push(() => ctx.app.close());

    const seen: AppNotice[] = [];
    const onRoughcutExport = vi.spyOn(ctx.app.proposals, "onRoughcutExport");

    const offBroken = ctx.app.onNotice(() => {
      throw new Error("broken subscriber");
    });
    const offSeen = ctx.app.onNotice((notice) => {
      seen.push(notice);
    });

    ctx.app.notify("update.changed", SAMPLE_UPDATE_STATUS);
    ctx.app.notify("asrModel.changed", {
      modelId: "sensevoice-small",
      state: "downloading",
      downloadedBytes: 512,
      totalBytes: 1024,
    });
    ctx.app.notify("dictation.changed", { historyCleared: true });
    ctx.app.notify("roughcut.export", SAMPLE_ROUGHCUT_EXPORT);
    ctx.app.notify(AGENT_STREAM_NOTICE_TOPIC, {
      kind: "done",
      sessionId: "ses_1",
      runId: "run_1",
      status: "done",
    });
    ctx.app.notify("acquisition.futureEvent", { jobId: "acq_1", phase: "seeding" });

    expect(onRoughcutExport).toHaveBeenCalledTimes(1);
    expect(onRoughcutExport).toHaveBeenCalledWith(SAMPLE_ROUGHCUT_EXPORT);

    expect(seen).toHaveLength(6);
    const updateEntry = seen[0]!;
    expect(updateEntry.topic).toBe("update.changed");
    if (updateEntry.topic === "update.changed") {
      expect(updateEntry.payload.availableVersion).toBe("0.1.2");
    }

    const exportEntry = seen[3]!;
    expect(exportEntry.topic).toBe("roughcut.export");
    if (exportEntry.topic === "roughcut.export") {
      expect(exportEntry.payload.cutId).toBe("cut_1");
    }

    const streamEntry = seen[4]!;
    expect(streamEntry.topic).toBe(AGENT_STREAM_NOTICE_TOPIC);
    if (streamEntry.topic === AGENT_STREAM_NOTICE_TOPIC) {
      expect(streamEntry.payload.kind).toBe("done");
    }

    expect(matchNotice(seen[5]!, "acquisition.futureEvent")).toEqual({ jobId: "acq_1", phase: "seeding" });

    offBroken();
    offSeen();
    ctx.app.notify("settings.changed", { scope: "agent.chat" });
    expect(seen).toHaveLength(6);
  });

  it("enforces compile-time payload checks, narrowing, unknown-topic fallback, and interface extensibility via tsc", () => {
    const dir = fs.mkdtempSync(path.join(testTempRoot(), "manga-notices-tsc-"));
    try {
      const fixturePath = path.join(dir, "check.ts");
      const tsconfigPath = path.join(dir, "tsconfig.json");
      const contractsIndex = path.join(repoRoot, "packages/contracts/src/index.ts").replaceAll("\\", "/");
      const appCoreIndex = path.join(repoRoot, "packages/app-core/src/index.ts").replaceAll("\\", "/");

      fs.writeFileSync(path.join(dir, "package.json"), `${JSON.stringify({ type: "module" })}\n`, "utf8");
      fs.writeFileSync(tsconfigPath, `${JSON.stringify({
        compilerOptions: {
          target: "ES2024",
          lib: ["ES2024"],
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noUncheckedIndexedAccess: true,
          verbatimModuleSyntax: true,
          erasableSyntaxOnly: true,
          skipLibCheck: true,
          noEmit: true,
          allowImportingTsExtensions: true,
          typeRoots: [path.join(repoRoot, "node_modules/@types").replaceAll("\\", "/")],
          types: ["node"],
          paths: {
            "@manga/contracts": [contractsIndex],
            "@manga/app-core": [appCoreIndex],
          },
        },
        include: ["check.ts"],
      }, null, 2)}\n`, "utf8");

      fs.writeFileSync(fixturePath, [
        `import {`,
        `  AGENT_STREAM_NOTICE_TOPIC,`,
        `  matchNotice,`,
        `  type AgentStreamEvent,`,
        `  type AppNotice,`,
        `  type DictationSessionSnapshot,`,
        `  type NoticeEmitter,`,
        `  type RoughcutExportView,`,
        `  type UpdateStatus,`,
        `} from "@manga/contracts";`,
        ``,
        `declare module "@manga/contracts" {`,
        `  interface NoticePayloadMap {`,
        `    "acquisition.engineState": { running: boolean; peers: number };`,
        `  }`,
        `}`,
        ``,
        `declare const emit: NoticeEmitter;`,
        `declare const updateStatus: UpdateStatus;`,
        `declare const exportView: RoughcutExportView;`,
        `declare const dictationSnapshot: DictationSessionSnapshot;`,
        `declare const streamEvent: AgentStreamEvent;`,
        ``,
        `// Positive sender checks (zero casts needed)`,
        `emit("update.changed", updateStatus);`,
        `emit("roughcut.export", exportView);`,
        `emit("dictation.changed", dictationSnapshot);`,
        `emit("dictation.changed", { historyCleared: true });`,
        `emit("asrModel.changed", { modelId: "asr-model-1", state: "downloading", downloadedBytes: 10, totalBytes: 100 });`,
        `emit(AGENT_STREAM_NOTICE_TOPIC, streamEvent);`,
        `emit("acquisition.done", { jobId: "job_1", name: "测试包" });`,
        `emit("acquisition.seedStopped", { jobId: "job_1", name: "测试包", reason: "ratio" });`,
        `emit("acquisition.changed", { jobId: "job_1", removed: true });`,
        `emit("acquisition.engineError", { engineId: "builtin:rqbit" });`,
        `emit("acquisition.engineState", { running: true, peers: 3 });`,
        `emit("unregistered.future", { arbitrary: 123, ok: true });`,
        ``,
        `// Negative sender checks (must be rejected at compile time)`,
        `// @ts-expect-error mismatched payload for update.changed`,
        `emit("update.changed", { wrongField: true });`,
        `// @ts-expect-error mismatched payload for roughcut.export`,
        `emit("roughcut.export", { id: "only-id" });`,
        `// @ts-expect-error invalid state for asrModel.changed`,
        `emit("asrModel.changed", { modelId: "asr-model-1", state: "bogus" });`,
        `// @ts-expect-error mismatched payload for augmented acquisition.engineState`,
        `emit("acquisition.engineState", { running: "yes" });`,
        `// @ts-expect-error acquisition.seedStopped requires name`,
        `emit("acquisition.seedStopped", { jobId: "job_1", reason: "ratio" });`,
        ``,
        `// Receiver narrowing checks (zero casts needed)`,
        `export function handleNotice(notice: AppNotice): string | number | boolean | null {`,
        `  if (notice.topic === "update.changed") {`,
        `    const next: UpdateStatus = notice.payload;`,
        `    return next.version;`,
        `  }`,
        `  if (notice.topic === "roughcut.export") {`,
        `    const view: RoughcutExportView = notice.payload;`,
        `    return view.cutId;`,
        `  }`,
        `  if (notice.topic === AGENT_STREAM_NOTICE_TOPIC) {`,
        `    const event: AgentStreamEvent = notice.payload;`,
        `    return event.runId;`,
        `  }`,
        `  if (notice.topic === "dictation.changed") {`,
        `    if ("dictationId" in notice.payload) return notice.payload.finalText;`,
        `    if ("historyDeleted" in notice.payload) return notice.payload.historyDeleted;`,
        `    return null;`,
        `  }`,
        `  if (notice.topic === "object.changed") {`,
        `    if (notice.payload.action === "renamed") return notice.payload.title;`,
        `    // @ts-expect-error deleted object.changed payload has no title`,
        `    return notice.payload.title;`,
        `  }`,
        `  if (notice.topic === "acquisition.seedStopped") {`,
        `    return notice.payload.name;`,
        `  }`,
        `  if (notice.topic === "acquisition.changed") {`,
        `    return "removed" in notice.payload ? notice.payload.jobId : notice.payload.job.name;`,
        `  }`,
        `  if (notice.topic === "acquisition.engineState") {`,
        `    return notice.payload.peers;`,
        `  }`,
        `  const fallback = matchNotice(notice, "unregistered.future");`,
        `  if (fallback) {`,
        `    const record: Record<string, unknown> = fallback;`,
        `    return Boolean(record.ok);`,
        `  }`,
        `  return null;`,
        `}`,
        ``,
        `// Scoped emitter check`,
        `const scoped: NoticeEmitter<"update.changed"> = emit;`,
        `scoped("update.changed", updateStatus);`,
        `// @ts-expect-error scoped emitter rejects topics outside its allowed subset`,
        `scoped("roughcut.export", exportView);`,
      ].join("\n") + "\n", "utf8");

      const result = spawnSync(process.execPath, [tscJs, "--noEmit", "-p", tsconfigPath], {
        cwd: repoRoot,
        encoding: "utf8",
      });
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
