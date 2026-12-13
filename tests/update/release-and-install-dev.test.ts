import { generateKeyPairSync, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MangaProductApp, TestVault, rawPublicKey, writeBuildInfo } from "@manga/app-core";
import { inspectPublication } from "../../scripts/check-publication.mjs";
import { validateWorkflows } from "../../scripts/check-workflows.mjs";
import { LOCK_FILES, checkLinksOnline, checkLockPins, isMonthEndAutobuild, isPinnedReleaseAsset, lockLinks } from "../../scripts/tools/check-tool-links.mjs";
import { runInstallDev } from "../../scripts/stage/install-dev.mjs";
import { decideHeavyReleaseRun, decideWeeklyRelease } from "../../scripts/stage/release-decide.mjs";
import { publishVerifiedRelease, verifyReleasePublishArtifacts } from "../../scripts/stage/release-publish-verify.mjs";
import { runStageRelease } from "../../scripts/stage/release.mjs";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  return dir;
}

function makeTestSigningKey(dir: string) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const pubBase64 = rawPublicKey(publicKey).toString("base64");
  const keyPath = path.join(dir, "test-update-release.pem");
  fs.writeFileSync(keyPath, pem, "utf8");
  return {
    keyPath,
    pubBase64,
    publicKeys: [{ publicKey: pubBase64, label: "Test Release Key" }],
  };
}

