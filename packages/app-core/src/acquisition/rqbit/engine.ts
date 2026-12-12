import fs from "node:fs";
import path from "node:path";
import {
  BUILTIN_RQBIT_ENGINE_ID,
  BUILTIN_RQBIT_RESUME_FORMAT,
  type AcquisitionAddRequest,
  type AcquisitionDhtStats,
  type AcquisitionEngine,
  type AcquisitionEngineConfig,
  type AcquisitionEngineEvent,
  type AcquisitionEngineFile,
  type AcquisitionEngineInfo,
  type AcquisitionEngineStateInfo,
  type AcquisitionEngineStatus,
  type AcquisitionPeerDetail,
  type AcquisitionRateLimits,
  type AcquisitionSeedRequest,
  type RqbitEngineOptions,
} from "../engine-port.ts";
import { unsafeEntryPath } from "../files.ts";
import { parseAndSanitizeMagnet, parseTorrentBytes, type ParsedTorrent } from "./bencode.ts";
import { RqbitHttpError, redactRqbitText, rqbitSpeedToBytesPerSec } from "./client.ts";
import { RqbitProcess, locateRqbitBinary, type RqbitProcessSettings, type RqbitRunning } from "./process.ts";

/**
 * Built-in BitTorrent transfer engine backed by `rqbit v9.1.0` (Apache-2.0).
 *
 * Key guarantees:
 * - Lazy spawn: `info()`, `configure()`, `setLimits()`, and `status()` never spawn `rqbit.exe`.
 * - Idle unload: once zero jobs remain active or seeding for `idleUnloadMs`, stops the child process cleanly.
 * - Pre-write safety: validates every torrent entry path (`unsafeEntryPath`) before passing any torrent to `rqbit`.
 * - Zero post-completion file locks & seeding-off-by-default: immediately calls `POST /torrents/{id}/forget` when
 *   `finished === true` BEFORE emitting `acq.verified`.
 * - Loopback isolation: when `dht === false`, disables DHT/LSD/UPnP, binds IPv4 loopback only with a preallocated
 *   ephemeral TCP port on `127.0.0.1` (zero firewall prompt, supports loopback seeding).
 */

type JobPhase = "metadata" | "choosing" | "downloading" | "verifying" | "paused" | "seeding";

type TrackedJob = {
  jobId: string;
  infoHash: string;
  dir: string;
  stateDir: string;
  phase: JobPhase;
  abort: AbortController;
  parsed?: ParsedTorrent;
  outputFolder?: string;
  rqbitId?: number;
  selected: number[];
  doneFiles: Set<number>;
  /** For `seed()`: total selected bytes used to evaluate upload ratio. */
  seedTargetBytes?: number;
  seedRatio?: number;
  /** Poison-swarm detection counters. */
  lastCheckedBytes: number;
  lastProgressAt: number;
  badPieceEvents: number;
  wastedBytesHighWater: number;
};

const DEFAULT_IDLE_UNLOAD_MS = 60_000;
const DEFAULT_POLL_MS = 250;
const PIECE_HASH_LOG_RE = /(?:hash\s*(?:mismatch|does not match|check\s*failed)|invalid\s+piece|corrupt\s+piece|piece\s+\d+.*(?:hash|corrupt|mismatch))/i;

function isSafeParsedTorrent(parsed: ParsedTorrent): boolean {
  if (parsed.files.length === 0) return false;
  if (unsafeEntryPath(parsed.name)) return false;
  return parsed.files.every((file) => !unsafeEntryPath(file.path));
}

function outputFolderFor(dir: string, parsed: ParsedTorrent): string {
  return parsed.isMultiFile ? path.join(dir, parsed.name) : dir;
}

export class RqbitTransferEngine implements AcquisitionEngine {
  readonly id = BUILTIN_RQBIT_ENGINE_ID;
  readonly resumeFormat = BUILTIN_RQBIT_RESUME_FORMAT;

