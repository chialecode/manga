import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NsisUpdater } from "electron-updater";
import * as resedit from "resedit";
import { pngSize } from "@manga/app-core";
import {
  CHANNEL_INSTALL,
  DEFAULT_ICON_ICO,
  DEFAULT_ICON_PNG,
  DEFAULT_ICON_SVG,
  ICON_SIZES,
  INSTALLER_META,
  TEST_CHANNEL_INSTALL,
  UNINSTALL_LOCATION_NSIS,
  appUpdateYaml,
  averageDown,
  checkAppUpdateConfig,
  channelIcons,
  checkInstallerConfig,
  compareRealInstallations,
  installMeta,
  installerConfig,
  installerInclude,
  inspectIco,
  isTestUninstallKey,
  OPEN_WITH_TYPES,
  openWithIdentity,
  openWithNsis,
  openWithValues,
  snapshotRealInstallations,
  writesExtensionDefault,
} from "../../scripts/stage/installer-lib.mjs";
import { LIGHT_COMIC_EXTENSIONS, LIGHT_IMAGE_EXTENSIONS, LIGHT_VIDEO_EXTENSIONS } from "@manga/app-core/light";

// AT-150 / AT-160 / AT-162: per user, no elevation, the folder can be changed and defaults to MANGA under
// %LOCALAPPDATA%\Programs, uninstalling keeps the data, Simplified Chinese UI, application icons, publisher/description/copyright metadata,
// app-update.yml publisherName enforcement, test installation identities, and real-installation snapshots.

const tempDirs: string[] = [];
const makeTemp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manga-inst-cfg-"));
  tempDirs.push(dir);
  return dir;
};
afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const make = (channel: "release", testIdentity = false) =>
  installerConfig(channel, { output: "out", include: "x.nsh", version: "0.1.1", testIdentity });

