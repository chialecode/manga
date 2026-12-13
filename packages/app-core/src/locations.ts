import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkLibraryIntegrity, checkpointClosedLibrary, peekSchemaMeta, pokeSchemaMeta } from "@manga/storage-drizzle";
import { comparablePath, copyOwnedFile, fingerprintTree, listCopyFiles, pathsOverlap } from "./domain/file-ownership.ts";
export { ownedFileFingerprint, pathsOverlap, copyOwnedFile, listCopyFiles, fingerprintTree } from "./domain/file-ownership.ts";
import { writeFileAtomic } from "./shared/utils.ts";
import {
  CHANNELS,
  LOCATION_PARTITIONS,
  MangaError,
  type Channel,
  type LocationLayout,
  type LocationPartition,
} from "@manga/contracts";

export type PointerBody = {
  profileRoot?: string;
  channel?: Channel;
  revision?: number;
  partitions?: Partial<Record<LocationPartition, string>>;
  relocatedRoot?: string;
  redirectedTo?: string;
};

export const RELOCATION_MARKER = "RELOCATED.json";
/** Marker file beside the executable that activates portable mode (all data stays in `<dir>/data`, bypassing `%LOCALAPPDATA%`). */
export const PORTABLE_MARKER_FILE = ".manga-portable";

export type LaunchRequest = {
  channel?: Channel;
  /** Whether the process is running as the isolated test installation identity (`MANGA Test` / `MANGA Dev Test`). */
  testIdentity?: boolean;
  profileRoot?: string;
  pointerPath?: string;
  /** Directory checked for `.manga-portable` (packaged desktop builds pass `path.dirname(process.execPath)`). */
  portableSearchDir?: string;
  /** Explicit source-tree sandbox root (Tier 3, below `.manga-portable` and above `%LOCALAPPDATA%`). */
  sourceSandboxRoot?: string;
  /** Working directory fallback for `MANGA_ISOLATED=1` when `sourceSandboxRoot` is not explicitly passed. */
  cwd?: string;
  /** The system's registered Documents folder (the main process asks Electron before it starts); else `MANGA_DOCUMENTS_DIR`, else `~/Documents`. */
  documentsDir?: string;
  /** The system's registered Downloads folder; else `MANGA_DOWNLOADS_DIR`, else `~/Downloads`. */
  downloadsDir?: string;
  /** `%LOCALAPPDATA%`; else the `LOCALAPPDATA` variable, else `~/AppData/Local`. */
  localAppDataDir?: string;
  packaged?: boolean;
};

/** What the application keeps for itself (the database, settings and sealed credentials, caches, logs, the browser runtime, backups): `%LOCALAPPDATA%`. */
export const APP_PARTITIONS = ["data", "cache", "logs", "backups", "runtime"] as const satisfies readonly LocationPartition[];
/** What the person makes and looks for in the file manager: the Documents folder. Downloads go to the Downloads folder. */
export const USER_PARTITIONS = ["works", "projects", "attachments", "resources", "exports"] as const satisfies readonly LocationPartition[];

/** The folder names of each channel (A-118): all lowercase `manga`, with the release and the development build side by side. A test always names its own root. */
const APP_FOLDER: Record<Channel, string> = { release: "manga", development: "manga-dev", test: "manga-test" };
const FILES_FOLDER: Record<Channel, string> = { release: "manga", development: "manga-dev", test: "manga-test" };

export function channelFolderName(channel: Channel, testIdentity = false): string {
  const base = APP_FOLDER[channel];
  return testIdentity && channel !== "test" ? `${base}-test` : base;
}

/** If a channel folder in Documents or Downloads still has an uppercase `MANGA` directory entry on disk, rename it in place to lowercase. */
function lowercaseOnDisk(dir: string): void {
  const parent = path.dirname(dir);
  const wanted = path.basename(dir).toLowerCase();
  if (!fs.existsSync(parent)) return;
  try {
    const actual = fs.readdirSync(parent).find((entry) => entry.toLowerCase() === wanted);
    if (actual && actual !== wanted) fs.renameSync(path.join(parent, actual), path.join(parent, wanted));
  } catch {
    // Best effort: an open handle in Explorer keeps the directory entry until the next start.
  }
}

