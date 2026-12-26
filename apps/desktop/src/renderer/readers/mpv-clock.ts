/**
 * Renderer-side playback clock and seek-fence model.
 * Keeps `currentTime` optimistic immediately upon seek while dropping stale
 * time, restart, and seeking notifications from superseded host operations.
 */
export class MpvClock {
  private current = 0;
  private bufferedEnd = 0;
  private duration = Number.NaN;
  private seeking = false;
  private seekSeq = 0;
  private readonly originSeconds: number;

  constructor(originSeconds: number) {
    this.originSeconds = originSeconds;
  }

  get currentTime(): number {
    return this.current + this.originSeconds;
  }

  get durationTime(): number {
    return this.duration;
  }

  get bufferedEndTime(): number {
    return this.bufferedEnd > 0 ? this.bufferedEnd + this.originSeconds : 0;
  }

  get hasBuffer(): boolean {
    return this.bufferedEnd > 0;
  }

  get isSeeking(): boolean {
    return this.seeking;
  }

  get currentSeekSeq(): number {
    return this.seekSeq;
  }

  setDuration(seconds: number): void {
    this.duration = seconds ? seconds + this.originSeconds : Number.NaN;
  }

  beginSeek(absoluteSeconds: number): { value: number; seq: number } {
    const target = Math.max(0, absoluteSeconds - this.originSeconds);
    this.seekSeq += 1;
    this.current = target;
    this.seeking = true;
    return { value: target, seq: this.seekSeq };
  }

  applyTime(seconds: number, seekSeq?: number): { changed: boolean } {
    if (seekSeq !== undefined && seekSeq < this.seekSeq) return { changed: false };
    if (this.seeking) return { changed: false };
    this.current = Math.max(0, seconds);
    return { changed: true };
  }

  applyRestart(seconds: number, seekSeq?: number): { changed: boolean; seeked: boolean } {
    if (seekSeq !== undefined && seekSeq < this.seekSeq) return { changed: false, seeked: false };
    this.current = Math.max(0, seconds);
    const seeked = this.seeking;
    this.seeking = false;
    return { changed: true, seeked };
  }

  applySeeking(value: boolean, seekSeq?: number): { began: boolean; ended: boolean } {
    if (seekSeq !== undefined && seekSeq < this.seekSeq) return { began: false, ended: false };
    if (value && !this.seeking) {
      this.seeking = true;
      return { began: true, ended: false };
    }
    if (!value && this.seeking) {
      this.seeking = false;
      return { began: false, ended: true };
    }
    return { began: false, ended: false };
  }

  applyBuffer(seconds: number): boolean {
    const next = Math.max(0, seconds);
    if (next === this.bufferedEnd) return false;
    this.bufferedEnd = next;
    return true;
  }
}
