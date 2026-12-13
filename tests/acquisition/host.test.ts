import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AcquisitionCrash, type AcquisitionFault } from "../../packages/app-core/src/acquisition/service.ts";
import { HASH, MAGNET, addLibrary, boot, emit, engineLog, fails, jobOf, ok, run, stage, until, waitState, type Rig } from "../helpers/acquisition-app.ts";
import { DRIVE } from "../helpers/hostile-input.ts";

const rigs: Rig[] = [];
afterEach(() => { while (rigs.length) { try { rigs.pop()!.app.close(); } catch { /* closed already */ } } });
const start = async (options: Parameters<typeof boot>[0] = {}) => { const rig = await boot(options); rigs.push(rig); return rig; };

const chapter = (title: string) => `${title}\n\n${"这是用于下载测试的一段合成文字。".repeat(20)}\n`;
type File = { path: string; text: string };
const FILES: File[] = [{ path: "季卷/第1话.txt", text: chapter("第一话") }, { path: "季卷/第2话.txt", text: chapter("第二话") }, { path: "季卷/说明.nfo", text: "not a book" }];
const entryOf = (files: File[]) => files.map((file, index) => ({ index, path: file.path, length: Buffer.byteLength(file.text) }));

/** A job whose files are known and waiting to be chosen. */
async function begin(ctx: Rig, pathId: string, n: number, files: File[] = FILES, extra: Record<string, unknown> = {}): Promise<string> {
  const added = ok<{ jobId: string }>(await run(ctx, "acquisition.add", { magnet: MAGNET(HASH(n)), pathId, subdir: "下载", ...extra }));
  await emit(ctx, "acq.metadata", { jobId: added.jobId, infoHash: HASH(n), name: "季卷", totalLength: files.reduce((sum, file) => sum + Buffer.byteLength(file.text), 0), pieceLength: 16384, files: entryOf(files) });
  await waitState(ctx, added.jobId, ["choosing"]);
  return added.jobId;
}
/** The engine's side of a finished transfer: the files are staged and verified. */
async function finishTransfer(ctx: Rig, jobId: string, files: File[], indexes: number[]) {
  for (const index of indexes) stage(ctx, jobId, files[index]!.path, files[index]!.text);
  await emit(ctx, "acq.verifying", { jobId });
  await emit(ctx, "acq.verified", { jobId, files: indexes.map((index) => ({ ...entryOf(files)[index]! })), downloaded: 1000, uploaded: 0 });
}
const choose = async (ctx: Rig, jobId: string, indexes: number[]) => ok(await run(ctx, "acquisition.select", { jobId, indexes }));
const finish = async (ctx: Rig, jobId: string) => { await ctx.app.acquisition.whenSettled(jobId); return jobOf(ctx, jobId); };
const lib = (dir: string, rel: string) => path.join(dir, ...rel.split("/"));
const resourceCount = (rig: Rig) => (rig.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM resources").get() as { n: number }).n;
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)).map((rel) => `${entry.name}/${rel}`) : [entry.name]));

