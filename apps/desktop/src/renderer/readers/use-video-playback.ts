import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { attempt } from "../lib/api.ts";
import type { MpvMedia } from "./mpv-media.ts";
import {
  clampRate, closePlayed, playingRate, drainPlayed, emptyPlayed, frameLanded, REWIND_STEP_MS, REWIND_TICK_MS, samplePlayed, seekTargetForFrame,
  type FrameAnswer, type PlayedState, type TimeRange,
} from "./video-model.ts";

/** What was watched since the last report. It names its video, so a report sent while the player is being replaced still lands on the right one. */
export type ProgressReport = { resourceId: string; revisionId: string; timeMs: number; ranges: TimeRange[]; ended: boolean };

export type FrameState =
  | { status: "idle" }
  /** No frame table yet. A paused picture asks for one after a short dwell; a frame-by-frame step asks at once. */
  | { status: "absent" }
  | { status: "loading" }
  | { status: "ready"; frame: number; totalFrames: number; ptsMs: number; variableFrameRate: boolean }
  | { status: "unavailable"; message: string };

type Options = {
  element: MpvMedia | null;
  target: { resourceId: string; revisionId: string };
  /** The address the element plays; null while no source is ready. */
  url: string | null;
  /** Whether the person can see this player (its tab is in front). A hidden player's paused picture asks for no frame table. Default true. */
  active?: boolean;
  /** Where to start when the source first loads; later source swaps keep the position instead. */
  startMs: number;
  settings: { rate: number; holdRate: number; volume: number; muted: boolean };
  /** Scales the volume without touching the saved one: the player is made quieter while a recording runs. */
  volumeFactor?: number;
  /** The container's length, used until the element reports its own. */
  durationHintMs: number;
  /**
   * Where the file's own time starts on the element's clock. Some containers begin at a non-zero time and the element
   * keeps it; every time the player shows, saves or looks up counts from the start of the file, so it is taken off
   * what the element says and added back when the element is told where to go.
   */
  originMs?: number;
  onProgress: (report: ProgressReport) => void;
  onEnded: () => void;
};

const TICK_MS = 100;
const REPORT_EVERY_MS = 5000;
const NEAR_END_MS = 1500;
/** How long a picture stays paused before its frame number is worth building the frame table for (a quick pause and play costs nothing). */
const FRAME_BUILD_DWELL_MS = 1500;

type FrameLookup = (FrameAnswer & { variableFrameRate?: boolean; ready?: true }) | { ready: false; state: "absent" | "building" | "ready" };

const asFrame = (answer: FrameAnswer & { variableFrameRate?: boolean }): FrameState => ({
  status: "ready", frame: answer.frame, totalFrames: answer.totalFrames, ptsMs: answer.ptsMs, variableFrameRate: answer.variableFrameRate === true,
});

/**
 * Everything the player does to a media element: following its time, seeking by time and by frame, rates (including the
 * temporary one while the right button is held), the watched stretches, and reporting them. The element stays the single
 * source of truth for time; this hook only reads it and writes the commands the user gives.
 */
