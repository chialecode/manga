export type FrameKind = "sharedTexture" | "software";

export type FrameTask = {
  kind: FrameKind;
  send: () => void;
  drop: () => void;
};

/**
 * Schedules frame delivery across libmpv's 3-slot render pool.
 * Shared textures pipeline up to two frames in flight so compositor vsync holds
 * do not stall playback while reserving one slot for the latest pending redraw.
 * Software frames stay strictly serialized to avoid piling up raw RGBA IPC copies.
 */
export class MpvFramePipeline {
  private inFlightShared = 0;
  private inFlightSoftware = false;
  private pending: FrameTask | null = null;
  private switching = false;
  private fallbackPending = false;
  private closed = false;
  private dropped = 0;
  private readonly maxSharedInFlight: number;
  private readonly onFallback: () => void;

  constructor(options: { maxSharedInFlight?: number; onFallback: () => void }) {
    this.maxSharedInFlight = options.maxSharedInFlight ?? 2;
    this.onFallback = options.onFallback;
  }

  get droppedCount(): number {
    return this.dropped;
  }

  get isSwitching(): boolean {
    return this.switching;
  }

  get inFlightCount(): number {
    return this.inFlightShared + (this.inFlightSoftware ? 1 : 0);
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

  requestFallback(): void {
    if (this.closed || this.switching) return;
    this.switching = true;
    this.fallbackPending = true;
    this.discardPending();
    this.triggerFallbackIfIdle();
  }

  finishFallback(): void {
    this.switching = false;
    this.fallbackPending = false;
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
    this.onFallback();
  }
}
