import { useLayoutEffect, useRef, useState } from "react";
import type { MpvBridge, MpvCommand, MpvState, MpvTelemetry, MpvTrack } from "../../mpv-ipc.ts";
import { MpvClock } from "./mpv-clock.ts";

type FrameCallback = (now: number, frame: { mediaTime: number }) => void;
type Initial = { rate: number; volume: number; muted: boolean };
const RESIZE_DEBOUNCE_MS = 100;

/** Playback clock and controls shared by the reader, light open and the rough-cut preview. */
export class MpvMedia extends EventTarget {
  paused = true;
  ended = false;
  readyState = 0;
  droppedFrames = 0;
  networkState = 2;
  videoWidth = 0;
  videoHeight = 0;
  error: { code: number; message: string } | null = null;
  tracks: MpvTrack[] = [];
  telemetry: MpvTelemetry | null = null;
  private rate: number;
  private loudness: number;
  private silent: boolean;
  private serial = 0;
  private frameCount = 0;
  private fileLoaded = false;
  private readonly clock: MpvClock;
  private readonly originSeconds: number;
  private readonly definedProps: string[];
  private callbacks = new Map<number, FrameCallback>();

  readonly canvas: HTMLCanvasElement;
  private readonly bridge: MpvBridge;
  readonly id: string;

  constructor(canvas: HTMLCanvasElement, bridge: MpvBridge, id: string, initial: Initial, originSeconds: number) {
    super();
    this.canvas = canvas;
    this.bridge = bridge;
    this.id = id;
    this.originSeconds = originSeconds;
    this.clock = new MpvClock(originSeconds);
    this.rate = initial.rate;
    this.loudness = initial.volume;
    this.silent = initial.muted;
    const descriptors: PropertyDescriptorMap = {
      currentTime: { configurable: true, get: () => this.currentTime, set: (value: number) => { this.currentTime = value; } },
      currentSrc: { configurable: true, get: () => "manga-mpv://media" },
      playbackRate: { configurable: true, get: () => this.playbackRate, set: (value: number) => { this.playbackRate = value; } },
      paused: { configurable: true, get: () => this.paused },
      seeking: { configurable: true, get: () => this.seeking },
      muted: { configurable: true, get: () => this.muted, set: (value: boolean) => { this.muted = value; } },
      ended: { configurable: true, get: () => this.ended },
      duration: { configurable: true, get: () => this.duration },
      readyState: { configurable: true, get: () => this.readyState },
      videoWidth: { configurable: true, get: () => this.videoWidth },
      videoHeight: { configurable: true, get: () => this.videoHeight },
      play: { configurable: true, value: () => this.play() },
      pause: { configurable: true, value: () => this.pause() },
      load: { configurable: true, value: () => this.reload() },
      getVideoPlaybackQuality: { configurable: true, value: () => this.getVideoPlaybackQuality() },
      requestVideoFrameCallback: { configurable: true, value: (callback: FrameCallback) => this.requestVideoFrameCallback(callback) },
      cancelVideoFrameCallback: { configurable: true, value: (key: number) => this.cancelVideoFrameCallback(key) },
      mangaPlayback: { configurable: true, value: this },
    };
    this.definedProps = Object.keys(descriptors);
    Object.defineProperties(canvas, descriptors);
  }

  detachSurfaceProps(): void {
    for (const name of this.definedProps) Reflect.deleteProperty(this.canvas, name);
  }

