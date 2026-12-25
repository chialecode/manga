/**
 * Curated, deduplicated public + ACG/anime fallback trackers (`udp://`, `http://`, `https://` only; zero `wss://`).
 *
 * Security & isolation guarantees:
 * - Strictly disabled when `dht === false` (offline loopback tests, packaged smoke, and benchmarks make zero external requests).
 * - Merged per-torrent inside `RqbitTransferEngine` (NEVER via `rqbit`'s global `--trackers-filename`, which we verified
 *   announces even for BEP 27 `info.private === 1` torrents) so private PT torrents and credentialed magnets never leak.
 */

const ALLOWED_TRACKER_RE = /^(?:https?|udp):\/\//i;

/**
 * Computes deduplicated fallback trackers for a torrent transfer configuration.
 * Returns `[]` whenever `dht === false` so offline loopback tests and benchmarks make zero external network requests.
 */
export function mergeEffectiveTrackers(config: {
  dht?: boolean;
  useDefaultTrackers?: boolean;
  defaultTrackers?: readonly string[];
  customTrackers?: readonly string[];
}): string[] {
  if (config.dht === false) return [];
  const base = config.useDefaultTrackers === false ? [] : config.defaultTrackers ?? [];
  const custom: readonly string[] = config.customTrackers ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...base, ...custom]) {
    const trimmed = raw.trim();
    if (!trimmed || !ALLOWED_TRACKER_RE.test(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Redacts credentials, userinfo, and query parameters (e.g. `?passkey=...`) from a tracker URL before returning it
 * to diagnostic views so private passkeys can never leak to the UI or logs.
 */
export function redactTrackerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const portPart = parsed.port ? `:${parsed.port}` : "";
    const rawPath = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    const safePath = rawPath
      .replace(/\/announce\/[^/]+/gi, "/announce/[redacted]")
      .replace(/\/(?!(?:tracker|torrent|bittorrent|public|open|bt|udp|http|https|php)\/)[A-Za-z0-9_-]{8,}\/announce(?=\/|$)/gi, "/[redacted]/announce")
      .replace(/\/[A-Za-z0-9_-]{24,}(?=\/|$)/g, "/[redacted]");
    return `${parsed.protocol}//${parsed.hostname}${portPart}${safePath}`;
  } catch {
    return trimmed.replace(/:\/\/[^/?#\s@]+@/g, "://[redacted]@").replace(/[?#].*$/, "");
  }
}
