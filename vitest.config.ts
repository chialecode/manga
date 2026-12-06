import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

// FFmpeg/ffprobe tests that can safely run with bounded concurrency (`maxWorkers: 4`), keeping pure mock/jsdom tests
// (`tests/shell/media-flows.test.tsx`, `tests/video/video-regressions.test.ts`) in the main unit projects.
const MEDIA_PARALLEL_TESTS = [
  "tests/agent/agent-media-native.test.ts",
  "tests/agent/media-context.test.ts",
  "tests/agent/proposal-integrity.test.ts",
  "tests/agent/proposals.test.ts",
  "tests/creative/roughcut-export.test.ts",
  "tests/library/library-locations.test.ts",
  "tests/library/unassigned-recover.test.ts",
  "tests/light/light-open.test.ts",
  "tests/media/ffmpeg.test.ts",
  "tests/media/media-regressions.test.ts",
  "tests/metadata/local-file.test.ts",
  "tests/metadata/metadata-commands.test.ts",
  "tests/shell/roughcut-ui.test.tsx",
  "tests/video/video-commands.test.ts",
];

// AT-80 spawns PRIORITY_BELOW_NORMAL ffprobe calls that must run uncontended on Windows so they are never starved (#95).
const MEDIA_SERIAL_TESTS = [
  "tests/video/import-light.test.ts",
];

// Windows PowerShell/installer recovery tests (serialized so concurrent PowerShell/CIM probes do not time out under load).
const UPDATE_SUBPROCESS_TESTS = [
  "tests/update/install-dev-recovery.test.ts",
  "tests/update/release-and-install-dev.test.ts",
  "tests/update/release-integrity.test.ts",
];

// 30-minute synthetic WAV Silero VAD tests (~42 s combined): split into their own project so `pnpm test:fast`
// can exclude them during tight local loops while `pnpm test` and `stage test` run all projects.
const VOICE_LONG_TESTS = [
  "tests/voice/timeline-30min.test.ts",
  "tests/voice/vad-worker.test.ts",
];

const SPECIAL_TESTS = [
  ...MEDIA_PARALLEL_TESTS,
  ...MEDIA_SERIAL_TESTS,
  ...UPDATE_SUBPROCESS_TESTS,
  ...VOICE_LONG_TESTS,
];
const SPECIAL_SET = new Set(SPECIAL_TESTS);

// Classify `.test.ts` files outside special projects: any file using jsdom, module mocks, global stubs,
// `process.env` mutation, or `process.chdir` stays in `unit-isolated` (`isolate: true`), while clean Node
// files run in `unit-node` (`isolate: false`, ~35% faster module reuse across files in a worker).
function collectIsolatedTsTests(): string[] {
  const out: string[] = [];
  const testsRoot = path.join(rootDir, "tests");
  if (!fs.existsSync(testsRoot)) return out;
  const visit = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
        continue;
      }
      if (!entry.name.endsWith(".test.ts")) continue;
      const rel = path.relative(rootDir, full).replaceAll("\\", "/");
      if (SPECIAL_SET.has(rel)) continue;
      const text = fs.readFileSync(full, "utf8");
      const firstLine = text.slice(0, text.indexOf("\n") === -1 ? text.length : text.indexOf("\n"));
      const needsIsolation = firstLine.includes("@vitest-environment jsdom")
        || /\bvi\.(mock|doMock|hoisted|resetModules|stubGlobal|stubEnv)\b/.test(text)
        || /process\.env\.[A-Z0-9_]+\s*=|delete\s+process\.env\./.test(text)
        || /\bprocess\.chdir\b/.test(text);
      if (needsIsolation) out.push(rel);
    }
  };
  visit(testsRoot);
  return out.sort();
}

const ISOLATED_TS_TESTS = collectIsolatedTsTests();

// Environment per file: tests that need a DOM declare `/** @vitest-environment jsdom */` in their first line.
export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    setupFiles: ["tests/helpers/setup-dom.ts"],
    globalSetup: ["tests/helpers/global-temp.ts"],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 60_000,
    pool: "forks",
    // Node 24's V8 (13.6) can abort while freeing WebAssembly code after a worker thread that ran it exits ("jit_page_->allocations_.erase(addr)
    // == 1", nodejs/node#66366, open; the V8 fix is not in a 24.x release yet). It took down the voice filter's test process once (LOOP-08).
    // The test processes keep WebAssembly code instead of collecting it; the app runs on Electron's own V8, not this Node.
    execArgv: ["--no-wasm-code-gc"],
    // Non-subprocess files run in parallel on half the logical processors (10 on the development machine, 2 on a CI runner):
    // with headroom so a test that waits for a render is not starved (LOOP-27).
    fileParallelism: true,
    maxWorkers: "50%",
    projects: [
      {
        extends: true,
        test: {
          name: "voice-long",
          include: VOICE_LONG_TESTS,
          isolate: false,
          setupFiles: [],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "unit-node",
          include: ["tests/**/*.test.ts"],
          exclude: [...SPECIAL_TESTS, ...ISOLATED_TS_TESTS],
          isolate: false,
          setupFiles: [],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "unit-isolated",
          include: ["tests/**/*.test.tsx", ...ISOLATED_TS_TESTS],
          exclude: SPECIAL_TESTS,
          isolate: true,
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "media-parallel",
          include: MEDIA_PARALLEL_TESTS,
          isolate: true,
          fileParallelism: true,
          maxWorkers: 4,
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: "media-serial",
          include: MEDIA_SERIAL_TESTS,
          isolate: true,
          fileParallelism: false,
          sequence: { groupOrder: 2 },
        },
      },
      {
        extends: true,
        test: {
          name: "update",
          include: UPDATE_SUBPROCESS_TESTS,
          isolate: true,
          fileParallelism: false,
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
});
