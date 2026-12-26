import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { VideoProbe } from "@manga/contracts";
import { cueWindow, parseAssCues, parseCues, parseSrtCues } from "../../packages/app-core/src/video/cues.ts";
import { decidePlayback, listTracks, mediaTypeFor } from "../../packages/app-core/src/video/playback.ts";
import { compareTimelines } from "../../packages/app-core/src/video/play-copy.ts";
import { discoverSidecars, sampledFingerprint } from "../../packages/app-core/src/video/sidecars.ts";
import { seekTargetForFrame } from "../../apps/desktop/src/renderer/readers/video-model.ts";
import { MpvMedia } from "../../apps/desktop/src/renderer/readers/mpv-media.ts";
import { MpvClock } from "../../apps/desktop/src/renderer/readers/mpv-clock.ts";
import { MpvDiagnosticsTracker } from "../../apps/desktop/src/main/mpv-diagnostics.ts";
import { MpvFramePipeline, packedRgba } from "../../apps/desktop/src/main/mpv-frame-pipeline.ts";
import { MpvSeekController } from "../../apps/desktop/src/main/mpv-seek-controller.ts";
import type { MpvBridge, MpvCommand } from "../../apps/desktop/src/mpv-ipc.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "manga-video-units-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

type Stream = VideoProbe["streams"][number];
const video = (extra: Partial<Stream> = {}): Stream => ({ index: 0, type: "video", codec: "h264", width: 1920, height: 1080, fps: 24, bitDepth: 8, pixelFormat: "yuv420p", ...extra }) as Stream;
const audio = (index: number, codec = "aac", extra: Partial<Stream> = {}): Stream => ({ index, type: "audio", codec, channels: 2, ...extra }) as Stream;
function probe(streams: Stream[], formatNames = ["matroska", "webm"], extra: Partial<VideoProbe> = {}): VideoProbe {
  return { container: formatNames[0]!, formatNames, durationMs: 60_000, startMs: 0, bitRate: 1, size: 1, streams, chapters: [], tool: { name: "ffprobe", version: "test" }, keyframesMs: [], keyframesTruncated: true, variableFrameRate: false, externalSubtitles: [], ...extra } as VideoProbe;
}

describe("MPV frame seeks", () => {
  it("allows for PTS rounding without seeking to the preceding frame or before zero", () => {
    expect(seekTargetForFrame({ ptsMs: 0, previousMs: null })).toBe(0);
    expect(seekTargetForFrame({ ptsMs: 100, previousMs: 60 })).toBe(99.5);
    expect(seekTargetForFrame({ ptsMs: 160, previousMs: 159.5 })).toBe(159.75);
  });

  it("updates currentTime optimistically on seek and ignores stale time/restart/seeking events", () => {
    const sent: MpvCommand[] = [];
    const bridge: MpvBridge = {
      open: async () => undefined,
      control: async (_id, cmd) => { sent.push(cmd); return null; },
      onState: () => () => undefined,
      attach: () => () => undefined,
    };
    const canvas = { dataset: {}, dispatchEvent: () => true } as unknown as HTMLCanvasElement;
    const media = new MpvMedia(canvas, bridge, "mpv-test", { rate: 1, volume: 1, muted: false }, 2.5);
    media.state({ kind: "loaded", duration: 60, width: 1280, height: 720 });
    media.frame(0);

    let timeAtSeeking: number | null = null;
    media.addEventListener("seeking", () => { timeAtSeeking = media.currentTime; });
    media.currentTime = 12.5;
    expect(timeAtSeeking).toBeCloseTo(12.5, 5);
    expect(media.seeking).toBe(true);
    expect(sent[0]).toEqual({ kind: "seek", value: 10, seq: 1 });

    // Stale time-pos while seeking must not pull the clock back.
    media.state({ kind: "time", seconds: 0.2, seekSeq: 0 });
    expect(media.currentTime).toBeCloseTo(12.5, 5);

    // Issue a newer seek before the first settles.
    media.currentTime = 22.5;
    expect(sent[1]).toEqual({ kind: "seek", value: 20, seq: 2 });

    // Late restart/seeking=false for seq 1 must be ignored.
    media.state({ kind: "restart", seconds: 10, seekSeq: 1 });
    media.state({ kind: "seeking", value: false, seekSeq: 1 });
    expect(media.seeking).toBe(true);
    expect(media.currentTime).toBeCloseTo(22.5, 5);

    // Restart for seq 2 lands at the exact reported time, emits seeked before timeupdate, and clears seeking.
    const order: string[] = [];
    media.addEventListener("seeked", () => order.push("seeked"));
    media.addEventListener("timeupdate", () => order.push("timeupdate"));
    media.state({ kind: "restart", seconds: 20.04, seekSeq: 2 });
    expect(order).toEqual(["seeked", "timeupdate"]);
    expect(media.seeking).toBe(false);
    expect(media.currentTime).toBeCloseTo(22.54, 5);

    // Null frame timestamps must not trigger frame callbacks.
    let frameCalled = false;
    media.requestVideoFrameCallback(() => { frameCalled = true; });
    media.frame(null);
    expect(frameCalled).toBe(false);

    // Detaching surface props removes installed descriptors.
    media.detachSurfaceProps();
    expect("mangaPlayback" in canvas).toBe(false);

    // Normal playback updates advance currentTime.
    media.state({ kind: "time", seconds: 20.1, seekSeq: 2 });
    expect(media.currentTime).toBeCloseTo(22.6, 5);
  });
});