/** Rewrite an uppercase `MANGA` / `MANGA-dev` / `MANGA-test` folder segment under Documents or Downloads to lowercase `manga`. */
export function lowercaseMangaPath(target: string, bases: readonly string[]): string {
  const resolved = path.resolve(target);
  for (const base of bases) {
    const root = path.resolve(base);
    const prefix = `${comparablePath(root)}${path.sep}`;
    if (!comparablePath(resolved).startsWith(prefix)) continue;
    const rest = resolved.slice(root.length + 1).split(path.sep);
    if (rest[0] && /^MANGA(-dev(-test)?|-test)?$/.test(rest[0])) {
      rest[0] = rest[0].toLowerCase();
      lowercaseOnDisk(path.join(root, rest[0]));
      return path.join(root, ...rest);
    }
  }
  return resolved;
}

export function resolveDocumentsDir(override?: string): string {
  if (override) return path.resolve(override);
  if (process.env.MANGA_DOCUMENTS_DIR) return path.resolve(process.env.MANGA_DOCUMENTS_DIR);
  return path.join(os.homedir(), "Documents");
}

export function resolveDownloadsDir(override?: string): string {
  if (override) return path.resolve(override);
  if (process.env.MANGA_DOWNLOADS_DIR) return path.resolve(process.env.MANGA_DOWNLOADS_DIR);
  return path.join(os.homedir(), "Downloads");
}

export function resolveLocalAppData(override?: string): string {
  if (override) return path.resolve(override);
  if (process.env.LOCALAPPDATA) return path.resolve(process.env.LOCALAPPDATA);
  return path.join(os.homedir(), "AppData", "Local");
}

export function defaultChannel(packaged = false): Channel {
  const env = process.env.MANGA_CHANNEL;
  if (env && (CHANNELS as readonly string[]).includes(env)) return env as Channel;
  if (process.env.NODE_ENV === "test" || process.env.MANGA_CHANNEL === "test") return "test";
  return packaged ? "release" : "development";
}

export const defaultAppRoot = (localAppData: string, channel: Channel, testIdentity = false): string =>
  path.join(localAppData, channelFolderName(channel, testIdentity));
export const defaultFilesRoot = (documentsDir: string, channel: Channel, testIdentity = false): string =>
  path.join(documentsDir, testIdentity && channel !== "test" ? `${FILES_FOLDER[channel]}-test` : FILES_FOLDER[channel]);
export const defaultDownloadsDir = (downloadsDir: string, channel: Channel, testIdentity = false): string =>
  path.join(downloadsDir, testIdentity && channel !== "test" ? `${FILES_FOLDER[channel]}-test` : FILES_FOLDER[channel]);

/** The launcher pointer: beside the application's own data. */
export function defaultPointerPath(localAppData: string, channel: Channel, testIdentity = false): string {
  return path.join(defaultAppRoot(localAppData, channel, testIdentity), "launcher", "pointer.json");
}

/** Where versions before the split kept everything, and their pointer (A-16, replaced by A-118). */
export const legacyProfileRoot = (documentsDir: string, channel: Channel): string => path.join(documentsDir, "manga", channel);
export const legacyPointerPath = (documentsDir: string, channel: Channel): string => path.join(legacyProfileRoot(documentsDir, channel), "launcher", "pointer.json");

export function inspectDirectory(dir: string): { writable: boolean; offline: boolean } {
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const probe = path.join(dir, `.manga-write-${process.pid}`);
    fs.writeFileSync(probe, "ok");
    fs.unlinkSync(probe);
    return { writable: true, offline: false };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { writable: false, offline: code === "ENOENT" || code === "ENOTDIR" || code === "EIO" };
  }
}

