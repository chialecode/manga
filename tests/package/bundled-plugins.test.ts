import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MANIFEST_NAME, PACKAGED_PLUGIN_ASSETS, REQUIRED_ASSETS, verifyBundledAssets, type AssetManifest } from "../../apps/desktop/src/main/bundled-assets.ts";
import { makeKey, tmpDir } from "../helpers/plugin-fixtures.ts";
import { startApp, tempProfile } from "../helpers/app.ts";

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
  manifest = await stage.stageBundledPlugins(resources, { privateKeyPem: key.privateKeyPem });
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
    manifest = await stage.stageBundledPlugins(resources, { privateKeyPem: key.privateKeyPem });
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
});