describe("MpvSeekController", () => {
  it("coalesces overlapping seeks, suppresses stale time/seeking, and settles on the newest target", () => {
    const seeks = new MpvSeekController({ settleTimeoutMs: 1500, falseGraceMs: 100 });
    expect(seeks.request(10, 1)).toEqual({ action: "issue", value: 10, seq: 1, timeoutMs: 1500 });
    expect(seeks.shouldForwardTime()).toBe(false);
    expect(seeks.shouldAttachFrameTime()).toBe(false);
    expect(seeks.onSeeking(true)).toEqual({ forward: true, seq: 1, timer: { action: "arm", timeoutMs: 1500 } });

    // Rapid scrubbing queues only the latest seek.
    expect(seeks.request(20, 2)).toEqual({ action: "queued", seq: 2 });
    expect(seeks.request(35, 3)).toEqual({ action: "queued", seq: 3 });

    // Seek 1 finishes: immediately issue Seek 3 and ignore Seek 1's trailing seeking=false.
    expect(seeks.onPlaybackRestart()).toEqual({ action: "issue", value: 35, seq: 3, timeoutMs: 1500 });
    expect(seeks.onSeeking(false)).toEqual({ forward: false, seq: 3 });
    expect(seeks.isSeeking).toBe(true);

    // Seek 3 completes cleanly.
    expect(seeks.onSeeking(true)).toEqual({ forward: true, seq: 3, timer: { action: "arm", timeoutMs: 1500 } });
    expect(seeks.onPlaybackRestart()).toEqual({ action: "settle", seq: 3 });
    expect(seeks.shouldForwardTime()).toBe(true);
    expect(seeks.shouldAttachFrameTime()).toBe(true);
  });

  it("arms a grace timer on seeking=false after seeking=true, resets it on seeking=true, and recovers from timeout or command failure", () => {
    const seeks = new MpvSeekController({ settleTimeoutMs: 1500, falseGraceMs: 100 });
    seeks.request(5, 1);
    expect(seeks.onSeeking(true)).toEqual({ forward: true, seq: 1, timer: { action: "arm", timeoutMs: 1500 } });
    expect(seeks.onSeeking(false)).toEqual({ forward: false, seq: 1, timer: { action: "arm", timeoutMs: 100 } });
    // Another seeking=true before the grace timer expires must re-arm the full settle window.
    expect(seeks.onSeeking(true)).toEqual({ forward: true, seq: 1, timer: { action: "arm", timeoutMs: 1500 } });
    expect(seeks.onTimeout()).toEqual({ action: "settle", seq: 1 });
    expect(seeks.isSeeking).toBe(false);

    seeks.request(12, 2);
    seeks.request(18, 3);
    expect(seeks.onCommandFailed()).toEqual({ action: "issue", value: 18, seq: 3, timeoutMs: 1500 });
    expect(seeks.onCommandFailed()).toEqual({ action: "settle", seq: 3 });
    expect(seeks.isSeeking).toBe(false);

    // Guard against MAX_SAFE_INTEGER overflowing subsequent seq numbers.
    expect(seeks.request(20, Number.MAX_SAFE_INTEGER)).toEqual({ action: "issue", value: 20, seq: 4, timeoutMs: 1500 });
  });
});

