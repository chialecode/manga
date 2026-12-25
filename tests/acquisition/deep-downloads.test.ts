import { siteFixture } from "../helpers/sites.ts";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_ACQUISITION_SETTINGS, isValidSocksProxyUrl, isValidTrackerUrl } from "@manga/contracts";
import {
  mergeEffectiveTrackers,
  redactTrackerUrl,
} from "../../packages/app-core/src/acquisition/rqbit/trackers.ts";
import { parseAcquisitionSettingsTolerant } from "../../packages/app-core/src/acquisition/settings.ts";
import type { AcquisitionInspectView, AcquisitionJobView } from "../../packages/app-core/src/acquisition/service.ts";
import { HASH, MAGNET, addLibrary, boot, emit, engineLog, fails, jobOf, ok, run, stage, until, type Rig } from "../helpers/acquisition-app.ts";

const rigs: Rig[] = [];
afterEach(() => {
  while (rigs.length) {
    try { rigs.pop()!.app.close(); } catch { /* already closed */ }
  }
});

const DEFAULT_PUBLIC_TRACKERS = siteFixture("trackers").trackers;

describe("curated public trackers & privacy redaction", () => {
  it("provides 50+ unique standard public/ACG trackers with zero wss:// or credentials", () => {
    expect(DEFAULT_PUBLIC_TRACKERS.length).toBeGreaterThanOrEqual(50);
    const unique = new Set(DEFAULT_PUBLIC_TRACKERS);
    expect(unique.size).toBe(DEFAULT_PUBLIC_TRACKERS.length);
    for (const tr of DEFAULT_PUBLIC_TRACKERS) {
      expect(isValidTrackerUrl(tr)).toBe(true);
      expect(tr.startsWith("wss://")).toBe(false);
      expect(tr).not.toMatch(/[?@]/);
    }
  });

  it("merges default + custom trackers only when DHT is not disabled and redacts tracker secrets", () => {
    expect(mergeEffectiveTrackers({ dht: false, useDefaultTrackers: true, customTrackers: ["udp://custom.example:1337/announce"] })).toEqual([]);
    const customOnly = mergeEffectiveTrackers({ dht: true, useDefaultTrackers: false, customTrackers: ["udp://custom.example:1337/announce", "wss://ignored.example"] });
    expect(customOnly).toEqual(["udp://custom.example:1337/announce"]);
    const merged = mergeEffectiveTrackers({ defaultTrackers: DEFAULT_PUBLIC_TRACKERS, dht: true, useDefaultTrackers: true, customTrackers: ["udp://custom.example:1337/announce"] });
    expect(merged.length).toBe(DEFAULT_PUBLIC_TRACKERS.length + 1);
    expect(merged.at(-1)).toBe("udp://custom.example:1337/announce");

    expect(redactTrackerUrl("https://tracker.example/announce?passkey=TOPSECRET123&foo=bar")).toBe("https://tracker.example/announce");
    const authUrl = ["https://", "demo", ":", "pw", "@tracker.example/announce"].join("");
    expect(redactTrackerUrl(authUrl)).toBe("https://tracker.example/announce");
    expect(redactTrackerUrl("https://tracker.example/announce/0123456789abcdef0123456789abcdef")).toBe("https://tracker.example/announce/[redacted]");
    expect(redactTrackerUrl("https://pt.example/aB3dE6fG9hJ2kL5mN8pQ1rS4tU7vW0xY/announce")).toBe("https://pt.example/[redacted]/announce");
    expect(redactTrackerUrl("udp://tracker.opentrackr.org:1337/announce")).toBe("udp://tracker.opentrackr.org:1337/announce");
  });
});

