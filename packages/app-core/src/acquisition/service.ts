import fs from "node:fs";
import path from "node:path";
import {
  MangaError, createId, type DownloadDestination, type DownloadPreview,
  type AcquisitionBudget, type AcquisitionImportState, type AcquisitionJobView,
  type AcquisitionPauseReason, type AcquisitionPublishState, type AcquisitionSettings, type AcquisitionSettingsPatch,
  type AcquisitionStage, type AcquisitionState, type NoticeEmitter,
} from "@manga/contracts";
import type { DrizzleStore } from "@manga/storage-drizzle";
import type { ScanService } from "../library-scan/service.ts";
import { isOfflinePrivacyLockError, OfflinePrivacyLock } from "../net/offline-lock.ts";
import type {
  AcquisitionDhtStats, AcquisitionEngine, AcquisitionEngineEvent, AcquisitionEngineStateInfo,
  AcquisitionPeerCounts, AcquisitionPeerDetail,
} from "./engine-port.ts";
import { TargetTaken, absUnder, decidePlacement, normalizeSubdir, publishFile, sha256File, unsafeEntryPath } from "./files.ts";
import { base32ToHex, parseAndSanitizeMagnet, parseTorrentBytes, type ParsedTorrent } from "./rqbit/bencode.ts";
import { redactTrackerUrl } from "./rqbit/trackers.ts";
import { readAcquisitionSettings, writeAcquisitionSettings } from "./settings.ts";

/**
 * Fetching things through the built-in BitTorrent engine (A-160), into a folder the person already authorized as a library path (ACQ-01—03). The engine only moves
 * bytes and says what happened; this service decides everything else: where files go, whether there is room, what a failure means, and what a restart
 * does. A job is a row, and every step it takes is written down before it is done, so each can be repeated after a crash.
 *
 *   metadata → choosing → downloading → verifying → publishing → importing → done
 *
 * `paused` (by the person, or because the engine went away), `failed` (with the stage it stopped in) and `cancelled` are the other places a job can be.
 */

export type AcquisitionFault = "after-verify" | "after-publish" | "before-import" | "after-scan";
export type AcquisitionNetwork = { dht?: boolean; lsd?: boolean; natUpnp?: boolean; natPmp?: boolean; torrentPort?: number };

export type AcquisitionOptions = {
  store: DrizzleStore;
  /** The transfer engine: the built-in `rqbit` engine in the application, an in-process stand-in in tests. */
  engine: AcquisitionEngine;
  scan: Pick<ScanService, "enqueue" | "whenIdle" | "status">;
  /** Where staged downloads live: `<root>/<jobId>/{data,engine}`. */
  /** Where a download is held until it is published: the application's own cache (`<LOCALAPPDATA>mangacacheacquisition`), never the Downloads folder. */
  stagingRoot: string;
  /** Where earlier versions held it (`<Downloads>mangaacquisition`): what is there moves to `stagingRoot` once, and the emptied folders go. */
  legacyStagingRoot?: string;
  notify: NoticeEmitter<"acquisition.changed" | "acquisition.done" | "acquisition.seedStopped" | "acquisition.engineError" | "acquisition.settingsChanged">;
  /** The network the engine may use. The default reaches the public DHT; tests keep it to the loopback address. */
  network?: AcquisitionNetwork;
  /** Transport-layer 0-Byte offline privacy lock; blocks starting/enqueuing BitTorrent transfers when enabled. */
  offlineLock?: OfflinePrivacyLock;
  freeBytes?: (dir: string) => number | null;
  /** Always copy instead of linking a published file, as happens across volumes; for tests that have one volume. */
  forceCopy?: boolean;
  fault?: (point: AcquisitionFault, info: { jobId: string; index?: number }) => void | Promise<void>;
  now?: () => number;
  progressPersistMs?: number;
  progressNoticeMs?: number;
};

export type { AcquisitionJobView };

export type AcquisitionInspectView = {
  jobId: string;
  infoHash: string | null;
  state: AcquisitionState;
  dht: AcquisitionDhtStats;
  peers: AcquisitionPeerDetail[];
  peerCounts: AcquisitionPeerCounts;
  /** Redacted tracker URLs (credentials and passkey query strings removed). */
  trackers: string[];
  stalled: boolean;
  stallHint: "paused" | "queued" | "dht-bootstrapping" | "no-peers" | null;
  engineVersion: string | null;
  enginePid: number | null;
  fileProgress: Record<number, number>;
};

export type AcquisitionAddBatchResult = {
  added: AcquisitionJobView[];
  errors: Array<{ index: number; code: string; message: string }>;
};

/**
 * What the page knows of the engine. The built-in engine starts on demand and unloads itself when idle, so a stopped process is still a usable engine:
 * `running` means a download can be started now (the engine is present); `reason` says why not.
 */
export type AcquisitionEngineView = { available: boolean; running: boolean; engineId: string; state: string; reason: "no-engine" | null };

type JobRow = {
  id: string; engine: string; resume_format: string; source_kind: "magnet" | "torrent"; source_ref: string; info_hash: string | null; name: string; state: AcquisitionState;
  paused_from: AcquisitionState | null; paused_reason: AcquisitionPauseReason | null; stage: AcquisitionStage | null; error_json: string | null; path_id: string; subdir: string; budget_json: string;
  total_bytes: number; selected_bytes: number; downloaded_bytes: number; uploaded_bytes: number; seeding: number; seed_ratio: number; seed_up_kbps: number; epoch: number;
  work_id: string | null; source_id: string | null; external_ref: string | null; external_url: string | null; queue_position: number | null;
  created_at: string; updated_at: string; finished_at: string | null;
};
type EntryRow = {
  job_id: string; idx: number; path: string; length: number; selected: number; verified: number; fingerprint: string | null; publish_state: AcquisitionPublishState;
  target_rel: string | null; import_state: AcquisitionImportState; resource_id: string | null; revision_id: string | null; note: string | null;
};
type Live = {
  down: number;
  up: number;
  peers: number;
  downloaded: number;
  uploaded: number;
  fileProgress?: Record<number, number>;
  persistedAt: number;
  noticedAt: number;
};
type EngineInfo = { engine: string; resumeFormat: string };

const TRANSFER_STATES: readonly AcquisitionState[] = ["metadata", "choosing", "downloading", "verifying"];
const TERMINAL_STATES: readonly AcquisitionState[] = ["done", "failed", "cancelled"];
const MAX_ENTRIES = 100_000;
const MAX_TORRENT_FILE = 8 * 1024 * 1024;
const MIN_ROOM = 64 * 1024 * 1024;
const MAGNET = /^magnet:\?/i;
/** A BitTorrent v2-only magnet (BEP 52): it names the torrent by a v2 hash alone, which the built-in engine cannot fetch. Hybrid links also carry a v1 hash. */
const BTMH = /[?&]xt=urn:btmh:/i;

class Failure extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

const codeOfError = (error: unknown): { code: string; message: string } => {
  const raw = (error as NodeJS.ErrnoException | undefined)?.code;
  if (error instanceof Failure) return { code: error.code, message: error.message };
  if (error instanceof MangaError) return { code: error.code === "PROVIDER_UNAVAILABLE" ? "ENGINE_UNAVAILABLE" : error.code, message: error.message };
  if (raw === "ENOSPC") return { code: "DISK_FULL", message: "there is no room left" };
  if (raw === "EACCES" || raw === "EPERM" || raw === "EROFS") return { code: "WRITE_DENIED", message: "the folder cannot be written to" };
  if (raw === "COPY_MISMATCH") return { code: "COPY_MISMATCH", message: "a copy did not match the file it was made from" };
  return { code: typeof raw === "string" && raw.length < 24 ? raw : "PUBLISH_FAILED", message: String((error as Error | undefined)?.message ?? error).slice(0, 300) };
};

const infoHashOf = (magnet: string): string | null => {
  const match = /[?&]xt=urn:btih:([A-Za-z0-9]{32,40})(?:&|$)/i.exec(magnet);
  if (!match) return null;
  const value = match[1]!;
  if (value.length === 40 && /^[0-9a-f]+$/i.test(value)) return value.toLowerCase();
  return value.length === 32 ? base32ToHex(value) : null;
};

export class AcquisitionService {
  private readonly o: AcquisitionOptions;
  private readonly offlineLock: OfflinePrivacyLock;
  private readonly live = new Map<string, Live>();
  /** Jobs the engine is working on right now (including seeding ones). */
  private readonly active = new Set<string>();
  private readonly pipelines = new Map<string, Promise<void>>();
  private setup: Promise<EngineInfo> | null = null;
  private chains = new Map<string, Promise<unknown>>();
  private disposed = false;
  private suspended = false;
  private readonly previews = new Map<string, {
    controller: AbortController;
    expiry: NodeJS.Timeout;
    torrent?: ParsedTorrent;
  }>();
  private readonly off: Array<() => void> = [];

  constructor(options: AcquisitionOptions) {
    this.o = options;
    this.offlineLock = options.offlineLock ?? new OfflinePrivacyLock();
    fs.mkdirSync(options.stagingRoot, { recursive: true });
    if (options.legacyStagingRoot) moveLegacyStaging(options.legacyStagingRoot, options.stagingRoot);
    this.migrateEngineRows();
    this.off.push(options.engine.onEvent((event) => this.onEvent(event)));
    this.off.push(options.engine.onState((info) => this.onState(info)));
  }

