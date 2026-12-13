import { createHash } from "node:crypto";
import type { AcquisitionEngineFile } from "../engine-port.ts";

/**
 * Minimal, zero-dependency BitTorrent bencode & magnet parser for `RqbitTransferEngine`.
 * Keeps `packages/app-core` within its strict dependency allowlist (`scripts/check-deps.mjs`) while
 * letting us synchronously validate `.torrent` files, reject pure BT v2 (BEP 52), detect path escapes
 * before `rqbit` writes anything, and preserve sanitized trackers when saving resolved magnet metadata.
 */

export type BencodeValue = number | Buffer | BencodeValue[] | Map<string, BencodeValue>;

type DecodeSlice = {
  value: BencodeValue;
  next: number;
  infoStart?: number;
  infoEnd?: number;
};

const MAX_DEPTH = 32;

function decodeAt(buf: Buffer, offset: number, depth: number, trackInfo: boolean): DecodeSlice {
  if (depth > MAX_DEPTH) throw new Error("bencode nesting too deep");
  if (offset >= buf.length) throw new Error("unexpected end of bencode input");
  const tag = buf[offset]!;

  // Integer: i<number>e
  if (tag === 0x69) {
    const end = buf.indexOf(0x65, offset + 1);
    if (end < 0) throw new Error("unterminated bencode integer");
    const raw = buf.subarray(offset + 1, end).toString("ascii");
    if (!/^-?(?:0|[1-9]\d*)$/.test(raw)) throw new Error("invalid bencode integer");
    const num = Number(raw);
    if (!Number.isSafeInteger(num)) throw new Error("bencode integer out of range");
    return { value: num, next: end + 1 };
  }

  // List: l<items>e
  if (tag === 0x6c) {
    const items: BencodeValue[] = [];
    let pos = offset + 1;
    while (pos < buf.length && buf[pos] !== 0x65) {
      const item = decodeAt(buf, pos, depth + 1, false);
      items.push(item.value);
      pos = item.next;
    }
    if (pos >= buf.length) throw new Error("unterminated bencode list");
    return { value: items, next: pos + 1 };
  }

  // Dictionary: d<key><val>...e
  if (tag === 0x64) {
    const map = new Map<string, BencodeValue>();
    let pos = offset + 1;
    let infoStart: number | undefined;
    let infoEnd: number | undefined;
    while (pos < buf.length && buf[pos] !== 0x65) {
      const key = decodeAt(buf, pos, depth + 1, false);
      if (!Buffer.isBuffer(key.value)) throw new Error("bencode dictionary key must be bytes");
      const keyStr = key.value.toString("utf8");
      const valStart = key.next;
      const val = decodeAt(buf, valStart, depth + 1, false);
      if (trackInfo && keyStr === "info") {
        infoStart = valStart;
        infoEnd = val.next;
      }
      map.set(keyStr, val.value);
      pos = val.next;
    }
    if (pos >= buf.length) throw new Error("unterminated bencode dictionary");
    return { value: map, next: pos + 1, infoStart, infoEnd };
  }

  // Byte string: <len>:<bytes>
  if (tag >= 0x30 && tag <= 0x39) {
    const colon = buf.indexOf(0x3a, offset);
    if (colon < 0) throw new Error("unterminated bencode string length");
    const lenStr = buf.subarray(offset, colon).toString("ascii");
    if (!/^(?:0|[1-9]\d*)$/.test(lenStr)) throw new Error("invalid bencode string length");
    const len = Number(lenStr);
    const start = colon + 1;
    const end = start + len;
    if (end > buf.length) throw new Error("bencode string exceeds input length");
    return { value: buf.subarray(start, end), next: end };
  }

  throw new Error(`unexpected bencode byte 0x${tag.toString(16)}`);
}

