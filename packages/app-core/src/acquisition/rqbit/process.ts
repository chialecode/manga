import { type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import { locateRqbit } from "../locate-rqbit.ts";
import { RqbitClient, redactRqbitText } from "./client.ts";
import { spawnInWindowsJob, terminateWindowsJobChild } from "../../shared/windows-job.ts";

/**
 * Lazy-spawned lifecycle manager for the bundled `rqbit` binary (`v9.1.0`, Apache-2.0).
 *
 * Security & quiet-runtime guarantees:
 * - Binds the HTTP control API exclusively on `127.0.0.1:0` (ephemeral loopback port).
 * - Protects every HTTP endpoint with a random per-launch Basic Auth credential passed ONLY via
 *   `RQBIT_HTTP_BASIC_AUTH_USERPASS` (never in argv, never logged).
 * - Passes a minimal stripped environment so app API keys/secrets cannot leak to the child.
 * - Spawns with `windowsHide: true` and supports pure offline loopback mode (`--disable-dht --disable-lsd
 *   --disable-upnp-port-forward --ipv4-only --disable-tcp-listen`, or explicit `--listen-ip 127.0.0.1 --listen-port <free>`)
 *   so tests, smoke runs, and benchmarks trigger zero external traffic and zero OS firewall popups.
 */

const PASS_THROUGH_ENV = ["SystemRoot", "windir", "TEMP", "TMP", "TMPDIR", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "LANG"] as const;
const HTTP_LISTEN_RE = /started HTTP API at http:\/\/(127\.0\.0\.1|\[::1\]):(\d+)/i;
const VALID_SOCKS_RE = /^socks5h?:\/\/[^\s"'<>]+$/i;
const MAX_U32 = 0xffff_ffff;

/** Standard public BitTorrent DHT bootstrap routers passed when public DHT is enabled (`dht !== false`). */
export const DEFAULT_DHT_BOOTSTRAP_ADDRS: readonly string[] = [
  "router.bittorrent.com:6881",
  "router.utorrent.com:6881",
  "dht.transmissionbt.com:6881",
  "dht.libtorrent.org:25401",
  "dht.aelitis.com:6881",
];

export type RqbitProcessSettings = {
  /** Override path to the `rqbit.exe` binary (tests or packaged desktop main). */
  binaryPath?: string;
  /** Packaged `resourcesPath` for resolving `resources/rqbit/rqbit.exe`. */
  resourcesPath?: string;
  /** Default output folder passed to `rqbit server start <dir>` (each job overrides with its own `output_folder`). */
  defaultOutputDir: string;
  /** Enable public DHT (default: true). Set false for offline loopback tests. */
  dht?: boolean;
  /** Override DHT bootstrap routers (`--dht-bootstrap-addrs`) when `dht !== false`. */
  dhtBootstrapAddrs?: readonly string[];
  /** Enable LAN Local Service Discovery (default: false). */
  lsd?: boolean;
  /** Enable router UPnP port forwarding (default: false). */
  upnp?: boolean;
  /** Enable experimental uTP listener & transport (default: false). */
  utp?: boolean;
  /** Restrict sockets to IPv4 only (useful for loopback tests). */
  ipv4Only?: boolean;
  /** Disable incoming TCP listener completely (zero firewall prompt for leech-only/loopback runs). */
  disableTcpListen?: boolean;
  /** Interface IP for incoming BitTorrent connections (e.g. `127.0.0.1` in loopback seeding). */
  listenIp?: string;
  /**
   * Port for incoming BitTorrent connections.
   * Note: `rqbit v9.1.0` overrides `0` to `4240` inside `server start` (`crates/rqbit/src/main.rs:714`),
   * so passing `0` here preallocates a real ephemeral port on `listenIp ?? "127.0.0.1"`.
   */
  listenPort?: number;
  /** SOCKS5 proxy URL (`socks5://` or `socks5h://`, optional user:pass@host:port). */
  socksUrl?: string | null;
  /** Path to newline-delimited global fallback trackers file (`--trackers-filename`). */
  trackersFile?: string | null;
  /** Disable all trackers (for tests using `initial_peers` only). */
  disableTrackers?: boolean;
  /** Override tracker poll interval (e.g. `"2s"` in fast loopback tests). */
  trackerRefreshInterval?: string;
  /** Max connected peers per torrent (`--peer-limit`). */
  peerLimit?: number;
  /** Initial global download limit in bytes/sec (`0` or undefined = unlimited). */
  downBps?: number;
  /** Initial global upload limit in bytes/sec (`0` or undefined = unlimited). */
  upBps?: number;
  /** Startup readiness timeout in ms (default: 15_000). */
  readyTimeoutMs?: number;
};

/** Validates a user-supplied SOCKS5 proxy URL (`socks5://` or `socks5h://`). Returns normalized string or throws. */
export function validateSocksUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  if (!VALID_SOCKS_RE.test(trimmed)) {
    throw new Error("invalid SOCKS5 proxy URL: must start with socks5:// or socks5h://");
  }
  if (trimmed.includes("@")) {
    throw new Error("invalid SOCKS5 proxy URL: embedded credentials are not supported");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("invalid SOCKS5 proxy URL");
  }
  if (parsed.username || parsed.password) {
    throw new Error("invalid SOCKS5 proxy URL: embedded credentials are not supported");
  }
  if ((parsed.protocol !== "socks5:" && parsed.protocol !== "socks5h:") || !parsed.hostname || !parsed.port) {
    throw new Error("invalid SOCKS5 proxy URL: host and port are required");
  }
  return trimmed;
}

/** Allocates an ephemeral free TCP port on `host` (works around `rqbit server start` rewriting `--listen-port 0` to `4240`). */
export function reserveFreePort(host = "127.0.0.1"): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, host, () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close((closeErr) => {
        if (closeErr) reject(closeErr);
        else if (!port) reject(new Error("could not reserve a free port"));
        else resolve(port);
      });
    });
  });
}

