import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  normalizeCustomSourceBaseUrl,
  parseAcquisitionSourceFile,
  PluginManifestSchema,
  sourceRef,
  stripTrailingSlashes,
  type PluginManifest,
} from "@manga/contracts";
import { buildPluginPackage, readPluginPackage } from "../../packages/app-core/src/plugins/package.ts";
import { startApp, tempProfile } from "../helpers/app.ts";
import { makeKey, tmpDir, type TestKey } from "../helpers/plugin-fixtures.ts";

/**
 * Declarative `acquisition.source` plugin slot (ACQ-04, A-161): manifest validation, Ed25519 signature verification,
 * distinct `source-file` refusal code, enable/disable inflight abort, trust revocation, and mirror config persistence.
 */

const SOURCE_JSON = fs.readFileSync(path.join(import.meta.dirname, "../../plugins/source-dmhy/source.json"), "utf8");
const publisher = makeKey("来源发布者（测试）");

type App = Awaited<ReturnType<typeof startApp>>;
type Call = Awaited<ReturnType<App["app"]["call"]>>;
const apps: App[] = [];
const closers: Array<() => Promise<void> | void> = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (apps.length) { try { apps.pop()!.app.close(); } catch { /* closed */ } }
  while (closers.length) await closers.pop()!();
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function manifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    format: "manga-plugin-v1",
    id: "demo.source",
    name: "演示下载来源",
    version: "1.0.0",
    publisher: { id: "demo", name: "演示发布者" },
    description: "只用于测试的下载来源插件",
    host: { min: "0.0.0" },
    permissions: ["network"],
    entry: null,
    provides: [{ slot: "acquisition.source", id: "dmhy" }],
    facets: [],
    source: "source.json",
    ...overrides,
  } as PluginManifest;
}

function sourceText(change: (file: Record<string, any>) => void = () => {}): string {
  const file = JSON.parse(SOURCE_JSON) as Record<string, any>;
  change(file);
  return JSON.stringify(file);
}

function pack(options: { manifest?: Partial<PluginManifest>; source?: string | null; key?: TestKey } = {}): Buffer {
  const files: Record<string, string> = {};
  if (options.source !== null) files["source.json"] = options.source ?? SOURCE_JSON;
  return buildPluginPackage({
    manifest: manifest(options.manifest),
    files,
    privateKeyPem: (options.key ?? publisher).privateKeyPem,
  });
}

const reason = (work: () => unknown): string => {
  try { work(); } catch (error) { return (error as { details?: { reason?: string } }).details?.reason ?? String(error); }
  return "accepted";
};

let counter = 0;
function run(ctx: App, commandId: string, input: Record<string, unknown>): Promise<Call> {
  counter += 1;
  return ctx.app.call(ctx.actor, { commandId, idempotencyKey: `sp-${counter}`, input }, ctx.grant.handle);
}

