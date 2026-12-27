import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MANIFEST_NAME, PACKAGED_PLUGIN_ASSETS, REQUIRED_ASSETS, verifyBundledAssets, type AssetManifest } from "../../apps/desktop/src/main/bundled-assets.ts";
import { bundledSiteVersion } from "../../packages/app-core/src/plugins/package.ts";
import { makeKey, tmpDir } from "../helpers/plugin-fixtures.ts";
import { startApp, tempProfile } from "../helpers/app.ts";
import { sitePackage, sitePublisher } from "../helpers/sites.ts";

/** The plugins that come with the application, built the way packaging builds them, but signed with a key made for the test. */
const key = makeKey("MANGA（第一方，测试）");
let resources = "";
let manifest: AssetManifest;
let stage: typeof import("../../scripts/desktop-plugins.ts");

beforeAll(async () => {
  // Loaded when needed: the bundler does not run in the DOM environment some other files use.
  stage = await import("../../scripts/desktop-plugins.ts");
  resources = tmpDir();
  // What `stageBundledAssets` leaves behind; the plugins are added to it.
  fs.writeFileSync(path.join(resources, MANIFEST_NAME), JSON.stringify({ version: 1, notices: [{ name: "FFmpeg", version: "8", license: "LGPL", source: "https://example.test", files: [] }], assets: [] }));
  manifest = await stage.stageBundledPlugins(resources, { privateKeyPem: key.privateKeyPem, appVersion: "0.1.6" });
}, 60_000);

afterAll(() => { fs.rmSync(resources, { recursive: true, force: true }); });

