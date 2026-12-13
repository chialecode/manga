import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PORTABLE_MARKER_FILE,
  detectPortableRoot,
  resolveLaunchLayout,
} from "@manga/app-core";
import {
  PORTABLE_MARKER_FILE as LAUNCH_PORTABLE_MARKER_FILE,
  appRootOf,
  detectPortableAppRoot,
  type AppRootOptions,
} from "../../apps/desktop/src/main/launch-paths.ts";
import {
  isMangaQuiet,
  shouldHideWindow,
  shouldMuteAudio,
  shouldSuppressDialogs,
} from "../../apps/desktop/src/main/quiet-mode.ts";
import { popoutsStayInactive } from "../../apps/desktop/src/main/popout-model.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("P1-3: .manga-portable 4-tier path resolution", () => {
  it("keeps PORTABLE_MARKER_FILE identical between app-core and node-only launch-paths", () => {
    expect(PORTABLE_MARKER_FILE).toBe(".manga-portable");
    expect(LAUNCH_PORTABLE_MARKER_FILE).toBe(PORTABLE_MARKER_FILE);
  });

  it("activates Tier 2 portable mode on a regular .manga-portable file, bypassing %LOCALAPPDATA%, Documents, Downloads, and legacy migration", () => {
    const root = makeTempDir("manga-portable-");
    const appDir = path.join(root, "portable-app");
    const localAppData = path.join(root, "localappdata");
    const documentsDir = path.join(root, "documents");
    const downloadsDir = path.join(root, "downloads");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, PORTABLE_MARKER_FILE), "", "utf8");

    // Seed a legacy database in Documents\manga\release to confirm portable mode NEVER touches or migrates it.
    const legacyData = path.join(documentsDir, "manga", "release", "data");
    fs.mkdirSync(legacyData, { recursive: true });
    fs.writeFileSync(path.join(legacyData, "manga.sqlite"), "legacy-sentinel", "utf8");

    const expectedRoot = path.join(appDir, "data");
    expect(detectPortableRoot(appDir)).toBe(expectedRoot);
    expect(detectPortableAppRoot(appDir)).toBe(expectedRoot);

    const layout = resolveLaunchLayout({
      channel: "release",
      packaged: true,
      portableSearchDir: appDir,
      localAppDataDir: localAppData,
      documentsDir,
      downloadsDir,
    });

    expect(layout.defaultRoot).toBe(expectedRoot);
    expect(layout.appRoot).toBe(expectedRoot);
    expect(layout.filesRoot).toBe(expectedRoot);
    expect(layout.pointerPath).toBe(path.join(expectedRoot, "launcher", "pointer.json"));
    expect(layout.upgrade).toBeUndefined();
    for (const partitionPath of Object.values(layout.partitions)) {
      expect(partitionPath.startsWith(expectedRoot + path.sep)).toBe(true);
    }
    // System directories were never created or written.
    expect(fs.existsSync(localAppData)).toBe(false);
    expect(fs.existsSync(downloadsDir)).toBe(false);

    const opts: AppRootOptions = { portableSearchDir: appDir, packaged: true };
    expect(appRootOf({ channel: "release", testIdentity: false }, { LOCALAPPDATA: localAppData }, opts)).toBe(expectedRoot);
  });

  it("enforces exact 4-tier priority: explicit profileRoot > .manga-portable > source sandbox > channel %LOCALAPPDATA%", () => {
    const root = makeTempDir("manga-tiers-");
    const explicit = path.join(root, "explicit");
    const portableDir = path.join(root, "portable");
    const sandbox = path.join(root, "sandbox");
    const localAppData = path.join(root, "local");
    const documentsDir = path.join(root, "docs");
    const downloadsDir = path.join(root, "dl");
    fs.mkdirSync(portableDir, { recursive: true });
    fs.writeFileSync(path.join(portableDir, PORTABLE_MARKER_FILE), "", "utf8");

    const channel = { channel: "development" as const, testIdentity: false };
    const env: NodeJS.ProcessEnv = { LOCALAPPDATA: localAppData };

    // Tier 1 beats Tier 2, Tier 3, Tier 4
    const tier1 = resolveLaunchLayout({
      channel: "development",
      profileRoot: explicit,
      portableSearchDir: portableDir,
      sourceSandboxRoot: sandbox,
      localAppDataDir: localAppData,
      documentsDir,
      downloadsDir,
    });
    expect(tier1.defaultRoot).toBe(path.resolve(explicit));
    expect(appRootOf(channel, { ...env, MANGA_PROFILE_ROOT: explicit }, { portableSearchDir: portableDir, sourceSandboxRoot: sandbox })).toBe(path.resolve(explicit));

    // Tier 2 beats Tier 3 and Tier 4
    const tier2 = resolveLaunchLayout({
      channel: "development",
      portableSearchDir: portableDir,
      sourceSandboxRoot: sandbox,
      localAppDataDir: localAppData,
      documentsDir,
      downloadsDir,
    });
    expect(tier2.defaultRoot).toBe(path.join(portableDir, "data"));
    expect(appRootOf(channel, env, { portableSearchDir: portableDir, sourceSandboxRoot: sandbox })).toBe(path.join(portableDir, "data"));

    // Tier 3 (sourceSandboxRoot or unpackaged MANGA_ISOLATED=1) beats Tier 4
    const noMarkerDir = path.join(root, "no-marker");
    fs.mkdirSync(noMarkerDir, { recursive: true });
    const tier3 = resolveLaunchLayout({
      channel: "development",
      packaged: false,
      portableSearchDir: noMarkerDir,
      sourceSandboxRoot: sandbox,
      localAppDataDir: localAppData,
      documentsDir,
      downloadsDir,
    });
    expect(tier3.defaultRoot).toBe(path.resolve(sandbox));
    expect(tier3.pointerPath).toBe(path.join(path.resolve(sandbox), "launcher", "pointer.json"));
    expect(appRootOf(channel, env, { portableSearchDir: noMarkerDir, sourceSandboxRoot: sandbox, packaged: false })).toBe(path.resolve(sandbox));

    // Unpackaged MANGA_ISOLATED=1 uses <cwd>/.manga-isolated; packaged ignores it and falls back to Tier 4.
    expect(appRootOf(channel, { ...env, MANGA_ISOLATED: "1" }, { packaged: false, cwd: root })).toBe(path.join(root, ".manga-isolated"));
    expect(appRootOf(channel, { ...env, MANGA_ISOLATED: "1" }, { packaged: true, cwd: root })).toBe(path.join(localAppData, "manga-dev"));

    // Tier 4 system channel default
    const tier4 = resolveLaunchLayout({
      channel: "development",
      packaged: false,
      portableSearchDir: noMarkerDir,
      localAppDataDir: localAppData,
      documentsDir,
      downloadsDir,
    });
    expect(tier4.defaultRoot).toBe(path.join(localAppData, "manga-dev"));
    expect(tier4.filesRoot).toBe(path.join(documentsDir, "manga-dev"));
  });

  it("rejects directory and symlink/junction .manga-portable markers and symlinked portable directories", () => {
    const root = makeTempDir("manga-portable-sec-");
    const dirMarkerHost = path.join(root, "dir-marker");
    fs.mkdirSync(path.join(dirMarkerHost, PORTABLE_MARKER_FILE), { recursive: true });
    expect(detectPortableRoot(dirMarkerHost)).toBeNull();
    expect(detectPortableAppRoot(dirMarkerHost)).toBeNull();

    // Symlinked directory (junction on Windows works without admin privileges)
    const realHost = path.join(root, "real-host");
    fs.mkdirSync(realHost, { recursive: true });
    fs.writeFileSync(path.join(realHost, PORTABLE_MARKER_FILE), "", "utf8");
    const linkHost = path.join(root, "link-host");
    try {
      fs.symlinkSync(realHost, linkHost, process.platform === "win32" ? "junction" : "dir");
      expect(detectPortableRoot(linkHost)).toBeNull();
      expect(detectPortableAppRoot(linkHost)).toBeNull();
    } catch {
      // Some restricted environments disallow creating symlinks.
    }

    // File symlink for .manga-portable (when permitted by OS)
    const linkFileHost = path.join(root, "link-file-host");
    const targetFile = path.join(root, "target-marker");
    fs.mkdirSync(linkFileHost, { recursive: true });
    fs.writeFileSync(targetFile, "", "utf8");
    try {
      fs.symlinkSync(targetFile, path.join(linkFileHost, PORTABLE_MARKER_FILE), "file");
      expect(detectPortableRoot(linkFileHost)).toBeNull();
      expect(detectPortableAppRoot(linkFileHost)).toBeNull();
    } catch {
      // Unprivileged Windows without Developer Mode may forbid file symlinks.
    }

    // Regular file at <portableDir>/data must be rejected (cannot be used as a directory root).
    const fileDataHost = path.join(root, "file-data-host");
    fs.mkdirSync(fileDataHost, { recursive: true });
    fs.writeFileSync(path.join(fileDataHost, PORTABLE_MARKER_FILE), "", "utf8");
    fs.writeFileSync(path.join(fileDataHost, "data"), "not-a-directory", "utf8");
    expect(detectPortableRoot(fileDataHost)).toBeNull();
    expect(detectPortableAppRoot(fileDataHost)).toBeNull();

    // Symlink / NTFS junction at <portableDir>/data must be rejected to prevent directory traversal outside portable root.
    const junctionDataHost = path.join(root, "junction-data-host");
    const escapedTarget = path.join(root, "escaped-data-target");
    fs.mkdirSync(junctionDataHost, { recursive: true });
    fs.mkdirSync(escapedTarget, { recursive: true });
    fs.writeFileSync(path.join(junctionDataHost, PORTABLE_MARKER_FILE), "", "utf8");
    try {
      fs.symlinkSync(escapedTarget, path.join(junctionDataHost, "data"), process.platform === "win32" ? "junction" : "dir");
      expect(detectPortableRoot(junctionDataHost)).toBeNull();
      expect(detectPortableAppRoot(junctionDataHost)).toBeNull();
    } catch {
      // Some restricted environments disallow creating symlinks/junctions.
    }

    // Existing normal directory at <portableDir>/data is accepted.
    const realDataHost = path.join(root, "real-data-host");
    fs.mkdirSync(path.join(realDataHost, "data"), { recursive: true });
    fs.writeFileSync(path.join(realDataHost, PORTABLE_MARKER_FILE), "", "utf8");
    expect(detectPortableRoot(realDataHost)).toBe(path.join(realDataHost, "data"));
    expect(detectPortableAppRoot(realDataHost)).toBe(path.join(realDataHost, "data"));
  });
});

