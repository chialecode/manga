import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { VitePlugin } from "@electron-forge/plugin-vite";
import { AutoUnpackNativesPlugin } from "@electron-forge/plugin-auto-unpack-natives";
import { desktopPackageDir } from "../../scripts/desktop-paths.ts";
import { stageBundledAssets } from "../../scripts/desktop-assets.ts";
import { stageBundledPlugins } from "../../scripts/desktop-plugins.ts";
import { createBuildInfo, writeBuildInfo } from "@manga/app-core";
import { BRAND } from "@manga/app-core/identity";

const desktopRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(desktopRoot, "../..");
// Capture source inputs before Vite builds. This also gives CI's direct Forge package a provenance
// record; an absent local latest-package.json must not allow an older directory into a release.
const provenancePromise = import(pathToFileURL(path.join(repoRoot, "scripts/stage/lib.mjs")).href).then(({ stageFingerprints, loadGate }) => stageFingerprints(repoRoot, loadGate()));

/** better-sqlite3 >= 13 carries its N-API prebuilds; ship only the loader and the win32-x64 binary. */
function copyRuntimeNative(buildPath: string): void {
  const from = path.join(repoRoot, "node_modules", "better-sqlite3");
  const to = path.join(buildPath, "node_modules", "better-sqlite3");
  if (!existsSync(path.join(from, "prebuilds", "win32-x64.node"))) throw new Error("better-sqlite3 win32-x64 prebuild missing; run pnpm install");
  mkdirSync(path.join(to, "prebuilds"), { recursive: true });
  cpSync(path.join(from, "lib"), path.join(to, "lib"), { recursive: true });
  cpSync(path.join(from, "package.json"), path.join(to, "package.json"));
  cpSync(path.join(from, "LICENSE"), path.join(to, "LICENSE"));
  cpSync(path.join(from, "prebuilds", "win32-x64.node"), path.join(to, "prebuilds", "win32-x64.node"));
}

/**
 * Native modules the main process loads at run time and the bundle leaves outside: each is copied with the packages it
 * depends on (only those installed for this platform). `sharp` makes thumbnails and `@napi-rs/canvas` paints PDF pages
 * to images; `sqlite-vec` brings the vector search extension of the semantic index. Their binaries and the libraries beside them are unpacked from the app archive (see `unpack` below).
 */
function copyModules(buildPath: string, roots: string[]): void {
  const seen = new Set<string>();
  const visit = (name: string, required: boolean): void => {
    if (seen.has(name)) return;
    const from = path.join(repoRoot, "node_modules", ...name.split("/"));
    if (!existsSync(path.join(from, "package.json"))) {
      if (required) throw new Error(`${name} is missing; run pnpm install`);
      return;
    }
    seen.add(name);
    cpSync(from, path.join(buildPath, "node_modules", ...name.split("/")), { recursive: true });
    const manifest = JSON.parse(readFileSync(path.join(from, "package.json"), "utf8")) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
    for (const dependency of Object.keys(manifest.dependencies ?? {})) visit(dependency, true);
    for (const dependency of Object.keys(manifest.optionalDependencies ?? {})) visit(dependency, false);
  };
  for (const root of roots) visit(root, true);
}

/**
 * Stages `sherpa-onnx-node` and its platform binary package (`sherpa-onnx-win-x64`) directly into
 * `resources/app.asar.unpacked/node_modules/` outside `app.asar` (`AutoUnpackNativesPlugin` only unpacks
 * `.node`/`.dll`, whereas `utilityProcess` executes `resources/asr-host.cjs` outside `app.asar` and needs
 * both the JS wrapper files and native DLLs on the real filesystem).
 */
function stageUnpackedSpeechRuntime(resourcesDir: string): void {
  const packages = ["sherpa-onnx-node", ...(process.platform === "win32" && process.arch === "x64" ? ["sherpa-onnx-win-x64"] : [])];
  for (const pkg of packages) {
    const from = path.join(repoRoot, "node_modules", pkg);
    if (!existsSync(path.join(from, "package.json"))) {
      throw new Error(`${pkg} is missing; run pnpm install`);
    }
    const to = path.join(resourcesDir, "app.asar.unpacked", "node_modules", pkg);
    mkdirSync(path.dirname(to), { recursive: true });
    cpSync(from, to, { recursive: true });
  }
}

const packageVersion = process.env.MANGA_BUILD_VERSION?.trim() || JSON.parse(readFileSync(path.join(desktopRoot, "package.json"), "utf8")).version;