export function useVideoPlayback(options: Options) {
  const { element, target, url } = options;
  const [playing, setPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(options.durationHintMs);
  const [bufferedMs, setBufferedMs] = useState(0);
  const [ready, setReady] = useState(false);
  const [ended, setEnded] = useState(false);
  const [holding, setHolding] = useState(false);
  const [rewinding, setRewinding] = useState(false);
  const [frame, setFrame] = useState<FrameState>({ status: "idle" });
  const [presentedMs, setPresentedMs] = useState<number | null>(null);
  const [frameVerified, setFrameVerified] = useState<boolean | null>(null);

  const latest = useRef(options);
  latest.current = options;
  const played = useRef<PlayedState>(emptyPlayed());
  const resumeAt = useRef(options.startMs);
  const currentRef = useRef(0);
  const lastUiTimeRef = useRef(0);
  const lastReport = useRef(0);
  const stopAt = useRef<number | null>(null);
  const baseRate = useRef(options.settings.rate);
  /** Whether the video was paused when a hold began: a hold on a paused video ends paused again. */
  const heldFrom = useRef<{ paused: boolean } | null>(null);
  const rewindTimer = useRef<number | null>(null);
  const rewindFrom = useRef<{ playing: boolean } | null>(null);
  const frameChain = useRef<Promise<void>>(Promise.resolve());
  const presented = useRef<number | null>(null);
  const expected = useRef<number | null>(null);
  const frameEpoch = useRef(0);
  /** A frame table this player asked to have built and has not received: it is cancelled when the player goes away. */
  const buildAsked = useRef(false);
  /** The build was asked for by a paused picture, not a frame step: playing again stops it so it does not compete with playback. */
  const autoBuild = useRef(false);
  /** A file whose table could not be built: pausing again does not retry it (a frame step still does), and the reason stays shown. */
  const buildFailure = useRef<{ revisionId: string; message: string } | null>(null);
  /** Frame steps whose lookup has not answered yet: the table they asked for is theirs, a paused picture only waits for it. */
  const stepsInFlight = useRef(0);
  /** The wait before a paused picture asks for the table; cleared by anything that makes the question stale. */
  const dwellTimer = useRef<number | undefined>(undefined);
  const metaSeen = useRef(false);

  const origin = () => latest.current.originMs ?? 0;
  const timeNow = useCallback((): number => (element ? Math.max(0, element.currentTime * 1000 - (latest.current.originMs ?? 0)) : 0), [element]);

  const loaded = useRef(false);
  const flush = useCallback((ended = false) => {
    // Before the file has loaded (and been moved to the place it resumes at) the element says 0, which is not where the viewer is.
    if (!element || !loaded.current) return;
    const drained = drainPlayed(played.current);
    played.current = drained.state;
    lastReport.current = Date.now();
    latest.current.onProgress({ resourceId: latest.current.target.resourceId, revisionId: latest.current.target.revisionId, timeMs: Math.round(timeNow()), ranges: drained.ranges, ended });
  }, [element, timeNow]);

  /**
   * Ask which frame a time is. With `build` false a missing frame table is not built (the answer is "absent"): a jump to a typed
   * time never waits for a read of the whole file. A frame step builds it at once; a paused picture builds it after a short dwell.
   * A build that was stopped (playing again, leaving the video) is not a failure and shows nothing. Without `build`, a table that is
   * already being built answers "building". `own` false waits on a build somebody else started without making it this player's to stop.
   */
  const lookupFrame = useCallback(async (timeMs: number, delta = 0, build = true, own = build): Promise<(FrameAnswer & { variableFrameRate?: boolean }) | "absent" | "building" | null> => {
    if (build && own) buildAsked.current = true;
    const result = await attempt<FrameLookup>("video.frameIndex", { resourceId: target.resourceId, revisionId: target.revisionId, timeMs, delta, ...(build ? {} : { build: false }) });
    if (!result.ok) {
      if (result.error.code === "CANCELLED") {
        // Stopped while the picture still says "working": say nothing instead of working forever; the next pause asks again.
        setFrame((current) => (current.status === "loading" ? { status: "absent" } : current));
        return null;
      }
      if (build) buildFailure.current = { revisionId: target.revisionId, message: result.error.message };
      setFrame({ status: "unavailable", message: result.error.message });
      return null;
    }
    if (result.value && result.value.ready === false && result.value.state === "building") return "building";
    if (!result.value || result.value.ready === false || typeof result.value.frame !== "number" || !Number.isFinite(result.value.frame)) return "absent";
    buildAsked.current = false;
    buildFailure.current = null;
    return result.value as FrameAnswer & { variableFrameRate?: boolean };
  }, [target.resourceId, target.revisionId]);

  /** Stops what the paused picture asked for (playing again, hiding the tab): its build would compete with playback for the disk. */
  const stopOwnBuild = useCallback(() => {
    frameEpoch.current += 1;
    window.clearTimeout(dwellTimer.current);
    if (!autoBuild.current) return;
    autoBuild.current = false;
    buildAsked.current = false;
    const { resourceId, revisionId } = latest.current.target;
    void attempt("video.cancelFrameIndex", { resourceId, revisionId });
  }, []);

  /**
   * Which frame the paused picture is. Called after a seek or a pause; a playing video has no single frame. Without a table, a picture
   * the person can see asks for one once it has stayed paused for a moment: the build runs in the background at low priority, one file
   * at a time, is kept on disk, and stops when the video plays again or its tab is hidden. A table a frame step is already building is
   * waited for, never started or stopped from here. A file whose build failed shows why instead of trying again.
   */
  const refreshFrame = useCallback(async () => {
    if (!element || element.paused === false) return;
    // A jump to a frame has already named its frame; asking again from the old picture would name the wrong one.
    if (expected.current !== null) return;
    const mine = ++frameEpoch.current;
    window.clearTimeout(dwellTimer.current);
    const answer = await lookupFrame(presented.current ?? timeNow(), 0, false);
    if (frameEpoch.current !== mine || answer === null) return;
    if (answer !== "absent" && answer !== "building") { setFrame(asFrame(answer)); return; }
    const revisionId = latest.current.target.revisionId;
    const failed = buildFailure.current;
    if (failed && failed.revisionId === revisionId) {
      setFrame({ status: "unavailable", message: failed.message });
      return;
    }
    // A table that is already being built for a step keeps its "loading" text.
    setFrame((current) => (current.status === "loading" ? current : { status: "absent" }));
    if (latest.current.active === false) return;
    const stillWanted = () => frameEpoch.current === mine && element.paused && expected.current === null
      && latest.current.active !== false && buildFailure.current?.revisionId !== revisionId;
    const ask = async (own: boolean) => {
      if (!stillWanted()) return;
      setFrame((current) => (current.status === "ready" ? current : { status: "loading" }));
      if (own) autoBuild.current = true;
      const built = await lookupFrame(presented.current ?? timeNow(), 0, true, own);
      if (own) autoBuild.current = false;
      if (built === null || built === "absent" || built === "building" || !stillWanted()) return;
      setFrame(asFrame(built));
    };
    // Somebody else's build is waited for at once and left alone; otherwise the picture asks after a short dwell and owns the build.
    if (answer === "building" || stepsInFlight.current > 0) { void ask(false); return; }
    dwellTimer.current = window.setTimeout(() => { void ask(true); }, FRAME_BUILD_DWELL_MS);
  }, [element, lookupFrame, timeNow]);

  // A hidden player stops what its paused picture asked for; shown again, a paused picture asks again.
  const refreshRef = useRef(refreshFrame);
  refreshRef.current = refreshFrame;
  const active = options.active !== false;
  useEffect(() => {
    if (!element) return;
    if (!active) { stopOwnBuild(); return; }
    if (element.paused && loaded.current) void refreshRef.current();
  }, [active, element, stopOwnBuild]);

  // ---- a new source: load, resume, report ----
  // Runs in the same commit that gives the element its address, so it is done before the element can report anything about
  // that address. Run later, it could wipe a quick file's metadata that had already arrived, and the player would never be ready.
  // Shown again after the page was in the background it is the same element with the same source: nothing is loaded again.
  const setUp = useRef<{ element: MpvMedia; url: string | null } | null>(null);
  useLayoutEffect(() => {
    if (!element) return;
    if (setUp.current?.element === element && setUp.current.url === url) return;
    setUp.current = { element, url };
    loaded.current = false;
    setReady(false);
    setEnded(false);
    setPlaying(false);
    setFrame({ status: "idle" });
    frameEpoch.current += 1;
    window.clearTimeout(dwellTimer.current);
    buildFailure.current = null;
    autoBuild.current = false;
    played.current = emptyPlayed();
    metaSeen.current = false;
    if (!url) return;
    resumeAt.current = currentRef.current > 0 ? currentRef.current : latest.current.startMs;
  }, [element, url]);

  // ---- the element's events ----
  useEffect(() => {
    if (!element) return;
    const syncTime = (force = false) => {
      const ms = Math.max(0, element.currentTime * 1000 - origin());
      currentRef.current = ms;
      const now = performance.now();
      if (force || element.paused || element.seeking || now - lastUiTimeRef.current >= TICK_MS) {
        lastUiTimeRef.current = now;
        setCurrentMs(ms);
      }
    };
    const syncBuffer = () => {
      const end = element.buffered.length ? element.buffered.end(element.buffered.length - 1) * 1000 - origin() : 0;
      const next = Math.max(0, end);
      const total = Number.isFinite(element.duration) ? Math.max(0, element.duration * 1000 - origin()) : 0;
      const atEnd = total > 0 && Math.abs(next - total) < 1;
      setBufferedMs((current) => (current !== next && (next === 0 || atEnd || Math.abs(current - next) >= TICK_MS) ? next : current));
    };
    const onMeta = () => {
      metaSeen.current = true;
      loaded.current = true;
      const duration = Number.isFinite(element.duration) ? Math.max(0, element.duration * 1000 - origin()) : latest.current.durationHintMs;
      setDurationMs(duration);
      const at = resumeAt.current;
      if (at > 0 && at < duration - NEAR_END_MS) element.currentTime = (at + origin()) / 1000;
      element.playbackRate = playingRate(heldFrom.current !== null, latest.current.settings);
      element.volume = Math.min(1, Math.max(0, latest.current.settings.volume * (latest.current.volumeFactor ?? 1)));
      element.muted = latest.current.settings.muted;
      // Loading the element again (a new source) pauses it without a pause event: the state follows the element, not the last event.
      setPlaying(!element.paused);
      setReady(true);
      syncTime(true);
      syncBuffer();
      void refreshFrame();
    };
    const onDuration = () => { if (Number.isFinite(element.duration)) setDurationMs(Math.max(0, element.duration * 1000 - origin())); };
    const onTime = () => {
      // mpv emits time-pos per decoded frame; throttle React updates while playing so the player tree does not re-render 24-60 times a second.
      syncTime(false);
      played.current = samplePlayed(played.current, timeNow(), { playing: !element.paused && !element.seeking, rate: element.playbackRate });
      const stop = stopAt.current;
      if (stop !== null && timeNow() >= stop) {
        stopAt.current = null;
        element.pause();
      }
    };
    const onPlay = () => {
      setPlaying(true);
      setEnded(false);
      setFrame({ status: "idle" });
      // A frame number asked for by the paused picture is not wanted any more: stop its build so it does not compete with playback.
      stopOwnBuild();
    };
    const onPause = () => {
      setPlaying(false);
      played.current = closePlayed(played.current);
      syncTime(true);
      flush();
      void refreshFrame();
    };
    // The picture on screen is the old one until the player presents the new one, so it is no longer a position to ask the index about.
    const onSeeking = () => { played.current = closePlayed(played.current); presented.current = null; syncTime(true); };
    const onSeeked = () => {
      syncTime(true);
      flush();
      if (element.paused) void refreshFrame();
    };
    const onEnd = () => {
      setPlaying(false);
      setEnded(true);
      syncTime(true);
      flush(true);
      latest.current.onEnded();
    };
    const onEmptied = () => { if (element.paused) setPlaying(false); };
    // Listeners that were taken off while the page was in the background missed the pause that put it there.
    if (metaSeen.current) { setPlaying(!element.paused); syncTime(true); syncBuffer(); }
    const events: Array<[string, () => void]> = [["loadedmetadata", onMeta], ["durationchange", onDuration], ["timeupdate", onTime], ["play", onPlay], ["pause", onPause], ["seeking", onSeeking], ["seeked", onSeeked], ["ended", onEnd], ["emptied", onEmptied], ["progress", syncBuffer]];
    for (const [name, handler] of events) element.addEventListener(name, handler);
    // A file that is already known (cached, or quick to open) can report its metadata before these listeners exist; the event is not repeated.
    if (!metaSeen.current && element.readyState >= 1) onMeta();
    return () => { for (const [name, handler] of events) element.removeEventListener(name, handler); };
  }, [element, flush, refreshFrame, stopOwnBuild]);

  // ---- a steady beat while playing: the clock, and a progress report every few seconds ----
  useEffect(() => {
    if (!element || !playing) return;
    const timer = window.setInterval(() => {
      if (!element.seeking) {
        const ms = timeNow();
        currentRef.current = ms;
        const now = performance.now();
        if (now - lastUiTimeRef.current >= TICK_MS) {
          lastUiTimeRef.current = now;
          setCurrentMs(ms);
        }
      }
      if (Date.now() - lastReport.current >= REPORT_EVERY_MS) flush();
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [element, playing, flush, timeNow]);

  // ---- the picture the player really presented (also written to the element for tests and diagnostics) ----
  useEffect(() => {
    if (!element || typeof element.requestVideoFrameCallback !== "function") return;
    let handle = 0;
    let stopped = false;
    const onFrame = (_now: number, metadata: { mediaTime: number }) => {
      if (stopped) return;
      // The element's own clock goes on the attribute (diagnostics read it); everything else counts from the start of the file.
      const raw = metadata.mediaTime * 1000;
      const ms = Math.max(0, raw - origin());
      presented.current = ms;
      element.dataset.mediaTime = String(Math.round(raw * 1000) / 1000);
      if (expected.current !== null) {
        setFrameVerified(frameLanded(ms / 1000, expected.current, 1));
        setPresentedMs(ms);
        expected.current = null;
      }
      handle = element.requestVideoFrameCallback(onFrame);
    };
    handle = element.requestVideoFrameCallback(onFrame);
    return () => { stopped = true; element.cancelVideoFrameCallback?.(handle); };
  }, [element, url]);

  // ---- settings written to the element ----
  useEffect(() => {
    if (!element) return;
    element.volume = Math.min(1, Math.max(0, options.settings.volume * (options.volumeFactor ?? 1)));
    element.muted = options.settings.muted;
  }, [element, options.settings.volume, options.settings.muted, options.volumeFactor, url]);
  useEffect(() => {
    baseRate.current = options.settings.rate;
    if (element) element.playbackRate = playingRate(heldFrom.current !== null, { rate: options.settings.rate, holdRate: options.settings.holdRate });
  }, [element, options.settings.rate, options.settings.holdRate, holding, url]);

  // ---- leaving: the last position and the stretch being watched are not lost ----
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const elementRef = useRef(element);
  elementRef.current = element;
  useEffect(() => () => {
    const node = elementRef.current;
    if (!node) return;
    node.pause?.();
    flushRef.current();
  }, []);

  // A frame table this player asked for and did not get is a whole-file read nobody waits for any more: stop it when the video is left.
  useEffect(() => {
    const { resourceId, revisionId } = target;
    return () => {
      // A paused picture waiting to ask for the table does not ask once its video is gone.
      frameEpoch.current += 1;
      window.clearTimeout(dwellTimer.current);
      if (!buildAsked.current) return;
      buildAsked.current = false;
      void attempt("video.cancelFrameIndex", { resourceId, revisionId });
    };
  }, [target.resourceId, target.revisionId]);

  // ---- commands ----
  const play = useCallback(async () => {
    if (!element) return;
    try { await element.play(); } catch { /* an interrupted play (a seek or a source swap) is not an error */ }
  }, [element]);
  const pause = useCallback(() => { element?.pause(); }, [element]);
  const toggle = useCallback(() => {
    if (!element) return;
    if (element.paused) {
      // From the end, play starts again from the beginning.
      if (element.ended || (Number.isFinite(element.duration) && element.currentTime >= element.duration - 0.05)) element.currentTime = origin() / 1000;
      void play();
    } else element.pause();
  }, [element, play]);

  const seekTo = useCallback((ms: number) => {
    if (!element) return;
    const limit = Number.isFinite(element.duration) ? Math.max(0, element.duration * 1000 - origin()) : Number.POSITIVE_INFINITY;
    const at = Math.min(Math.max(0, ms), limit);
    stopAt.current = null;
    expected.current = null;
    element.currentTime = (at + origin()) / 1000;
    currentRef.current = at;
    lastUiTimeRef.current = performance.now();
    setCurrentMs(at);
    setEnded(false);
  }, [element]);
  const seekBy = useCallback((deltaMs: number) => { if (element) seekTo(timeNow() + deltaMs); }, [element, seekTo, timeNow]);

  /** Play from `startMs` and stop at `endMs`, for reviewing a recorded interval. */
  const playRange = useCallback((startMs: number, endMs: number) => {
    seekTo(startMs);
    stopAt.current = endMs;
    void play();
  }, [seekTo, play]);

  /** Move to the frame `delta` away from the one on screen. The first step builds the frame table in the background; later steps are instant. */
  const stepFrame = useCallback((delta: number) => {
    const run = async () => {
      if (!element) return;
      if (!element.paused) element.pause();
      // The step owns the build from here: a paused picture that was waiting for it no longer answers, and playing does not stop it.
      frameEpoch.current += 1;
      window.clearTimeout(dwellTimer.current);
      autoBuild.current = false;
      setFrame((current) => (current.status === "ready" ? current : { status: "loading" }));
      stepsInFlight.current += 1;
      let answer: Awaited<ReturnType<typeof lookupFrame>>;
      try { answer = await lookupFrame(presented.current ?? timeNow(), delta); } finally { stepsInFlight.current -= 1; }
      if (!answer || answer === "absent" || answer === "building") return;
      const at = seekTargetForFrame(answer);
      expected.current = answer.ptsMs;
      element.currentTime = (at + origin()) / 1000;
      currentRef.current = at;
      lastUiTimeRef.current = performance.now();
      setCurrentMs(at);
      setFrame(asFrame(answer));
    };
    const next = frameChain.current.then(run, run);
    frameChain.current = next.catch(() => undefined);
    return next;
  }, [element, lookupFrame, timeNow]);

  /**
   * Jump to a time, landing on the frame that contains it: when the frame table exists it names the frame and the seek goes to the
   * timestamp of that frame. A video playing keeps playing from there. Without a table the jump goes to the time itself at once:
   * a typed time never waits for a table to be built.
   */
  const gotoTime = useCallback((ms: number) => {
    const run = async () => {
      if (!element) return;
      const limit = Number.isFinite(element.duration) ? Math.max(0, element.duration * 1000 - origin()) : Number.POSITIVE_INFINITY;
      const wanted = Math.min(Math.max(0, ms), limit);
      const paused = element.paused;
      const answer = await lookupFrame(wanted, 0, false);
      if (!answer || answer === "absent" || answer === "building") { seekTo(wanted); return; }
      const at = Math.min(seekTargetForFrame(answer), limit);
      stopAt.current = null;
      expected.current = paused ? answer.ptsMs : null;
      element.currentTime = (at + origin()) / 1000;
      currentRef.current = at;
      lastUiTimeRef.current = performance.now();
      setCurrentMs(at);
      setEnded(false);
      if (paused) setFrame(asFrame(answer));
    };
    const next = frameChain.current.then(run, run);
    frameChain.current = next.catch(() => undefined);
    return next;
  }, [element, lookupFrame, seekTo]);

  /** → held: play at the temporary rate until it is let go. A paused video plays while it is held and is paused again after. */
  const holdStart = useCallback(() => {
    if (!element) return;
    // A hold that is still on record (its end was missed) keeps what it saw first; the rate and the state are set every time.
    heldFrom.current ??= { paused: element.paused };
    setHolding(true);
    element.playbackRate = playingRate(true, latest.current.settings);
    if (element.paused) void play();
  }, [element, play]);
  const holdEnd = useCallback(() => {
    const from = heldFrom.current;
    heldFrom.current = null;
    setHolding(false);
    if (!element) return;
    element.playbackRate = clampRate(baseRate.current);
    if (from?.paused) element.pause();
  }, [element]);

  /**
   * ← held: the video goes back by `REWIND_STEP_MS` every `REWIND_TICK_MS` (a video cannot play backward), so the picture follows along as it
   * would paused. A playing video plays on from where it was let go.
   */
  const rewindStop = useCallback((resume: boolean) => {
    if (rewindTimer.current !== null) window.clearInterval(rewindTimer.current);
    rewindTimer.current = null;
    const from = rewindFrom.current;
    rewindFrom.current = null;
    setRewinding(false);
    if (resume && from?.playing) void play();
  }, [play]);
  const rewindStart = useCallback(() => {
    if (!element || rewindTimer.current !== null) return;
    rewindFrom.current = { playing: !element.paused };
    if (!element.paused) element.pause();
    setRewinding(true);
    const back = () => seekTo(Math.max(0, timeNow() - REWIND_STEP_MS));
    back();
    rewindTimer.current = window.setInterval(back, REWIND_TICK_MS);
  }, [element, seekTo, timeNow]);
  const rewindEnd = useCallback(() => rewindStop(true), [rewindStop]);
  // Leaving the player, or a new source, ends a rewind that is still running.
  useEffect(() => () => { if (rewindTimer.current !== null) { window.clearInterval(rewindTimer.current); rewindTimer.current = null; } }, [url]);

  const getExactMs = useCallback(() => currentRef.current, []);

  return {
    playing, currentMs, durationMs, bufferedMs, ready, ended, holding, rewinding, frame, presentedMs, frameVerified,
    play, pause, toggle, seekTo, seekBy, playRange, stepFrame, gotoTime, holdStart, holdEnd, rewindStart, rewindEnd, flush, refreshFrame, getExactMs,
  };
}