  private readonly explicitExecutablePath: string | null | undefined;
  private readonly stagingRoot: string;
  private readonly pollMs: number;
  private idleUnloadMs: number;
  private config: AcquisitionEngineConfig;
  private limits: AcquisitionRateLimits = { downKbps: 0, upKbps: 0 };
  private readonly proc = new RqbitProcess();
  private readonly jobs = new Map<string, TrackedJob>();
  private readonly eventListeners = new Set<(event: AcquisitionEngineEvent) => void>();
  private readonly stateListeners = new Set<(info: AcquisitionEngineStateInfo) => void>();
  private runtimeState: AcquisitionEngineStateInfo["state"] = "stopped";
  private lastError: string | null = null;
  private version = "9.1.0";
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: RqbitEngineOptions) {
    this.explicitExecutablePath = options.executablePath;
    this.stagingRoot = options.stagingRoot;
    this.config = { ...(options.network ?? {}) };
    this.idleUnloadMs = options.idleUnloadMs ?? options.network?.idleUnloadMs ?? DEFAULT_IDLE_UNLOAD_MS;
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;

    this.proc.onLog((line) => this.handleProcessLog(line));
    this.proc.onExit(({ planned, code, signal, tail }) => this.handleProcessExit(planned, code, signal, tail));
  }

  private resolveBinaryPath(): string | null {
    if (this.explicitExecutablePath === null) return null;
    if (typeof this.explicitExecutablePath === "string") {
      try {
        return fs.statSync(this.explicitExecutablePath).isFile() ? this.explicitExecutablePath : null;
      } catch {
        return null;
      }
    }
    return locateRqbitBinary();
  }

  isAvailable(): boolean {
    return this.resolveBinaryPath() !== null;
  }

  state(): AcquisitionEngineStateInfo {
    return {
      state: this.runtimeState,
      available: this.isAvailable(),
      pid: this.proc.current?.pid ?? null,
      lastError: this.lastError,
    };
  }

  onEvent(listener: (event: AcquisitionEngineEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => { this.eventListeners.delete(listener); };
  }

  onState(listener: (info: AcquisitionEngineStateInfo) => void): () => void {
    this.stateListeners.add(listener);
    return () => { this.stateListeners.delete(listener); };
  }

  private emitEvent(event: AcquisitionEngineEvent): void {
    if (this.disposed) return;
    for (const listener of [...this.eventListeners]) {
      try { listener(event); } catch { /* isolate subscriber error */ }
    }
  }

  private setState(next: AcquisitionEngineStateInfo["state"], lastError: string | null = null): void {
    const changed = this.runtimeState !== next || this.lastError !== lastError;
    this.runtimeState = next;
    this.lastError = lastError;
    if (!changed || this.disposed) return;
    const info = this.state();
    for (const listener of [...this.stateListeners]) {
      try { listener(info); } catch { /* isolate subscriber error */ }
    }
  }

  async info(): Promise<AcquisitionEngineInfo> {
    return { engine: this.id, resumeFormat: this.resumeFormat, version: this.version };
  }

  async status(): Promise<AcquisitionEngineStatus> {
    return {
      jobs: [...this.jobs.values()].map((job) => ({ jobId: job.jobId, infoHash: job.infoHash, state: job.phase })),
      pid: this.proc.current?.pid ?? null,
    };
  }

  async configure(config: AcquisitionEngineConfig): Promise<void> {
    const prev = this.config;
    this.config = { ...this.config, ...config };
    if (config.idleUnloadMs !== undefined) this.idleUnloadMs = config.idleUnloadMs;
    const startupChanged =
      prev.dht !== this.config.dht ||
      prev.lsd !== this.config.lsd ||
      prev.natUpnp !== this.config.natUpnp ||
      prev.torrentPort !== this.config.torrentPort ||
      prev.listenIp !== this.config.listenIp ||
      prev.disableTcpListen !== this.config.disableTcpListen ||
      prev.maxPeersPerTorrent !== this.config.maxPeersPerTorrent;
    // Never spawn eagerly on configure(); only recycle an idle running daemon if startup flags changed.
    if (startupChanged && this.proc.isRunning && this.jobs.size === 0) {
      await this.proc.stop();
    }
  }

  async setLimits(limits: AcquisitionRateLimits): Promise<void> {
    this.limits = {
      downKbps: limits.downKbps > 0 ? Math.floor(limits.downKbps) : 0,
      upKbps: limits.upKbps > 0 ? Math.floor(limits.upKbps) : 0,
    };
    const running = this.proc.current;
    if (!running) return;
    await running.client.setLimits({
      download_bps: this.limits.downKbps > 0 ? this.limits.downKbps * 1024 : null,
      upload_bps: this.limits.upKbps > 0 ? this.limits.upKbps * 1024 : null,
    });
  }

  private buildProcessSettings(): RqbitProcessSettings {
    const binary = this.resolveBinaryPath();
    const loopback = this.config.dht === false;
    const defaultOutputDir = path.join(this.stagingRoot, "_rqbit");
    const downBps = this.limits.downKbps > 0 ? this.limits.downKbps * 1024 : undefined;
    const upBps = this.limits.upKbps > 0 ? this.limits.upKbps * 1024 : undefined;
    return {
      binaryPath: binary ?? undefined,
      defaultOutputDir,
      dht: this.config.dht ?? true,
      lsd: loopback ? false : Boolean(this.config.lsd),
      upnp: loopback ? false : Boolean(this.config.natUpnp),
      ipv4Only: loopback,
      disableTcpListen: this.config.disableTcpListen ?? false,
      // Loopback mode binds exclusively to 127.0.0.1:<freePort> so seeding works with zero Windows Firewall prompt.
      listenIp: this.config.listenIp ?? (loopback ? "127.0.0.1" : undefined),
      listenPort: this.config.torrentPort !== undefined ? this.config.torrentPort : (loopback ? 0 : undefined),
      trackerRefreshInterval: loopback ? "2s" : undefined,
      peerLimit: this.config.maxPeersPerTorrent,
      downBps,
      upBps,
    };
  }

  private async ensureProcess(): Promise<RqbitRunning> {
    this.clearIdleTimer();
    if (this.proc.current) return this.proc.current;
    if (!this.isAvailable()) {
      throw Object.assign(new Error("rqbit binary is unavailable"), { code: "ENGINE_UNAVAILABLE" });
    }
    this.setState("starting", null);
    try {
      const running = await this.proc.start(this.buildProcessSettings());
      this.version = running.version;
      if (this.limits.downKbps > 0 || this.limits.upKbps > 0) {
        await running.client.setLimits({
          download_bps: this.limits.downKbps > 0 ? this.limits.downKbps * 1024 : null,
          upload_bps: this.limits.upKbps > 0 ? this.limits.upKbps * 1024 : null,
        }).catch(() => undefined);
      }
      this.setState("running", null);
      return running;
    } catch (error) {
      const message = redactRqbitText(error instanceof Error ? error.message : String(error));
      this.setState("failed", message);
      throw error;
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private maybeScheduleIdleUnload(): void {
    this.clearIdleTimer();
    if (this.disposed || this.jobs.size > 0 || !this.proc.isRunning || this.idleUnloadMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.jobs.size === 0 && this.proc.isRunning) {
        void this.proc.stop().catch(() => undefined);
      }
    }, this.idleUnloadMs);
    this.idleTimer.unref?.();
  }

  private ensurePolling(): void {
    if (this.pollTimer || this.disposed) return;
    this.pollTimer = setInterval(() => { void this.pollTick(); }, this.pollMs);
    this.pollTimer.unref?.();
  }

  private stopPollingIfIdle(): void {
    const hasLive = [...this.jobs.values()].some((job) => job.rqbitId !== undefined && (job.phase === "downloading" || job.phase === "seeding"));
    if (!hasLive && this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private handleProcessLog(line: string): void {
    if (!PIECE_HASH_LOG_RE.test(line)) return;
    for (const job of this.jobs.values()) {
      if (job.phase !== "downloading" || job.rqbitId === undefined) continue;
      job.badPieceEvents += 1;
      this.emitEvent({ name: "acq.pieceFailed", payload: { jobId: job.jobId, count: job.badPieceEvents } });
    }
  }

  private handleProcessExit(planned: boolean, code: number | null, signal: string | null, tail: string): void {
    this.clearIdleTimer();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (planned || this.disposed) {
      for (const job of this.jobs.values()) job.abort.abort();
      this.jobs.clear();
      this.setState("stopped", null);
      return;
    }
    const reason = redactRqbitText(`rqbit exited unexpectedly (${signal ?? `code ${code}`})${tail ? `: ${tail.slice(-200)}` : ""}`);
    for (const job of this.jobs.values()) job.abort.abort();
    this.jobs.clear();
    this.setState("failed", reason);
    this.emitEvent({ name: "acq.engineError", payload: { message: reason, code: "ENGINE_CRASH" } });
  }

  private saveTorrentFile(stateDir: string, torrentBytes: Buffer): void {
    const engineDir = path.join(stateDir, "engine");
    fs.mkdirSync(engineDir, { recursive: true });
    fs.writeFileSync(path.join(engineDir, "torrent.torrent"), torrentBytes);
  }

  private validateNoDuplicates(jobId: string, infoHash: string): void {
    if (this.jobs.has(jobId)) throw new Error("that job is already running");
    for (const existing of this.jobs.values()) {
      if (existing.infoHash === infoHash) throw new Error("that torrent is already running");
    }
  }

  async add(request: AcquisitionAddRequest): Promise<{ infoHash: string }> {
    if (!request.jobId || typeof request.jobId !== "string") throw new Error("missing jobId");
    if (!path.isAbsolute(request.dir) || !path.isAbsolute(request.stateDir)) {
      throw new Error("dir and stateDir must be absolute paths");
    }
    if (!request.magnet && !request.torrentPath) {
      throw new Error("a magnet link or torrent file is required");
    }

    const extraTrackers = this.config.defaultTrackers ?? [];
    const preSelected = Array.isArray(request.selected) && request.selected.length > 0
      ? [...new Set(request.selected)].sort((a, b) => a - b)
      : [];

    if (request.torrentPath) {
      let raw: Buffer;
      try {
        raw = fs.readFileSync(request.torrentPath);
      } catch {
        throw new Error("this is not a valid torrent file");
      }
      const parsed = parseTorrentBytes(raw, extraTrackers);
      this.validateNoDuplicates(request.jobId, parsed.infoHash);
      if (!isSafeParsedTorrent(parsed)) {
        // Defer emitting PATH_ESCAPE to match AcquisitionService's path-escape handling if needed, or reject cleanly.
        const job: TrackedJob = {
          jobId: request.jobId,
          infoHash: parsed.infoHash,
          dir: request.dir,
          stateDir: request.stateDir,
          phase: "metadata",
          abort: new AbortController(),
          parsed,
          selected: preSelected,
          doneFiles: new Set(),
          lastCheckedBytes: 0,
          lastProgressAt: Date.now(),
          badPieceEvents: 0,
          wastedBytesHighWater: 0,
        };
        this.jobs.set(job.jobId, job);
        queueMicrotask(() => {
          if (!this.jobs.has(job.jobId) || job.abort.signal.aborted) return;
          this.jobs.delete(job.jobId);
          this.emitEvent({ name: "acq.error", payload: { jobId: job.jobId, code: "PATH_ESCAPE", message: "the torrent holds a file name that is not allowed" } });
          this.maybeScheduleIdleUnload();
        });
        return { infoHash: parsed.infoHash };
      }

      this.saveTorrentFile(request.stateDir, parsed.sanitizedBytes);
      const outputFolder = outputFolderFor(request.dir, parsed);
      const job: TrackedJob = {
        jobId: request.jobId,
        infoHash: parsed.infoHash,
        dir: request.dir,
        stateDir: request.stateDir,
        phase: preSelected.length > 0 ? "downloading" : "choosing",
        abort: new AbortController(),
        parsed,
        outputFolder,
        selected: preSelected,
        doneFiles: new Set(),
        lastCheckedBytes: 0,
        lastProgressAt: Date.now(),
        badPieceEvents: 0,
        wastedBytesHighWater: 0,
      };
      this.jobs.set(job.jobId, job);
      this.clearIdleTimer();

      if (preSelected.length > 0) {
        try {
          await this.startDownloadInRqbit(job, preSelected);
        } catch (error) {
          this.jobs.delete(job.jobId);
          this.maybeScheduleIdleUnload();
          throw error;
        }
      }

      // Emit metadata on the next microtask so callers finish registering the returned infoHash first.
      queueMicrotask(() => {
        if (!this.jobs.has(job.jobId) || job.abort.signal.aborted) return;
        this.emitEvent({
          name: "acq.metadata",
          payload: {
            jobId: job.jobId,
            infoHash: parsed.infoHash,
            name: parsed.name,
            totalLength: parsed.totalLength,
            pieceLength: parsed.pieceLength,
            files: parsed.files,
          },
        });
      });
      return { infoHash: parsed.infoHash };
    }

    // Magnet URI path: validate synchronously, resolve metadata asynchronously without blocking `add()`.
    const parsedMagnet = parseAndSanitizeMagnet(request.magnet!);
    this.validateNoDuplicates(request.jobId, parsedMagnet.infoHash);

    const job: TrackedJob = {
      jobId: request.jobId,
      infoHash: parsedMagnet.infoHash,
      dir: request.dir,
      stateDir: request.stateDir,
      phase: "metadata",
      abort: new AbortController(),
      selected: preSelected,
      doneFiles: new Set(),
      lastCheckedBytes: 0,
      lastProgressAt: Date.now(),
      badPieceEvents: 0,
      wastedBytesHighWater: 0,
    };
    this.jobs.set(job.jobId, job);
    this.clearIdleTimer();

    void this.resolveMagnetAsync(job, parsedMagnet.sanitizedMagnet, [...parsedMagnet.trackers, ...extraTrackers]);
    return { infoHash: parsedMagnet.infoHash };
  }

  private async resolveMagnetAsync(job: TrackedJob, sanitizedMagnet: string, trackers: string[]): Promise<void> {
    try {
      const running = await this.ensureProcess();
      if (job.abort.signal.aborted || this.jobs.get(job.jobId) !== job) return;

      const rawMetadata = await running.client.resolveMagnet(sanitizedMagnet, { signal: job.abort.signal });
      if (job.abort.signal.aborted || this.jobs.get(job.jobId) !== job) return;

      const parsed = parseTorrentBytes(rawMetadata, trackers);
      if (!isSafeParsedTorrent(parsed)) {
        this.jobs.delete(job.jobId);
        this.emitEvent({ name: "acq.error", payload: { jobId: job.jobId, code: "PATH_ESCAPE", message: "the torrent holds a file name that is not allowed" } });
        this.maybeScheduleIdleUnload();
        return;
      }

      this.saveTorrentFile(job.stateDir, parsed.sanitizedBytes);
      job.parsed = parsed;
      job.outputFolder = outputFolderFor(job.dir, parsed);

      if (job.selected.length > 0) {
        job.phase = "downloading";
        await this.startDownloadInRqbit(job, job.selected);
      } else {
        job.phase = "choosing";
      }

      if (job.abort.signal.aborted || this.jobs.get(job.jobId) !== job) return;
      this.emitEvent({
        name: "acq.metadata",
        payload: {
          jobId: job.jobId,
          infoHash: parsed.infoHash,
          name: parsed.name,
          totalLength: parsed.totalLength,
          pieceLength: parsed.pieceLength,
          files: parsed.files,
        },
      });
    } catch (error) {
      if (job.abort.signal.aborted || this.jobs.get(job.jobId) !== job) return;
      this.jobs.delete(job.jobId);
      const message = redactRqbitText(error instanceof Error ? error.message : String(error));
      const code = /\bv2\b|BEP ?52|btmh/i.test(message) ? "INVALID_SOURCE" : "ENGINE";
      this.emitEvent({ name: "acq.error", payload: { jobId: job.jobId, code, message } });
      this.maybeScheduleIdleUnload();
    }
  }

  private async startDownloadInRqbit(job: TrackedJob, chosen: number[]): Promise<void> {
    if (!job.parsed || !job.outputFolder) throw new Error("torrent metadata is not ready yet");
    const running = await this.ensureProcess();
    if (job.abort.signal.aborted || this.jobs.get(job.jobId) !== job) return;

    fs.mkdirSync(job.outputFolder, { recursive: true });
    const added = await running.client.addTorrent(
      job.parsed.sanitizedBytes,
      {
        overwrite: true,
        outputFolder: job.outputFolder,
        onlyFiles: chosen,
      },
      { signal: job.abort.signal },
    );
    if (added.id === null || added.id === undefined) {
      throw new Error("rqbit did not return a torrent id");
    }
    job.rqbitId = added.id;
    job.selected = chosen;
    job.phase = "downloading";
    job.lastCheckedBytes = 0;
    job.lastProgressAt = Date.now();
    job.badPieceEvents = 0;
    job.wastedBytesHighWater = 0;
    this.ensurePolling();
  }

  async select(request: { jobId: string; indexes: number[] }): Promise<void> {
    const job = this.jobs.get(request.jobId);
    if (!job) throw new Error(`no such job: ${request.jobId}`);
    if (!job.parsed) throw new Error("metadata has not arrived yet");
    if (job.phase === "verifying") throw new Error("job is already verifying");

    const chosen = [...new Set(request.indexes)].sort((a, b) => a - b);
    if (chosen.length === 0) throw new Error("at least one file must be selected");
    const valid = new Set(job.parsed.files.map((file) => file.index));
    if (chosen.some((index) => !valid.has(index))) throw new Error("selected file index out of range");

    if (job.rqbitId === undefined) {
      await this.startDownloadInRqbit(job, chosen);
    } else {
      const running = this.proc.current;
      if (!running) throw new Error("rqbit process is not running");
      await running.client.updateOnlyFiles(job.rqbitId, chosen);
      job.selected = chosen;
      if (job.phase === "paused") {
        await running.client.start(job.rqbitId);
        job.phase = "downloading";
      }
      this.ensurePolling();
    }
  }

  async pause(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job || job.rqbitId === undefined) return;
    const running = this.proc.current;
    if (!running) return;
    await running.client.pause(job.rqbitId);
    job.phase = "paused";
    this.stopPollingIfIdle();
  }

  async resume(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job || job.rqbitId === undefined) return;
    const running = this.proc.current;
    if (!running) return;
    await running.client.start(job.rqbitId);
    job.phase = "downloading";
    job.lastProgressAt = Date.now();
    this.ensurePolling();
  }

  async seed(request: AcquisitionSeedRequest): Promise<void> {
    if (!request.jobId || typeof request.jobId !== "string") throw new Error("missing jobId");
    if (!path.isAbsolute(request.dir) || !path.isAbsolute(request.stateDir)) {
      throw new Error("dir and stateDir must be absolute paths");
    }
    let raw: Buffer;
    try {
      raw = fs.readFileSync(request.torrentPath);
    } catch {
      throw new Error("torrent file for seeding is missing");
    }
    const parsed = parseTorrentBytes(raw, this.config.defaultTrackers ?? []);
    this.validateNoDuplicates(request.jobId, parsed.infoHash);
    if (!isSafeParsedTorrent(parsed)) throw new Error("unsafe path in torrent file");

    // Seed only files that are actually present on disk at their expected location and exact byte length.
    const presentIndexes: number[] = [];
    let targetBytes = 0;
    for (const file of parsed.files) {
      const fullPath = path.join(request.dir, ...file.path.split("/"));
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile() && stat.size === file.length) {
          presentIndexes.push(file.index);
          targetBytes += file.length;
        }
      } catch { /* file not selected/present */ }
    }
    if (presentIndexes.length === 0) throw new Error("no files available to seed at the expected location");

    const outputFolder = outputFolderFor(request.dir, parsed);
    const job: TrackedJob = {
      jobId: request.jobId,
      infoHash: parsed.infoHash,
      dir: request.dir,
      stateDir: request.stateDir,
      phase: "seeding",
      abort: new AbortController(),
      parsed,
      outputFolder,
      selected: presentIndexes,
      doneFiles: new Set(presentIndexes),
      seedTargetBytes: targetBytes,
      seedRatio: request.ratio,
      lastCheckedBytes: targetBytes,
      lastProgressAt: Date.now(),
      badPieceEvents: 0,
      wastedBytesHighWater: 0,
    };
    this.jobs.set(job.jobId, job);
    this.clearIdleTimer();

    try {
      const running = await this.ensureProcess();
      const added = await running.client.addTorrent(
        parsed.sanitizedBytes,
        {
          overwrite: true,
          outputFolder,
          onlyFiles: presentIndexes,
        },
        { signal: job.abort.signal },
      );
      if (added.id === null || added.id === undefined) throw new Error("rqbit did not return a torrent id for seeding");
      job.rqbitId = added.id;
      this.ensurePolling();
    } catch (error) {
      this.jobs.delete(job.jobId);
      this.maybeScheduleIdleUnload();
      throw error;
    }
  }

  async remove(request: { jobId: string; deleteFiles?: boolean }): Promise<void> {
    const job = this.jobs.get(request.jobId);
    if (!job) return;
    this.jobs.delete(request.jobId);
    job.abort.abort();
    const running = this.proc.current;
    if (running && job.rqbitId !== undefined) {
      try {
        // Always use `/forget` (never `/delete` on shared library dirs) and delete staged `job.dir` ourselves if requested.
        await running.client.forget(job.rqbitId);
      } catch (error) {
        if (!(error instanceof RqbitHttpError && error.status === 404)) {
          /* best effort */
        }
      }
    }
    if (request.deleteFiles) {
      fs.rmSync(job.dir, { recursive: true, force: true });
    }
    this.stopPollingIfIdle();
    this.maybeScheduleIdleUnload();
  }

  async getPeerDetails(jobId: string): Promise<AcquisitionPeerDetail[]> {
    const job = this.jobs.get(jobId);
    const running = this.proc.current;
    if (!job || job.rqbitId === undefined || !running || job.phase === "paused") return [];
    let snapshot;
    try {
      snapshot = await running.client.getPeerStats(job.rqbitId, "all");
    } catch (error) {
      if (error instanceof RqbitHttpError && (error.status === 400 || error.status === 404)) return [];
      throw error;
    }
    return Object.entries(snapshot.peers ?? {}).map(([address, peer]) => ({
      address,
      state: peer.state,
      downloadedBytes: peer.counters?.fetched_bytes ?? 0,
      uploadedBytes: peer.counters?.uploaded_bytes ?? 0,
      client: peer.client_name ?? undefined,
    }));
  }

  async getDhtStats(): Promise<AcquisitionDhtStats> {
    const enabled = this.config.dht !== false;
    const running = this.proc.current;
    if (!enabled || !running) return { enabled, nodes: 0, port: null };
    const raw = await running.client.getDhtStats();
    if (!raw) return { enabled, nodes: 0, port: running.listenPort };
    const nodes = Number((raw as { routing_table_size?: unknown; nodes?: unknown }).routing_table_size ?? (raw as { nodes?: unknown }).nodes ?? 0) || 0;
    const liveNodes = Number((raw as { live_nodes?: unknown }).live_nodes);
    return {
      enabled,
      nodes,
      ...(Number.isFinite(liveNodes) ? { liveNodes } : {}),
      port: running.listenPort,
    };
  }

  async shutdown(): Promise<void> {
    this.clearIdleTimer();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const job of this.jobs.values()) job.abort.abort();
    this.jobs.clear();
    await this.proc.stop();
  }

  // --------------------------------------------------------------------------------------------------------- polling

  private async pollTick(): Promise<void> {
    if (this.polling || this.disposed) return;
    const running = this.proc.current;
    if (!running) {
      this.stopPollingIfIdle();
      return;
    }
    this.polling = true;
    try {
      for (const job of [...this.jobs.values()]) {
        if (job.rqbitId === undefined || (job.phase !== "downloading" && job.phase !== "seeding")) continue;
        if (this.jobs.get(job.jobId) !== job) continue;
        await this.pollJob(running, job);
      }
    } finally {
      this.polling = false;
      this.stopPollingIfIdle();
    }
  }

  private async pollJob(running: RqbitRunning, job: TrackedJob): Promise<void> {
    let stats;
    try {
      stats = await running.client.getStats(job.rqbitId!);
    } catch (error) {
      if (error instanceof RqbitHttpError && error.status === 404) return;
      return;
    }
    if (this.jobs.get(job.jobId) !== job || job.abort.signal.aborted) return;

    if (stats.state === "error" || stats.error) {
      const msg = redactRqbitText(stats.error ?? "rqbit reported an error");
      await this.failJob(running, job, "ENGINE", msg);
      return;
    }

    const fileProgress: Record<number, number> = {};
    const parsedFiles = job.parsed?.files ?? [];
    if (Array.isArray(stats.file_progress)) {
      for (let i = 0; i < stats.file_progress.length; i += 1) {
        const bytes = Number(stats.file_progress[i]) || 0;
        fileProgress[i] = bytes;
        if (job.phase === "downloading" && job.selected.includes(i) && !job.doneFiles.has(i)) {
          const entry = parsedFiles.find((file) => file.index === i);
          if (entry && bytes >= entry.length) {
            job.doneFiles.add(i);
            this.emitEvent({ name: "acq.fileDone", payload: { jobId: job.jobId, index: i, path: entry.path, length: entry.length } });
          }
        }
      }
    }

    const downSpeed = rqbitSpeedToBytesPerSec(stats.live?.download_speed);
    const upSpeed = rqbitSpeedToBytesPerSec(stats.live?.upload_speed);
    const peers = stats.live?.snapshot.peer_stats.live ?? 0;

    this.emitEvent({
      name: "acq.progress",
      payload: {
        jobId: job.jobId,
        downloaded: stats.progress_bytes,
        uploaded: stats.uploaded_bytes,
        downloadSpeed: downSpeed,
        uploadSpeed: upSpeed,
        peers,
        fileProgress,
      },
    });

    if (job.phase === "seeding") {
      const target = job.seedTargetBytes ?? 0;
      const ratio = job.seedRatio ?? 0;
      if (ratio > 0 && target > 0 && stats.uploaded_bytes >= Math.ceil(target * ratio)) {
        const rqbitId = job.rqbitId!;
        this.jobs.delete(job.jobId);
        await running.client.forget(rqbitId).catch(() => undefined);
        this.emitEvent({
          name: "acq.seedStopped",
          payload: { jobId: job.jobId, reason: "ratio", uploaded: stats.uploaded_bytes, ratio: stats.uploaded_bytes / target },
        });
        this.maybeScheduleIdleUnload();
      }
      return;
    }

    // Downloading phase: check completion first!
    if (stats.finished) {
      job.phase = "verifying";
      this.emitEvent({ name: "acq.verifying", payload: { jobId: job.jobId } });
      const rqbitId = job.rqbitId!;
      // CRITICAL: forget the torrent BEFORE emitting `acq.verified` so Windows releases all file handles
      // and rqbit never silently auto-seeds finished downloads.
      await running.client.forget(rqbitId).catch(() => undefined);
      if (this.jobs.get(job.jobId) !== job || job.abort.signal.aborted) return;

      const verifiedFiles = parsedFiles.filter((file) => job.selected.includes(file.index));
      const allPresent = verifiedFiles.every((file) => {
        const full = path.join(job.dir, ...file.path.split("/"));
        try { return fs.statSync(full).size === file.length; } catch { return false; }
      });
      this.jobs.delete(job.jobId);
      if (!allPresent) {
        this.emitEvent({ name: "acq.error", payload: { jobId: job.jobId, code: "ENGINE", message: "downloaded files did not match expected sizes on disk" } });
        this.maybeScheduleIdleUnload();
        return;
      }
      this.emitEvent({
        name: "acq.verified",
        payload: {
          jobId: job.jobId,
          files: verifiedFiles,
          downloaded: stats.progress_bytes,
          uploaded: stats.uploaded_bytes,
        },
      });
      this.maybeScheduleIdleUnload();
      return;
    }

    // Poison-swarm / bad-piece detection:
    // Track checked-bytes progress vs fetched bytes and peer errors so a single corrupt seed fails cleanly with PIECE_VERIFY.
    const checkedBytes = stats.live?.snapshot.downloaded_and_checked_bytes ?? stats.progress_bytes;
    const fetchedBytes = stats.live?.snapshot.fetched_bytes ?? 0;
    const pieceLen = job.parsed?.pieceLength ?? 32_768;
    if (checkedBytes > job.lastCheckedBytes) {
      job.lastCheckedBytes = checkedBytes;
      job.lastProgressAt = Date.now();
    }
    const wasted = Math.max(0, fetchedBytes - checkedBytes);
    if (wasted >= job.wastedBytesHighWater + pieceLen) {
      job.wastedBytesHighWater = wasted;
      job.badPieceEvents += 1;
      this.emitEvent({ name: "acq.pieceFailed", payload: { jobId: job.jobId, count: job.badPieceEvents } });
    }

    const peerStats = stats.live?.snapshot.peer_stats;
    const noActivePeers = peerStats !== undefined && peerStats.live === 0 && peerStats.connecting === 0 && peerStats.queued === 0 && peerStats.dead > 0;
    const stalledMs = Date.now() - job.lastProgressAt;
    if (job.badPieceEvents >= 2 && (noActivePeers || stalledMs >= 2_500)) {
      await this.failJob(running, job, "PIECE_VERIFY", "piece hash verification failed against the torrent metadata");
      return;
    }
    if (noActivePeers && stalledMs >= 2_500 && checkedBytes < stats.total_bytes) {
      // Double-check peer error counters in case rqbit rejected a bad piece without logging a matching line.
      try {
        const peerSnap = await running.client.getPeerStats(job.rqbitId!, "all");
        const peerErrors = Object.values(peerSnap.peers ?? {}).reduce((sum, p) => sum + (p.counters?.errors ?? 0), 0);
        if (peerErrors > 0 && (wasted > 0 || job.badPieceEvents > 0)) {
          if (job.badPieceEvents === 0) {
            job.badPieceEvents = 1;
            this.emitEvent({ name: "acq.pieceFailed", payload: { jobId: job.jobId, count: 1 } });
          }
          await this.failJob(running, job, "PIECE_VERIFY", "piece hash verification failed against the torrent metadata");
        }
      } catch { /* ignore peer_stats lookup failure */ }
    }
  }

  private async failJob(running: RqbitRunning, job: TrackedJob, code: string, message: string): Promise<void> {
    const rqbitId = job.rqbitId;
    this.jobs.delete(job.jobId);
    job.abort.abort();
    if (rqbitId !== undefined) {
      await running.client.forget(rqbitId).catch(() => undefined);
    }
    this.emitEvent({ name: "acq.error", payload: { jobId: job.jobId, code, message } });
    this.maybeScheduleIdleUnload();
  }
}
