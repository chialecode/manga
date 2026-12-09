import type { ReactNode } from "react";

export type DockRoughcutClipsTabProps = {
  cutId: string;
  projectId: string | null;
  /** Monotonic version counter bumped on clip.changed / roughcut.changed / listsVersion. */
  version: number;
  onAddedToCut?: () => void;
};

/** Placeholder mounted by the Rough Cut right dock until Wave 2 replaces it with the 7-source clip bin. */
export function DockRoughcutClipsTab(_props: DockRoughcutClipsTabProps): ReactNode {
  return null;
}
