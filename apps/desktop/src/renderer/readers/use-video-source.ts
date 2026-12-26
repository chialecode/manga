import { useCallback, useEffect, useRef, useState } from "react";
import { attempt } from "../lib/api.ts";

export type CopySummary = {
  id: string;
  revisionId: string;
  reason: string;
  state: "queued" | "running" | "ready" | "failed";
  audioStreamIndex: number | null;
  progress: number;
  bytes: number | null;
  encoder: string | null;
  error: { code: string; message: string } | null;
  timestampCheck: { originalFrames: number; copyFrames: number; maxDriftMs: number; ok: boolean } | null;
  createdAt: string;
};

export type SourceState =
  | { phase: "loading" }
  | { phase: "ready"; url: string; via: "original" | "play_copy"; startMs: number; mediaType: string; copyId?: string; decision: "direct"; reasons: string[] }
  | { phase: "building"; copy: CopySummary }
  | { phase: "failed"; message: string; code?: string; canForceCopy: boolean }
  | { phase: "missing" };

const POLL_MS = 1000;
type Handle = { url: string; mediaType: string; startMs: number; copyId?: string };

/** libmpv opens the opaque original file handle directly. FFmpeg copies remain available for an explicit recovery request. */
export function useVideoSource(target: { resourceId: string; revisionId: string } | null, audioStreamIndex: number | undefined) {
  const [state, setState] = useState<SourceState>({ phase: "loading" });
  const epoch = useRef(0);
  const targetRef = useRef(target);
  targetRef.current = target;
  const audioRef = useRef(audioStreamIndex);
  audioRef.current = audioStreamIndex;

  const openHandle = useCallback(async (mine: number, source: "original" | "play_copy", copyId?: string): Promise<boolean> => {
    const current = targetRef.current;
    if (!current) return false;
    const handle = await attempt<Handle>("video.handle", { resourceId: current.resourceId, revisionId: current.revisionId, source, ...(copyId ? { copyId } : {}) });
    if (epoch.current !== mine) return true;
    if (!handle.ok) {
      setState(handle.error.code === "NOT_FOUND" ? { phase: "missing" } : { phase: "failed", message: handle.error.message, code: handle.error.code, canForceCopy: false });
      return true;
    }
    setState({
      phase: "ready", url: handle.value.url, via: source, startMs: handle.value.startMs ?? 0, mediaType: handle.value.mediaType,
      ...(handle.value.copyId ? { copyId: handle.value.copyId } : {}), decision: "direct", reasons: [],
    });
    return true;
  }, []);

  const resolve = useCallback(async () => {
    if (!targetRef.current) return;
    const mine = ++epoch.current;
    setState({ phase: "loading" });
    await openHandle(mine, "original");
  }, [openHandle]);

  const resolvedKey = useRef("");
  const stateRef = useRef(state);
  stateRef.current = state;
  const key = target ? target.resourceId + ":" + target.revisionId : "";
  useEffect(() => {
    if (key && (resolvedKey.current !== key || stateRef.current.phase === "loading")) {
      resolvedKey.current = key;
      void resolve();
    }
    return () => { epoch.current += 1; };
  }, [key, resolve]);

  const createCopy = useCallback(async () => {
    const current = targetRef.current;
    if (!current) return;
    const mine = ++epoch.current;
    const result = await attempt<{ copy: CopySummary }>("video.playCopy", {
      action: "create", resourceId: current.resourceId, revisionId: current.revisionId, hardwareHevc: false,
      ...(audioRef.current !== undefined ? { audioStreamIndex: audioRef.current } : {}),
      reason: "unsupported_video",
    });
    if (epoch.current !== mine) return;
    if (!result.ok) {
      setState({ phase: "failed", message: result.error.message, code: result.error.code, canForceCopy: false });
      return;
    }
    setState(result.value.copy.state === "ready" ? { phase: "loading" } : { phase: "building", copy: result.value.copy });
    if (result.value.copy.state === "ready") await openHandle(mine, "play_copy", result.value.copy.id);
  }, [openHandle]);

  const cancelCopy = useCallback(async () => {
    const current = targetRef.current;
    if (!current) return;
    const mine = ++epoch.current;
    await attempt("video.playCopy", { action: "cancel", resourceId: current.resourceId, revisionId: current.revisionId });
    if (epoch.current === mine) await resolve();
  }, [resolve]);
  const removeCopy = useCallback(async () => {
    const current = targetRef.current;
    if (!current) return;
    const mine = ++epoch.current;
    await attempt("video.playCopy", { action: "remove", resourceId: current.resourceId, revisionId: current.revisionId });
    if (epoch.current === mine) await resolve();
  }, [resolve]);

  const buildingId = state.phase === "building" ? state.copy.id : null;
  useEffect(() => {
    if (!buildingId) return;
    let stopped = false;
    const poll = async () => {
      const current = targetRef.current;
      if (!current || stopped) return;
      const mine = epoch.current;
      const status = await attempt<{ copies: CopySummary[] }>("video.playCopy", { action: "status", resourceId: current.resourceId, revisionId: current.revisionId });
      if (stopped || epoch.current !== mine || !status.ok) return;
      const copy = status.value.copies.find((item) => item.id === buildingId);
      if (!copy) { await resolve(); return; }
      if (copy.state === "ready") { await openHandle(mine, "play_copy", copy.id); return; }
      if (copy.state === "failed") { setState({ phase: "failed", message: copy.error?.message ?? "", code: copy.error?.code, canForceCopy: false }); return; }
      setState({ phase: "building", copy });
    };
    const timer = window.setInterval(() => void poll(), POLL_MS);
    const off = window.manga.onNotice?.((notice) => { if (notice.topic === "job.changed") void poll(); });
    return () => { stopped = true; window.clearInterval(timer); off?.(); };
  }, [buildingId, resolve, openHandle]);

  const reportMediaError = useCallback((code: number | null, message: string) => {
    const current = stateRef.current;
    if (current.phase === "ready") setState({ phase: "failed", message, code: code === null ? undefined : "MPV_" + code, canForceCopy: current.via === "original" });
  }, []);

  return { state, resolve, createCopy, cancelCopy, removeCopy, reportMediaError };
}
