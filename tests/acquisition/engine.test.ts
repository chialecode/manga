import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startEngine, type Engine } from "../helpers/bt-engine.ts";
import { startSwarm, type Swarm } from "../helpers/bt-swarm.ts";
import { tmpDir } from "../helpers/plugin-fixtures.ts";
import { mediaPrerequisitesAbsent } from "../helpers/prerequisites.ts";

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => { while (closers.length) await closers.pop()!().catch(() => undefined); });
const swarm = async (): Promise<Swarm> => { const s = await startSwarm(); closers.push(() => s.close()); return s; };
const engine = async (): Promise<Engine> => { const e = await startEngine(); closers.push(() => e.close()); return e; };
const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const KIB = 1024;

function jobDirs() {
  const stateDir = tmpDir();
  return { stateDir, dir: path.join(stateDir, "data") };
}

describe.skipIf(mediaPrerequisitesAbsent)("the BitTorrent engine on a loopback swarm", () => {
  it("fetches a magnet link's file list first, downloads only the files chosen, and checks them against the torrent's hashes", async () => {
    const s = await swarm();
    const e = await engine();
    const seeded = await s.seed({ id: "t1", root: tmpDir(), name: "季卷", files: [{ path: "第1话.bin", bytes: 700 * KIB }, { path: "第2话.bin", bytes: 500 * KIB }, { path: "说明.txt", bytes: 3 * KIB }], pieceLength: 64 * KIB });
    const { stateDir, dir } = jobDirs();
    const added = await e.call("engine.add", { jobId: "j1", magnet: seeded.magnet, dir, stateDir });
    expect(added.infoHash).toBe(seeded.infoHash);
    const meta = await e.wait("j1", "acq.metadata");
    expect(meta.name).toBe("季卷");
    expect(meta.files.map((file: { path: string }) => file.path)).toEqual(["季卷/第1话.bin", "季卷/第2话.bin", "季卷/说明.txt"]);
    // Nothing is downloaded until files are chosen.
    expect((await e.call("engine.status")).jobs).toMatchObject([{ jobId: "j1", state: "choosing" }]);
    expect(e.of("j1").some((event) => event.name === "acq.fileDone")).toBe(false);
    expect(fs.existsSync(path.join(stateDir, "engine", "torrent.torrent"))).toBe(true);
    await e.call("engine.select", { jobId: "j1", indexes: [1] });
    const verified = await e.wait("j1", "acq.verified");
    expect(verified.files).toEqual([{ index: 1, path: "季卷/第2话.bin", length: 500 * KIB }]);
    expect(sha(path.join(dir, "季卷", "第2话.bin"))).toBe(seeded.files[1]!.sha256);
    expect(e.of("j1").map((event) => event.name)).toContain("acq.verifying");
    // The engine let go of the files before it said so: they can be moved at once.
    fs.renameSync(path.join(dir, "季卷", "第2话.bin"), path.join(stateDir, "moved.bin"));
    expect(sha(path.join(stateDir, "moved.bin"))).toBe(seeded.files[1]!.sha256);
    expect((await e.call("engine.status")).jobs).toEqual([]);
    await expect(e.call("engine.select", { jobId: "j1", indexes: [1] })).rejects.toThrow();
  });

  it("refuses sources that are not torrents, the same torrent twice, a job twice, and folders that are not absolute", async () => {
    const s = await swarm();
    const e = await engine();
    const { stateDir, dir } = jobDirs();
    await expect(e.call("engine.add", { jobId: "x1", magnet: "not a magnet", dir, stateDir })).rejects.toMatchObject({ message: expect.stringContaining("magnet") });
    const junk = path.join(tmpDir(), "junk.torrent");
    fs.writeFileSync(junk, "junk");
    await expect(e.call("engine.add", { jobId: "x2", torrentPath: junk, dir, stateDir })).rejects.toMatchObject({ message: expect.stringContaining("torrent file") });
    const seeded = await s.seed({ id: "t6", root: tmpDir(), name: "one.bin", files: [{ path: "one.bin", bytes: 40 * KIB }], pieceLength: 16 * KIB });
    await e.call("engine.add", { jobId: "x3", magnet: seeded.magnet, dir, stateDir });
    await expect(e.call("engine.add", { jobId: "x3", magnet: seeded.magnet, dir, stateDir })).rejects.toMatchObject({ message: expect.stringContaining("already") });
    await expect(e.call("engine.add", { jobId: "x4", magnet: seeded.magnet, dir: tmpDir(), stateDir: tmpDir() })).rejects.toMatchObject({ message: expect.stringContaining("already") });
    await expect(e.call("engine.add", { jobId: "x5", magnet: seeded.magnet, dir: "relative", stateDir })).rejects.toMatchObject({ message: expect.stringContaining("absolute") });
    await expect(e.call("engine.select", { jobId: "nobody", indexes: [0] })).rejects.toMatchObject({ message: expect.stringContaining("no such job") });
  });
});
