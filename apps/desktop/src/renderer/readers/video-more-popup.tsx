import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import type { Translator } from "@manga/i18n";
import { Popup } from "../components/popup.tsx";
import { MatchLink } from "./match-link.tsx";

type T = Translator["t"];

/**
 * The bar's "…" panel: only what a narrow bar cannot hold (its menus) and the offer to match the work. Seeking and frame steps are keys
 * (←/→, `,`/`.`), and A–B marks are keys (I/O) or the right-click menu (A-147); nothing of playback lives here.
 */
export function VideoMorePopup(props: {
  t: T;
  anchor: RefObject<HTMLElement | null>;
  menus: ReactNode;
  onMatch?: () => void;
  onClose: () => void;
}) {
  const { t } = props;
  const boxRef = useRef<HTMLDivElement>(null);

  // Keep native top-layer anchor positioning above the legacy absolute rules on `.video-more-panel`.
  useLayoutEffect(() => {
    const node = boxRef.current;
    if (!node) return;
    node.style.position = "fixed";
    node.style.inset = "auto";
  }, []);

  return (
    <Popup
      anchor={props.anchor}
      boxRef={boxRef}
      onClose={props.onClose}
      placement="above"
      align="end"
      role="group"
      label={t("video.more")}
      className="video-more-panel"
      testId="video-more-panel"
    >
      <div className="video-row">
        {props.menus}
        <MatchLink label={t("match.fromReader")} onMatch={props.onMatch} />
      </div>
    </Popup>
  );
}
