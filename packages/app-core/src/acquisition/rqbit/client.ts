import http from "node:http";

/**
 * Typed loopback HTTP client for `rqbit v9.1.0` (`ikatson/rqbit`).
 * Uses `node:http` directly against `127.0.0.1` so ambient HTTP_PROXY/HTTPS_PROXY variables can never intercept local control traffic.
 */

/** Default bounded timeout (90 s) for resolving magnet metadata before failing with `METADATA_TIMEOUT`. */
export const DEFAULT_METADATA_TIMEOUT_MS = 90_000;

export type RqbitFileAttributes = {
  symlink?: boolean;
  hidden?: boolean;
  padding?: boolean;
  executable?: boolean;
};

export type RqbitFileDetails = {
  name: string;
  components: string[];
  length: number;
  included: boolean;
  attributes?: RqbitFileAttributes;
};

export type RqbitAggregatePeerStats = {
  queued: number;
  connecting: number;
  live: number;
  live_tcp?: number;
  live_utp?: number;
  live_socks?: number;
  live_seeders?: number;
  seen: number;
  dead: number;
  not_needed: number;
  steals?: number;
};

export type RqbitSpeed = {
  /** MiB/s as reported by rqbit (`Speed::as_bytes = mbps * 1024 * 1024`). */
  mbps: number;
  human_readable: string;
};

export type RqbitDuration = {
  duration: { secs: number; nanos: number } | number;
  human_readable: string;
};

export type RqbitLiveStats = {
  snapshot: {
    downloaded_and_checked_bytes: number;
    fetched_bytes: number;
    uploaded_bytes: number;
    downloaded_and_checked_pieces: number;
    total_piece_download_ms: number;
    peer_stats: RqbitAggregatePeerStats;
  };
  average_piece_download_time?: { secs: number; nanos: number } | null;
  download_speed: RqbitSpeed;
  upload_speed: RqbitSpeed;
  time_remaining?: RqbitDuration | null;
};

export type RqbitTorrentStats = {
  state: "initializing" | "live" | "paused" | "error";
  initializing_paused?: boolean;
  file_progress: number[];
  error: string | null;
  progress_bytes: number;
  uploaded_bytes: number;
  total_bytes: number;
  finished: boolean;
  live: RqbitLiveStats | null;
};

export type RqbitTorrentDetails = {
  id?: number | null;
  info_hash: string;
  name: string | null;
  output_folder: string;
  total_pieces?: number;
  files?: RqbitFileDetails[] | null;
  stats?: RqbitTorrentStats | null;
};

export type RqbitAddResponse = {
  id: number | null;
  details: RqbitTorrentDetails;
  output_folder: string;
  seen_peers: string[] | null;
};

export type RqbitPeerCounters = {
  incoming_connections: number;
  fetched_bytes: number;
  uploaded_bytes: number;
  total_time_connecting_ms: number;
  connection_attempts: number;
  connections: number;
  errors: number;
  fetched_chunks: number;
  downloaded_and_checked_pieces: number;
  total_piece_download_ms: number;
  times_stolen_from_me: number;
  times_i_stole: number;
};

export type RqbitPeerStats = {
  counters: RqbitPeerCounters;
  state: string;
  conn_kind: "Tcp" | "Utp" | "Socks" | null;
  client_name: string | null;
};

export type RqbitPeerStatsSnapshot = {
  peers: Record<string, RqbitPeerStats>;
};

export type RqbitLimitsConfig = {
  upload_bps: number | null;
  download_bps: number | null;
};

export type RqbitAddOptions = {
  listOnly?: boolean;
  overwrite?: boolean;
  outputFolder?: string;
  subFolder?: string;
  onlyFiles?: number[];
  onlyFilesRegex?: string;
  initialPeers?: string[];
  isUrl?: boolean;
  peerConnectTimeoutSec?: number;
  peerReadWriteTimeoutSec?: number;
};

export type RqbitRootInfo = {
  server?: string;
  version?: string;
};

/** Converts rqbit's `Speed.mbps` (actually MiB/s in `librqbit/src/torrent_state/stats.rs`) into integer bytes/s. */
export function rqbitSpeedToBytesPerSec(speed: RqbitSpeed | null | undefined): number {
  const mbps = Number(speed?.mbps);
  if (!Number.isFinite(mbps) || mbps <= 0) return 0;
  return Math.round(mbps * 1024 * 1024);
}

/** Converts rqbit's `time_remaining` (`std::time::Duration` serialized as `{ secs, nanos }`) into integer seconds, or null if unknown. */
export function rqbitEtaSeconds(eta: RqbitDuration | null | undefined): number | null {
  if (!eta) return null;
  if (typeof eta.duration === "number") return Number.isFinite(eta.duration) && eta.duration >= 0 ? Math.round(eta.duration) : null;
  if (eta.duration && typeof eta.duration === "object" && typeof eta.duration.secs === "number") {
    const secs = eta.duration.secs + (Number(eta.duration.nanos) || 0) / 1e9;
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs) : null;
  }
  return null;
}