export type RqbitRunning = {
  pid: number | null;
  port: number;
  listenPort: number | null;
  version: string;
  client: RqbitClient;
};

/** Builds the CLI argument vector for `rqbit server start` (exported for unit verification of offline vs public flags). */
export function buildRqbitArgs(
  settings: RqbitProcessSettings,
  listenPort: number | null,
  disableTcpListen: boolean,
): string[] {
  const args: string[] = [
    "-v", "info",
    "--http-api-listen-addr", "127.0.0.1:0",
    // Disable global OS-level DHT state file so dev/release/test instances never collide on DHT persistence.
    "--disable-dht-persistence",
  ];
  if (settings.dht === false) {
    args.push("--disable-dht");
  } else {
    const bootstrap = settings.dhtBootstrapAddrs ?? DEFAULT_DHT_BOOTSTRAP_ADDRS;
    if (bootstrap.length > 0) args.push("--dht-bootstrap-addrs", bootstrap.join(","));
  }
  if (!settings.lsd) args.push("--disable-lsd");
  if (!settings.upnp) args.push("--disable-upnp-port-forward");
  if (settings.utp) args.push("--experimental-enable-utp-listen");
  if (settings.ipv4Only) args.push("--ipv4-only");
  if (disableTcpListen) args.push("--disable-tcp-listen");
  if (settings.listenIp) args.push("--listen-ip", settings.listenIp);
  if (listenPort !== null) args.push("--listen-port", String(listenPort));
  if (settings.trackersFile && fs.existsSync(settings.trackersFile)) args.push("--trackers-filename", settings.trackersFile);
  if (settings.disableTrackers) args.push("--disable-trackers");
  if (settings.trackerRefreshInterval) args.push("--tracker-refresh-interval", settings.trackerRefreshInterval);
  if (typeof settings.peerLimit === "number" && settings.peerLimit > 0) args.push("--peer-limit", String(Math.floor(settings.peerLimit)));
  if (typeof settings.downBps === "number" && settings.downBps > 0) args.push("--ratelimit-download", String(Math.min(MAX_U32, Math.floor(settings.downBps))));
  if (typeof settings.upBps === "number" && settings.upBps > 0) args.push("--ratelimit-upload", String(Math.min(MAX_U32, Math.floor(settings.upBps))));
  // Keep disk thread count modest so background downloads stay quiet.
  args.push("--max-blocking-threads", "4");
  args.push("server", "start", settings.defaultOutputDir, "--disable-persistence");
  return args;
}

