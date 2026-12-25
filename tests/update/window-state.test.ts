import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearRuntimeWindowState, RUNTIME_WINDOW_FILE, writeRuntimeWindowState } from "../../apps/desktop/src/main/window-state.ts";
import { readRuntimeWindowState, RUNTIME_WINDOW_FILE as INSTALLER_FILE } from "../../scripts/stage/install-local.mjs";

const dirs: string[] = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manga-window-state-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the running app's record of its main window (A-139)", () => {
  it("is the file the installer reads, written whole, and removed only by the process that wrote it", () => {
    expect(RUNTIME_WINDOW_FILE).toBe(INSTALLER_FILE);
    const dir = tempDir();
    writeRuntimeWindowState(dir, true, 4100, new Date("2026-11-30T10:00:00.000Z"));
    expect(JSON.parse(fs.readFileSync(path.join(dir, RUNTIME_WINDOW_FILE), "utf8"))).toEqual({ pid: 4100, windowOpen: true, updatedAt: "2026-11-30T10:00:00.000Z" });
    expect(readRuntimeWindowState(dir)).toEqual({ pid: 4100, windowOpen: true });
    // No temporary file is left behind.
    expect(fs.readdirSync(dir)).toEqual([RUNTIME_WINDOW_FILE]);
    // Another (newer) instance's record is not ours to remove.
    clearRuntimeWindowState(dir, 9999);
    expect(fs.existsSync(path.join(dir, RUNTIME_WINDOW_FILE))).toBe(true);
    clearRuntimeWindowState(dir, 4100);
    expect(fs.existsSync(path.join(dir, RUNTIME_WINDOW_FILE))).toBe(false);
    // Nothing to remove is not an error.
    expect(() => clearRuntimeWindowState(dir, 4100)).not.toThrow();
  });

  it("removes its record when a new one cannot be written, instead of leaving the opposite", () => {
    const dir = tempDir();
    expect(writeRuntimeWindowState(dir, false, 4100)).toBe(true);
    // The temporary file cannot be made here (a folder is in its way): the old "in the tray" record must not stay.
    fs.mkdirSync(path.join(dir, `${RUNTIME_WINDOW_FILE}.4100.tmp`));
    expect(writeRuntimeWindowState(dir, true, 4100)).toBe(false);
    expect(readRuntimeWindowState(dir)).toBeNull();
  });
});
