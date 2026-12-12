import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import esbuild from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MANIFEST_NAME, REQUIRED_ASSETS, verifyBundledAssets, type AssetManifest } from "../../apps/desktop/src/main/bundled-assets.ts";
import { locateAsrHostEntry, locateGtcrnModel } from "../../apps/desktop/src/main/asr-service.ts";
import { stageBundledAssets } from "../../scripts/desktop-assets.ts";
import { VadWorkerClient, locateVadAssets } from "../../packages/app-core/src/voice/vad-client.ts";
import { locateFfmpeg } from "../../packages/app-core/src/media/ffmpeg.ts";
import { locateSubtitleFont } from "../../packages/app-core/src/media/subtitle-font.ts";
import rendererConfig from "../../apps/desktop/vite.renderer.config.ts";
import lightRendererConfig from "../../apps/desktop/vite.light-renderer.config.ts";
import { join, quiet, tone } from "../helpers/voice.ts";
import { mediaPrerequisitesAbsent } from "../helpers/prerequisites.ts";

const repo = path.resolve(import.meta.dirname, "../..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "manga-assets-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const write = (file: string, content: string | Buffer) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };

/**
 * A repository root with the real lock files and the real voice model and runtime (they are small and the worker test
 * needs them), but tiny stand-ins for FFmpeg and PDF.js, so staging does not copy 180 MB each time.
 */
function fakeRoot(): string {
  const root = path.join(tmp, "root");
  fs.mkdirSync(path.join(root, "scripts", "tools"), { recursive: true });
  for (const name of ["ffmpeg.lock.json", "silero-vad.lock.json", "gtcrn.lock.json", "rqbit.lock.json", "speech-asr.lock.json", "subtitle-font.lock.json"]) {
    fs.copyFileSync(path.join(repo, "scripts", "tools", name), path.join(root, "scripts", "tools", name));
  }
  for (const name of ["LICENSE", "THIRD-PARTY-NOTICES.txt"]) {
    fs.copyFileSync(path.join(repo, name), path.join(root, name));
  }
  const ffmpegLock = JSON.parse(fs.readFileSync(path.join(repo, "scripts", "tools", "ffmpeg.lock.json"), "utf8")) as { version: string };
  const home = path.join(root, "dist", "tools", "ffmpeg", ffmpegLock.version);
  for (const name of ["ffmpeg.exe", "ffprobe.exe", "ffplay.exe", "avcodec-62.dll", "avutil-60.dll"]) write(path.join(home, "bin", name), `stand-in ${name}`);
  write(path.join(home, "LICENSE.txt"), "GNU LESSER GENERAL PUBLIC LICENSE\n");
  const silero = path.join(repo, "dist", "tools", "silero-vad");
  for (const name of ["silero_vad.onnx", "LICENSE"]) {
    if (!fs.existsSync(path.join(silero, name))) throw new Error("the Silero model is not in the tool cache; run: node scripts/tools/fetch-silero-vad.mjs");
    write(path.join(root, "dist", "tools", "silero-vad", name), fs.readFileSync(path.join(silero, name)));
  }
  const gtcrn = path.join(repo, "dist", "tools", "gtcrn");
  for (const name of ["gtcrn_simple.onnx", "LICENSE"]) {
    if (!fs.existsSync(path.join(gtcrn, name))) throw new Error("the GTCRN denoiser model is not in the tool cache; run: node scripts/tools/fetch-gtcrn.mjs");
    write(path.join(root, "dist", "tools", "gtcrn", name), fs.readFileSync(path.join(gtcrn, name)));
  }
  // Stand-in rqbit binary & Apache-2.0 licence text so staging does not copy 12 MiB on every unit test run.
  write(path.join(root, "dist", "tools", "rqbit", "rqbit.exe"), "stand-in rqbit");
  write(path.join(root, "dist", "tools", "rqbit", "LICENSE"), "Apache License Version 2.0\n");
  // Stand-in ASR smoke model in the local tool cache: packaging must NEVER stage ASR models into resources/.
  write(path.join(root, "dist", "tools", "asr", "sense-voice-funasr-nano-int8", "model.int8.onnx"), "stand-in-asr-model-never-bundled");
  write(path.join(root, "dist", "tools", "asr", "sense-voice-funasr-nano-int8", "tokens.txt"), "<blk> 0\n");
  // The subtitle font is eight megabytes: a stand-in file takes its place, the licence is the real one.
  write(path.join(root, "dist", "tools", "subtitle-font", "NotoSansSC-Regular.otf"), "stand-in font");
  write(path.join(root, "dist", "tools", "subtitle-font", "LICENSE"), "SIL OPEN FONT LICENSE Version 1.1\n");
  const ortFrom = path.join(repo, "node_modules", "onnxruntime-web");
  for (const name of ["ort.node.min.js", "ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"]) write(path.join(root, "node_modules", "onnxruntime-web", "dist", name), fs.readFileSync(path.join(ortFrom, "dist", name)));
  write(path.join(root, "node_modules", "onnxruntime-web", "package.json"), fs.readFileSync(path.join(ortFrom, "package.json")));
  const commonFrom = path.join(repo, "node_modules", "onnxruntime-common");
  fs.cpSync(commonFrom, path.join(root, "node_modules", "onnxruntime-common"), { recursive: true, filter: (from) => !/\.(d\.ts|map)$/.test(from) });
  const pdfjs = path.join(root, "node_modules", "pdfjs-dist");
  write(path.join(pdfjs, "package.json"), JSON.stringify({ name: "pdfjs-dist", version: "0.0.0-test" }));
  write(path.join(pdfjs, "LICENSE"), "Apache License\n");
  write(path.join(pdfjs, "legacy", "build", "pdf.mjs"), "export {};\n");
  write(path.join(pdfjs, "legacy", "build", "pdf.worker.mjs"), "export {};\n");
  write(path.join(pdfjs, "cmaps", "a.bcmap"), "cmap");
  return root;
}