describe("the plugins a package carries", () => {
  it("stages the declarative DeepSeek provider and DMHY source packages, retires the old BitTorrent plugin, and keeps existing notices", () => {
    const deepseek = manifest.assets.find((asset) => asset.id === "plugin:manga.provider-deepseek");
    expect(deepseek?.path).toBe("plugins/manga.provider-deepseek-1.1.0.manga-plugin");
    expect(deepseek?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.statSync(path.join(resources, deepseek!.path)).size).toBe(deepseek!.bytes);
    const dmhy = manifest.assets.find((asset) => asset.id === "plugin:manga.source-dmhy");
    expect(dmhy?.path).toBe("plugins/manga.source-dmhy-1.1.0.manga-plugin");
    expect(dmhy?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.statSync(path.join(resources, dmhy!.path)).size).toBe(dmhy!.bytes);
    for (const id of PACKAGED_PLUGIN_ASSETS.filter((asset) => asset.startsWith("plugin:manga.site-"))) {
      expect(manifest.assets.find((asset) => asset.id === id)?.path).toBe(`plugins/${id.slice(7)}-1.1.6.manga-plugin`);
    }
    // BitTorrent downloading is a built-in module (A-160), so no BT plugin package is bundled.
    expect(manifest.assets.some((asset) => asset.id === "plugin:manga.acquisition-bt")).toBe(false);
    // Notices already in the manifest stay.
    expect(manifest.notices.some((item) => item.name === "FFmpeg")).toBe(true);
  });

  it("checks out against the manifest, deeply, and detects tampering with the bundled plugin package", async () => {
    // The manifest has no media assets here, so only the bundled plugin assets are checked.
    expect(verifyBundledAssets(resources, { deep: true, required: PACKAGED_PLUGIN_ASSETS })).toEqual({ ok: true, problems: [] });
    expect(verifyBundledAssets(resources, { required: [...REQUIRED_ASSETS, ...PACKAGED_PLUGIN_ASSETS] }).problems).toContain("the package does not list ffmpeg");
    const file = path.join(resources, "plugins", "manga.provider-deepseek-1.1.0.manga-plugin");
    fs.appendFileSync(file, "x");
    expect(verifyBundledAssets(resources, { required: PACKAGED_PLUGIN_ASSETS }).problems).toEqual(["plugins/manga.provider-deepseek-1.1.0.manga-plugin has the wrong size"]);
    manifest = await stage.stageBundledPlugins(resources, { privateKeyPem: key.privateKeyPem, appVersion: "0.1.6" });
    expect(verifyBundledAssets(resources, { deep: true, required: PACKAGED_PLUGIN_ASSETS }).ok).toBe(true);
  });

  it("is offered by the application as first-party, and is not installed until someone installs it", async () => {
    const ctx = await startApp({
      profileRoot: tempProfile(),
      options: { appVersion: "0.1.4", plugins: { firstPartyKeys: [{ publicKey: key.publicKey, label: key.label }], bundledDir: path.join(resources, "plugins") } },
    });
    try {
      const listed = await ctx.app.call(ctx.actor, { commandId: "plugin.bundled", idempotencyKey: "bundled-1", input: {} }, ctx.grant.handle);
      expect(listed.status).toBe("ok");
      const items = (listed.value as { bundled: Array<{ id: string; installed: boolean; trust: string }> }).bundled;
      expect(items).toEqual(expect.arrayContaining([
        // The DeepSeek provider (PLUG-07) and DMHY acquisition source (ACQ-04, A-161): declarative, first-party, opt-in.
        expect.objectContaining({ id: "manga.provider-deepseek", installed: false, trust: "first-party" }),
        expect.objectContaining({ id: "manga.source-dmhy", installed: false, trust: "first-party" }),
      ]));
      expect(items.map((item) => "plugin:" + item.id).sort()).toEqual([...PACKAGED_PLUGIN_ASSETS].sort());
      expect(items.every((item) => !item.installed && item.trust === "first-party")).toBe(true);
    } finally {
      ctx.app.close();
    }
  });

  it("reads the signing key from the variable, as the key's text or as the file that holds it", () => {
    const saved = process.env.MANGA_PLUGIN_SIGNING_KEY;
    try {
      process.env.MANGA_PLUGIN_SIGNING_KEY = key.privateKeyPem;
      expect(stage.signingKey().trim()).toBe(key.privateKeyPem.trim());
      const file = path.join(tmpDir(), "key.pem");
      fs.writeFileSync(file, key.privateKeyPem);
      process.env.MANGA_PLUGIN_SIGNING_KEY = file;
      expect(stage.signingKey().trim()).toBe(key.privateKeyPem.trim());
    } finally {
      if (saved === undefined) delete process.env.MANGA_PLUGIN_SIGNING_KEY; else process.env.MANGA_PLUGIN_SIGNING_KEY = saved;
    }
  });

  it("updates installed sites when MANGA starts and keeps each site's opt-in and rollback", async () => {
    const profileRoot = tempProfile();
    const bundledDir = path.join(resources, "plugins");
    const plugins = { firstPartyKeys: [key, sitePublisher], bundledDir };
    const old = await startApp({ profileRoot, options: { appVersion: "0.1.5", plugins } });
    try {
      await old.app.plugins.install(sitePackage("bangumi", "1.0.0", ({ site }) => {
        if (site?.kind === "bangumi") site.paths.search = "/v1/old-search";
      }), ["network"]);
      await old.app.plugins.install(sitePackage("dandanplay"), ["network"], false);
      await old.app.plugins.install(sitePackage("trackers"), ["network"]);
      await old.app.plugins.uninstall("manga.site-trackers");
    } finally {
      old.app.close();
    }
    const options = { appVersion: "0.1.6", plugins };
    const current = await startApp({ profileRoot, options });
    try {
      expect(current.app.plugins.bundled()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "manga.site-bangumi", installedVersion: "1.1.6" }),
        expect.objectContaining({ id: "manga.site-dandanplay", installedVersion: "1.1.6" }),
        expect.objectContaining({ id: "manga.site-trackers", installed: false }),
      ]));
      expect(current.app.plugins.site("bangumi")?.paths.search).toBe("/v0/search/subjects");
      expect(current.app.plugins.site("dandanplay")).toBeUndefined();
      expect(current.app.plugins.list().plugins.find((item) => item.id === "manga.site-dandanplay")?.enabled).toBe(false);
      expect(current.app.plugins.site("trackers")).toBeUndefined();
      const updatedLogs = current.app.log.query({ category: "plugins" }).entries;
      expect(updatedLogs.some((entry) => entry.summaryKey === "log.plugin.syncUpdated" && entry.summaryParams.pluginId === "manga.site-bangumi")).toBe(true);
      await current.app.plugins.rollback("manga.site-bangumi");
    } finally {
      current.app.close();
    }
    const restarted = await startApp({ profileRoot, options });
    try {
      expect(restarted.app.plugins.site("bangumi")?.paths.search).toBe("/v1/old-search");
    } finally {
      restarted.app.close();
    }
    // Shipping the next desktop version resumes automatic updates after a rollback on the previous version.
    const nextResources = tmpDir();
    try {
      fs.writeFileSync(path.join(nextResources, MANIFEST_NAME), JSON.stringify({ version: 1, notices: [], assets: [] }));
      await stage.stageBundledPlugins(nextResources, { privateKeyPem: key.privateKeyPem, appVersion: "0.1.7" });
      const next = await startApp({ profileRoot, options: { appVersion: "0.1.7", plugins: { firstPartyKeys: [key, sitePublisher], bundledDir: path.join(nextResources, "plugins") } } });
      try {
        expect(next.app.plugins.bundled()).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: "manga.site-bangumi", installedVersion: "1.1.7" }),
        ]));
        expect(next.app.plugins.site("bangumi")?.paths.search).toBe("/v0/search/subjects");
      } finally {
        next.app.close();
      }
    } finally {
      fs.rmSync(nextResources, { recursive: true, force: true });
    }
  });

  it("validates bundledSiteVersion boundaries, skips sync when plugins feature is disabled, logs tampered packages, and rolls back files on DB failure", async () => {
    expect(bundledSiteVersion("0.1.6")).toBe("1.1.6");
    expect(bundledSiteVersion("1.0.0")).toBe("2.0.0");
    expect(bundledSiteVersion("999999.0.0")).toBeUndefined();
    expect(bundledSiteVersion("0.1.6-rc.1")).toBeUndefined();
    expect(bundledSiteVersion("0.01.6")).toBeUndefined();

    // Disabled plugins feature must not rewrite installed site plugins on startup.
    const disabledProfile = tempProfile();
    const plugins = { firstPartyKeys: [key, sitePublisher], bundledDir: path.join(resources, "plugins") };
    const first = await startApp({ profileRoot: disabledProfile, options: { appVersion: "0.1.5", plugins } });
    try {
      await first.app.plugins.install(sitePackage("bangumi", "1.0.0"), ["network"]);
      const saved = JSON.parse(first.app.store.getMeta("lastValidProfile")!);
      saved.enabledFeatures = saved.enabledFeatures.filter((id: string) => id !== "plugins");
      saved.disabledFeatures = [...saved.disabledFeatures, "plugins"];
      first.app.store.setMeta("lastValidProfile", JSON.stringify(saved));
    } finally {
      first.app.close();
    }
    const disabledStart = await startApp({ profileRoot: disabledProfile, options: { appVersion: "0.1.6", plugins } });
    try {
      expect(disabledStart.app.plugins.list().plugins.find((item) => item.id === "manga.site-bangumi")?.version).toBe("1.0.0");
    } finally {
      disabledStart.app.close();
    }

    // Tampered bundled package logs a path-free failure without blocking other sites from upgrading.
    const tamperedDir = tmpDir();
    try {
      fs.cpSync(path.join(resources, "plugins"), tamperedDir, { recursive: true });
      const bangumiFile = path.join(tamperedDir, "manga.site-bangumi-1.1.6.manga-plugin");
      const bytes = fs.readFileSync(bangumiFile);
      bytes[Math.floor(bytes.length / 2)]! ^= 0xff;
      fs.writeFileSync(bangumiFile, bytes);
      const tamperProfile = tempProfile();
      const tamperPlugins = { firstPartyKeys: [key, sitePublisher], bundledDir: tamperedDir };
      const init = await startApp({ profileRoot: tamperProfile, options: { appVersion: "0.1.5", plugins: tamperPlugins } });
      try {
        await init.app.plugins.install(sitePackage("bangumi", "1.0.0"), ["network"]);
        await init.app.plugins.install(sitePackage("dandanplay", "1.0.0"), ["network"]);
      } finally {
        init.app.close();
      }
      const started = await startApp({ profileRoot: tamperProfile, options: { appVersion: "0.1.6", plugins: tamperPlugins } });
      try {
        expect(started.app.plugins.list().plugins.find((item) => item.id === "manga.site-bangumi")?.version).toBe("1.0.0");
        expect(started.app.plugins.list().plugins.find((item) => item.id === "manga.site-dandanplay")?.version).toBe("1.1.6");
        const errorEntry = started.app.log.query({ category: "plugins" }).entries.find((entry) => entry.summaryKey === "log.plugin.syncFailed");
        expect(errorEntry?.outcome).toBe("error");
        expect(errorEntry?.summaryParams.pluginId).toBe("manga.site-bangumi");
        expect(String(errorEntry?.summaryParams.reason)).not.toContain(tamperedDir);
      } finally {
        started.app.close();
      }
    } finally {
      fs.rmSync(tamperedDir, { recursive: true, force: true });
    }

    // A DB failure during writeInstalledVersion must remove the staged final directory instead of leaving an orphan.
    const orphanProfile = tempProfile();
    const dbApp = await startApp({ profileRoot: orphanProfile, options: { appVersion: "0.1.5", plugins } });
    try {
      dbApp.app.store.sqlite.exec("CREATE TRIGGER fail_plugin_version BEFORE INSERT ON plugin_versions BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;");
      await expect(dbApp.app.plugins.install(sitePackage("bangumi", "1.0.0"), ["network"])).rejects.toThrow();
      const targetDir = path.join(dbApp.app.layout.partitions.data, "plugins", "manga.site-bangumi", "1.0.0");
      expect(fs.existsSync(targetDir)).toBe(false);
      // If a pre-existing directory stood at finalDir, the backup must be restored when the DB transaction fails.
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, "sentinel.txt"), "keep");
      await expect(dbApp.app.plugins.install(sitePackage("bangumi", "1.0.0"), ["network"])).rejects.toThrow();
      expect(fs.readFileSync(path.join(targetDir, "sentinel.txt"), "utf8")).toBe("keep");
    } finally {
      dbApp.app.close();
    }
  });
});
