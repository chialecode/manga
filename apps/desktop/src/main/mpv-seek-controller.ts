export type SeekAction =
  | { action: "issue"; value: number; seq: number; timeoutMs: number }
  | { action: "queued"; seq: number }
  | { action: "settle"; seq: number }
  | { action: "none" };

const DEFAULT_SETTLE_TIMEOUT_MS = 1500;
const DEFAULT_FALSE_GRACE_MS = 100;

/**
 * Coordinates libmpv's asynchronous seek commands with ordered sequence IDs.
 * Overlapping seeks coalesce into the newest target so rapid scrubbing never
 * piles up exact decodes or leaks stale `time-pos` / `seeking` / restart events.
 */
export class MpvSeekController {
  private inFlight = false;
  private sawSeeking = false;
  private seq = 0;
  private queued: { value: number; seq: number } | null = null;
  private readonly settleTimeoutMs: number;
  private readonly falseGraceMs: number;

  constructor(options: { settleTimeoutMs?: number; falseGraceMs?: number } = {}) {
    this.settleTimeoutMs = options.settleTimeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
    this.falseGraceMs = options.falseGraceMs ?? DEFAULT_FALSE_GRACE_MS;
  }

  get currentSeq(): number {
    return this.seq;
  }

  get isSeeking(): boolean {
    return this.inFlight;
  }

  shouldForwardTime(): boolean {
    return !this.inFlight;
  }

  shouldAttachFrameTime(): boolean {
    return !this.inFlight;
  }

  request(value: number, requestedSeq?: number): SeekAction {
    const seq = typeof requestedSeq === "number" && Number.isSafeInteger(requestedSeq) && requestedSeq > this.seq && requestedSeq < Number.MAX_SAFE_INTEGER
      ? requestedSeq
      : this.seq + 1;
    this.seq = seq;
    if (this.inFlight) {
      this.queued = { value, seq };
      return { action: "queued", seq };
    }
    return this.start(value, seq);
  }

  onSeeking(value: boolean): { forward: boolean; seq: number; timer?: { action: "arm"; timeoutMs: number } } {
    if (!this.inFlight) {
      return { forward: true, seq: this.seq };
    }
    if (value) {
      this.sawSeeking = true;
      // Cancel any shorter grace timer armed by an earlier `seeking=false` so the active seek gets the full window.
      return { forward: true, seq: this.seq, timer: { action: "arm", timeoutMs: this.settleTimeoutMs } };
    }
    if (this.sawSeeking) {
      // Wait briefly for `playback-restart`, which normally precedes or accompanies seek completion.
      return { forward: false, seq: this.seq, timer: { action: "arm", timeoutMs: this.falseGraceMs } };
    }
    return { forward: false, seq: this.seq };
  }

  onPlaybackRestart(): SeekAction {
    if (!this.inFlight) return { action: "none" };
    return this.advance();
  }

  onTimeout(): SeekAction {
    if (!this.inFlight) return { action: "none" };
    return this.advance();
  }

  onCommandFailed(): SeekAction {
    if (!this.inFlight) return { action: "none" };
    return this.advance();
  }

  reset(): void {
    this.inFlight = false;
    this.sawSeeking = false;
    this.queued = null;
  }

  private start(value: number, seq: number): SeekAction {
    this.inFlight = true;
    this.sawSeeking = false;
    return { action: "issue", value, seq, timeoutMs: this.settleTimeoutMs };
  }

  private advance(): SeekAction {
    const next = this.queued;
    if (next) {
      this.queued = null;
      return this.start(next.value, next.seq);
    }
    this.inFlight = false;
    this.sawSeeking = false;
    return { action: "settle", seq: this.seq };
  }
}
