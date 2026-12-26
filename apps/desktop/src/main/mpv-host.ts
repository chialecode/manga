import { app, ipcMain, sharedTexture, type IpcMainInvokeEvent, type WebContents } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { parseMediaUrl, type MediaHandleTable } from "@manga/app-core/light";
import type Mpv from "electron-libmpv";
import type { MpvCommand, MpvFallbackReason, MpvResult, MpvState, MpvTrack } from "../mpv-ipc.ts";
import { MpvDiagnosticsTracker } from "./mpv-diagnostics.ts";
import { MpvFramePipeline } from "./mpv-frame-pipeline.ts";
import { MpvSeekController, type SeekAction } from "./mpv-seek-controller.ts";

const MPV_VERSION = "0.42.0";
const MAX_PLAYERS_PER_WINDOW = 8;
const MAX_SCREENSHOT_BYTES = 48 * 1024 * 1024;
const SOFTWARE_MAX_WIDTH = 960;
const SOFTWARE_MAX_HEIGHT = 540;
const STATS_INTERVAL_MS = 1000;
const MICROSOFT_BASIC_RENDER_VENDOR = 0x1414;
const PNG_END = Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
const SAFE_SESSION_ID = /^mpv-[0-9a-f-]{36}$/;

type AdapterPreference = { vendorId: number; deviceId: number };
let cachedAdapter: Promise<AdapterPreference | null> | null = null;
function resolvePreferredAdapter(): Promise<AdapterPreference | null> {
  if (!cachedAdapter) {
    cachedAdapter = app.getGPUInfo("basic").then((info) => {
      const devices = Array.isArray((info as { gpuDevice?: unknown })?.gpuDevice)
        ? (info as { gpuDevice: Array<{ active?: unknown; vendorId?: unknown; deviceId?: unknown }> }).gpuDevice
        : [];
      const active = devices.find((d) =>
        d?.active === true &&
        typeof d.vendorId === "number" && Number.isInteger(d.vendorId) && d.vendorId > 0 && d.vendorId !== MICROSOFT_BASIC_RENDER_VENDOR &&
        typeof d.deviceId === "number" && Number.isInteger(d.deviceId) && d.deviceId > 0);
      if (!active) {
        cachedAdapter = null;
        return null;
      }
      return { vendorId: active.vendorId as number, deviceId: active.deviceId as number };
    }).catch(() => {
      cachedAdapter = null;
      return null;
    });
  }
  return cachedAdapter;
}