describe("declarative acquisition.source manifest and package checks", () => {
  it("accepts the bundled DMHY source file and refuses malformed or unsafe source files", () => {
    expect(parseAcquisitionSourceFile(new TextEncoder().encode(SOURCE_JSON)).ok).toBe(true);
    const check = (text: string) => (parseAcquisitionSourceFile(new TextEncoder().encode(text)).ok ? "accepted" : "refused");
    expect(check(sourceText((f) => { f.adapter = "arbitrary-js@1"; }))).toBe("refused");
    expect(check(sourceText((f) => { f.baseUrl = "http://share.dmhy.org"; }))).toBe("refused");
    expect(check(sourceText((f) => { f.baseUrl = "https://other.example"; }))).toBe("refused");
    expect(check(sourceText((f) => { f.hosts = ["localhost"]; f.baseUrl = "https://localhost"; }))).toBe("refused");
    expect(check(sourceText((f) => { f.search.headers = { Cookie: "secret=1" }; }))).toBe("refused");
    expect(check(sourceText((f) => { f.search.headers = { "Accept-Language": "zh-CN\r\nX-Injected: 1" }; }))).toBe("refused");
    expect(check(sourceText((f) => { f.search.path = "/../secret"; }))).toBe("refused");
    expect(check(sourceText((f) => { delete f.html; }))).toBe("refused");
    expect(check("{not json")).toBe("refused");
    expect(check(" ".repeat(70 * 1024))).toBe("refused");
  });

  it("enforces entry: null and mutually exclusive provider/source manifest fields", () => {
    const ok = (value: unknown) => PluginManifestSchema.safeParse(value).success;
    expect(ok(manifest())).toBe(true);
    expect(ok(manifest({ entry: "main.mjs" }))).toBe(false);
    expect(ok(manifest({ source: undefined }))).toBe(false);
    expect(ok(manifest({ provider: "provider.json" }))).toBe(false);
    expect(ok(manifest({ provides: [{ slot: "acquisition.source", id: "dmhy" }, { slot: "model.provider", id: "deepseek" }] }))).toBe(false);
    expect(ok(manifest({ source: "../escape.json" }))).toBe(false);
  });

  it("refuses broken acquisition source packages with the distinct source-file refusal code", () => {
    expect(reason(() => pack({ source: null }))).toBe("source-file");
    expect(reason(() => pack({ source: sourceText((f) => { f.baseUrl = "http://share.dmhy.org"; }) }))).toBe("source-file");
    expect(reason(() => pack({ source: sourceText((f) => { f.id = "different"; }) }))).toBe("source-file");
    expect(reason(() => pack({ manifest: { permissions: [] } }))).toBe("source-file");
    expect(reason(() => readPluginPackage(pack()))).toBe("accepted");
  });

  it("strips trailing slashes in linear time and normalizes custom source mirror URLs cleanly", () => {
    expect(stripTrailingSlashes("")).toBe("");
    expect(stripTrailingSlashes("/")).toBe("");
    expect(stripTrailingSlashes("///")).toBe("");
    expect(stripTrailingSlashes("https://share.dmhy.org")).toBe("https://share.dmhy.org");
    expect(stripTrailingSlashes("https://share.dmhy.org///")).toBe("https://share.dmhy.org");
    expect(stripTrailingSlashes("///sub///")).toBe("///sub");
    expect(stripTrailingSlashes("/".repeat(10_000))).toBe("");
    expect(stripTrailingSlashes(`${"/".repeat(10_000)}x`)).toBe(`${"/".repeat(10_000)}x`);

    expect(normalizeCustomSourceBaseUrl("https://mirror.dmhy.example///")).toEqual({
      ok: true,
      url: "https://mirror.dmhy.example",
      host: "mirror.dmhy.example",
    });
    expect(normalizeCustomSourceBaseUrl("  https://mirror.dmhy.example/sub///  ")).toEqual({
      ok: true,
      url: "https://mirror.dmhy.example/sub",
      host: "mirror.dmhy.example",
    });
    expect(normalizeCustomSourceBaseUrl("///").ok).toBe(false);
    expect(normalizeCustomSourceBaseUrl("   ").ok).toBe(false);
    expect(normalizeCustomSourceBaseUrl(`https://mirror.dmhy.example${"/".repeat(1500)}`)).toEqual({
      ok: true,
      url: "https://mirror.dmhy.example",
      host: "mirror.dmhy.example",
    });
  });

  it("refuses an acquisition source package tampered with after signing", () => {
    const packed = pack();
    const at = packed.indexOf(Buffer.from("share.dmhy.org"));
    const tampered = Buffer.from(packed);
    if (at >= 0) tampered[at] = "x".charCodeAt(0); else tampered[tampered.length - 20] ^= 1;
    expect(reason(() => readPluginPackage(tampered))).not.toBe("accepted");
  });
});