describe("MpvFramePipeline", () => {
  it("drains discarded imports before switching and lets close supersede a pending fallback", () => {
    const events: string[] = [];
    const pipeline = new MpvFramePipeline({ onFallback: () => events.push("fallback") });
    const release = pipeline.retainTexture();
    pipeline.requestFallback();
    expect(events).toEqual([]);
    release();
    expect(events).toEqual(["fallback"]);
    pipeline.finishFallback();

    const first = pipeline.retainTexture();
    const last = pipeline.retainTexture();
    pipeline.requestFallback();
    pipeline.close(() => events.push("destroy"));
    last();
    expect(events).toEqual(["fallback"]);
    first();
    pipeline.complete("sharedTexture");
    expect(events).toEqual(["fallback", "destroy"]);
  });

  it("reuses tightly packed software frames and strips row padding without reading short buffers", () => {
    const frame = { kind: "software", slotId: 0, generation: 1, timestamp: 0, hdr: false, width: 1, height: 2, pixelFormat: "rgba" } as const;
    const buffer = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(packedRgba({ ...frame, buffer, stride: 4 })).toBe(buffer);
    expect(packedRgba({ ...frame, buffer, stride: 6 })).toBeNull();
    const padded = Buffer.from([1, 2, 3, 4, 0, 0, 5, 6, 7, 8]);
    expect(packedRgba({ ...frame, buffer: padded, stride: 6 })).toEqual(buffer);
  });

  it("pipelines two shared textures without dropping, keeps only the newest overflow frame, and serializes software", () => {
    const events: string[] = [];
    let fallbacks = 0;
    const pipeline = new MpvFramePipeline({ onFallback: () => { fallbacks += 1; } });
    const makeTask = (kind: "sharedTexture" | "software", label: string) => ({
      kind,
      send: () => events.push(`send:${label}`),
      drop: () => events.push(`drop:${label}`),
    });

    pipeline.offer(makeTask("sharedTexture", "1"));
    pipeline.offer(makeTask("sharedTexture", "2"));
    expect(pipeline.inFlightCount).toBe(2);
    expect(pipeline.droppedCount).toBe(0);

    // Third and fourth frames overflow while two are held: keep only the newest redraw ("4").
    pipeline.offer(makeTask("sharedTexture", "3"));
    pipeline.offer(makeTask("sharedTexture", "4"));
    expect(pipeline.droppedCount).toBe(1);
    expect(events).toEqual(["send:1", "send:2", "drop:3"]);

    pipeline.complete("sharedTexture");
    expect(events).toEqual(["send:1", "send:2", "drop:3", "send:4"]);

    // Fallback waits until both in-flight shared textures drain and fires only once.
    pipeline.requestFallback();
    pipeline.requestFallback();
    expect(fallbacks).toBe(0);
    pipeline.complete("sharedTexture");
    expect(fallbacks).toBe(0);
    pipeline.complete("sharedTexture");
    expect(fallbacks).toBe(1);
    pipeline.finishFallback();

    // Software mode strictly serializes to one frame in flight.
    pipeline.offer(makeTask("software", "s1"));
    pipeline.offer(makeTask("software", "s2"));
    expect(pipeline.inFlightCount).toBe(1);
    pipeline.complete("software");
    expect(events.slice(-2)).toEqual(["send:s1", "send:s2"]);

    // Closing drops the pending frame and suppresses fallback callbacks.
    pipeline.offer(makeTask("software", "s3"));
    pipeline.close();
    expect(events.at(-1)).toBe("drop:s3");
    pipeline.requestFallback();
    expect(fallbacks).toBe(1);

    // Idle fallback fires immediately when nothing is in flight.
    let idleFallbacks = 0;
    const idle = new MpvFramePipeline({ onFallback: () => { idleFallbacks += 1; } });
    idle.requestFallback("import_failed");
    expect(idleFallbacks).toBe(1);
    expect(idle.activeFallbackReason).toBe("import_failed");
  });

  it("tolerates isolated GPU delivery failures and falls back only after consecutive failures", () => {
    const reasons: string[] = [];
    const pipeline = new MpvFramePipeline({
      maxConsecutiveGpuErrors: 3,
      onFallback: (reason) => reasons.push(reason),
    });

    expect(pipeline.recordGpuError("send_failed")).toBe(false);
    expect(pipeline.recordGpuError("send_failed")).toBe(false);
    expect(reasons).toEqual([]);
    // A healthy delivery clears the consecutive streak while keeping total error telemetry.
    pipeline.recordGpuSuccess();
    expect(pipeline.sendErrorCount).toBe(2);
    expect(pipeline.recordGpuError("send_failed")).toBe(false);
    expect(pipeline.recordGpuError("import_failed")).toBe(false);
    expect(pipeline.recordGpuError("send_failed")).toBe(true);
    expect(pipeline.sendErrorCount).toBe(5);
    expect(reasons).toEqual(["send_failed"]);
  });
});

