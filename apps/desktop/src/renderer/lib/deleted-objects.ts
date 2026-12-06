const MAX_TRACKED = 200;
const deleted = new Set<string>();

const keyOf = (kind: string, id: string) => `${kind}:${id}`;

/**
 * Remembers creative objects deleted during this window session so an unmounting view
 * (such as `DraftView`'s unmount flush) skips writing back to a deleted object regardless
 * of `onNotice` listener registration order.
 */
export function markObjectDeleted(kind: string, id: string): void {
  if (!kind || !id) return;
  const key = keyOf(kind, id);
  deleted.delete(key);
  deleted.add(key);
  if (deleted.size > MAX_TRACKED) {
    const oldest = deleted.values().next().value;
    if (oldest !== undefined) deleted.delete(oldest);
  }
}

export function isObjectDeleted(kind: string, id: string): boolean {
  return Boolean(kind && id) && deleted.has(keyOf(kind, id));
}

/** Clears tracked deletions between tests so static fixture ids do not leak across cases. */
export function resetDeletedObjects(): void {
  deleted.clear();
}
