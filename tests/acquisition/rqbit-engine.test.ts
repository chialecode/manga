import { isValidTrackerUrl } from "@manga/contracts";
import { mergeEffectiveTrackers, redactTrackerUrl } from "../../packages/app-core/src/acquisition/rqbit/trackers.ts";
import { siteFixture } from "../helpers/sites.ts";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import bencode from "bencode";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUILTIN_RQBIT_ENGINE_ID,
  BUILTIN_RQBIT_RESUME_FORMAT,
  createRqbitEngine,
  parseAndSanitizeMagnet,
  parseTorrentBytes,
  redactRqbitText,
  rqbitEtaSeconds,
  rqbitSpeedToBytesPerSec,
  validateSocksUrl,
} from "../../packages/app-core/src/acquisition/rqbit/index.ts";
import { locateRqbit } from "../../packages/app-core/src/acquisition/locate-rqbit.ts";
import { appendMagnetTrackers, base32ToHex, hasCredentialedTracker } from "../../packages/app-core/src/acquisition/rqbit/bencode.ts";
import { DEFAULT_METADATA_TIMEOUT_MS, type RqbitLiveStats } from "../../packages/app-core/src/acquisition/rqbit/client.ts";
import {
  classifyMetadataError,
  createPoisonSwarmState,
  effectivePublicTrackers,
  evaluatePoisonSwarmTick,
  normalizePeerConnKind,
  parseScopedPieceVerifyLog,
} from "../../packages/app-core/src/acquisition/rqbit/engine.ts";
import {
  DEFAULT_DHT_BOOTSTRAP_ADDRS,
  RqbitProcess,
  buildRqbitArgs,
} from "../../packages/app-core/src/acquisition/rqbit/process.ts";
import { LOOPBACK } from "../helpers/acquisition-rig.ts";
import { startSwarm, type Swarm } from "../helpers/bt-swarm.ts";
import { tmpDir } from "../helpers/plugin-fixtures.ts";
import { mediaPrerequisitesAbsent } from "../helpers/prerequisites.ts";

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!().catch(() => undefined);
});

const DEFAULT_PUBLIC_TRACKERS = siteFixture("trackers").trackers;