describe("MpvDiagnosticsTracker and mpv.conf", () => {
  it("computes rolling p95/max frame gaps, resets on transitions, and coerces missing values cleanly", () => {
    const tracker = new MpvDiagnosticsTracker();
    tracker.recordFrame(1000, 3840, 1600);
    tracker.recordFrame(1041, 3840, 1600);
    tracker.recordFrame(1083, 3840, 1600);
    tracker.recordFrame(1163, 3840, 1600);
    const snap = tracker.snapshot({
      backend: "wgl-d3d11",
      sharedTexture: true,
      crossAdapterBridge: false,
      fallbackReason: "none",
      adapter: "GPU",
      hwdec: "nvdec",
      cacheSec: "20.25",
      avsyncSec: "0.0024",
      voDrop: "1",
      decDrop: null,
      voDelay: "0",
      pipelineDrop: 2,
      sendErrors: 1,
      audioCodec: "truehd",
      ao: "wasapi",
    });
    expect(snap).toMatchObject({
      backend: "wgl-d3d11",
      hwdec: "nvdec",
      cacheSec: 20.3,
      avsyncMs: 2.4,
      voDrop: 1,
      decDrop: 0,
      voDelay: 0,
      pipelineDrop: 2,
      sendErrors: 1,
      frameGapP95Ms: 80,
      frameGapMaxMs: 80,
      renderWidth: 3840,
      renderHeight: 1600,
      audioCodec: "truehd",
      ao: "wasapi",
    });
    tracker.resetTiming();
    const cleared = tracker.snapshot({
      backend: "software",
      sharedTexture: false,
      crossAdapterBridge: false,
      fallbackReason: "send_failed",
      adapter: "",
      hwdec: undefined,
      cacheSec: null,
      avsyncSec: "",
      voDrop: 0,
      decDrop: 0,
      voDelay: 0,
      pipelineDrop: 0,
      sendErrors: 0,
      audioCodec: null,
      ao: null,
    });
    expect(cleared.frameGapP95Ms).toBeNull();
    expect(cleared.frameGapMaxMs).toBeNull();
    expect(cleared.hwdec).toBe("unknown");
    expect(cleared.cacheSec).toBeNull();
    expect(cleared.avsyncMs).toBeNull();

    // Non-finite timestamps/dimensions and clock rewinds must not poison stats; ring wraps after 60 samples.
    tracker.recordFrame(1000, Number.POSITIVE_INFINITY, -1);
    tracker.recordFrame(Number.POSITIVE_INFINITY, 1280, 720);
    tracker.recordFrame(Number.NaN, 1280, 720);
    tracker.recordFrame(900, 1280, 720);
    for (let i = 1; i <= 70; i++) tracker.recordFrame(900 + i * 40, 1280, 720);
    const wrapped = tracker.snapshot({
      backend: "x".repeat(200),
      sharedTexture: true,
      crossAdapterBridge: false,
      fallbackReason: "none",
      adapter: "a".repeat(200),
      hwdec: "nvdec",
      cacheSec: 1,
      avsyncSec: 0,
      voDrop: 0,
      decDrop: 0,
      voDelay: 0,
      pipelineDrop: 0,
      sendErrors: 0,
      audioCodec: "aac",
      ao: "wasapi",
    });
    expect(wrapped.frameGapP95Ms).toBe(40);
    expect(wrapped.frameGapMaxMs).toBe(40);
    expect(wrapped.backend.length).toBe(128);
    expect(wrapped.adapter.length).toBe(128);
  });

  it("keeps security restrictions while enabling shader cache, readahead, and audio buffer in mpv.conf", () => {
    const conf = fs.readFileSync(path.join(process.cwd(), "scripts/tools/mpv.conf"), "utf8");
    for (const line of [
      "config=no",
      "load-scripts=no",
      "demuxer-lavf-o=protocol_whitelist=file,crypto,data",
      "ytdl=no",
      "gpu-shader-cache=yes",
      "demuxer-readahead-secs=20",
      "audio-buffer=0.4",
      "hr-seek-framedrop=yes",
    ]) {
      expect(conf.split(/\r?\n/)).toContain(line);
    }
  });
});

