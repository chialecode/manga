import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  WINDOWS_PER_CHILD_JOB_SCRIPT,
  quoteWindowsArg,
  resolveWindowsJobCachePath,
  spawnInWindowsJob,
  terminateWindowsJobChild,
} from "../../packages/app-core/src/shared/windows-job.ts";
import { runTool } from "../../packages/app-core/src/media/process-runner.ts";

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function waitForCondition(check: () => boolean, timeoutMs: number, intervalMs = 50): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return check();
}

describe("P1-3: Windows Per-Child Job Object atomic attach", () => {
  it("quotes Windows arguments per CommandLineToArgvW rules", () => {
    expect(quoteWindowsArg("")).toBe("\"\"");
    expect(quoteWindowsArg("plain")).toBe("plain");
    expect(quoteWindowsArg("two words")).toBe("\"two words\"");
    expect(quoteWindowsArg("a\"b")).toBe(String.raw`"a\"b"`);
    expect(quoteWindowsArg("dir\\sub path\\")).toBe('"dir\\sub path\\\\"');
    expect(quoteWindowsArg('x\\\\"y')).toBe('"x\\\\\\\\\\"y"');
  });

  it("enforces atomic CREATE_SUSPENDED -> AssignProcessToJobObject(KILL_ON_JOB_CLOSE) -> ResumeThread in script", () => {
    const createJobIdx = WINDOWS_PER_CHILD_JOB_SCRIPT.indexOf("CreateJobObjectW(");
    const killOnCloseIdx = WINDOWS_PER_CHILD_JOB_SCRIPT.indexOf("JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000");
    const createSuspendedIdx = WINDOWS_PER_CHILD_JOB_SCRIPT.indexOf("CREATE_SUSPENDED | CREATE_NO_WINDOW");
    const assignIdx = WINDOWS_PER_CHILD_JOB_SCRIPT.indexOf("AssignProcessToJobObject(job, pi.hProcess)");
    const resumeIdx = WINDOWS_PER_CHILD_JOB_SCRIPT.indexOf("ResumeThread(pi.hThread)");
    expect(createJobIdx).toBeGreaterThan(-1);
    expect(killOnCloseIdx).toBeGreaterThan(-1);
    expect(createSuspendedIdx).toBeGreaterThan(createJobIdx);
    expect(assignIdx).toBeGreaterThan(createSuspendedIdx);
    expect(resumeIdx).toBeGreaterThan(assignIdx);
    expect(WINDOWS_PER_CHILD_JOB_SCRIPT).toContain("TerminateJobObject(job, 1)");
  });

  it("streams stdout/stderr, strips launcher env vars, and propagates exit code under runTool({ windowsJob: true })", async () => {
    const run = await runTool(
      process.execPath,
      [
        "-e",
        "process.stdout.write(JSON.stringify({ ok: true, leaked: Boolean(process.env.MANGA_WINJOB_EXE) })); process.stderr.write('err-line'); process.exit(7);",
      ],
      { windowsJob: true, timeoutMs: 25_000 },
    );
    expect(run.killed).toBeNull();
    expect(run.code).toBe(7);
    expect(JSON.parse(run.stdout.toString("utf8"))).toEqual({ ok: true, leaked: false });
    expect(run.stderr).toContain("err-line");
  }, 30_000);

  it.skipIf(process.platform !== "win32")("reaps grandchild automatically within seconds when parent process is hard-killed (SIGKILL)", async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "manga-winjob-"));
    const pidFile = path.join(temp, "grandchild.pid");
    const parentScript = path.join(temp, "parent.mjs");
    const childScript = path.join(temp, "child.mjs");
    try {
      fs.writeFileSync(
        childScript,
        `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 60_000);\n`,
        "utf8",
      );
      fs.writeFileSync(
        parentScript,
        [
          `import { spawn } from "node:child_process";`,
          `const script = ${JSON.stringify(WINDOWS_PER_CHILD_JOB_SCRIPT)};`,
          `const exe = process.execPath;`,
          `const line = ${JSON.stringify(quoteWindowsArg(process.execPath))} + " " + ${JSON.stringify(quoteWindowsArg(childScript))};`,
          `const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {`,
          `  cwd: ${JSON.stringify(temp)},`,
          `  env: { ...process.env, MANGA_WINJOB_EXE: exe, MANGA_WINJOB_LINE: line, MANGA_WINJOB_DIR: ${JSON.stringify(temp)} },`,
          `  windowsHide: true,`,
          `  stdio: ["pipe", "pipe", "pipe"],`,
          `});`,
          `setInterval(() => {}, 60_000);`,
        ].join("\n"),
        "utf8",
      );

      const parent = spawn(process.execPath, [parentScript], {
        cwd: temp,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let grandchildPid = 0;
      try {
        const started = await waitForCondition(() => {
          if (!fs.existsSync(pidFile)) return false;
          const n = Number(fs.readFileSync(pidFile, "utf8").trim());
          if (Number.isInteger(n) && n > 0) {
            grandchildPid = n;
            return isPidAlive(n);
          }
          return false;
        }, 20_000);
        expect(started).toBe(true);
        expect(grandchildPid).toBeGreaterThan(0);

        // Hard-kill the parent Node process; OS closes the stdin pipe and the Job Object reaps grandchild immediately.
        parent.kill("SIGKILL");
        const reaped = await waitForCondition(() => !isPidAlive(grandchildPid), 5_000);
        expect(reaped).toBe(true);
      } finally {
        try { parent.kill("SIGKILL"); } catch { /* already gone */ }
        if (grandchildPid > 0 && isPidAlive(grandchildPid)) {
          try { process.kill(grandchildPid, "SIGKILL"); } catch { /* already gone */ }
        }
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 35_000);

  it("terminateWindowsJobChild terminates a running child cleanly", async () => {
    const child = spawnInWindowsJob(process.execPath, ["-e", "setInterval(() => {}, 60_000);"], { windowsJob: true });
    const exited = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    terminateWindowsJobChild(child);
    await exited;
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  }, 20_000);

  it.skipIf(process.platform !== "win32")("compiles and caches the launcher executable on cold miss, then reuses it directly with stripped env, exit code, and SIGKILL grandchild reaping", async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "manga-winjob-cache-"));
    const cacheDir = path.join(temp, "cache");
    const cachedExe = resolveWindowsJobCachePath(cacheDir);
    const runProbe = (exitCode: number, errTag: string) => new Promise<{
      spawnfile: string;
      code: number | null;
      stdout: string;
      stderr: string;
      elapsedMs: number;
    }>((resolve, reject) => {
      const started = Date.now();
      const child = spawnInWindowsJob(
        process.execPath,
        [
          "-e",
          `process.stdout.write(JSON.stringify({ ok: true, leakedExe: "MANGA_WINJOB_EXE" in process.env, leakedLine: "MANGA_WINJOB_LINE" in process.env, leakedDir: "MANGA_WINJOB_DIR" in process.env, leakedCache: "MANGA_WINJOB_CACHE" in process.env })); process.stderr.write(${JSON.stringify(errTag)}); process.exit(${exitCode});`,
        ],
        { windowsJob: true, cacheDir },
      );
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (d) => { stdout += d.toString("utf8"); });
      child.stderr?.on("data", (d) => { stderr += d.toString("utf8"); });
      child.on("error", reject);
      child.on("close", (code) => resolve({ spawnfile: child.spawnfile, code, stdout, stderr, elapsedMs: Date.now() - started }));
    });

    try {
      expect(fs.existsSync(cachedExe)).toBe(false);

      // Cold compile + run via PowerShell.
      const cold = await runProbe(9, "cold-err");
      expect(cold.code).toBe(9);
      expect(JSON.parse(cold.stdout)).toEqual({ ok: true, leakedExe: false, leakedLine: false, leakedDir: false, leakedCache: false });
      expect(cold.stderr).toContain("cold-err");
      expect(fs.existsSync(cachedExe)).toBe(true);
      expect(fs.statSync(cachedExe).size).toBeGreaterThan(0);
      expect(fs.readdirSync(cacheDir).filter((name) => name.includes(".tmp."))).toEqual([]);

      // Warm hit spawns the cached .exe directly (no powershell.exe / csc.exe).
      const warm = await runProbe(11, "warm-err");
      expect(warm.spawnfile).toBe(cachedExe);
      expect(warm.code).toBe(11);
      expect(JSON.parse(warm.stdout)).toEqual({ ok: true, leakedExe: false, leakedLine: false, leakedDir: false, leakedCache: false });
      expect(warm.stderr).toContain("warm-err");
      expect(warm.elapsedMs).toBeLessThan(1_500);

      // SIGKILL parent process while grandchild runs through the compiled cached .exe.
      const pidFile = path.join(temp, "warm-grandchild.pid");
      const childScript = path.join(temp, "warm-child.mjs");
      const parentScript = path.join(temp, "warm-parent.mjs");
      fs.writeFileSync(
        childScript,
        `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 60_000);\n`,
        "utf8",
      );
      fs.writeFileSync(
        parentScript,
        [
          `import { spawn } from "node:child_process";`,
          `const line = ${JSON.stringify(quoteWindowsArg(process.execPath))} + " " + ${JSON.stringify(quoteWindowsArg(childScript))};`,
          `spawn(${JSON.stringify(cachedExe)}, [], {`,
          `  cwd: ${JSON.stringify(temp)},`,
          `  env: { ...process.env, MANGA_WINJOB_EXE: process.execPath, MANGA_WINJOB_LINE: line, MANGA_WINJOB_DIR: ${JSON.stringify(temp)} },`,
          `  windowsHide: true,`,
          `  stdio: ["pipe", "pipe", "pipe"],`,
          `});`,
          `setInterval(() => {}, 60_000);`,
        ].join("\n"),
        "utf8",
      );

      const parent = spawn(process.execPath, [parentScript], { cwd: temp, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let grandchildPid = 0;
      try {
        const started = await waitForCondition(() => {
          if (!fs.existsSync(pidFile)) return false;
          const n = Number(fs.readFileSync(pidFile, "utf8").trim());
          if (Number.isInteger(n) && n > 0) {
            grandchildPid = n;
            return isPidAlive(n);
          }
          return false;
        }, 10_000);
        expect(started).toBe(true);
        expect(grandchildPid).toBeGreaterThan(0);

        parent.kill("SIGKILL");
        const reaped = await waitForCondition(() => !isPidAlive(grandchildPid), 5_000);
        expect(reaped).toBe(true);
      } finally {
        try { parent.kill("SIGKILL"); } catch { /* already gone */ }
        if (grandchildPid > 0 && isPidAlive(grandchildPid)) {
          try { process.kill(grandchildPid, "SIGKILL"); } catch { /* already gone */ }
        }
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 40_000);

  it.skipIf(process.platform !== "win32")("falls back gracefully to in-memory Add-Type when cache directory is unwritable", async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "manga-winjob-fallback-"));
    const blockerFile = path.join(temp, "not-a-directory");
    fs.writeFileSync(blockerFile, "occupied", "utf8");
    try {
      const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawnInWindowsJob(
          process.execPath,
          ["-e", "process.stdout.write(JSON.stringify({ ok: true, leaked: Boolean(process.env.MANGA_WINJOB_CACHE) })); process.exit(5);"],
          { windowsJob: true, cacheDir: blockerFile },
        );
        let stdout = "";
        let stderr = "";
        child.stdout?.on("data", (d) => { stdout += d.toString("utf8"); });
        child.stderr?.on("data", (d) => { stderr += d.toString("utf8"); });
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, stdout, stderr }));
      });
      expect(result.code).toBe(5);
      expect(JSON.parse(result.stdout)).toEqual({ ok: true, leaked: false });
      expect(fs.statSync(blockerFile).isFile()).toBe(true);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 30_000);
});