  /**
   * Rows written by another engine (the BitTorrent plugin of earlier versions, A-160) now belong to the built-in one. What was finished, published and
   * imported stays as it is, and a finished download can still be shared (its torrent file is a standard one). A transfer the earlier engine left half
   * done cannot be continued from its resume data: it stops at the transfer stage and offers to start over; files already in the library are untouched.
   */
  private migrateEngineRows(): void {
    const { id, resumeFormat } = this.o.engine;
    const foreign = this.sqlite.prepare("SELECT * FROM acquisition_jobs WHERE engine != ?").all(id) as JobRow[];
    if (!foreign.length) return;
    const stamp = this.stamp();
    const error = JSON.stringify({ code: "RESUME_INCOMPATIBLE", message: "the engine cannot continue what an earlier engine left" });
    this.sqlite.transaction(() => {
      for (const row of foreign) {
        if (row.state === "done" || row.state === "cancelled" || row.state === "publishing" || row.state === "importing" || (row.state === "failed" && row.stage !== "transfer")) {
          this.sqlite.prepare("UPDATE acquisition_jobs SET engine = ?, resume_format = ?, updated_at = ? WHERE id = ?").run(id, resumeFormat, stamp, row.id);
        } else {
          this.sqlite.prepare("UPDATE acquisition_jobs SET engine = ?, state = 'failed', stage = 'transfer', error_json = ?, paused_from = NULL, paused_reason = NULL, updated_at = ? WHERE id = ?").run(id, error, stamp, row.id);
        }
      }
    })();
  }

  dispose(): void {
    this.disposed = true;
    for (const id of this.previews.keys()) this.discard(id);
    for (const off of this.off) off();
  }