describe("what a download needs from the engine, and what it refuses", () => {
  it("says why it takes no job when the built-in engine's files are missing, and keeps the page", async () => {
    const ctx = await start();
    ctx.fake!.available = false;
    const { pathId } = await addLibrary(ctx);
    expect(ok<{ engine: { available: boolean; running: boolean; reason: string } }>(await run(ctx, "acquisition.list", {})).engine).toMatchObject({ available: false, running: false, reason: "no-engine" });
    expect(fails(await run(ctx, "acquisition.add", { magnet: MAGNET(HASH(1)), pathId })).details?.reason).toBe("no-engine");
    expect(ok<{ jobs: unknown[] }>(await run(ctx, "acquisition.list", {})).jobs).toHaveLength(0);
    expect((ctx.app.workspace() as { uiFacets: string[] }).uiFacets).toContain("acquisition");
  });

  it("offers the downloads page out of the box with no plugin installed, and not while the feature is off (A-160)", async () => {
    const ctx = await start();
    expect(ok<{ plugins: unknown[] }>(await run(ctx, "plugin.list", {})).plugins).toEqual([]);
    expect((ctx.app.workspace() as { uiFacets: string[] }).uiFacets).toContain("acquisition");
    // The engine is there but not started: nothing runs until a download needs it.
    expect(ok<{ engine: Record<string, unknown> }>(await run(ctx, "acquisition.list", {})).engine).toMatchObject({ available: true, running: true, reason: null, state: "stopped" });
    expect(ctx.fake!.state().state).toBe("stopped");
    ok(await run(ctx, "settings.setModule", { featureId: "acquisition", enabled: false }));
    expect((ctx.app.workspace() as { uiFacets: string[] }).uiFacets).not.toContain("acquisition");
    ok(await run(ctx, "settings.setModule", { featureId: "acquisition", enabled: true }));
    expect((ctx.app.workspace() as { uiFacets: string[] }).uiFacets).toContain("acquisition");
  });

  it("refuses a BitTorrent v2-only magnet link with its own reason, and takes a hybrid one by its v1 hash", async () => {
    const ctx = await start();
    const { pathId } = await addLibrary(ctx);
    const v2 = `magnet:?xt=urn:btmh:1220${"c".repeat(64)}&dn=v2`;
    const refused = fails(await run(ctx, "acquisition.add", { magnet: v2, pathId }));
    expect(refused).toMatchObject({ code: "UNSUPPORTED_FORMAT", details: { reason: "bt-v2" } });
    expect(ok<{ jobs: unknown[] }>(await run(ctx, "acquisition.list", {})).jobs).toHaveLength(0);
    const hybrid = `magnet:?xt=urn:btih:${HASH(2)}&xt=urn:btmh:1220${"c".repeat(64)}&dn=hybrid`;
    const added = ok<{ job: { infoHash: string } }>(await run(ctx, "acquisition.add", { magnet: hybrid, pathId }));
    expect(added.job.infoHash).toBe(HASH(2));
  });

  it("refuses a source that is not a torrent, an unknown library path, a folder that leaves the library, and the same torrent twice", async () => {
    const ctx = await start();
    const { pathId } = await addLibrary(ctx);
    expect(fails(await run(ctx, "acquisition.add", { magnet: "https://example.invalid/file.zip", pathId })).details?.reason).toBe("source");
    expect(fails(await run(ctx, "acquisition.add", { magnet: "magnet:?dn=nothing", pathId })).details?.reason).toBe("source");
    expect(fails(await run(ctx, "acquisition.add", { magnet: MAGNET(HASH(1)), pathId: "nope" })).code).toBe("NOT_FOUND");
    expect(fails(await run(ctx, "acquisition.add", { magnet: MAGNET(HASH(1)), pathId, subdir: "../outside" })).details?.reason).toBe("subdir");
    expect(fails(await run(ctx, "acquisition.add", { magnet: MAGNET(HASH(1)), pathId, subdir: `${DRIVE}:/Windows` })).details?.reason).toBe("subdir");
    ok(await run(ctx, "acquisition.add", { magnet: MAGNET(HASH(1)), pathId }));
    const again = fails(await run(ctx, "acquisition.add", { magnet: MAGNET(HASH(1).toUpperCase()), pathId }));
    expect(again.details?.reason).toBe("duplicate");
    expect(ok<{ jobs: unknown[] }>(await run(ctx, "acquisition.list", {})).jobs).toHaveLength(1);
    // The engine's own refusal leaves no job behind.
    expect(fails(await run(ctx, "acquisition.add", { magnet: MAGNET("bad".padEnd(40, "0")), pathId })).details?.reason).toBe("source");
    expect(ok<{ jobs: unknown[] }>(await run(ctx, "acquisition.list", {})).jobs).toHaveLength(1);
  });

  it("does not trust the engine's file names: a path that leaves the download folder fails the job and writes nothing", async () => {
    const ctx = await start();
    const { dir, pathId } = await addLibrary(ctx);
    const added = ok<{ jobId: string }>(await run(ctx, "acquisition.add", { magnet: MAGNET(HASH(2)), pathId }));
    await emit(ctx, "acq.metadata", { jobId: added.jobId, infoHash: HASH(2), name: "x", totalLength: 3, pieceLength: 16384, files: [{ index: 0, path: "../evil.txt", length: 3 }] });
    const job = await waitState(ctx, added.jobId, ["failed"]);
    expect(job).toMatchObject({ stage: "transfer", error: { code: "PATH_ESCAPE" } });
    expect(fs.existsSync(path.join(path.dirname(ctx.app.acquisition.stagingOf(added.jobId)), "evil.txt"))).toBe(false);
    expect(walk(dir)).toEqual([]);
    expect((await engineLog(ctx)).some((call) => call.method === "engine.remove" && call.params.jobId === added.jobId)).toBe(true);
  });

  it("keeps the source out of what the person sees, the notices and the operation log", async () => {
    const ctx = await start();
    const { pathId } = await addLibrary(ctx);
    const notices: string[] = [];
    ctx.app.onNotice((notice) => notices.push(JSON.stringify(notice)));
    const jobId = await begin(ctx, pathId, 3);
    await choose(ctx, jobId, [0]);
    const seen = [JSON.stringify(ok(await run(ctx, "acquisition.list", {}))), JSON.stringify(ok(await run(ctx, "acquisition.get", { jobId }))), ...notices, JSON.stringify(ctx.app.store.sqlite.prepare("SELECT * FROM operation_log").all())].join("\n");
    expect(seen).not.toContain("SECRETKEY123");
    expect(seen).not.toContain("magnet:?");
    expect(seen).not.toContain("tracker.example.invalid");
    const logged = ctx.app.store.sqlite.prepare("SELECT category, action, object_kind AS kind FROM operation_log WHERE action LIKE 'acquisition.%'").all();
    expect(logged).toEqual(expect.arrayContaining([{ category: "acquisition", action: "acquisition.add", kind: "download" }, { category: "acquisition", action: "acquisition.select", kind: "download" }]));
  });

  it("normalizes 32-char Base32 magnet hashes to 40-char lowercase hex and refuses Base32/hex duplicates immediately", async () => {
    const ctx = await start();
    const { pathId } = await addLibrary(ctx);
    const base32Magnet = "magnet:?xt=urn:btih:LGFNYW4QJ7YYHRTQLK4WE74OHY7Z7JQG";
    const hexHash = "598adc5b904ff183c6705ab9627f8e3e3f9fa606";
    const hexMagnet = `magnet:?xt=urn:btih:${hexHash}`;

    const added = ok<{ jobId: string; job: { infoHash: string } }>(await run(ctx, "acquisition.add", { magnet: base32Magnet, pathId }));
    expect(added.job.infoHash).toBe(hexHash);

    // Adding the equivalent 40-char hex magnet is refused immediately before calling the engine again.
    const addCallsBefore = (await engineLog(ctx)).filter((c) => c.method === "engine.add").length;
    expect(fails(await run(ctx, "acquisition.add", { magnet: hexMagnet, pathId })).details?.reason).toBe("duplicate");
    expect((await engineLog(ctx)).filter((c) => c.method === "engine.add").length).toBe(addCallsBefore);
  });
});