export class RqbitProcess {
  private child: ChildProcess | null = null;
  private running: RqbitRunning | null = null;
  private starting: Promise<RqbitRunning> | null = null;
  private launchGen = 0;
  private stopping = false;
  private outputTail = "";
  private readonly exitListeners = new Set<(info: { code: number | null; signal: string | null; planned: boolean; tail: string }) => void>();
  private readonly logListeners = new Set<(line: string) => void>();

  onExit(listener: (info: { code: number | null; signal: string | null; planned: boolean; tail: string }) => void): () => void {
    this.exitListeners.add(listener);
    return () => { this.exitListeners.delete(listener); };
  }

  onLog(listener: (line: string) => void): () => void {
    this.logListeners.add(listener);
    return () => { this.logListeners.delete(listener); };
  }

  get current(): RqbitRunning | null { return this.running; }
  get isRunning(): boolean { return this.running !== null; }
  get stderrTail(): string { return this.outputTail; }

  private isCancelled(gen: number): boolean {
    return this.stopping || this.launchGen !== gen;
  }

  async start(settings: RqbitProcessSettings): Promise<RqbitRunning> {
    if (this.running) return this.running;
    if (this.starting) return this.starting;
    const gen = ++this.launchGen;
    this.stopping = false;
    const pending = this.launch(settings, gen).finally(() => {
      if (this.starting === pending) this.starting = null;
    });
    this.starting = pending;
    return pending;
  }

  private async launch(settings: RqbitProcessSettings, gen: number): Promise<RqbitRunning> {
    const binary = locateRqbit({ binaryPath: settings.binaryPath, resourcesPath: settings.resourcesPath });
    if (!binary) {
      throw Object.assign(new Error("rqbit binary not found (expected resources/rqbit/rqbit.exe or dist/tools/rqbit/rqbit.exe)"), { code: "ENGINE_UNAVAILABLE" });
    }
    const socksUrl = validateSocksUrl(settings.socksUrl);
    fs.mkdirSync(settings.defaultOutputDir, { recursive: true });

    // Resolve BT listen port safely before spawning (`rqbit server start` rewrites 0 -> 4240).
    let listenPort: number | null = null;
    const disableTcpListen = Boolean(settings.disableTcpListen || (socksUrl && settings.listenPort === undefined));
    if (!disableTcpListen) {
      if (settings.listenPort === 0) {
        listenPort = await reserveFreePort(settings.listenIp === "::" ? "127.0.0.1" : (settings.listenIp ?? "127.0.0.1"));
        if (this.isCancelled(gen)) {
          throw Object.assign(new Error("rqbit start aborted by stop()"), { code: "ENGINE_STOPPED" });
        }
      } else if (typeof settings.listenPort === "number" && settings.listenPort > 0 && settings.listenPort <= 65535) {
        listenPort = Math.floor(settings.listenPort);
      }
    }

    const args = buildRqbitArgs(settings, listenPort, disableTcpListen);

    const user = "manga";
    const password = randomBytes(18).toString("hex");
    const env: Record<string, string> = {};
    for (const key of PASS_THROUGH_ENV) {
      if (process.env[key]) env[key] = process.env[key]!;
    }
    env.RQBIT_HTTP_BASIC_AUTH_USERPASS = `${user}:${password}`;
    if (socksUrl) env.RQBIT_SOCKS_PROXY_URL = socksUrl;
    env.NO_COLOR = "1";

    if (this.isCancelled(gen)) {
      throw Object.assign(new Error("rqbit start aborted by stop()"), { code: "ENGINE_STOPPED" });
    }
    this.outputTail = "";
    const child = spawnInWindowsJob(binary, args, {
      cwd: settings.defaultOutputDir,
      env,
      windowsJob: true,
    });
    this.child = child;

    const readyTimeoutMs = settings.readyTimeoutMs ?? 15_000;
    const port = await new Promise<number>((resolve, reject) => {
      let settled = false;
      let lineBuf = "";
      const finish = (err: Error | null, foundPort?: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(foundPort!);
      };
      const timer = setTimeout(() => {
        finish(new Error(`rqbit did not start HTTP API within ${readyTimeoutMs}ms: ${this.outputTail.slice(-300)}`));
      }, readyTimeoutMs);
      timer.unref?.();

      const onData = (chunk: Buffer) => {
        const text = redactRqbitText(chunk.toString("utf8"));
        this.outputTail = (this.outputTail + text).slice(-4096);
        lineBuf = (lineBuf + text).slice(-8192);
        if (this.logListeners.size > 0) {
          for (const rawLine of text.split(/\r?\n/)) {
            const trimmed = rawLine.trim();
            if (!trimmed) continue;
            for (const listener of this.logListeners) {
              try { listener(trimmed); } catch { /* isolate listener failure */ }
            }
          }
        }
        const match = HTTP_LISTEN_RE.exec(lineBuf);
        if (match) {
          const parsed = Number(match[2]);
          if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) finish(null, parsed);
        }
      };

      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.once("error", (error) => finish(error));
      child.once("exit", (code, signal) => {
        if (this.isCancelled(gen)) {
          finish(Object.assign(new Error("rqbit start aborted by stop()"), { code: "ENGINE_STOPPED" }));
          return;
        }
        finish(new Error(`rqbit exited before ready (${signal ?? `code ${code}`}): ${this.outputTail.slice(-300)}`));
      });
    }).catch(async (error) => {
      await this.terminateChild(child);
      if (this.child === child) this.child = null;
      throw error;
    });

