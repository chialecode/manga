import { useCallback, useState, type ReactNode } from "react";
import type { Translator } from "@manga/i18n";
import { attempt } from "../lib/api.ts";
import { autoAddMaterial } from "../lib/materials.ts";
import { PopoutWindow } from "../lib/popout.tsx";
import { ScreenshotTargetDialog, type ShotRef } from "../components/screenshot-targets.tsx";
import type { CaptureFailure } from "../readers/screenshot-capture.ts";

export type ShotInput = {
  resourceId: string;
  resourceRevisionId?: string;
  data: string;
  video?: { positionMs: number; frame?: number; playbackRate?: number; audioTrack?: string; subtitleTrack?: string; subtitleTrackId?: string; subtitleText?: string; subtitleSecondaryTrack?: string; subtitleSecondaryText?: string; composited?: "none" | "subtitles" | "danmaku" | "both" };
  comic?: { pageId: string; pageLabel?: string; pageIndex?: number; spreadPageIds?: string[]; direction?: "ltr" | "rtl" | "vertical"; region?: { x: number; y: number; width: number; height: number } };
};

/** What a reader is handed to take a screenshot with: the save, and the way to tell the person a picture could not be taken. */
export type ScreenshotPort = {
  save: (input: ShotInput) => Promise<boolean>;
  fail: (failure: CaptureFailure) => void;
};

/**
 * Screenshots from the readers (NOTE-05). A saved picture shows in a tool window of its own (A-149), with what can be done with it: open its
 * folder, put it in a note, put it on a whiteboard. The window can be moved anywhere and opens where it was left; it leaves the keys with the
 * picture, and the next picture taken takes its place. The picture itself is already in the folder of its work when the window shows it.
 */
export function useScreenshots(deps: {
  i18n: Translator;
  setError: (message?: string) => void;
  setNotice: (message?: string) => void;
  /** The context the readers on screen belong to: a picture taken there becomes a material of the project. */
  contextId: string | null;
}): { port: ScreenshotPort; dialog: ReactNode } {
  const { i18n, setError, setNotice, contextId } = deps;
  const { t } = i18n;
  const [shown, setShown] = useState<{ shot: ShotRef; image: string | null } | null>(null);
  const [target, setTarget] = useState<"note" | "board" | null>(null);

  const save = useCallback(async (input: ShotInput): Promise<boolean> => {
    const saved = await attempt<{ screenshot: { id: string; title: string } }>("screenshot.save", input);
    if (!saved.ok) { setError(t("screenshot.failed", { reason: saved.error.message })); return false; }
    const shot = saved.value.screenshot;
    void autoAddMaterial(contextId, "screenshot", shot.id, shot.title);
    const image = await attempt<{ url: string }>("screenshot.image", { screenshotId: shot.id });
    setShown({ shot: { id: shot.id, title: shot.title }, image: image.ok ? image.value.url : null });
    setTarget(null);
    return true;
  }, [setError, contextId]);

  const fail = useCallback((failure: CaptureFailure) => {
    setError(t(failure === "no-frame" ? "screenshot.noFrame" : failure === "tainted" ? "screenshot.tainted" : "screenshot.encode"));
  }, [setError, t]);

  const shot = shown?.shot;
  const dialog = shown && shot ? (
    <PopoutWindow
      kind="shot"
      title={t("popout.shot.title", { title: shot.title })}
      closeLabel={t("common.close")}
      onClose={() => { setShown(null); setTarget(null); }}
      testId="shot-popout"
      focus={false}
      role="region"
    >
      {target ? (
        <ScreenshotTargetDialog
          t={t}
          shot={shot}
          target={target}
          contextId={contextId}
          frame="inline"
          onClose={() => setTarget(null)}
          onError={(message) => { setTarget(null); setError(message); }}
          onDone={(message) => { setShown(null); setTarget(null); setNotice(message); }}
        />
      ) : (
        <div className="shot-popout popout-pad">
          <p className="detail-muted" data-testid="shot-popout-saved">{t("screenshot.saved", { title: shot.title })}</p>
          {shown.image ? <img className="shot-popout-image" data-testid="shot-popout-image" src={shown.image} alt={t("screenshot.thumb")} /> : null}
          <div className="shot-popout-actions">
            <button type="button" className="secondary-button" data-testid="shot-popout-folder" onClick={() => void window.manga.reveal(`screenshot:${shot.id}`).then((result) => { if (result.status === "error") setError(result.error?.message); })}>{t("screenshot.openFolder")}</button>
            <button type="button" className="secondary-button" data-testid="shot-popout-note" onClick={() => setTarget("note")}>{t("screenshot.insertNote")}</button>
            <button type="button" className="secondary-button" data-testid="shot-popout-board" onClick={() => setTarget("board")}>{t("screenshot.addBoard")}</button>
          </div>
        </div>
      )}
    </PopoutWindow>
  ) : null;

  return { port: { save, fail }, dialog };
}