/** Materialize a per-userData runtime mpv config so gpu-shader-cache-dir takes effect before mpv_render_context_create(). */
function buildRuntimeConfigPath(baseConfigPath: string): string {
  try {
    const userData = app.getPath("userData");
    const shaderCacheDir = path.join(userData, "mpv-shader-cache");
    const runtimeConfigPath = path.join(userData, "mpv-runtime.conf");
    mkdirSync(shaderCacheDir, { recursive: true });
    const base = readFileSync(baseConfigPath, "utf8").trimEnd();
    const escapedCacheDir = shaderCacheDir.replace(/\\/g, "/");
    writeFileSync(runtimeConfigPath, `${base}\ngpu-shader-cache-dir=${escapedCacheDir}\n`, "utf8");
    return runtimeConfigPath;
  } catch {
    return baseConfigPath;
  }
}
const numberIn = (n: unknown, min: number, max: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
const text = (value: unknown) => typeof value === "string" ? value.slice(0, 2048) : null;
const parseSeconds = (raw: unknown): number => {
  const num = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(num) ? Math.max(0, num) : Number.NaN;
};

const runtime = () => {
  const root = path.resolve(app.getAppPath(), "../..");
  const home = app.isPackaged ? path.join(process.resourcesPath, "mpv") : path.join(root, "dist/tools/mpv", MPV_VERSION);
  return {
    libmpvPath: path.join(home, "libmpv-2.dll"),
    configPath: app.isPackaged ? path.join(home, "mpv.conf") : path.join(root, "scripts/tools/mpv.conf"),
    fonts: app.isPackaged ? path.join(process.resourcesPath, "subtitle-font") : path.join(root, "dist/tools/subtitle-font"),
  };
};

type Access = { handles: MediaHandleTable; moduleId: "manga.video" | "manga.light"; resourceId?: string };

export function resolveMpvFile(access: Access, raw: unknown, wanted: "video" | "subtitle", source?: { resourceId?: string; revisionId?: string }) {
  const handle = typeof raw === "string" ? parseMediaUrl(raw) : null;
  if (!handle) return null;
  const record = access.handles.resolve(handle);
  if (!record || record.source.kind !== "file" || record.binding.moduleId !== access.moduleId) return null;
  const { binding, source: file } = record;
  if (!binding.resourceId || !binding.revisionId || (access.resourceId && binding.resourceId !== access.resourceId)) return null;
  if (source && (source.resourceId !== binding.resourceId || source.revisionId !== binding.revisionId)) return null;
  const mime = file.mediaType.split(";", 1)[0];
  if (wanted === "video" ? !mime?.startsWith("video/") && mime !== "application/octet-stream"
    : mime !== "text/x-ssa") return null;
  return path.isAbsolute(file.path) ? { handle, path: file.path, binding } : null;
}

class Player {
  private readonly mpv: Mpv;
  private readonly frames: MpvFramePipeline;
  private readonly seeks = new MpvSeekController();
  private readonly diagnostics = new MpvDiagnosticsTracker();
  private closed = false;
  private textureReferences = 0;
  private awaitingFallback = false;
  private software = false;
  private backend = "unknown";
  private crossAdapterBridge = false;
  private adapterDescription = "";
  private initialFallbackReason: MpvFallbackReason = "none";
  private ready = false;
  private seekTimer: NodeJS.Timeout | null = null;
  private lastWidth = 1280;
  private lastHeight = 720;
  private capturedAt = 0;
  private lastFrameStats = 0;
  private readonly sidecars = new Map<string, Promise<number | null>>();
  private readonly recheck: NodeJS.Timeout;
  private readonly sender: WebContents;
  private readonly id: string;
  private readonly access: Access;
  private readonly file: NonNullable<ReturnType<typeof resolveMpvFile>>;
  private readonly quiet: boolean;

  constructor(sender: WebContents, id: string, access: Access, file: NonNullable<ReturnType<typeof resolveMpvFile>>, initial: { rate: number; volume: number; muted: boolean }, quiet: boolean, preferredAdapter: AdapterPreference | null) {
    this.sender = sender;
    this.id = id;
    this.access = access;
    this.file = file;
    this.quiet = quiet;
    this.frames = new MpvFramePipeline({
      onFallback: () => this.scheduleSoftwareFallback(),
    });
    const paths = runtime();
    if (!existsSync(paths.libmpvPath) || !existsSync(paths.configPath)) throw new Error("libmpv runtime is missing. Run node scripts/tools/fetch-mpv.mjs.");
    const configPath = buildRuntimeConfigPath(paths.configPath);
    const Native = createRequire(path.join(app.getAppPath(), "package.json"))("electron-libmpv") as typeof Mpv;
    this.mpv = new Native({ ...paths, configPath, appName: "MANGA", onFrame: (frame) => this.frame(frame), onEvent: (event) => this.event(event) });
    try {
      const startup = this.mpv.initialize({
        width: 1280,
        height: 720,
        preferGpu: Boolean(sharedTexture),
        ...(preferredAdapter ? { preferredAdapterVendorId: preferredAdapter.vendorId, preferredAdapterDeviceId: preferredAdapter.deviceId } : {}),
      });
      if (!startup.ok) throw new Error("libmpv could not initialize video output");
      this.software = !startup.sharedTexture;
      this.backend = startup.backend ?? (this.software ? "software" : "unknown");
      this.crossAdapterBridge = startup.crossAdapterBridge === true;
      this.adapterDescription = typeof startup.adapterDescription === "string" ? startup.adapterDescription : "";
      if (this.software) {
        this.initialFallbackReason = "init_no_shared_texture";
        this.applyResize(SOFTWARE_MAX_WIDTH, SOFTWARE_MAX_HEIGHT);
      }
      this.mpv.property("pause", true);
      this.mpv.property("volume", initial.volume * 100);
      this.mpv.property("mute", this.quiet || initial.muted);
      this.mpv.property("speed", initial.rate);
      this.mpv.property("sub-fonts-dir", paths.fonts);
      for (const name of ["time-pos", "demuxer-cache-time"] as const) this.mpv.observeProperty(name, "double");
      for (const name of ["pause", "seeking", "eof-reached"] as const) this.mpv.observeProperty(name, "flag");
      this.mpv.observeProperty("track-list", "node");
      if (this.mpv.command("loadfile", file.path, "replace") < 0) throw new Error("libmpv could not open the video");
    } catch (error) {
      this.closed = true;
      this.frames.close();
      this.mpv.destroy();
      throw error;
    }
    this.recheck = setInterval(() => { if (!this.authorized()) this.close(); }, 1000);
    this.recheck.unref();
  }

  private authorized() { return this.access.handles.isActive(this.file.handle); }

  private send(state: MpvState) {
    if (!this.closed && !this.sender.isDestroyed()) this.sender.send("manga:mpv-state", this.id, state);
  }

  private nativeTracks(raw: unknown) {
    return Array.isArray(raw) ? raw.filter((v): v is Record<string, unknown> => !!v && typeof v === "object" && Number.isSafeInteger(v.id)) : [];
  }

  private clearSeekTimer() {
    if (this.seekTimer) { clearTimeout(this.seekTimer); this.seekTimer = null; }
  }

  private armSeekTimer(delayMs: number) {
    this.clearSeekTimer();
    this.seekTimer = setTimeout(() => {
      this.seekTimer = null;
      if (!this.closed) this.applySeekAction(this.seeks.onTimeout());
    }, delayMs);
    this.seekTimer.unref();
  }

  private emitTelemetry() {
    if (this.closed) return;
    const decDrop = Number(this.mpv.getRawProperty("decoder-frame-drop-count")) || 0;
    const voDrop = Number(this.mpv.getRawProperty("frame-drop-count")) || 0;
    const fallbackReason = this.frames.activeFallbackReason !== "none" ? this.frames.activeFallbackReason : this.initialFallbackReason;
    this.send({ kind: "frames", dropped: this.frames.droppedCount + decDrop + voDrop });
    this.send({
      kind: "telemetry",
      telemetry: this.diagnostics.snapshot({
        backend: this.software ? "software" : this.backend,
        sharedTexture: !this.software,
        crossAdapterBridge: this.crossAdapterBridge,
        fallbackReason,
        adapter: this.adapterDescription,
        hwdec: this.mpv.getRawProperty("hwdec-current"),
        cacheSec: this.mpv.getRawProperty("demuxer-cache-duration"),
        avsyncSec: this.mpv.getRawProperty("avsync"),
        voDrop,
        decDrop,
        voDelay: this.mpv.getRawProperty("vo-delayed-frame-count"),
        pipelineDrop: this.frames.droppedCount,
        sendErrors: this.frames.sendErrorCount,
        audioCodec: this.mpv.getRawProperty("audio-codec-name"),
        ao: this.mpv.getRawProperty("current-ao"),
      }),
    });
  }

  private applySeekAction(action: SeekAction) {
    if (this.closed) return;
    switch (action.action) {
      case "issue":
        this.diagnostics.resetTiming();
        this.armSeekTimer(action.timeoutMs);
        if (this.mpv.command("seek", action.value, "absolute+exact") < 0) {
          this.applySeekAction(this.seeks.onCommandFailed());
        }
        break;
      case "settle": {
        this.clearSeekTimer();
        const seconds = parseSeconds(this.mpv.getRawProperty("time-pos/full"));
        if (Number.isFinite(seconds)) this.send({ kind: "restart", seconds, seekSeq: action.seq });
        this.send({ kind: "seeking", value: false, seekSeq: action.seq });
        break;
      }
      case "queued":
      case "none":
        break;
    }
  }

  private applyResize(width: number, height: number) {
    const scale = this.software ? Math.min(1, SOFTWARE_MAX_WIDTH / width, SOFTWARE_MAX_HEIGHT / height) : 1;
    const targetW = Math.round(width * scale);
    const targetH = Math.round(height * scale);
    if (targetW === this.lastWidth && targetH === this.lastHeight) return;
    this.lastWidth = targetW;
    this.lastHeight = targetH;
    this.mpv.resize(targetW, targetH);
  }

  private scheduleSoftwareFallback() {
    if (this.closed) return;
    this.awaitingFallback = true;
    this.maybeRunSoftwareFallback();
  }

  private maybeRunSoftwareFallback() {
    if (!this.awaitingFallback || this.closed || this.textureReferences > 0) return;
    this.awaitingFallback = false;
    setImmediate(() => this.activateSoftwareFallback());
  }

  private activateSoftwareFallback() {
    if (this.closed) return;
    this.diagnostics.resetTiming();
    this.software = this.mpv.enableSoftwareFallback();
    this.frames.finishFallback();
    if (this.software) {
      this.backend = "software";
      this.lastFrameStats = performance.now();
      this.applyResize(SOFTWARE_MAX_WIDTH, SOFTWARE_MAX_HEIGHT);
      this.emitTelemetry();
    } else {
      this.send({ kind: "error", message: "libmpv could not transfer video frames" });
    }
  }

  private event(event: Mpv.MpvEvent) {
    if (this.closed) return;
    if (!this.authorized()) { this.close(); return; }
    if (event.type === "file-loaded") {
      this.ready = true;
      this.send({ kind: "loaded", duration: Number(this.mpv.getRawProperty("duration/full")) || 0, width: Number(this.mpv.getRawProperty("width")) || 0, height: Number(this.mpv.getRawProperty("height")) || 0 });
    }
    if (event.type === "playback-restart") {
      this.diagnostics.resetTiming();
      if (this.seeks.isSeeking) {
        this.applySeekAction(this.seeks.onPlaybackRestart());
        return;
      }
      const seconds = parseSeconds(this.mpv.getRawProperty("time-pos/full"));
      if (Number.isFinite(seconds)) this.send({ kind: "restart", seconds, seekSeq: this.seeks.currentSeq });
    }
    if (event.type === "end-file" && event.reason === "error") this.send({ kind: "error", message: "libmpv could not decode this video" });
    if (event.type !== "property-change") return;
    const value: unknown = event.value;
    switch (event.name) {
      case "pause": case "eof-reached":
        if (typeof value === "boolean") {
          if (value) this.diagnostics.resetTiming();
          this.send({ kind: event.name === "pause" ? "paused" : "ended", value });
        }
        break;
      case "seeking": {
        if (typeof value !== "boolean") break;
        const result = this.seeks.onSeeking(value);
        if (result.timer) this.armSeekTimer(result.timer.timeoutMs);
        if (result.forward) this.send({ kind: "seeking", value, seekSeq: result.seq });
        break;
      }
      case "time-pos":
        if (this.seeks.shouldForwardTime() && typeof value === "number" && Number.isFinite(value)) {
          this.send({ kind: "time", seconds: Math.max(0, value), seekSeq: this.seeks.currentSeq });
        }
        break;
      case "demuxer-cache-time":
        if (typeof value === "number" && Number.isFinite(value)) this.send({ kind: "buffer", seconds: Math.max(0, value) });
        break;
      case "track-list": {
        const tracks: MpvTrack[] = this.nativeTracks(value).slice(0, 256).flatMap((t) => t.type === "audio" || t.type === "sub" ? [{
          id: Number(t.id), type: t.type, streamIndex: t.external !== true && Number.isSafeInteger(t["ff-index"]) ? Number(t["ff-index"]) : null,
          codec: text(t.codec) ?? "", language: text(t.lang), title: text(t.title), external: t.external === true, default: t.default === true, selected: t.selected === true,
        }] : []);
        this.send({ kind: "tracks", tracks });
        break;
      }
    }
  }

  private frame(frame: Mpv.MpvFrame) {
    const release = () => this.mpv.releaseFrame(frame.slotId, frame.generation);
    if (this.closed || this.sender.isDestroyed()) { release(); return; }
    if (!this.authorized()) { release(); this.close(); return; }
    const now = performance.now();
    this.diagnostics.recordFrame(now, frame.width, frame.height);
    if (now - this.lastFrameStats >= STATS_INTERVAL_MS) {
      this.lastFrameStats = now;
      this.emitTelemetry();
    }
    if (this.frames.isSwitching) { release(); return; }
    const raw = this.seeks.shouldAttachFrameTime() ? this.mpv.getRawProperty("time-pos/full") : null;
    const parsed = parseSeconds(raw);
    const seconds = Number.isFinite(parsed) ? parsed : null;
    if (frame.kind === "software" && frame.buffer && frame.stride) {
      const row = frame.width * 4;
      if (frame.width <= 0 || frame.height <= 0 || frame.stride < row || frame.buffer.length < (frame.height - 1) * frame.stride + row) {
        release();
        return;
      }
      if (!this.software) {
        this.software = true;
        this.backend = "software";
        this.diagnostics.resetTiming();
        this.lastFrameStats = now;
        this.emitTelemetry();
        setImmediate(() => { if (!this.closed) this.applyResize(SOFTWARE_MAX_WIDTH, SOFTWARE_MAX_HEIGHT); });
      }
      const rgba = Buffer.allocUnsafe(row * frame.height);
      if (frame.stride === row) frame.buffer.copy(rgba, 0, 0, row * frame.height);
      else for (let y = 0; y < frame.height; y++) frame.buffer.copy(rgba, y * row, y * frame.stride, y * frame.stride + row);
      release();
      this.frames.offer({ kind: "software", send: () => this.sender.send("manga:mpv-frame", this.id, seconds, frame.width, frame.height, rgba), drop: () => undefined });
      return;
    }
    if (frame.kind !== "sharedTexture" || !frame.handle || !sharedTexture) { release(); return; }
    // The addon closes the native handle when onFrame returns. Retain the imported texture, never the handle.
    let imported: Electron.SharedTextureImported;
    let sent = false;
    try {
      imported = sharedTexture.importSharedTexture({
        textureInfo: { handle: frame.handle, pixelFormat: frame.pixelFormat, codedSize: { width: frame.width, height: frame.height } },
        allReferencesReleased: () => {
          release();
          this.textureReferences -= 1;
          if (this.closed) { this.destroyWhenReleased(); return; }
          if (sent) this.onFrameDone("sharedTexture");
          this.maybeRunSoftwareFallback();
        },
      });
      this.textureReferences += 1;
    } catch {
      release();
      this.frames.recordGpuError("import_failed");
      return;
    }
    this.frames.offer({
      kind: "sharedTexture",
      send: () => {
        sent = true;
        void sharedTexture.sendSharedTexture({ frame: this.sender.mainFrame, importedSharedTexture: imported }, this.id, seconds)
          .then(
            () => { this.frames.recordGpuSuccess(); },
            () => { this.frames.recordGpuError("send_failed"); },
          )
          .finally(() => imported.release());
      },
      drop: () => imported.release(),
    });
  }

  private onFrameDone(kind: "sharedTexture" | "software") {
    if (this.closed) return;
    if (!this.authorized() || this.sender.isDestroyed()) { this.close(); return; }
    this.frames.complete(kind);
  }

  private track(kind: "audio" | "subtitle" | "secondary", value: number | null) {
    const type = kind === "audio" ? "audio" : "sub";
    if (value !== null && (!Number.isSafeInteger(value) || !this.nativeTracks(this.mpv.getRawProperty("track-list", "node")).some((t) => t.id === value && t.type === type))) return;
    this.mpv.property(kind === "audio" ? "aid" : kind === "subtitle" ? "sid" : "secondary-sid", value ?? (kind === "audio" ? "auto" : "no"));
  }

  private async sidecar(url: unknown): Promise<number | null> {
    const subtitle = resolveMpvFile(this.access, url, "subtitle", this.file.binding);
    if (!subtitle || !this.ready) return null;
    const existing = this.sidecars.get(subtitle.path);
    if (existing) return existing;
    if (this.sidecars.size >= 24) return null;
    const loading = this.loadSidecar(subtitle.path);
    this.sidecars.set(subtitle.path, loading);
    const id = await loading;
    if (id === null) this.sidecars.delete(subtitle.path);
    return id;
  }

  private async loadSidecar(file: string): Promise<number | null> {
    if (this.mpv.command("sub-add", file, "auto") < 0) return null;
    for (let retry = 0; retry < 40 && !this.closed; retry++) {
      const found = this.nativeTracks(this.mpv.getRawProperty("track-list", "node")).find((item) => item.type === "sub" && item.external === true && path.normalize(String(item["external-filename"] ?? "")).toLowerCase() === path.normalize(file).toLowerCase());
      if (found) return Number(found.id);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  }

  private async picture(subtitles: boolean): Promise<MpvResult> {
    if (!this.ready || Date.now() - this.capturedAt < 500) return null;
    this.capturedAt = Date.now();
    const folder = await mkdtemp(path.join(os.tmpdir(), "manga-mpv-shot-"));
    const file = path.join(folder, "frame.png");
    try {
      if (this.closed || !this.authorized()) return null;
      if (this.mpv.command("screenshot-to-file", file, subtitles ? "subtitles" : "video") < 0) return null;
      for (let retry = 0; retry < 40 && !this.closed; retry++) {
        const png = await open(file, "r").catch(() => null);
        if (png) {
          try {
            const { size } = await png.stat();
            if (size > MAX_SCREENSHOT_BYTES) return null;
            if (size > PNG_END.length) {
              const end = Buffer.alloc(PNG_END.length);
              await png.read(end, 0, end.length, size - end.length);
              if (end.equals(PNG_END)) {
                const bytes = await png.readFile();
                if (this.closed || !this.authorized()) return null;
                return { png: bytes, subtitleText: text(this.mpv.getRawProperty("sub-text")) ?? "", secondaryText: text(this.mpv.getRawProperty("secondary-sub-text")) ?? "" };
              }
            }
          } finally { await png.close(); }
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return null;
    } finally { await rm(folder, { force: true, recursive: true, maxRetries: 3, retryDelay: 50 }); }
  }

  async control(command: MpvCommand): Promise<MpvResult> {
    if (this.closed || !command || typeof command !== "object") return null;
    if (command.kind === "close") { this.close(); return null; }
    if (!this.authorized()) { this.close(); return null; }
    switch (command.kind) {
      case "pause": if (typeof command.value === "boolean") this.mpv.property("pause", command.value); break;
      case "mute": if (typeof command.value === "boolean") this.mpv.property("mute", this.quiet || command.value); break;
      case "seek": if (numberIn(command.value, 0, 7 * 86400)) this.applySeekAction(this.seeks.request(command.value, command.seq)); break;
      case "rate": if (numberIn(command.value, 0.1, 16)) this.mpv.property("speed", command.value); break;
      case "volume": if (numberIn(command.value, 0, 1)) this.mpv.property("volume", command.value * 100); break;
      case "audio": case "subtitle": case "secondary": this.track(command.kind, command.value); break;
      case "sidecar": return this.sidecar(command.url);
      case "picture": if (typeof command.subtitles === "boolean") return this.picture(command.subtitles); break;
      case "frameReceived": this.onFrameDone("software"); break;
      case "resize":
        if (numberIn(command.width, 16, 3840) && numberIn(command.height, 16, 2160)) this.applyResize(command.width, command.height);
        break;
      case "style": {
        if (!numberIn(command.sizePct, 1, 20) || !numberIn(command.liftPct, 0, 45)) break;
        this.mpv.property("sub-font", command.font === "serif" ? "SimSun" : command.font === "kai" ? "KaiTi" : "Noto Sans SC");
        this.mpv.property("sub-font-size", command.sizePct * 7.2);
        this.mpv.property("sub-border-size", command.outline === true ? 3 : 0);
        const override = command.standard === true ? "force" : "no";
        this.mpv.property("sub-ass-override", override);
        this.mpv.property("secondary-sub-ass-override", override);
        this.mpv.property("sub-use-margins", command.inside !== true);
        this.mpv.property("sub-pos", 100 - command.liftPct);
        break;
      }
    }
    return null;
  }

  isClosed() { return this.closed; }

  private destroyWhenReleased() {
    if (!this.textureReferences) setImmediate(() => this.mpv.destroy());
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.awaitingFallback = false;
    clearInterval(this.recheck);
    this.clearSeekTimer();
    this.seeks.reset();
    this.frames.close();
    this.mpv.command("stop");
    this.destroyWhenReleased();
  }
}

export function registerMpvHost(options: { access: (event: IpcMainInvokeEvent) => Access | null; quiet: boolean }) {
  const windows = new Map<WebContents, Map<string, Player>>();
  const pendingOpens = new Map<WebContents, Map<string, { cancelled: boolean }>>();
  const closeWindow = (sender: WebContents) => {
    const pending = pendingOpens.get(sender);
    if (pending) for (const entry of pending.values()) entry.cancelled = true;
    pendingOpens.delete(sender);
    const sessions = windows.get(sender);
    if (sessions) for (const player of sessions.values()) player.close();
    windows.delete(sender);
  };
  ipcMain.handle("manga:mpv-open", async (event, id: unknown, url: unknown, initial: { rate?: unknown; volume?: unknown; muted?: unknown }) => {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error("Invalid video frame");
    const access = options.access(event);
    if (!access || typeof id !== "string" || !SAFE_SESSION_ID.test(id) || !initial || !numberIn(initial.rate, 0.1, 16) || !numberIn(initial.volume, 0, 1) || typeof initial.muted !== "boolean") throw new Error("Invalid video request");
    const file = resolveMpvFile(access, url, "video");
    if (!file) throw new Error("The video handle is unavailable");
    const sender = event.sender;
    let senderPending = pendingOpens.get(sender);
    if (!senderPending) {
      senderPending = new Map();
      pendingOpens.set(sender, senderPending);
    }
    if (senderPending.has(id) || windows.get(sender)?.has(id)) throw new Error("Too many video sessions");
    const pending = { cancelled: false };
    senderPending.set(id, pending);
    try {
      const preferredAdapter = await resolvePreferredAdapter();
      if (pending.cancelled || sender.isDestroyed() || event.senderFrame !== sender.mainFrame) return;
      const freshAccess = options.access(event);
      if (!freshAccess || freshAccess.resourceId !== access.resourceId) throw new Error("The video handle is unavailable");
      const freshFile = resolveMpvFile(freshAccess, url, "video");
      if (!freshFile || freshFile.handle !== file.handle || !freshAccess.handles.isActive(freshFile.handle)) throw new Error("The video handle is unavailable");
      let sessions = windows.get(sender);
      if (!sessions) {
        sessions = new Map();
        windows.set(sender, sessions);
        const onNavigation = (_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
          if (isMainFrame && !isInPlace) onClose();
        };
        const onClose = () => {
          sender.removeListener("did-start-navigation", onNavigation);
          sender.removeListener("destroyed", onClose);
          sender.removeListener("render-process-gone", onClose);
          closeWindow(sender);
        };
        sender.on("did-start-navigation", onNavigation);
        sender.once("destroyed", onClose);
        sender.once("render-process-gone", onClose);
      }
      for (const [sessionId, player] of sessions) if (player.isClosed()) sessions.delete(sessionId);
      if (sessions.has(id) || sessions.size >= MAX_PLAYERS_PER_WINDOW) throw new Error("Too many video sessions");
      sessions.set(id, new Player(sender, id, freshAccess, freshFile, { rate: initial.rate, volume: initial.volume, muted: initial.muted }, options.quiet, preferredAdapter));
    } finally {
      if (senderPending.get(id) === pending) senderPending.delete(id);
      if (senderPending.size === 0 && pendingOpens.get(sender) === senderPending) pendingOpens.delete(sender);
    }
  });
  ipcMain.handle("manga:mpv-control", (event, id: string, command: MpvCommand) => {
    if (event.senderFrame !== event.sender.mainFrame || typeof id !== "string") return null;
    if (command?.kind === "close") {
      const pending = pendingOpens.get(event.sender)?.get(id);
      if (pending) pending.cancelled = true;
      const sessions = windows.get(event.sender);
      const player = sessions?.get(id);
      if (player) { sessions?.delete(id); player.close(); }
      return null;
    }
    const player = windows.get(event.sender)?.get(id);
    if (!player) return null;
    if (!options.access(event)) return null;
    return player.control(command);
  });
  return closeWindow;
}