    if (this.isCancelled(gen)) {
      await this.terminateChild(child);
      if (this.child === child) this.child = null;
      throw Object.assign(new Error("rqbit start aborted by stop()"), { code: "ENGINE_STOPPED" });
    }

    const client = new RqbitClient({ port, user, password });
    let version = "9.1.0";
    try {
      const rootInfo = await client.ping();
      if (rootInfo.version) version = rootInfo.version;
    } catch (error) {
      await this.terminateChild(child);
      if (this.child === child) this.child = null;
      if (this.isCancelled(gen)) {
        throw Object.assign(new Error("rqbit start aborted by stop()"), { code: "ENGINE_STOPPED" });
      }
      throw error;
    }

    if (this.isCancelled(gen) || child.exitCode !== null || child.signalCode !== null) {
      await this.terminateChild(child);
      if (this.child === child) this.child = null;
      throw Object.assign(new Error("rqbit start aborted by stop()"), { code: "ENGINE_STOPPED" });
    }

    const info: RqbitRunning = { pid: child.pid ?? null, port, listenPort, version, client };
    this.running = info;

    child.once("exit", (code, signal) => {
      const planned = this.stopping || this.launchGen !== gen;
      if (this.child === child) {
        this.child = null;
        this.running = null;
      }
      for (const listener of this.exitListeners) {
        try { listener({ code, signal, planned, tail: this.outputTail }); } catch { /* isolate listener failure */ }
      }
    });

    return info;
  }

  private terminateChild(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        resolve();
      };
      child.once("exit", finish);
      try { terminateWindowsJobChild(child); } catch { finish(); return; }
      const killTimer = setTimeout(() => {
        try { terminateWindowsJobChild(child, "SIGKILL"); } catch { /* already gone */ }
        finish();
      }, 3_000);
      killTimer.unref?.();
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.launchGen += 1;
    this.running = null;
    const childAtStop = this.child;
    if (childAtStop) {
      await this.terminateChild(childAtStop);
      if (this.child === childAtStop) this.child = null;
    }
    const pending = this.starting;
    if (pending) {
      await pending.catch(() => undefined);
    }
    const remaining = this.child;
    if (remaining) {
      await this.terminateChild(remaining);
      if (this.child === remaining) this.child = null;
    }
  }

  /** Immediate synchronous termination for process exit hooks where async waits cannot run. */
  killSync(): void {
    this.stopping = true;
    this.launchGen += 1;
    this.running = null;
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null && child.signalCode === null) {
      try { terminateWindowsJobChild(child, "SIGKILL"); } catch { /* already gone */ }
    }
  }
}