let root: string;
let renderer: string;
let build: string;
let resources: string;
let manifest: AssetManifest;

beforeAll(async () => {
  if (mediaPrerequisitesAbsent) return;
  // The package may be unpacked under a folder whose own package.json says "module" (this is how a build inside the repository looks).
  write(path.join(tmp, "package.json"), JSON.stringify({ private: true, type: "module" }));
  root = fakeRoot();
  renderer = path.join(tmp, "renderer");
  write(path.join(renderer, "assets", "jassub-worker-AAA.wasm"), "wasm-legacy");
  write(path.join(renderer, "assets", "jassub-worker-modern-BBB.wasm"), "wasm-modern");
  write(path.join(renderer, "assets", "worker-CCC.js"), "x".repeat(60_000));
  write(path.join(renderer, "assets", "worker-DDD.js"), "tiny");
  build = path.join(tmp, "build");
  write(path.join(build, "parse-worker.cjs"), "module.exports = {};\n");
  write(path.join(build, "asr-host.cjs"), "module.exports = {};\n");
  // The real worker bundle, built the way the main bundle builds it.
  await esbuild.build({ absWorkingDir: repo, entryPoints: ["packages/app-core/src/voice/vad-worker.ts"], outfile: path.join(build, "vad-worker.cjs"), bundle: true, platform: "node", format: "cjs" });
  resources = path.join(tmp, "resources");
  manifest = stageBundledAssets(resources, { repoRoot: root, rendererDir: renderer, buildDir: build });
}, 60_000);