describe("rqbit parser, redaction, and configuration helpers", () => {
  it("parses v1 hex/base32 and hybrid magnets, drops web seeds/WebRTC trackers, and rejects pure BT v2", () => {
    const hash = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4";
    const parsed = parseAndSanitizeMagnet(
      `magnet:?xt=urn:btih:${hash.toUpperCase()}&dn=Demo&tr=http%3A%2F%2F127.0.0.1%3A8080%2Fannounce&tr=wss%3A%2F%2Ftracker.example.invalid&ws=http%3A%2F%2F10.0.0.1%2Fseed&xs=http%3A%2F%2F10.0.0.2%2Fx.torrent`,
    );
    expect(parsed.infoHash).toBe(hash);
    expect(parsed.trackers).toEqual(["http://127.0.0.1:8080/announce"]);
    expect(parsed.sanitizedMagnet).not.toContain("wss");
    expect(parsed.sanitizedMagnet).not.toContain("ws=");
    expect(parsed.sanitizedMagnet).not.toContain("xs=");

    // Base32 32-char btih (20 zero bytes -> 32 'A's)
    const b32 = parseAndSanitizeMagnet(`magnet:?xt=urn:btih:${"A".repeat(32)}`);
    expect(b32.infoHash).toBe("0".repeat(40));

    // Hybrid v1+v2 accepted via v1 hash
    const hybrid = parseAndSanitizeMagnet(`magnet:?xt=urn:btih:${hash}&xt=urn:btmh:1220${"b".repeat(64)}`);
    expect(hybrid.infoHash).toBe(hash);

    // Pure v2 rejected clearly
    expect(() => parseAndSanitizeMagnet(`magnet:?xt=urn:btmh:1220${"b".repeat(64)}`)).toThrow(/v2|btmh/i);
    expect(() => parseAndSanitizeMagnet("https://example.invalid/file.torrent")).toThrow(/magnet/i);
  });

  it("parses single-file and multi-file torrents, strips web seeds, preserves infoHash, and rejects pure BT v2 torrents", () => {
    const pieces = crypto.createHash("sha1").update("hello").digest();
    const rawMulti = Buffer.from(
      bencode.encode({
        announce: "http://127.0.0.1:6969/announce",
        "announce-list": [["http://127.0.0.1:6969/announce"], ["wss://webrtc.example.invalid"]],
        "url-list": ["http://10.0.0.1/webseed"],
        info: {
          name: Buffer.from("动画合集"),
          "piece length": 16384,
          pieces,
          files: [
            { length: 100, path: [Buffer.from("第01话.mkv")] },
            { length: 200, path: [Buffer.from("特典"), Buffer.from("PV.mkv")] },
          ],
        },
      }),
    );
    const parsed = parseTorrentBytes(rawMulti);
    expect(parsed.isMultiFile).toBe(true);
    expect(parsed.name).toBe("动画合集");
    expect(parsed.files).toEqual([
      { index: 0, path: "动画合集/第01话.mkv", length: 100 },
      { index: 1, path: "动画合集/特典/PV.mkv", length: 200 },
    ]);
    // Re-parsing sanitized bytes produces the exact same SHA-1 infoHash and zero web seeds / wss trackers.
    const reparsed = parseTorrentBytes(parsed.sanitizedBytes);
    expect(reparsed.infoHash).toBe(parsed.infoHash);
    expect(parsed.sanitizedBytes.toString("latin1")).not.toContain("url-list");
    expect(parsed.sanitizedBytes.toString("latin1")).not.toContain("webrtc.example.invalid");

    // Pure v2 torrent (meta version = 2, no v1 pieces) rejected clearly
    const v2Only = Buffer.from(
      bencode.encode({
        info: { name: Buffer.from("v2"), "piece length": 16384, "meta version": 2, "file tree": {} },
      }),
    );
    expect(() => parseTorrentBytes(v2Only)).toThrow(/v2|BEP 52/i);
  });

  it("injects public fallback trackers and DHT bootstrap addrs only when dht !== false, and never into BEP 27 private torrents", () => {
    // Public mode (`dht !== false`) uses curated public/ACG fallback trackers and extended DHT bootstrap routers.
    const publicTrackers = effectivePublicTrackers({ defaultTrackers: DEFAULT_PUBLIC_TRACKERS });
    expect(publicTrackers).toEqual(DEFAULT_PUBLIC_TRACKERS);
    expect(publicTrackers.length).toBeGreaterThanOrEqual(50);
    expect(new Set(publicTrackers).size).toBe(publicTrackers.length);
    for (const url of publicTrackers) {
      expect(isValidTrackerUrl(url)).toBe(true);
      expect(url).not.toMatch(/[?@]|^wss:/);
    }
    expect(mergeEffectiveTrackers({ dht: false, useDefaultTrackers: true, customTrackers: ["udp://custom.example:1337/announce"] })).toEqual([]);
    const customOnly = mergeEffectiveTrackers({ dht: true, useDefaultTrackers: false, customTrackers: ["udp://custom.example:1337/announce", "wss://ignored.example"] });
    expect(customOnly).toEqual(["udp://custom.example:1337/announce"]);
    const merged = mergeEffectiveTrackers({ defaultTrackers: DEFAULT_PUBLIC_TRACKERS, dht: true, useDefaultTrackers: true, customTrackers: ["udp://custom.example:1337/announce"] });
    expect(merged.length).toBe(DEFAULT_PUBLIC_TRACKERS.length + 1);
    expect(merged.at(-1)).toBe("udp://custom.example:1337/announce");
    const publicArgs = buildRqbitArgs({ defaultOutputDir: "stage-out", dht: true }, null, false);
    const bootIdx = publicArgs.indexOf("--dht-bootstrap-addrs");
    expect(bootIdx).toBeGreaterThan(-1);
    expect(publicArgs[bootIdx + 1]).toBe(DEFAULT_DHT_BOOTSTRAP_ADDRS.join(","));
    expect(publicArgs).not.toContain("--disable-dht");

    // Explicit empty defaultTrackers disables public defaults even when dht is enabled.
    expect(effectivePublicTrackers({ dht: true, defaultTrackers: [] })).toEqual([]);
    // Credentialed private trackers (query, userinfo, /announce/<token>, and /<alnum-passkey>/announce) suppress public fallback trackers.
    expect(hasCredentialedTracker(["https://private.example.invalid/announce?passkey=XYZ"])).toBe(true);
    expect(hasCredentialedTracker(["https://private.example.invalid/announce?x=1&token=ABC"])).toBe(true);
    expect(hasCredentialedTracker(["https://private.example.invalid/announce/GazelleAlnumPasskey12345"])).toBe(true);
    expect(hasCredentialedTracker(["https://private.example.invalid/aB3dE6fG9hJ2kL5mN8pQ1rS4tU7vW0xY/announce"])).toBe(true);
    const userinfoTracker = ["http://", "demo", ":", "pw", "@private.example.invalid/announce"].join("");
    expect(hasCredentialedTracker([userinfoTracker])).toBe(true);
    expect(hasCredentialedTracker(publicTrackers)).toBe(false);
    // Strict 32-char Base32 guard rejects 33-char input instead of silently dropping trailing bits.
    expect(base32ToHex("A".repeat(33))).toBeNull();
    expect(base32ToHex("A".repeat(31))).toBeNull();
    expect(base32ToHex("A".repeat(32))).toBe("0".repeat(40));

    // Offline loopback mode (`dht === false`) uses ZERO fallback trackers and disables DHT with no bootstrap addrs.
    expect(effectivePublicTrackers({ dht: false })).toEqual([]);
    const offlineArgs = buildRqbitArgs({ defaultOutputDir: "stage-out", dht: false }, 55555, false);
    expect(offlineArgs).toContain("--disable-dht");
    expect(offlineArgs).not.toContain("--dht-bootstrap-addrs");

    // Bare Base32 magnet gets fallback trackers appended and deduplicated in public mode, untouched in offline mode.
    const bare = parseAndSanitizeMagnet("magnet:?xt=urn:btih:LGFNYW4QJ7YYHRTQLK4WE74OHY7Z7JQG");
    expect(bare.infoHash).toBe("598adc5b904ff183c6705ab9627f8e3e3f9fa606");
    expect(bare.trackers).toEqual([]);
    const withPublic = appendMagnetTrackers(bare.sanitizedMagnet, publicTrackers);
    const reparsedPublic = parseAndSanitizeMagnet(withPublic);
    expect(reparsedPublic.trackers).toEqual(publicTrackers);
    expect(appendMagnetTrackers(withPublic, publicTrackers)).toBe(withPublic);
    expect(appendMagnetTrackers(bare.sanitizedMagnet, effectivePublicTrackers({ dht: false }))).toBe(bare.sanitizedMagnet);

    // BEP 27 private torrent (`info.private === 1`) MUST NOT receive public fallback trackers (preserves only its own tracker).
    const pieces = crypto.createHash("sha1").update("private-data").digest();
    const privateTorrent = Buffer.from(
      bencode.encode({
        announce: "https://private.example.invalid/announce?passkey=XYZ",
        info: { name: Buffer.from("secret.bin"), length: 12, "piece length": 16384, pieces, private: 1 },
      }),
    );
    const parsedPrivate = parseTorrentBytes(privateTorrent, publicTrackers);
    expect(parsedPrivate.isPrivate).toBe(true);
    const privateText = parsedPrivate.sanitizedBytes.toString("latin1");
    expect(privateText).toContain("https://private.example.invalid/announce?passkey=XYZ");
    for (const pub of publicTrackers) expect(privateText).not.toContain(pub);

    // Resolved full `.torrent` wrapper matching `rqbit v9.1.0` `resolve_magnet` (which echoes `resolveUri` trackers in outer announce/announce-list):
    // when `info.private === 1`, ALL echoed public fallback trackers MUST be stripped (both with and without ownTrackers).
    const ownPrivateTracker = "https://private.example.invalid/announce";
    const rqbitWrappedPrivate = Buffer.from(
      bencode.encode({
        announce: ownPrivateTracker,
        "announce-list": [[ownPrivateTracker], ...publicTrackers.map((tr) => [tr])],
        info: { name: Buffer.from("secret.bin"), length: 12, "piece length": 16384, pieces, private: 1 },
      }),
    );
    const parsedWrappedWithOwn = parseTorrentBytes(rqbitWrappedPrivate, publicTrackers, {
      ownTrackers: [ownPrivateTracker],
    });
    expect(parsedWrappedWithOwn.isPrivate).toBe(true);
    const wrappedWithOwnText = parsedWrappedWithOwn.sanitizedBytes.toString("latin1");
    expect(wrappedWithOwnText).toContain(ownPrivateTracker);
    for (const pub of publicTrackers) expect(wrappedWithOwnText).not.toContain(pub);

    const parsedWrappedBare = parseTorrentBytes(rqbitWrappedPrivate, publicTrackers, {
      ownTrackers: [],
    });
    expect(parsedWrappedBare.isPrivate).toBe(true);
    const wrappedBareText = parsedWrappedBare.sanitizedBytes.toString("latin1");
    expect(wrappedBareText).not.toContain("announce");
    for (const pub of publicTrackers) expect(wrappedBareText).not.toContain(pub);

    // Non-private magnet resolution keeps ownTrackers AND merges public fallback trackers cleanly.
    const rqbitWrappedPublic = Buffer.from(
      bencode.encode({
        announce: publicTrackers[0]!,
        "announce-list": publicTrackers.map((tr) => [tr]),
        info: { name: Buffer.from("public.bin"), length: 12, "piece length": 16384, pieces },
      }),
    );
    const parsedWrappedPublic = parseTorrentBytes(rqbitWrappedPublic, publicTrackers, {
      ownTrackers: ["http://origin.example.invalid/announce"],
    });
    expect(parsedWrappedPublic.isPrivate).toBe(false);
    const wrappedPublicText = parsedWrappedPublic.sanitizedBytes.toString("latin1");
    expect(wrappedPublicText).toContain("http://origin.example.invalid/announce");
    expect(wrappedPublicText).toContain(publicTrackers[0]!);

    // Non-private torrent DOES merge fallback trackers without changing SHA-1 infoHash.
    const publicTorrent = Buffer.from(
      bencode.encode({
        info: { name: Buffer.from("public.bin"), length: 12, "piece length": 16384, pieces },
      }),
    );
    const parsedPublicTorrent = parseTorrentBytes(publicTorrent, publicTrackers);
    expect(parsedPublicTorrent.isPrivate).toBe(false);
    expect(parsedPublicTorrent.sanitizedBytes.toString("latin1")).toContain(publicTrackers[0]!);
    expect(parseTorrentBytes(parsedPublicTorrent.sanitizedBytes).infoHash).toBe(parsedPublicTorrent.infoHash);
  });

  it("bounds metadata resolution timeout to 90s and maps timeout errors to METADATA_TIMEOUT", () => {
    expect(DEFAULT_METADATA_TIMEOUT_MS).toBe(90_000);
    expect(classifyMetadataError(Object.assign(new Error("rqbit HTTP timeout after 90000ms"), { code: "ETIMEDOUT" }))).toEqual({
      code: "METADATA_TIMEOUT",
      message: "timed out waiting for torrent metadata from DHT and trackers",
    });
    expect(classifyMetadataError(new Error("pure BitTorrent v2 (btmh) magnet links are not supported"))).toMatchObject({
      code: "INVALID_SOURCE",
    });
    expect(classifyMetadataError(new Error("connection reset"))).toEqual({
      code: "ENGINE",
      message: "connection reset",
    });
  });

  it("converts rqbit MiB/s speed, ETA duration, SOCKS5 URL validation, and redacts sensitive secrets", () => {
    expect(rqbitSpeedToBytesPerSec({ mbps: 2.5, human_readable: "2.50 MiB/s" })).toBe(Math.round(2.5 * 1024 * 1024));
    expect(rqbitSpeedToBytesPerSec(null)).toBe(0);
    expect(rqbitEtaSeconds({ duration: { secs: 12, nanos: 600_000_000 }, human_readable: "12s" })).toBe(13);
    expect(rqbitEtaSeconds(null)).toBeNull();
    expect(validateSocksUrl("")).toBeNull();
    expect(validateSocksUrl("socks5h://127.0.0.1:1080")).toBe("socks5h://127.0.0.1:1080");
    expect(() => validateSocksUrl("http://127.0.0.1:8080")).toThrow(/socks5/i);
    const credSocks = ["socks5://", "u", ":", "p", "@127.0.0.1:1080"].join("");
    const tokenSocks = ["socks5h://", "tokenonly", "@127.0.0.1:1080"].join("");
    expect(() => validateSocksUrl(credSocks)).toThrow(/credentials/i);
    expect(() => validateSocksUrl(tokenSocks)).toThrow(/credentials/i);
    const cleaned = redactRqbitText(`failed magnet:?xt=urn:btih:abc&tr=http://t/?passkey=SECRET1 via ${credSocks} and ${tokenSocks}`);
    expect(cleaned).not.toContain("SECRET1");
    expect(cleaned).not.toContain("u:p");
    expect(cleaned).not.toContain("tokenonly");
    expect(redactTrackerUrl("https://tracker.example/announce?passkey=TOPSECRET123&foo=bar")).toBe("https://tracker.example/announce");
    const authUrl = ["https://", "demo", ":", "pw", "@tracker.example/announce"].join("");
    expect(redactTrackerUrl(authUrl)).toBe("https://tracker.example/announce");
    expect(redactTrackerUrl("https://tracker.example/announce/0123456789abcdef0123456789abcdef")).toBe("https://tracker.example/announce/[redacted]");
    expect(redactTrackerUrl("https://pt.example/aB3dE6fG9hJ2kL5mN8pQ1rS4tU7vW0xY/announce")).toBe("https://pt.example/[redacted]/announce");
    expect(redactTrackerUrl("udp://tracker.opentrackr.org:1337/announce")).toBe("udp://tracker.opentrackr.org:1337/announce");
    expect(normalizePeerConnKind("Tcp")).toBe("tcp");
    expect(normalizePeerConnKind("Utp")).toBe("utp");
    expect(normalizePeerConnKind("Socks")).toBe("socks");
    expect(normalizePeerConnKind(null)).toBe("unknown");
    expect(normalizePeerConnKind("other")).toBe("unknown");
  });

  it("reports unavailable cleanly when executablePath is null and never spawns on metadata-free calls", async () => {
    const engine = createRqbitEngine({ executablePath: null, stagingRoot: tmpDir(), network: LOOPBACK });
    closers.push(() => engine.shutdown());
    expect(engine.id).toBe(BUILTIN_RQBIT_ENGINE_ID);
    expect(engine.resumeFormat).toBe(BUILTIN_RQBIT_RESUME_FORMAT);
    expect(engine.isAvailable()).toBe(false);
    expect(engine.state()).toMatchObject({ state: "stopped", available: false, pid: null });
    expect(await engine.info()).toMatchObject({ engine: BUILTIN_RQBIT_ENGINE_ID, resumeFormat: BUILTIN_RQBIT_RESUME_FORMAT });
    expect(await engine.status()).toEqual({ jobs: [], pid: null });
    await expect(engine.getDhtStats?.()).resolves.toMatchObject({ enabled: false, nodes: 0 });
  });

  it("handles resumed initializing -> live transition cleanly, resets badPieceEvents on verified progress, and scopes checksum logs", () => {
    const state = createPoisonSwarmState(1_000);
    // While resuming (`initializing`, `live: null`), poison-swarm detection must skip completely and not freeze `lastCheckedBytes` at cumulative progress.
    expect(evaluatePoisonSwarmTick(state, { statsState: "initializing", live: null, totalBytes: 1_000_000, now: 1_500, stallMs: 2_500 })).toEqual({
      shouldFail: false,
      shouldCheckPeerErrors: false,
    });
    expect(state.liveInitialized).toBe(false);
    expect(state.lastCheckedBytes).toBe(0);

    const makeLive = (fetched: number, checked: number, dead: number, livePeers: number): RqbitLiveStats => ({
      snapshot: {
        downloaded_and_checked_bytes: checked,
        fetched_bytes: fetched,
        uploaded_bytes: 0,
        downloaded_and_checked_pieces: Math.floor(checked / 32_768),
        total_piece_download_ms: 10,
        peer_stats: { live: livePeers, connecting: 0, queued: 0, dead, seen: dead + livePeers, not_needed: 0 },
      },
      download_speed: { mbps: 0.5, human_readable: "0.50 MiB/s" },
      upload_speed: { mbps: 0, human_readable: "0.00 MiB/s" },
    });

    // An in-flight buffer with healthy peers can stay ahead of verified bytes for several seconds.
    const healthy = createPoisonSwarmState(1_000);
    for (const [now, fetched] of [[1_000, 1_048_576], [5_000, 2_097_152], [21_000, 3_145_728]] as const) {
      expect(evaluatePoisonSwarmTick(healthy, {
        statsState: "live", live: makeLive(fetched, 0, 0, 3), totalBytes: 10_000_000, now, stallMs: 2_500,
      })).toEqual({ shouldFail: false, shouldCheckPeerErrors: false });
      expect(healthy.badPieceEvents).toBe(0);
    }

    // First live tick starts session-only `downloaded_and_checked_bytes` at 0 (not cumulative 512 KiB).
    expect(evaluatePoisonSwarmTick(state, { statsState: "live", live: makeLive(32_768, 0, 0, 2), totalBytes: 1_000_000, now: 5_000, stallMs: 2_500 })).toEqual({
      shouldFail: false,
      shouldCheckPeerErrors: false,
    });
    expect(state.liveInitialized).toBe(true);
    expect(state.lastCheckedBytes).toBe(0);
    expect(state.lastProgressAt).toBe(5_000);

    // One bad peer fails a piece checksum while a healthy peer stays connected -> does not fail, and verified progress resets badPieceEvents to 0.
    state.badPieceEvents = 1;
    expect(evaluatePoisonSwarmTick(state, { statsState: "live", live: makeLive(65_536, 32_768, 1, 1), totalBytes: 1_000_000, now: 6_000, stallMs: 2_500 })).toEqual({
      shouldFail: false,
      shouldCheckPeerErrors: false,
    });
    expect(state.lastCheckedBytes).toBe(32_768);
    expect(state.lastProgressAt).toBe(6_000);
    expect(state.badPieceEvents).toBe(0);

    // If all remaining peers turn dead after a confirmed checksum failure, it fails cleanly with PIECE_VERIFY.
    state.badPieceEvents = 1;
    expect(evaluatePoisonSwarmTick(state, { statsState: "live", live: makeLive(98_304, 32_768, 2, 0), totalBytes: 1_000_000, now: 6_500, stallMs: 2_500 })).toEqual({
      shouldFail: true,
      shouldCheckPeerErrors: false,
    });

    // Scoped log parser matches `librqbit::torrent_state::live` lines with id/info_hash and rejects unscoped `file_ops` lines.
    const unscoped = "2026-12-12T13:29:24Z WARN librqbit::file_ops: the piece=3 hash does not match piece_length=32768";
    expect(parseScopedPieceVerifyLog(unscoped)).toBeNull();
    const scoped = "2026-12-12T13:29:24Z WARN librqbit::torrent_state::live: checksum for piece=3 did not validate. disconnecting peer. id=4 info_hash=94329CF2DF2F222D3E1A250165B3F0A94A9E898F addr=127.0.0.1:58614";
    expect(parseScopedPieceVerifyLog(scoped)).toEqual({
      rqbitId: 4,
      infoHash: "94329cf2df2f222d3e1a250165b3f0a94a9e898f",
    });
  });

  it("aborts RqbitProcess.start() cleanly when stop() is called mid-launch during port reservation", async () => {
    const proc = new RqbitProcess();
    const outDir = tmpDir();
    // Pass `process.execPath` as a stand-in file so `locateRqbit` succeeds even when `rqbit.exe` is absent on Linux CI;
    // `stop()` runs immediately while `start()` is awaiting `reserveFreePort()`, so no child should ever be spawned.
    const startPromise = proc.start({
      binaryPath: process.execPath,
      defaultOutputDir: outDir,
      dht: false,
      lsd: false,
      upnp: false,
      listenIp: "127.0.0.1",
      listenPort: 0,
    });
    const stopPromise = proc.stop();
    await expect(startPromise).rejects.toMatchObject({ code: "ENGINE_STOPPED" });
    await stopPromise;
    expect(proc.isRunning).toBe(false);
    expect(proc.current).toBeNull();
  });
});

