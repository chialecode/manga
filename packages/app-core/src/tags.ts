import { NOTE_TAG_MAX } from "@manga/contracts";
import type { DrizzleStore, Mutation } from "@manga/storage-drizzle";

const RECENT_TAGS_META_KEY = "tags.recent";
const RECENT_TAGS_CAP = 100;
const TAG_CHAR_MAX = 64;

type RecentTagEntry = { tag: string; at: string };

/** Trims, deduplicates, strips blanks, and caps tags identically across notes, screenshots, and recordings (A-154). */
export function normalizeTags(tags: readonly string[] | undefined): string[] {
  if (!tags?.length) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const clean = raw.trim().slice(0, TAG_CHAR_MAX);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= NOTE_TAG_MAX) break;
  }
  return out;
}

/** Safely parses a SQLite `tags_json` column into a string array. */
export function parseTagsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  } catch {
    return [];
  }
}

/** Reads the MRU tag history stored in `schema_meta['tags.recent']`. */
function readRecentEntries(store: DrizzleStore): RecentTagEntry[] {
  const raw = store.getMeta(RECENT_TAGS_META_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: RecentTagEntry[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const tag = typeof (item as { tag?: unknown }).tag === "string" ? (item as { tag: string }).tag.trim() : "";
      const at = typeof (item as { at?: unknown }).at === "string" ? (item as { at: string }).at : "";
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      out.push({ tag, at });
      if (out.length >= RECENT_TAGS_CAP) break;
    }
    return out;
  } catch {
    return [];
  }
}

/** Returns `tag -> 0-based MRU rank` (smaller rank = more recently used). */
export function readRecentTagRank(store: DrizzleStore): Map<string, number> {
  const entries = readRecentEntries(store);
  const rank = new Map<string, number>();
  entries.forEach((entry, index) => rank.set(entry.tag, index));
  return rank;
}

/** Computes the next MRU JSON payload with `tags` bumped to the front (most recently used first). */
function nextRecentEntriesJson(store: DrizzleStore, tags: readonly string[], now: string): string | null {
  const normalized = normalizeTags(tags);
  if (normalized.length === 0) return null;
  const existing = readRecentEntries(store);
  const bumped = new Set(normalized);
  // Keep newly added tags at the front in their supplied order (latest-added tags sit first when passed last-first or as added).
  const merged: RecentTagEntry[] = [
    ...normalized.map((tag) => ({ tag, at: now })),
    ...existing.filter((entry) => !bumped.has(entry.tag)),
  ].slice(0, RECENT_TAGS_CAP);
  return JSON.stringify(merged);
}

/** Returns a `Mutation` that updates `schema_meta['tags.recent']` atomically inside `store.commit(...)`. */
export function recentTagsMutation(store: DrizzleStore, tags: readonly string[], now = new Date().toISOString()): Mutation | null {
  const nextJson = nextRecentEntriesJson(store, tags, now);
  if (!nextJson) return null;
  return {
    sql: "INSERT INTO schema_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    params: [RECENT_TAGS_META_KEY, nextJson],
  };
}

/** Persists `tags` to the front of `schema_meta['tags.recent']` immediately (for services using direct SQLite transactions). */
export function recordRecentTags(store: DrizzleStore, tags: readonly string[], now = new Date().toISOString()): void {
  const nextJson = nextRecentEntriesJson(store, tags, now);
  if (!nextJson) return;
  store.setMeta(RECENT_TAGS_META_KEY, nextJson);
}

/**
 * Returns the tags newly added compared to `previous`, in reverse order so the newest tag in the array lands at index 0 of MRU.
 */
export function addedTagsOf(previous: readonly string[], next: readonly string[]): string[] {
  const prevSet = new Set(previous);
  return next.filter((tag) => !prevSet.has(tag)).reverse();
}

/**
 * Lists tags ordered by MRU recency (`schema_meta['tags.recent']`) first, followed by live tags already present across
 * notes, screenshots, and recordings (sorted by usage frequency DESC, then `localeCompare`).
 */
export function listRecentTags(store: DrizzleStore, limit = 30): string[] {
  const cap = Math.max(1, Math.min(100, Math.floor(limit)));
  const mru = readRecentEntries(store).map((entry) => entry.tag);
  const counts = new Map<string, number>();
  const bumpFrom = (rows: Array<{ tags_json?: string | null }>) => {
    for (const row of rows) {
      for (const tag of parseTagsJson(row.tags_json)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
  };
  bumpFrom(store.sqlite.prepare("SELECT tags_json FROM content_objects WHERE type = 'notes.document' AND deleted_at IS NULL AND tags_json != '[]'").all() as Array<{ tags_json: string }>);
  bumpFrom(store.sqlite.prepare("SELECT tags_json FROM screenshots WHERE tags_json != '[]'").all() as Array<{ tags_json: string }>);
  bumpFrom(store.sqlite.prepare("SELECT tags_json FROM capture_sessions WHERE tags_json != '[]'").all() as Array<{ tags_json: string }>);

  const seen = new Set<string>();
  const result: string[] = [];
  for (const tag of mru) {
    if (seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
    if (result.length >= cap) return result;
  }
  const rest = [...counts.entries()]
    .filter(([tag]) => !seen.has(tag))
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], "zh-Hans-CN"));
  for (const [tag] of rest) {
    result.push(tag);
    if (result.length >= cap) break;
  }
  return result;
}