  private emit(name: string) { this.dispatchEvent(new Event(name)); }
  private emitSeeked() {
    this.emit("seeked");
    this.canvas.dispatchEvent(new Event("seeked"));
  }
  async control(command: MpvCommand) { return this.bridge.control(this.id, command); }
  async picture(subtitles: boolean): Promise<{ canvas: HTMLCanvasElement; subtitleText: string; secondaryText: string } | null> {
    const result = await this.control({ kind: "picture", subtitles });
    if (!result || typeof result !== "object" || !("png" in result)) return null;
    const blob = new Blob([new Uint8Array(result.png)], { type: "image/png" });
    const bitmap = await createImageBitmap(blob);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(bitmap, 0, 0);
      return { canvas, subtitleText: result.subtitleText, secondaryText: result.secondaryText };
    } finally { bitmap.close(); }
  }
  private send(command: MpvCommand) { void this.control(command).catch(() => undefined); }
  get dataset() { return this.canvas.dataset; }
  get duration() { return this.clock.durationTime; }
  get seeking() { return this.clock.isSeeking; }
  get currentTime() { return this.clock.currentTime; }
  set currentTime(value: number) {
    if (!this.fileLoaded || !Number.isFinite(value)) return;
    const seek = this.clock.beginSeek(value);
    this.send({ kind: "seek", value: seek.value, seq: seek.seq });
    this.emit("seeking");
    this.emit("timeupdate");
  }
  get buffered() { return { length: this.clock.hasBuffer ? 1 : 0, end: (_index: number) => this.clock.bufferedEndTime }; }
  get playbackRate() { return this.rate; }
  set playbackRate(value: number) {
    if (this.rate === value) return;
    this.rate = value;
    this.send({ kind: "rate", value });
    this.emit("ratechange");
  }
  get volume() { return this.loudness; }
  set volume(value: number) { if (this.loudness !== value) { this.loudness = value; this.send({ kind: "volume", value }); } }
  get muted() { return this.silent; }
  set muted(value: boolean) { if (this.silent !== value) { this.silent = value; this.send({ kind: "mute", value }); } }
  async play() {
    if (!this.fileLoaded) return;
    if (this.ended) { this.currentTime = this.originSeconds; this.ended = false; }
    await this.control({ kind: "pause", value: false });
  }
  pause() { this.send({ kind: "pause", value: true }); }
  requestReload: (() => void) | null = null;
  reload() { this.requestReload?.(); }
  getVideoPlaybackQuality() { return { totalVideoFrames: this.frameCount, droppedVideoFrames: this.droppedFrames }; }
  requestVideoFrameCallback(callback: FrameCallback) { const key = ++this.serial; this.callbacks.set(key, callback); return key; }
  cancelVideoFrameCallback(key: number) { this.callbacks.delete(key); }

  private loaded() {
    if (!this.fileLoaded || !this.frameCount || this.readyState) return;
    this.readyState = 2;
    this.networkState = 1;
    this.emit("loadedmetadata");
    this.canvas.dispatchEvent(new Event("loadedmetadata"));
  }

  frame(seconds: number | null) {
    this.frameCount += 1;
    this.loaded();
    if (seconds === null) return;
    const callbacks = this.callbacks;
    this.callbacks = new Map();
    for (const callback of callbacks.values()) callback(performance.now(), { mediaTime: seconds + this.originSeconds });
  }

  state(state: MpvState) {
    switch (state.kind) {
      case "loaded":
        this.fileLoaded = true;
        this.clock.setDuration(state.duration);
        this.videoWidth = state.width;
        this.videoHeight = state.height;
        this.loaded();
        break;
      case "paused":
        if (this.paused !== state.value) {
          this.paused = state.value;
          this.emit(state.value ? "pause" : "play");
        }
        break;
      case "seeking": {
        const result = this.clock.applySeeking(state.value, state.seekSeq);
        if (result.began) this.emit("seeking");
        if (result.ended) this.emitSeeked();
        break;
      }
      case "ended":
        if (!this.ended && state.value) {
          this.ended = true; this.paused = true;
          this.emit("ended");
        }
        if (!state.value) this.ended = false;
        break;
      case "time":
        if (this.clock.applyTime(state.seconds, state.seekSeq).changed) this.emit("timeupdate");
        break;
      case "restart": {
        const result = this.clock.applyRestart(state.seconds, state.seekSeq);
        if (result.seeked) this.emitSeeked();
        if (result.changed) this.emit("timeupdate");
        break;
      }
      case "buffer":
        if (this.clock.applyBuffer(state.seconds)) this.emit("progress");
        break;
      case "frames": this.droppedFrames = state.dropped; break;
      case "telemetry": this.telemetry = state.telemetry; break;
      case "tracks": this.tracks = state.tracks; this.emit("tracks"); break;
      case "error": this.error = { code: 3, message: state.message }; this.emit("error"); break;
    }
  }
}

function observeCanvasResize(canvas: HTMLCanvasElement, send: (width: number, height: number) => void): () => void {
  let timer: number | undefined;
  let first = true;
  const observer = new ResizeObserver(([entry]) => {
    if (!entry) return;
    const { width, height } = entry.contentRect;
    if (width < 16 || height < 16) return;
    const scale = Math.min(devicePixelRatio, 3840 / width, 2160 / height);
    const w = Math.min(3840, Math.round(width * scale));
    const h = Math.min(2160, Math.round(height * scale));
    if (w < 16 || h < 16) return;
    if (first) {
      first = false;
      send(w, h);
      return;
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(() => send(w, h), RESIZE_DEBOUNCE_MS);
  });
  observer.observe(canvas);
  return () => {
    window.clearTimeout(timer);
    observer.disconnect();
  };
}

export function useMpvMedia(url: string | null, originMs: number, settings: Initial, onError: (code: number | null, message: string) => void) {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [element, setElement] = useState<MpvMedia | null>(null);
  const [reload, setReload] = useState(0);
  const latest = useRef({ settings, onError });
  latest.current = { settings, onError };
  useLayoutEffect(() => {
    if (!canvas || !url) { setElement(null); return; }
    const bridge = window.mangaMpv;
    if (!bridge) { latest.current.onError(null, "libmpv bridge is unavailable"); return; }
    const id = "mpv-" + crypto.randomUUID();
    canvas.id = id;
    const media = new MpvMedia(canvas, bridge, id, latest.current.settings, originMs / 1000);
    media.requestReload = () => setReload((count) => count + 1);
    const detach = bridge.attach(id, id, (seconds) => media.frame(seconds));
    const unlisten = bridge.onState((session, state) => { if (session === id) media.state(state); });
    const onMediaError = () => {
      const error = media.error;
      if (error) latest.current.onError(error.code, error.message);
    };
    media.addEventListener("error", onMediaError);
    setElement(media);
    let disposed = false;
    const opened = bridge.open(id, url, latest.current.settings);
    const stopResize = observeCanvasResize(canvas, (width, height) => {
      void opened.then(() => disposed ? null : media.control({ kind: "resize", width, height })).catch(() => undefined);
    });
    void opened.catch(() => { if (!disposed) latest.current.onError(null, "libmpv failed to open the video"); });
    return () => {
      disposed = true;
      unlisten();
      media.removeEventListener("error", onMediaError);
      detach();
      stopResize();
      media.detachSurfaceProps();
      if (canvas.id === id) canvas.id = "";
      void bridge.control(id, { kind: "close" }).catch(() => undefined);
    };
  }, [canvas, url, originMs, reload]);
  return { element, setCanvas };
}