function makeEmptySnapshotOptions(root: string) {
  const localAppDataDir = path.join(root, "fake-real-local");
  const roamingAppDataDir = path.join(root, "fake-real-roaming");
  const startMenuDir = path.join(roamingAppDataDir, "StartMenu");
  const desktopDir = path.join(root, "fake-real-desktop");
  const programsDir = path.join(localAppDataDir, "Programs");
  for (const d of [localAppDataDir, roamingAppDataDir, startMenuDir, desktopDir, programsDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  return {
    localAppDataDir,
    roamingAppDataDir,
    startMenuDir,
    desktopDir,
    programsDir,
    registryEntries: [],
    registry: () => null,
  };
}

describe("Local development auto-update `stage install-dev` & `--quit-for-update` (AT-158)", () => {
  it("skips when MANGA_DEV_AUTO_INSTALL=0 or on CI, installs the development channel the first time when it is not installed, always writing install-dev.json (AT-158, A-139)", async () => {
    const temp = makeTempDir("manga-install-dev-skip-");
    const snapOpts = makeEmptySnapshotOptions(temp);

    // 1. MANGA_DEV_AUTO_INSTALL=0
    const outDisabled = path.join(temp, "disabled", "install-dev.json");
    const resDisabled = await runInstallDev({
      env: { ...process.env, MANGA_DEV_AUTO_INSTALL: "0", CI: "" },
      outputFile: outDisabled,
      snapshotOptions: snapOpts,
    });
    expect(resDisabled.status).toBe("skipped");
    expect(resDisabled).toMatchObject({ skipped: true, reason: "disabled", installed: false });
    expect(resDisabled.guidance).toContain("MANGA_DEV_AUTO_INSTALL=0");
    expect(resDisabled.releaseUntouched).toBe(true);
    expect(fs.existsSync(outDisabled)).toBe(true);

    // 2. CI=true
    const outCi = path.join(temp, "ci", "install-dev.json");
    const resCi = await runInstallDev({
      env: { ...process.env, MANGA_DEV_AUTO_INSTALL: "1", CI: "true" },
      outputFile: outCi,
      snapshotOptions: snapOpts,
    });
    expect(resCi.status).toBe("skipped");
    expect(resCi).toMatchObject({ skipped: true, reason: "ci" });
    expect(resCi.releaseUntouched).toBe(true);
    expect(fs.existsSync(outCi)).toBe(true);

    // 3. Not installed: the first installation, silently into the default folder (A-139). The test identity and a synthetic installer only.
    const places = { programs: path.join(temp, "Programs"), local: path.join(temp, "local"), documents: path.join(temp, "documents"), downloads: path.join(temp, "downloads") };
    const version = "0.1.2-dev.202611081530";
    const installer = path.join(temp, `manga-dev-test-setup-${version}.exe`);
    fs.writeFileSync(installer, "fake-installer-binary");
    const outNotInstalled = path.join(temp, "not-installed", "install-dev.json");
    const installerArgs: string[][] = [];
    let windowChecks = 0;
    const resNotInstalled = await runInstallDev({
      env: { ...process.env, MANGA_DEV_AUTO_INSTALL: "1", CI: "", GITHUB_ACTIONS: "" },
      testIdentity: true,
      places,
      registryEntries: [],
      installerPath: installer,
      newVersion: version,
      isProcessAliveFn: () => false,
      isWindowOpenFn: () => { windowChecks += 1; return false; },
      runningProcessesFn: () => [],
      spawnInstallerFn: async (_installer: string, args: string[], targetDir: string) => {
        installerArgs.push(args);
        fs.mkdirSync(path.join(targetDir, "resources"), { recursive: true });
        fs.writeFileSync(path.join(targetDir, "manga-dev-test.exe"), "dev-binary-first");
        writeBuildInfo(path.join(targetDir, "resources"), { version, channel: "development", commit: "2222222", builtAt: "2026-11-08T15:30:00.000Z", schemaVersion: 14 });
        return { status: 0 };
      },
      outputFile: outNotInstalled,
      snapshotOptions: snapOpts,
    });
    const defaultDir = path.join(places.programs, "manga-dev-test");
    expect(resNotInstalled).toMatchObject({ status: "passed", installed: true, skipped: false, firstInstall: true, oldVersion: null, newVersion: version, installLocation: "<programs>\\manga-dev-test", reason: null, error: null });
    expect(installerArgs).toEqual([["/S", `/D=${defaultDir}`]]);
    // Nothing to wait for before a first installation.
    expect(windowChecks).toBe(0);
    expect(resNotInstalled.releaseUntouched).toBe(true);
    expect(fs.existsSync(outNotInstalled)).toBe(true);
    // The receipt has every field the author's desktop apps share, in camelCase.
    const receipt = JSON.parse(fs.readFileSync(outNotInstalled, "utf8"));
    for (const field of ["identity", "installed", "skipped", "reason", "error", "guidance", "firstInstall", "oldVersion", "newVersion", "installLocation", "wasRunning",
      "windowOpen", "deferred", "deferMs", "quitMs", "relaunched", "background", "inJob", "elapsedMs", "at"]) expect(receipt).toHaveProperty(field);
    expect(receipt.identity).toBe("manga-dev-test");
    for (const key of Object.keys(receipt)) expect(key).toMatch(/^[a-z][A-Za-z0-9]*$/);
    for (const gone of ["previousVersion", "skipReason", "seconds"]) expect(receipt).not.toHaveProperty(gone);
  });

  it("saves unsaved draft on --quit-for-update, updates development channel, relaunches it with draft intact, and leaves running release channel completely untouched (AT-158)", async () => {
    const temp = makeTempDir("manga-install-dev-run-");
    const snapOpts = makeEmptySnapshotOptions(temp);
    const places = {
      programs: path.join(temp, "Programs"),
      local: path.join(temp, "local"),
      documents: path.join(temp, "documents"),
      downloads: path.join(temp, "downloads"),
    };
    for (const d of Object.values(places)) fs.mkdirSync(d, { recursive: true });

    // Set up isolated `MANGA Test` (release) installation + running instance + SQLite data.
    const relInstallDir = path.join(places.programs, "manga-test");
    const relResourcesDir = path.join(relInstallDir, "resources");
    fs.mkdirSync(relResourcesDir, { recursive: true });
    fs.writeFileSync(path.join(relInstallDir, "manga-test.exe"), "release-binary-v0.1.1");
    writeBuildInfo(relResourcesDir, {
      version: "0.1.1",
      channel: "release",
      commit: "c79f49a",
      builtAt: "2026-11-08T00:00:00.000Z",
      schemaVersion: 14,
    });
    const relDataDir = path.join(places.local, "manga-test", "data");
    const relRuntimeDir = path.join(places.local, "manga-test", "runtime");
    fs.mkdirSync(relDataDir, { recursive: true });
    fs.mkdirSync(relRuntimeDir, { recursive: true });
    fs.writeFileSync(path.join(relDataDir, "manga.sqlite"), "release-sqlite-bytes");
    fs.writeFileSync(
      path.join(relRuntimeDir, "running-instance.json"),
      JSON.stringify({ pid: process.pid, state: "ready", version: "0.1.1", channel: "release" }),
    );

    // Set up isolated `MANGA Dev Test` (development) installation + running MangaProductApp with unsaved note draft.
    const devInstallDir = path.join(places.programs, "manga-dev-test");
    const devResourcesDir = path.join(devInstallDir, "resources");
    fs.mkdirSync(devResourcesDir, { recursive: true });
    fs.writeFileSync(path.join(devInstallDir, "manga-dev-test.exe"), "dev-binary-old");
    writeBuildInfo(devResourcesDir, {
      version: "0.1.2-dev.202611081000",
      channel: "development",
      commit: "1111111",
      builtAt: "2026-11-08T10:00:00.000Z",
      schemaVersion: 14,
    });

    const devApp = new MangaProductApp({
      profileRoot: path.join(places.local, "manga-dev-test"),
      documentsDir: path.join(places.documents, "manga-dev-test"),
      downloadsDir: path.join(places.downloads, "manga-dev-test"),
      channel: "development",
      testIdentity: true,
      resourcesPath: devResourcesDir,
      vault: new TestVault(),
      ffmpegTools: null,
      buildInfo: {
        version: "0.1.2-dev.202611081000",
        channel: "development",
        commit: "1111111",
        builtAt: "2026-11-08T10:00:00.000Z",
        schemaVersion: 14,
      },
    });
    cleanups.push(() => devApp.close());
    await devApp.start();

    const fakeNewInstaller = path.join(temp, "manga-dev-test-setup-0.1.2-dev.202611081530.exe");
    fs.writeFileSync(fakeNewInstaller, "fake-installer-binary");

    let devAlive = true;
    let draftSavedBeforeExit = false;
    const outputFile = path.join(temp, "evidence", "install-dev.json");

    const result = await runInstallDev({
      env: { ...process.env, MANGA_DEV_AUTO_INSTALL: "1", CI: "", GITHUB_ACTIONS: "" },
      testIdentity: true,
      places,
      installDir: devInstallDir,
      installerPath: fakeNewInstaller,
      newVersion: "0.1.2-dev.202611081530",
      runningPid: 424242,
      isWindowOpenFn: () => false,
      isProcessAliveFn: (pid: number) => (pid === 424242 ? devAlive : pid === process.pid),
      requestQuitFn: async () => {
        // Simulate renderer flushing unsaved note draft + main process prepareQuitForUpdate
        draftSavedBeforeExit = true;
        await devApp.prepareQuitForUpdate();
        devApp.close();
        devAlive = false;
      },
      spawnInstallerFn: async (_installer: string, _args: string[], targetDir: string) => {
        writeBuildInfo(path.join(targetDir, "resources"), {
          version: "0.1.2-dev.202611081530",
          channel: "development",
          commit: "2222222",
          builtAt: "2026-11-08T15:30:00.000Z",
          schemaVersion: 14,
        });
        return { status: 0 };
      },
      relaunchFn: async () => ({
        relaunched: true,
        pid: 434343,
        draftPreserved: draftSavedBeforeExit,
      }),
      outputFile,
      snapshotOptions: snapOpts,
    });

    expect(result.status).toBe("passed");
    expect(result.installed).toBe(true);
    expect(result.wasRunning).toBe(true);
    expect(result.relaunched).toBe(true);
    expect(result.oldVersion).toBe("0.1.2-dev.202611081000");
    expect(result.firstInstall).toBe(false);
    expect(result.quitMs).toBeGreaterThanOrEqual(0);
    expect(result.newVersion).toBe("0.1.2-dev.202611081530");
    expect(result.draftPreserved).toBe(true);
    expect(result.releaseUntouched).toBe(true);

    const writtenJson = fs.readFileSync(outputFile, "utf8");
    expect(inspectPublication("install-dev.json", Buffer.from(writtenJson)).findings).toEqual([]);
  });

  it("does not force-kill and aborts the update when a 60-second non-cancellable write prevents exit within timeout (AT-158)", async () => {
    const temp = makeTempDir("manga-install-dev-abort-");
    const snapOpts = makeEmptySnapshotOptions(temp);
    const places = {
      programs: path.join(temp, "Programs"),
      local: path.join(temp, "local"),
      documents: path.join(temp, "documents"),
      downloads: path.join(temp, "downloads"),
    };
    for (const d of Object.values(places)) fs.mkdirSync(d, { recursive: true });

    const devInstallDir = path.join(places.programs, "manga-dev-test");
    const devResourcesDir = path.join(devInstallDir, "resources");
    fs.mkdirSync(devResourcesDir, { recursive: true });
    fs.writeFileSync(path.join(devInstallDir, "manga-dev-test.exe"), "dev-binary-old");
    writeBuildInfo(devResourcesDir, {
      version: "0.1.2-dev.202611081000",
      channel: "development",
      commit: "1111111",
      builtAt: "2026-11-08T10:00:00.000Z",
      schemaVersion: 14,
    });

    const devApp = new MangaProductApp({
      profileRoot: path.join(places.local, "manga-dev-test"),
      documentsDir: path.join(places.documents, "manga-dev-test"),
      downloadsDir: path.join(places.downloads, "manga-dev-test"),
      channel: "development",
      testIdentity: true,
      resourcesPath: devResourcesDir,
      vault: new TestVault(),
      ffmpegTools: null,
      holdWriteMs: 60_000,
      buildInfo: {
        version: "0.1.2-dev.202611081000",
        channel: "development",
        commit: "1111111",
        builtAt: "2026-11-08T10:00:00.000Z",
        schemaVersion: 14,
      },
    });
    cleanups.push(() => devApp.close());
    await devApp.start();
    expect(devApp.hasBlockingWrites()).toBe(true);

    const fakeNewInstaller = path.join(temp, "manga-dev-test-setup-0.1.2-dev.202611081530.exe");
    fs.writeFileSync(fakeNewInstaller, "fake-installer-binary");

    let devExited = false;
    let installerCalled = false;
    const outputFile = path.join(temp, "evidence", "install-dev.json");

    const result = await runInstallDev({
      env: { ...process.env, MANGA_DEV_AUTO_INSTALL: "1", CI: "", GITHUB_ACTIONS: "" },
      testIdentity: true,
      places,
      installDir: devInstallDir,
      installerPath: fakeNewInstaller,
      newVersion: "0.1.2-dev.202611081530",
      quitTimeoutMs: 350,
      runningPid: 515151,
      isWindowOpenFn: () => false,
      isProcessAliveFn: () => !devExited,
      requestQuitFn: () => {
        // Start prepareQuitForUpdate in background; it blocks on the 60s write barrier.
        void devApp.prepareQuitForUpdate().then(() => {
          devExited = true;
        });
      },
      spawnInstallerFn: async () => {
        installerCalled = true;
        return { status: 0 };
      },
      outputFile,
      snapshotOptions: snapOpts,
    });

    expect(result.status).toBe("aborted");
    expect(result.installed).toBe(false);
    expect(result.wasRunning).toBe(true);
    expect(result.relaunched).toBe(false);
    expect(result.abortedPidStillAlive).toBe(true);
    expect(installerCalled).toBe(false);
    expect(result.reason).toBe("quit_timeout");
    expect(result.error).toContain("aborted without force-killing");
    expect(result.quitMs).toBeGreaterThanOrEqual(350);
    expect(result.releaseUntouched).toBe(true);

    // Release the 60s write barrier and verify `prepareQuitForUpdate` now finishes cleanly.
    devApp.releaseBlockingWrites();
    await devApp.waitForBlockingWrites();
  });
});

describe("One-command release `stage release` & upgrade rehearsal (AT-161)", () => {
  it("refuses when the working tree is dirty or when stage gate evidence is stale (AT-161)", async () => {
    const temp = makeTempDir("manga-release-prereq-");
    const keyInfo = makeTestSigningKey(temp);

    // 1. Dirty working tree
    await expect(
      runStageRelease({
        ci: false,
        gitStatusFn: () => " M apps/desktop/package.json",
        signingKeyPath: keyInfo.keyPath,
        releaseRootDir: path.join(temp, "release"),
      }),
    ).rejects.toThrow(/working tree is not clean/);

    // 2. Stale / failed gate evidence
    await expect(
      runStageRelease({
        ci: false,
        gitStatusFn: () => "",
        branchCheckFn: () => ({ ok: true }),
        gateEvaluateFn: () => ({
          automationStatus: "failed-or-incomplete",
          errors: ["package.json: missing or stale sourceFingerprint"],
        }),
        signingKeyPath: keyInfo.keyPath,
        releaseRootDir: path.join(temp, "release"),
      }),
    ).rejects.toThrow(/stage gate evidence is missing or stale: package\.json: missing or stale sourceFingerprint/);
  });

  it("generates all signed release artifacts, runs upgrade rehearsal, does not publish without authorization, and stops when rehearsal installer is tampered (AT-161)", async () => {
    const temp = makeTempDir("manga-release-run-");
    const snapOpts = makeEmptySnapshotOptions(temp);
    const keyInfo = makeTestSigningKey(temp);
    const releaseRootDir = path.join(temp, "dist-release");
    const evidenceDir = path.join(temp, "evidence");
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.writeFileSync(
      path.join(evidenceDir, "bench.json"),
      JSON.stringify({ status: "passed", sourceFingerprint: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }),
    );

    const execCalls: Array<{ cmd: string; args: string[] }> = [];
    const result = await runStageRelease({
      ci: false,
      publish: false,
      version: "0.1.2",
      stage: "fixture-stage",
      fingerprints: {
        sourceFingerprint: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        lockFingerprint: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        buildScriptFingerprint: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        gateScriptFingerprint: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      },
      gitStatusFn: () => "",
      branchCheckFn: () => ({ ok: true }),
      gateEvaluateFn: () => ({ automationStatus: "self-check-passed", errors: [] }),
      gitInputs: {
        tags: ["v0.1.1"],
        commitsSinceTag: ["c79f49a\tfeat: 支持自动更新与每周发布 (#10)"],
        headSha: "c79f49a000000000000000000000000000000000",
      },
      signingKeyPath: keyInfo.keyPath,
      publicKeys: keyInfo.publicKeys,
      releaseRootDir,
      evidenceDir,
      snapshotOptions: snapOpts,
      buildReleaseInstallerFn: async ({ installerOutPath }: { installerOutPath: string }) => {
        fs.writeFileSync(installerOutPath, randomBytes(24 * 1024));
      },
      execFn: (cmd: string, args: string[]) => {
        execCalls.push({ cmd, args });
        return { status: 0, stdout: "", stderr: "" };
      },
    });

    expect(result.status).toBe("passed");
    expect(result.version).toBe("0.1.2");
    expect(result.tag).toBe("v0.1.2");
    expect(result.published).toBe(false);
    expect(result.releaseUrl).toBeNull();
    expect(result.requiresAuthorization).toContain("release-publish-verify.mjs --version 0.1.2");
    expect(result.benchMatchesSource).toBe(true);
    expect(result.rehearsal.ok).toBe(true);
    expect(result.rehearsal.previousVersion).toBe("0.1.1");
    expect(result.rehearsal.kind).toBe("service-fixtures");
    expect(result.rehearsal.upgradedVersion).toBe("0.1.2");
    expect(result.rehearsal.dataIntact).toBe(true);
    expect(result.rehearsal.backupCreated).toBe(true);
    expect(result.rehearsal.tamperedRejected).toBe(true);
    expect(result.rehearsal.realInstallationsUntouched).toBe(true);
    expect(execCalls).toHaveLength(0);

    const vDir = path.join(releaseRootDir, "v0.1.2");
    for (const file of [
      "manga-setup-0.1.2.exe",
      "manga-setup-0.1.2.exe.blockmap",
      "manga-setup-0.1.2.exe.sig",
      "latest.yml",
      "RELEASE-NOTES.md",
      "SHA256SUMS",
      "release.json",
    ]) {
      expect(fs.existsSync(path.join(vDir, file))).toBe(true);
    }

    const releaseJsonBytes = fs.readFileSync(path.join(vDir, "release.json"));
    expect(inspectPublication("release.json", releaseJsonBytes).findings).toEqual([]);

    const verified = verifyReleasePublishArtifacts({
      dir: vDir,
      version: "0.1.2",
      publicKeyBase64: keyInfo.pubBase64,
    });
    expect(verified.ok).toBe(true);

    // Now test rehearsal failure when the main installer is tampered by 1 byte (`tamperRehearsal: true`, AT-161):
    await expect(
      runStageRelease({
        ci: false,
        publish: false,
        version: "0.1.3",
        stage: "fixture-stage",
        fingerprints: { sourceFingerprint: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
        gitStatusFn: () => "",
        branchCheckFn: () => ({ ok: true }),
        gateEvaluateFn: () => ({ automationStatus: "self-check-passed", errors: [] }),
        gitInputs: {
          tags: ["v0.1.2"],
          commitsSinceTag: ["aaaa111\tfix: 修复更新演练 (#11)"],
          headSha: "aaaa111000000000000000000000000000000000",
        },
        signingKeyPath: keyInfo.keyPath,
        publicKeys: keyInfo.publicKeys,
        releaseRootDir,
        evidenceDir,
        snapshotOptions: snapOpts,
        tamperRehearsal: true,
        buildReleaseInstallerFn: async ({ installerOutPath }: { installerOutPath: string }) => {
          fs.writeFileSync(installerOutPath, randomBytes(24 * 1024));
        },
      }),
    ).rejects.toThrow(/upgrade rehearsal failed/);

    // Failed rehearsal must clean up `dist/release/v0.1.3` so no broken release artifacts remain.
    expect(fs.existsSync(path.join(releaseRootDir, "v0.1.3"))).toBe(false);
  });
});

describe("GitHub Actions weekly release workflow, `decideWeeklyRelease`, and `--ci` missing-key guard (AT-163)", () => {
  it("statically validates `.github/workflows/release.yml` and rejects security boundary violations (AT-163)", () => {
    const valid = validateWorkflows();
    expect(valid.ok).toBe(true);
    expect(valid.errors).toEqual([]);

    const releaseYaml = fs.readFileSync(path.resolve(".github/workflows/release.yml"), "utf8");

    // 1. Adding pull_request trigger must fail
    const withPrTrigger = releaseYaml.replace("on:\n", "on:\n  pull_request:\n");
    expect(validateWorkflows({ releaseYamlText: withPrTrigger }).ok).toBe(false);

    // 2. Adding inputs / dry_run to workflow_dispatch must fail
    const withDispatchInputs = releaseYaml.replace(
      "  workflow_dispatch:\n",
      "  workflow_dispatch:\n    inputs:\n      dry_run:\n        type: boolean\n        default: true\n",
    );
    expect(validateWorkflows({ releaseYamlText: withDispatchInputs }).ok).toBe(false);

    // 3. Changing workflow name or concurrency group must fail
    expect(validateWorkflows({ releaseYamlText: releaseYaml.replace("name: Release Build Check", "name: Release") }).ok).toBe(false);
    expect(validateWorkflows({ releaseYamlText: releaseYaml.replace("group: release-build-check", "group: release") }).ok).toBe(false);

    // 4. Referencing a secret in `check` job must fail
    const withCheckSecret = releaseYaml.replace(
      "node scripts/verify.mjs",
      "echo ${{ secrets.MANGA_UPDATE_SIGNING_KEY_PEM }}\n          node scripts/verify.mjs",
    );
    expect(validateWorkflows({ releaseYamlText: withCheckSecret }).ok).toBe(false);

    // 5. Unpinned action tag must fail
    const withUnpinnedAction = releaseYaml.replace(
      "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
      "actions/upload-artifact@v7.0.2",
    );
    expect(validateWorkflows({ releaseYamlText: withUnpinnedAction }).ok).toBe(false);

    // 6. Re-introducing a `publish` job, `contents: write`, `download-artifact`, or `gh release` must fail
    const withPublishJob = `${releaseYaml}\n  publish:\n    runs-on: ubuntu-24.04\n    permissions:\n      contents: write\n    steps:\n      - run: gh release create v0.1.1\n`;
    const publishRes = validateWorkflows({ releaseYamlText: withPublishJob });
    expect(publishRes.ok).toBe(false);
    expect(publishRes.errors.join("\n")).toContain("publish");
    expect(publishRes.errors.join("\n")).toContain("contents: write");
    expect(publishRes.errors.join("\n")).toContain("gh release");

    const withDownloadArtifact = releaseYaml.replace(
      "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
      "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
    );
    expect(validateWorkflows({ releaseYamlText: withDownloadArtifact }).ok).toBe(false);

    // 7. Changing artifact retention-days away from 7 or dropping upload-artifact must fail
    expect(validateWorkflows({ releaseYamlText: releaseYaml.replace("retention-days: 7", "retention-days: 30") }).ok).toBe(false);
    const withoutUpload = releaseYaml.replace(/\n {6}- name: Upload signed release artifacts[\s\S]*$/, "\n");
    expect(withoutUpload).not.toBe(releaseYaml);
    expect(validateWorkflows({ releaseYamlText: withoutUpload }).ok).toBe(false);

    // 8. Removing main-ref guard, dropping run_heavy gate, or re-adding should_release skip gate must fail
    const withoutMainGuard = releaseYaml.replace("    if: github.ref == 'refs/heads/main'\n", "");
    expect(validateWorkflows({ releaseYamlText: withoutMainGuard }).ok).toBe(false);
    const withShouldReleaseGate = releaseYaml.replace(
      "    needs: [decide]\n    if: github.ref == 'refs/heads/main' && needs.decide.outputs.run_heavy == 'true'",
      "    needs: [decide]\n    if: needs.decide.outputs.should_release == 'true'",
    );
    expect(withShouldReleaseGate).not.toBe(releaseYaml);
    expect(validateWorkflows({ releaseYamlText: withShouldReleaseGate }).ok).toBe(false);
    const withActionsWrite = releaseYaml.replace("      actions: read", "      actions: write");
    expect(validateWorkflows({ releaseYamlText: withActionsWrite }).ok).toBe(false);

    // 9. Dropping --build-check, deps-audit, or --heavy-gate from decide must fail
    const withoutBuildCheckFlag = releaseYaml.replace(
      "run: node scripts/stage/release-decide.mjs --build-check",
      "run: node scripts/stage/release-decide.mjs",
    );
    expect(validateWorkflows({ releaseYamlText: withoutBuildCheckFlag }).ok).toBe(false);
    const conditionalDepsAudit = releaseYaml.replace(
      "        id: deps-audit\n",
      "        id: deps-audit\n        if: steps.heavy-gate.outputs.run_heavy == 'true'\n",
    );
    expect(validateWorkflows({ releaseYamlText: conditionalDepsAudit }).ok).toBe(false);
    const withoutHeavyGate = releaseYaml.replace(
      "run: node scripts/stage/release-decide.mjs --heavy-gate",
      "run: echo skip",
    );
    expect(validateWorkflows({ releaseYamlText: withoutHeavyGate }).ok).toBe(false);

    // 9b. Adding on.pull_request.paths, dropping ELECTRON_SKIP_BINARY_DOWNLOAD, or dropping DCO check in ci.yml must fail
    const ciYaml = fs.readFileSync(path.resolve(".github/workflows/ci.yml"), "utf8");
    const ciWithPaths = ciYaml.replace(
      "    branches: [main]\n",
      "    branches: [main]\n    paths:\n      - 'packages/**'\n",
    );
    expect(validateWorkflows({ ciYamlText: ciWithPaths }).ok).toBe(false);
    const ciWithoutElectronSkip = ciYaml.replace('          ELECTRON_SKIP_BINARY_DOWNLOAD: "1"\n', "");
    expect(ciWithoutElectronSkip).not.toBe(ciYaml);
    expect(validateWorkflows({ ciYamlText: ciWithoutElectronSkip }).ok).toBe(false);
    const ciWithoutDco = ciYaml.replace(/\n {6}- name: Verify DCO Signed-off-by trailers[\s\S]*?(?=\n {6}- name: Detect change scope)/, "");
    expect(ciWithoutDco).not.toBe(ciYaml);
    expect(validateWorkflows({ ciYamlText: ciWithoutDco }).ok).toBe(false);

    // 10. A failing native command cannot be hidden by a successful later command in pwsh.
    const withoutExitCheck = releaseYaml.replace(
      /(node scripts\/verify\.mjs[^\n]*\n)\s*if \(\$LASTEXITCODE -ne 0\) \{ exit \$LASTEXITCODE \}\n/,
      "$1",
    );
    expect(withoutExitCheck).not.toBe(releaseYaml);
    expect(validateWorkflows({ releaseYamlText: withoutExitCheck }).ok).toBe(false);

    // 11. The tool addresses are checked unconditionally in `decide` before the Windows runner is taken (AT-164).
    const withoutToolLinks = releaseYaml.replace(/\n {6}- name: Check that the pinned tool downloads still exist\n(?: {8}[^\n]*\n)+/, "\n");
    expect(withoutToolLinks).not.toBe(releaseYaml);
    const missing = validateWorkflows({ releaseYamlText: withoutToolLinks });
    expect(missing.ok).toBe(false);
    expect(missing.errors.join("\n")).toContain("check-tool-links");

    const conditionalToolLinks = releaseYaml.replace(
      "        id: tool-links\n        run: node scripts/tools/check-tool-links.mjs",
      "        id: tool-links\n        if: steps.decide.outputs.should_release == 'true'\n        run: node scripts/tools/check-tool-links.mjs",
    );
    expect(validateWorkflows({ releaseYamlText: conditionalToolLinks }).ok).toBe(false);
  });

  it("decideHeavyReleaseRun skips Windows jobs only on idle scheduled weeks and fails open otherwise", () => {
    const shaA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const shaB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    // Manual workflow_dispatch always runs heavy Windows check & build even if HEAD matches.
    expect(decideHeavyReleaseRun({
      eventName: "workflow_dispatch",
      headSha: shaA,
      currentRunId: "200",
      priorRuns: [{ id: 100, status: "completed", conclusion: "success", head_sha: shaA }],
    }).runHeavy).toBe(true);

    // Scheduled run on an idle week (same HEAD as latest successful run) skips heavy Windows jobs.
    expect(decideHeavyReleaseRun({
      eventName: "schedule",
      headSha: shaA,
      currentRunId: "200",
      priorRuns: [
        { id: 200, status: "in_progress", conclusion: null, head_sha: shaA },
        { id: 150, status: "completed", conclusion: "failure", head_sha: shaA },
        { id: 100, status: "completed", conclusion: "success", head_sha: shaA },
      ],
    }).runHeavy).toBe(false);

    // Scheduled run after a new commit on main runs heavy Windows jobs.
    expect(decideHeavyReleaseRun({
      eventName: "schedule",
      headSha: shaB,
      currentRunId: "201",
      priorRuns: [{ id: 100, status: "completed", conclusion: "success", head_sha: shaA }],
    }).runHeavy).toBe(true);

    // No prior successful runs, API errors, or missing SHA fail OPEN (runHeavy: true).
    expect(decideHeavyReleaseRun({ eventName: "schedule", headSha: shaA, currentRunId: "202", priorRuns: [] }).runHeavy).toBe(true);
    expect(decideHeavyReleaseRun({ eventName: "schedule", headSha: shaA, currentRunId: "203", apiError: "HTTP 503" }).runHeavy).toBe(true);
    expect(decideHeavyReleaseRun({ eventName: "schedule", headSha: "short", currentRunId: "204", priorRuns: [] }).runHeavy).toBe(true);
  });

  it("accepts only month-end FFmpeg builds and commit-hash pins, and names the tool whose address is gone (AT-164)", async () => {
    expect(checkLockPins()).toEqual([]);
    expect(isMonthEndAutobuild("autobuild-2026-10-31-12-59")).toBe(true);
    expect(isMonthEndAutobuild("autobuild-2024-02-29-13-02")).toBe(true);
    expect(isMonthEndAutobuild("autobuild-2026-10-01-13-06")).toBe(false);
    expect(isMonthEndAutobuild("autobuild-2026-11-30-25-00")).toBe(false);
    expect(isMonthEndAutobuild("latest")).toBe(false);

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "manga-tool-pins-"));
    try {
      fs.mkdirSync(path.join(root, "scripts", "tools"), { recursive: true });
      for (const name of LOCK_FILES) fs.copyFileSync(path.resolve("scripts/tools", name), path.join(root, "scripts", "tools", name));
      const ffmpegFile = path.join(root, "scripts", "tools", "ffmpeg.lock.json");
      const ffmpeg = JSON.parse(fs.readFileSync(ffmpegFile, "utf8"));
      // Back to a daily build: verify fails.
      fs.writeFileSync(ffmpegFile, JSON.stringify({ ...ffmpeg, source: { ...ffmpeg.source, tag: "autobuild-2026-10-01-13-06", url: ffmpeg.source.url.replace(ffmpeg.source.tag, "autobuild-2026-10-01-13-06") } }));
      expect(checkLockPins(root).join("\n")).toContain("not a month-end");
      fs.writeFileSync(ffmpegFile, JSON.stringify(ffmpeg));
      // A branch name instead of a commit: verify fails.
      const fontFile = path.join(root, "scripts", "tools", "subtitle-font.lock.json");
      const fontOriginal = fs.readFileSync(fontFile, "utf8");
      fs.writeFileSync(fontFile, fontOriginal.replaceAll(/\/[0-9a-f]{40}\//g, "/main/"));
      expect(checkLockPins(root).join("\n")).toContain("subtitle-font.lock.json");
      fs.writeFileSync(fontFile, fontOriginal);

      // Pinned GitHub release assets (GTCRN & ASR smoke archive): reject floating `latest` tag, missing/invalid sha256, or mismatched asset name.
      expect(
        isPinnedReleaseAsset("https://github.com/k2-fsa/sherpa-onnx/releases/download/latest/gtcrn_simple.onnx", {
          asset: "gtcrn_simple.onnx",
          bytes: 535638,
          sha256: "e".repeat(64),
        }),
      ).toBe(false);
      expect(
        isPinnedReleaseAsset("https://github.com/k2-fsa/sherpa-onnx/releases/download/speech-enhancement-models/gtcrn_simple.onnx", {
          asset: "gtcrn_simple.onnx",
          bytes: 535638,
          sha256: "short",
        }),
      ).toBe(false);
      const asrLockFile = path.join(root, "scripts", "tools", "speech-asr.lock.json");
      const asrLockOriginal = fs.readFileSync(asrLockFile, "utf8");
      const asrLock = JSON.parse(asrLockOriginal);
      fs.writeFileSync(asrLockFile, JSON.stringify({ ...asrLock, source: { ...asrLock.source, sha256: "0000" } }));
      expect(checkLockPins(root).join("\n")).toContain("speech-asr.lock.json");
      fs.writeFileSync(asrLockFile, asrLockOriginal);

      // Online: one address answers 404, the result names it.
      const links = lockLinks(root);
      expect(links.length).toBe(10);
      const gone = links[0].url;
      const results = await checkLinksOnline(root, { fetchImpl: async (url) => ({ status: url === gone ? 404 : 200 }) as Response });
      expect(results.filter((entry) => !entry.ok).map((entry) => entry.tool)).toEqual(["ffmpeg.lock.json"]);
      const failing = await checkLinksOnline(root, { fetchImpl: async () => { throw new Error("offline"); } });
      expect(failing.every((entry) => !entry.ok && entry.status === 0)).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("handles all 3 `decideWeeklyRelease` scenarios: no tag, no commits since tag, and 2 merged PRs since tag (AT-163)", () => {
    // Scenario 1: No v0.1.* tag yet -> release 0.1.1
    const first = decideWeeklyRelease({
      tags: [],
      commitsSinceTag: ["c79f49a\tfeat: 待审操作与门禁提速 (#9)"],
      headSha: "c79f49a",
    });
    expect(first.shouldRelease).toBe(true);
    expect(first.version).toBe("0.1.1");
    expect(first.tag).toBe("v0.1.1");
    expect(first.previousTag).toBeNull();
    expect(first.notesMarkdown).toContain("PR #9");

    // Scenario 2: Highest tag v0.1.3 has 0 new commits -> skip
    const skipped = decideWeeklyRelease({
      tags: ["v0.1.1", "v0.1.3", "v0.1.2"],
      commitsSinceTag: [],
      headSha: "c79f49a",
    });
    expect(skipped.shouldRelease).toBe(false);
    expect(skipped.version).toBeNull();
    expect(skipped.previousTag).toBe("v0.1.3");
    expect(skipped.reason).toBe("本周没有新的合并");

    // Scenario 3: Highest tag v0.1.3 has 2 merged PRs -> release 0.1.4 and list both PRs in Chinese release notes
    const next = decideWeeklyRelease({
      tags: ["v0.1.1", "v0.1.3"],
      commitsSinceTag: [
        "1111111\tfeat: 安装与自动更新 (#10)",
        "2222222\tchore(deps): 升级 electron-updater (#11)",
      ],
      headSha: "2222222",
      schemaVersion: 15,
      previousSchemaVersion: 14,
      willUpgradeSchema: true,
    });
    expect(next.shouldRelease).toBe(true);
    expect(next.version).toBe("0.1.4");
    expect(next.tag).toBe("v0.1.4");
    expect(next.previousTag).toBe("v0.1.3");
    expect(next.pullRequests).toHaveLength(2);
    expect(next.notesMarkdown).toContain("重要提示（资料库升级）");
    expect(next.notesMarkdown).toContain("[PR #10](https://github.com/release-owner/manga/pull/10)");
    expect(next.notesMarkdown).toContain("[PR #11](https://github.com/release-owner/manga/pull/11)");
  });

  it("always outputs a non-empty next version in build-check mode (`alwaysBuild: true`) even with 0 commits since tag (AT-163)", () => {
    // 1. Highest tag v0.1.3 with 0 commits -> still produces 0.1.4 / v0.1.4
    const zeroCommits = decideWeeklyRelease({
      tags: ["v0.1.1", "v0.1.3", "v0.1.2"],
      commitsSinceTag: [],
      headSha: "c79f49a",
      alwaysBuild: true,
    });
    expect(zeroCommits.shouldRelease).toBe(true);
    expect(zeroCommits.version).toBe("0.1.4");
    expect(zeroCommits.tag).toBe("v0.1.4");
    expect(zeroCommits.previousTag).toBe("v0.1.3");
    expect(zeroCommits.notesMarkdown).toContain("MANGA v0.1.4");

    // 2. No v0.1.* tags yet with 0 commits -> produces 0.1.1 / v0.1.1
    const noTags = decideWeeklyRelease({
      tags: [],
      commitsSinceTag: [],
      headSha: "c79f49a",
      alwaysBuild: true,
    });
    expect(noTags.shouldRelease).toBe(true);
    expect(noTags.version).toBe("0.1.1");
    expect(noTags.tag).toBe("v0.1.1");
    expect(noTags.previousTag).toBeNull();

    // 3. Tag v0.1.0 with 0 commits -> produces 0.1.1 / v0.1.1
    const fromZero = decideWeeklyRelease({
      tags: ["v0.1.0"],
      commitsSinceTag: [],
      headSha: "c79f49a",
      alwaysBuild: true,
    });
    expect(fromZero.shouldRelease).toBe(true);
    expect(fromZero.version).toBe("0.1.1");
    expect(fromZero.tag).toBe("v0.1.1");
    expect(fromZero.previousTag).toBe("v0.1.0");
  });

  it("fails immediately when `stage release --ci` runs without a signing key and leaves no unsigned package behind (AT-163)", async () => {
    const temp = makeTempDir("manga-release-nokey-");
    const releaseRootDir = path.join(temp, "dist-release");
    const missingKeyPath = path.join(temp, "non-existent-update-key.pem");

    await expect(
      runStageRelease({
        ci: true,
        version: "0.1.2",
        gitStatusFn: () => "",
        signingKeyPath: missingKeyPath,
        releaseRootDir,
        buildReleaseInstallerFn: async ({ installerOutPath }: { installerOutPath: string }) => {
          fs.writeFileSync(installerOutPath, "should-never-be-called");
        },
      }),
    ).rejects.toThrow(/update signing private key is missing/);

    expect(fs.existsSync(path.join(releaseRootDir, "v0.1.2"))).toBe(false);
  });

  it("refuses to publish in `publishVerifiedRelease` when the tag already exists or when SHA256SUMS is tampered (AT-163)", async () => {
    const temp = makeTempDir("manga-publish-verify-");
    const snapOpts = makeEmptySnapshotOptions(temp);
    const keyInfo = makeTestSigningKey(temp);
    const releaseRootDir = path.join(temp, "dist-release");

    await runStageRelease({
      ci: true,
      publish: false,
      version: "0.1.2",
      gitStatusFn: () => "",
      gitInputs: { tags: ["v0.1.1"], commitsSinceTag: ["c79f49a\tfeat: update (#10)"], headSha: "c79f49a000000000000000000000000000000000" },
      signingKeyPath: keyInfo.keyPath,
      publicKeys: keyInfo.publicKeys,
      releaseRootDir,
      writeEvidenceReleaseJson: false,
      snapshotOptions: snapOpts,
      buildReleaseInstallerFn: async ({ installerOutPath }: { installerOutPath: string }) => {
        fs.writeFileSync(installerOutPath, randomBytes(16 * 1024));
      },
    });

    const vDir = path.join(releaseRootDir, "v0.1.2");

    // Service fixtures cannot authorize publication. An explicit synthetic packaged result
    // below isolates the tag/gh guards; every external command is stubbed.
    expect(() => publishVerifiedRelease({ dir: vDir, version: "0.1.2", publicKeyBase64: keyInfo.pubBase64 })).toThrow(/real Electron\/NSIS/);
    const recordPath = path.join(vDir, "release.json");
    const fixtureRecord = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    fixtureRecord.rehearsal.kind = "electron-nsis";
    fs.writeFileSync(recordPath, JSON.stringify(fixtureRecord));

    // 1. Existing git tag is refused
    expect(() =>
      publishVerifiedRelease({
        dir: vDir,
        version: "0.1.2",
        publicKeyBase64: keyInfo.pubBase64,
        execFn: (cmd: string, args: string[]) => {
          if (cmd === "git" && args[0] === "tag") {
            return { status: 0, stdout: "v0.1.2\n", stderr: "" };
          }
          return { status: 1, stdout: "", stderr: "" };
        },
      }),
    ).toThrow(/git tag v0\.1\.2 already exists/);

    // 2. Tampering 1 byte of installer causes verifyReleasePublishArtifacts to fail on SHA256SUMS
    const installerPath = path.join(vDir, "manga-setup-0.1.2.exe");
    const orig = fs.readFileSync(installerPath);
    const modded = Buffer.from(orig);
    modded[0] ^= 0xff;
    fs.writeFileSync(installerPath, modded);

    expect(() =>
      verifyReleasePublishArtifacts({
        dir: vDir,
        version: "0.1.2",
        publicKeyBase64: keyInfo.pubBase64,
      }),
    ).toThrow(/SHA-256 mismatch/);
  });
});
