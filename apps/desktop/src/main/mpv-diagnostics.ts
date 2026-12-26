import type { MpvFallbackReason, MpvTelemetry } from "../mpv-ipc.ts";

const WINDOW_SIZE = 60;
const MAX_TEXT = 128;

const safeText = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value.slice(0, MAX_TEXT) : fallback;

const finiteOrNull = (value: unknown, scale = 1): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num * scale * 10) / 10 : null;
};

const nonNegInt = (value: unknown): number => {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
};

/**
 * Bounded rolling tracker for libmpv runtime telemetry.
 * Stores the last 60 inter-frame arrival gaps in a fixed ring buffer with zero per-frame allocations
 * so steady-state pacing anomalies (stalls, USB cache starvation, GPU/software fallback) surface cleanly.
 */
export class MpvDiagnosticsTracker {
  private readonly gaps = new Float64Array(WINDOW_SIZE);
  private gapCount = 0;
  private gapHead = 0;
  private lastFrameAt: number | null = null;
  private renderWidth = 0;
  private renderHeight = 0;

  recordFrame(nowMs: number, width: number, height: number): void {
    this.renderWidth = Number.isFinite(width) && width > 0 ? Math.floor(width) : 0;
    this.renderHeight = Number.isFinite(height) && height > 0 ? Math.floor(height) : 0;
    if (!Number.isFinite(nowMs)) return;
    if (this.lastFrameAt !== null && nowMs >= this.lastFrameAt) {
      const gap = nowMs - this.lastFrameAt;
      this.gaps[this.gapHead] = gap;
      this.gapHead = (this.gapHead + 1) % WINDOW_SIZE;
      if (this.gapCount < WINDOW_SIZE) this.gapCount += 1;
    }
    this.lastFrameAt = nowMs;
  }

  /** Clear timing history on pause, seek, or backend switch so transition hitches do not skew steady-state stats. */
  resetTiming(): void {
    this.gapCount = 0;
    this.gapHead = 0;
    this.lastFrameAt = null;
  }

  snapshot(input: {
    backend: string;
    sharedTexture: boolean;
    crossAdapterBridge: boolean;
    fallbackReason: MpvFallbackReason;
    adapter: string;
    hwdec: unknown;
    cacheSec: unknown;
    avsyncSec: unknown;
    voDrop: unknown;
    decDrop: unknown;
    voDelay: unknown;
    pipelineDrop: number;
    sendErrors: number;
    audioCodec: unknown;
    ao: unknown;
  }): MpvTelemetry {
    let p95: number | null = null;
    let max: number | null = null;
    if (this.gapCount > 0) {
      const sample = Array.from(this.gaps.subarray(0, this.gapCount));
      sample.sort((a, b) => a - b);
      p95 = Math.round(sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.95))]! * 10) / 10;
      max = Math.round(sample[sample.length - 1]! * 10) / 10;
    }
    return {
      backend: safeText(input.backend, "unknown"),
      sharedTexture: input.sharedTexture,
      crossAdapterBridge: input.crossAdapterBridge,
      fallbackReason: input.fallbackReason,
      adapter: safeText(input.adapter),
      hwdec: safeText(input.hwdec, "unknown") || "unknown",
      cacheSec: finiteOrNull(input.cacheSec),
      avsyncMs: finiteOrNull(input.avsyncSec, 1000),
      voDrop: nonNegInt(input.voDrop),
      decDrop: nonNegInt(input.decDrop),
      voDelay: nonNegInt(input.voDelay),
      pipelineDrop: nonNegInt(input.pipelineDrop),
      sendErrors: nonNegInt(input.sendErrors),
      frameGapP95Ms: p95,
      frameGapMaxMs: max,
      renderWidth: this.renderWidth,
      renderHeight: this.renderHeight,
      audioCodec: safeText(input.audioCodec),
      ao: safeText(input.ao),
    };
  }
}