describe("P1-3: unified MANGA_QUIET=1 quiet flag", () => {
  it("recognizes MANGA_QUIET=1/true/yes and disables focus steal, audio, popouts, and native dialogs", () => {
    for (const val of ["1", "true", "TRUE", "yes", " 1 "]) {
      const env = { MANGA_QUIET: val };
      expect(isMangaQuiet(env)).toBe(true);
      expect(shouldHideWindow({ smoke: false, env })).toBe(true);
      expect(shouldMuteAudio({ smoke: false, env })).toBe(true);
      expect(shouldSuppressDialogs({ smoke: false, env })).toBe(true);
    }
    for (const val of [undefined, "", "0", "false", "no"]) {
      const env = val === undefined ? {} : { MANGA_QUIET: val };
      expect(isMangaQuiet(env)).toBe(false);
      expect(shouldHideWindow({ smoke: false, env })).toBe(false);
      expect(shouldMuteAudio({ smoke: false, env })).toBe(false);
      expect(shouldSuppressDialogs({ smoke: false, env })).toBe(false);
    }
    expect(shouldHideWindow({ smoke: false, env: { MANGA_WINDOW_HIDDEN: "1" } })).toBe(true);
    expect(shouldHideWindow({ smoke: true, env: {} })).toBe(true);
    expect(popoutsStayInactive({ smoke: false, hideWindow: false, quiet: true, testIdentity: false, channel: "release" })).toBe(true);
  });

  it("wires MANGA_QUIET across desktop main, light main, bootstrap, detached installer, and CI", () => {
    const readRel = (rel: string) => fs.readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
    expect(readRel("apps/desktop/src/main/index.ts")).toContain("shouldHideWindow");
    expect(readRel("apps/desktop/src/main/index.ts")).toContain("shouldSuppressDialogs");
    expect(readRel("apps/desktop/src/main/light/main.ts")).toContain("isMangaQuiet");
    expect(readRel("apps/desktop/src/main/bootstrap.ts")).toContain("shouldSuppressDialogs");
    expect(readRel("apps/desktop/src/main/detached-installer.ts")).toContain("MANGA_QUIET");
    expect(readRel(".github/workflows/ci.yml")).toMatch(/MANGA_QUIET:\s*["']?1["']?/);
  });
});