describe.skipIf(mediaPrerequisitesAbsent)("RqbitTransferEngine with real bundled rqbit.exe on loopback", () => {
  it("lazily spawns on first transfer, supports per-file progress, pause/resume, peer/DHT diagnostics, and idle auto-unload", async () => {
    const binary = locateRqbit();
    expect(binary, "dist/tools/rqbit/rqbit.exe must exist on Windows").toBeTruthy();

    const swarm: Swarm = await startSwarm();
    closers.push(() => swarm.close());

    const engine = createRqbitEngine({
      executablePath: binary,
      stagingRoot: tmpDir(),
      network: LOOPBACK,
      idleUnloadMs: 400,
      pollMs: 100,
    });
    closers.push(() => engine.shutdown());

    // Lazy spawn: configure / info / setLimits / status do NOT start rqbit.exe.
    await engine.configure(LOOPBACK);
    await engine.info();
    await engine.setLimits({ downKbps: 0, upKbps: 0 });
    expect(engine.isAvailable()).toBe(true);
    expect(engine.state()).toMatchObject({ state: "stopped", available: true, pid: null });

    const events: Array<{ name: string; payload: Record<string, any> }> = [];
    engine.onEvent((event) => events.push({ name: event.name, payload: event.payload as Record<string, any> }));
    const waitEvent = async (name: string, ms = 30_000) => {
      const start = Date.now();
      while (Date.now() - start < ms) {
        const hit = events.find((e) => e.name === name);
        if (hit) return hit.payload;
        const err = events.find((e) => e.name === "acq.error");
        if (err && name !== "acq.error") throw new Error(`unexpected acq.error: ${JSON.stringify(err.payload)}`);
        await new Promise((r) => setTimeout(r, 30));
      }
      throw new Error(`timeout waiting for ${name}; saw ${events.map((e) => e.name).join(", ")}`);
    };

    const seeded = await swarm.seed({
      id: "rq-live",
      root: tmpDir(),
      name: "番剧包",
      files: [
        { path: "EP01.bin", bytes: 512 * 1024 },
        { path: "EP02.bin", bytes: 512 * 1024 },
      ],
      pieceLength: 32 * 1024,
    });

    const stateDir = tmpDir();
    const dir = path.join(stateDir, "data");
    await swarm.throttle(400);
    const added = await engine.add({ jobId: "rq1", magnet: seeded.magnet, dir, stateDir, selected: null });
    expect(added.infoHash).toBe(seeded.infoHash);

    const meta = await waitEvent("acq.metadata");
    expect(meta.files.map((f: { path: string }) => f.path)).toEqual(["番剧包/EP01.bin", "番剧包/EP02.bin"]);
    expect(engine.state().state).toBe("running");
    const pid = engine.state().pid!;
    expect(pid).toBeGreaterThan(0);

    await engine.select({ jobId: "rq1", indexes: [0] });
    await waitEvent("acq.progress");

    // Inspect live peer & DHT diagnostics while downloading.
    const livePeers = await engine.getPeerDetails?.("rq1");
    expect(Array.isArray(livePeers)).toBe(true);
    const dht = await engine.getDhtStats?.();
    expect(dht).toMatchObject({ enabled: false, nodes: 0 });

    // Pause and resume via in-engine hooks; getPeerDetails returns [] cleanly while paused.
    await engine.pause?.("rq1");
    expect((await engine.status()).jobs).toEqual([{ jobId: "rq1", infoHash: seeded.infoHash, state: "paused" }]);
    expect(await engine.getPeerDetails?.("rq1")).toEqual([]);

    await swarm.throttle(0);
    await engine.resume?.("rq1");

    const verified = await waitEvent("acq.verified");
    expect(verified.files).toEqual([{ index: 0, path: "番剧包/EP01.bin", length: 512 * 1024 }]);
    // Per-file progress was emitted before completion.
    expect(events.some((e) => e.name === "acq.progress" && typeof e.payload.fileProgress?.[0] === "number")).toBe(true);
    // File lock was released before acq.verified so moving the file succeeds immediately on Windows.
    const downloadedFile = path.join(dir, "番剧包", "EP01.bin");
    const movedFile = path.join(stateDir, "moved-ep01.bin");
    fs.renameSync(downloadedFile, movedFile);
    expect(crypto.createHash("sha256").update(fs.readFileSync(movedFile)).digest("hex")).toBe(seeded.files[0]!.sha256);

    // Idle auto-unload shuts down rqbit.exe cleanly after idleUnloadMs when 0 jobs remain.
    const waitIdle = Date.now();
    while (engine.state().state !== "stopped" && Date.now() - waitIdle < 10_000) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(engine.state()).toMatchObject({ state: "stopped", available: true, pid: null });
    expect(() => process.kill(pid, 0)).toThrow();
  }, 90_000);

  it("cancels an in-flight real rqbit.exe startup when stop() is called right after spawn and leaves no orphan process", async () => {
    const binary = locateRqbit();
    expect(binary, "dist/tools/rqbit/rqbit.exe must exist on Windows").toBeTruthy();

    const proc = new RqbitProcess();
    const startPromise = proc.start({
      binaryPath: binary!,
      defaultOutputDir: tmpDir(),
      dht: false,
      lsd: false,
      upnp: false,
      ipv4Only: true,
      listenIp: "127.0.0.1",
      listenPort: 0,
    });
    // Wait briefly so `reserveFreePort` completes and `spawn` is underway, then race `stop()`.
    await new Promise((r) => setTimeout(r, 30));
    await proc.stop();
    const outcome = await startPromise.then(
      (running) => ({ status: "resolved" as const, pid: running.pid }),
      (err: { code?: string }) => ({ status: "rejected" as const, code: err?.code }),
    );
    if (outcome.status === "rejected") {
      expect(outcome.code).toBe("ENGINE_STOPPED");
    } else if (outcome.pid) {
      expect(() => process.kill(outcome.pid!, 0)).toThrow();
    }
    expect(proc.isRunning).toBe(false);
    expect(proc.current).toBeNull();
  }, 30_000);

  it("schedules idle unload if a magnet job is removed while rqbit.exe is still starting up", async () => {
    const binary = locateRqbit();
    expect(binary, "dist/tools/rqbit/rqbit.exe must exist on Windows").toBeTruthy();

    const engine = createRqbitEngine({
      executablePath: binary,
      stagingRoot: tmpDir(),
      network: LOOPBACK,
      idleUnloadMs: 250,
      pollMs: 100,
    });
    closers.push(() => engine.shutdown());
    await engine.configure(LOOPBACK);

    const stateDir = tmpDir();
    const magnet = `magnet:?xt=urn:btih:${"a".repeat(40)}&tr=http://127.0.0.1:1/announce`;
    await engine.add({ jobId: "early-remove", magnet, dir: path.join(stateDir, "data"), stateDir, selected: null });
    // Remove right away while ensureProcess() is still spawning rqbit.exe.
    await engine.remove({ jobId: "early-remove" });

    // Even if rqbit finishes starting right after remove(), resolveMagnetAsync's early return schedules idle unload.
    await new Promise((r) => setTimeout(r, 800));
    const waitIdle = Date.now();
    while (engine.state().state !== "stopped" && Date.now() - waitIdle < 10_000) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(engine.state()).toMatchObject({ state: "stopped", available: true, pid: null });
  }, 30_000);
});