export function readPointer(file: string): PointerBody | undefined {
  if (!fs.existsSync(file)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as PointerBody;
  } catch {
    return undefined;
  }
}

export function readRelocationMarker(root: string): string | undefined {
  const file = path.join(root, RELOCATION_MARKER);
  if (!fs.existsSync(file)) return undefined;
  try {
    const body = JSON.parse(fs.readFileSync(file, "utf8")) as { relocatedRoot?: string };
    return body.relocatedRoot ? path.resolve(body.relocatedRoot) : undefined;
  } catch {
    return undefined;
  }
}

export function writeRelocationMarker(oldRoot: string, newRoot: string): void {
  const body = `${JSON.stringify({ relocatedRoot: path.resolve(newRoot), at: new Date().toISOString() }, null, 2)}\n`;
  writeFileAtomic(path.join(oldRoot, RELOCATION_MARKER), body);
}

function libraryExists(root: string): boolean {
  return fs.existsSync(path.join(root, "data", "manga.sqlite"));
}

/** Follow relocatedRoot from a marker file or the library database before any pointer publish. */
export function authoritativeRoot(requestedRoot: string): { root: string; relocated: boolean } {
  const requested = path.resolve(requestedRoot);
  const marked = readRelocationMarker(requested);
  const fromDb = peekSchemaMeta(path.join(requested, "data"), "relocatedRoot");
  const relocated = marked ?? (fromDb ? path.resolve(fromDb) : undefined);
  if (!relocated || comparablePath(relocated) === comparablePath(requested)) {
    return { root: requested, relocated: false };
  }
  if (libraryExists(relocated)) return { root: relocated, relocated: true };
  throw new MangaError("LOCATION_UNAVAILABLE", "profile was relocated but the authoritative library is missing", {
    details: { requested, relocated, recovery: "choose-directory" },
  });
}

/** Written in the new application root while an old profile is being moved; found at the next start, it means the copy was cut short. */
export const UPGRADE_MARKER = "UPGRADE-IN-PROGRESS.json";

export type LocationUpgradeResult = NonNullable<LocationLayout["upgrade"]>;

const MAX_POINTER_HOPS = 16;

function resolvePointerChain(file: string): { pointerPath: string; pointer: PointerBody | undefined } {
  let currentPath = path.resolve(file);
  const visited = new Set<string>([comparablePath(currentPath)]);
  let current = readPointer(currentPath);
  for (let hop = 0; hop < MAX_POINTER_HOPS && current?.redirectedTo; hop += 1) {
    const nextPath = path.resolve(current.redirectedTo);
    const nextKey = comparablePath(nextPath);
    if (visited.has(nextKey) || !fs.existsSync(nextPath)) break;
    const next = readPointer(nextPath);
    if (!next) break;
    visited.add(nextKey);
    currentPath = nextPath;
    current = next;
  }
  return { pointerPath: currentPath, pointer: current };
}

function followPointer(file: string): PointerBody | undefined {
  return resolvePointerChain(file).pointer;
}

