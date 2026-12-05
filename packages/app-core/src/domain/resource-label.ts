/**
 * Readable display naming for episode/volume/chapter resources, decoupled from physical filenames.
 * Physical filenames remain secondary hover details while lists show `作品名 · 第 N 集` when an ordinal exists.
 */
export type ResourceLabelInput = {
  resourceTitle?: string | null;
  workTitle?: string | null;
  ordinalLabel?: string | null;
  includeWorkTitle?: boolean;
};

export type RecordingLabelInput = {
  workTitle?: string | null;
  resourceLabel?: string | null;
  createdAt?: string | null;
};

/**
 * Formats a resource's display title:
 * - With `ordinalLabel`: `作品名 · 第 N 集` (or `第 N 集` when `includeWorkTitle === false`, or when `workTitle` is absent / duplicates `ordinalLabel`).
 * - Without `ordinalLabel`: falls back cleanly to `resourceTitle` verbatim (or `workTitle` if `resourceTitle` is blank), never emitting a dangling separator.
 */
export function formatResourceDisplayName(input: ResourceLabelInput): string {
  const ordinal = input.ordinalLabel?.trim() ?? "";
  const work = input.workTitle?.trim() ?? "";
  const raw = input.resourceTitle?.trim() ?? "";
  if (ordinal) {
    if (input.includeWorkTitle === false || !work || work === ordinal) return ordinal;
    return `${work} · ${ordinal}`;
  }
  return raw || work;
}

/**
 * Formats a recording's display name consistently across the right dock, conversation `@` refs,
 * whiteboards, mind maps, project materials, and project package snapshots:
 * - With work and/or resource/episode labels: `作品名 · 第 N 集` (deduplicating when equal, or whichever part exists).
 * - Otherwise (e.g. a free recording without a work or resource): `录音 YYYY-MM-DD HH:mm` (never the raw ISO string),
 *   falling back to `录音` when no timestamp is available.
 */
export function formatRecordingDisplayName(input: RecordingLabelInput): string {
  const work = input.workTitle?.trim() ?? "";
  const resource = input.resourceLabel?.trim() ?? "";
  if (work && resource) {
    return work === resource ? work : `${work} · ${resource}`;
  }
  if (work) return work;
  if (resource) return resource;
  const stamp = (input.createdAt?.trim() ?? "").slice(0, 16).replace("T", " ").trim();
  return stamp ? `录音 ${stamp}` : "录音";
}