describe("MpvClock", () => {
  it("ignores buffer noise and stale seek notifications while honoring origin offset", () => {
    const clock = new MpvClock(1.5);
    clock.setDuration(30);
    expect(clock.durationTime).toBe(31.5);
    expect(clock.applyBuffer(0)).toBe(false);
    expect(clock.applyBuffer(4)).toBe(true);
    expect(clock.bufferedEndTime).toBe(5.5);

    const seek = clock.beginSeek(11.5);
    expect(seek).toEqual({ value: 10, seq: 1 });
    expect(clock.currentTime).toBe(11.5);
    expect(clock.applyTime(2, 0)).toEqual({ changed: false });
    expect(clock.applyRestart(10.02, 1)).toEqual({ changed: true, seeked: true });
    expect(clock.isSeeking).toBe(false);
    expect(clock.currentTime).toBeCloseTo(11.52, 5);
  });
});

describe("decidePlayback", () => {
  it("plays 8-bit H.264 with AAC straight from MP4 or MKV", () => {
    expect(decidePlayback(probe([video(), audio(1)], ["mov", "mp4"]), { hardwareHevc: false }).decision).toBe("direct");
    expect(decidePlayback(probe([video(), audio(1)]), { hardwareHevc: false }).decision).toBe("direct");
  });

  it("needs a play copy for HEVC unless this machine decodes it in hardware, and never for 10-bit H.264 directly", () => {
    const hevc = probe([video({ codec: "hevc", bitDepth: 10 }), audio(1)]);
    expect(decidePlayback(hevc, { hardwareHevc: false })).toMatchObject({ decision: "play_copy", copy: { reason: "no_hardware_hevc", video: "encode", audio: "copy" } });
    expect(decidePlayback(hevc, { hardwareHevc: true }).decision).toBe("direct");
    expect(decidePlayback(probe([video({ codec: "hevc", bitDepth: 12 }), audio(1)]), { hardwareHevc: true }).decision).toBe("play_copy");
    expect(decidePlayback(probe([video({ bitDepth: 10 }), audio(1)]), { hardwareHevc: true })).toMatchObject({ decision: "play_copy", copy: { reason: "unsupported_video", video: "encode" } });
  });

  it("converts only the audio when the picture is fine, and rewrites only the container when everything else is", () => {
    expect(decidePlayback(probe([video(), audio(1, "ac3")]), { hardwareHevc: false })).toMatchObject({ decision: "play_copy", copy: { reason: "unsupported_audio", video: "copy", audio: "aac" } });
    expect(decidePlayback(probe([video(), audio(1)], ["avi"]), { hardwareHevc: false })).toMatchObject({ decision: "remux", copy: { reason: "unsupported_container", video: "copy", audio: "copy" } });
    expect(decidePlayback(probe([video({ codec: "mpeg4" }), audio(1)], ["avi"]), { hardwareHevc: false })).toMatchObject({ decision: "play_copy", copy: { video: "encode" } });
  });

  it("follows the selected audio track, refuses one that does not exist, and honours an owner-forced copy", () => {
    const two = probe([video(), audio(1, "aac", { default: true }), audio(2, "dts")]);
    expect(decidePlayback(two, { hardwareHevc: false }).decision).toBe("direct");
    expect(decidePlayback(two, { hardwareHevc: false }, { audioStreamIndex: 2 })).toMatchObject({ decision: "play_copy", audioStreamIndex: 2, copy: { audio: "aac" } });
    expect(decidePlayback(two, { hardwareHevc: false }, { audioStreamIndex: 9 }).decision).toBe("unsupported");
    // A playable track that is not the default one still needs a copy with that track first.
    const playable = probe([video(), audio(1, "aac", { default: true }), audio(2, "opus")]);
    expect(decidePlayback(playable, { hardwareHevc: false }, { audioStreamIndex: 1 }).decision).toBe("direct");
    expect(decidePlayback(playable, { hardwareHevc: false }, { audioStreamIndex: 2 })).toMatchObject({ decision: "remux", audioStreamIndex: 2, reasons: ["audio_track"], copy: { reason: "audio_track", video: "copy", audio: "copy" } });
    expect(decidePlayback(two, { hardwareHevc: false, forcePlayCopy: true })).toMatchObject({ decision: "play_copy", reasons: ["forced"] });
  });

  it("picks the film, not the cover art, when a file carries several video streams", () => {
    const withCover = probe([video({ index: 0, codec: "mjpeg", width: 600, height: 600, fps: undefined }), video({ index: 1 }), audio(2)]);
    expect(decidePlayback(withCover, { hardwareHevc: false })).toMatchObject({ videoStreamIndex: 1, decision: "direct" });
    expect(decidePlayback(probe([audio(0)]), { hardwareHevc: false }).decision).toBe("unsupported");
  });

  it("names the media type from the container and lists tracks without file paths", () => {
    expect(mediaTypeFor({ formatNames: ["matroska", "webm"] })).toBe("video/webm");
    expect(mediaTypeFor({ formatNames: ["matroska"] })).toBe("video/x-matroska");
    expect(mediaTypeFor({ formatNames: ["mov", "mp4"] })).toBe("video/mp4");
    const tracks = listTracks(probe([video(), audio(1, "aac", { language: "jpn", default: true }), { index: 2, type: "subtitle", codec: "ass", textual: true } as Stream, { index: 3, type: "subtitle", codec: "hdmv_pgs_subtitle", textual: false } as Stream], undefined, { externalSubtitles: [{ id: "xabc", fileName: "a.srt", format: "srt" }] }));
    expect(tracks.audio).toEqual([{ index: 1, codec: "aac", language: "jpn", title: null, channels: 2, default: true }]);
    expect(tracks.subtitles.map((track) => [track.id, track.source, track.format])).toEqual([["s2", "embedded", "ass"], ["s3", "embedded", null], ["xabc", "external", "srt"]]);
  });
});