describe("choosing files, the limit set for a download, and the room it needs", () => {
  it("checks the chosen files against the limit and the free space before anything is downloaded", async () => {
    let room: number | null = null;
    const ctx = await start({ acquisition: { freeBytes: () => room } });
    const { pathId } = await addLibrary(ctx);
    const jobId = await begin(ctx, pathId, 4, FILES, { budget: { maxBytes: 300 } });
    expect(fails(await run(ctx, "acquisition.select", { jobId, indexes: [0, 1] })).code).toBe("QUOTA_EXCEEDED");
    expect((await jobOf(ctx, jobId)).state).toBe("choosing");
    expect((await engineLog(ctx)).some((call) => call.method === "engine.select")).toBe(false);
    ok(await run(ctx, "acquisition.select", { jobId, indexes: [0], budget: { maxBytes: 100_000_000 } }));
    room = 1000;
    const second = await begin(ctx, pathId, 5);
    expect(fails(await run(ctx, "acquisition.select", { jobId: second, indexes: [0] })).code).toBe("DISK_FULL");
    room = null;
    expect(fails(await run(ctx, "acquisition.select", { jobId: second, indexes: [9] })).details?.reason).toBe("index");
    const picked = ok<{ job: { state: string; selectedBytes: number } }>(await run(ctx, "acquisition.select", { jobId: second, indexes: [0, 1] }));
    expect(picked.job).toMatchObject({ state: "downloading", selectedBytes: entryOf(FILES).slice(0, 2).reduce((sum, file) => sum + file.length, 0) });
    expect((await engineLog(ctx)).filter((call) => call.method === "engine.select").map((call) => call.params.indexes)).toEqual([[0], [0, 1]]);
  });

  it("applies the strictest speed limit of the jobs that are running to the engine", async () => {
    const ctx = await start();
    const { pathId } = await addLibrary(ctx);
    const a = await begin(ctx, pathId, 6, FILES, { budget: { downKbps: 500, upKbps: 100 } });
    const b = await begin(ctx, pathId, 7, FILES, { budget: { downKbps: 200 } });
    const limits = async () => (await engineLog(ctx)).filter((call) => call.method === "engine.limits").map((call) => call.params).at(-1);
    expect(await limits()).toEqual({ downKbps: 200, upKbps: 100 });
    ok(await run(ctx, "acquisition.cancel", { jobId: b }));
    expect(await limits()).toEqual({ downKbps: 500, upKbps: 100 });
    ok(await run(ctx, "acquisition.cancel", { jobId: a }));
    expect(await limits()).toEqual({ downKbps: 0, upKbps: 0 });
  });
});

