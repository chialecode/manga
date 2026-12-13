import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  WINDOWS_PER_CHILD_JOB_SCRIPT,
  quoteWindowsArg,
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
});