describe("subtitle cues", () => {
  const ass = [
    "[Script Info]", "Title: t", "", "[V4+ Styles]", "Format: Name, Fontname", "Style: Default,Arial", "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    "Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\an8}第一句, 带逗号\\N第二行",
    "Dialogue: 0,0:01:00.00,0:01:02.00,Default,,0,0,0,,{\\p1}m 0 0 l 10 10{\\p0}",
    "Dialogue: 0,1:00:00.00,1:00:01.50,Default,,0,0,0,,很晚的一句",
    "Comment: 0,0:00:10.00,0:00:11.00,Default,,0,0,0,,注释不是台词",
  ].join("\r\n");

  it("reads ASS dialogue as plain text, keeps commas in the text, and skips drawings and comments", () => {
    const cues = parseAssCues(`﻿${ass}`);
    expect(cues).toEqual([
      { startMs: 1000, endMs: 3500, text: "第一句, 带逗号\n第二行" },
      { startMs: 3_600_000, endMs: 3_601_500, text: "很晚的一句" },
    ]);
  });

  it("reads SRT and WebVTT, with or without hours, stripping markup", () => {
    const srt = "1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>你好</i>\r\n\r\n2\r\n00:01:00,250 --> 00:01:01,000 align:start\r\n{\\an8}再见\r\n";
    expect(parseSrtCues(srt)).toEqual([{ startMs: 1000, endMs: 2500, text: "你好" }, { startMs: 60_250, endMs: 61_000, text: "再见" }]);
    expect(parseCues("WEBVTT\n\n00:01.000 --> 00:02.000\nhi\n", "vtt")).toEqual([{ startMs: 1000, endMs: 2000, text: "hi" }]);
  });

  it("limits a window to what has been seen, so a reader is not spoiled by later lines", () => {
    const cues = parseAssCues(ass);
    expect(cueWindow(cues, 0, 5000)).toHaveLength(1);
    expect(cueWindow(cues, 0, 4_000_000)).toHaveLength(2);
    expect(cueWindow(cues, 0, 4_000_000, 10_000)).toHaveLength(1);
  });
});