describe.skipIf(mediaPrerequisitesAbsent)("what a package carries", () => {
  it("stages every required asset, with sizes and hashes, and checks out", () => {
    const ids = new Set(manifest.assets.map((asset) => asset.id));
    for (const id of REQUIRED_ASSETS) expect(ids.has(id), id).toBe(true);
    for (const asset of manifest.assets) {
      expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(asset.path).not.toContain("\\");
    }
    expect(verifyBundledAssets(resources, { deep: true })).toEqual({ ok: true, problems: [] });
  });

  it("leaves the player out of the FFmpeg copy and ships its licence and where to get the source", () => {
    const ffmpeg = path.join(resources, "ffmpeg");
    expect(fs.readdirSync(path.join(ffmpeg, "bin")).sort()).toEqual(["avcodec-62.dll", "avutil-60.dll", "ffmpeg.exe", "ffprobe.exe"]);
    expect(fs.readFileSync(path.join(ffmpeg, "LICENSE.txt"), "utf8")).toContain("LESSER GENERAL PUBLIC LICENSE");
    const source = fs.readFileSync(path.join(ffmpeg, "SOURCE.txt"), "utf8");
    expect(source).toContain("GNU Lesser General Public License");
    expect(source).toContain("https://github.com/FFmpeg-Builds/FFmpeg-Builds");
    expect(source).toMatch(/the commit in the version string above: [0-9a-f]{10}/);
    expect(source).toMatch(/sha256: [0-9a-f]{64}/);
    expect(source).toContain("replaced");
  });

  it("lists third-party notices whose files are in the package", () => {
    expect(manifest.notices.map((notice) => notice.name)).toEqual(["FFmpeg", "Silero VAD", "GTCRN", "rqbit", "ONNX Runtime Web", "Noto Sans SC", "PDF.js", "Bundled Open-Source Dependencies"]);
    for (const notice of manifest.notices) {
      expect(notice.license.length, notice.name).toBeGreaterThan(0);
      expect(notice.source, notice.name).toMatch(/^https:\/\//);
      for (const file of notice.files) expect(fs.existsSync(path.join(resources, file)), file).toBe(true);
    }
    expect(fs.readFileSync(path.join(resources, "LICENSE"), "utf8")).toBe(fs.readFileSync(path.join(repo, "LICENSE"), "utf8"));
    expect(fs.readFileSync(path.join(resources, "THIRD-PARTY-NOTICES.txt"), "utf8")).toBe(fs.readFileSync(path.join(repo, "THIRD-PARTY-NOTICES.txt"), "utf8"));
  });

  it("describes the subtitle renderer's files from the app window build", () => {
    const byId = Object.fromEntries(manifest.assets.map((asset) => [asset.id, asset]));
    expect(byId["jassub-wasm"]!.path).toBe("app.asar/.vite/renderer/main_window/assets/jassub-worker-AAA.wasm");
    expect(byId["jassub-wasm-modern"]!.path).toContain("jassub-worker-modern-BBB.wasm");
    // The big worker file, not the tiny one with the same prefix.
    expect(byId["jassub-worker"]!.path).toContain("worker-CCC.js");
  });

  it("carries the subtitle renderer's fallback font with its licence, and the app finds it where it looks in a packaged build (AT-84)", () => {
    const byId = Object.fromEntries(manifest.assets.map((asset) => [asset.id, asset]));
    expect(byId["subtitle-font"]!.path).toBe("subtitle-font/NotoSansSC-Regular.otf");
    expect(byId["subtitle-font-license"]!.path).toBe("subtitle-font/LICENSE");
    expect(fs.readFileSync(path.join(resources, "subtitle-font", "LICENSE"), "utf8")).toContain("OPEN FONT LICENSE");
    const notice = manifest.notices.find((item) => item.name === "Noto Sans SC")!;
    expect(notice.license).toBe("OFL-1.1");
    expect(notice.source).toMatch(/^https:\/\/github\.com\/notofonts\/noto-cjk\/tree\/[0-9a-f]{40}$/);
    const found = locateSubtitleFont({ env: {}, resourcesPath: resources, cwd: tmp });
    expect(found?.path).toBe(path.join(resources, "subtitle-font", "NotoSansSC-Regular.otf"));
  });

  it("finds the tools where the app looks for them in a packaged build, and never bundles ASR models", () => {
    const tools = locateFfmpeg({ env: {}, resourcesPath: resources, cwd: tmp });
    expect(tools?.ffmpeg).toBe(path.join(resources, "ffmpeg", "bin", "ffmpeg.exe"));
    const vad = locateVadAssets({ env: {}, resourcesPath: resources, cwd: tmp });
    expect(vad?.modelPath).toBe(path.join(resources, "vad", "silero_vad.onnx"));
    expect(vad?.ortEntry).toBe(path.join(resources, "vad", "ort", "ort.node.min.js"));
    expect(locateGtcrnModel({ env: {}, resourcesPath: resources, cwd: tmp })).toBe(path.join(resources, "gtcrn", "gtcrn_simple.onnx"));
    expect(locateAsrHostEntry({ resourcesPath: resources, baseDir: tmp, cwd: tmp })).toBe(path.join(resources, "asr-host.cjs"));
    expect(fs.readFileSync(path.join(resources, "gtcrn", "LICENSE"), "utf8")).toContain("MIT License");
    expect(fs.existsSync(path.join(resources, "asr"))).toBe(false);
    expect(manifest.assets.some((asset) => /asr\/|sense-voice|qwen3-asr|funasr-nano|model\.int8\.onnx/i.test(asset.path))).toBe(false);
  });

  it("runs the voice filter from the staged layout with the bundled worker file", async () => {
    const client = new VadWorkerClient({ resourcesPath: resources, workerPath: path.join(resources, "vad-worker.cjs"), assets: locateVadAssets({ env: {}, resourcesPath: resources, cwd: tmp }) });
    try {
      expect(client.available, client.unavailableReason).toBe(true);
      const pcm = join(quiet(1000), tone(1500), quiet(1000));
      const file = path.join(tmp, "probe.pcm");
      fs.writeFileSync(file, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      const probabilities = await client.analyzeFile(file);
      expect(probabilities.length).toBe(Math.floor(pcm.length / 512));
      expect(Math.max(...probabilities)).toBeGreaterThanOrEqual(0);
    } finally {
      client.dispose();
    }
  }, 60_000);
});

describe.skipIf(mediaPrerequisitesAbsent)("a package that is missing something stops at start", () => {
  const copyResources = (name: string) => {
    const target = path.join(tmp, name);
    fs.cpSync(resources, target, { recursive: true });
    return target;
  };

  it("says the manifest is missing", () => {
    const dir = copyResources("no-manifest");
    fs.rmSync(path.join(dir, MANIFEST_NAME));
    const check = verifyBundledAssets(dir);
    expect(check.ok).toBe(false);
    expect(check.problems[0]).toContain(MANIFEST_NAME);
  });

  it("names each missing file", () => {
    const dir = copyResources("missing-files");
    fs.rmSync(path.join(dir, "ffmpeg", "bin", "ffmpeg.exe"));
    fs.rmSync(path.join(dir, "vad", "silero_vad.onnx"));
    const check = verifyBundledAssets(dir);
    expect(check.ok).toBe(false);
    expect(check.problems).toEqual(expect.arrayContaining(["ffmpeg/bin/ffmpeg.exe is missing", "vad/silero_vad.onnx is missing"]));
  });

  it("catches a truncated file by its size, and a changed one by its hash when asked to look closely", () => {
    const dir = copyResources("changed");
    fs.appendFileSync(path.join(dir, "vad-worker.cjs"), "\n// tampered");
    expect(verifyBundledAssets(dir).problems).toEqual(["vad-worker.cjs has the wrong size"]);
    const same = copyResources("same-size");
    const file = path.join(same, "parse-worker.cjs");
    const bytes = fs.readFileSync(file);
    bytes[0] = bytes[0] === 0x6d ? 0x4d : 0x6d;
    fs.writeFileSync(file, bytes);
    expect(verifyBundledAssets(same).ok).toBe(true);
    expect(verifyBundledAssets(same, { deep: true }).problems).toEqual(["parse-worker.cjs does not match its hash"]);
  });

  it("notices a required asset that the manifest no longer lists", () => {
    const dir = copyResources("unlisted");
    const file = path.join(dir, MANIFEST_NAME);
    const edited = JSON.parse(fs.readFileSync(file, "utf8")) as AssetManifest;
    edited.assets = edited.assets.filter((asset) => asset.id !== "vad-model");
    fs.writeFileSync(file, JSON.stringify(edited));
    expect(verifyBundledAssets(dir).problems).toEqual(["the package does not list vad-model"]);
  });

  it("refuses a manifest of an unknown format", () => {
    const dir = copyResources("unknown-format");
    fs.writeFileSync(path.join(dir, MANIFEST_NAME), JSON.stringify({ version: 2, assets: [] }));
    expect(verifyBundledAssets(dir).ok).toBe(false);
  });
});

describe.skipIf(mediaPrerequisitesAbsent)("packaging stops when a tool is not in the cache", () => {
  it("names the command that fetches FFmpeg, the voice filter model, and the GTCRN denoiser model", () => {
    const empty = path.join(tmp, "empty-root");
    fs.mkdirSync(path.join(empty, "scripts", "tools"), { recursive: true });
    for (const name of ["ffmpeg.lock.json", "silero-vad.lock.json", "gtcrn.lock.json", "rqbit.lock.json", "subtitle-font.lock.json"]) {
      fs.copyFileSync(path.join(repo, "scripts", "tools", name), path.join(empty, "scripts", "tools", name));
    }
    expect(() => stageBundledAssets(path.join(tmp, "out1"), { repoRoot: empty, rendererDir: renderer, buildDir: build })).toThrow(/fetch-ffmpeg\.mjs/);
    // FFmpeg present, Silero model absent.
    const ffmpegLock = JSON.parse(fs.readFileSync(path.join(repo, "scripts", "tools", "ffmpeg.lock.json"), "utf8")) as { version: string };
    write(path.join(empty, "dist", "tools", "ffmpeg", ffmpegLock.version, "bin", "ffmpeg.exe"), "x");
    write(path.join(empty, "dist", "tools", "ffmpeg", ffmpegLock.version, "LICENSE.txt"), "x");
    expect(() => stageBundledAssets(path.join(tmp, "out2"), { repoRoot: empty, rendererDir: renderer, buildDir: build })).toThrow(/fetch-silero-vad\.mjs/);
    // Silero + ONNX Runtime Web present, GTCRN absent.
    for (const name of ["silero_vad.onnx", "LICENSE"]) {
      write(path.join(empty, "dist", "tools", "silero-vad", name), fs.readFileSync(path.join(repo, "dist", "tools", "silero-vad", name)));
    }
    fs.cpSync(path.join(root, "node_modules", "onnxruntime-web"), path.join(empty, "node_modules", "onnxruntime-web"), { recursive: true });
    fs.cpSync(path.join(root, "node_modules", "onnxruntime-common"), path.join(empty, "node_modules", "onnxruntime-common"), { recursive: true });
    expect(() => stageBundledAssets(path.join(tmp, "out2-gtcrn"), { repoRoot: empty, rendererDir: renderer, buildDir: build })).toThrow(/fetch-gtcrn\.mjs/);
    // GTCRN present, rqbit absent.
    for (const name of ["gtcrn_simple.onnx", "LICENSE"]) {
      write(path.join(empty, "dist", "tools", "gtcrn", name), fs.readFileSync(path.join(repo, "dist", "tools", "gtcrn", name)));
    }
    expect(() => stageBundledAssets(path.join(tmp, "out2-rqbit"), { repoRoot: empty, rendererDir: renderer, buildDir: build })).toThrow(/fetch-rqbit\.mjs/);
  });

  it("stops when a worker bundle or the app window build is missing", () => {
    const noWorker = path.join(tmp, "no-worker");
    fs.mkdirSync(noWorker);
    expect(() => stageBundledAssets(path.join(tmp, "out3"), { repoRoot: root, rendererDir: renderer, buildDir: noWorker })).toThrow(/parse-worker\.cjs is missing/);
    expect(() => stageBundledAssets(path.join(tmp, "out4"), { repoRoot: root, rendererDir: path.join(tmp, "nowhere"), buildDir: build })).toThrow(/app window is not built/);
  });
});

describe("license and third-party notices compliance", () => {
  it("ships standard MIT LICENSE and MIT manifests across the workspace", () => {
    const licenseText = fs.readFileSync(path.join(repo, "LICENSE"), "utf8");
    expect(licenseText).toContain("MIT License");
    expect(licenseText).toContain("Copyright (c) 2026 ChialeCode");
    expect(licenseText).toContain("Permission is hereby granted, free of charge");
    const manifests = [
      "package.json",
      "apps/desktop/package.json",
      "packages/app-core/package.json",
      "packages/contracts/package.json",
      "packages/i18n/package.json",
      "packages/kernel/package.json",
      "packages/model-protocol/package.json",
      "packages/plugin-sdk/package.json",
      "packages/storage-drizzle/package.json",
    ];
    for (const rel of manifests) {
      const pkg = JSON.parse(fs.readFileSync(path.join(repo, rel), "utf8")) as { license?: string };
      expect(pkg.license, rel).toBe("MIT");
    }
  });

  it("keeps THIRD-PARTY-NOTICES.txt aligned with bundled Apache-2.0/third-party dependency versions and full Apache-2.0 text", () => {
    const notices = fs.readFileSync(path.join(repo, "THIRD-PARTY-NOTICES.txt"), "utf8");
    expect(notices).toContain("Apache License");
    expect(notices).toContain("Version 2.0, January 2004");
    expect(notices).toContain("END OF TERMS AND CONDITIONS");
    expect(notices).toContain("Copyright (c) 2026 HaujetZhao");
    expect(notices).toContain("https://github.com/vercel/ai-elements");
    expect(notices).toContain("Copyright OpenJS Foundation and other contributors");
    const readDeps = (rel: string): Record<string, string> => {
      const pkg = JSON.parse(fs.readFileSync(path.join(repo, rel), "utf8")) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
      return { ...pkg.dependencies, ...pkg.optionalDependencies };
    };
    const tracked: Array<[string, string]> = [
      ["drizzle-orm", readDeps("packages/storage-drizzle/package.json")["drizzle-orm"]!],
      ["@mozilla/readability", readDeps("packages/app-core/package.json")["@mozilla/readability"]!],
      ["opencc-js", readDeps("packages/app-core/package.json")["opencc-js"]!],
      ["sharp", readDeps("packages/app-core/package.json").sharp!],
      ["sqlite-vec", readDeps("packages/app-core/package.json")["sqlite-vec"]!],
      ["pdfjs-dist", readDeps("apps/desktop/package.json")["pdfjs-dist"]!],
      ["sherpa-onnx-node", readDeps("apps/desktop/package.json")["sherpa-onnx-node"]!],
      ["jassub", readDeps("apps/desktop/package.json").jassub!],
    ];
    for (const [pkg, ver] of tracked) {
      expect(notices, `${pkg} ${ver}`).toContain(`${pkg} ${ver}`);
    }
  });

  it("aliases GPL-3.0 rvfc-polyfill to an empty stub in both renderer Vite configs and omits it from bundled jassub", async () => {
    const expectedStub = path.resolve(repo, "apps/desktop/stubs/rvfc-polyfill.mjs");
    expect(fs.existsSync(expectedStub)).toBe(true);
    const stubText = fs.readFileSync(expectedStub, "utf8");
    expect(stubText).not.toContain("_rvfcpolyfillmap");
    for (const [name, config] of [["main renderer", rendererConfig], ["light renderer", lightRendererConfig]] as const) {
      const alias = config.resolve?.alias as Record<string, string> | undefined;
      expect(alias?.["rvfc-polyfill"], name).toBe(expectedStub);
    }
    const bundled = await esbuild.build({
      absWorkingDir: repo,
      stdin: { contents: "import JASSUB from 'jassub'; export default JASSUB;", resolveDir: path.join(repo, "apps/desktop"), loader: "js" },
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      metafile: true,
      alias: { "rvfc-polyfill": expectedStub },
      external: ["*.wasm"],
    });
    const inputs = Object.keys(bundled.metafile.inputs).map((file) => file.replaceAll("\\", "/"));
    expect(inputs.some((file) => file.endsWith("apps/desktop/stubs/rvfc-polyfill.mjs"))).toBe(true);
    expect(inputs.some((file) => file.includes("node_modules/rvfc-polyfill"))).toBe(false);
    expect(bundled.outputFiles[0]!.text).not.toContain("_rvfcpolyfillmap");
  });
});
