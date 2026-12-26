import type { MpvFallbackReason } from "../mpv-ipc.ts";
import type Mpv from "electron-libmpv";

/** The addon already owns a JS copy. Only padded scanlines need repacking for ImageData. */
export function packedRgba({ buffer, width, height, stride }: Mpv.MpvFrame): Buffer | null {
  const row = width * 4;
  if (!buffer || !stride || width <= 0 || height <= 0 || stride < row || buffer.length < (height - 1) * stride + row) return null;
  if (stride === row) return buffer.length === row * height ? buffer : buffer.subarray(0, row * height);
  const rgba = Buffer.allocUnsafe(row * height);
  for (let y = 0; y < height; y++) buffer.copy(rgba, y * row, y * stride, y * stride + row);
  return rgba;
}

export type FrameKind = "sharedTexture" | "software";

export type FrameTask = {
  kind: FrameKind;
  send: () => void;
  drop: () => void;
};

const DEFAULT_MAX_CONSECUTIVE_GPU_ERRORS = 3;

/**
 * Schedules frame delivery across libmpv's 3-slot render pool.
 * Shared textures pipeline up to two frames in flight so compositor vsync holds
 * do not stall playback while reserving one slot for the latest pending redraw.
 * Software frames stay strictly serialized to avoid piling up raw RGBA IPC copies.
 * Transient GPU delivery failures are tolerated until consecutive errors exceed the threshold
 * so a single slow frame or timeout never permanently downgrades the session to CPU rendering.
 */
export class MpvFramePipeline {
  private inFlightShared = 0;
  private inFlightSoftware = false;
  private pending: FrameTask | null = null;
  private phase: "active" | "draining" | "switching" | "closed" = "active";
  private textures = 0;
  private onDrained?: () => void;
  private dropped = 0;
  private sendErrors = 0;
  private consecutiveGpuErrors = 0;
  private fallbackReason: MpvFallbackReason = "none";
  private readonly maxSharedInFlight: number;
  private readonly maxConsecutiveGpuErrors: number;
  private readonly onFallback: (reason: MpvFallbackReason) => void;

  constructor(options: {
    maxSharedInFlight?: number;
    maxConsecutiveGpuErrors?: number;
    onFallback: (reason: MpvFallbackReason) => void;
  }) {
    this.maxSharedInFlight = options.maxSharedInFlight ?? 2;
    this.maxConsecutiveGpuErrors = options.maxConsecutiveGpuErrors ?? DEFAULT_MAX_CONSECUTIVE_GPU_ERRORS;
    this.onFallback = options.onFallback;
  }

  get droppedCount(): number {
    return this.dropped;
  }

  get sendErrorCount(): number {
    return this.sendErrors;
  }

  get activeFallbackReason(): MpvFallbackReason {
    return this.fallbackReason;
  }

  get isSwitching(): boolean {
    return this.phase === "draining" || this.phase === "switching";
  }

  get inFlightCount(): number {
    return this.inFlightShared + (this.inFlightSoftware ? 1 : 0);
  }

  recordGpuSuccess(): void {
    this.consecutiveGpuErrors = 0;
  }

  /** Tolerates isolated delivery timeouts/failures and escalates to software fallback only after repeated failures. */
  recordGpuError(reason: Exclude<MpvFallbackReason, "none" | "init_no_shared_texture">): boolean {
    if (this.phase !== "active") return false;
    this.sendErrors += 1;
    this.consecutiveGpuErrors += 1;
    if (this.consecutiveGpuErrors >= this.maxConsecutiveGpuErrors) {
      this.requestFallback(reason);
      return true;
    }
    return false;
  }

  // A discarded pending import can outlive its task. Only Electron's final release
  // ends the native slot lease, even if the transfer never started.
  retainTexture(): () => void {
    this.textures += 1;
    return () => {
      this.textures -= 1;
      this.checkDrained();
    };
  }

  offer(task: FrameTask): void {
    if (this.phase !== "active") {
      this.dropped += 1;
      task.drop();
      return;
    }
    if (!this.canSend(task.kind)) {
      // A paused picture may emit only one redraw on a subtitle change. Preserve the newest frame.
      this.discardPending();
      this.pending = task;
      return;
    }
    this.dispatch(task);
  }

  complete(kind: FrameKind): void {
    if (kind === "sharedTexture") this.inFlightShared = Math.max(0, this.inFlightShared - 1);
    else this.inFlightSoftware = false;
    if (this.phase !== "active") {
      this.checkDrained();
      return;
    }
    const next = this.pending;
    if (next && this.canSend(next.kind)) {
      this.pending = null;
      this.dispatch(next);
    }
  }

  requestFallback(reason: Exclude<MpvFallbackReason, "none"> = "send_failed"): void {
    if (this.phase !== "active") return;
    this.fallbackReason = reason;
    this.phase = "draining";
    this.discardPending();
    this.checkDrained();
  }

  finishFallback(): void {
    if (this.phase === "closed") return;
    this.phase = "active";
    this.consecutiveGpuErrors = 0;
  }

  close(onDrained?: () => void): void {
    if (this.phase === "closed") return;
    this.phase = "closed";
    this.onDrained = onDrained;
    this.discardPending();
    this.checkDrained();
  }

  private canSend(kind: FrameKind): boolean {
    return kind === "sharedTexture"
      ? !this.inFlightSoftware && this.inFlightShared < this.maxSharedInFlight
      : !this.inFlightSoftware && this.inFlightShared === 0;
  }

  private dispatch(task: FrameTask): void {
    if (task.kind === "sharedTexture") this.inFlightShared += 1;
    else this.inFlightSoftware = true;
    task.send();
  }

  private discardPending(): void {
    if (!this.pending) return;
    const stale = this.pending;
    this.pending = null;
    this.dropped += 1;
    stale.drop();
  }

  private checkDrained(): void {
    if (this.textures) return;
    if (this.phase === "closed") {
      const done = this.onDrained;
      this.onDrained = undefined;
      done?.();
    } else if (this.phase === "draining" && !this.inFlightCount) {
      this.phase = "switching";
      this.onFallback(this.fallbackReason);
    }
  }
}
