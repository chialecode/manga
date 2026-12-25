import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OcrResult } from "@manga/contracts";
import { call, deepseekApp } from "../helpers/provider-fixture.ts";
import { tmpDir } from "../helpers/plugin-fixtures.ts";

vi.mock("../../packages/app-core/src/net/address.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../packages/app-core/src/net/address.ts")>(),
  defaultLookup: async (host: string) => host === "example.org" ? ["93.184.216.34"] : ["127.0.0.1"],
}));

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) {
    try { await closers.pop()!(); } catch { /* ignore */ }
  }
});

// Minimal 1x1 PNG bytes for OCR fixture uploads.
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex",
);

async function startLocalHtmlServer(html: string): Promise<{ url: string; close: () => Promise<void>; hits: () => number }> {
  let count = 0;
  const server = http.createServer((_req, res) => {
    count += 1;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/article`,
    hits: () => count,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("upgraded web.search, deepseek-fetch@1 (webpage.fetch), and ocr.recognize", () => {
  it("supports count up to 50 and needContent in web.search, preserving siteIcon and content", async () => {
    const rig = await deepseekApp({ add: { models: [], services: ["search"] } });
    closers.push(rig.close);

    const res = await call(rig.ctx, "web.search", { query: "深度检索测试", count: 25, needContent: true });
    expect(res.status, JSON.stringify(res)).toBe("ok");
    const req = rig.server.requests.find((r) => r.path === "/v1/tools/search")!;
    expect(req.body).toMatchObject({ query: "深度检索测试", count: 25, need_content: true });
    const value = res.value as { results: Array<{ siteIcon?: string; content?: string; title: string }> };
    expect(value.results.length).toBeGreaterThan(0);
    expect(value.results[0]!.siteIcon).toBe("https://example.org/favicon.ico");
    expect(value.results[0]!.content).toContain("完整的抓取正文内容");
  });

  it("routes webpage.fetch across deepseek, auto (with fallback to local Readability), and local backends while enforcing provider gate", async () => {
    const localPage = await startLocalHtmlServer(
      "<!doctype html><html><head><title>本地回退页</title></head><body><article><h1>本地文章</h1><p>这是本地 Readability 抓取的正文内容，用于验证回退链路。</p></article></body></html>",
    );
    closers.push(localPage.close);

    // 1. Explicit deepseek backend + auto backend when DeepSeek fetch succeeds.
    const rig = await deepseekApp({
      add: { models: ["deepseek-flash"], services: ["fetch"] },
      app: { network: { allowPrivate: () => true } },
    });
    closers.push(rig.close);

    const dsFetched = await call(rig.ctx, "webpage.fetch", { url: "https://example.org/guide", backend: "deepseek" });
    expect(dsFetched.status, JSON.stringify(dsFetched)).toBe("ok");
    expect(dsFetched.value).toMatchObject({
      source: "deepseek_fetch",
      site: "example.org",
      siteIcon: "https://example.org/favicon.ico",
    });
    expect(rig.server.count("/v1/tools/fetch")).toBe(1);
    const uses = rig.ctx.app.store.sqlite
      .prepare("SELECT service, task, status FROM service_usage WHERE service = 'fetch'")
      .all();
    expect(uses).toEqual([{ service: "fetch", task: "research", status: "ok" }]);

    // 2. Explicit local backend bypasses DeepSeek fetch completely.
    const localOnly = await call(rig.ctx, "webpage.fetch", { url: localPage.url, backend: "local" });
    expect(localOnly.status, JSON.stringify(localOnly)).toBe("ok");
    expect((localOnly.value as { source: string }).source).toBe("local");
    expect(localPage.hits()).toBe(1);
    expect(rig.server.count("/v1/tools/fetch")).toBe(1);

    // 3. Auto backend falls back cleanly to local Readability when DeepSeek fetch fails (HTTP 503).
    const fallbackRig = await deepseekApp({
      add: { models: ["deepseek-flash"], services: ["fetch"] },
      mock: { fail: [{ path: "/v1/tools/fetch", status: 503, times: 5 }] },
      app: { network: { allowPrivate: () => true } },
    });
    closers.push(fallbackRig.close);
    const autoFallback = await call(fallbackRig.ctx, "webpage.fetch", { url: localPage.url, backend: "auto" });
    expect(autoFallback.status, JSON.stringify(autoFallback)).toBe("ok");
    expect((autoFallback.value as { source: string }).source).toBe("local");
    expect(localPage.hits()).toBe(2);

    // 4. When provider plugin is disabled: backend:"deepseek" refuses with ZERO requests, backend:"auto" skips provider with ZERO requests and uses local!
    await call(rig.ctx, "plugin.disable", { pluginId: "demo.provider" });
    const countBefore = rig.server.count("/v1/tools/fetch");
    const blockedDs = await call(rig.ctx, "webpage.fetch", { url: "https://example.org/blocked", backend: "deepseek" });
    expect(blockedDs.status).toBe("error");
    expect(blockedDs.error?.code).toBe("PROVIDER_UNAVAILABLE");
    expect(rig.server.count("/v1/tools/fetch")).toBe(countBefore);

    const autoDisabled = await call(rig.ctx, "webpage.fetch", { url: localPage.url, backend: "auto" });
    expect(autoDisabled.status, JSON.stringify(autoDisabled)).toBe("ok");
    expect((autoDisabled.value as { source: string }).source).toBe("local");
    expect(rig.server.count("/v1/tools/fetch")).toBe(countBefore);
  });

  it("blocks credentialed and private/local URLs from reaching DeepSeek /v1/tools/fetch (SSRF & secret leak protection)", async () => {
    const rig = await deepseekApp({
      add: { models: ["deepseek-flash"], services: ["fetch"] },
      app: { network: {} },
    });
    closers.push(rig.close);

    // Credentialed URL must fail immediately in BOTH deepseek and auto modes with 0 cloud requests.
    const credentialedUrl = `https://${["demo", "token"].join(":")}@example.com/page`;
    for (const backend of ["deepseek", "auto"] as const) {
      const cred = await call(rig.ctx, "webpage.fetch", { url: credentialedUrl, backend });
      expect(cred.status).toBe("error");
      expect(cred.error?.code).toBe("VALIDATION_ERROR");
    }
    expect(rig.server.count("/v1/tools/fetch")).toBe(0);

    // Private IP & intranet/local hostnames must fail in deepseek mode AND skip cloud fetch in auto mode with 0 cloud requests.
    for (const url of ["http://127.0.0.1:8080/internal", "http://intranet.local/doc", "http://localhost:9000/secret"]) {
      const dsBlocked = await call(rig.ctx, "webpage.fetch", { url, backend: "deepseek" });
      expect(dsBlocked.status).toBe("error");
      expect(dsBlocked.error?.code).toBe("PATH_ESCAPE");

      const autoBlocked = await call(rig.ctx, "webpage.fetch", { url, backend: "auto" });
      expect(autoBlocked.status).toBe("error");
      expect(autoBlocked.error?.code).toBe("PATH_ESCAPE");
    }
    expect(rig.server.count("/v1/tools/fetch")).toBe(0);
  });

  it("runs ocr.recognize for text_recognition and rich_layout_recognition, enforces 64 MiB cap before reading, and blocks when plugin is disabled", async () => {
    const rig = await deepseekApp({
      add: { models: ["deepseek-flash"], services: ["ocr"] },
      mock: { ocrText: (_bytes, purpose) => `识别结果(${purpose})` },
    });
    closers.push(rig.close);

    const dir = tmpDir();
    closers.push(async () => { fs.rmSync(dir, { recursive: true, force: true }); });
    const imgPath = path.join(dir, "scan.png");
    fs.writeFileSync(imgPath, TINY_PNG);
    const handle1 = rig.ctx.app.registerPath("file", imgPath);

    const plain = await call(rig.ctx, "ocr.recognize", { pathHandle: handle1, purpose: "text_recognition" });
    expect(plain.status, JSON.stringify(plain)).toBe("ok");
    const plainVal = plain.value as OcrResult;
    expect(plainVal.purpose).toBe("text_recognition");
    expect(plainVal.pages).toEqual([{ page: 1, text: "识别结果(text_recognition)" }]);
    expect(plainVal.text).toBe("识别结果(text_recognition)");
    expect(plainVal.usage).toEqual({ pages: 1, inputTokens: 110, outputTokens: 12 });

    const handle2 = rig.ctx.app.registerPath("file", imgPath);
    const rich = await call(rig.ctx, "ocr.recognize", { pathHandle: handle2, purpose: "rich_layout_recognition" });
    expect(rich.status, JSON.stringify(rich)).toBe("ok");
    expect((rich.value as OcrResult).text).toBe("识别结果(rich_layout_recognition)");

    const uses = rig.ctx.app.store.sqlite
      .prepare("SELECT service, unit, quantity, status FROM service_usage WHERE service = 'ocr'")
      .all();
    expect(uses).toEqual([
      { service: "ocr", unit: "page", quantity: 1, status: "ok" },
      { service: "ocr", unit: "page", quantity: 1, status: "ok" },
    ]);

    // Oversized (>64 MiB) file is rejected via fs.statSync BEFORE reading into RAM, with 0 OCR requests.
    const bigPath = path.join(dir, "huge.pdf");
    fs.writeFileSync(bigPath, Buffer.alloc(0));
    fs.truncateSync(bigPath, 64 * 1024 * 1024 + 1);
    const bigHandle = rig.ctx.app.registerPath("file", bigPath);
    const ocrCountBeforeBig = rig.server.count("/v1/tools/ocr");
    const tooBig = await call(rig.ctx, "ocr.recognize", { pathHandle: bigHandle, purpose: "text_recognition" });
    expect(tooBig.status).toBe("error");
    expect(tooBig.error?.code).toBe("VALIDATION_ERROR");
    expect(rig.server.count("/v1/tools/ocr")).toBe(ocrCountBeforeBig);

    // Plugin disabled -> refuses with PROVIDER_UNAVAILABLE BEFORE touching disk (even on a missing path) and makes ZERO requests to /v1/tools/ocr.
    await call(rig.ctx, "plugin.disable", { pluginId: "demo.provider" });
    const ocrBefore = rig.server.count("/v1/tools/ocr");
    const missingHandle = rig.ctx.app.registerPath("file", path.join(dir, "does-not-exist.png"));
    const blocked = await call(rig.ctx, "ocr.recognize", { pathHandle: missingHandle, purpose: "text_recognition" });
    expect(blocked.status).toBe("error");
    expect(blocked.error?.code).toBe("PROVIDER_UNAVAILABLE");
    expect(rig.server.count("/v1/tools/ocr")).toBe(ocrBefore);
  });
});
