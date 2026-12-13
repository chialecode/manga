import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Quotes one argument for a Windows command line following Win32 `CommandLineToArgvW` rules.
 * Escapes backslashes immediately preceding quotes and trailing backslashes before closing quotes.
 */
export function quoteWindowsArg(arg: string): string {
  const text = String(arg);
  if (text !== "" && !/[\s"]/.test(text)) return text;
  let out = "\"";
  let slashes = 0;
  for (const ch of text) {
    if (ch === "\\") {
      slashes += 1;
      continue;
    }
    if (ch === "\"") {
      out += "\\".repeat(slashes * 2 + 1) + "\"";
      slashes = 0;
      continue;
    }
    out += "\\".repeat(slashes) + ch;
    slashes = 0;
  }
  return `${out}${"\\".repeat(slashes * 2)}"`;
}

/**
 * Win32 Per-Child Job Object atomic launcher (P1-3):
 *   1. `CreateJobObjectW(NULL, NULL)` (non-inheritable) + `SetInformationJobObject(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)`
 *   2. `CreateProcessW(CREATE_SUSPENDED | CREATE_NO_WINDOW)` inheriting stdout/stderr directly (zero overhead/corruption)
 *   3. `AssignProcessToJobObject(job, pi.hProcess)` BEFORE first instruction executes
 *   4. Background watchdog reading parent stdin pipe EOF -> `TerminateJobObject` + `CloseHandle` on parent crash/SIGKILL
 *   5. `ResumeThread(pi.hThread)` and propagate child exit code cleanly.
 */
const WINDOWS_PER_CHILD_JOB_CSHARP = [
  "using System; using System.ComponentModel; using System.Runtime.InteropServices; using System.Text; using System.Threading;",
  "public static class MangaPerChildJob {",
  "  const uint CREATE_SUSPENDED = 0x00000004;",
  "  const uint CREATE_NO_WINDOW = 0x08000000;",
  "  const int STARTF_USESTDHANDLES = 0x00000100;",
  "  const uint HANDLE_FLAG_INHERIT = 0x00000001;",
  "  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;",
  "  const int JobObjectExtendedLimitInformation = 9;",
  "  const uint INFINITE = 0xFFFFFFFF;",
  "  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO {",
  "    public int cb; public string lpReserved, lpDesktop, lpTitle;",
  "    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;",
  "    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;",
  "  }",
  "  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION {",
  "    public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId;",
  "  }",
  "  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_LIMIT_INFORMATION {",
  "    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;",
  "    public uint LimitFlags;",
  "    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;",
  "    public uint ActiveProcessLimit;",
  "    public UIntPtr Affinity;",
  "    public uint PriorityClass, SchedulingClass;",
  "  }",
  "  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS {",
  "    public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;",
  "    public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;",
  "  }",
  "  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {",
  "    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;",
  "    public IO_COUNTERS IoInfo;",
  "    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;",
  "  }",
  "  [DllImport(\"kernel32.dll\", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int length);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessW(string app, StringBuilder line, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern uint ResumeThread(IntPtr hThread);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern IntPtr GetStdHandle(int nStdHandle);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);",
  "  [DllImport(\"kernel32.dll\")] static extern bool CloseHandle(IntPtr hObject);",
  "  public static int Main() {",
  "    string exe = Environment.GetEnvironmentVariable(\"MANGA_WINJOB_EXE\");",
  "    string line = Environment.GetEnvironmentVariable(\"MANGA_WINJOB_LINE\");",
  "    string dir = Environment.GetEnvironmentVariable(\"MANGA_WINJOB_DIR\");",
  "    Environment.SetEnvironmentVariable(\"MANGA_WINJOB_EXE\", null);",
  "    Environment.SetEnvironmentVariable(\"MANGA_WINJOB_LINE\", null);",
  "    Environment.SetEnvironmentVariable(\"MANGA_WINJOB_DIR\", null);",
  "    Environment.SetEnvironmentVariable(\"MANGA_WINJOB_CACHE\", null);",
  "    if (string.IsNullOrEmpty(exe)) return 1;",
  "    return Run(exe, string.IsNullOrEmpty(line) ? exe : line, string.IsNullOrEmpty(dir) ? Environment.CurrentDirectory : dir);",
  "  }",
  "  public static int Run(string exe, string line, string dir) {",
  "    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);",
  "    if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());",
  "    try {",
  "      var limit = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();",
  "      limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;",
  "      if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref limit, Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)))) {",
  "        throw new Win32Exception(Marshal.GetLastWin32Error());",
  "      }",
  "      IntPtr hIn = GetStdHandle(-10); IntPtr hOut = GetStdHandle(-11); IntPtr hErr = GetStdHandle(-12);",
  "      if (hIn != IntPtr.Zero && hIn != new IntPtr(-1)) SetHandleInformation(hIn, HANDLE_FLAG_INHERIT, 0);",
  "      if (hOut != IntPtr.Zero && hOut != new IntPtr(-1)) SetHandleInformation(hOut, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);",
  "      if (hErr != IntPtr.Zero && hErr != new IntPtr(-1)) SetHandleInformation(hErr, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);",
  "      var si = new STARTUPINFO();",
  "      si.cb = Marshal.SizeOf(typeof(STARTUPINFO));",
  "      si.dwFlags = STARTF_USESTDHANDLES;",
  "      si.hStdInput = new IntPtr(-1);",
  "      si.hStdOutput = hOut;",
  "      si.hStdError = hErr;",
  "      PROCESS_INFORMATION pi;",
  "      if (!CreateProcessW(exe, new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED | CREATE_NO_WINDOW, IntPtr.Zero, dir, ref si, out pi)) {",
  "        throw new Win32Exception(Marshal.GetLastWin32Error());",
  "      }",
  "      try {",
  "        if (!AssignProcessToJobObject(job, pi.hProcess)) {",
  "          int err = Marshal.GetLastWin32Error();",
  "          TerminateProcess(pi.hProcess, 1);",
  "          throw new Win32Exception(err);",
  "        }",
  "        var watchdog = new Thread(() => {",
  "          try { var s = Console.OpenStandardInput(); byte[] buf = new byte[16]; while (s.Read(buf, 0, buf.Length) > 0) {} } catch {}",
  "          try { TerminateJobObject(job, 1); } catch {}",
  "          try { CloseHandle(job); } catch {}",
  "          Environment.Exit(1);",
  "        });",
  "        watchdog.IsBackground = true;",
  "        watchdog.Start();",
  "        if (ResumeThread(pi.hThread) == unchecked((uint)-1)) {",
  "          int err = Marshal.GetLastWin32Error();",
  "          TerminateJobObject(job, 1);",
  "          throw new Win32Exception(err);",
  "        }",
  "      } finally {",
  "        CloseHandle(pi.hThread);",
  "      }",
  "      WaitForSingleObject(pi.hProcess, INFINITE);",
  "      uint code = 0;",
  "      GetExitCodeProcess(pi.hProcess, out code);",
  "      CloseHandle(pi.hProcess);",
  "      return unchecked((int)code);",
  "    } finally {",
  "      CloseHandle(job);",
  "    }",
  "  }",
  "}",
].join("\n");

const WINDOWS_JOB_LAUNCHER_HASH = createHash("sha256")
  .update(WINDOWS_PER_CHILD_JOB_CSHARP)
  .digest("hex")
  .slice(0, 16);

export function resolveWindowsJobCachePath(cacheDir?: string): string {
  const base = cacheDir ?? path.join(os.tmpdir(), "win-job-launcher");
  return path.join(path.resolve(base), `winjob-${WINDOWS_JOB_LAUNCHER_HASH}.exe`);
}

function hasCachedLauncher(exePath: string): boolean {
  try {
    const stat = fs.statSync(exePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

export const WINDOWS_PER_CHILD_JOB_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$exe = $env:MANGA_WINJOB_EXE; $line = $env:MANGA_WINJOB_LINE; $dir = $env:MANGA_WINJOB_DIR; $cache = $env:MANGA_WINJOB_CACHE",
  "Remove-Item Env:MANGA_WINJOB_EXE, Env:MANGA_WINJOB_LINE, Env:MANGA_WINJOB_DIR, Env:MANGA_WINJOB_CACHE -ErrorAction SilentlyContinue",
  "$src = @'",
  WINDOWS_PER_CHILD_JOB_CSHARP,
  "'@",
  "$loaded = $false",
  "if ($cache) {",
  "  $tmp = \"$cache.$PID.tmp.exe\"",
  "  try {",
  "    $parent = [System.IO.Path]::GetDirectoryName($cache)",
  "    if ($parent) { [System.IO.Directory]::CreateDirectory($parent) | Out-Null }",
  "    if (-not (Test-Path -LiteralPath $cache -PathType Leaf)) {",
  "      Add-Type -TypeDefinition $src -OutputAssembly $tmp -OutputType ConsoleApplication | Out-Null",
  "      try {",
  "        [System.IO.File]::Move($tmp, $cache)",
  "      } catch {",
  "        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }",
  "        if (-not (Test-Path -LiteralPath $cache -PathType Leaf)) { throw }",
  "      }",
  "    }",
  "    [System.Reflection.Assembly]::LoadFrom($cache) | Out-Null",
  "    $loaded = $true",
  "  } catch {",
  "    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }",
  "  }",
  "}",
  "if (-not $loaded) {",
  "  Add-Type -TypeDefinition $src | Out-Null",
  "}",
  "[Environment]::Exit([MangaPerChildJob]::Run($exe, $line, $dir))",
].join("\n");

export type WindowsJobSpawnOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Force disabling the Windows Per-Child Job Object wrapper (defaults to true on win32). */
  windowsJob?: boolean;
  /** Platform override for unit testing. */
  platform?: NodeJS.Platform;
  /** Override cache directory for the compiled Win32 Job Object launcher executable (defaults to `<tmpdir>/win-job-launcher`). */
  cacheDir?: string;
};

/**
 * Spawns a managed child process attached atomically to a dedicated Windows Per-Child Job Object
 * (`CREATE_SUSPENDED -> AssignProcessToJobObject(KILL_ON_JOB_CLOSE) -> ResumeThread`).
 * If the parent Node/Electron process crashes or is SIGKILLed, the OS kernel reaps the entire
 * child process tree automatically. On non-Windows platforms, delegates directly to `spawn()`.
 *
 * To avoid ~2.5 s of PowerShell + C# compilation overhead on every spawn, the first cold invocation
 * compiles a small content-hashed console launcher asynchronously via `Add-Type -OutputAssembly` and
 * reuses the cached executable directly on subsequent calls (falling back gracefully to in-memory
 * `Add-Type` if the cache directory is unavailable or unwritable).
 */
export function spawnInWindowsJob(
  command: string,
  args: readonly string[],
  options: WindowsJobSpawnOptions = {},
): ChildProcess {
  const platform = options.platform ?? process.platform;
  const useJob = platform === "win32" && options.windowsJob !== false;
  if (!useJob) {
    const spawnOpts: SpawnOptions = {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    };
    return spawn(command, [...args], spawnOpts);
  }

  const exe = path.resolve(command);
  const line = [exe, ...args].map(quoteWindowsArg).join(" ");
  const cwd = options.cwd ? path.resolve(options.cwd) : path.dirname(exe);
  const baseEnv = options.env ?? process.env;
  const cachedExe = resolveWindowsJobCachePath(options.cacheDir);

  if (hasCachedLauncher(cachedExe)) {
    const env: NodeJS.ProcessEnv = {
      ...baseEnv,
      MANGA_WINJOB_EXE: exe,
      MANGA_WINJOB_LINE: line,
      MANGA_WINJOB_DIR: cwd,
    };
    return spawn(cachedExe, [], {
      cwd,
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }

  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    MANGA_WINJOB_EXE: exe,
    MANGA_WINJOB_LINE: line,
    MANGA_WINJOB_DIR: cwd,
    MANGA_WINJOB_CACHE: cachedExe,
  };
  return spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WINDOWS_PER_CHILD_JOB_SCRIPT],
    {
      cwd,
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
}

/**
 * Terminates a child spawned via `spawnInWindowsJob`. Closing stdin triggers an immediate
 * `TerminateJobObject` inside the Windows supervisor so the entire grandchild tree is reaped,
 * with `child.kill()` as a safety fallback.
 */
export function terminateWindowsJobChild(child: ChildProcess, signal?: NodeJS.Signals): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (child.stdin && !child.stdin.destroyed) {
      child.stdin.destroy();
    }
  } catch { /* ignore */ }
  try {
    child.kill(signal);
  } catch { /* already gone */ }
}
