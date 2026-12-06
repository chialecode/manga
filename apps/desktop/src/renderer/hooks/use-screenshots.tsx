import { useCallback, useRef, useState, type ReactNode } from "react";
import type { Translator } from "@manga/i18n";
import { attempt } from "../lib/api.ts";
import { autoAddMaterial } from "../lib/materials.ts";
import { PopoutWindow } from "../lib/popout.tsx";
import { AddToMindmapDialog } from "../components/add-to-mindmap.tsx";
import { ScreenshotTargetDialog, type ShotRef } from "../components/screenshot-targets.tsx";
import { TagStrip } from "../dock/tag-picker.tsx";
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
  /** Whether both mindmap and projects modules are active, gating "放进导图". */
  canMindmap?: boolean;
}): { port: ScreenshotPort; dialog: ReactNode } {
  const { i18n, setError, setNotice, contextId, canMindmap = false } = deps;
  const { t } = i18n;
  const [shown, setShown] = useState<{ shot: ShotRef; image: string | null; tags: string[] } | null>(null);
  const [target, setTarget] = useState<"note" | "board" | "mindmap" | null>(null);
  const tagPopoverOpen = useRef(false);
  const holdMindmapEscape = useRef(false);

  const save = useCallback(async (input: ShotInput): Promise<boolean> => {
    const saved = await attempt<{ screenshot: { id: string; title: string; tags?: string[] } }>("screenshot.save", input);
    if (!saved.ok) { setError(t("screenshot.failed", { reason: saved.error.message })); return false; }
    const shot = saved.value.screenshot;
    void autoAddMaterial(contextId, "screenshot", shot.id, shot.title);
    const image = await attempt<{ url: string }>("screenshot.image", { screenshotId: shot.id });
    tagPopoverOpen.current = false;
    holdMindmapEscape.current = false;
    setShown({ shot: { id: shot.id, title: shot.title }, image: image.ok ? image.value.url : null, tags: Array.isArray(shot.tags) ? shot.tags : [] });
    setTarget(null);
    return true;
  }, [setError, contextId, t]);

  const fail = useCallback((failure: CaptureFailure) => {
    setError(t(failure === "no-frame" ? "screenshot.noFrame" : failure === "tainted" ? "screenshot.tainted" : "screenshot.encode"));
  }, [setError, t]);

  const shot = shown?.shot;
  const dialog = shown && shot ? (
    <PopoutWindow
      kind="shot"
      title={t("popout.shot.title", { title: shot.title })}
      closeLabel={t("common.close")}
      onClose={() => { tagPopoverOpen.current = false; holdMindmapEscape.current = false; setShown(null); setTarget(null); }}
      testId="shot-popout"
      focus={false}
      role="region"
      holdEscape={() => tagPopoverOpen.current || holdMindmapEscape.current}
    >
      {target === "mindmap" ? (
        <AddToMindmapDialog
          t={t}
          items={[{ kind: "screenshot", id: shot.id, title: shot.title }]}
          contextId={contextId}
          frame="inline"
          onHoldEscapeChange={(hold) => { holdMindmapEscape.current = hold; }}
          onClose={() => { holdMindmapEscape.current = false; setTarget(null); }}
          onError={(message) => { holdMindmapEscape.current = false; setTarget(null); setError(message); }}
          onDone={(message) => { tagPopoverOpen.current = false; holdMindmapEscape.current = false; setShown(null); setTarget(null); setNotice(message); }}
        />
      ) : target ? (
        <ScreenshotTargetDialog
          t={t}
          shot={shot}
          target={target}
          contextId={contextId}
          frame="inline"
          onClose={() => setTarget(null)}
          onError={(message) => { setTarget(null); setError(message); }}
          onDone={(message) => { tagPopoverOpen.current = false; setShown(null); setTarget(null); setNotice(message); }}
        />
      ) : (
        <div className="shot-popout popout-pad">
          <p className="detail-muted" data-testid="shot-popout-saved">{t("screenshot.saved", { title: shot.title })}</p>
          {shown.image ? <img className="shot-popout-image" data-testid="shot-popout-image" src={shown.image} alt={t("screenshot.thumb")} /> : null}
          <TagStrip
            key={shot.id}
            t={t}
            tags={shown.tags}
            testIdPrefix="shot-popout-tag"
            onOpenChange={(open) => { tagPopoverOpen.current = open; }}
            onChange={async (next) => {
              const res = await attempt<{ screenshot?: { tags?: string[] } }>("screenshot.tags", { screenshotId: shot.id, tags: next });
              if (!res.ok) { setError(res.error.message); return false; }
              const updated = Array.isArray(res.value.screenshot?.tags) ? res.value.screenshot.tags : next;
              setShown((prev) => (prev && prev.shot.id === shot.id ? { ...prev, tags: updated } : prev));
              return true;
            }}
          />
          <div className="shot-popout-actions">
            <button type="button" className="secondary-button" data-testid="shot-popout-folder" onClick={() => void window.manga.reveal(`screenshot:${shot.id}`).then((result) => { if (result.status === "error") setError(result.error?.message); })}>{t("screenshot.openFolder")}</button>
            <button type="button" className="secondary-button" data-testid="shot-popout-note" onClick={() => setTarget("note")}>{t("screenshot.insertNote")}</button>
            <button type="button" className="secondary-button" data-testid="shot-popout-board" onClick={() => setTarget("board")}>{t("screenshot.addBoard")}</button>
            {canMindmap ? (
              <button type="button" className="secondary-button" data-testid="shot-popout-mindmap" onClick={() => setTarget("mindmap")}>{t("mindmap.insert.action")}</button>
            ) : null}
          </div>
        </div>
      )}
    </PopoutWindow>
  ) : null;

  return { port: { save, fail }, dialog };
}