  private get sqlite() { return this.o.store.sqlite; }
  private now() { return (this.o.now ?? Date.now)(); }
  private stamp() { return new Date(this.now()).toISOString(); }
  private stateDir(id: string) { return path.join(this.o.stagingRoot, id); }
  private dataDir(id: string) { return path.join(this.stateDir(id), "data"); }
  private torrentFile(id: string) { return path.join(this.stateDir(id), "engine", "torrent.torrent"); }
  private free(dir: string): number | null {
    if (this.o.freeBytes) return this.o.freeBytes(dir);
    try { let at = dir; while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at); const stat = fs.statfsSync(at); return Number(stat.bavail) * Number(stat.bsize); } catch { return null; }
  }

  // ------------------------------------------------------------------------------------------------------- reading

  private row(id: string): JobRow {
    const row = this.sqlite.prepare("SELECT * FROM acquisition_jobs WHERE id = ?").get(id) as JobRow | undefined;
    if (!row) throw new MangaError("NOT_FOUND", "that download does not exist");
    return row;
  }
  private maybeRow(id: string): JobRow | undefined { return this.sqlite.prepare("SELECT * FROM acquisition_jobs WHERE id = ?").get(id) as JobRow | undefined; }
  private entries(id: string): EntryRow[] { return this.sqlite.prepare("SELECT * FROM acquisition_entries WHERE job_id = ? ORDER BY idx").all(id) as EntryRow[]; }
  private libraryRoot(pathId: string): string | null { return (this.sqlite.prepare("SELECT path FROM library_paths WHERE id = ?").get(pathId) as { path: string } | undefined)?.path ?? null; }
  private budgetOf(row: JobRow): AcquisitionBudget { try { return JSON.parse(row.budget_json) as AcquisitionBudget; } catch { return {}; } }
  private workTitleOf(workId: string | null): string | null {
    if (!workId) return null;
    const row = this.sqlite.prepare("SELECT title FROM works WHERE id = ?").get(workId) as { title?: string } | undefined;
    return row?.title ?? null;
  }
  private resourceKindsOf(entries: EntryRow[]): Map<string, string> {
    const ids = [...new Set(entries.map((entry) => entry.resource_id).filter((value): value is string => Boolean(value)))];
    const out = new Map<string, string>();
    if (!ids.length) return out;
    const stmt = this.sqlite.prepare("SELECT kind FROM resources WHERE id = ?");
    for (const id of ids) {
      const row = stmt.get(id) as { kind?: string } | undefined;
      if (row?.kind) out.set(id, row.kind);
    }
    return out;
  }

  /** What the person may see of a job: never the source it came from. */
  private view(row: JobRow, withEntries: boolean): AcquisitionJobView {
    const entries = this.entries(row.id);
    const live = this.live.get(row.id);
    const selected = entries.filter((entry) => entry.selected === 1);
    const counts = {
      files: entries.length, selected: selected.length,
      published: selected.filter((entry) => entry.publish_state === "published").length,
      imported: selected.filter((entry) => entry.import_state === "imported").length,
      skipped: selected.filter((entry) => entry.import_state === "skipped").length,
      failed: selected.filter((entry) => entry.import_state === "failed").length,
    };
    const error = row.error_json ? JSON.parse(row.error_json) as { code: string; message: string } : null;
    const downloadedBytes = live?.downloaded ?? row.downloaded_bytes;
    const downSpeed = live?.down ?? 0;
    const etaSeconds = row.state === "downloading" && downSpeed > 0 && row.selected_bytes > downloadedBytes
      ? Math.ceil((row.selected_bytes - downloadedBytes) / downSpeed)
      : null;
    const kinds = withEntries ? this.resourceKindsOf(entries) : new Map<string, string>();
    return {
      id: row.id, name: row.name, state: row.state, pausedReason: row.paused_reason, stage: row.stage, error, infoHash: row.info_hash, pathId: row.path_id, subdir: row.subdir,
      workId: row.work_id ?? null,
      workTitle: this.workTitleOf(row.work_id ?? null),
      sourceId: row.source_id ?? null,
      externalRef: row.external_ref ?? null,
      externalUrl: row.external_url ?? null,
      queuePosition: row.queue_position ?? null,
      budget: this.budgetOf(row), totalBytes: row.total_bytes, selectedBytes: row.selected_bytes,
      downloadedBytes, uploadedBytes: live?.uploaded ?? row.uploaded_bytes,
      etaSeconds,
      speeds: { down: downSpeed, up: live?.up ?? 0, peers: live?.peers ?? 0 },
      counts,
      seeding: { enabled: row.seeding === 1, active: row.seeding === 1 && this.active.has(row.id), ratio: row.seed_ratio, upKbps: row.seed_up_kbps, possible: row.state === "done" && this.canSeed(row, entries) },
      createdAt: row.created_at, updatedAt: row.updated_at, finishedAt: row.finished_at,
      ...(withEntries ? { entries: entries.map((entry) => ({
        index: entry.idx, path: entry.path, length: entry.length,
        downloadedBytes: entry.verified === 1 || entry.publish_state === "published" ? entry.length : Math.min(entry.length, live?.fileProgress?.[entry.idx] ?? 0),
        selected: entry.selected === 1, verified: entry.verified === 1, publishState: entry.publish_state, targetPath: entry.target_rel,
        importState: entry.import_state, resourceId: entry.resource_id, mediaKind: entry.resource_id ? (kinds.get(entry.resource_id) ?? null) : null, note: entry.note,
      })) } : {}),
    };
  }

  engineView(): AcquisitionEngineView {
    // The engine is started when a job needs it and unloaded when none does: a stopped (or crashed) process is started again by the next command.
    const engine = this.o.engine;
    const available = engine.isAvailable();
    return { available, running: available, engineId: engine.id, state: engine.state().state, reason: available ? null : "no-engine" };
  }

  getSettings(): AcquisitionSettings {
    return readAcquisitionSettings(this.sqlite);
  }

  async updateSettings(patch: AcquisitionSettingsPatch): Promise<{ settings: AcquisitionSettings; restarted: boolean; restartError?: string }> {
    const current = this.getSettings();
    const { next, startupChanged } = writeAcquisitionSettings(this.sqlite, current, patch);
    let restarted = false;
    let restartError: string | null = null;
    const engineState = this.o.engine.state().state;
    const runningNow = engineState === "running" || engineState === "starting";

    if (startupChanged && runningNow) {
      for (const row of this.sqlite.prepare("SELECT * FROM acquisition_jobs WHERE state IN ('metadata','choosing','downloading','verifying') OR (state = 'done' AND seeding = 1)").all() as JobRow[]) {
        await this.o.engine.remove({ jobId: row.id, deleteFiles: false }).catch(() => undefined);
        this.active.delete(row.id);
        this.live.delete(row.id);
        if (TRANSFER_STATES.includes(row.state)) {
          this.patch(row.id, { state: "paused", paused_from: row.state === "verifying" ? "downloading" : row.state, paused_reason: "engine" });
        }
      }
      await this.o.engine.shutdown().catch(() => undefined);
      this.setup = null;
      if (this.o.engine.isAvailable()) {
        try {
          await this.ensureEngine();
          await this.engineUp();
          const after = this.o.engine.state();
          if (after.state === "failed") {
            restartError = after.lastError ?? "engine restart failed";
          } else {
            restarted = true;
          }
        } catch (error) {
          restartError = error instanceof Error ? error.message : String(error);
        }
      } else {
        restartError = "download engine is unavailable";
      }
    } else {
      this.setup = null;
      if (this.o.engine.isAvailable()) {
        await this.ensureEngine().catch(() => undefined);
      }
      await this.applyLimits();
      void this.pumpQueue();
    }

    this.o.notify("acquisition.settingsChanged", { settings: next });
    return { settings: next, restarted, ...(restartError ? { restartError } : {}) };
  }

  list(): { engine: AcquisitionEngineView; jobs: AcquisitionJobView[]; settings: AcquisitionSettings } {
    const rows = this.sqlite.prepare("SELECT * FROM acquisition_jobs ORDER BY created_at DESC, id DESC").all() as JobRow[];
    return { engine: this.engineView(), jobs: rows.map((row) => this.view(row, false)), settings: this.getSettings() };
  }

  get(jobId: string): { job: AcquisitionJobView } {
    return { job: this.view(this.row(jobId), true) };
  }

  async inspect(jobId: string): Promise<AcquisitionInspectView> {
    const row = this.row(jobId);
    const live = this.live.get(jobId);
    const engineDiag = await this.o.engine.getJobDiagnostics?.(jobId).catch(() => null);
    let trackers = engineDiag?.trackers ?? [];
    if (trackers.length === 0) {
      const savedTorrent = this.torrentFile(jobId);
      if (fs.existsSync(savedTorrent)) {
        try {
          const parsed = parseTorrentBytes(fs.readFileSync(savedTorrent));
          trackers = [...new Set(parsed.trackers.map(redactTrackerUrl).filter(Boolean))];
        } catch { /* ignore unreadable torrent */ }
      }
    }
    const dht: AcquisitionDhtStats = engineDiag?.dht
      ?? (await this.o.engine.getDhtStats?.().catch(() => null))
      ?? { enabled: this.o.network?.dht !== false, nodes: 0, port: null };
    const peers: AcquisitionPeerDetail[] = engineDiag?.peers
      ?? (await this.o.engine.getPeerDetails?.(jobId).catch(() => []))
      ?? [];
    const peerCounts: AcquisitionPeerCounts = engineDiag?.peerCounts ?? {
      live: live?.peers ?? peers.filter((p) => p.state === "live").length,
      seeders: 0,
      connecting: peers.filter((p) => p.state === "connecting").length,
      queued: peers.filter((p) => p.state === "queued").length,
      dead: peers.filter((p) => p.state === "dead").length,
      seen: peers.length,
    };
    const fileProgress = engineDiag?.fileProgress && Object.keys(engineDiag.fileProgress).length > 0
      ? engineDiag.fileProgress
      : { ...(live?.fileProgress ?? {}) };

    let stalled = false;
    let stallHint: AcquisitionInspectView["stallHint"] = null;
    if (row.state === "paused") {
      stallHint = "paused";
    } else if (row.state === "queued") {
      stallHint = "queued";
    } else if ((row.state === "downloading" || row.state === "metadata") && (live?.down ?? 0) === 0 && peerCounts.live === 0) {
      stalled = true;
      stallHint = dht.enabled && dht.nodes === 0 ? "dht-bootstrapping" : "no-peers";
    }

    const engineState = this.o.engine.state();
    return {
      jobId: row.id,
      infoHash: row.info_hash,
      state: row.state,
      dht,
      peers,
      peerCounts,
      trackers,
      stalled,
      stallHint,
      engineVersion: engineDiag?.version ?? null,
      enginePid: engineDiag?.pid ?? engineState.pid ?? null,
      fileProgress,
    };
  }

  revealEntry(jobId: string, entryIndex?: number): { path: string; exists: boolean } {
    const row = this.row(jobId);
    const root = this.libraryRoot(row.path_id);
    if (!root || !fs.existsSync(root)) {
      throw new MangaError("LOCATION_UNAVAILABLE", "the library path cannot be reached", { details: { reason: "path-unreachable" } });
    }
    const realRoot = fs.realpathSync(root);
    const resolveContained = (rel: string): { path: string; exists: boolean } => {
      if (rel !== "" && unsafeEntryPath(rel)) {
        throw new MangaError("VALIDATION_ERROR", "target path is not allowed inside the library", { details: { code: "PATH_ESCAPE" } });
      }
      const candidate = rel ? absUnder(root, rel) : root;
      const lexicalRel = path.relative(path.resolve(root), path.resolve(candidate));
      if (lexicalRel.startsWith("..") || path.isAbsolute(lexicalRel)) {
        throw new MangaError("VALIDATION_ERROR", "target path escapes the authorized library path", { details: { code: "PATH_ESCAPE" } });
      }
      let lstat: fs.Stats | null = null;
      try { lstat = fs.lstatSync(candidate); } catch { lstat = null; }
      if (!lstat) return { path: candidate, exists: false };
      let realCandidate: string;
      try {
        realCandidate = fs.realpathSync(candidate);
      } catch {
        throw new MangaError("VALIDATION_ERROR", "target path cannot be resolved safely inside the library", { details: { code: "PATH_ESCAPE" } });
      }
      const realRel = path.relative(realRoot, realCandidate);
      if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
        throw new MangaError("VALIDATION_ERROR", "target path resolves outside the authorized library path", { details: { code: "PATH_ESCAPE" } });
      }
      return { path: realCandidate, exists: true };
    };

    const entries = this.entries(jobId);
    if (entryIndex !== undefined) {
      const target = entries.find((entry) => entry.idx === entryIndex);
      if (!target || target.publish_state !== "published" || !target.target_rel) {
        throw new MangaError("NOT_FOUND", "that file has not been published into the library yet");
      }
      return resolveContained(target.target_rel);
    }
    const firstPublished = entries.find((entry) => entry.publish_state === "published" && Boolean(entry.target_rel));
    if (firstPublished?.target_rel) {
      const resolved = resolveContained(firstPublished.target_rel);
      if (resolved.exists) return resolved;
    }
    if (row.subdir) {
      const resolvedSubdir = resolveContained(row.subdir);
      if (resolvedSubdir.exists) return resolvedSubdir;
    }
    return { path: realRoot, exists: true };
  }

  /** Resolves when the publishing and importing of a job (or of every job) has ended; for tests and for shutting down. */
  async whenSettled(jobId?: string): Promise<void> {
    for (;;) {
      const waiting = jobId ? [this.pipelines.get(jobId)] : [...this.pipelines.values()];
      const pending = waiting.filter((item): item is Promise<void> => Boolean(item));
      if (!pending.length) return;
      await Promise.allSettled(pending);
    }
  }

  // ------------------------------------------------------------------------------------------------------- writing state

  private patch(id: string, fields: Record<string, string | number | null>, notice = true): void {
    const sets = Object.keys(fields).map((key) => `${key} = ?`);
    this.sqlite.prepare(`UPDATE acquisition_jobs SET ${sets.length ? `${sets.join(", ")}, ` : ""}updated_at = ? WHERE id = ?`).run(...Object.values(fields), this.stamp(), id);
    if (notice) this.changed(id);
  }

  private changed(id: string): void {
    if (this.disposed) return;
    const row = this.maybeRow(id);
    if (!row) { this.o.notify("acquisition.changed", { jobId: id, removed: true }); return; }
    this.o.notify("acquisition.changed", { jobId: id, job: this.view(row, false) });
  }

  private fail(id: string, stage: AcquisitionStage, error: { code: string; message: string }): void {
    if (!this.maybeRow(id)) return;
    this.active.delete(id);
    this.live.delete(id);
    this.patch(id, { state: "failed", stage, error_json: JSON.stringify(error), paused_from: null, paused_reason: null, queue_position: null });
    void this.pumpQueue();
  }

  private activeDownloadCount(excludeJobId?: string): number {
    const row = excludeJobId
      ? this.sqlite.prepare("SELECT COUNT(*) AS n FROM acquisition_jobs WHERE state IN ('downloading','verifying') AND id != ?").get(excludeJobId) as { n: number }
      : this.sqlite.prepare("SELECT COUNT(*) AS n FROM acquisition_jobs WHERE state IN ('downloading','verifying')").get() as { n: number };
    return Number(row?.n ?? 0);
  }

  private nextQueuePosition(): number {
    const row = this.sqlite.prepare("SELECT COALESCE(MAX(queue_position), 0) AS m FROM acquisition_jobs WHERE state = 'queued'").get() as { m: number };
    return Number(row?.m ?? 0) + 1;
  }

  private pumpingQueue = false;

  /** Compacts `queue_position` of remaining queued jobs to contiguous `1, 2, ...` and notifies any row whose position moved. */
  private resequenceQueue(): void {
    const rows = this.sqlite.prepare(
      "SELECT id, queue_position FROM acquisition_jobs WHERE state = 'queued' ORDER BY COALESCE(queue_position, 999999999) ASC, created_at ASC, id ASC",
    ).all() as Array<{ id: string; queue_position: number | null }>;
    for (let i = 0; i < rows.length; i += 1) {
      const wanted = i + 1;
      if (rows[i]!.queue_position !== wanted) {
        this.patch(rows[i]!.id, { queue_position: wanted });
      }
    }
  }

  /** Promotes queued downloads into active slots up to `settings.maxActiveDownloads`. */
  private async pumpQueue(): Promise<void> {
    if (this.disposed || this.suspended || this.pumpingQueue || this.offlineLock.isEnabled() || !this.o.engine.isAvailable()) return;
    this.pumpingQueue = true;
    try {
      const limit = this.getSettings().maxActiveDownloads;
      for (;;) {
        if (this.disposed || this.suspended || this.offlineLock.isEnabled()) return;
        if (this.activeDownloadCount() >= limit) return;
        const next = this.sqlite.prepare(
          "SELECT id FROM acquisition_jobs WHERE state = 'queued' ORDER BY COALESCE(queue_position, 999999999) ASC, created_at ASC, id ASC LIMIT 1",
        ).get() as { id: string } | undefined;
        if (!next) return;
        try {
          await this.serial(next.id, () => this.promoteQueuedNow(next.id));
        } catch {
          if (this.disposed || this.maybeRow(next.id)?.state === "queued") break;
        }
      }
    } finally {
      if (!this.disposed) this.resequenceQueue();
      this.pumpingQueue = false;
    }
  }

  private async promoteQueuedNow(jobId: string): Promise<void> {
    const row = this.maybeRow(jobId);
    if (!row || row.state !== "queued") return;
    if (this.activeDownloadCount(jobId) >= this.getSettings().maxActiveDownloads) return;
    const { engineId, info } = await this.engine();
    if (row.engine !== engineId || this.disposed || this.suspended) throw new MangaError("PROVIDER_UNAVAILABLE", "下载引擎已停止");
    if (row.resume_format !== info.resumeFormat) {
      this.fail(jobId, "transfer", { code: "RESUME_INCOMPATIBLE", message: "the engine cannot continue what an earlier engine left" });
      return;
    }
    await this.startTransfer(row);
  }

  /** Runs `work` after what was started for the same job before it, so a command and an engine event cannot interleave. */
  private serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const next = (this.chains.get(id) ?? Promise.resolve()).then(work, work);
    const tail = next.catch(() => undefined).finally(() => {
      if (this.chains.get(id) === tail) this.chains.delete(id);
    });
    this.chains.set(id, tail);
    return next;
  }

  // ------------------------------------------------------------------------------------------------------- the engine

  /** Tells the engine once what network it may use, and reads what resume data it writes; the engine keeps both across its own restarts. */
  private ensureEngine(): Promise<EngineInfo> {
    if (!this.setup) {
      const setup = (async () => {
        const network = this.o.network;
        const settings = this.getSettings();
        const loopback = network?.dht === false;
        await this.o.engine.configure({
          dht: network?.dht ?? true,
          lsd: network?.lsd ?? false,
          natUpnp: loopback ? false : (network?.natUpnp ?? settings.natUpnp),
          natPmp: network?.natPmp ?? false,
          enableUtp: loopback ? false : settings.enableUtp,
          socksProxyUrl: loopback ? null : settings.socksProxyUrl,
          useDefaultTrackers: loopback ? false : settings.useDefaultTrackers,
          customTrackers: loopback ? [] : settings.customTrackers,
          maxPeersPerTorrent: settings.maxPeersPerTorrent,
          torrentPort: network?.torrentPort !== undefined
            ? network.torrentPort
            : (!loopback && settings.listenPort !== null ? settings.listenPort : undefined),
        });
        const info = await this.o.engine.info();
        await this.applyLimits();
        return { engine: info.engine, resumeFormat: info.resumeFormat };
      })();
      setup.catch(() => { if (this.setup === setup) this.setup = null; });
      this.setup = setup;
    }
    return this.setup;
  }

  /** The engine's speed limits are one pair for all its jobs: unified global settings tightened by any stricter active job budget. */
  private async applyLimits(): Promise<void> {
    const settings = this.getSettings();
    let down = settings.downKbps;
    let up = settings.upKbps;
    const tighten = (current: number, value: number | undefined) => (value && value > 0 ? (current ? Math.min(current, value) : value) : current);
    for (const id of this.active) {
      const row = this.maybeRow(id);
      if (!row) continue;
      const budget = this.budgetOf(row);
      down = tighten(down, budget.downKbps);
      up = tighten(up, budget.upKbps);
      if (row.seeding === 1) up = tighten(up, row.seed_up_kbps);
    }
    await this.o.engine.setLimits({ downKbps: down, upKbps: up }).catch(() => undefined);
  }

  private onState(info: AcquisitionEngineStateInfo): void {
    if (this.disposed) return;
    if (info.state === "starting") return;
    if (info.state === "running") { void this.engineUp().catch(() => undefined); return; }
    this.engineDown();
  }

  /** The engine went away (it ended, crashed or was unloaded): its jobs wait, and carry on by themselves when the engine runs again. */
  private engineDown(): void {
    for (const row of this.sqlite.prepare("SELECT * FROM acquisition_jobs WHERE engine = ?").all(this.o.engine.id) as JobRow[]) {
      if (!this.active.has(row.id) && !TRANSFER_STATES.includes(row.state)) continue;
      this.active.delete(row.id);
      this.live.delete(row.id);
      if (!TRANSFER_STATES.includes(row.state)) { if (row.seeding === 1) this.changed(row.id); continue; }
      this.patch(row.id, { state: "paused", paused_from: row.state === "verifying" ? "downloading" : row.state, paused_reason: "engine" });
    }
  }

  private async engineUp(): Promise<void> {
    if (this.offlineLock.isEnabled() || !this.o.engine.isAvailable()) return;
    const info = await this.ensureEngine();
    if (this.disposed || this.suspended) return;
    const engineId = this.o.engine.id;
    for (const row of this.sqlite.prepare("SELECT * FROM acquisition_jobs WHERE engine = ? AND state = 'paused' AND paused_reason = 'engine'").all(engineId) as JobRow[]) {
      if (row.resume_format !== info.resumeFormat) { this.fail(row.id, "transfer", { code: "RESUME_INCOMPATIBLE", message: "the engine cannot continue what an earlier engine left" }); continue; }
      await this.serial(row.id, () => this.resumeNow(row.id)).catch(() => undefined);
    }
    for (const row of this.sqlite.prepare("SELECT * FROM acquisition_jobs WHERE engine = ? AND state = 'done' AND seeding = 1").all(engineId) as JobRow[]) {
      if (this.active.has(row.id)) continue;
      await this.serial(row.id, () => this.startSeeding(row.id)).catch(() => { this.patch(row.id, { seeding: 0 }); });
    }
    void this.pumpQueue();
  }

  /** The engine, set up and ready; refuses with the reason when the application has none (its files are missing). */
  private async engine(): Promise<{ engineId: string; info: EngineInfo }> {
    this.offlineLock.assertNetworkAllowed("acquisition");
    const view = this.engineView();
    if (!view.running) throw new MangaError("PROVIDER_UNAVAILABLE", "the built-in download engine is missing", { details: { reason: view.reason ?? "no-engine" } });
    return { engineId: view.engineId, info: await this.ensureEngine() };
  }

  // ------------------------------------------------------------------------------------------------------- commands

  private destination(input: { pathId: string; subdir?: string }) {
    const root = this.libraryRoot(input.pathId);
    if (!root) throw new MangaError("NOT_FOUND", "that library path does not exist");
    try { if (!fs.statSync(root).isDirectory()) throw new Error("not a folder"); } catch { throw new MangaError("LOCATION_UNAVAILABLE", "the library path cannot be reached", { details: { reason: "path-unreachable" } }); }
    const subdir = normalizeSubdir(input.subdir);
    if (subdir === null) throw new MangaError("VALIDATION_ERROR", "that folder name is not allowed", { details: { reason: "subdir" } });
    return { root, subdir };
  }

  space(pathId: string) {
    const { root } = this.destination({ pathId });
    return { free: this.free(root), staging: this.free(this.o.stagingRoot), reserve: MIN_ROOM };
  }

  discard(id: string) {
    const preview = this.previews.get(id);
    if (preview) {
      this.previews.delete(id);
      clearTimeout(preview.expiry);
      preview.controller.abort();
    }
    return { id };
  }

  /** A preview holds sanitized metadata in memory. Only confirm() may persist a job. */
  async preview(input: { id: string; magnet?: string; torrentFile?: string }, signal: AbortSignal): Promise<DownloadPreview> {
    const { id, magnet, torrentFile } = input;
    if (this.previews.has(id) || this.previews.size >= 52) throw new MangaError("VALIDATION_ERROR", "请关闭已有预览后重试");
    const controller = new AbortController();
    const expiry = setTimeout(() => this.discard(id), 30 * 60_000).unref();
    this.previews.set(id, { controller, expiry });
    const combined = AbortSignal.any([signal, controller.signal]);
    try {
      combined.throwIfAborted();
      let torrent: ParsedTorrent;
      if (torrentFile) {
        const stat = fs.statSync(torrentFile);
        if (!stat.isFile() || stat.size > MAX_TORRENT_FILE) throw new MangaError("VALIDATION_ERROR", "种子文件无效或超过 8 MiB");
        torrent = parseTorrentBytes(fs.readFileSync(torrentFile));
      } else {
        const source = parseAndSanitizeMagnet(magnet!);
        this.refuseDuplicate(source.infoHash);
        await this.engine();
        combined.throwIfAborted();
        if (!this.o.engine.resolveMetadata) throw new MangaError("PROVIDER_UNAVAILABLE", "当前引擎无法预览磁力链接");
        const bytes = await this.o.engine.resolveMetadata(source.sanitizedMagnet, combined);
        combined.throwIfAborted();
        if (bytes.length > MAX_TORRENT_FILE) throw new MangaError("VALIDATION_ERROR", "种子超过 8 MiB");
        torrent = parseTorrentBytes(bytes, [], { ownTrackers: source.trackers });
        if (torrent.infoHash !== source.infoHash) throw new MangaError("VALIDATION_ERROR", "种子与磁力链接不匹配");
      }
      this.refuseDuplicate(torrent.infoHash);
      if (unsafeEntryPath(torrent.name) || !torrent.files.length || torrent.files.length > MAX_ENTRIES || torrent.files.some(file => unsafeEntryPath(file.path))) {
        throw new MangaError("VALIDATION_ERROR", "种子文件清单无效");
      }
      this.previews.set(id, { controller, expiry, torrent });
      return {
        id, name: torrent.name, infoHash: torrent.infoHash,
        entries: torrent.files.map(({ index, path, length }) => ({
          index, path, length, downloadedBytes: 0, selected: false, verified: false,
          publishState: "none", targetPath: null, importState: "pending", resourceId: null, note: null,
        })),
      };
    } catch (error) {
      if (this.previews.get(id)?.controller === controller) this.discard(id);
      if (error instanceof MangaError) throw error;
      throw new MangaError("PROVIDER_UNAVAILABLE", "无法获取种子文件列表，请检查链接或稍后重试");
    }
  }

  async confirm(input: DownloadDestination & {
    id: string; indexes: number[]; sourceId?: string; externalRef?: string; externalUrl?: string;
  }, signal: AbortSignal) {
    const preview = this.previews.get(input.id);
    const { engineId, info } = await this.engine();
    signal.throwIfAborted();
    if (!preview?.torrent || preview.controller.signal.aborted) throw new MangaError("NOT_FOUND", "预览已失效，请重新获取文件列表");
    this.offlineLock.assertNetworkAllowed("acquisition");
    const { torrent } = preview;
    this.refuseDuplicate(torrent.infoHash);
    const { root, subdir } = this.destination(input);
    const selected = new Set(input.indexes);
    const files = torrent.files.filter(file => selected.has(file.index));
    if (!files.length || files.length !== selected.size) throw new MangaError("VALIDATION_ERROR", "请选择有效文件");
    const bytes = files.reduce((sum, file) => sum + file.length, 0);
    for (const dir of [this.o.stagingRoot, root]) {
      const free = this.free(dir);
      if (free !== null && free < bytes + MIN_ROOM) throw new MangaError("DISK_FULL", "磁盘空间不足");
    }
    const id = createId("acq");
    const stateDir = this.stateDir(id);
    const now = this.stamp();
    fs.mkdirSync(stateDir, { recursive: true });
    try {
      fs.writeFileSync(path.join(stateDir, "source.torrent"), torrent.sanitizedBytes);
      this.sqlite.transaction(() => {
        this.sqlite.prepare(`INSERT INTO acquisition_jobs(id,engine,resume_format,source_kind,source_ref,info_hash,name,state,
          path_id,subdir,budget_json,work_id,source_id,external_ref,external_url,created_at,updated_at,total_bytes,selected_bytes,queue_position)
          VALUES (?,?,?,'torrent','',?,?,'queued',?,?,'{}',?,?,?,?,?,?,?,?,?)`).run(
          id, engineId, info.resumeFormat, torrent.infoHash, torrent.name, input.pathId, subdir, input.workId ?? null,
          input.sourceId ?? null, input.externalRef ?? null, input.externalUrl ?? null, now, now, torrent.totalLength, bytes, this.nextQueuePosition(),
        );
        const add = this.sqlite.prepare("INSERT INTO acquisition_entries(job_id,idx,path,length,selected) VALUES (?,?,?,?,?)");
        for (const file of torrent.files) add.run(id, file.index, file.path, file.length, Number(selected.has(file.index)));
      })();
    } catch (error) {
      fs.rmSync(stateDir, { recursive: true, force: true });
      throw error;
    }
    this.discard(input.id);
    this.changed(id);
    void this.pumpQueue();
    return { jobId: id, job: this.view(this.row(id), true) };
  }

  async add(input: {
    magnet?: string;
    torrentFile?: string;
    pathId: string;
    subdir?: string;
    budget?: AcquisitionBudget;
    workId?: string;
    sourceId?: string;
    externalRef?: string;
    externalUrl?: string;
  }): Promise<{ jobId: string; job: AcquisitionJobView }> {
    const { engineId, info } = await this.engine();
    const { subdir } = this.destination(input);
    const budget = this.cleanBudget(input.budget);
    const workId = input.workId?.trim() || null;
    const sourceId = input.sourceId?.trim() || null;
    const externalRef = input.externalRef?.trim() || null;
    const externalUrl = input.externalUrl?.trim() || null;
    let hash: string | null = null;
    if (input.magnet !== undefined) {
      if (!MAGNET.test(input.magnet.trim())) throw new MangaError("VALIDATION_ERROR", "this is not a magnet link", { details: { reason: "source" } });
      hash = infoHashOf(input.magnet.trim());
      if (!hash && BTMH.test(input.magnet.trim())) throw new MangaError("UNSUPPORTED_FORMAT", "this magnet link names a BitTorrent v2-only torrent, which the built-in engine cannot fetch", { details: { reason: "bt-v2" } });
      if (!hash) throw new MangaError("VALIDATION_ERROR", "this magnet link names no torrent", { details: { reason: "source" } });
      this.refuseDuplicate(hash);
    }
    const id = createId("acq");
    const stateDir = this.stateDir(id);
    fs.mkdirSync(path.join(stateDir, "engine"), { recursive: true });
    let source: { magnet: string } | { torrentPath: string };
    try {
      if (input.torrentFile) {
        const stat = fs.statSync(input.torrentFile);
        if (!stat.isFile() || stat.size > MAX_TORRENT_FILE) throw new MangaError("VALIDATION_ERROR", "this is not a torrent file", { details: { reason: "source" } });
        const copy = path.join(stateDir, "source.torrent");
        fs.copyFileSync(input.torrentFile, copy);
        source = { torrentPath: copy };
      } else source = { magnet: input.magnet!.trim() };
      const now = this.stamp();
      this.sqlite.prepare(`INSERT INTO acquisition_jobs(id, engine, resume_format, source_kind, source_ref, info_hash, name, state, path_id, subdir, budget_json, work_id, source_id, external_ref, external_url, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, engineId, info.resumeFormat, "magnet" in source ? "magnet" : "torrent", "magnet" in source ? source.magnet : "", hash, "", "metadata", input.pathId, subdir, JSON.stringify(budget), workId, sourceId, externalRef, externalUrl, now, now,
      );
      let added: { infoHash: string };
      // Counted as the engine's before it is handed over: the engine may report the file list of a torrent file before its answer arrives.
      this.active.add(id);
      try { added = await this.o.engine.add({ jobId: id, ...source, dir: this.dataDir(id), stateDir, selected: null }); } catch (error) {
        if (isOfflinePrivacyLockError(error)) throw error;
        const message = String((error as Error).message);
        if (/\bv2\b|BEP ?52|btmh/i.test(message)) throw new MangaError("UNSUPPORTED_FORMAT", "this torrent is BitTorrent v2-only, which the built-in engine cannot fetch", { details: { reason: "bt-v2" } });
        if (error instanceof MangaError && error.code === "PROVIDER_UNAVAILABLE") throw error;
        throw new MangaError("VALIDATION_ERROR", /magnet|torrent file|source/i.test(message) ? message : "the engine could not take this source", { details: { reason: "source" } });
      }
      try { this.refuseDuplicate(added.infoHash, id); } catch (error) {
        await this.o.engine.remove({ jobId: id, deleteFiles: true }).catch(() => undefined);
        this.active.delete(id);
        throw error;
      }
      this.patch(id, { info_hash: added.infoHash }, false);
      await this.applyLimits();
    } catch (error) {
      this.active.delete(id);
      this.sqlite.prepare("DELETE FROM acquisition_jobs WHERE id = ?").run(id);
      fs.rmSync(stateDir, { recursive: true, force: true });
      throw error;
    }
    this.changed(id);
    return { jobId: id, job: this.view(this.row(id), true) };
  }

  async addBatch(input: {
    magnets: string[];
    pathId: string;
    subdir?: string;
    budget?: AcquisitionBudget;
    workId?: string;
    sourceId?: string;
  }): Promise<AcquisitionAddBatchResult> {
    const added: AcquisitionJobView[] = [];
    const errors: Array<{ index: number; code: string; message: string }> = [];
    for (let index = 0; index < input.magnets.length; index += 1) {
      const magnet = input.magnets[index]!.trim();
      if (!magnet) continue;
      try {
        const res = await this.add({
          magnet,
          pathId: input.pathId,
          subdir: input.subdir,
          budget: input.budget,
          workId: input.workId,
          sourceId: input.sourceId,
        });
        added.push(res.job);
      } catch (error) {
        const coded = codeOfError(error);
        errors.push({ index, code: coded.code, message: coded.message });
      }
    }
    return { added, errors };
  }

  /** The same torrent is not fetched twice at once, and not fetched again once it is in the library. */
  private refuseDuplicate(infoHash: string, except?: string): void {
    const same = this.sqlite.prepare("SELECT id, state FROM acquisition_jobs WHERE LOWER(info_hash) = LOWER(?) AND id != ? AND state NOT IN ('failed','cancelled') LIMIT 1").get(infoHash, except ?? "") as { id: string; state: AcquisitionState } | undefined;
    if (same) throw new MangaError("VALIDATION_ERROR", "this torrent is already in the downloads", { details: { reason: "duplicate", jobId: same.id, state: same.state } });
  }

  private cleanBudget(budget: AcquisitionBudget | undefined): AcquisitionBudget {
    const out: AcquisitionBudget = {};
    if (budget?.maxBytes) out.maxBytes = budget.maxBytes;
    if (budget?.downKbps) out.downKbps = budget.downKbps;
    if (budget?.upKbps) out.upKbps = budget.upKbps;
    return out;
  }

  select(jobId: string, indexes: number[], budget?: AcquisitionBudget): Promise<{ job: AcquisitionJobView }> {
    return this.serial(jobId, async () => this.applyFileSelection(jobId, indexes, budget, false));
  }

  /** Updates selected files for `choosing`, `queued`, `paused`, or `downloading` jobs without discarding progress. */
  updateFiles(jobId: string, indexes: number[]): Promise<{ job: AcquisitionJobView }> {
    return this.serial(jobId, async () => this.applyFileSelection(jobId, indexes, undefined, true));
  }

  private async applyFileSelection(
    jobId: string,
    indexes: number[],
    budget: AcquisitionBudget | undefined,
    allowDormant: boolean,
  ): Promise<{ job: AcquisitionJobView }> {
    const row = this.row(jobId);
    const allowed: AcquisitionState[] = allowDormant ? ["choosing", "queued", "paused", "downloading"] : ["choosing", "downloading"];
    if (!allowed.includes(row.state)) {
      throw new MangaError("VALIDATION_ERROR", "files can be chosen while the download is waiting for them or running", { details: { reason: "state", state: row.state } });
    }
    const entries = this.entries(jobId);
    const byIdx = new Map(entries.map((entry) => [entry.idx, entry]));
    const chosen = [...new Set(indexes)].sort((a, b) => a - b);
    if (chosen.some((index) => !byIdx.has(index))) throw new MangaError("VALIDATION_ERROR", "a chosen file is not in the torrent", { details: { reason: "index" } });
    const bytes = chosen.reduce((sum, index) => sum + byIdx.get(index)!.length, 0);
    const nextBudget = budget ? this.cleanBudget(budget) : this.budgetOf(row);
    if (nextBudget.maxBytes && bytes > nextBudget.maxBytes) throw new MangaError("QUOTA_EXCEEDED", "the chosen files are larger than the limit set for this download", { details: { bytes, maxBytes: nextBudget.maxBytes } });
    const room = this.free(this.dataDir(jobId));
    const already = entries.filter((entry) => entry.selected === 1).reduce((sum, entry) => sum + entry.length, 0);
    if (room !== null && room < Math.max(0, bytes - (row.state === "downloading" ? already : 0)) + MIN_ROOM) throw new MangaError("DISK_FULL", "there is not enough room for the chosen files", { details: { bytes, room } });

    const dormant = row.state === "queued" || row.state === "paused";
    const fields: Record<string, string | number | null> = { selected_bytes: bytes, budget_json: JSON.stringify(nextBudget) };
    if (!dormant) {
      const { engineId } = await this.engine();
      if (row.engine !== engineId) throw new MangaError("PROVIDER_UNAVAILABLE", "the engine that started this download is not running", { details: { reason: "not-running" } });
      if (row.state === "choosing" && this.activeDownloadCount(jobId) >= this.getSettings().maxActiveDownloads) {
        this.active.delete(jobId);
        this.live.delete(jobId);
        await this.o.engine.remove({ jobId, deleteFiles: false }).catch(() => undefined);
        fields.state = "queued";
        fields.queue_position = this.nextQueuePosition();
      } else {
        await this.o.engine.select({ jobId, indexes: chosen });
        fields.state = "downloading";
        fields.queue_position = null;
      }
    }
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE acquisition_entries SET selected = 0 WHERE job_id = ?").run(jobId);
      const mark = this.sqlite.prepare("UPDATE acquisition_entries SET selected = 1 WHERE job_id = ? AND idx = ?");
      for (const index of chosen) mark.run(jobId, index);
      this.patch(jobId, fields, false);
    })();
    if (!dormant) await this.applyLimits();
    this.changed(jobId);
    return { job: this.view(this.row(jobId), true) };
  }

  pause(jobId: string): Promise<{ job: AcquisitionJobView }> {
    return this.serial(jobId, async () => {
      const row = this.row(jobId);
      if (!TRANSFER_STATES.includes(row.state) && row.state !== "queued") {
        throw new MangaError("VALIDATION_ERROR", "this download is not transferring", { details: { reason: "state", state: row.state } });
      }
      this.active.delete(jobId);
      this.live.delete(jobId);
      await this.o.engine.remove({ jobId, deleteFiles: false }).catch(() => undefined);
      this.patch(jobId, { state: "paused", paused_from: row.state === "verifying" ? "downloading" : row.state, paused_reason: "user", queue_position: null });
      await this.applyLimits();
      void this.pumpQueue();
      return { job: this.view(this.row(jobId), true) };
    });
  }

  resume(jobId: string): Promise<{ job: AcquisitionJobView }> {
    return this.serial(jobId, async () => {
      const row = this.row(jobId);
      if (row.state === "failed" && row.stage === "publish") return this.retryPublishNow(jobId);
      if (row.state === "failed" && row.stage === "import") return this.retryImportNow(jobId);
      if (row.state !== "paused" && !(row.state === "failed" && row.stage === "transfer")) throw new MangaError("VALIDATION_ERROR", "this download is not waiting to continue", { details: { reason: "state", state: row.state } });
      await this.resumeNow(jobId);
      return { job: this.view(this.row(jobId), true) };
    });
  }

  /** Adds the job to the engine again (or places it into `queued` if active slots are full); the engine continues from the data under the job's folder. */
  private async resumeNow(jobId: string): Promise<void> {
    const row = this.row(jobId);
    if (row.state !== "paused" && row.state !== "failed") return;
    const { engineId, info } = await this.engine();
    if (row.engine !== engineId) throw new MangaError("PROVIDER_UNAVAILABLE", "the engine that started this download is not running", { details: { reason: "not-running" } });
    if (row.resume_format !== info.resumeFormat) { this.fail(jobId, "transfer", { code: "RESUME_INCOMPATIBLE", message: "the engine cannot continue what an earlier engine left" }); throw new MangaError("API_INCOMPATIBLE", "the installed engine cannot continue this download; start it again"); }
    await this.startTransfer(row);
  }

  private async startTransfer(row: JobRow): Promise<void> {
    const jobId = row.id;
    const selected = this.entries(jobId).filter((entry) => entry.selected === 1).map((entry) => entry.idx);
    if (selected.length > 0 && this.activeDownloadCount(jobId) >= this.getSettings().maxActiveDownloads) {
      this.patch(jobId, { state: "queued", queue_position: this.nextQueuePosition(), paused_from: null, paused_reason: null, stage: null, error_json: null });
      return;
    }
    const stateDir = this.stateDir(jobId);
    const torrent = this.torrentFile(jobId);
    const source = fs.existsSync(torrent) ? { torrentPath: torrent } : row.source_kind === "magnet" ? { magnet: row.source_ref } : { torrentPath: path.join(stateDir, "source.torrent") };
    this.patch(jobId, { state: selected.length ? "downloading" : "metadata", queue_position: null, paused_from: null, paused_reason: null, stage: null, error_json: null }, false);
    this.active.add(jobId);
    try {
      await this.o.engine.add({ jobId, ...source, dir: this.dataDir(jobId), stateDir, selected: selected.length ? selected : null });
    } catch (error) {
      this.active.delete(jobId);
      const { code, message } = codeOfError(error);
      this.patch(jobId, { state: "paused", paused_from: row.paused_from ?? (selected.length ? "downloading" : "metadata"), paused_reason: "engine", queue_position: null }, false);
      this.changed(jobId);
      throw new MangaError("PROVIDER_UNAVAILABLE", `${code}: ${message}`, { details: { reason: "engine" } });
    }
    await this.applyLimits();
    this.changed(jobId);
  }

  cancel(jobId: string): Promise<{ jobId: string; jobName: string }> {
    return this.serial(jobId, async () => {
      const row = this.row(jobId);
      if (row.state === "publishing" || row.state === "importing") throw new MangaError("VALIDATION_ERROR", "this download is being put into the library; wait for it to finish", { details: { reason: "state", state: row.state } });
      if (row.state === "done" || row.state === "cancelled") throw new MangaError("VALIDATION_ERROR", "this download is already over", { details: { reason: "state", state: row.state } });
      this.active.delete(jobId);
      this.live.delete(jobId);
      await this.o.engine.remove({ jobId, deleteFiles: true }).catch(() => undefined);
      // What is staged and was never published is deleted; what was published and imported stays where it is.
      fs.rmSync(this.stateDir(jobId), { recursive: true, force: true });
      this.patch(jobId, { state: "cancelled", paused_from: null, paused_reason: null, queue_position: null, seeding: 0, finished_at: this.stamp() });
      await this.applyLimits();
      void this.pumpQueue();
      return { jobId, jobName: row.name };
    });
  }

  remove(jobId: string): Promise<{ jobId: string; jobName: string }> {
    return this.serial(jobId, async () => {
      const row = this.row(jobId);
      if (!TERMINAL_STATES.includes(row.state)) throw new MangaError("VALIDATION_ERROR", "stop this download before removing it", { details: { reason: "state", state: row.state } });
      if (this.active.has(jobId)) await this.o.engine.remove({ jobId, deleteFiles: false }).catch(() => undefined);
      this.active.delete(jobId);
      this.live.delete(jobId);
      this.sqlite.transaction(() => {
        this.sqlite.prepare("DELETE FROM acquisition_entries WHERE job_id = ?").run(jobId);
        this.sqlite.prepare("DELETE FROM acquisition_jobs WHERE id = ?").run(jobId);
      })();
      fs.rmSync(this.stateDir(jobId), { recursive: true, force: true });
      this.changed(jobId);
      return { jobId, jobName: row.name };
    });
  }

  /** Starts the job over from its source: for when what it left cannot be continued by the engine that is installed now. Files already in the library are not touched. */
  restart(jobId: string): Promise<{ job: AcquisitionJobView }> {
    return this.serial(jobId, async () => {
      const row = this.row(jobId);
      if (row.state === "done" || row.state === "cancelled" || row.state === "publishing" || row.state === "importing") throw new MangaError("VALIDATION_ERROR", "this download cannot be started over now", { details: { reason: "state", state: row.state } });
      const { engineId, info } = await this.engine();
      this.active.delete(jobId);
      this.live.delete(jobId);
      await this.o.engine.remove({ jobId, deleteFiles: true }).catch(() => undefined);
      const stateDir = this.stateDir(jobId);
      fs.rmSync(path.join(stateDir, "engine"), { recursive: true, force: true });
      fs.rmSync(this.dataDir(jobId), { recursive: true, force: true });
      fs.mkdirSync(path.join(stateDir, "engine"), { recursive: true });
      this.sqlite.prepare("DELETE FROM acquisition_entries WHERE job_id = ? AND publish_state != 'published'").run(jobId);
      this.sqlite.prepare("UPDATE acquisition_entries SET selected = 0, verified = 0 WHERE job_id = ?").run(jobId);
      this.patch(jobId, { engine: engineId, resume_format: info.resumeFormat, state: "metadata", stage: null, error_json: null, paused_from: null, paused_reason: null, selected_bytes: 0, downloaded_bytes: 0, finished_at: null }, false);
      const source = row.source_kind === "magnet" ? { magnet: row.source_ref } : { torrentPath: path.join(stateDir, "source.torrent") };
      this.active.add(jobId);
      try { await this.o.engine.add({ jobId, ...source, dir: this.dataDir(jobId), stateDir, selected: null }); } catch (error) {
        this.active.delete(jobId);
        const { code, message } = codeOfError(error);
        this.fail(jobId, "transfer", { code: code === "ENGINE_UNAVAILABLE" ? code : "ENGINE", message });
        throw error;
      }
      this.changed(jobId);
      return { job: this.view(this.row(jobId), true) };
    });
  }

  retryPublish(jobId: string): Promise<{ job: AcquisitionJobView }> {
    return this.serial(jobId, async () => this.retryPublishNow(jobId));
  }

  private retryPublishNow(jobId: string): { job: AcquisitionJobView } {
    const row = this.row(jobId);
    if (row.state !== "failed" || row.stage !== "publish") throw new MangaError("VALIDATION_ERROR", "there is nothing to publish again", { details: { reason: "state", state: row.state } });
    this.patch(jobId, { state: "publishing", stage: null, error_json: null }, false);
    this.launch(jobId, "publish");
    return { job: this.view(this.row(jobId), true) };
  }

  retryImport(jobId: string): Promise<{ job: AcquisitionJobView }> {
    return this.serial(jobId, async () => this.retryImportNow(jobId));
  }

  private retryImportNow(jobId: string): { job: AcquisitionJobView } {
    const row = this.row(jobId);
    if (row.state !== "failed" || row.stage !== "import") throw new MangaError("VALIDATION_ERROR", "there is nothing to import again", { details: { reason: "state", state: row.state } });
    this.patch(jobId, { state: "importing", stage: null, error_json: null }, false);
    this.launch(jobId, "import");
    return { job: this.view(this.row(jobId), true) };
  }

  // ------------------------------------------------------------------------------------------------------- engine events

  private onEvent(event: AcquisitionEngineEvent): void {
    const { name } = event;
    const payload: unknown = event.payload;
    if (this.disposed || !name.startsWith("acq.") || typeof payload !== "object" || !payload) return;
    const p = payload as Record<string, unknown>;
    if (name === "acq.engineError") { this.o.notify("acquisition.engineError", { engineId: this.o.engine.id }); return; }
    const jobId = typeof p.jobId === "string" ? p.jobId : null;
    if (!jobId || !this.active.has(jobId)) return;
    const row = this.maybeRow(jobId);
    if (!row || row.engine !== this.o.engine.id) return;
    try { this.handle(row, name, p); } catch (error) {
      const { code, message } = codeOfError(error);
      this.endEngineJob(row);
      this.fail(jobId, "transfer", { code, message });
    }
  }

  private endEngineJob(row: JobRow): void {
    this.active.delete(row.id);
    this.live.delete(row.id);
    void this.o.engine.remove({ jobId: row.id, deleteFiles: false }).then(() => this.applyLimits()).catch(() => undefined);
  }

  private handle(row: JobRow, name: string, p: Record<string, unknown>): void {
    const id = row.id;
    // A finished download that is being shared sends progress and its end; the file list it also sends is already known.
    if (row.state === "done" && !["acq.progress", "acq.error", "acq.seedStopped"].includes(name)) return;
    switch (name) {
      case "acq.metadata": {
        const files = Array.isArray(p.files) ? p.files as Array<{ index: number; path: string; length: number }> : [];
        if (files.length === 0 || files.length > MAX_ENTRIES) throw new Failure("INVALID_SOURCE", "the torrent holds no files or too many");
        if (files.some((file) => !Number.isInteger(file.index) || !Number.isFinite(file.length) || file.length < 0 || unsafeEntryPath(file.path))) throw new Failure("PATH_ESCAPE", "the torrent holds a file name that is not allowed");
        const upsert = this.sqlite.prepare(`INSERT INTO acquisition_entries(job_id, idx, path, length) VALUES (?,?,?,?) ON CONFLICT(job_id, idx) DO UPDATE SET path = excluded.path, length = excluded.length`);
        this.sqlite.transaction(() => { for (const file of files) upsert.run(id, file.index, file.path, file.length); })();
        const total = files.reduce((sum, file) => sum + file.length, 0);
        const selected = this.entries(id).filter((entry) => entry.selected === 1);
        this.patch(id, { name: String(p.name ?? "").slice(0, 300), total_bytes: total, state: selected.length ? "downloading" : "choosing" });
        // Auto-start single-file torrents (e.g. single anime episode magnets) when enabled in settings,
        // routing through `select()` so budget, disk-space, and maxActiveDownloads queue rules all apply.
        if (selected.length === 0 && files.length === 1 && this.getSettings().autoStartSingleFile) {
          const onlyIndex = files[0]!.index;
          queueMicrotask(() => {
            if (this.disposed) return;
            const latest = this.maybeRow(id);
            if (!latest || latest.state !== "choosing") return;
            void this.select(id, [onlyIndex]).catch(() => undefined);
          });
        }
        return;
      }
      case "acq.progress": {
        const live = this.live.get(id) ?? { down: 0, up: 0, peers: 0, downloaded: 0, uploaded: 0, persistedAt: 0, noticedAt: 0 };
        live.down = Number(p.downloadSpeed) || 0; live.up = Number(p.uploadSpeed) || 0; live.peers = Number(p.peers) || 0;
        live.downloaded = row.state === "done" ? row.downloaded_bytes : Number(p.downloaded) || 0; live.uploaded = Number(p.uploaded) || 0;
        if (p.fileProgress && typeof p.fileProgress === "object") {
          live.fileProgress = { ...(p.fileProgress as Record<number, number>) };
        }
        this.live.set(id, live);
        const now = this.now();
        if (now - live.persistedAt >= (this.o.progressPersistMs ?? 5000)) { live.persistedAt = now; this.sqlite.prepare("UPDATE acquisition_jobs SET downloaded_bytes = ?, uploaded_bytes = ? WHERE id = ?").run(Math.floor(live.downloaded), Math.floor(live.uploaded), id); }
        if (now - live.noticedAt >= (this.o.progressNoticeMs ?? 700)) { live.noticedAt = now; this.changed(id); }
        return;
      }
      case "acq.verifying":
        if (row.state === "downloading") this.patch(id, { state: "verifying" });
        return;
      case "acq.verified": {
        const files = Array.isArray(p.files) ? p.files as Array<{ index: number; path: string; length: number }> : [];
        const entries = this.entries(id);
        const wanted = entries.filter((entry) => entry.selected === 1);
        const verified = new Set(files.map((file) => file.index));
        if (!wanted.length || wanted.some((entry) => !verified.has(entry.idx))) throw new Failure("ENGINE", "the engine did not verify every chosen file");
        const mark = this.sqlite.prepare("UPDATE acquisition_entries SET verified = 1 WHERE job_id = ? AND idx = ?");
        this.sqlite.transaction(() => { for (const entry of wanted) mark.run(id, entry.idx); })();
        this.active.delete(id);
        this.live.delete(id);
        this.patch(id, { state: "publishing", queue_position: null, downloaded_bytes: Math.floor(Number(p.downloaded) || row.downloaded_bytes), uploaded_bytes: Math.floor(Number(p.uploaded) || 0), stage: null, error_json: null });
        void this.applyLimits();
        void this.pumpQueue();
        this.launch(id, "publish");
        return;
      }
      case "acq.error": {
        this.active.delete(id);
        this.live.delete(id);
        if (row.state === "done") { this.patch(id, { seeding: 0 }); this.o.notify("acquisition.seedStopped", { jobId: id, name: row.name, reason: "error" }); void this.applyLimits(); return; }
        this.fail(id, "transfer", { code: String(p.code ?? "ENGINE").slice(0, 40), message: String(p.message ?? "").slice(0, 300) });
        void this.applyLimits();
        return;
      }
      case "acq.seedStopped":
        this.active.delete(id);
        this.live.delete(id);
        this.patch(id, { seeding: 0, uploaded_bytes: Math.floor(Number(p.uploaded) || row.uploaded_bytes) });
        this.o.notify("acquisition.seedStopped", { jobId: id, name: row.name, reason: String(p.reason ?? "ratio") });
        void this.applyLimits();
        return;
      default:
        return;
    }
  }

  // ------------------------------------------------------------------------------------------------------- publishing and importing

  private launch(jobId: string, from: "publish" | "import"): void {
    if (this.pipelines.has(jobId) || this.disposed) return;
    const run = (async () => {
      try {
        if (from === "publish") await this.publishAll(jobId);
        await this.importAll(jobId);
      } catch (error) {
        const stage: AcquisitionStage = this.maybeRow(jobId)?.state === "importing" ? "import" : "publish";
        const coded = codeOfError(error);
        this.fail(jobId, stage, stage === "import" && !(error instanceof Failure) ? { code: "SCAN_FAILED", message: coded.message } : coded);
      } finally {
        this.pipelines.delete(jobId);
      }
    })();
    this.pipelines.set(jobId, run);
  }

  private async publishAll(jobId: string): Promise<void> {
    const job = this.row(jobId);
    const root = this.libraryRoot(job.path_id);
    if (!root || !fs.existsSync(root)) throw new Failure("LOCATION_UNAVAILABLE", "the library path cannot be reached");
    for (const entry of this.entries(jobId)) {
      if (entry.selected !== 1 || entry.publish_state === "published") continue;
      await this.publishEntry(job, entry, root);
      this.changed(jobId);
    }
  }

  private async publishEntry(job: JobRow, entry: EntryRow, root: string): Promise<void> {
    const id = job.id;
    const update = (fields: Partial<Record<"fingerprint" | "publish_state" | "target_rel" | "note", string | null>>) => {
      const keys = Object.keys(fields);
      this.sqlite.prepare(`UPDATE acquisition_entries SET ${keys.map((key) => `${key} = ?`).join(", ")} WHERE job_id = ? AND idx = ?`).run(...Object.values(fields), id, entry.idx);
    };
    const src = absUnder(this.dataDir(id), entry.path);
    const wanted = job.subdir ? `${job.subdir}/${entry.path}` : entry.path;
    let fingerprint = entry.fingerprint;
    if (fs.existsSync(src)) {
      if (fs.statSync(src).size !== entry.length) throw new Failure("STAGED_CHANGED", "a downloaded file changed after it was verified");
      fingerprint = await sha256File(src);
      update({ fingerprint });
      await this.o.fault?.("after-verify", { jobId: id, index: entry.idx });
    } else if (!fingerprint) throw new Failure("STAGED_MISSING", "a downloaded file is no longer there");
    // Several attempts: whatever is at a name when it is time to write may be a file that appeared in the meantime.
    let target = entry.target_rel;
    let placed = false;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (target) {
        const abs = absUnder(root, target);
        if (fs.existsSync(abs)) {
          // Published before and the record of it was lost: this very file is there already.
          if (fs.statSync(abs).size === entry.length && (await sha256File(abs)) === fingerprint) { placed = true; break; }
          target = null;
        } else if (!fs.existsSync(src)) throw new Failure("STAGED_MISSING", "a downloaded file is no longer there");
      }
      if (!target) {
        const placement = await decidePlacement(root, wanted, entry.length, fingerprint!);
        if (!placement) { update({ publish_state: "conflict", note: "no-name" }); throw new Failure("PUBLISH_CONFLICT", "no free name was found for a file"); }
        target = placement.rel;
        update({ target_rel: target });
        if (placement.adopted) { placed = true; break; }
      }
      const abs = absUnder(root, target);
      if (fs.existsSync(abs)) continue;
      try {
        await publishFile(src, abs, { length: entry.length, fingerprint: fingerprint! }, { forceCopy: this.o.forceCopy, freeBytes: (dir) => this.free(dir), tempName: (to) => path.join(path.dirname(to), `.${path.basename(to)}.${id.slice(-8)}-${entry.idx}.publish`) });
        placed = true;
        break;
      } catch (error) {
        if (error instanceof TargetTaken) { target = null; continue; }
        throw error;
      }
    }
    if (!placed || !target) throw new Failure("PUBLISH_CONFLICT", "no free name was found for a file");
    await this.o.fault?.("after-publish", { jobId: id, index: entry.idx });
    update({ publish_state: "published", target_rel: target, note: null });
    fs.rmSync(src, { force: true });
  }

  private async importAll(jobId: string): Promise<void> {
    const job = this.row(jobId);
    this.patch(jobId, { state: "importing", stage: null, error_json: null });
    await this.o.fault?.("before-import", { jobId });
    const wanted = () => this.entries(jobId).filter((entry) => entry.selected === 1 && entry.publish_state === "published");
    // A scan that was already walking the path when the files were published may not have seen them: when something is missing, scan once more.
    const stale = this.o.scan.status().running?.pathId === job.path_id;
    for (let round = 0; round < (stale ? 2 : 1); round += 1) {
      const scan = this.o.scan.enqueue(job.path_id, "add");
      await this.o.scan.whenIdle();
      const status = (this.sqlite.prepare("SELECT status FROM scan_jobs WHERE id = ?").get(scan.id) as { status: string } | undefined)?.status;
      if (status && status !== "done") throw new Failure("SCAN_FAILED", "the library scan did not finish");
      await this.o.fault?.("after-scan", { jobId });
      if (this.matchEntries(job.path_id, wanted()).missing === 0) break;
    }
    const failed = this.entries(jobId).filter((entry) => entry.selected === 1 && entry.import_state === "failed").length;
    if (failed) throw new Failure("IMPORT_FAILED", `${failed} file(s) could not be read into the library`);
    fs.rmSync(this.dataDir(jobId), { recursive: true, force: true });
    this.patch(jobId, { state: "done", stage: null, error_json: null, queue_position: null, finished_at: this.stamp() });
    this.o.notify("acquisition.done", { jobId, name: this.row(jobId).name });
    const settings = this.getSettings();
    if (settings.defaultSeedingEnabled && this.canSeed(this.row(jobId), this.entries(jobId))) {
      void this.setSeeding(jobId, true, settings.defaultSeedRatio, settings.upKbps).catch(() => undefined);
    }
  }

  /**
   * Records what the library made of each published file: the resource it became, or why it did not become one. A file inside a folder the scan takes as one
   * unit (the pages of a comic) is matched through the folder. `missing` counts files the library has no record of at all.
   */
  private matchEntries(pathId: string, entries: EntryRow[]): { missing: number } {
    const find = this.sqlite.prepare("SELECT relative_path, resource_id, resource_revision_id, state, error_json FROM library_files WHERE path_id = ? AND relative_path = ?");
    let missing = 0;
    const apply = this.sqlite.prepare("UPDATE acquisition_entries SET import_state = ?, resource_id = ?, revision_id = ?, note = ? WHERE job_id = ? AND idx = ?");
    this.sqlite.transaction(() => {
      for (const entry of entries) {
        const parts = entry.target_rel!.split("/");
        let found: { relative_path: string; resource_id: string | null; resource_revision_id: string | null; state: string; error_json: string | null } | undefined;
        for (let n = parts.length; n >= 1 && !found; n -= 1) found = find.get(pathId, parts.slice(0, n).join("/")) as typeof found;
        if (!found) { missing += 1; apply.run("skipped", null, null, "not-recognized", entry.job_id, entry.idx); continue; }
        if (found.resource_id && found.state === "present") apply.run("imported", found.resource_id, found.resource_revision_id, null, entry.job_id, entry.idx);
        else if (found.state === "failed") apply.run("failed", null, null, found.error_json ? String((JSON.parse(found.error_json) as { code?: string }).code ?? "failed") : "failed", entry.job_id, entry.idx);
        else apply.run("skipped", null, null, "not-recognized", entry.job_id, entry.idx);
      }
    })();
    return { missing };
  }

  // ------------------------------------------------------------------------------------------------------- seeding

  /** Seeding offers what was published back to the swarm. It needs every file to be where the torrent expects it, under the name it has. */
  private canSeed(row: JobRow, entries: EntryRow[]): boolean {
    if (row.state !== "done" || !fs.existsSync(this.torrentFile(row.id))) return false;
    const selected = entries.filter((entry) => entry.selected === 1);
    return selected.length > 0 && selected.every((entry) => entry.publish_state === "published" && entry.target_rel === (row.subdir ? `${row.subdir}/${entry.path}` : entry.path));
  }

  private async startSeeding(jobId: string): Promise<void> {
    const row = this.row(jobId);
    const root = this.libraryRoot(row.path_id);
    if (!root) throw new MangaError("NOT_FOUND", "that library path does not exist");
    const { engineId } = await this.engine();
    if (row.engine !== engineId) throw new MangaError("PROVIDER_UNAVAILABLE", "the engine that started this download is not running", { details: { reason: "not-running" } });
    this.active.add(jobId);
    try { await this.o.engine.seed({ jobId, torrentPath: this.torrentFile(jobId), dir: row.subdir ? absUnder(root, row.subdir) : root, stateDir: this.stateDir(jobId), ratio: row.seed_ratio }); } catch (error) { this.active.delete(jobId); throw error; }
    await this.applyLimits();
  }

  setSeeding(jobId: string, enabled: boolean, ratio?: number, upKbps?: number): Promise<{ job: AcquisitionJobView }> {
    return this.serial(jobId, async () => {
      const row = this.row(jobId);
      if (row.state !== "done") throw new MangaError("VALIDATION_ERROR", "only a finished download can be shared", { details: { reason: "state", state: row.state } });
      if (!enabled) {
        if (this.active.has(jobId)) await this.o.engine.remove({ jobId, deleteFiles: false }).catch(() => undefined);
        this.active.delete(jobId);
        this.live.delete(jobId);
        this.patch(jobId, { seeding: 0 });
        await this.applyLimits();
        return { job: this.view(this.row(jobId), true) };
      }
      if (!this.canSeed(row, this.entries(jobId))) throw new MangaError("VALIDATION_ERROR", "these files are not where the torrent expects them, so they cannot be shared", { details: { reason: "seed-impossible" } });
      this.patch(jobId, { seeding: 1, seed_ratio: ratio ?? row.seed_ratio, seed_up_kbps: upKbps ?? row.seed_up_kbps }, false);
      if (this.active.has(jobId)) await this.o.engine.remove({ jobId, deleteFiles: false }).catch(() => undefined);
      this.active.delete(jobId);
      try { await this.startSeeding(jobId); } catch (error) { this.patch(jobId, { seeding: 0 }); throw error; }
      this.changed(jobId);
      return { job: this.view(this.row(jobId), true) };
    });
  }

  // ------------------------------------------------------------------------------------------------------- start

  /** The feature was switched off: every transfer is put on hold (the engine lets go of it and its process ends) and carries on when the feature is on again. */
  async suspend(): Promise<void> {
    this.suspended = true;
    for (const id of this.previews.keys()) this.discard(id);
    for (const row of this.sqlite.prepare("SELECT * FROM acquisition_jobs WHERE state IN ('metadata','choosing','downloading','verifying') OR (state = 'done' AND seeding = 1)").all() as JobRow[]) {
      await this.o.engine.remove({ jobId: row.id, deleteFiles: false }).catch(() => undefined);
      this.active.delete(row.id);
      this.live.delete(row.id);
      if (TRANSFER_STATES.includes(row.state)) this.patch(row.id, { state: "paused", paused_from: row.state === "verifying" ? "downloading" : row.state, paused_reason: "engine" });
    }
    await this.o.engine.shutdown().catch(() => undefined);
  }

  /** Called when the feature starts: what was in flight when the application ended is put where it can carry on. */
  recover(): void {
    this.suspended = false;
    for (const row of this.sqlite.prepare("SELECT * FROM acquisition_jobs WHERE state IN ('metadata','choosing','downloading','verifying')").all() as JobRow[]) {
      this.patch(row.id, { state: "paused", paused_from: row.state === "verifying" ? "downloading" : row.state, paused_reason: "engine" }, false);
    }
    for (const row of this.sqlite.prepare("SELECT * FROM acquisition_jobs WHERE state IN ('publishing','importing')").all() as JobRow[]) this.launch(row.id, row.state === "publishing" ? "publish" : "import");
    if (this.engineView().running) void this.engineUp().catch(() => undefined);
  }

  /** The folder a job's files are staged in, for tests that look at what is left on disk. */
  stagingOf(jobId: string): string { return this.stateDir(jobId); }
}

/**
 * Moves the jobs an earlier version staged under the Downloads folder into the application's cache, then removes the folders that are left empty
 * (the staging folder, and the channel's Downloads folder when nothing else is in it). A job folder that cannot be moved stays where it is.
 */
export function moveLegacyStaging(legacyRoot: string, stagingRoot: string): void {
  if (path.resolve(legacyRoot) === path.resolve(stagingRoot) || !fs.existsSync(legacyRoot)) return;
  for (const name of fs.readdirSync(legacyRoot)) {
    const from = path.join(legacyRoot, name);
    const to = path.join(stagingRoot, name);
    if (fs.existsSync(to)) continue;
    try {
      fs.renameSync(from, to);
    } catch {
      try { fs.cpSync(from, to, { recursive: true, errorOnExist: true }); fs.rmSync(from, { recursive: true, force: true }); } catch { fs.rmSync(to, { recursive: true, force: true }); }
    }
  }
  for (const dir of [legacyRoot, path.dirname(legacyRoot)]) {
    try { if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir); } catch { /* gone, or not empty */ }
  }
}
