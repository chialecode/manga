import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { channelFolderName, normalizeBrandDirectory } from "@manga/app-core/identity";

/** Bootstrap and light open resolve the same application root without opening the library. */
export type LaunchChannel = "release" | "development" | "test";
export type ChannelInfo = { channel: LaunchChannel; testIdentity: boolean };

export const PORTABLE_MARKER_FILE = ".manga-portable";

const CHANNELS: readonly LaunchChannel[] = ["release", "development", "test"];

function isReparsePathNode(target: string): boolean {
  const resolved = path.resolve(target);
  if (!fs.existsSync(resolved)) return false;
  for (let current = resolved; ; current = path.dirname(current)) {
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return true;
    } catch {
      return true;
    }
    if (path.dirname(current) === current) return false;
  }
}

/** Node-only mirror of `detectPortableRoot`: returns `<searchDir>/data` when `<searchDir>/.manga-portable` is a regular non-symlink file and `data` (if present) is a real non-symlink directory. */
export function detectPortableAppRoot(searchDir?: string): string | null {
  if (!searchDir) return null;
  const resolvedDir = path.resolve(searchDir);
  if (isReparsePathNode(resolvedDir)) return null;
  const marker = path.join(resolvedDir, PORTABLE_MARKER_FILE);
  try {
    const stat = fs.lstatSync(marker);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
  } catch {
    return null;
  }
  const dataDir = path.join(resolvedDir, "data");
  try {
    const dataStat = fs.lstatSync(dataDir);
    if (dataStat.isSymbolicLink() || !dataStat.isDirectory()) return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
  }
  return dataDir;
}

/** The channel a package was built for (`resources/channel.json`), unless the environment names one; an unpackaged start is a development build. */
export function channelInfoOf(input: { resourcesPath: string; packaged: boolean; env?: NodeJS.ProcessEnv }): ChannelInfo {
  const env = input.env ?? process.env;
  let fileChannel: LaunchChannel | undefined;
  let fileTest = false;
  const file = path.join(input.resourcesPath, "channel.json");
  if (input.packaged || fs.existsSync(file)) {
    try {
      const body = JSON.parse(fs.readFileSync(file, "utf8")) as { channel?: string; testIdentity?: boolean };
      if (body.channel === "release" || body.channel === "development") fileChannel = body.channel;
      if (body.testIdentity === true) fileTest = true;
    } catch { /* a package made before the channel was written in is a release */ }
  }
  const named = env.MANGA_CHANNEL as LaunchChannel | undefined;
  const channel = named && CHANNELS.includes(named) ? named : !input.packaged ? (fileChannel ?? "development") : (fileChannel ?? "release");
  return { channel, testIdentity: env.MANGA_TEST_IDENTITY === "1" || fileTest };
}

export function localAppData(env: NodeJS.ProcessEnv = process.env): string {
  return env.LOCALAPPDATA ? path.resolve(env.LOCALAPPDATA) : path.join(os.homedir(), "AppData", "Local");
}

export type AppRootOptions = {
  portableSearchDir?: string;
  sourceSandboxRoot?: string;
  packaged?: boolean;
  cwd?: string;
};

/** The application data root of a channel: matches `resolveLaunchLayout`'s 4-tier priority (`MANGA_PROFILE_ROOT` > `.manga-portable` > isolated sandbox > `%LOCALAPPDATA%`). */
export function appRootOf(info: ChannelInfo, env: NodeJS.ProcessEnv = process.env, options: AppRootOptions = {}): string {
  if (env.MANGA_PROFILE_ROOT) return path.resolve(env.MANGA_PROFILE_ROOT);
  if (info.channel !== "test") {
    const portable = detectPortableAppRoot(options.portableSearchDir);
    if (portable) return portable;
    if (!options.packaged || info.channel === "development") {
      if (options.sourceSandboxRoot) return path.resolve(options.sourceSandboxRoot);
      if (env.MANGA_ISOLATED === "1" || (info.channel === "development" && !info.testIdentity)) return path.join(path.resolve(options.cwd ?? process.cwd()), ".manga-isolated");
    }
  }
  const parent = localAppData(env);
  if (!info.testIdentity && info.channel === "release") normalizeBrandDirectory(parent);
  return path.join(parent, channelFolderName(info.channel, info.testIdentity));
}

/** Light open's whole footprint: its Chromium profile and running marker, its positions, its play copies and its logs. */
export function lightDirsOf(appRoot: string) {
  const root = path.join(appRoot, "light");
  return { root, runtime: path.join(root, "runtime"), positions: path.join(root, "positions.json"), cache: path.join(root, "cache"), logs: path.join(root, "logs"), windowState: path.join(root, "window.json") };
}

/** The version a package carries in `resources/build.json`; null for a start from source. */
export function packagedVersion(resourcesPath: string): string | null {
  try {
    const body = JSON.parse(fs.readFileSync(path.join(resourcesPath, "build.json"), "utf8")) as { version?: unknown };
    return typeof body.version === "string" && body.version.trim() ? body.version.trim() : null;
  } catch {
    return null;
  }
}