function nearestExisting(dir: string): string {
  let current = path.resolve(dir);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

function freeBytes(dir: string): number | null {
  try {
    const stat = fs.statfsSync(nearestExisting(dir));
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

/**
 * The move of a profile from where earlier versions kept it (`<Documents>\manga\<channel>`, or the root their pointer named) to the new places (A-118),
 * before the database is opened. Only the application's own partitions are copied (`cache` is rebuilt); the person's files stay where they
 * are and the new pointer names them as overrides. Every file is compared with its source and the database checked before the new pointer is written;
 * then the old root is marked so an older version follows. Nothing old is deleted. Any failure removes what was copied and leaves the old place working.
 */
export function upgradeLegacyLocation(options: { channel: Channel; documentsRoot: string; downloadsRoot?: string; appRoot: string; pointerPath: string; crashAt?: string }): LocationUpgradeResult | undefined {
  const { channel, documentsRoot, appRoot } = options;
  const bases = [documentsRoot, ...(options.downloadsRoot ? [options.downloadsRoot] : [])];
  lowercaseOnDisk(path.join(documentsRoot, "manga"));
  const legacyPointer = followPointer(legacyPointerPath(documentsRoot, channel));
  let from = legacyPointer?.profileRoot ? lowercaseMangaPath(legacyPointer.profileRoot, bases) : legacyProfileRoot(documentsRoot, channel);
  try { from = lowercaseMangaPath(authoritativeRoot(from).root, bases); } catch { return undefined; }
  if (!libraryExists(from) || pathsOverlap(from, appRoot)) return undefined;
  const legacyOverrides = legacyPointer?.partitions ?? {};
  const base = { from, to: appRoot, legacyPointerPath: legacyPointerPath(documentsRoot, channel) };
  const progressFile = path.join(appRoot, UPGRADE_MARKER);
  // A copy cut short last time is cleared first; a library already in the new place that no pointer names is not ours to overwrite.
  if (fs.existsSync(progressFile)) {
    try {
      const earlier = JSON.parse(fs.readFileSync(progressFile, "utf8")) as { partitions?: string[] };
      for (const name of earlier.partitions ?? []) if ((APP_PARTITIONS as readonly string[]).includes(name)) fs.rmSync(path.join(appRoot, name), { recursive: true, force: true });
      fs.rmSync(progressFile, { force: true });
    } catch {
      return { ...base, state: "failed", reason: "cleanup-failed", files: 0, bytes: 0, carried: [] };
    }
  } else if (libraryExists(appRoot)) {
    return { ...base, state: "failed", reason: "target-occupied", files: 0, bytes: 0, carried: [] };
  }
  const overrides: Partial<Record<LocationPartition, string>> = {};
  const copies: Array<{ name: LocationPartition; source: string; target: string }> = [];
  for (const name of APP_PARTITIONS) {
    // A partition the person moved themselves stays where they put it.
    if (legacyOverrides[name]) { overrides[name] = lowercaseMangaPath(legacyOverrides[name]!, bases); continue; }
    if (name === "cache") continue;
    const source = path.join(from, name);
    if (fs.existsSync(source)) copies.push({ name, source, target: path.join(appRoot, name) });
  }
  for (const name of [...USER_PARTITIONS, "downloads"] as LocationPartition[]) {
    const source = legacyOverrides[name] ? lowercaseMangaPath(legacyOverrides[name]!, bases) : path.join(from, name);
    if (legacyOverrides[name] || fs.existsSync(source)) overrides[name] = source;
  }
  const carried = Object.keys(overrides) as LocationPartition[];
  const dataMoves = copies.some((copy) => copy.name === "data");
  // The log of a library closed uncleanly is folded in first; one that cannot be written to travels with its log.
  if (dataMoves && !checkpointClosedLibrary(path.join(from, "data"))) {
    const wal = path.join(from, "data", "manga.sqlite-wal");
    if (fs.existsSync(wal) && fs.statSync(wal).size > 0) return { ...base, state: "failed", reason: "source-busy", files: 0, bytes: 0, carried };
  }
  const bytes = copies.reduce((sum, copy) => sum + directoryStats(copy.source).bytes, 0);
  const free = freeBytes(appRoot);
  if (free !== null && free < bytes + 64 * 1024 * 1024) return { ...base, state: "failed", reason: "no-space", files: 0, bytes, carried };
  let files = 0;
  try {
    fs.mkdirSync(appRoot, { recursive: true });
    fs.writeFileSync(progressFile, `${JSON.stringify({ from, partitions: copies.map((copy) => copy.name), at: new Date().toISOString() }, null, 2)}\n`);
    for (const copy of copies) {
      for (const file of listCopyFiles(copy.source)) {
        copyOwnedFile(file.absolutePath, path.join(copy.target, file.relativePath));
        files += 1;
      }
      if (fingerprintTree(copy.source).hash !== fingerprintTree(copy.target).hash) throw new MangaError("VALIDATION_ERROR", `the copy of ${copy.name} does not match its source`, { details: { reason: "mismatch", partition: copy.name } });
      if (options.crashAt === "upgrade-copy") process.exit(99);
    }
    if (dataMoves) {
      const integrity = checkLibraryIntegrity(path.join(appRoot, "data"));
      if (integrity !== "ok") throw new MangaError("VALIDATION_ERROR", "the copied library failed its integrity check", { details: { reason: "integrity" } });
    }
    if (options.crashAt === "upgrade-pointer") process.exit(99);
    persistPointer({
      revision: legacyPointer?.revision ?? 1, channel, documentsRoot, defaultRoot: appRoot, appRoot, filesRoot: appRoot, pointerPath: options.pointerPath,
      partitions: {} as LocationLayout["partitions"], overrides, writable: true, offline: false, recovery: "none",
    });
  } catch (error) {
    for (const copy of copies) fs.rmSync(copy.target, { recursive: true, force: true });
    fs.rmSync(progressFile, { force: true });
    const reason = error instanceof MangaError ? String((error.details as { reason?: string } | undefined)?.reason ?? error.code) : String((error as NodeJS.ErrnoException).code ?? "copy-failed");
    return { ...base, state: "failed", reason, files, bytes, carried };
  }
  fs.rmSync(progressFile, { force: true });
  // An older version opening the old place follows these to the new one. When the database itself stayed (its partition was moved by the person),
  // both places are the same library and nothing is marked. Best effort: a read-only old place is still read by the new pointer's owner only.
  let marked = false;
  if (dataMoves) {
    try {
      writeRelocationMarker(from, appRoot);
      marked = pokeSchemaMeta(path.join(from, "data"), "relocatedRoot", appRoot);
    } catch {
      marked = false;
    }
  }
  return { ...base, state: "migrated", files, bytes, carried, marked };
}

/**
 * Detect portable mode from a `.manga-portable` marker file in `searchDir`.
 * Requires a regular non-symlink file inside a non-reparse directory; rejects directories, symlinks, and junctions.
 * When active, returns `<searchDir>/data` as the self-contained profile root bypassing `%LOCALAPPDATA%`, Documents, and Downloads.
 */
export function detectPortableRoot(searchDir?: string): string | null {
  if (!searchDir) return null;
  const resolvedDir = path.resolve(searchDir);
  if (isReparsePath(resolvedDir)) return null;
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

export function resolveLaunchLayout(request: LaunchRequest & { crashAt?: string } = {}): LocationLayout {
  const channel = request.channel ?? defaultChannel(request.packaged);
  const testIdentity = request.testIdentity ?? (process.env.MANGA_TEST_IDENTITY === "1");
  if (channel === "test" && !request.profileRoot && !process.env.MANGA_PROFILE_ROOT) {
    throw new MangaError("LOCATION_UNAVAILABLE", "test channel requires an isolated profile root");
  }
  const documentsRoot = resolveDocumentsDir(request.documentsDir);
  const downloadsRoot = resolveDownloadsDir(request.downloadsDir);
  const localAppData = resolveLocalAppData(request.localAppDataDir);
  const bases = [documentsRoot, downloadsRoot];
  // 4-tier profile root priority:
  // 1. Explicit override (`request.profileRoot` / `MANGA_PROFILE_ROOT`)
  // 2. Portable marker (`.manga-portable` beside executable -> `<dir>/data`, bypassing `%LOCALAPPDATA%`)
  // 3. Source-tree sandbox (`request.sourceSandboxRoot` or unpackaged `MANGA_ISOLATED=1`)
  // 4. System channel default (`%LOCALAPPDATA%\manga*`, split with Documents & Downloads)
  const explicitRoot = request.profileRoot ?? process.env.MANGA_PROFILE_ROOT;
  const portableSearchDir = request.portableSearchDir ?? (request.packaged ? path.dirname(process.execPath) : undefined);
  const portableRoot = !explicitRoot && channel !== "test" ? detectPortableRoot(portableSearchDir) : null;
  const isolatedRoot = !explicitRoot && !portableRoot && channel !== "test" && !request.packaged
    ? (request.sourceSandboxRoot
        ? path.resolve(request.sourceSandboxRoot)
        : process.env.MANGA_ISOLATED === "1"
          ? path.join(path.resolve(request.cwd ?? process.cwd()), ".manga-isolated")
          : null)
    : null;
  const selfContainedRoot = portableRoot ?? isolatedRoot;
  const pinnedRoot = explicitRoot ?? selfContainedRoot ?? undefined;
  if (channel !== "test" && !selfContainedRoot) {
    if (!testIdentity) lowercaseOnDisk(path.join(documentsRoot, "manga"));
    lowercaseOnDisk(defaultFilesRoot(documentsRoot, channel, testIdentity));
    lowercaseOnDisk(defaultDownloadsDir(downloadsRoot, channel, testIdentity));
  }
  const appRoot = defaultAppRoot(localAppData, channel, testIdentity);
  const explicitPointer = request.pointerPath ?? process.env.MANGA_POINTER_FILE;
  let pointerPath = explicitPointer
    ?? (selfContainedRoot ? path.join(selfContainedRoot, "launcher", "pointer.json") : defaultPointerPath(localAppData, channel, testIdentity));
  // The first start after the split: an old profile and no new pointer. Test identities and portable/isolated roots never touch the user's real legacy location.
  let upgrade: LocationUpgradeResult | undefined;
  if (!pinnedRoot && !explicitPointer && channel !== "test" && !testIdentity && !fs.existsSync(pointerPath)) {
    upgrade = upgradeLegacyLocation({ channel, documentsRoot, downloadsRoot, appRoot, pointerPath, crashAt: request.crashAt });
    // A failed move keeps the old place working for this start, through its own pointer; the next start tries again.
    if (upgrade?.state === "failed") pointerPath = upgrade.legacyPointerPath;
  }
  const followed = resolvePointerChain(pointerPath);
  pointerPath = followed.pointerPath;
  const resolvedPointer = followed.pointer;
  let defaultRoot = pinnedRoot
    ?? (resolvedPointer?.profileRoot ? lowercaseMangaPath(resolvedPointer.profileRoot, bases) : upgrade?.state === "failed" ? upgrade.from : appRoot);
  const admitted = authoritativeRoot(defaultRoot);
  defaultRoot = admitted.root;
  // The default application root splits the profile: the person's files go to the Documents folder and downloads to the Downloads folder. A root the
  // person chose (or a portable/isolated/test root) keeps every partition under it, as before.
  const split = !pinnedRoot && comparablePath(defaultRoot) === comparablePath(appRoot);
  const filesRoot = split ? defaultFilesRoot(documentsRoot, channel, testIdentity) : defaultRoot;
  const downloads = split ? defaultDownloadsDir(downloadsRoot, channel, testIdentity) : path.join(defaultRoot, "downloads");
  const overrides: Partial<Record<LocationPartition, string>> = {};
  const partitions = Object.fromEntries(LOCATION_PARTITIONS.map((name) => [
    name,
    name === "downloads" ? downloads : (USER_PARTITIONS as readonly string[]).includes(name) ? path.join(filesRoot, name) : path.join(defaultRoot, name),
  ])) as Record<LocationPartition, string>;
  for (const [name, value] of Object.entries(resolvedPointer?.partitions ?? {})) {
    if (value && (LOCATION_PARTITIONS as readonly string[]).includes(name)) {
      partitions[name as LocationPartition] = lowercaseMangaPath(value, bases);
      overrides[name as LocationPartition] = partitions[name as LocationPartition];
    }
  }
  for (const name of LOCATION_PARTITIONS) {
    const envName = `MANGA_DIR_${name.toUpperCase()}`;
    if (process.env[envName]) {
      partitions[name] = path.resolve(process.env[envName]!);
      overrides[name] = partitions[name];
    }
  }
  const probe = inspectDirectory(partitions.data);
  return {
    revision: resolvedPointer?.revision ?? 1,
    channel,
    documentsRoot,
    defaultRoot,
    appRoot: defaultRoot,
    filesRoot,
    pointerPath,
    partitions,
    overrides,
    writable: probe.writable,
    offline: probe.offline,
    recovery: probe.writable ? "none" : probe.offline ? "retry" : "choose-directory",
    ...(upgrade ? { upgrade } : {}),
  };
}

export function persistPointer(layout: LocationLayout, crash?: () => void): void {
  fs.mkdirSync(path.dirname(layout.pointerPath), { recursive: true });
  const body = `${JSON.stringify({
    profileRoot: layout.defaultRoot,
    channel: layout.channel,
    revision: layout.revision,
    partitions: Object.keys(layout.overrides).length ? layout.overrides : undefined,
  } satisfies PointerBody, null, 2)}\n`;
  const temp = `${layout.pointerPath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, body);
  const fd = fs.openSync(temp, "r+");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  crash?.();
  fs.renameSync(temp, layout.pointerPath);
}

export function persistPointerAt(layout: LocationLayout, pointerPath: string): void {
  persistPointer({ ...layout, pointerPath });
}

export function isReparsePath(target: string): boolean {
  const resolved = path.resolve(target);
  if (!fs.existsSync(resolved)) return false;
  // A link or junction at any level redirects the path. Each level is checked itself: comparing the whole path with
  // its real path would also flag 8.3 short names (as a CI runner's temporary folder is spelled) and a different letter case, which are the same folder.
  for (let current = resolved; ; current = path.dirname(current)) {
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return true;
    } catch {
      return true;
    }
    if (path.dirname(current) === current) return false;
  }
}

export function assertSafeMigrationTarget(sourceRoot: string, targetRoot: string): void {
  const source = path.resolve(sourceRoot);
  const target = path.resolve(targetRoot);
  if (pathsOverlap(source, target)) {
    throw new MangaError("PUBLISH_CONFLICT", "migration target overlaps the current profile");
  }
  if (isReparsePath(target) || isReparsePath(source)) {
    throw new MangaError("VALIDATION_ERROR", "migration paths cannot be reparse points or links");
  }
}

export function directoryStats(dir: string): { bytes: number; fileCount: number } {
  let bytes = 0;
  let fileCount = 0;
  const visit = (file: string) => {
    if (!fs.existsSync(file)) return;
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) visit(path.join(file, name));
    } else {
      bytes += stat.size;
      fileCount += 1;
    }
  };
  visit(dir);
  return { bytes, fileCount };
}

const SCAN_BATCH = 64;

export async function scanDirectoryBatched(
  dir: string,
  signal: AbortSignal,
  batch = SCAN_BATCH,
): Promise<{ bytes: number; fileCount: number; missing: boolean; cancelled: boolean }> {
  if (!fs.existsSync(dir)) return { bytes: 0, fileCount: 0, missing: true, cancelled: false };
  const stack = [dir];
  let bytes = 0;
  let fileCount = 0;
  let seen = 0;
  const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
  while (stack.length) {
    if (signal.aborted) return { bytes, fileCount, missing: false, cancelled: true };
    const current = stack.pop()!;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      let names: string[] = [];
      try { names = fs.readdirSync(current); } catch { continue; }
      for (const name of names) stack.push(path.join(current, name));
    } else {
      bytes += stat.size;
      fileCount += 1;
    }
    seen += 1;
    if (seen % batch === 0) await yieldTurn();
  }
  return { bytes, fileCount, missing: false, cancelled: false };
}