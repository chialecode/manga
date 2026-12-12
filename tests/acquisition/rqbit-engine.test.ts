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
import { LOOPBACK } from "../helpers/acquisition-rig.ts";
import { startSwarm, type Swarm } from "../helpers/bt-swarm.ts";
import { tmpDir } from "../helpers/plugin-fixtures.ts";
import { mediaPrerequisitesAbsent } from "../helpers/prerequisites.ts";

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!().catch(() => undefined);
});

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

  it("converts rqbit MiB/s speed, ETA duration, SOCKS5 URL validation, and redacts sensitive secrets", () => {
    expect(rqbitSpeedToBytesPerSec({ mbps: 2.5, human_readable: "2.50 MiB/s" })).toBe(Math.round(2.5 * 1024 * 1024));
    expect(rqbitSpeedToBytesPerSec(null)).toBe(0);
    expect(rqbitEtaSeconds({ duration: { secs: 12, nanos: 600_000_000 }, human_readable: "12s" })).toBe(13);
    expect(rqbitEtaSeconds(null)).toBeNull();
    expect(validateSocksUrl("")).toBeNull();
    expect(validateSocksUrl("socks5h://127.0.0.1:1080")).toBe("socks5h://127.0.0.1:1080");
    expect(() => validateSocksUrl("http://127.0.0.1:8080")).toThrow(/socks5/i);
    const cleaned = redactRqbitText("failed magnet:?xt=urn:btih:abc&tr=http://t/?passkey=SECRET1 via socks5://user:pass@127.0.0.1:1080");
    expect(cleaned).not.toContain("SECRET1");
    expect(cleaned).not.toContain("user:pass");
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
});