describe.each([["with a hard link (one volume)", false], ["with a copy (as across volumes)", true]])("publishing into the library, %s", (_label, forceCopy) => {
  it("moves the chosen files in under the folder asked for, imports what the library can read, and leaves nothing behind", async () => {
    const ctx = await start({ acquisition: { forceCopy } });
    const { dir, pathId } = await addLibrary(ctx);
    const jobId = await begin(ctx, pathId, 10);
    await choose(ctx, jobId, [0, 1, 2]);
    await finishTransfer(ctx, jobId, FILES, [0, 1, 2]);
    const job = await finish(ctx, jobId);
    expect(job).toMatchObject({ state: "done", error: null, counts: { selected: 3, published: 3, imported: 2, skipped: 1, failed: 0 }, seeding: { enabled: false } });
    expect(walk(dir).sort()).toEqual(["下载/季卷/第1话.txt", "下载/季卷/第2话.txt", "下载/季卷/说明.nfo"]);
    expect(fs.readFileSync(lib(dir, "下载/季卷/第1话.txt"), "utf8")).toBe(FILES[0]!.text);
    expect(job.entries!.map((entry) => [entry.index, entry.publishState, entry.importState, entry.note])).toEqual([[0, "published", "imported", null], [1, "published", "imported", null], [2, "published", "skipped", "not-recognized"]]);
    const resource = ctx.app.store.sqlite.prepare("SELECT r.title FROM resources r WHERE r.id = ?").get(job.entries![0]!.resourceId) as { title: string } | undefined;
    expect(resource).toBeTruthy();
    // The staged data is gone; no temporary file is left in the library.
    expect(fs.existsSync(path.join(ctx.app.acquisition.stagingOf(jobId), "data"))).toBe(false);
    expect(walk(dir).some((name) => name.includes(".publish"))).toBe(false);
    // Sharing is off unless asked for (Q-15).
    expect((await engineLog(ctx)).some((call) => call.method === "engine.seed")).toBe(false);
  });

  it("downloads only the files chosen", async () => {
    const ctx = await start({ acquisition: { forceCopy } });
    const { dir, pathId } = await addLibrary(ctx);
    const jobId = await begin(ctx, pathId, 11);
    await choose(ctx, jobId, [1]);
    await finishTransfer(ctx, jobId, FILES, [1]);
    const job = await finish(ctx, jobId);
    expect(job.state).toBe("done");
    expect(walk(dir)).toEqual(["下载/季卷/第2话.txt"]);
    expect(job.counts).toMatchObject({ files: 3, selected: 1, published: 1, imported: 1 });
  });

  it("never replaces a file that is there: a different one makes a numbered name, the same one is adopted, and both are told apart by content", async () => {
    const ctx = await start({ acquisition: { forceCopy } });
    const { dir, pathId } = await addLibrary(ctx);
    fs.mkdirSync(lib(dir, "下载/季卷"), { recursive: true });
    fs.writeFileSync(lib(dir, "下载/季卷/第1话.txt"), "someone else's file with the same name");
    fs.writeFileSync(lib(dir, "下载/季卷/第2话.txt"), FILES[1]!.text);
    const jobId = await begin(ctx, pathId, 12);
    await choose(ctx, jobId, [0, 1]);
    await finishTransfer(ctx, jobId, FILES, [0, 1]);
    const job = await finish(ctx, jobId);
    expect(job.state).toBe("done");
    expect(fs.readFileSync(lib(dir, "下载/季卷/第1话.txt"), "utf8")).toBe("someone else's file with the same name");
    expect(fs.readFileSync(lib(dir, "下载/季卷/第1话 (2).txt"), "utf8")).toBe(FILES[0]!.text);
    expect(walk(dir).sort()).toEqual(["下载/季卷/第1话 (2).txt", "下载/季卷/第1话.txt", "下载/季卷/第2话.txt"]);
    expect(job.entries!.map((entry) => entry.targetPath)).toEqual(["下载/季卷/第1话 (2).txt", "下载/季卷/第2话.txt", null]);
    // A numbered name is not the name the torrent expects, so it cannot be shared back.
    expect(job.seeding.possible).toBe(false);
  });

  it("repeats a publish that stopped between its steps, without a duplicate or a lost file (a crash at each point)", async () => {
    const points: AcquisitionFault[] = ["after-verify", "after-publish", "before-import", "after-scan"];
    for (const point of points) {
      let crashAt: AcquisitionFault | null = point;
      const first = await boot({ acquisition: { forceCopy, fault: (at) => { if (at === crashAt) { crashAt = null; throw new AcquisitionCrash(); } } } });
      rigs.push(first);
      const { dir, pathId } = await addLibrary(first);
      const jobId = await begin(first, pathId, 20);
      await choose(first, jobId, [0, 1]);
      await finishTransfer(first, jobId, FILES, [0, 1]);
      await first.app.acquisition.whenSettled(jobId);
      // The process "died" here: the job still says it is being published or imported.
      expect(["publishing", "importing"], point).toContain((await jobOf(first, jobId)).state);
      first.app.close();
      const second = await start({ profileRoot: first.profileRoot, acquisition: { forceCopy } });
      const job = await waitState(second, jobId, ["done"], 20_000);
      expect(job.counts, point).toMatchObject({ selected: 2, published: 2, imported: 2 });
      expect(walk(dir).sort(), point).toEqual(["下载/季卷/第1话.txt", "下载/季卷/第2话.txt"]);
      expect(fs.readFileSync(lib(dir, "下载/季卷/第1话.txt"), "utf8"), point).toBe(FILES[0]!.text);
      expect(resourceCount(second), point).toBe(2);
      second.app.close();
    }
  });

  it("stops a job at the stage that failed and finishes it when that stage is retried", async () => {
    let room: number | null = null;
    let breakScan = true;
    const ctx = await start({ acquisition: { forceCopy: true, freeBytes: () => room, fault: (at) => { if (at === "after-scan" && breakScan) throw new Error("the scan could not be completed"); } } });
    const { dir, pathId } = await addLibrary(ctx);
    const jobId = await begin(ctx, pathId, 30);
    await choose(ctx, jobId, [0, 1]);
    room = 10;
    await finishTransfer(ctx, jobId, FILES, [0, 1]);
    let job = await finish(ctx, jobId);
    expect(job).toMatchObject({ state: "failed", stage: "publish", error: { code: "DISK_FULL" } });
    expect(walk(dir)).toEqual([]);
    expect(fails(await run(ctx, "acquisition.retryImport", { jobId })).details?.reason).toBe("state");
    room = null;
    ok(await run(ctx, "acquisition.retryPublish", { jobId }));
    job = await finish(ctx, jobId);
    expect(job).toMatchObject({ state: "failed", stage: "import", error: { code: "SCAN_FAILED" } });
    expect(job.counts.published).toBe(2);
    breakScan = false;
    ok(await run(ctx, "acquisition.retryImport", { jobId }));
    job = await finish(ctx, jobId);
    expect(job).toMatchObject({ state: "done", counts: { published: 2, imported: 2 } });
    expect(walk(dir).sort()).toEqual(["下载/季卷/第1话.txt", "下载/季卷/第2话.txt"]);
  });

  it("reports files the library could not read, and asks again only when the person does", async () => {
    const ctx = await start({ acquisition: { forceCopy } });
    const { dir, pathId } = await addLibrary(ctx);
    const files: File[] = [{ path: "坏书.epub", text: `PK${"x".repeat(100)}` }, { path: "好书.txt", text: chapter("好书") }];
    const jobId = await begin(ctx, pathId, 31, files);
    await choose(ctx, jobId, [0, 1]);
    await finishTransfer(ctx, jobId, files, [0, 1]);
    const job = await finish(ctx, jobId);
    expect(job).toMatchObject({ state: "failed", stage: "import", error: { code: "IMPORT_FAILED" } });
    expect(job.entries!.map((entry) => entry.importState)).toEqual(["failed", "imported"]);
    expect(walk(dir).sort()).toEqual(["下载/坏书.epub", "下载/好书.txt"]);
    // The good file is in the library; asking again does not add it twice.
    ok(await run(ctx, "acquisition.retryImport", { jobId }));
    const again = await finish(ctx, jobId);
    expect(again.state).toBe("failed");
    expect(resourceCount(ctx)).toBe(1);
  });
});