describe("the per-user installer's configuration (AT-150, AT-162)", () => {
  it("is right for the release and includes Chinese NSIS settings, publisher metadata and icons", () => {
    for (const channel of ["release"] as const) {
      const config = make(channel);
      expect(checkInstallerConfig(channel, config, installerInclude(channel))).toEqual([]);
      expect(config.nsis).toMatchObject({
        oneClick: false,
        perMachine: false,
        allowElevation: false,
        allowToChangeInstallationDirectory: true,
        deleteAppDataOnUninstall: false,
        runAfterFinish: true,
        language: "2052",
        installerLanguages: ["zh_CN"],
        installerIcon: channelIcons(channel).ico,
        uninstallerIcon: channelIcons(channel).ico,
        installerHeaderIcon: channelIcons(channel).ico,
      });
      expect(config.win).toMatchObject({
        icon: channelIcons(channel).ico,
        signtoolOptions: {
          publisherName: ["MANGA"],
        },
        signAndEditExecutable: false,
      });
      expect(config.copyright).toBe(INSTALLER_META.copyright);
      expect(config.extraMetadata).toMatchObject({
        description: INSTALLER_META.description,
        author: { name: INSTALLER_META.author },
        homepage: INSTALLER_META.homepage,
      });
      expect(config.publish).toBeNull();
    }
    expect(installerInclude("release")).toContain("$LOCALAPPDATA\\Programs\\MANGA\"");
    // An earlier installation's folder and /D= win over the default.
    expect(installerInclude("release")).toMatch(/InstallLocation[\s\S]*GetDParameter[\s\S]*\$\{If\} \$R1 == ""[\s\S]*\$\{AndIf\} \$R0 == ""/);
  });

  it("makes the shortcuts itself: both optional in the wizard, both on a silent first install, never touches Start menu on silent over-install, and respects desktop choices", () => {
    for (const channel of ["release"] as const) {
      const config = make(channel);
      const include = installerInclude(channel);
      expect(config.nsis).toMatchObject({ createDesktopShortcut: false, createStartMenuShortcut: false });
      // Wizard: a page with both boxes, skipped on updates; they start checked on a first install, otherwise as the shortcuts are.
      expect(include).toContain("创建开始菜单快捷方式");
      expect(include).toContain("创建桌面快捷方式");
      expect(include).toMatch(/Function MangaShortcutsPage\r\n {4}\$\{if\} \$\{isUpdated\}\r\n {6}Abort/);
      expect(include).toMatch(/StrCpy \$MangaWantStartMenu \$MangaHadStartMenu\r\n {2}StrCpy \$MangaWantDesktop \$MangaHadDesktop\r\n {2}\$\{if\} \$MangaFirstInstall == "1"\r\n {4}StrCpy \$MangaWantStartMenu "1"\r\n {4}StrCpy \$MangaWantDesktop "1"/);
      // Before anything changes: installed or not, and which shortcuts exist.
      expect(include).toMatch(/!macro customInit[\s\S]*!insertmacro MangaShortcutsInit\r\n!macroend/);
      expect(include).toMatch(/ReadRegStr \$R2 HKCU "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation/);
      // Extract MangaShortcutsInstall macro body and inspect its silent/updated vs interactive branches.
      const installMacro = /!macro MangaShortcutsInstall\r\n([\s\S]*?)\r\n!macroend/.exec(include)?.[1] ?? "";
      expect(installMacro).not.toBe("");
      const silentBlock = /\$\{if\} \$\{Silent\}\r\n {2}\$\{orIf\} \$\{isUpdated\}\r\n([\s\S]*?)\r\n {2}\$\{else\}\r\n/.exec(installMacro)?.[1] ?? "";
      const interactiveBlock = /\r\n {2}\$\{else\}\r\n([\s\S]*?)\r\n {2}\$\{endIf\}$/.exec(installMacro)?.[1] ?? "";
      expect(silentBlock).not.toBe("");
      expect(interactiveBlock).not.toBe("");
      // Silent/updated never removes shortcuts.
      expect(silentBlock).not.toContain("WinShell::UninstShortcut");
      expect(silentBlock).not.toContain("Delete ");
      // Silent/updated first install creates both Start menu and desktop shortcuts.
      const firstInstallBlock = /\$\{if\} \$MangaFirstInstall == "1"\r\n([\s\S]*?)\r\n {4}\$\{else\}\r\n/.exec(silentBlock)?.[1] ?? "";
      expect(firstInstallBlock).toContain('CreateShortCut "$SMPROGRAMS\\${SHORTCUT_NAME}.lnk"');
      expect(firstInstallBlock).toContain('CreateShortCut "$DESKTOP\\${SHORTCUT_NAME}.lnk"');
      // Silent/updated over-install:
      const overInstallBlock = /\r\n {4}\$\{else\}\r\n([\s\S]*?)\r\n {4}\$\{endIf\}$/.exec(silentBlock)?.[1] ?? "";
      // Release over-install leaves absent or still-present shortcuts untouched, only restoring one removed by a legacy uninstaller.
      expect(overInstallBlock).toMatch(/\$\{if\} \$MangaHadStartMenu == "1"\r\n {8}\$\{andIfNot\} \$\{FileExists\} "\$SMPROGRAMS\\\$\{SHORTCUT_NAME\}\.lnk"/);
      expect(overInstallBlock).toMatch(/\$\{if\} \$MangaHadDesktop == "1"\r\n {8}\$\{andIfNot\} \$\{FileExists\} "\$DESKTOP\\\$\{SHORTCUT_NAME\}\.lnk"/);
      expect(include).not.toContain("MANGA_DESKTOP_ON_UPDATE");
      // Interactive wizard still creates or removes each shortcut per checkbox selection.
      expect(interactiveBlock).toMatch(/\$\{if\} \$MangaWantStartMenu == "1"[\s\S]*CreateShortCut "\$SMPROGRAMS\\\$\{SHORTCUT_NAME\}\.lnk"[\s\S]*Delete "\$SMPROGRAMS\\\$\{SHORTCUT_NAME\}\.lnk"/);
      expect(interactiveBlock).toMatch(/\$\{if\} \$MangaWantDesktop == "1"[\s\S]*CreateShortCut "\$DESKTOP\\\$\{SHORTCUT_NAME\}\.lnk"[\s\S]*Delete "\$DESKTOP\\\$\{SHORTCUT_NAME\}\.lnk"/);
      expect(include).toMatch(/!macro customInstall\r\n {2}!insertmacro MangaShortcutsInstall/);
      expect(include).toMatch(/!macro customUnInstall\r\n {2}!insertmacro MangaShortcutsUninstall/);
      // Uninstall removes both, but not for an over-install or update (the old uninstaller always gets --updated).
      expect(include).toMatch(/!macro MangaShortcutsUninstall\r\n {2}\$\{ifNot\} \$\{isUpdated\}\r\n {4}WinShell::UninstShortcut "\$SMPROGRAMS\\\$\{SHORTCUT_NAME\}\.lnk"[\s\S]*Delete "\$DESKTOP\\\$\{SHORTCUT_NAME\}\.lnk"\r\n {2}\$\{endIf\}/);
      expect(checkInstallerConfig(channel, config, include)).toEqual([]);
      expect(checkInstallerConfig(channel, { ...config, nsis: { ...config.nsis, createStartMenuShortcut: true } }, include)).toEqual(["shortcuts not the include's"]);
      expect(checkInstallerConfig(channel, { ...config, nsis: { ...config.nsis, createDesktopShortcut: true } }, include)).toEqual(["shortcuts not the include's"]);
      expect(checkInstallerConfig(channel, config, include.replace("  !insertmacro MangaShortcutsInstall", ""))).toEqual(["shortcuts not the include's"]);
    }
  });

  it("only packages MANGA and its isolated test identity", () => {
    expect(() => installMeta("development")).toThrow("unknown installer channel");
    const release = CHANNEL_INSTALL.release;
    expect(release).toMatchObject({ identity: "manga", productName: "MANGA", executableName: "MANGA", dirName: "MANGA" });
    const isolated = TEST_CHANNEL_INSTALL.release;
    for (const field of ["appId", "productName", "executableName", "dirName", "shortcutName", "uninstallKey"] as const) expect(release[field]).not.toBe(isolated[field]);
    expect([release.shortcutName, isolated.shortcutName]).toEqual(["MANGA", "MANGA Test"]);
  });

  it("names the uninstall entry for the identity and writes the folder into it (A-139)", () => {
    const identities = [
      [CHANNEL_INSTALL.release, "app.desktop.manga"],
      [TEST_CHANNEL_INSTALL.release, "app.desktop.manga-test"],
    ] as const;
    for (const [meta, key] of identities) expect([meta.uninstallKey, `app.desktop.${meta.identity}`]).toEqual([key, key]);
    for (const channel of ["release"] as const) {
      for (const testIdentity of [false, true]) {
        const config = make(channel, testIdentity);
        // electron-builder names UNINSTALL_REGISTRY_KEY (and Software\<guid>) after nsis.guid; the Electron appId stays the taskbar identity.
        expect(config.nsis.guid).toBe(installMeta(channel, { testIdentity }).uninstallKey);
        expect(config.appId).toBe(installMeta(channel, { testIdentity }).appId);
      }
      const include = installerInclude(channel);
      // In customInstall, after electron-builder's own registry writes, so the entry holds the folder itself.
      expect(UNINSTALL_LOCATION_NSIS).toBe('  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"');
      expect(include).toContain(`!macro customInstall\r\n  !insertmacro MangaShortcutsInstall\r\n${UNINSTALL_LOCATION_NSIS}\r\n`);
      expect(include.split(UNINSTALL_LOCATION_NSIS)).toHaveLength(2);
      const config = make(channel);
      expect(checkInstallerConfig(channel, { ...config, nsis: { ...config.nsis, guid: undefined } }, include)).toEqual(["uninstall key undefined"]);
      expect(checkInstallerConfig(channel, config, include.replace(UNINSTALL_LOCATION_NSIS, ""))).toEqual(["uninstall entry without InstallLocation"]);
    }
    // Cleaning up a test install removes the test identity's own entry, or an older run's GUID entry, and nothing else.
    const testMeta = TEST_CHANNEL_INSTALL.release;
    for (const key of [testMeta.uninstallKey, "1ed31a6e-8dd9-52be-8f90-5052ea376f6f", "{1ED31A6E-8DD9-52BE-8F90-5052EA376F6F}"]) expect(isTestUninstallKey(key, testMeta)).toBe(true);
    for (const key of [CHANNEL_INSTALL.release.uninstallKey, "app.desktop.manga-other-test",
      `${testMeta.uninstallKey}' ; Remove-Item x`, "..", ""]) expect(isTestUninstallKey(key, testMeta)).toBe(false);
  });

  it("names what is wrong in a configuration that would not do", () => {
    const config = make("release");
    expect(checkInstallerConfig("release", { ...config, nsis: { ...config.nsis, perMachine: true } }, installerInclude("release"))).toEqual(["not per user"]);
    expect(checkInstallerConfig("release", { ...config, nsis: { ...config.nsis, deleteAppDataOnUninstall: true } }, installerInclude("release"))).toEqual(["uninstall deletes data"]);
    expect(checkInstallerConfig("release", { ...config, nsis: { ...config.nsis, oneClick: true, allowElevation: true } }, installerInclude("release"))).toEqual(["one-click", "asks for elevation"]);
    expect(checkInstallerConfig("release", config, installerInclude("release", { testIdentity: true }))).toEqual(["default folder", "\"Open with\" registration missing or different"]);
    expect(checkInstallerConfig("release", { ...config, nsis: { ...config.nsis, language: "1033", installerLanguages: ["en_US"] } }, installerInclude("release"))).toEqual(["not Simplified Chinese (zh_CN / 2052)"]);
    expect(checkInstallerConfig("release", { ...config, win: { ...config.win, icon: "" } }, installerInclude("release"))).toEqual(["missing icon"]);
    expect(checkInstallerConfig("release", { ...config, nsis: { ...config.nsis, installerIcon: "wrong.ico" } }, installerInclude("release"))).toEqual(["not the channel's icon"]);
    expect(checkInstallerConfig("release", { ...config, extraMetadata: { ...config.extraMetadata, author: { name: "" } } }, installerInclude("release"))).toEqual(["missing author"]);
  });

  it("registers \"Open with\" by its own ProgIDs, never by file associations or an extension's default value (AT-166)", () => {
    expect(OPEN_WITH_TYPES.video).toEqual([...LIGHT_VIDEO_EXTENSIONS].sort());
    expect(OPEN_WITH_TYPES.comic).toEqual(LIGHT_COMIC_EXTENSIONS);
    expect([...OPEN_WITH_TYPES.image].sort()).toEqual([...LIGHT_IMAGE_EXTENSIONS].sort());
    expect(OPEN_WITH_TYPES.video).toHaveLength(13);
    const ids = [
      openWithIdentity("release"),
      openWithIdentity("release", { testIdentity: true }),
    ];
    expect(ids.map((id) => id.progIds.video)).toEqual(["MANGA.Video", "MANGA.Test.Video"]);
    expect(ids.map((id) => id.progIds.comic)).toEqual(["MANGA.Comic", "MANGA.Test.Comic"]);
    expect(ids.map((id) => id.progIds.image)).toEqual(["MANGA.Image", "MANGA.Test.Image"]);
    // No identity shares a name with another, so a test identity never touches the real one it stands for.
    const names = (id: (typeof ids)[number]) => [...Object.values(id.progIds), id.exe, id.capabilitiesRoot, id.registeredName];
    for (const name of names(ids[0]!)) expect(names(ids[1]!)).not.toContain(name);

    const values = openWithValues("release");
    const command = values.find(([key]) => key === "Software\\Classes\\MANGA.Video\\shell\\open\\command");
    expect(command?.[2]).toBe('"$INSTDIR\\MANGA.exe" --manga-light "%1"');
    expect(values).toContainEqual(["Software\\Classes\\.mp4\\OpenWithProgids", "MANGA.Video", ""]);
    expect(values).toContainEqual(["Software\\Classes\\.cbz\\OpenWithProgids", "MANGA.Comic", ""]);
    expect(values).toContainEqual(["Software\\Classes\\Applications\\MANGA.exe", "FriendlyAppName", "MANGA"]);
    expect(values).toContainEqual(["Software\\Classes\\Applications\\MANGA.exe\\SupportedTypes", ".webp", ""]);
    expect(values).toContainEqual(["Software\\MANGA\\Release\\Capabilities\\FileAssociations", ".jpg", "MANGA.Image"]);
    expect(values).toContainEqual(["Software\\RegisteredApplications", "MANGA", "Software\\MANGA\\Release\\Capabilities"]);
    // No value is written on an extension key itself, and .zip is never registered.
    expect(values.filter(([key]) => /^Software\\Classes\\\.[^\\]+$/.test(key))).toEqual([]);
    expect(values.some(([key]) => key.includes(".zip"))).toBe(false);

    const nsis = openWithNsis("release").join("\n");
    expect(writesExtensionDefault(nsis)).toBe(false);
    expect(nsis).toContain("SHChangeNotify(i 0x08000000");
    // Uninstalling removes MANGA's own value from OpenWithProgids and deletes an extension key only when nothing is left in it.
    expect(nsis).toContain('DeleteRegValue HKCU "Software\\Classes\\.mkv\\OpenWithProgids" "MANGA.Video"');
    expect(nsis).toContain('!insertmacro MangaDeleteBareKey "Software\\Classes\\.mkv"');
    expect(nsis).not.toMatch(/DeleteRegKey(?: \/ifempty)? HKCU "Software\\Classes\\\./);
    expect(nsis).toContain('DeleteRegKey HKCU "Software\\MANGA\\Release"');
    // NSIS error-flag hygiene: no FileRead loops without ClearErrors, and MangaDeleteBareKey clears sticky ${Errors} before returning.
    expect(nsis).not.toMatch(/\bFileRead\b/i);
    expect(nsis).toMatch(/!macro MangaDeleteBareKey KEY[\s\S]*\$\{EndIf\}\n  ClearErrors\n!macroend/);

    const config = make("release");
    expect(checkInstallerConfig("release", { ...config, fileAssociations: [{ ext: "mp4", name: "Video" }] }, installerInclude("release"))).toEqual(["fileAssociations is set"]);
    expect(checkInstallerConfig("release", config, `${installerInclude("release")}\r\n  WriteRegStr HKCU "Software\\Classes\\.mp4" "" "MANGA.Video"`)).toEqual(["writes an extension's default value"]);
    expect(checkInstallerConfig("release", config, installerInclude("release").replace(/^.*MANGA\.Image\\shell.*$/m, ""))).toEqual(["\"Open with\" registration missing or different"]);
    expect(writesExtensionDefault('WriteRegStr HKCR ".cbz" "" "MANGA.Comic"')).toBe(true);
    expect(writesExtensionDefault('WriteRegStr HKCU "Software\\Classes\\.cbz\\OpenWithProgids" "MANGA.Comic" ""')).toBe(false);
  });

  it("ships a valid SVG source, a 512x512 PNG, and a multi-resolution Windows ICO with 16..256 px frames (AT-162)", () => {
    expect(fs.existsSync(DEFAULT_ICON_SVG)).toBe(true);
    expect(fs.existsSync(DEFAULT_ICON_PNG)).toBe(true);
    expect(fs.existsSync(DEFAULT_ICON_ICO)).toBe(true);

    const svgText = fs.readFileSync(DEFAULT_ICON_SVG, "utf8");
    expect(svgText).toContain("<svg");
    expect(svgText).toContain("#FFFFFF");
    expect(svgText).toContain("#FF86AB");
    expect(svgText).toContain("#EC508B");
    expect(svgText.match(/width="44" height="70" rx="22"/g)).toHaveLength(2);

    const pngBytes = fs.readFileSync(DEFAULT_ICON_PNG);
    expect(pngSize(pngBytes)).toEqual({ width: 512, height: 512 });

    const icoBytes = fs.readFileSync(DEFAULT_ICON_ICO);
    const inspected = inspectIco(icoBytes);
    expect(inspected).toEqual({
      valid: true,
      count: ICON_SIZES.length,
      sizes: ICON_SIZES,
      problems: [],
    });
    const parsedByResedit = resedit.Data.IconFile.from(icoBytes);
    expect(parsedByResedit.icons).toHaveLength(ICON_SIZES.length);
  });

  it("uses the same artwork for the installer and the application (AT-162)", () => {
    expect(channelIcons("release")).toEqual({ svg: DEFAULT_ICON_SVG, png: DEFAULT_ICON_PNG, ico: DEFAULT_ICON_ICO });
  });

  it("draws every icon size by averaging one 1024 px render, so small sizes keep the strokes' weight", () => {
    // A 4x4 master, left half opaque white, right half transparent: halving keeps the edge, quartering blends it by area.
    const master = Buffer.alloc(4 * 4 * 4);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 2; x++) master.set([255, 255, 255, 255], (y * 4 + x) * 4);
    expect([...averageDown(master, 4, 2)]).toEqual([255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0]);
    // Transparent pixels do not darken the colour, only lower the coverage.
    expect([...averageDown(master, 4, 1)]).toEqual([255, 255, 255, 128]);
  });

  it("requires publisherName in app-update.yml so electron-updater calls verifyUpdateCodeSignature, and fails when publisherName is removed (AT-160)", async () => {
    const validYaml = appUpdateYaml();
    expect(checkAppUpdateConfig(validYaml)).toEqual([]);
    expect(checkInstallerConfig("release", make("release"), installerInclude("release"), { appUpdateText: validYaml })).toEqual([]);

    // Removing publisherName must fail the configuration check.
    const withoutPublisher = appUpdateYaml({ publisherName: [] });
    expect(withoutPublisher).not.toContain("publisherName");
    expect(checkAppUpdateConfig(withoutPublisher)).toContain("missing publisherName MANGA");
    expect(checkInstallerConfig("release", make("release"), installerInclude("release"), { appUpdateText: withoutPublisher })).toContain("missing publisherName MANGA");

    // Prove on NsisUpdater itself why publisherName is mandatory: without it verifySignature returns null without calling verifyUpdateCodeSignature;
    // with publisherName: ["MANGA"], verifySignature reads app-update.yml, invokes verifyUpdateCodeSignature and rejects when verification fails.
    const dir = makeTemp();
    const fakeInstallerFile = path.join(dir, "manga-setup-0.1.2.exe");
    const makeUpdater = (yamlContent: string) => {
      const configFile = path.join(dir, `app-update-${Math.random().toString(36).slice(2)}.yml`);
      fs.writeFileSync(configFile, yamlContent);
      return new NsisUpdater(
        { provider: "github", owner: "MANGA", repo: "manga" },
        {
          version: "0.1.1",
          name: "manga",
          isPackaged: true,
          appUpdateConfigPath: configFile,
          userDataPath: path.join(dir, "userData"),
          baseCachePath: path.join(dir, "cache"),
          whenReady: () => Promise.resolve(),
          relaunch: () => undefined,
          quit: () => undefined,
          onQuit: () => undefined,
        },
      );
    };

    const calls: Array<{ publishers: string[]; file: string }> = [];
    const updaterWithoutPublisher = makeUpdater(withoutPublisher);
    updaterWithoutPublisher.verifyUpdateCodeSignature = async (publisherNames: string[], file: string) => {
      calls.push({ publishers: publisherNames, file });
      return "Ed25519 signature mismatch";
    };
    const runVerify = (instance: NsisUpdater) =>
      (instance as unknown as { verifySignature(tempUpdateFile: string): Promise<string | null> }).verifySignature(fakeInstallerFile);
    expect(await runVerify(updaterWithoutPublisher)).toBeNull();
    expect(calls).toHaveLength(0);

    const updaterWithPublisher = makeUpdater(validYaml);
    updaterWithPublisher.verifyUpdateCodeSignature = async (publisherNames: string[], file: string) => {
      calls.push({ publishers: publisherNames, file });
      return "Ed25519 signature mismatch";
    };
    expect(await runVerify(updaterWithPublisher)).toBe("Ed25519 signature mismatch");
    expect(calls).toEqual([{ publishers: ["MANGA"], file: fakeInstallerFile }]);
  });

  it("defines distinct test installation identities for the release and detects any modification to real installations", () => {
    for (const channel of ["release"] as const) {
      const real = installMeta(channel, { testIdentity: false });
      const test = installMeta(channel, { testIdentity: true });
      expect(test).toBe(TEST_CHANNEL_INSTALL[channel]);
      for (const field of ["appId", "productName", "executableName", "dirName", "shortcutName"] as const) {
        expect(test[field]).not.toBe(real[field]);
      }
      const config = make(channel, true);
      expect(checkInstallerConfig(channel, config, installerInclude(channel, { testIdentity: true }), { testIdentity: true })).toEqual([]);
      expect(installerInclude(channel, { testIdentity: true })).toContain(`$LOCALAPPDATA\\Programs\\${test.dirName}"`);
    }
    expect(TEST_CHANNEL_INSTALL.release.productName).toBe("MANGA Test");

    // Snapshot & compare real installations in an isolated directory layout.
    const root = makeTemp();
    const localAppDataDir = path.join(root, "Local");
    const programsDir = path.join(localAppDataDir, "Programs");
    const startMenuDir = path.join(root, "StartMenu");
    const desktopDir = path.join(root, "Desktop");
    fs.mkdirSync(path.join(programsDir, "MANGA", "resources"), { recursive: true });
    fs.writeFileSync(path.join(programsDir, "MANGA", "MANGA.exe"), "real-release-binary");
    fs.writeFileSync(
      path.join(programsDir, "MANGA", "resources", "build.json"),
      JSON.stringify({ version: "0.1.1", channel: "release", commit: "1234567", builtAt: "2026-11-08T00:00:00.000Z", schemaVersion: 14 }),
    );
    fs.mkdirSync(path.join(localAppDataDir, "MANGA", "data"), { recursive: true });
    fs.writeFileSync(path.join(localAppDataDir, "MANGA", "data", "manga.sqlite"), "sqlite");
    fs.mkdirSync(startMenuDir, { recursive: true });
    fs.mkdirSync(desktopDir, { recursive: true });
    fs.writeFileSync(path.join(startMenuDir, "MANGA.lnk"), "lnk");
    fs.writeFileSync(path.join(desktopDir, "MANGA.lnk"), "lnk");

    const registryEntries = [
      {
        Key: "real-release-guid",
        DisplayName: "MANGA",
        DisplayVersion: "0.1.1",
        Publisher: "MANGA",
        InstallLocation: path.join(programsDir, "MANGA"),
        UninstallString: `"${path.join(programsDir, "MANGA", "Uninstall MANGA.exe")}" /currentuser`,
      },
    ];

    const before = snapshotRealInstallations({
      localAppDataDir,
      programsDir,
      startMenuDir,
      desktopDir,
      registryEntries,
      registry: () => null,
    });
    expect(before.release.executable).toMatchObject({ present: true, version: "0.1.1" });
    expect(before.release.shortcuts).toEqual({ startMenu: true, desktop: true });
    expect(before.release.dataDir).toEqual({ appDataExists: true, sqliteExists: true });
    expect(compareRealInstallations(before, before)).toEqual({ ok: true, changes: [] });

    // Modifying the real executable, shortcut, registry entry or data folder is detected and named.
    fs.writeFileSync(path.join(programsDir, "MANGA", "MANGA.exe"), "tampered-real-release-binary");
    fs.rmSync(path.join(desktopDir, "MANGA.lnk"));
    const after = snapshotRealInstallations({
      localAppDataDir,
      programsDir,
      startMenuDir,
      desktopDir,
      registryEntries,
      registry: () => null,
    });
    const diff = compareRealInstallations(before, after);
    expect(diff.ok).toBe(false);
    expect(diff.changes.some((line: string) => line.includes("release (MANGA): executable changed"))).toBe(true);
    expect(diff.changes.some((line: string) => line.includes("release (MANGA): shortcuts changed"))).toBe(true);
  });
});
