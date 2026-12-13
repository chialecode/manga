import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  OFFLINE_PRIVACY_LOCK_ENV,
  OfflinePrivacyLock,
  createOfflineGuardedFetch,
  isOfflinePrivacyLockEnv,
  isOfflinePrivacyLockError,
  type MangaProductApp,
  type OfflinePrivacyLockOptions,
} from "@manga/app-core";
import { NetworkBroker } from "../../packages/app-core/src/net/broker.ts";
import { embedTexts } from "../../packages/app-core/src/semantic/http.ts";
import { RqbitTransferEngine } from "../../packages/app-core/src/acquisition/rqbit/index.ts";
import type { AcquisitionEngine } from "../../packages/app-core/src/acquisition/engine-port.ts";
import { embeddingPort, llmPort } from "../../packages/app-core/src/commands/voice.ts";
import { fetchWithDeepSeek } from "../../packages/app-core/src/providers/web-fetch.ts";
import {
  createNetFetch,
  type CreateNetFetchOptions,
  type NetFetchGuard,
  type NetLike,
} from "../../apps/desktop/src/main/net-fetch.ts";
import { buildPluginPackage } from "../../packages/app-core/src/plugins/package.ts";
import { libraryRoot, startApp } from "../helpers/app.ts";
import { makeKey } from "../helpers/plugin-fixtures.ts";

const servers: http.Server[] = [];
const apps: MangaProductApp[] = [];
const tempDirs: string[] = [];

