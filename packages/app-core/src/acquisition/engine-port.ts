/**
 * Port between `AcquisitionService` and a BitTorrent transfer engine (ACQ-01—03).
 *
 * The built-in engine is `builtin:rqbit` (managed `rqbit` child process with lazy spawn and idle unload).
 * Tests may inject an in-process mock implementing this interface without spawning child processes.
 */

export const BUILTIN_RQBIT_ENGINE_ID = "builtin:rqbit";
export const BUILTIN_RQBIT_RESUME_FORMAT = "rqbit-v1";
export const LEGACY_BT_PLUGIN_ID = "manga.acquisition-bt";

export type AcquisitionEngineConfig = {
  dht?: boolean;
  lsd?: boolean;
  natUpnp?: boolean;
  natPmp?: boolean;
  torrentPort?: number;
  /** Bind address for incoming peer connections (e.g. `127.0.0.1` in loopback tests). */
  listenIp?: string;
  /** Disable incoming TCP peer listener when no seeding / explicit listen port is needed. */
  disableTcpListen?: boolean;
  /** Enable built-in curated public + ACG fallback trackers when `dht !== false` (default: true). */
  useDefaultTrackers?: boolean;
  /** Explicit override list for default fallback trackers (mainly for tests). */
  defaultTrackers?: string[];
  /** Additional user-configured fallback tracker URLs appended to non-private public torrents. */
  customTrackers?: string[];
  /** Optional SOCKS5 proxy URL (`socks5://` or `socks5h://`) for BitTorrent connections. */
  socksProxyUrl?: string | null;
  /** Enable experimental uTP listener & transport (`--experimental-enable-utp-listen`). */
  enableUtp?: boolean;
  /** Optional per-torrent peer cap (runtime tuning). */
  maxPeersPerTorrent?: number;
  /** Milliseconds of zero active/seeding jobs before unloading the managed engine process (0 disables idle unload). */
  idleUnloadMs?: number;
};

export type AcquisitionEngineInfo = {
  engine: string;
  resumeFormat: string;
  version?: string;
};

export type AcquisitionEngineRuntimeState = "stopped" | "starting" | "running" | "failed";

export type AcquisitionEngineStateInfo = {
  state: AcquisitionEngineRuntimeState;
  /** Whether the engine binary/implementation is present and usable (remains true while lazily stopped). */
  available: boolean;
  pid: number | null;
  lastError?: string | null;
};

export type AcquisitionEngineFile = {
  index: number;
  /** Forward-slash relative path under the job's `dir` (e.g. `季卷/第1话.txt` or `movie.bin`). */
  path: string;
  length: number;
  /** Optional per-file downloaded bytes when reported by the engine. */
  downloadedBytes?: number;
};

export type AcquisitionEngineStatus = {
  jobs: Array<{ jobId: string; infoHash: string; state: string }>;
  pid?: number | null;
};

export type AcquisitionPeerConnKind = "tcp" | "utp" | "socks" | "unknown";

export type AcquisitionPeerDetail = {
  address: string;
  state: string;
  downloadedBytes: number;
  uploadedBytes: number;
  downloadSpeed?: number;
  uploadSpeed?: number;
  client?: string;
  connKind: AcquisitionPeerConnKind;
  errors?: number;
  checkedPieces?: number;
};

export type AcquisitionPeerCounts = {
  live: number;
  seeders: number;
  connecting: number;
  queued: number;
  dead: number;
  seen: number;
};

export type AcquisitionJobDiagnostics = {
  peers: AcquisitionPeerDetail[];
  peerCounts: AcquisitionPeerCounts;
  /** Redacted tracker URLs (no query strings, passkeys, or userinfo). */
  trackers: string[];
  dht: AcquisitionDhtStats;
  version: string | null;
  pid: number | null;
  fileProgress: Record<number, number>;
};

export type AcquisitionDhtStats = {
  enabled: boolean;
  nodes: number;
  liveNodes?: number;
  port?: number | null;
};

export type AcquisitionRateLimits = {
  downKbps: number;
  upKbps: number;
};

export type AcquisitionAddRequest = {
  jobId: string;
  magnet?: string;
  torrentPath?: string;
  dir: string;
  stateDir: string;
  selected?: number[] | null;
};

