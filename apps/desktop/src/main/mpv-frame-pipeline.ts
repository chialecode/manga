import type { MpvFallbackReason } from "../mpv-ipc.ts";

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
  private switching = false;
  private fallbackPending = false;
  private closed = false;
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
    return this.switching;
  }

  get inFlightCount(): number {
    return this.inFlightShared + (this.inFlightSoftware ? 1 : 0);
  }

  recordGpuSuccess(): void {
    this.consecutiveGpuErrors = 0;
  }

  /** Tolerates isolated delivery timeouts/failures and escalates to software fallback only after repeated failures. */
  recordGpuError(reason: Exclude<MpvFallbackReason, "none" | "init_no_shared_texture">): boolean {
    if (this.closed || this.switching) return false;
    this.sendErrors += 1;
    this.consecutiveGpuErrors += 1;
    if (this.consecutiveGpuErrors >= this.maxConsecutiveGpuErrors) {
      this.requestFallback(reason);
      return true;
    }
    return false;
  }

  offer(task: FrameTask): void {
    if (this.closed || this.switching) {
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
    if (this.closed) return;
    if (this.switching) {
      this.triggerFallbackIfIdle();
      return;
    }
    const next = this.pending;
    if (next && this.canSend(next.kind)) {
      this.pending = null;
      this.dispatch(next);
    }
  }

  requestFallback(reason: Exclude<MpvFallbackReason, "none"> = "send_failed"): void {
    if (this.closed || this.switching) return;
    this.fallbackReason = reason;
    this.switching = true;
    this.fallbackPending = true;
    this.discardPending();
    this.triggerFallbackIfIdle();
  }

  finishFallback(): void {
    this.switching = false;
    this.fallbackPending = false;
    this.consecutiveGpuErrors = 0;
  }

  close(): void {
    this.closed = true;
    this.fallbackPending = false;
    this.discardPending();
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

  private triggerFallbackIfIdle(): void {
    if (!this.fallbackPending || this.inFlightShared > 0 || this.inFlightSoftware) return;
    this.fallbackPending = false;
    this.onFallback(this.fallbackReason);
  }
}