describe("acquisition.source plugin lifecycle, abort-on-disable & mirror config", () => {
  it("lists source only while enabled and trusted, aborts inflight search on disable, and persists custom mirror URL", async () => {
    let releaseSlowResponse: (() => void) | null = null;
    let slowStarted: (() => void) | null = null;
    const server = http.createServer((req, res) => {
      if ((req.url ?? "").includes("slow")) {
        slowStarted?.();
        releaseSlowResponse = () => {
          res.writeHead(200, { "content-type": "text/html" });
          res.end("<table id='topic_list'><tbody></tbody></table>");
        };
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<table id='topic_list'><tbody></tbody></table>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    closers.push(() => {
      releaseSlowResponse?.();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const profileRoot = tempProfile();
    const ctx = await startApp({
      profileRoot,
      options: {
        appVersion: "0.1.0",
        acquisitionSources: { testOrigin: origin, minIntervalMs: 0 },
      },
    });
    apps.push(ctx);

    const trusted = await run(ctx, "plugin.trust.add", { publicKey: publisher.publicKey, label: publisher.label });
    expect(trusted.status).toBe("ok");
    const keyId = (trusted.value as { key: { keyId: string } }).key.keyId;

    const dir = tmpDir();
    tempDirs.push(dir);
    const file = path.join(dir, "demo-source.manga-plugin");
    fs.writeFileSync(file, pack());
    const installed = await run(ctx, "plugin.install", { pathHandle: ctx.app.registerPath("file", file), grant: ["network"] });
    expect(installed.status).toBe("ok");

    const ref = sourceRef("demo.source", "dmhy");
    const listed1 = await run(ctx, "acquisition.sources", {});
    expect((listed1.value as { sources: Array<{ ref: string }> }).sources.map((s) => s.ref)).toEqual([ref]);

    // Configure custom mirror baseUrl and verify rejection of private/non-https URLs.
    const badMirror = await run(ctx, "acquisition.setSourceConfig", { sourceRef: ref, customBaseUrl: "http://mirror.example.com" });
    expect(badMirror.status).toBe("error");
    const privateMirror = await run(ctx, "acquisition.setSourceConfig", { sourceRef: ref, customBaseUrl: "https://127.0.0.1" });
    expect(privateMirror.status).toBe("error");
    const savedMirror = await run(ctx, "acquisition.setSourceConfig", { sourceRef: ref, customBaseUrl: "https://mirror.dmhy.example/" });
    expect(savedMirror.status).toBe("ok");
    expect((savedMirror.value as { source: { customBaseUrl: string; baseUrl: string } }).source).toMatchObject({
      customBaseUrl: "https://mirror.dmhy.example",
      baseUrl: "https://mirror.dmhy.example",
    });
    const parsedSource = parseAcquisitionSourceFile(new TextEncoder().encode(SOURCE_JSON));
    expect(parsedSource.ok).toBe(true);
    if (parsedSource.ok) {
      expect(ctx.app.acquisitionSources.buildSearchUrl(parsedSource.file, "https://share.dmhy.org///", { query: "test", page: 1 }).origin).toBe("https://share.dmhy.org");
      expect(ctx.app.acquisitionSources.buildSearchUrl(parsedSource.file, "https://share.dmhy.org///", { query: "test", page: 1 }).pathname).toBe("/topics/list");
    }
    const mirrorLog = ctx.app.log.query({ category: "acquisition", limit: 10 }).entries.find((e) => e.action === "acquisition.setSourceConfig" && e.outcome === "ok");
    expect(mirrorLog).toMatchObject({
      action: "acquisition.setSourceConfig",
      category: "acquisition",
      objectKind: "acquisitionSource",
      objectId: ref,
      summaryKey: "log.acquisition.setSourceConfig",
    });
    expect(mirrorLog?.objectLabel ?? "").not.toContain("mirror.dmhy.example");

    // Disabling the plugin while a search is inflight aborts the search immediately.
    const startedPromise = new Promise<void>((resolve) => { slowStarted = resolve; });
    const inflightSearch = run(ctx, "acquisition.search", { sourceRef: ref, query: "slow", page: 1 });
    await startedPromise;
    const disabled = await run(ctx, "plugin.disable", { pluginId: "demo.source" });
    expect(disabled.status).toBe("ok");
    const aborted = await inflightSearch;
    expect(aborted.status).toBe("error");
    expect(aborted.error?.code).toBe("PROVIDER_UNAVAILABLE");

    // Disabled plugin disappears from acquisition.sources and refuses new searches.
    const listedOff = await run(ctx, "acquisition.sources", {});
    expect((listedOff.value as { sources: unknown[] }).sources).toEqual([]);
    const refusedOff = await run(ctx, "acquisition.search", { sourceRef: ref, query: "abc", page: 1 });
    expect(refusedOff.status).toBe("error");

    // Re-enabling restores source AND retains custom mirror; revoking publisher trust removes it immediately.
    expect((await run(ctx, "plugin.enable", { pluginId: "demo.source" })).status).toBe("ok");
    const listedOn = await run(ctx, "acquisition.sources", {});
    expect((listedOn.value as { sources: Array<{ ref: string; customBaseUrl: string | null }> }).sources).toEqual([
      expect.objectContaining({ ref, customBaseUrl: "https://mirror.dmhy.example" }),
    ]);

    // Disabling the `plugins` module hides declarative sources, aborts inflight searches, and refuses new ones; re-enabling restores them.
    const modOffStarted = new Promise<void>((resolve) => { slowStarted = resolve; });
    const modOffInflight = run(ctx, "acquisition.search", { sourceRef: ref, query: "slow", page: 1 });
    await modOffStarted;
    expect((await run(ctx, "settings.setModule", { featureId: "plugins", enabled: false })).status).toBe("ok");
    const modOffAborted = await modOffInflight;
    expect(modOffAborted.status).toBe("error");
    expect(modOffAborted.error?.code).toBe("PROVIDER_UNAVAILABLE");
    const listedPluginsOff = await run(ctx, "acquisition.sources", {});
    expect((listedPluginsOff.value as { sources: unknown[] }).sources).toEqual([]);
    const refusedPluginsOff = await run(ctx, "acquisition.search", { sourceRef: ref, query: "abc", page: 1 });
    expect(refusedPluginsOff.status).toBe("error");
    expect(refusedPluginsOff.error?.code).toBe("PROVIDER_UNAVAILABLE");
    expect((await run(ctx, "settings.setModule", { featureId: "plugins", enabled: true })).status).toBe("ok");
    const listedPluginsBack = await run(ctx, "acquisition.sources", {});
    expect((listedPluginsBack.value as { sources: Array<{ ref: string }> }).sources.map((s) => s.ref)).toEqual([ref]);

    // Disabling the `acquisition` module aborts both command-scoped and direct registry inflight searches immediately.
    const acqOffStarted = new Promise<void>((resolve) => { slowStarted = resolve; });
    const acqOffDirect = ctx.app.acquisitionSources.search(ref, { query: "slow", page: 1 });
    await acqOffStarted;
    expect((await run(ctx, "settings.setModule", { featureId: "acquisition", enabled: false })).status).toBe("ok");
    await expect(acqOffDirect).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect((await run(ctx, "settings.setModule", { featureId: "acquisition", enabled: true })).status).toBe("ok");

    expect((await run(ctx, "plugin.trust.remove", { keyId })).status).toBe("ok");
    const listedUntrusted = await run(ctx, "acquisition.sources", {});
    expect((listedUntrusted.value as { sources: unknown[] }).sources).toEqual([]);
  });
});