export type AcquisitionSeedRequest = {
  jobId: string;
  torrentPath: string;
  dir: string;
  stateDir: string;
  ratio: number;
};

export type AcquisitionEngineEvent =
  | {
      name: "acq.metadata";
      payload: {
        jobId: string;
        infoHash: string;
        name: string;
        totalLength: number;
        pieceLength?: number;
        files: AcquisitionEngineFile[];
      };
    }
  | {
      name: "acq.progress";
      payload: {
        jobId: string;
        downloaded: number;
        uploaded: number;
        downloadSpeed: number;
        uploadSpeed: number;
        peers: number;
        /** Optional per-file downloaded bytes (`index -> bytes`) for file-level progress UI. */
        fileProgress?: Record<number, number>;
      };
    }
  | { name: "acq.verifying"; payload: { jobId: string } }
  | {
      name: "acq.verified";
      payload: {
        jobId: string;
        files: AcquisitionEngineFile[];
        downloaded: number;
        uploaded: number;
      };
    }
  | { name: "acq.fileDone"; payload: { jobId: string; index: number; path: string; length: number } }
  | { name: "acq.pieceFailed"; payload: { jobId: string; piece?: number; count?: number } }
  | { name: "acq.error"; payload: { jobId: string; code: string; message: string } }
  | { name: "acq.seedStopped"; payload: { jobId: string; reason: string; uploaded: number; ratio?: number } }
  | { name: "acq.engineError"; payload: { message: string; code?: string } };

export type RqbitEngineOptions = {
  publicTrackers?: () => string[];
  /** Absolute path to bundled `rqbit.exe`, or `null` when the binary is unavailable. */
  executablePath: string | null;
  /** Root directory for engine working/staging data. */
  stagingRoot: string;
  /** Initial network and runtime configuration. */
  network?: AcquisitionEngineConfig;
  /** Idle unload delay in milliseconds when 0 active/seeding jobs remain (0 disables idle unload). */
  idleUnloadMs?: number;
  /** Polling interval in milliseconds for torrent stats while jobs are active. */
  pollMs?: number;
  /** Timeout in milliseconds for resolving magnet metadata before failing with `METADATA_TIMEOUT` (default: 90_000). */
  metadataTimeoutMs?: number;
  /** Transport-layer 0-Byte offline privacy lock; blocks spawning `rqbit` and opening BitTorrent sockets when enabled. */
  offlineLock?: { isEnabled(): boolean; assertNetworkAllowed(channel?: string): void };
};

export interface AcquisitionEngine {
  readonly id: string;
  readonly resumeFormat: string;
  isAvailable(): boolean;
  state(): AcquisitionEngineStateInfo;
  configure(config: AcquisitionEngineConfig): Promise<void>;
  info(): Promise<AcquisitionEngineInfo>;
  status(): Promise<AcquisitionEngineStatus>;
  setLimits(limits: AcquisitionRateLimits): Promise<void>;
  /** Fetch only torrent metadata. Never starts a payload transfer or registers a job. */
  resolveMetadata?(magnet: string, signal: AbortSignal): Promise<Buffer>;
  add(request: AcquisitionAddRequest): Promise<{ infoHash: string }>;
  select(request: { jobId: string; indexes: number[] }): Promise<void>;
  seed(request: AcquisitionSeedRequest): Promise<void>;
  remove(request: { jobId: string; deleteFiles?: boolean }): Promise<void>;
  /** Optional in-engine pause/resume hooks for queue management. */
  pause?(jobId: string): Promise<void>;
  resume?(jobId: string): Promise<void>;
  /** Optional diagnostics hooks for peer and DHT inspection. */
  getPeerDetails?(jobId: string): Promise<AcquisitionPeerDetail[]>;
  getDhtStats?(): Promise<AcquisitionDhtStats>;
  getJobDiagnostics?(jobId: string): Promise<AcquisitionJobDiagnostics>;
  onEvent(listener: (event: AcquisitionEngineEvent) => void): () => void;
  onState(listener: (info: AcquisitionEngineStateInfo) => void): () => void;
  shutdown(): Promise<void>;
}