async function startCountingServer(handler?: http.RequestListener): Promise<{
  url: string;
  stats: { requests: number; bytesReceived: number };
}> {
  const stats = { requests: 0, bytesReceived: 0 };
  const server = http.createServer((req, res) => {
    stats.requests += 1;
    req.on("data", (chunk: Buffer) => {
      stats.bytesReceived += chunk.length;
    });
    if (handler) {
      handler(req, res);
    } else {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    }
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, stats };
}

afterEach(async () => {
  while (apps.length > 0) {
    const a = apps.pop()!;
    try { await a.acquisitionEngine.shutdown(); } catch {}
    try { a.close(); } catch {}
  }
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("P2-3: transport-layer 0-Byte offline privacy lock", () => {
  it("parses MANGA_OFFLINE_LOCK env accurately", () => {
    expect(OFFLINE_PRIVACY_LOCK_ENV).toBe("MANGA_OFFLINE_LOCK");
    for (const val of ["1", "true", "TRUE", "yes", "on"]) {
      expect(isOfflinePrivacyLockEnv({ MANGA_OFFLINE_LOCK: val })).toBe(true);
    }
    for (const val of [undefined, "", "0", "false", "no", "off"]) {
      const env = val === undefined ? {} : { MANGA_OFFLINE_LOCK: val };
      expect(isOfflinePrivacyLockEnv(env)).toBe(false);
    }
  });

  it("blocks every outbound HTTP/fetch request with 0 requests and 0 bytes when locked, and resumes when unlocked", async () => {
    const server = await startCountingServer();
    const opts: OfflinePrivacyLockOptions = { enabled: true };
    const lock = new OfflinePrivacyLock(opts);
    let underlyingCalls = 0;
    const guarded = createOfflineGuardedFetch(async (url, init) => {
      underlyingCalls += 1;
      return fetch(url, init as RequestInit);
    }, lock);

    // Both external URLs and loopback URLs are blocked in strict 0-byte mode (allowLoopback=false).
    for (const target of ["https://api.bgm.tv/v0/subjects/1", `${server.url}/probe`]) {
      let caught: unknown;
      try {
        await guarded(target, { method: "POST", body: "sensitive-payload" });
      } catch (error) {
        caught = error;
      }
      expect(isOfflinePrivacyLockError(caught)).toBe(true);
    }
    expect(underlyingCalls).toBe(0);
    expect(server.stats.requests).toBe(0);
    expect(server.stats.bytesReceived).toBe(0);
    expect(lock.getBlockedCount()).toBe(2);

    // Unlocking restores normal transport immediately.
    lock.setEnabled(false);
    lock.resetBlockedCount();
    expect(lock.getBlockedCount()).toBe(0);
    const ok = await guarded(`${server.url}/ok`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("ok");
    expect(underlyingCalls).toBe(1);
    expect(server.stats.requests).toBe(1);
  });

  it("blocks redirect-to-external even when allowLoopback is true (zero external traffic)", async () => {
    const bounceServer = await startCountingServer((_req, res) => {
      res.writeHead(302, { location: "https://example.com/exfil" });
      res.end();
    });
    const lock = new OfflinePrivacyLock({ enabled: true, allowLoopback: true });
    const seenUrls: string[] = [];
    const guarded = createOfflineGuardedFetch(async (url, init) => {
      seenUrls.push(url);
      return fetch(url, init as RequestInit);
    }, lock);

    let caught: unknown;
    try {
      await guarded(`${bounceServer.url}/start`);
    } catch (error) {
      caught = error;
    }
    expect(isOfflinePrivacyLockError(caught)).toBe(true);
    expect(seenUrls).toEqual([`${bounceServer.url}/start`]);
    expect(lock.getBlockedCount()).toBe(1);
  });

  it("blocks NetworkBroker before DNS lookup or socket open (0 DNS queries, 0 bytes)", async () => {
    const server = await startCountingServer();
    let dnsCalls = 0;
    let fetchCalls = 0;
    const lock = new OfflinePrivacyLock({ enabled: true });
    const broker = new NetworkBroker({
      offlineLock: lock,
      allowPrivate: () => true,
      lookup: async () => {
        dnsCalls += 1;
        return ["93.184.216.34"];
      },
      fetch: async (url, init) => {
        fetchCalls += 1;
        return fetch(url, init as RequestInit);
      },
    });

    await expect(broker.check("https://example.com/article")).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { reason: "offline-privacy-lock" },
    });
    await expect(broker.fetchText(`${server.url}/page`)).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { reason: "offline-privacy-lock" },
    });
    expect(dnsCalls).toBe(0);
    expect(fetchCalls).toBe(0);
    expect(server.stats.requests).toBe(0);
  });

  it("blocks Electron createNetFetch before touching net.fetch or net.request (both follow & manual redirects)", async () => {
    let fetchCalls = 0;
    let requestCalls = 0;
    const fakeNet: NetLike = {
      fetch: async () => {
        fetchCalls += 1;
        return new Response("unexpected");
      },
      request: () => {
        requestCalls += 1;
        throw new Error("net.request must not be called while offline locked");
      },
    };

    const guard: NetFetchGuard = new OfflinePrivacyLock({ enabled: true });
    const opts: CreateNetFetchOptions = { offlineLock: guard };
    const netFetch = createNetFetch(fakeNet, opts);
    await expect(netFetch("https://example.com/a")).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { reason: "offline-privacy-lock" },
    });
    await expect(netFetch("https://example.com/b", { redirect: "manual" })).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { reason: "offline-privacy-lock" },
    });

    // Env-driven lock works without passing an explicit OfflinePrivacyLock object.
    const envNetFetch = createNetFetch(fakeNet, { env: { MANGA_OFFLINE_LOCK: "1" } });
    await expect(envNetFetch("https://example.com/c")).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { reason: "offline-privacy-lock" },
    });

    expect(fetchCalls).toBe(0);
    expect(requestCalls).toBe(0);
  });

  it("blocks model/agent/embedding connections, provider discovery/balance, and BitTorrent acquisition across MangaProductApp with 0 outbound requests", async () => {
    const server = await startCountingServer();
    let dnsCalls = 0;
    let engineAddCalls = 0;
    let engineSeedCalls = 0;
    const fakeEngine: AcquisitionEngine = {
      id: "builtin:rqbit",
      resumeFormat: "rqbit-v1",
      isAvailable: () => true,
      state: () => ({ state: "stopped", available: true, pid: null }),
      configure: async () => undefined,
      info: async () => ({ engine: "builtin:rqbit", resumeFormat: "rqbit-v1", version: "9.1.0" }),
      status: async () => ({ jobs: [], pid: null }),
      setLimits: async () => undefined,
      add: async () => {
        engineAddCalls += 1;
        return { infoHash: "a".repeat(40) };
      },
      select: async () => undefined,
      seed: async () => {
        engineSeedCalls += 1;
      },
      remove: async () => undefined,
      onEvent: () => () => undefined,
      onState: () => () => undefined,
      shutdown: async () => undefined,
    };

    const pluginKey = makeKey("Offline Lock Test");
    const providerDir = new URL("../../plugins/provider-deepseek/", import.meta.url);
    const pluginSpec = JSON.parse(fs.readFileSync(new URL("plugin.json", providerDir), "utf8")) as {
      manifest: Record<string, unknown>;
    };
    const providerJson = fs.readFileSync(new URL("provider.json", providerDir), "utf8");
    const pkgBytes = buildPluginPackage({
      manifest: { ...pluginSpec.manifest, host: { min: "0.0.0" } },
      files: { "provider.json": providerJson },
      privateKeyPem: pluginKey.privateKeyPem,
    });
    const pkgDir = fs.mkdtempSync(path.join(os.tmpdir(), "manga-offline-plugin-"));
    tempDirs.push(pkgDir);
    const pkgFile = path.join(pkgDir, "provider-deepseek.manga-plugin");
    fs.writeFileSync(pkgFile, pkgBytes);

    const lock = new OfflinePrivacyLock({ enabled: true });
    const started = await startApp({
      options: {
        offlineLock: lock,
        plugins: { firstPartyKeys: [{ publicKey: pluginKey.publicKey, label: pluginKey.label }] },
        providers: {
          testOrigin: server.url,
          lookup: async () => {
            dnsCalls += 1;
            return ["93.184.216.34"];
          },
        },
        acquisitionSources: {
          lookup: async () => {
            dnsCalls += 1;
            return ["93.184.216.34"];
          },
        },
        acquisition: { engine: fakeEngine },
      },
    });
    const { app, actor, grant, profileRoot } = started;
    apps.push(app);
    await app.plugins.install({ path: pkgFile }, ["network"], true);

    // Stash secrets and create text + embedding connections pointing at the local counting server.
    app.secrets.set("sec-text", "sk-test-text");
    app.secrets.set("sec-embed", "sk-test-embed");
    const textConn = await app.call(actor, {
      commandId: "connections.upsert",
      idempotencyKey: "conn-text",
      input: {
        label: "Text Model",
        protocol: "openai-chat-completions",
        baseUrl: `${server.url}/v1`,
        modelId: "gpt-test",
        purpose: "text",
        credentialHandle: "sec-text",
      },
    }, grant.handle);
    expect(textConn.status).toBe("ok");
    const textId = String((textConn.value as { id: string }).id);

    const embedConn = await app.call(actor, {
      commandId: "connections.upsert",
      idempotencyKey: "conn-embed",
      input: {
        label: "Embed Model",
        protocol: "openai-chat-completions",
        baseUrl: `${server.url}/v1`,
        modelId: "embed-test",
        purpose: "embedding",
        credentialHandle: "sec-embed",
      },
    }, grant.handle);
    expect(embedConn.status).toBe("ok");
    const embedId = String((embedConn.value as { id: string }).id);

    // 1. Model connection probe & test (text + embedding) are blocked with 0 HTTP requests.
    const probeRes = await app.call(actor, {
      commandId: "connections.probe",
      idempotencyKey: "probe-1",
      input: { connectionId: textId },
    }, grant.handle);
    expect(probeRes.status).toBe("error");
    expect(probeRes.error?.code).toBe("FORBIDDEN");

    const testEmbedRes = await app.call(actor, {
      commandId: "connections.test",
      idempotencyKey: "test-embed-1",
      input: { connectionId: embedId, capability: "embedding" },
    }, grant.handle);
    expect(testEmbedRes.status).toBe("error");
    expect(testEmbedRes.error?.code).toBe("FORBIDDEN");

    // 2. llmPort, embeddingPort, and direct embedTexts with offline-guarded fetch are blocked.
    await expect(
      llmPort(app).complete({ id: textId, model: "gpt-test", timeoutMs: 5_000 }, { system: "s", user: "u", signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", details: { reason: "offline-privacy-lock" } });

    await expect(
      embeddingPort(app).embed({ id: embedId, model: "embed-test", label: "Embed Model" }, { inputs: ["hello"], signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", details: { reason: "offline-privacy-lock" } });

    await expect(
      embedTexts(`${server.url}/v1`, "sk-test", {
        model: "embed-test",
        inputs: ["hello"],
        signal: new AbortController().signal,
        timeoutMs: 5_000,
        fetchImpl: createOfflineGuardedFetch((url, init) => fetch(url, init as RequestInit), lock),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", details: { reason: "offline-privacy-lock" } });

    // 3. Provider discovery and balance query are blocked BEFORE DNS lookup or fetch.
    const providerRef = "manga.provider-deepseek/deepseek";
    const provSecret = app.stashSecret("sk-deepseek-test");
    const discoverRes = await app.call(actor, {
      commandId: "providers.discover",
      idempotencyKey: "prov-disc-1",
      input: { providerRef, credentialHandle: provSecret },
    }, grant.handle);
    expect(discoverRes.status).toBe("error");
    expect(discoverRes.error?.code).toBe("FORBIDDEN");

    // Seed a provider account offline (verified: false) with fetch service and confirm providers.balance & webpage.fetch are blocked BEFORE DNS.
    const addAcct = await app.call(actor, {
      commandId: "providers.add",
      idempotencyKey: "prov-add-1",
      input: { providerRef, credentialHandle: provSecret, models: ["deepseek-flash"], services: ["fetch"], verified: false },
    }, grant.handle);
    expect(addAcct.status).toBe("ok");
    const accountId = String((addAcct.value as { accountId: string }).accountId);

    const balanceRes = await app.call(actor, {
      commandId: "providers.balance",
      idempotencyKey: "prov-bal-1",
      input: { accountId },
    }, grant.handle);
    expect(balanceRes.status).toBe("error");
    expect(balanceRes.error?.code).toBe("FORBIDDEN");

    // 3b. fetchWithDeepSeek and webpage.fetch (auto & deepseek backends) are blocked BEFORE DNS lookup (0 DNS queries).
    await expect(
      fetchWithDeepSeek(app, {
        url: "https://example.com/article",
        lookup: async () => {
          dnsCalls += 1;
          return ["93.184.216.34"];
        },
      }, new AbortController().signal),
    ).rejects.toMatchObject({ code: "FORBIDDEN", details: { reason: "offline-privacy-lock" } });

    const webFetchAutoRes = await app.call(actor, {
      commandId: "webpage.fetch",
      idempotencyKey: "webfetch-auto-1",
      input: { url: "https://example.com/article", backend: "auto" },
    }, grant.handle);
    expect(webFetchAutoRes.status).toBe("error");
    expect(webFetchAutoRes.error?.code).toBe("FORBIDDEN");

    const webFetchDeepSeekRes = await app.call(actor, {
      commandId: "webpage.fetch",
      idempotencyKey: "webfetch-ds-1",
      input: { url: "https://example.com/article", backend: "deepseek" },
    }, grant.handle);
    expect(webFetchDeepSeekRes.status).toBe("error");
    expect(webFetchDeepSeekRes.error?.code).toBe("FORBIDDEN");

    // 3c. AcquisitionSourceRegistry.checkAddress is blocked BEFORE DNS lookup (0 DNS queries).
    await expect(
      app.acquisitionSources.checkAddress(["share.dmhy.org"], "https://share.dmhy.org/topics/rss/rss.xml"),
    ).rejects.toMatchObject({ code: "FORBIDDEN", details: { reason: "offline-privacy-lock" } });

    // 4. Built-in BitTorrent acquisition service & RqbitTransferEngine are blocked with 0 spawns / 0 engine adds.
    const dlDir = path.join(profileRoot, "dl-root");
    fs.mkdirSync(dlDir, { recursive: true });
    libraryRoot(app, dlDir, "video");
    const pathId = (app.store.sqlite.prepare("SELECT id FROM library_paths WHERE path = ?").get(path.resolve(dlDir)) as { id: string }).id;

    const acqRes = await app.call(actor, {
      commandId: "acquisition.add",
      idempotencyKey: "acq-add-1",
      input: {
        magnet: `magnet:?xt=urn:btih:${"b".repeat(40)}&dn=test`,
        pathId,
      },
    }, grant.handle);
    expect(acqRes.status).toBe("error");
    expect(acqRes.error?.code).toBe("FORBIDDEN");

    const staging = fs.mkdtempSync(path.join(os.tmpdir(), "manga-rqbit-offline-"));
    tempDirs.push(staging);
    const rqbit = new RqbitTransferEngine({ executablePath: null, stagingRoot: staging, offlineLock: lock });
    await expect(
      rqbit.add({ jobId: "j1", magnet: `magnet:?xt=urn:btih:${"c".repeat(40)}`, dir: staging, stateDir: staging }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", details: { reason: "offline-privacy-lock" } });
    await expect(
      rqbit.seed({ jobId: "j2", torrentPath: path.join(staging, "missing.torrent"), dir: staging, stateDir: staging, ratio: 1 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", details: { reason: "offline-privacy-lock" } });

    // 5. Desktop main process shares a single OfflinePrivacyLock between createNetFetch and MangaProductApp.
    const mainSource = fs.readFileSync(new URL("../../apps/desktop/src/main/index.ts", import.meta.url), "utf8");
    expect(mainSource).toContain("const offlineLock = new OfflinePrivacyLock();");
    expect(mainSource).toContain("netFetch: createNetFetch(net, { offlineLock })");

    // Verify ZERO outbound requests, ZERO bytes, ZERO DNS lookups, ZERO BitTorrent engine invocations.
    expect(server.stats.requests).toBe(0);
    expect(server.stats.bytesReceived).toBe(0);
    expect(dnsCalls).toBe(0);
    expect(engineAddCalls).toBe(0);
    expect(engineSeedCalls).toBe(0);
  });
});