export default {
  outDir: desktopPackageDir,
  packagerConfig: {
    asar: {
      // Native files, the worker bundles, and the whole canvas and sherpa-onnx packages (utilityProcess loads sherpa-onnx-node + sherpa-onnx-win-x64 outside app.asar).
      unpack: "{**/{.**,**}/**/{*.node,*.dll,icudtl.dat,parse-worker.cjs,vad-worker.cjs,asr-host.cjs},**/node_modules/@napi-rs/**,**/node_modules/sherpa-onnx-node/**,**/node_modules/sherpa-onnx-win-x64/**,**/node_modules/electron-libmpv/**}",
    },
    name: BRAND,
    appVersion: packageVersion,
    executableName: BRAND,
    icon: path.join(desktopRoot, "assets/icon"),
    appCopyright: "Copyright © 2026 MANGA",
    win32metadata: {
      CompanyName: "MANGA",
      FileDescription: "二次元阅读观看、记录与辅助创作工作台",
      ProductName: BRAND,
    },
    // The Electron zip is checked against the checksums the installed electron package carries, not a SHASUMS256.txt fetched from GitHub on every
    // package: a GitHub error (a 504 once ended a gate run) no longer fails a build whose zip is already in the cache.
    download: { checksums: JSON.parse(readFileSync(path.join(repoRoot, "node_modules", "electron", "checksums.json"), "utf8")) as Record<string, string> },
  },
  rebuildConfig: {
    force: false,
    onlyModules: ["__skip_native_rebuild__"],
  },
  hooks: {
    packageAfterCopy: async (_config: unknown, buildPath: string) => {
      copyRuntimeNative(buildPath);
      if (process.platform === "win32" && process.arch === "x64" && !existsSync(path.join(repoRoot, "node_modules", "sherpa-onnx-win-x64", "sherpa-onnx.node"))) {
        throw new Error("sherpa-onnx-win-x64 prebuild missing; run pnpm install");
      }
      copyModules(buildPath, ["sharp", "@napi-rs/canvas", "sqlite-vec", "electron-updater"]);
      const mpvFrom = path.join(repoRoot, "node_modules/electron-libmpv");
      const mpvTo = path.join(buildPath, "node_modules/electron-libmpv");
      mkdirSync(path.join(mpvTo, "build/Release"), { recursive: true });
      for (const file of ["index.js", "package.json", "LICENSE.md", "build/Release/electron-libmpv.node"]) {
        cpSync(path.join(mpvFrom, file), path.join(mpvTo, file));
      }
      for (const name of ["parse-worker.cjs", "vad-worker.cjs", "asr-host.cjs"]) {
        const worker = path.join(desktopRoot, ".vite/build", name);
        if (!existsSync(worker)) throw new Error(`${name} missing after Vite build`);
        const dest = path.join(buildPath, ".vite/build", name);
        mkdirSync(path.dirname(dest), { recursive: true });
        cpSync(worker, dest);
      }
    },
    postPackage: async (_config: unknown, result: { outputPaths: string[] }) => {
      // Everything a package carries besides its code goes next to the app archive with a manifest the app checks at start.
      for (const output of result.outputPaths) {
        const resources = path.join(output, "resources");
        stageUnpackedSpeechRuntime(resources);
        stageBundledAssets(resources, { buildDir: path.join(desktopRoot, ".vite/build") });
        // The plugins that come with the application are signed with the first party's key at this point; without the key the package is not made.
        await stageBundledPlugins(resources, { appVersion: packageVersion });
        const channel = "release";
        const buildInfo = createBuildInfo({ channel, version: packageVersion, cwd: repoRoot });
        writeFileSync(path.join(resources, "channel.json"), `${JSON.stringify({ channel })}\n`);
        writeBuildInfo(resources, buildInfo);
        writeFileSync(path.join(resources, "build-provenance.json"), `${JSON.stringify({ ...(await provenancePromise), commit: buildInfo.commit })}\n`);
      }
    },
  },
  plugins: [
    new AutoUnpackNativesPlugin({}),
    new VitePlugin({
      build: [
        // Three main process files (A-128): the bootstrap main.cjs picks full-main.cjs or light-main.cjs.
        { entry: "src/main/bootstrap.ts", config: "vite.bootstrap.config.ts", target: "main" },
        { entry: "src/main/index.ts", config: "vite.main.config.ts", target: "main" },
        { entry: "src/main/light/main.ts", config: "vite.light.config.ts", target: "main" },
        { entry: "src/preload/preload.ts", config: "vite.preload.config.ts", target: "preload" },
        { entry: "src/preload/preload-light.ts", config: "vite.preload.config.ts", target: "preload" },
      ],
      renderer: [{ name: "main_window", config: "vite.renderer.config.ts" }, { name: "light_window", config: "vite.light-renderer.config.ts" }],
    }),
  ],
};
