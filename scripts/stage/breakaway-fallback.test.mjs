import test from "node:test";
import assert from "node:assert/strict";
import {
  LAUNCH_OUTSIDE_JOB_SCRIPT,
  WIN32_ERROR_ACCESS_DENIED,
  launchOutsideJob,
  runBreakawayLaunchWithFallback,
} from "./install-dev.mjs";
import { installerInclude } from "./installer-lib.mjs";

test("P0-4: Job Object breakaway retries without CREATE_BREAKAWAY_FROM_JOB on ERROR_ACCESS_DENIED (5)", () => {
  let plainAttempts = 0;
  const result = runBreakawayLaunchWithFallback({
    tryBreakaway: () => ({ ok: false, win32Error: WIN32_ERROR_ACCESS_DENIED }),
    tryPlain: () => {
      plainAttempts += 1;
      return { ok: true, pid: 4242, inJob: true };
    },
  });
  assert.equal(plainAttempts, 1);
  assert.deepEqual(result, {
    pid: 4242,
    inJob: true,
    viaShell: false,
    fellBackFromAccessDenied: true,
  });
});

test("P0-4: Job Object breakaway fails closed on non-ERROR_ACCESS_DENIED Win32 errors without retrying", () => {
  let plainAttempts = 0;
  assert.throws(
    () => runBreakawayLaunchWithFallback({
      tryBreakaway: () => ({ ok: false, win32Error: 2 }), // ERROR_FILE_NOT_FOUND
      tryPlain: () => {
        plainAttempts += 1;
        return { ok: true, pid: 9999, inJob: true };
      },
    }),
    /Win32 error 2/,
  );
  assert.equal(plainAttempts, 0);
});

test("P0-4: Job Object breakaway succeeds directly when job permits breakaway, and fails closed if fallback also fails", () => {
  let plainAttempts = 0;
  const ok = runBreakawayLaunchWithFallback({
    tryBreakaway: () => ({ ok: true, pid: 7777, inJob: false }),
    tryPlain: () => {
      plainAttempts += 1;
      return { ok: true, pid: 8888, inJob: true };
    },
  });
  assert.equal(plainAttempts, 0);
  assert.deepEqual(ok, {
    pid: 7777,
    inJob: false,
    viaShell: false,
    fellBackFromAccessDenied: false,
  });

  assert.throws(
    () => runBreakawayLaunchWithFallback({
      tryBreakaway: () => ({ ok: false, win32Error: WIN32_ERROR_ACCESS_DENIED }),
      tryPlain: () => ({ ok: false, win32Error: 87 }),
    }),
    /fallback failed with Win32 error 87/,
  );
});

test("P0-4: PowerShell helper embeds exact ERROR_ACCESS_DENIED=5 breakaway fallback and launchOutsideJob forwards env safely", () => {
  assert.equal(WIN32_ERROR_ACCESS_DENIED, 5);
  assert.match(LAUNCH_OUTSIDE_JOB_SCRIPT, /Breakaway\s*=\s*0x01000000/);
  assert.match(LAUNCH_OUTSIDE_JOB_SCRIPT, /Create\(exe,\s*line,\s*dir,\s*Detached\s*\|\s*NewGroup\s*\|\s*Breakaway/);
  assert.match(LAUNCH_OUTSIDE_JOB_SCRIPT, /if\s*\(\s*error\s*!=\s*5\s*\)\s*throw\s+new\s+System\.ComponentModel\.Win32Exception\(error\)/);
  assert.match(LAUNCH_OUTSIDE_JOB_SCRIPT, /Create\(exe,\s*line,\s*dir,\s*Detached\s*\|\s*NewGroup,\s*out\s+pi\)/);

  const seen = [];
  const started = launchOutsideJob(
    "apps/manga-dev/manga-dev.exe",
    ["--background", "a \"b\""],
    { PATH: "sys/bin" },
    {
      platform: "win32",
      viaDesktopShell: false,
      execHelper: ({ env }) => {
        seen.push(env);
        return { status: 0, stdout: JSON.stringify({ pid: 5150, inJob: true }), stderr: "" };
      },
    },
  );
  assert.deepEqual(started, { pid: 5150, inJob: true, viaShell: false });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].MANGA_LAUNCH_VIA_SHELL, "0");
  assert.match(seen[0].MANGA_LAUNCH_LINE, /"a \\"b\\""/);

  // Non-zero exit with terminal control sequences must be sanitized in diagnostics.
  assert.throws(
    () => launchOutsideJob("apps/manga-dev.exe", [], {}, {
      platform: "win32",
      execHelper: () => ({ status: 1, stdout: "", stderr: "boom \x1b[31mred\x07" }),
    }),
    (err) => err instanceof Error && !/[\x00-\x1f\x7f-\x9f]/.test(err.message) && err.message.includes("\\x1b[31mred\\x07"),
  );
});

test("P0-4: NSIS installer include clears sticky error flag (ClearErrors) after every macro/loop that sets errors", () => {
  for (const channel of ["release", "development"]) {
    const includeText = installerInclude(channel);
    assert.ok(includeText.includes("ClearErrors"), `${channel} NSIS include must call ClearErrors`);
    // Every FileRead loop (if any) must clear EOF errors before returning.
    const macroBlocks = [...includeText.matchAll(/!macro\s+(\S+)[\s\S]*?!macroend/g)];
    assert.ok(macroBlocks.length > 0);
    for (const [block, name] of macroBlocks) {
      if (/\bFileRead\b/.test(block)) {
        const lastRead = block.lastIndexOf("FileRead");
        const lastClear = block.lastIndexOf("ClearErrors");
        assert.ok(lastClear > lastRead, `${channel} macro ${name} uses FileRead without trailing ClearErrors`);
      }
      if (name === "MangaDeleteBareKey") {
        assert.ok(block.includes("ClearErrors"), `${channel} MangaDeleteBareKey must call ClearErrors`);
      }
    }
  }
});
