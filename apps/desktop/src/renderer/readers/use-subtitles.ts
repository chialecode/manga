import { useEffect, useRef, useState } from "react";
import { attempt, messageOf } from "../lib/api.ts";
import type { MpvMedia } from "./mpv-media.ts";
import { pickSubtitleTrack, type SubtitleTrack } from "./video-model.ts";
import { parseSubtitleCues, type SubtitleCue, type SubtitleStyle } from "./subtitle-model.ts";

export type SubtitleStatus = "none" | "loading" | "ready" | "failed";
type Target = { resourceId: string; revisionId: string };
type Facts = { renderer: "none" | "mpv" | "text"; defaultFont: string; missingFonts: string[] | null };
const NO_FACTS: Facts = { renderer: "none", defaultFont: "-", missingFonts: [] };
const MPV_FACTS: Facts = { renderer: "mpv", defaultFont: "Noto Sans SC", missingFonts: null };
const TEXT_FACTS: Facts = { renderer: "text", defaultFont: "-", missingFonts: [] };
const isText = (track?: SubtitleTrack) => track?.format === "srt" || track?.format === "vtt";

/** Match embedded streams by FFmpeg index. Sidecars are opened only through the resource's authorized handle. */
export function useSubtitles(input: { target: Target | null; video: MpvMedia | null; ready: boolean; style: SubtitleStyle; preferredId?: string | null }) {
  const { target, video, ready, preferredId, style } = input;
  const resourceId = target?.resourceId;
  const revisionId = target?.revisionId;
  const [tracks, setTracks] = useState<SubtitleTrack[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [secondaryId, setSecondaryId] = useState<string | null>(null);
  const [status, setStatus] = useState<SubtitleStatus>("none");
  const [message, setMessage] = useState("");
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [secondaryCues, setSecondaryCues] = useState<SubtitleCue[]>([]);
  const preferred = useRef(preferredId);
  preferred.current = preferredId;

  useEffect(() => {
    setTracks([]);
    setSelectedId(null);
    setSecondaryId(null);
    if (!resourceId || !revisionId || !video || !ready) return;
    let stale = false;
    void attempt<{ subtitles: SubtitleTrack[] }>("video.subtitles", { resourceId, revisionId }).then((result) => {
      if (stale || !result.ok) return;
      const available = result.value.subtitles.map((track) => ({
        ...track,
        native: track.format !== null || video.tracks.some((entry) => entry.type === "sub" && entry.streamIndex === track.streamIndex),
      }));
      setTracks(available);
      setSelectedId(pickSubtitleTrack(available.filter((track) => track.native), preferred.current)?.id ?? null);
    });
    return () => { stale = true; };
  }, [resourceId, revisionId, video, ready]);

  useEffect(() => {
    if (!video || !ready) return;
    void video.control({ kind: "style", font: style.font, sizePct: style.sizePct, outline: style.outline, standard: style.assStyle === "standard", inside: style.placement === "inside", liftPct: 5 }).catch(() => undefined);
  }, [video, ready, style]);

  useEffect(() => {
    setStatus("none");
    setMessage("");
    setCues([]);
    setSecondaryCues([]);
    if (!video || !ready || !resourceId || !revisionId) return;
    let stale = false;
    const apply = async (id: string | null, kind: "subtitle" | "secondary") => {
      const track = tracks.find((item) => item.id === id);
      if (!track) { await video.control({ kind, value: null }); return; }
      // MANGA applies its GY/T bilingual text layout to SRT and WebVTT. ASS and image subtitles stay in libmpv.
      if (isText(track)) {
        await video.control({ kind, value: null });
        const handle = await attempt<{ url: string }>("video.subtitleHandle", { resourceId, revisionId, trackId: track.id });
        if (stale) return;
        if (!handle.ok) throw handle.error;
        const response = await fetch(handle.value.url);
        if (!response.ok) throw new Error("Subtitle file could not be read");
        const lines = parseSubtitleCues(await response.text());
        if (!stale) (kind === "subtitle" ? setCues : setSecondaryCues)(lines);
        return;
      }
      let nativeId = track.source === "embedded" ? video.tracks.find((entry) => entry.type === "sub" && entry.streamIndex === track.streamIndex)?.id ?? null : null;
      // The recovery copy can omit embedded ASS. Load the authorized ASS extract the same way as an external file.
      if (nativeId === null && track.format === "ass") {
        const handle = await attempt<{ url: string }>("video.subtitleHandle", { resourceId, revisionId, trackId: track.id });
        if (stale) return;
        if (!handle.ok) throw handle.error;
        const result = await video.control({ kind: "sidecar", url: handle.value.url });
        if (typeof result === "number") nativeId = result;
      }
      if (stale) return;
      if (nativeId === null) throw new Error("libmpv could not open the subtitle track");
      await video.control({ kind, value: nativeId });
    };
    if (selectedId || secondaryId) setStatus("loading");
    void (async () => {
      await apply(selectedId, "subtitle");
      if (!stale) await apply(secondaryId, "secondary");
      if (!stale && (selectedId || secondaryId)) setStatus("ready");
    })().catch((error: unknown) => {
      if (!stale) { setStatus("failed"); setMessage(messageOf(error)); }
    });
    return () => { stale = true; };
  }, [video, ready, resourceId, revisionId, tracks, selectedId, secondaryId]);

  function select(id: string | null) {
    setSelectedId(id);
    if (id && id === secondaryId) setSecondaryId(null);
  }
  function selectSecondary(id: string | null) { setSecondaryId(id === selectedId ? null : id); }
  return { tracks, selectedId, secondaryId, status, message, cues, secondaryCues, facts: selectedId ? (isText(tracks.find((track) => track.id === selectedId)) ? TEXT_FACTS : MPV_FACTS) : secondaryId ? TEXT_FACTS : NO_FACTS, select, selectSecondary };
}