/** Strips magnet URIs, passkeys, and embedded proxy credentials from diagnostic messages before surfacing them. */
export function redactRqbitText(text: string): string {
  return text
    .replace(/magnet:\?[^\s"'<>]+/gi, "magnet:[redacted]")
    .replace(/([?&](?:passkey|auth|token|key|secret)=)[^&\s"'<>]+/gi, "$1[redacted]")
    .replace(/(socks5h?:\/\/)([^:@\s/]+:[^@\s/]+)@/gi, "$1[redacted]@");
}

export class RqbitHttpError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, message: string, body = "") {
    super(redactRqbitText(message));
    this.name = "RqbitHttpError";
    this.status = status;
    this.body = redactRqbitText(body).slice(0, 500);
  }
}

export class RqbitClient {
  readonly host = "127.0.0.1";
  readonly port: number;
  private readonly authHeader: string;

  constructor(options: { port: number; user: string; password: string }) {
    this.port = options.port;
    this.authHeader = `Basic ${Buffer.from(`${options.user}:${options.password}`, "utf8").toString("base64")}`;
  }

  private request(
    method: "GET" | "POST",
    urlPath: string,
    options: {
      body?: string | Buffer;
      contentType?: string;
      accept?: string;
      timeoutMs?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<{ status: number; buffer: Buffer; contentType: string }> {
    const { body, contentType, accept, timeoutMs = 30_000, signal } = options;
    const payload = typeof body === "string" ? Buffer.from(body, "utf8") : body;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(Object.assign(new Error("request aborted"), { code: "ABORT_ERR" }));
        return;
      }
      const headers: http.OutgoingHttpHeaders = {
        Authorization: this.authHeader,
      };
      if (accept) headers.Accept = accept;
      if (contentType) headers["Content-Type"] = contentType;
      if (payload !== undefined) headers["Content-Length"] = payload.byteLength;

      const req = http.request(
        { host: this.host, port: this.port, method, path: urlPath, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer | string) => chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk));
          res.on("error", (error) => { cleanup(); reject(error); });
          res.on("end", () => {
            cleanup();
            resolve({
              status: res.statusCode ?? 0,
              buffer: Buffer.concat(chunks),
              contentType: String(res.headers["content-type"] ?? ""),
            });
          });
        },
      );

      let timer: NodeJS.Timeout | null = null;
      const onAbort = () => {
        req.destroy(Object.assign(new Error("request aborted"), { code: "ABORT_ERR" }));
      };
      const cleanup = () => {
        if (timer) { clearTimeout(timer); timer = null; }
        signal?.removeEventListener("abort", onAbort);
      };

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          req.destroy(Object.assign(new Error(`rqbit HTTP timeout after ${timeoutMs}ms`), { code: "ETIMEDOUT" }));
        }, timeoutMs);
        timer.unref?.();
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      req.on("error", (error) => { cleanup(); reject(error); });
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  private async requestJson<T>(
    method: "GET" | "POST",
    urlPath: string,
    options: { body?: string | Buffer; contentType?: string; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    const res = await this.request(method, urlPath, { ...options, accept: "application/json" });
    const text = res.buffer.toString("utf8");
    if (res.status < 200 || res.status >= 300) {
      let detail = text.trim();
      try {
        const parsed = JSON.parse(text) as { human_readable?: string; error?: string; message?: string };
        detail = parsed.human_readable ?? parsed.error ?? parsed.message ?? detail;
      } catch { /* plain text error body */ }
      throw new RqbitHttpError(res.status, detail || `rqbit HTTP ${res.status}`, text);
    }
    if (!text.trim()) return {} as T;
    return JSON.parse(text) as T;
  }

  private async requestBytes(
    method: "GET" | "POST",
    urlPath: string,
    options: { body?: string | Buffer; contentType?: string; accept?: string; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<Buffer> {
    const res = await this.request(method, urlPath, options);
    if (res.status < 200 || res.status >= 300) {
      const text = res.buffer.toString("utf8");
      throw new RqbitHttpError(res.status, text.trim() || `rqbit HTTP ${res.status}`, text);
    }
    return res.buffer;
  }

  ping(signal?: AbortSignal): Promise<RqbitRootInfo> {
    return this.requestJson<RqbitRootInfo>("GET", "/", { timeoutMs: 5_000, signal });
  }

  listTorrents(withStats = true, signal?: AbortSignal): Promise<{ torrents: RqbitTorrentDetails[] }> {
    return this.requestJson<{ torrents: RqbitTorrentDetails[] }>("GET", `/torrents?with_stats=${withStats ? "true" : "false"}`, { signal });
  }

  getTorrent(idOrHash: number | string, signal?: AbortSignal): Promise<RqbitTorrentDetails> {
    return this.requestJson<RqbitTorrentDetails>("GET", `/torrents/${encodeURIComponent(String(idOrHash))}`, { signal });
  }

  getStats(idOrHash: number | string, signal?: AbortSignal): Promise<RqbitTorrentStats> {
    return this.requestJson<RqbitTorrentStats>("GET", `/torrents/${encodeURIComponent(String(idOrHash))}/stats/v1`, { signal });
  }

  getPeerStats(idOrHash: number | string, state: "live" | "all" = "live", signal?: AbortSignal): Promise<RqbitPeerStatsSnapshot> {
    return this.requestJson<RqbitPeerStatsSnapshot>("GET", `/torrents/${encodeURIComponent(String(idOrHash))}/peer_stats?state=${state}`, { signal });
  }

  getMetadataBytes(idOrHash: number | string, signal?: AbortSignal): Promise<Buffer> {
    return this.requestBytes("GET", `/torrents/${encodeURIComponent(String(idOrHash))}/metadata`, { accept: "application/x-bittorrent", signal });
  }

  async getDhtStats(signal?: AbortSignal): Promise<Record<string, unknown> | null> {
    try {
      return await this.requestJson<Record<string, unknown>>("GET", "/dht/stats", { timeoutMs: 5_000, signal });
    } catch (error) {
      if (error instanceof RqbitHttpError && (error.status === 404 || error.status === 400 || error.status === 500)) return null;
      throw error;
    }
  }

  resolveMagnet(magnet: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Buffer> {
    return this.requestBytes("POST", "/torrents/resolve_magnet", {
      body: magnet,
      contentType: "text/plain; charset=utf-8",
      accept: "application/x-bittorrent",
      timeoutMs: options.timeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS,
      signal: options.signal,
    });
  }

  addTorrent(
    body: string | Buffer,
    options: RqbitAddOptions = {},
    control: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<RqbitAddResponse> {
    const query = new URLSearchParams();
    if (options.listOnly) query.set("list_only", "true");
    if (options.overwrite) query.set("overwrite", "true");
    if (options.outputFolder) query.set("output_folder", options.outputFolder);
    if (options.subFolder) query.set("sub_folder", options.subFolder);
    if (options.onlyFiles?.length) query.set("only_files", options.onlyFiles.join(","));
    if (options.onlyFilesRegex) query.set("only_files_regex", options.onlyFilesRegex);
    if (options.initialPeers?.length) query.set("initial_peers", options.initialPeers.join(","));
    if (options.isUrl !== undefined) query.set("is_url", options.isUrl ? "true" : "false");
    if (options.peerConnectTimeoutSec !== undefined) query.set("peer_connect_timeout", String(options.peerConnectTimeoutSec));
    if (options.peerReadWriteTimeoutSec !== undefined) query.set("peer_read_write_timeout", String(options.peerReadWriteTimeoutSec));
    const qs = query.toString();
    const isBytes = Buffer.isBuffer(body);
    return this.requestJson<RqbitAddResponse>("POST", `/torrents${qs ? `?${qs}` : ""}`, {
      body,
      contentType: isBytes ? "application/x-bittorrent" : "text/plain; charset=utf-8",
      timeoutMs: control.timeoutMs ?? (options.listOnly ? 600_000 : 120_000),
      signal: control.signal,
    });
  }

  async updateOnlyFiles(idOrHash: number | string, onlyFiles: number[], signal?: AbortSignal): Promise<void> {
    await this.requestJson("POST", `/torrents/${encodeURIComponent(String(idOrHash))}/update_only_files`, {
      body: JSON.stringify({ only_files: onlyFiles }),
      contentType: "application/json",
      signal,
    });
  }

  async pause(idOrHash: number | string, signal?: AbortSignal): Promise<void> {
    await this.requestJson("POST", `/torrents/${encodeURIComponent(String(idOrHash))}/pause`, { signal });
  }

  async start(idOrHash: number | string, signal?: AbortSignal): Promise<void> {
    await this.requestJson("POST", `/torrents/${encodeURIComponent(String(idOrHash))}/start`, { signal });
  }

  async forget(idOrHash: number | string, signal?: AbortSignal): Promise<void> {
    await this.requestJson("POST", `/torrents/${encodeURIComponent(String(idOrHash))}/forget`, { signal });
  }

  async delete(idOrHash: number | string, signal?: AbortSignal): Promise<void> {
    await this.requestJson("POST", `/torrents/${encodeURIComponent(String(idOrHash))}/delete`, { signal });
  }

  async addPeers(idOrHash: number | string, peers: string[], signal?: AbortSignal): Promise<{ added: number }> {
    return this.requestJson<{ added: number }>("POST", `/torrents/${encodeURIComponent(String(idOrHash))}/add_peers`, {
      body: peers.join("\n"),
      contentType: "text/plain; charset=utf-8",
      signal,
    });
  }

  getLimits(signal?: AbortSignal): Promise<RqbitLimitsConfig> {
    return this.requestJson<RqbitLimitsConfig>("GET", "/torrents/limits", { signal });
  }

  async setLimits(limits: RqbitLimitsConfig, signal?: AbortSignal): Promise<void> {
    await this.requestJson("POST", "/torrents/limits", {
      body: JSON.stringify({
        upload_bps: limits.upload_bps && limits.upload_bps > 0 ? Math.floor(limits.upload_bps) : null,
        download_bps: limits.download_bps && limits.download_bps > 0 ? Math.floor(limits.download_bps) : null,
      }),
      contentType: "application/json",
      signal,
    });
  }
}