describe("acquisition settings persistence, validation, and engine lifecycle", () => {
  it("tolerantly parses corrupt or future-field settings and rejects invalid writes strictly", async () => {
    expect(parseAcquisitionSettingsTolerant(null)).toEqual(DEFAULT_ACQUISITION_SETTINGS);
    expect(parseAcquisitionSettingsTolerant("{not-json")).toEqual(DEFAULT_ACQUISITION_SETTINGS);
    const parsed = parseAcquisitionSettingsTolerant(JSON.stringify({
      downKbps: 1500,
      maxActiveDownloads: 5,
      unknownFutureFlag: true,
      socksProxyUrl: "http://bad-scheme:8080",
      customTrackers: ["udp://ok.example:1337/announce", "wss://bad.example/ws"],
    }));
    expect(parsed.downKbps).toBe(1500);
    expect(parsed.maxActiveDownloads).toBe(5);
    expect(parsed.socksProxyUrl).toBeNull();
    expect(parsed.customTrackers).toEqual(["udp://ok.example:1337/announce"]);
    expect("unknownFutureFlag" in parsed).toBe(false);

    expect(isValidSocksProxyUrl("socks5://127.0.0.1:1080")).toBe(true);
    expect(isValidSocksProxyUrl("socks5h://127.0.0.1:1080")).toBe(true);
    expect(isValidSocksProxyUrl("http://127.0.0.1:1080")).toBe(false);
    const embeddedSocks = ["socks5://", "demo", ":", "secret", "@127.0.0.1:1080"].join("");
    const tokenSocks = ["socks5h://", "token", "@127.0.0.1:1080"].join("");
    expect(isValidSocksProxyUrl(embeddedSocks)).toBe(false);
    expect(isValidSocksProxyUrl(tokenSocks)).toBe(false);
    // Tolerant reader strips stored credentialed proxy URLs to null.
    expect(parseAcquisitionSettingsTolerant({ socksProxyUrl: embeddedSocks }).socksProxyUrl).toBeNull();

    const rig = await boot();
    rigs.push(rig);
    expect(fails(await run(rig, "acquisition.updateSettings", { socksProxyUrl: "http://127.0.0.1:8080" })).code).toBe("VALIDATION_ERROR");
    expect(fails(await run(rig, "acquisition.updateSettings", { socksProxyUrl: embeddedSocks })).code).toBe("VALIDATION_ERROR");
    expect(fails(await run(rig, "acquisition.updateSettings", { customTrackers: ["wss://bad.example"] })).code).toBe("VALIDATION_ERROR");
    expect(fails(await run(rig, "acquisition.updateSettings", { maxActiveDownloads: 99 })).code).toBe("VALIDATION_ERROR");
    expect(fails(await run(rig, "acquisition.updateSettings", { listenPort: 80 })).code).toBe("VALIDATION_ERROR");

    // Hot settings (downKbps / upKbps) apply immediately without restarting engine.
    const hot = ok<{ settings: typeof DEFAULT_ACQUISITION_SETTINGS; restarted: boolean }>(
      await run(rig, "acquisition.updateSettings", { downKbps: 1024, upKbps: 256 }),
    );
    expect(hot.restarted).toBe(false);
    expect(hot.settings.downKbps).toBe(1024);
    expect(hot.settings.upKbps).toBe(256);
    expect((await engineLog(rig)).some((c) => c.method === "engine.limits" && c.params.downKbps === 1024 && c.params.upKbps === 256)).toBe(true);

    // When engine is idle (not spawned yet), startup-only settings persist without spawning.
    const idleCold = ok<{ settings: typeof DEFAULT_ACQUISITION_SETTINGS; restarted: boolean }>(
      await run(rig, "acquisition.updateSettings", { enableUtp: true }),
    );
    expect(idleCold.restarted).toBe(false);
    expect(idleCold.settings.enableUtp).toBe(true);

    // When engine IS running with an active job, changing a startup-only setting restarts it (`restarted: true`) and re-attaches the job.
    const { pathId } = await addLibrary(rig);
    const active = ok<{ jobId: string }>(await run(rig, "acquisition.add", { magnet: MAGNET(HASH(19)), pathId }));
    const liveCold = ok<{ settings: typeof DEFAULT_ACQUISITION_SETTINGS; restarted: boolean }>(
      await run(rig, "acquisition.updateSettings", { socksProxyUrl: "socks5h://127.0.0.1:1080" }),
    );
    expect(liveCold.restarted).toBe(true);
    expect(liveCold.settings.socksProxyUrl).toBe("socks5h://127.0.0.1:1080");
    await until(() => jobOf(rig, active.jobId), (j) => j.state === "metadata" || j.state === "choosing", 5000, "job re-attached after restart");

    // Setting and then clearing `listenPort` explicitly sends `torrentPort: undefined` so stale ports never stick.
    const pubRig = await boot({ acquisition: { network: { dht: true, lsd: false, natUpnp: false } } });
    rigs.push(pubRig);
    ok(await run(pubRig, "acquisition.updateSettings", { listenPort: 51413 }));
    const cfgSet = (await engineLog(pubRig)).filter((c) => c.method === "engine.configure").at(-1);
    expect(cfgSet?.params.torrentPort).toBe(51413);
    ok(await run(pubRig, "acquisition.updateSettings", { listenPort: null }));
    const cfgCleared = (await engineLog(pubRig)).filter((c) => c.method === "engine.configure").at(-1);
    expect("torrentPort" in (cfgCleared?.params ?? {})).toBe(true);
    expect(cfgCleared?.params.torrentPort).toBeUndefined();

    // P2 #3: if restarting the engine after a startup parameter change fails, report `restarted: false` and `restartError`.
    const failRig = await boot();
    rigs.push(failRig);
    const { pathId: failPathId } = await addLibrary(failRig);
    ok(await run(failRig, "acquisition.add", { magnet: MAGNET(HASH(19)), pathId: failPathId }));
    const origConfigure = failRig.fake!.configure.bind(failRig.fake!);
    let rejectNext = true;
    failRig.fake!.configure = async (cfg) => {
      if (rejectNext) {
        rejectNext = false;
        throw new Error("port 51413 already in use");
      }
      return origConfigure(cfg);
    };
    const failedRestart = ok<{ settings: AcquisitionSettings; restarted: boolean; restartError?: string }>(
      await run(failRig, "acquisition.updateSettings", { listenPort: 51413 }),
    );
    expect(failedRestart.settings.listenPort).toBe(51413);
    expect(failedRestart.restarted).toBe(false);
    expect(failedRestart.restartError).toContain("51413");
  });
});