describe("sidecars and fingerprints", () => {
  it("matches subtitle files by the video's name, in the folder or a Subs folder, and skips other episodes", () => {
    const dir = fs.mkdtempSync(path.join(root, "side-"));
    fs.mkdirSync(path.join(dir, "Subs"));
    for (const name of ["Ep 01.mkv", "Ep 01.ass", "Ep 01.zh-CN.srt", "Ep 01.forced.srt", "Ep 010.srt", "Ep 02.srt", "Ep 01 notes.txt", "Subs/Ep 01.chs.vtt", "Subs/Ep 02.chs.vtt"]) fs.writeFileSync(path.join(dir, name), "x");
    const found = discoverSidecars(path.join(dir, "Ep 01.mkv"));
    expect(found.map((item) => item.fileName)).toEqual(["Ep 01.ass", "Ep 01.chs.vtt", "Ep 01.forced.srt", "Ep 01.zh-CN.srt"]);
    expect(found.find((item) => item.fileName === "Ep 01.zh-CN.srt")?.language).toBe("zh-CN");
    expect(found.find((item) => item.fileName === "Ep 01.chs.vtt")?.language).toBe("chs");
    expect(found.find((item) => item.fileName === "Ep 01.forced.srt")?.language).toBeUndefined();
    expect(new Set(found.map((item) => item.id)).size).toBe(found.length);
  });

  it("fingerprints a large file by size and three windows, and notices a change in any window", async () => {
    const file = path.join(root, "big.bin");
    const size = 20 * 1024 * 1024;
    const body = Buffer.alloc(size, 7);
    fs.writeFileSync(file, body);
    const before = await sampledFingerprint(file);
    expect(before).toMatch(/^sv1:[0-9a-f]{64}$/);
    expect(await sampledFingerprint(file)).toBe(before);
    for (const offset of [10, Math.floor(size / 2), size - 10]) {
      const copy = Buffer.from(body);
      copy[offset] = 9;
      fs.writeFileSync(file, copy);
      expect(await sampledFingerprint(file), `change at ${offset}`).not.toBe(before);
    }
    // A change outside the windows is not seen: that is the price of not reading the whole file.
    const quiet = Buffer.from(body);
    quiet[5 * 1024 * 1024] = 9;
    fs.writeFileSync(file, quiet);
    expect(await sampledFingerprint(file)).toBe(before);
    fs.writeFileSync(file, body.subarray(0, size - 1));
    expect(await sampledFingerprint(file)).not.toBe(before);
  });
});

describe("compareTimelines", () => {
  it("lines two timelines up from their own first frame and reports the largest drift", () => {
    const original = Array.from({ length: 100 }, (_, i) => 2500 + i * (1000 / 24));
    const copy = original.map((time) => time - 2500);
    expect(compareTimelines(original, copy)).toMatchObject({ ok: true, originalFrames: 100, copyFrames: 100, maxDriftMs: 0 });
    const shifted = copy.map((time, i) => (i === 50 ? time + 5 : time));
    expect(compareTimelines(original, shifted)).toMatchObject({ ok: false, maxDriftMs: 5 });
    expect(compareTimelines(original, copy.slice(1)).ok).toBe(false);
  });
});
