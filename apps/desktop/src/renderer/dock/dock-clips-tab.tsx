import type { ReactNode } from "react";
import type { SessionRefInput, VideoClipView } from "@manga/contracts";
import type { DockScope } from "../agent-surface.ts";
import type { DockBatchSelection } from "./dock-batch-bar.tsx";
import type { DockCardFocus } from "./dock-shared.tsx";
import type { DockRecordFilterMode } from "./use-scope-records.ts";

export type DockClipsTabProps = {
  dockScope: DockScope;
  filterMode: DockRecordFilterMode;
  selectedTag?: string | null;
  citedKeys: ReadonlySet<string>;
  onCiteToChat: (input: SessionRefInput, label: string) => void;
  recordsVersion: number;
  focusCard?: DockCardFocus | null;
  onFocusConsumed?: (nonce: number) => void;
  onSelectTag?: (tag: string) => void;
  onTagMutated?: () => void;
  batch?: DockBatchSelection;
  onAddToRoughcut?: (clip: VideoClipView) => void;
};

/** Placeholder mounted by the right dock until Wave 2 replaces it with the standalone clips view. */
export function DockClipsTab(_props: DockClipsTabProps): ReactNode {
  return null;
}
