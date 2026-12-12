/**
 * Curated, deduplicated public + ACG/anime fallback trackers (`udp://`, `http://`, `https://` only; zero `wss://`).
 *
 * Security & isolation guarantees:
 * - Strictly disabled when `dht === false` (offline loopback tests, packaged smoke, and benchmarks make zero external requests).
 * - Merged per-torrent inside `RqbitTransferEngine` (NEVER via `rqbit`'s global `--trackers-filename`, which we verified
 *   announces even for BEP 27 `info.private === 1` torrents) so private PT torrents and credentialed magnets never leak.
 */

const ALLOWED_TRACKER_RE = /^(?:https?|udp):\/\//i;

export const DEFAULT_PUBLIC_TRACKERS: readonly string[] = [
  // Core high-uptime public UDP trackers
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://exodus.desync.com:6969/announce",
  "udp://open.demonii.com:1337/announce",
  "udp://tracker.tiny-vps.com:6969/announce",
  "udp://tracker.dler.org:6969/announce",
  "udp://explodie.org:6969/announce",
  "udp://tracker.moeking.me:6969/announce",
  "udp://tracker.theoks.net:6969/announce",
  "udp://tracker.bittor.pw:1337/announce",
  "udp://tracker.srv00.com:6969/announce",
  "udp://tracker.fnix.xyz:6969/announce",
  "udp://tracker-udp.gbitt.info:80/announce",
  "udp://tracker.filemail.com:6969/announce",
  "udp://tracker.dump.cl:6969/announce",
  "udp://tracker.qu.ax:6969/announce",
  "udp://tracker.tryhackx.org:6969/announce",
  "udp://tracker.0x7c0.com:6969/announce",
  "udp://tracker.ccp.ovh:6969/announce",
  "udp://tracker.t-rb.org:6969/announce",
  "udp://tracker.therarbg.to:6969/announce",
  "udp://p4p.arenabg.com:1337/announce",
  "udp://tracker.openbittorrent.com:6969/announce",
  "udp://tracker.dler.com:6969/announce",
  "udp://open.dstud.io:6969/announce",
  "udp://www.torrent.eu.org:451/announce",
  "udp://bandito.byterunner.io:6969/announce",
  "udp://tracker.altrosky.nl:6969/announce",
  "udp://tracker.corpscorp.online:80/announce",
  "udp://retracker01-msk-virt.corbina.net:80/announce",
  "udp://tracker.skyts.net:6969/announce",
  "udp://tracker.lelux.fi:6969/announce",
  "udp://tracker.eddie4.nl:6969/announce",
  "udp://tracker.pomf.se:80/announce",
  "udp://tracker.ipv6tracker.ru:6969/announce",
  // Public HTTP/HTTPS trackers
  "http://tracker.opentrackr.org:1337/announce",
  "https://tracker.tamersunion.org:443/announce",
  "https://tracker.gbitt.info:443/announce",
  "http://tracker.gbitt.info:80/announce",
  "https://tracker.yemekyedim.com:443/announce",
  "https://tracker.renfei.net:443/announce",
  "http://tracker.renfei.net:8080/announce",
  "https://tracker.moeking.me:443/announce",
  "http://tracker.dler.org:6969/announce",
  "http://bt1.archive.org:6969/announce",
  "http://bt2.archive.org:6969/announce",
  // Dedicated ACG / Anime (DMHY, Bangumi, Nyaa, ACG.RIP, ACGNX) trackers
  "http://t.acg.rip:6699/announce",
  "https://tr.bangumi.moe:9696/announce",
  "http://tr.bangumi.moe:6969/announce",
  "http://open.acgnxtracker.com:80/announce",
  "https://open.acgnxtracker.com:443/announce",
  "http://nyaa.tracker.wf:7777/announce",
  "http://t.nyaatracker.com:80/announce",
  "https://t.nyaatracker.com:443/announce",
  "http://share.camoe.cn:8080/announce",
  "http://tracker.acgnx.se:80/announce",
  "udp://tracker.acgnx.se:80/announce",
];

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
  const base: readonly string[] = config.defaultTrackers !== undefined
    ? config.defaultTrackers
    : (config.useDefaultTrackers === false ? [] : DEFAULT_PUBLIC_TRACKERS);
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
