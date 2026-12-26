import { useCallback, useRef, type RefObject } from "react";
import type { DanmakuSettings } from "@manga/contracts/danmaku";
import type { ScreenshotPort } from "../hooks/use-screenshots.tsx";
import type { DanmakuCapture } from "./danmaku-layer.tsx";
import { captureVideoFrame } from "./screenshot-capture.ts";
import { pageInk, shownLines } from "./subtitle-raster.ts";
import type { SubtitleCue, SubtitleStyle } from "./subtitle-model.ts";
import type { MpvMedia } from "./mpv-media.ts";
import type { FrameState } from "./use-video-playback.ts";
import { displayFrame, type SubtitleTrack } from "./video-model.ts";
import type { AudioTrackInfo } from "./video-player.tsx";

export type VideoScreenshotInput = {
  screenshots?: ScreenshotPort;
  element: MpvMedia | null;
  resourceId: string;
  revisionId: string;
  originMs: number;
  audio: AudioTrackInfo[];
  audioIndex: number | undefined;
  defaultAudioIndex: number | undefined;
  frame: FrameState;
  shotSubtitles: boolean;
  subtitleStyle: SubtitleStyle;
  subtitles: {
    tracks: SubtitleTrack[];
    selectedId: string | null;
    secondaryId: string | null;
    cues: SubtitleCue[];
    secondaryCues: SubtitleCue[];
  };
  danmakuOn: boolean;
  danmakuSettings: Pick<DanmakuSettings, "enabled" | "shotWith" | "opacity">;
  danmakuCanvas: RefObject<(() => DanmakuCapture | null) | null>;
};

/** Captures MPV's current frame, with its native subtitles and MANGA's visible danmaku. */
export function useVideoScreenshot(input: VideoScreenshotInput) {
  const shooting = useRef(false);
  const inputRef = useRef(input);
  inputRef.current = input;

  return useCallback(async () => {
    const current = inputRef.current;
    const port = current.screenshots;
    const element = current.element;
    if (!port || !element || shooting.current) return;
    shooting.current = true;
    try {
      const positionMs = Math.max(0, Math.round(element.currentTime * 1000 - current.originMs));
      const comments = current.danmakuOn && current.danmakuSettings.enabled && current.danmakuSettings.shotWith
        ? current.danmakuCanvas.current?.() ?? null : null;
      const track = current.subtitles.tracks.find((entry) => entry.id === current.subtitles.selectedId);
      const second = current.subtitles.secondaryId ? current.subtitles.tracks.find((entry) => entry.id === current.subtitles.secondaryId) : undefined;
      const still = await element.picture(current.shotSubtitles).catch(() => null);
      if (!still) { port.fail("no-frame"); return; }
      const shot = await captureVideoFrame(still.canvas, {
        danmaku: comments ? { ...comments, opacity: current.danmakuSettings.opacity } : null,
        text: current.shotSubtitles ? { main: current.subtitles.cues, second: current.subtitles.secondaryCues, timeMs: positionMs, style: current.subtitleStyle, ink: pageInk() } : null,
      });
      if ("failure" in shot) { port.fail(shot.failure); return; }
      const audio = current.audio.find((entry) => entry.index === (current.audioIndex ?? current.defaultAudioIndex));
      const frame = current.frame.status === "ready" && Number.isFinite(current.frame.frame) ? displayFrame(current.frame.frame) : null;
      const subtitleText = shownLines(current.subtitles.cues, positionMs).join("\n") || still.subtitleText;
      const secondaryText = shownLines(current.subtitles.secondaryCues, positionMs).join("\n") || still.secondaryText;
      const subtitleDrawn = current.shotSubtitles && Boolean(shot.textDrawn || still.subtitleText || still.secondaryText || (track?.native && track.format === null));
      await port.save({
        resourceId: current.resourceId,
        resourceRevisionId: current.revisionId,
        data: shot.data,
        video: {
          positionMs,
          playbackRate: element.playbackRate,
          ...(frame !== null ? { frame } : {}),
          ...(audio ? { audioTrack: [audio.language, audio.title].filter(Boolean).join(" ") || "#" + audio.index } : {}),
          ...(track ? { subtitleTrack: [track.language, track.title].filter(Boolean).join(" ") || track.id, subtitleTrackId: track.id } : {}),
          ...(subtitleText ? { subtitleText } : {}),
          ...(second ? { subtitleSecondaryTrack: [second.language, second.title].filter(Boolean).join(" ") || second.id } : {}),
          ...(secondaryText ? { subtitleSecondaryText: secondaryText } : {}),
          composited: shot.danmakuDrawn ? (subtitleDrawn ? "both" : "danmaku") : (subtitleDrawn ? "subtitles" : "none"),
        },
      });
    } finally {
      shooting.current = false;
    }
  }, []);
}