/** A second volume to publish onto: `MANGA_TEST_OTHER_VOLUME` when set (e.g. a worktree on the temp drive), else `dist/` under the repository when it is on another drive than the system's temporary folder. */
const otherVolume = (() => {
  const tmpDev = fs.statSync(os.tmpdir()).dev;
  for (const candidate of [process.env.MANGA_TEST_OTHER_VOLUME, path.resolve(import.meta.dirname, "../../dist")]) {
    if (!candidate) continue;
    try { fs.mkdirSync(candidate, { recursive: true }); if (fs.statSync(candidate).dev !== tmpDev) return candidate; } catch { /* try next */ }
  }
  return null;
})();

describe("a process that dies in the middle of publishing", () => {
  it.each([["after-verify", false], ["after-publish", false], ["after-publish", true], ["before-import", false], ["after-scan", true]] as const)("is picked up by the next start at %s (copy: %s) and finishes without a duplicate or a lost file", async (point, copy) => {
    const profile = path.join(os.tmpdir(), `manga-crash-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    const library = fs.mkdtempSync(path.join(os.tmpdir(), "manga-crash-lib-"));
    const child = spawn(process.execPath, [path.resolve(import.meta.dirname, "../helpers/acquisition-crash-child.ts")], {
      env: { ...process.env, MANGA_CHILD_PROFILE: profile, MANGA_CHILD_LIBRARY: library, MANGA_CHILD_CRASH_AT: point, MANGA_CHILD_COPY: copy ? "1" : "0" }, stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.on("data", (chunk) => { out += String(chunk); });
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    expect(code, `the child should have ended at ${point}`).toBe(137);
    const jobId = out.trim().split("\n")[0]!;
    expect(jobId).toMatch(/^acq_/);
    const ctx = await start({ profileRoot: profile, acquisition: { forceCopy: copy } });
    const job = await waitState(ctx, jobId, ["done"], 30_000);
    expect(job.counts, point).toMatchObject({ selected: 2, published: 2, imported: 2 });
    expect(walk(library).sort(), point).toEqual(["下载/季卷/第1话.txt", "下载/季卷/第2话.txt"]);
    expect(resourceCount(ctx), point).toBe(2);
    expect(walk(library).some((name) => name.includes(".publish")), point).toBe(false);
    expect(fs.existsSync(path.join(ctx.app.acquisition.stagingOf(jobId), "data")), point).toBe(false);
    ctx.app.close();
    fs.rmSync(library, { recursive: true, force: true });
  }, 90_000);
});

describe("publishing across two real volumes", () => {
  it.skipIf(!otherVolume)("copies the file to the other volume, checks the copy, and leaves no temporary file (not run on a machine with one volume)", async () => {
    const ctx = await start();
    const target = fs.mkdtempSync(path.join(otherVolume!, "acq-volume-"));
    try {
      const { pathId } = await addLibrary(ctx, "novel", target);
      fs.mkdirSync(lib(target, "下载/季卷"), { recursive: true });
      fs.writeFileSync(lib(target, "下载/季卷/第1话.txt"), "someone else's file");
      const jobId = await begin(ctx, pathId, 15);
      await choose(ctx, jobId, [0, 1]);
      await finishTransfer(ctx, jobId, FILES, [0, 1]);
      const job = await finish(ctx, jobId);
      expect(job).toMatchObject({ state: "done", counts: { published: 2, imported: 2 } });
      expect(fs.statSync(ctx.app.acquisition.stagingOf(jobId)).dev).not.toBe(fs.statSync(target).dev);
      expect(walk(target).sort()).toEqual(["下载/季卷/第1话 (2).txt", "下载/季卷/第1话.txt", "下载/季卷/第2话.txt"]);
      expect(fs.readFileSync(lib(target, "下载/季卷/第2话.txt"), "utf8")).toBe(FILES[1]!.text);
      expect(walk(target).some((name) => name.includes(".publish"))).toBe(false);
    } finally { fs.rmSync(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); }
  });

  it.skipIf(!otherVolume)("does the same the other way round: staged on the other volume, library on the system's (not run on a machine with one volume)", async () => {
    const profile = fs.mkdtempSync(path.join(otherVolume!, "acq-profile-"));
    try {
      const ctx = await start({ profileRoot: profile });
      const { dir, pathId } = await addLibrary(ctx);
      const jobId = await begin(ctx, pathId, 16);
      await choose(ctx, jobId, [0, 1]);
      await finishTransfer(ctx, jobId, FILES, [0, 1]);
      const job = await finish(ctx, jobId);
      expect(job).toMatchObject({ state: "done", counts: { published: 2, imported: 2 } });
      expect(fs.statSync(ctx.app.acquisition.stagingOf(jobId)).dev).not.toBe(fs.statSync(dir).dev);
      expect(walk(dir).sort()).toEqual(["下载/季卷/第1话.txt", "下载/季卷/第2话.txt"]);
      expect(walk(dir).some((name) => name.includes(".publish"))).toBe(false);
      ctx.app.close();
    } finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); }
  });
});

describe("pausing, stopping and the engine going away", () => {
  it("pauses and continues a transfer, and a stop deletes what was staged but keeps what was already published", async () => {
    const ctx = await start();
    const { dir, pathId } = await addLibrary(ctx);
    const done = await begin(ctx, pathId, 40);
    await choose(ctx, done, [0]);
    await finishTransfer(ctx, done, FILES, [0]);
    await finish(ctx, done);
    const jobId = await begin(ctx, pathId, 41, FILES);
    await choose(ctx, jobId, [0, 1]);
    stage(ctx, jobId, FILES[0]!.path, "half of the first file");
    expect(ok<{ job: { state: string; pausedReason: string } }>(await run(ctx, "acquisition.pause", { jobId })).job).toMatchObject({ state: "paused", pausedReason: "user" });
    expect(fails(await run(ctx, "acquisition.pause", { jobId })).details?.reason).toBe("state");
    ok(await run(ctx, "acquisition.resume", { jobId }));
    expect(await waitState(ctx, jobId, ["downloading"])).toMatchObject({ pausedReason: null });
    const adds = (await engineLog(ctx)).filter((call) => call.method === "engine.add" && call.params.jobId === jobId);
    expect(adds.at(-1)!.params.selected).toEqual([0, 1]);
    ok(await run(ctx, "acquisition.cancel", { jobId }));
    expect((await jobOf(ctx, jobId)).state).toBe("cancelled");
    expect(fs.existsSync(ctx.app.acquisition.stagingOf(jobId))).toBe(false);
    expect(walk(dir)).toEqual(["下载/季卷/第1话.txt"]);
    ok(await run(ctx, "acquisition.remove", { jobId }));
    expect(ok<{ jobs: Array<{ id: string }> }>(await run(ctx, "acquisition.list", {})).jobs.map((job) => job.id)).toEqual([done]);
  });

  it("holds the jobs when the engine ends unexpectedly, and carries on by itself when it runs again", async () => {
    const ctx = await start();
    const { pathId } = await addLibrary(ctx);
    const jobId = await begin(ctx, pathId, 50);
    await choose(ctx, jobId, [0]);
    ctx.fake!.crash();
    expect(await waitState(ctx, jobId, ["paused"])).toMatchObject({ pausedReason: "engine" });
    // The engine is started again on demand: the page keeps offering to continue.
    expect(ok<{ engine: { running: boolean; state: string } }>(await run(ctx, "acquisition.list", {})).engine).toMatchObject({ running: true, state: "failed" });
    ctx.fake!.revive();
    expect(await waitState(ctx, jobId, ["downloading"])).toMatchObject({ pausedReason: null });
    expect((await engineLog(ctx)).filter((call) => call.method === "engine.add").at(-1)!.params).toMatchObject({ jobId, selected: [0] });
    expect(ctx.fake!.holds(jobId)).toBe(true);
  });

  it("keeps what was imported when the feature is switched off, stops the engine, and carries on when it is on again (AT-42)", async () => {
    const ctx = await start();
    const { dir, pathId } = await addLibrary(ctx);
    const done = await begin(ctx, pathId, 60);
    await choose(ctx, done, [0, 1]);
    await finishTransfer(ctx, done, FILES, [0, 1]);
    const finished = await finish(ctx, done);
    const waiting = await begin(ctx, pathId, 61);
    await choose(ctx, waiting, [0]);
    ok(await run(ctx, "settings.setModule", { featureId: "acquisition", enabled: false }));
    await until(() => ctx.app.store.sqlite.prepare("SELECT state, paused_reason AS reason FROM acquisition_jobs WHERE id = ?").get(waiting) as { state: string; reason: string }, (row) => row.state === "paused" && row.reason === "engine", 10_000, "the job to be held");
    await until(() => ctx.fake!.log.some((call) => call.method === "engine.shutdown"), Boolean, 10_000, "the engine to stop");
    expect(ctx.fake!.state().state).toBe("stopped");
    // What the download made stays: the files, the resources, and the job's record of them.
    expect(walk(dir).sort()).toEqual(["下载/季卷/第1话.txt", "下载/季卷/第2话.txt"]);
    for (const entry of finished.entries!.filter((item) => item.resourceId)) expect(ctx.app.store.sqlite.prepare("SELECT id FROM resources WHERE id = ?").get(entry.resourceId)).toBeTruthy();
    expect((ctx.app.store.sqlite.prepare("SELECT state FROM acquisition_jobs WHERE id = ?").get(done) as { state: string }).state).toBe("done");
    ok(await run(ctx, "settings.setModule", { featureId: "acquisition", enabled: true }));
    expect(await waitState(ctx, waiting, ["downloading"], 20_000)).toMatchObject({ pausedReason: null });
  });

  it("moves the jobs of the earlier BitTorrent plugin to the built-in engine: finished ones stay, a half-done one offers to start over, and the plugin is retired (A-160)", async () => {
    const first = await start();
    const { dir, pathId } = await addLibrary(first);
    const done = await begin(first, pathId, 70);
    await choose(first, done, [0]);
    await finishTransfer(first, done, FILES, [0]);
    const finished = await finish(first, done);
    expect(finished.state).toBe("done");
    const half = await begin(first, pathId, 71);
    await choose(first, half, [0]);
    stage(first, half, "半成品.bin", "partial");
    first.app.close();
    // What an earlier version left: the rows say the plugin's engine and its resume format, and the plugin is installed.
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(path.join(first.app.layout.partitions.data, "manga.sqlite"));
    db.prepare("UPDATE acquisition_jobs SET engine = 'manga.acquisition-bt', resume_format = 'bt-v1'").run();
    db.prepare("UPDATE acquisition_jobs SET state = 'downloading', paused_from = NULL, paused_reason = NULL WHERE id = ?").run(half);
    const now = new Date().toISOString();
    db.prepare("INSERT INTO plugins(id, version, enabled, granted_json, installed_at, updated_at) VALUES ('manga.acquisition-bt', '1.0.0', 1, '[\"network\",\"files\"]', ?, ?)").run(now, now);
    db.prepare("INSERT INTO plugin_versions(plugin_id, version, key_id, manifest_json, files_json, signed_at, installed_at) VALUES ('manga.acquisition-bt', '1.0.0', 'legacy', '{}', '{}', ?, ?)").run(now, now);
    db.close();
    const legacyCode = path.join(first.app.layout.partitions.data, "plugins", "manga.acquisition-bt", "1.0.0");
    fs.mkdirSync(legacyCode, { recursive: true });
    fs.writeFileSync(path.join(legacyCode, "main.mjs"), "// earlier engine");

    const second = await start({ profileRoot: first.profileRoot });
    const kept = await jobOf(second, done);
    expect(kept).toMatchObject({ state: "done", counts: { published: 1, imported: 1 } });
    expect(second.app.store.sqlite.prepare("SELECT engine, resume_format AS format FROM acquisition_jobs WHERE id = ?").get(done)).toEqual({ engine: second.fake!.id, format: second.fake!.resumeFormat });
    expect(second.app.store.sqlite.prepare("SELECT id FROM resources WHERE id = ?").get(kept.entries![0]!.resourceId)).toBeTruthy();
    const stopped = await jobOf(second, half);
    expect(stopped).toMatchObject({ state: "failed", stage: "transfer", error: { code: "RESUME_INCOMPATIBLE" } });
    expect(walk(dir)).toEqual(["下载/季卷/第1话.txt"]);
    await until(() => second.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM plugins WHERE id = 'manga.acquisition-bt'").get() as { n: number }, (row) => row.n === 0, 10_000, "the earlier plugin to be retired");
    expect((second.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM plugin_versions WHERE plugin_id = 'manga.acquisition-bt'").get() as { n: number }).n).toBe(0);
    expect(fs.existsSync(path.dirname(legacyCode))).toBe(false);
    // Started over on request, from its source, through the built-in engine; what is in the library is untouched.
    ok(await run(second, "acquisition.restart", { jobId: half }));
    expect(await waitState(second, half, ["metadata"])).toMatchObject({ error: null });
    expect(second.app.store.sqlite.prepare("SELECT resume_format AS format FROM acquisition_jobs WHERE id = ?").get(half)).toEqual({ format: second.fake!.resumeFormat });
    expect(fs.existsSync(path.join(second.app.acquisition.stagingOf(half), "data", "半成品.bin"))).toBe(false);
    await emit(second, "acq.metadata", { jobId: half, infoHash: HASH(71), name: "季卷", totalLength: 10, pieceLength: 16384, files: entryOf(FILES) });
    expect((await waitState(second, half, ["choosing"])).counts.selected).toBe(0);
    expect(walk(dir)).toEqual(["下载/季卷/第1话.txt"]);
  });

  it("puts a transfer that was running when the application ended on hold, and continues it at the next start", async () => {
    const first = await start();
    const { pathId } = await addLibrary(first);
    const jobId = await begin(first, pathId, 80);
    await choose(first, jobId, [0, 1]);
    first.app.close();
    const second = await start({ profileRoot: first.profileRoot });
    const job = await waitState(second, jobId, ["downloading"], 20_000);
    expect(job.counts.selected).toBe(2);
    expect((await engineLog(second)).filter((call) => call.method === "engine.add").at(-1)!.params).toMatchObject({ jobId, selected: [0, 1] });
  });

  it("puts everything on hold when the feature is switched off, and continues when it is switched on", async () => {
    const ctx = await start();
    const { pathId } = await addLibrary(ctx);
    const jobId = await begin(ctx, pathId, 90);
    await choose(ctx, jobId, [0]);
    ok(await run(ctx, "settings.setModule", { featureId: "acquisition", enabled: false }));
    await until(() => ctx.app.store.sqlite.prepare("SELECT state, paused_reason AS reason FROM acquisition_jobs WHERE id = ?").get(jobId) as { state: string; reason: string }, (row) => row.state === "paused", 10_000, "the job to be held");
    ok(await run(ctx, "settings.setModule", { featureId: "acquisition", enabled: true }));
    expect(await waitState(ctx, jobId, ["downloading"], 20_000)).toMatchObject({ pausedReason: null });
  });
});

describe("sharing a finished download", () => {
  it("is off when a download finishes, can be turned on for a download whose files are where the torrent expects them, and stops when told to", async () => {
    const ctx = await start();
    const { dir, pathId } = await addLibrary(ctx);
    const jobId = await begin(ctx, pathId, 100);
    await choose(ctx, jobId, [0, 1]);
    // The engine keeps the torrent file of the job under the job's folder.
    fs.mkdirSync(path.join(ctx.app.acquisition.stagingOf(jobId), "engine"), { recursive: true });
    fs.writeFileSync(path.join(ctx.app.acquisition.stagingOf(jobId), "engine", "torrent.torrent"), "torrent");
    await finishTransfer(ctx, jobId, FILES, [0, 1]);
    const job = await finish(ctx, jobId);
    expect(job).toMatchObject({ state: "done", seeding: { enabled: false, possible: true } });
    const shared = ok<{ job: { seeding: { enabled: boolean; active: boolean; ratio: number } } }>(await run(ctx, "acquisition.setSeeding", { jobId, enabled: true, ratio: 1.5, upKbps: 80 }));
    expect(shared.job.seeding).toMatchObject({ enabled: true, active: true, ratio: 1.5 });
    const seedCall = (await engineLog(ctx)).find((call) => call.method === "engine.seed")!;
    expect(seedCall.params).toMatchObject({ jobId, ratio: 1.5, dir: path.join(dir, "下载") });
    expect((await engineLog(ctx)).filter((call) => call.method === "engine.limits").at(-1)!.params).toMatchObject({ upKbps: 80 });
    // The ratio is reached: the engine stops sharing and says so (with the job's name), and the job stays done.
    const seedNotices: Array<{ jobId: string; name: string; reason: string }> = [];
    const offSeed = ctx.app.onNotice((notice) => {
      if (notice.topic === "acquisition.seedStopped") seedNotices.push(notice.payload);
    });
    await emit(ctx, "acq.seedStopped", { jobId, reason: "ratio", uploaded: 3000, ratio: 1.6 });
    const stopped = await until(() => jobOf(ctx, jobId), (item) => !item.seeding.enabled, 10_000, "sharing to stop");
    expect(stopped).toMatchObject({ state: "done", uploadedBytes: 3000 });
    expect(seedNotices).toContainEqual({ jobId, name: "季卷", reason: "ratio" });
    ok(await run(ctx, "acquisition.setSeeding", { jobId, enabled: true }));
    await emit(ctx, "acq.error", { jobId, code: "ENGINE", message: "seed dropped" });
    await until(() => jobOf(ctx, jobId), (item) => !item.seeding.enabled, 10_000, "sharing to stop on error");
    expect(seedNotices).toContainEqual({ jobId, name: "季卷", reason: "error" });
    offSeed();
    ok(await run(ctx, "acquisition.setSeeding", { jobId, enabled: true }));
    ok(await run(ctx, "acquisition.setSeeding", { jobId, enabled: false }));
    expect((await jobOf(ctx, jobId)).seeding).toMatchObject({ enabled: false, active: false });
    expect(fails(await run(ctx, "acquisition.setSeeding", { jobId: await begin(ctx, pathId, 101), enabled: true })).details?.reason).toBe("state");
  });

  it("is refused when a file was published under another name or the torrent file is gone", async () => {
    const ctx = await start();
    const { dir, pathId } = await addLibrary(ctx);
    fs.mkdirSync(lib(dir, "下载/季卷"), { recursive: true });
    fs.writeFileSync(lib(dir, "下载/季卷/第1话.txt"), "taken");
    const jobId = await begin(ctx, pathId, 110);
    await choose(ctx, jobId, [0]);
    fs.mkdirSync(path.join(ctx.app.acquisition.stagingOf(jobId), "engine"), { recursive: true });
    fs.writeFileSync(path.join(ctx.app.acquisition.stagingOf(jobId), "engine", "torrent.torrent"), "torrent");
    await finishTransfer(ctx, jobId, FILES, [0]);
    await finish(ctx, jobId);
    expect(fails(await run(ctx, "acquisition.setSeeding", { jobId, enabled: true })).details?.reason).toBe("seed-impossible");
  });
});
