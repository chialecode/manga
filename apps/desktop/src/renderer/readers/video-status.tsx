import type { Translator } from "@manga/i18n";
import type { SourceState } from "./use-video-source.ts";

type T = Translator["t"];

/** Reports source or decoding errors and shows progress for a requested recovery copy. */
export function VideoStatus(props: {
  t: T;
  state: SourceState;
  onCancelCopy: () => void;
  onRetry: () => void;
  onForceCopy: () => void;
  onRepair: () => void;
}) {
  const { t, state } = props;
  switch (state.phase) {
    case "ready":
      return null;
    case "loading":
      return <p className="video-status" role="status" data-testid="video-loading">{t("video.loading")}</p>;
    case "missing":
      return (
        <div className="video-status" role="alert" data-testid="video-missing">
          <p>{t("video.missing")}</p>
          <button type="button" className="secondary-button" data-testid="video-repair" onClick={props.onRepair}>{t("reading.sourceRepair")}</button>
        </div>
      );
    case "failed":
      return (
        <div className="video-status" role="alert" data-testid="video-failed">
          <p>{t("video.failed", { message: state.message || state.code || "" })}</p>
          <div className="video-status-actions">
            <button type="button" className="secondary-button" data-testid="video-retry" onClick={props.onRetry}>{t("video.retry")}</button>
            {state.canForceCopy ? <button type="button" className="secondary-button" data-testid="video-force-copy" onClick={props.onForceCopy}>{t("video.forceCopy")}</button> : null}
          </div>
        </div>
      );
    case "building": {
      const percent = Math.round(Math.max(0, Math.min(1, state.copy.progress)) * 100);
      return (
        <div className="video-status" role="status" data-testid="video-building" data-state={state.copy.state}>
          <p>{t("video.building", { percent })}</p>
          <progress max={100} value={percent} aria-label={t("video.building", { percent })} />
          <div className="video-status-actions">
            <button type="button" className="secondary-button" data-testid="video-cancel-copy" onClick={props.onCancelCopy}>{t("video.cancelCopy")}</button>
          </div>
        </div>
      );
    }
  }
}
