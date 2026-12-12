import type { SourceExtractSpec } from "@manga/contracts";
import { base32ToHex } from "../rqbit/bencode.ts";

/** Collapses whitespace and strips control characters so only safe plain text crosses to the renderer. */
export function cleanText(raw: string | null | undefined, max = 512): string {
  if (!raw) return "";
  return raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

const SIZE_UNITS: Record<string, number> = {
  b: 1,
  k: 1024,
  kb: 1024,
  kib: 1024,
  m: 1024 ** 2,
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  g: 1024 ** 3,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  t: 1024 ** 4,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
};

/** Parses human-readable sizes like `512.3MB`, `1.45 GB`, or `800 KB` into integer bytes. */
export function parseSizeToBytes(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = /^\s*(\d+(?:\.\d+)?)\s*(b|kib|kb|k|mib|mb|m|gib|gb|g|tib|tb|t)\s*$/i.exec(raw.replace(/,/g, ""));
  if (!match) return null;
  const amount = Number(match[1]);
  const factor = SIZE_UNITS[match[2]!.toLowerCase()];
  if (!Number.isFinite(amount) || !factor || amount < 0) return null;
  return Math.round(amount * factor);
}

/** Parses non-negative integer counts (e.g. seeders/leechers/completed); `-` or empty yields null. */
export function parseCountInt(raw: string | null | undefined): number | null {
  const cleaned = cleanText(raw, 32).replace(/,/g, "");
  if (!cleaned || !/^\d+$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isSafeInteger(value) ? value : null;
}

/** Parses DMHY-style UTC+8 timestamps (`2026/12/12 18:30` or `2026-12-12 18:30:45`) into ISO UTC timestamps. */
export function parseUtc8Datetime(raw: string | null | undefined): string | null {
  const cleaned = cleanText(raw, 64);
  if (!cleaned) return null;
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(cleaned);
  if (!match) return null;
  const [, year, month, day, hour = "00", minute = "00", second = "00"] = match;
  const iso = `${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}T${hour.padStart(2, "0")}:${minute.padStart(2, "0")}:${second.padStart(2, "0")}+08:00`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/** Parses RFC 2822 timestamps (RSS `<pubDate>`) into ISO UTC timestamps. */
export function parseRfc2822Datetime(raw: string | null | undefined): string | null {
  const cleaned = cleanText(raw, 80);
  if (!cleaned) return null;
  const parsed = Date.parse(cleaned);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/**
 * Validates and extracts a BitTorrent v1 magnet URI (`magnet:?xt=urn:btih:...`) and its 40-char lowercase hex infoHash.
 * Rejects non-magnet schemes, control characters, and oversized strings.
 */
export function sanitizeMagnetUri(raw: string | null | undefined): { magnet: string; infoHash: string | null } | null {
  if (!raw) return null;
  const trimmed = raw.replace(/[\u0000-\u001f\u007f]+/g, "").trim();
  const start = trimmed.toLowerCase().indexOf("magnet:?");
  if (start < 0) return null;
  const end = trimmed.slice(start).search(/[\s"'<>]/);
  const candidate = (end >= 0 ? trimmed.slice(start, start + end) : trimmed.slice(start)).slice(0, 8192);
  if (!/^magnet:\?/i.test(candidate)) return null;
  const match = /(?:[?&])xt=urn:btih:([a-fA-F0-9]{40}|[A-Za-z2-7]{32})(?:&|$)/i.exec(candidate);
  if (!match) return null;
  const token = match[1]!;
  const infoHash = token.length === 40 ? token.toLowerCase() : base32ToHex(token);
  return { magnet: candidate, infoHash: infoHash ? infoHash.toLowerCase() : null };
}

/** Resolves a relative link against `baseUrl` and rejects non-HTTP(S) schemes or credentials. */
export function resolveSafeUrl(raw: string | null | undefined, baseUrl: string, allowHttp: boolean): string | null {
  const cleaned = cleanText(raw, 2048);
  if (!cleaned) return null;
  try {
    const resolved = new URL(cleaned, baseUrl);
    if (resolved.username || resolved.password) return null;
    if (resolved.protocol !== "https:" && !(allowHttp && resolved.protocol === "http:")) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

/** Extracts a query parameter value from a relative or absolute URL. */
export function extractQueryParam(raw: string | null | undefined, param: string, baseUrl: string): string | null {
  if (!raw || !param) return null;
  try {
    const resolved = new URL(raw, baseUrl);
    const value = cleanText(resolved.searchParams.get(param), 120);
    return value || null;
  } catch {
    return null;
  }
}

/**
 * Extracts the path segment immediately following `/<param>/` (e.g. `/topics/list/team_id/641` -> `641`),
 * falling back to query parameter `?<param>=...` if the link uses query syntax.
 */
export function extractPathAfter(raw: string | null | undefined, param: string, baseUrl: string): string | null {
  if (!raw || !param) return null;
  try {
    const resolved = new URL(raw, baseUrl);
    const segments = resolved.pathname.split("/").filter(Boolean);
    const at = segments.findIndex((segment) => segment === param);
    if (at >= 0 && at + 1 < segments.length) {
      const value = cleanText(decodeURIComponent(segments[at + 1]!), 120);
      if (value) return value;
    }
    return extractQueryParam(raw, param, baseUrl);
  } catch {
    return null;
  }
}

/** Applies a whitelisted, linear-time transform declared in a declarative `SourceExtractSpec`. */
export function applyExtractTransform(
  raw: string,
  spec: SourceExtractSpec,
  context: { baseUrl: string; allowHttp: boolean },
): string {
  switch (spec.transform) {
    case "trim":
    case undefined:
      return cleanText(raw, 512);
    case "query-param":
      return extractQueryParam(raw, spec.param ?? "", context.baseUrl) ?? "";
    case "path-after":
      return extractPathAfter(raw, spec.param ?? "", context.baseUrl) ?? "";
    case "magnet-uri":
      return sanitizeMagnetUri(raw)?.magnet ?? "";
    case "bytes": {
      const bytes = parseSizeToBytes(raw);
      return bytes !== null ? String(bytes) : "";
    }
    case "int": {
      const count = parseCountInt(raw);
      return count !== null ? String(count) : "";
    }
    case "utc8-datetime":
      return parseUtc8Datetime(raw) ?? "";
    case "rfc2822-datetime":
      return parseRfc2822Datetime(raw) ?? "";
    case "resolve-url":
      return resolveSafeUrl(raw, context.baseUrl, context.allowHttp) ?? "";
  }
}

/**
 * Detects Cloudflare / Turnstile / WAF anti-bot challenge responses so the host stops cleanly
 * and offers a browser handoff without ever attempting to bypass the challenge.
 */
export function detectSiteChallenge(status: number, headers: Headers, body: string): boolean {
  const cfMitigated = headers.get("cf-mitigated")?.toLowerCase() ?? "";
  if (cfMitigated.includes("challenge")) return true;
  if (status !== 403 && status !== 503 && status !== 200) return false;
  const sample = body.slice(0, 16_384).toLowerCase();
  const hasCfMarker =
    sample.includes("challenges.cloudflare.com/turnstile") ||
    sample.includes("cf-browser-verification") ||
    sample.includes("cf_chl_opt") ||
    sample.includes("cdn-cgi/challenge-platform") ||
    (sample.includes("<title>just a moment") && (sample.includes("cloudflare") || sample.includes("enable javascript")));
  return hasCfMarker;
}