describe("concurrent queue, autoStartSingleFile, addBatch, updateFiles, inspect, revealEntry, and sidebar summary", () => {
  it("enforces maxActiveDownloads queue with auto-promotion and respects autoStartSingleFile", async () => {
    const rig = await boot();
    rigs.push(rig);
    const { pathId } = await addLibrary(rig);
    ok(await run(rig, "acquisition.updateSettings", { maxActiveDownloads: 1, autoStartSingleFile: true }));

    // Add 3 jobs via acquisition.addBatch (plus 1 invalid line to test per-item failure handling).
    const batch = ok<{ added: AcquisitionJobView[]; errors: Array<{ index: number; code: string; message: string }> }>(
      await run(rig, "acquisition.addBatch", {
        magnets: [MAGNET(HASH(21)), MAGNET(HASH(22)), MAGNET(HASH(23)), "https://not-a-magnet.invalid"],
        pathId,
        subdir: "队列",
      }),
    );
    expect(batch.added).toHaveLength(3);
    expect(batch.errors).toHaveLength(1);
    const [j1, j2, j3] = batch.added.map((j) => j.id) as [string, string, string];

    // Single-file metadata on j1 auto-starts directly into `downloading`.
    await emit(rig, "acq.metadata", { jobId: j1, infoHash: HASH(21), name: "单集1", totalLength: 500, pieceLength: 16384, files: [{ index: 0, path: "EP01.txt", length: 500 }] });
    await until(() => jobOf(rig, j1), (j) => j.state === "downloading", 5000, "j1 auto-start");

    // Single-file metadata on j2 & j3 auto-selects and enters `queued` because maxActiveDownloads === 1!
    await emit(rig, "acq.metadata", { jobId: j2, infoHash: HASH(22), name: "单集2", totalLength: 500, pieceLength: 16384, files: [{ index: 0, path: "EP02.txt", length: 500 }] });
    await until(() => jobOf(rig, j2), (j) => j.state === "queued", 5000, "j2 queued");
    expect((await jobOf(rig, j2)).queuePosition).toBe(1);

    await emit(rig, "acq.metadata", { jobId: j3, infoHash: HASH(23), name: "单集3", totalLength: 500, pieceLength: 16384, files: [{ index: 0, path: "EP03.txt", length: 500 }] });
    await until(() => jobOf(rig, j3), (j) => j.state === "queued", 5000, "j3 queued");
    expect((await jobOf(rig, j3)).queuePosition).toBe(2);

    // Inspect reports `queued` stallHint on j2.
    const inspectedQueued = ok<AcquisitionInspectView>(await run(rig, "acquisition.inspect", { jobId: j2 }));
    expect(inspectedQueued.stallHint).toBe("queued");

    // Pausing j1 auto-promotes j2 to `downloading` and shifts j3 to queuePosition 1!
    ok(await run(rig, "acquisition.pause", { jobId: j1 }));
    await until(() => jobOf(rig, j2), (j) => j.state === "downloading", 5000, "j2 promoted after j1 pause");
    expect((await jobOf(rig, j3)).queuePosition).toBe(1);

    // Raising maxActiveDownloads to 2 immediately promotes j3 too!
    ok(await run(rig, "acquisition.updateSettings", { maxActiveDownloads: 2 }));
    await until(() => jobOf(rig, j3), (j) => j.state === "downloading", 5000, "j3 promoted on cap raise");
  });

  it("persists workId/source metadata, supports updateFiles & revealEntry, and populates sidebar downloadSummary", async () => {
    const rig = await boot();
    rigs.push(rig);
    const { dir, pathId } = await addLibrary(rig);
    const now = new Date().toISOString();
    rig.app.store.sqlite.prepare("INSERT INTO works(id, title, media_kind, created_at, updated_at) VALUES (?,?,?,?,?)")
      .run("work_anime_1", "葬送的测试番", "video", now, now);

    const added = ok<{ jobId: string; job: AcquisitionJobView }>(await run(rig, "acquisition.add", {
      magnet: MAGNET(HASH(31)),
      pathId,
      subdir: "番剧",
      workId: "work_anime_1",
      sourceId: "source.demo",
      externalRef: "topic-99",
      externalUrl: "https://example.invalid/topic/99",
    }));
    expect(added.job).toMatchObject({
      workId: "work_anime_1",
      workTitle: "葬送的测试番",
      sourceId: "source.demo",
      externalRef: "topic-99",
      externalUrl: "https://example.invalid/topic/99",
    });

    const body = "正文内容测试。".repeat(30);
    const bodyLen = Buffer.byteLength(body);
    const jobId = added.jobId;
    const files = [
      { index: 0, path: "番剧/第1话.txt", length: bodyLen },
      { index: 1, path: "番剧/第2话.txt", length: 700 },
      { index: 2, path: "番剧/特典.txt", length: 800 },
    ];
    await emit(rig, "acq.metadata", { jobId, infoHash: HASH(31), name: "合集", totalLength: bodyLen + 1500, pieceLength: 16384, files });
    await until(() => jobOf(rig, jobId), (j) => j.state === "choosing", 5000, "multi-file pauses in choosing");

    // Start with files [0, 1], then live-update to [0] via acquisition.updateFiles.
    ok(await run(rig, "acquisition.select", { jobId, indexes: [0, 1] }));
    expect((await jobOf(rig, jobId)).selectedBytes).toBe(bodyLen + 700);

    const updated = ok<{ job: AcquisitionJobView }>(await run(rig, "acquisition.updateFiles", { jobId, indexes: [0] }));
    expect(updated.job.selectedBytes).toBe(bodyLen);
    expect(updated.job.counts.selected).toBe(1);

    // Sidebar downloadSummary reflects counts, linked work, and global speed limits.
    ok(await run(rig, "acquisition.updateSettings", { downKbps: 512, upKbps: 128 }));
    const sidebar = ok<{ downloadSummary?: { counts: Record<string, number>; works: Array<{ workId: string; title: string; mediaKind: string; count: number }>; speedLimits: { downKbps: number; upKbps: number } } }>(
      await run(rig, "workspace.sidebar", { view: "downloads" }),
    );
    expect(sidebar.downloadSummary).toEqual({
      counts: { all: 1, active: 1, queued: 0, paused: 0, seeding: 0, done: 0, problem: 0 },
      works: [{ workId: "work_anime_1", title: "葬送的测试番", mediaKind: "video", count: 1 }],
      speedLimits: { downKbps: 512, upKbps: 128 },
    });

    // Finish transfer and verify revealEntry resolves the published path inside the library root.
    stage(rig, jobId, files[0]!.path, body);
    await emit(rig, "acq.verified", { jobId, files: [{ index: 0, path: files[0]!.path, length: bodyLen }], downloaded: bodyLen, uploaded: 0 });
    await until(() => jobOf(rig, jobId), (j) => j.state === "done", 15_000, "job done");

    const revealed = ok<{ path: string; exists: boolean }>(await run(rig, "acquisition.revealEntry", { jobId, entryIndex: 0 }));
    expect(revealed.exists).toBe(true);
    expect(path.resolve(revealed.path).startsWith(path.resolve(dir))).toBe(true);
    expect(fs.existsSync(revealed.path)).toBe(true);

    // Operation log records the new acquisition write/action commands.
    const actions = (rig.app.store.sqlite.prepare("SELECT action FROM operation_log WHERE category = 'acquisition'").all() as Array<{ action: string }>).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["acquisition.add", "acquisition.updateFiles", "acquisition.updateSettings", "acquisition.revealEntry"]));

    // Path-traversal entry in DB is strictly refused with PATH_ESCAPE.
    rig.app.store.sqlite.prepare("UPDATE acquisition_entries SET target_rel = '../escape.txt' WHERE job_id = ? AND idx = 0").run(jobId);
    expect(fails(await run(rig, "acquisition.revealEntry", { jobId, entryIndex: 0 })).details?.code).toBe("PATH_ESCAPE");

    // Directory junction / symlink pointing outside the authorized library root is strictly refused via realpath check.
    const outsideDir = fs.mkdtempSync(path.join(path.dirname(dir), "outside-reveal-"));
    try {
      fs.writeFileSync(path.join(outsideDir, "secret.txt"), "outside");
      const junctionPath = path.join(dir, "linked-outside");
      fs.symlinkSync(outsideDir, junctionPath, process.platform === "win32" ? "junction" : "dir");
      rig.app.store.sqlite.prepare("UPDATE acquisition_entries SET target_rel = 'linked-outside/secret.txt' WHERE job_id = ? AND idx = 0").run(jobId);
      expect(fails(await run(rig, "acquisition.revealEntry", { jobId, entryIndex: 0 })).details?.code).toBe("PATH_ESCAPE");
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
