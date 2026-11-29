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