export function encodeBencode(value: BencodeValue): Buffer {
  if (typeof value === "number") {
    return Buffer.from(`i${Math.trunc(value)}e`, "ascii");
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.concat([Buffer.from(`${value.length}:`, "ascii"), value]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([Buffer.from("l"), ...value.map(encodeBencode), Buffer.from("e")]);
  }
  if (value instanceof Map) {
    // Bencode dictionary keys must be sorted lexicographically by raw UTF-8 bytes.
    const entries = [...value.entries()].map(([k, v]) => ({ keyBuf: Buffer.from(k, "utf8"), v }));
    entries.sort((a, b) => Buffer.compare(a.keyBuf, b.keyBuf));
    const parts: Buffer[] = [Buffer.from("d")];
    for (const entry of entries) {
      parts.push(encodeBencode(entry.keyBuf), encodeBencode(entry.v));
    }
    parts.push(Buffer.from("e"));
    return Buffer.concat(parts);
  }
  throw new Error("unsupported bencode value");
}

export type ParsedTorrent = {
  infoHash: string;
  name: string;
  isMultiFile: boolean;
  /** True when BEP 27 `info.private === 1` (public fallback trackers must never be injected). */
  isPrivate: boolean;
  pieceLength: number;
  totalLength: number;
  files: AcquisitionEngineFile[];
  /** Sanitized tracker URLs retained on this torrent. */
  trackers: string[];
  /** Raw `info` dictionary bytes (used for exact infoHash preservation). */
  rawInfo: Buffer;
  /** Sanitized `.torrent` bytes (web seeds & ws/wss trackers removed, `info` bytes preserved verbatim). */
  sanitizedBytes: Buffer;
};

const ALLOWED_TRACKER_RE = /^(?:https?|udp):\/\//i;

function strBuf(value: BencodeValue | undefined): string | null {
  return Buffer.isBuffer(value) ? value.toString("utf8") : null;
}

function sanitizeTrackers(rawTrackers: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tracker of rawTrackers) {
    const trimmed = tracker.trim();
    if (!trimmed || !ALLOWED_TRACKER_RE.test(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Parses and validates a `.torrent` file (or raw `info` dict returned by metadata resolution).
 * Rejects pure BitTorrent v2 (BEP 52) torrents without a v1 `pieces` table, drops web seeds
 * (`url-list`, `httpseeds`) and WebRTC trackers (`ws://`, `wss://`), and merges sanitized trackers
 * without altering the `info` bytes. When BEP 27 `info.private === 1`, `extraTrackers` (public
 * fallback trackers) are never injected; only the torrent's own trackers and explicit `ownTrackers`
 * from the originating magnet are kept.
 */
export function parseTorrentBytes(
  bytes: Buffer,
  extraTrackers: readonly string[] = [],
  options: { ownTrackers?: readonly string[] } = {},
): ParsedTorrent {
  let rootSlice: DecodeSlice;
  try {
    rootSlice = decodeAt(bytes, 0, 0, true);
  } catch {
    throw new Error("this is not a valid torrent file");
  }
  if (!(rootSlice.value instanceof Map)) {
    throw new Error("this is not a valid torrent file");
  }

  let rootMap: Map<string, BencodeValue>;
  let infoMap: Map<string, BencodeValue>;
  let rawInfo: Buffer;

  const infoVal = rootSlice.value.get("info");
  if (infoVal instanceof Map && rootSlice.infoStart !== undefined && rootSlice.infoEnd !== undefined) {
    rootMap = rootSlice.value;
    infoMap = infoVal;
    rawInfo = bytes.subarray(rootSlice.infoStart, rootSlice.infoEnd);
  } else if (rootSlice.value.has("name") && (rootSlice.value.has("pieces") || rootSlice.value.has("meta version"))) {
    // Some endpoints return the bare `info` dictionary without an outer wrapper.
    rootMap = new Map<string, BencodeValue>();
    infoMap = rootSlice.value;
    rawInfo = bytes.subarray(0, rootSlice.next);
  } else {
    throw new Error("this is not a valid torrent file");
  }

  const pieces = infoMap.get("pieces");
  const metaVersion = infoMap.get("meta version");
  if (!Buffer.isBuffer(pieces) || pieces.length === 0 || pieces.length % 20 !== 0) {
    if (metaVersion === 2 || infoMap.has("file tree")) {
      throw new Error("BitTorrent v2-only torrent files (BEP 52) are not supported");
    }
    throw new Error("this is not a valid torrent file");
  }

  const name = strBuf(infoMap.get("name.utf-8")) ?? strBuf(infoMap.get("name"));
  const pieceLength = infoMap.get("piece length");
  if (!name || typeof pieceLength !== "number" || pieceLength <= 0) {
    throw new Error("this is not a valid torrent file");
  }

  const infoHash = createHash("sha1").update(rawInfo).digest("hex");
  const isPrivate = infoMap.get("private") === 1;
  const filesList = infoMap.get("files");
  const files: AcquisitionEngineFile[] = [];
  let isMultiFile = false;
  let totalLength = 0;

  if (Array.isArray(filesList)) {
    isMultiFile = true;
    for (let index = 0; index < filesList.length; index += 1) {
      const entry = filesList[index];
      if (!(entry instanceof Map)) throw new Error("this is not a valid torrent file");
      const length = entry.get("length");
      const rawPath = entry.get("path.utf-8") ?? entry.get("path");
      if (typeof length !== "number" || length < 0 || !Array.isArray(rawPath) || rawPath.length === 0) {
        throw new Error("this is not a valid torrent file");
      }
      const segments: string[] = [];
      for (const seg of rawPath) {
        const text = strBuf(seg);
        if (text === null) throw new Error("this is not a valid torrent file");
        segments.push(text);
      }
      const relPath = `${name}/${segments.join("/")}`;
      files.push({ index, path: relPath, length });
      totalLength += length;
    }
  } else {
    const length = infoMap.get("length");
    if (typeof length !== "number" || length < 0) {
      throw new Error("this is not a valid torrent file");
    }
    files.push({ index: 0, path: name, length });
    totalLength = length;
  }

  // Collect and sanitize trackers, dropping web seeds (`url-list`, `httpseeds`) and `ws://`/`wss://`.
  // When `options.ownTrackers` is provided (magnet resolution via `rqbit`), ignore the outer `announce`/`announce-list`
  // echoed by `rqbit`'s `resolve_magnet` wrapper (which includes temporary public fallback trackers) and build strictly
  // from `options.ownTrackers` plus `extraTrackers` ONLY when BEP 27 `info.private !== 1`.
  const trackers: string[] = [];
  if (options.ownTrackers !== undefined) {
    trackers.push(...options.ownTrackers);
  } else {
    const announce = strBuf(rootMap.get("announce"));
    if (announce) trackers.push(announce);
    const announceList = rootMap.get("announce-list");
    if (Array.isArray(announceList)) {
      for (const tier of announceList) {
        if (!Array.isArray(tier)) continue;
        for (const item of tier) {
          const url = strBuf(item);
          if (url) trackers.push(url);
        }
      }
    }
  }
  if (!isPrivate && extraTrackers.length > 0) trackers.push(...extraTrackers);
  const cleanTrackers = sanitizeTrackers(trackers);

  // Re-encode outer dictionary preserving `rawInfo` bytes verbatim so SHA-1 infoHash never changes.
  const outerEntries: Array<{ key: Buffer; encodedVal: Buffer }> = [
    { key: Buffer.from("info", "utf8"), encodedVal: rawInfo },
  ];
  if (cleanTrackers.length > 0) {
    outerEntries.push({ key: Buffer.from("announce", "utf8"), encodedVal: encodeBencode(Buffer.from(cleanTrackers[0]!, "utf8")) });
    outerEntries.push({
      key: Buffer.from("announce-list", "utf8"),
      encodedVal: encodeBencode(cleanTrackers.map((tr) => [Buffer.from(tr, "utf8")])),
    });
  }
  const creationDate = rootMap.get("creation date");
  if (typeof creationDate === "number") {
    outerEntries.push({ key: Buffer.from("creation date", "utf8"), encodedVal: encodeBencode(creationDate) });
  }
  outerEntries.sort((a, b) => Buffer.compare(a.key, b.key));
  const sanitizedParts: Buffer[] = [Buffer.from("d")];
  for (const item of outerEntries) {
    sanitizedParts.push(encodeBencode(item.key), item.encodedVal);
  }
  sanitizedParts.push(Buffer.from("e"));
  const sanitizedBytes = Buffer.concat(sanitizedParts);

  return { infoHash, name, isMultiFile, isPrivate, pieceLength, totalLength, files, trackers: cleanTrackers, rawInfo, sanitizedBytes };
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32ToHex(input: string): string | null {
  const upper = input.toUpperCase();
  if (upper.length !== 32) return null;
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < upper.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(upper[i]!);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bytes.length !== 20) return null;
  return Buffer.from(bytes).toString("hex");
}

export type ParsedMagnet = {
  infoHash: string;
  sanitizedMagnet: string;
  trackers: string[];
  displayName: string | null;
};

/**
 * Validates and sanitizes a magnet URI:
 * - Rejects non-magnet URIs and pure BitTorrent v2 (`urn:btmh:` without `urn:btih:`).
 * - Normalizes 40-char hex or 32-char base32 `btih` info hashes to 40-char lowercase hex.
 * - Drops `ws=` (web seeds), `xs=` (external `.torrent` URLs), and `ws://`/`wss://` WebRTC trackers.
 */
export function parseAndSanitizeMagnet(rawMagnet: string): ParsedMagnet {
  const trimmed = rawMagnet.trim();
  if (!/^magnet:\?/i.test(trimmed)) {
    throw new Error("this is not a magnet link");
  }
  const query = trimmed.slice(trimmed.indexOf("?") + 1);
  const pairs = query.split("&").filter(Boolean);
  let infoHash: string | null = null;
  let hasBtmh = false;
  let displayName: string | null = null;
  const rawTrackers: string[] = [];
  const keptParams: string[] = [];

  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    const rawKey = (eq >= 0 ? pair.slice(0, eq) : pair).toLowerCase();
    const rawVal = eq >= 0 ? pair.slice(eq + 1) : "";
    let decodedVal: string;
    try {
      decodedVal = decodeURIComponent(rawVal.replace(/\+/g, " "));
    } catch {
      decodedVal = rawVal;
    }

    if (rawKey === "xt") {
      const btih = /^urn:btih:([A-Za-z0-9]{32,40})$/i.exec(decodedVal);
      if (btih) {
        const hash = btih[1]!;
        if (hash.length === 40 && /^[0-9a-f]+$/i.test(hash)) infoHash = hash.toLowerCase();
        else if (hash.length === 32) infoHash = base32ToHex(hash);
      } else if (/^urn:btmh:/i.test(decodedVal)) {
        hasBtmh = true;
      }
      continue;
    }
    if (rawKey === "ws" || rawKey === "xs" || rawKey === "as") {
      // Drop web seeds and external HTTP torrent fetches.
      continue;
    }
    if (rawKey === "tr") {
      rawTrackers.push(decodedVal);
      continue;
    }
    if (rawKey === "dn") {
      displayName = decodedVal;
      keptParams.push(`dn=${encodeURIComponent(decodedVal)}`);
      continue;
    }
    if (rawKey === "x.pe") {
      keptParams.push(pair);
    }
  }

  if (!infoHash && hasBtmh) {
    throw new Error("pure BitTorrent v2 (btmh) magnet links are not supported");
  }
  if (!infoHash) {
    throw new Error("this is not a magnet link");
  }

  const trackers = sanitizeTrackers(rawTrackers);
  const parts = [`xt=urn:btih:${infoHash}`, ...keptParams, ...trackers.map((tr) => `tr=${encodeURIComponent(tr)}`)];
  return {
    infoHash,
    sanitizedMagnet: `magnet:?${parts.join("&")}`,
    trackers,
    displayName,
  };
}

const CREDENTIALED_TRACKER_RE = /(?:[?&](?:passkey|auth|token|key|secret)=|^[a-z][a-z0-9+.-]*:\/\/[^/?#\s@]+@|\/announce\/[^/?#]+|\/(?!(?:tracker|torrent|bittorrent|public|open|bt|udp|http|https|php)\/)[A-Za-z0-9_-]{8,}\/announce(?:\/|$|[?#]))/i;

/** Returns true when any tracker carries private credentials (query passkey/auth/token/key/secret, URL userinfo, or path passkey). */
export function hasCredentialedTracker(trackers: readonly string[]): boolean {
  return trackers.some((tracker) => CREDENTIALED_TRACKER_RE.test(tracker.trim()));
}

/** Appends sanitized, deduplicated fallback trackers to a normalized magnet URI without duplicating existing `tr=` entries. */
export function appendMagnetTrackers(sanitizedMagnet: string, extraTrackers: readonly string[]): string {
  const cleanExtra = sanitizeTrackers([...extraTrackers]);
  if (cleanExtra.length === 0) return sanitizedMagnet;
  const parsed = parseAndSanitizeMagnet(sanitizedMagnet);
  const existing = new Set(parsed.trackers);
  const added: string[] = [];
  for (const tracker of cleanExtra) {
    if (existing.has(tracker)) continue;
    existing.add(tracker);
    added.push(`tr=${encodeURIComponent(tracker)}`);
  }
  if (added.length === 0) return sanitizedMagnet;
  return `${sanitizedMagnet}&${added.join("&")}`;
}
