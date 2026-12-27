import { folderNames } from "../../apps/desktop/src/renderer/pages/downloads/folder-names.ts";
import bencode from "bencode";
import { FakeEngine } from "../helpers/fake-engine.ts";
import { until } from "../helpers/acquisition-rig.ts";
import { parseTorrentBytes } from "../../packages/app-core/src/acquisition/rqbit/bencode.ts";
import { INITIAL_LOCAL_FACETS, type SubscriptionRule } from "@manga/contracts";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildWorkSearchCandidates,
  extractFacets,
  normalizeSearchText,
} from "@manga/app-core";
import { parseAcquisitionSourceFile, sourceRef, type AcquisitionSearchResult, type AcquisitionSourceFile } from "@manga/contracts";
import { buildPluginPackage } from "../../packages/app-core/src/plugins/package.ts";
import { parseRssTorrentResponse } from "../../packages/app-core/src/acquisition/sources/rss-torrent.ts";
import { startApp, tempProfile } from "../helpers/app.ts";
import { makeKey, tmpDir } from "../helpers/plugin-fixtures.ts";

/**
 * DMHY declarative acquisition source (ACQ-04, A-161): HTML table parsing, RSS adapter,
 * loopback server pagination & dynamic team_id filtering, host allowlist / TUN Fake-IP / redirect security,
 * Cloudflare challenge handling (no bypass), and Chinese fansub smart facet extraction.
 */

const DMHY_PLUGIN = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "../../plugins/source-dmhy/plugin.json"), "utf8"),
) as { manifest: Record<string, unknown> };
const DMHY_SOURCE_RAW = fs.readFileSync(path.join(import.meta.dirname, "../../plugins/source-dmhy/source.json"), "utf8");
const DMHY_SOURCE = JSON.parse(DMHY_SOURCE_RAW) as AcquisitionSourceFile;

const HASH_1 = "1111111111111111111111111111111111111111";
const HASH_2 = "2222222222222222222222222222222222222222";
const HASH_3 = "3333333333333333333333333333333333333333";
const HASH_4 = "4444444444444444444444444444444444444444";

const publisher = makeKey("DMHY测试发布者");

type App = Awaited<ReturnType<typeof startApp>>;
type Call = Awaited<ReturnType<App["app"]["call"]>>;
const apps: App[] = [];
const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (apps.length) {
    try { apps.pop()!.app.close(); } catch { /* closed */ }
  }
  while (closers.length) await closers.pop()!();
});

const DMHY_PAGE_1_HTML = `<!doctype html>
<html>
<head><title>学生会也有洞 - 動漫花園資源網</title></head>
<body>
  <div class="nav_title"><a href="/topics/list/page/2?keyword=%E5%AD%A6%E7%94%9F%E4%BC%9A%E4%B9%9F%E6%9C%89%E6%B4%9E">下一頁</a></div>
  <table id="topic_list">
    <tbody>
      <tr>
        <td><span style="display:none;">2026/12/12 18:30</span>今天 18:30</td>
        <td><a href="/topics/list/sort_id/2"><font color="red">動畫</font></a></td>
        <td class="title">
          <span class="tag"><a href="/topics/list/team_id/641">桜都字幕组</a></span>
          <a href="/topics/view/680001_demo.html" target="_blank">[桜都字幕组] 学生会也有洞 / Seitokai ni mo Ana wa Aru! [01][1080p][简繁日内封][HEVC 10bit][MKV]</a>
        </td>
        <td><a class="download-arrow arrow-magnet" href="magnet:?xt=urn:btih:${HASH_1}&amp;dn=ep01"></a></td>
        <td>512.5MB</td>
        <td><span class="btl_1">128</span></td>
        <td><span class="bts_1">24</span></td>
        <td><span class="btc_1">1542</span></td>
        <td><a href="/topics/list/user_id/101">sakurato</a></td>
      </tr>
      <tr>
        <td><span style="display:none;">2026/12/11 22:15</span>昨天 22:15</td>
        <td><a href="/topics/list/sort_id/31"><font color="red">季度全集</font></a></td>
        <td class="title">
          <span class="tag"><a href="/topics/list/team_id/303">LoliHouse</a></span>
          <a href="/topics/view/680002_batch.html" target="_blank">[LoliHouse] 學生會也有洞 [01-12 合集][BDRip 2160P HEVC-10bit][简繁外挂][MKV]</a>
        </td>
        <td><a class="download-arrow arrow-magnet" href="magnet:?xt=urn:btih:${HASH_2}&amp;dn=batch"></a></td>
        <td>14.2GB</td>
        <td><span class="btl_1">64</span></td>
        <td><span class="bts_1">8</span></td>
        <td><span class="btc_1">420</span></td>
        <td><a href="/topics/list/user_id/102">lolihouse</a></td>
      </tr>
      <tr>
        <td><span style="display:none;">2026/12/10 09:00</span>12/10</td>
        <td><a href="/topics/list/sort_id/2"><font color="red">動畫</font></a></td>
        <td class="title">
          <a href="/topics/view/680003_raw.html" target="_blank">[Ohys-Raws] Seitokai ni mo Ana wa Aru! - 02 (AT-X 1280x720 x264 MP4) RAW</a>
        </td>
        <td><a class="download-arrow arrow-magnet" href="magnet:?xt=urn:btih:${HASH_3}&amp;dn=raw"></a></td>
        <td>280MB</td>
        <td><span class="btl_1">0</span></td>
        <td><span class="bts_1">-</span></td>
        <td><span class="btc_1">19</span></td>
        <td><a href="/topics/list/user_id/103">ohys</a></td>
      </tr>
    </tbody>
  </table>
</body>
</html>`;

const DMHY_PAGE_2_HTML = `<!doctype html>
<html>
<body>
  <div class="nav_title"><a href="/topics/list/page/1?keyword=%E5%AD%A6%E7%94%9F%E4%BC%9A%E4%B9%9F%E6%9C%89%E6%B4%9E">上一頁</a></div>
  <table id="topic_list">
    <tbody>
      <tr>
        <td><span style="display:none;">2026/12/09 20:00</span>12/09</td>
        <td><a href="/topics/list/sort_id/2">動畫</a></td>
        <td class="title">
          <span class="tag"><a href="/topics/list/team_id/641">桜都字幕组</a></span>
          <a href="/topics/view/680004_ep02.html">[桜都字幕组] 学生会也有洞 [02][1080p][简体内嵌][WebRip][MP4]</a>
        </td>
        <td><a class="download-arrow arrow-magnet" href="magnet:?xt=urn:btih:${HASH_4}&amp;dn=ep02"></a></td>
        <td>450MB</td>
        <td><span class="btl_1">95</span></td>
        <td><span class="bts_1">12</span></td>
        <td><span class="btc_1">810</span></td>
        <td><a href="/topics/list/user_id/101">sakurato</a></td>
      </tr>
    </tbody>
  </table>
</body>
</html>`;

async function startFakeDmhyServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  closers.push(close);
  return { origin: `http://127.0.0.1:${address.port}`, close };
}

let seq = 0;
async function call(ctx: App, commandId: string, input: Record<string, unknown>): Promise<Call> {
  seq += 1;
  return ctx.app.call(ctx.actor, { commandId, idempotencyKey: `dmhy-${seq}`, input }, ctx.grant.handle);
}

async function bootWithDmhy(options: { testOrigin?: string; lookup?: (host: string) => Promise<string[]>; minIntervalMs?: number } = {}, engine?: FakeEngine) {
  const config = {
    profileRoot: tempProfile(),
    options: {
      appVersion: "0.1.4",
      ...(engine ? { acquisition: { engine, network: { dht: false } } } : {}),
      plugins: { firstPartyKeys: [{ publicKey: publisher.publicKey, label: publisher.label }] },
      acquisitionSources: { minIntervalMs: 0, ...options },
    },
  };
  async function reopen() {
    const ctx = await startApp(config);
    apps.push(ctx);
    return ctx;
  }
  const ctx = await reopen();
  const pkg = buildPluginPackage({
    manifest: DMHY_PLUGIN.manifest,
    files: { "source.json": DMHY_SOURCE_RAW },
    privateKeyPem: publisher.privateKeyPem,
  });
  const file = path.join(tmpDir(), "dmhy.manga-plugin");
  fs.writeFileSync(file, pkg);
  const installed = await call(ctx, "plugin.install", { pathHandle: ctx.app.registerPath("file", file), grant: ["network"] });
  expect(installed.status).toBe("ok");
  return { ctx, reopen, ref: sourceRef("manga.source-dmhy", "dmhy") };
}

describe("DMHY declarative source search, pagination, caching & challenge handling", () => {
  it("parses DMHY HTML list rows, pagination, dynamic team_id, facets, and caches repeated queries", async () => {
    expect(parseAcquisitionSourceFile(new TextEncoder().encode(DMHY_SOURCE_RAW)).ok).toBe(true);
    const candidates = buildWorkSearchCandidates({
      title: "学生会也有洞",
      titleOriginal: "生徒会にも穴はある！",
      suggestedQuery: "学生会也有洞",
      aliases: ["学生会也有洞", "生穴"],
    });
    expect(candidates).toEqual(["学生会也有洞", "學生會也有洞", "生徒会にも穴はある！", "生穴"]);
    expect(normalizeSearchText("【桜都字幕組】學生會也有洞")).toContain("学生会也有洞");

    const f = extractFacets({ title: "[ANi] 葬送的芙莉蓮 - 05 [1080P][Baha][WEB-DL][AAC AVC][CHT][MP4]" });
    expect(f).toMatchObject({
      fansub: "ANi",
      resolution: "1080P",
      container: "MP4",
      isBatch: false,
      episode: 5,
    });
    expect(f.normalizedTitle).toContain("葬送的芙莉莲");
    expect(f.normalizedTitleTrad).toContain("葬送的芙莉蓮");
    expect(f.subtitles).toContain("cht");
    expect(f.tags).toEqual(expect.arrayContaining(["AVC", "WebRip"]));

    expect(folderNames("[SweetSub] Seihantai na Kimi to Boku - 01 [WebRip 1080p HEVC-10bit AAC CHS&CHT]")).toContain("[SweetSub] Seihantai na Kimi to Boku [WebRip 1080p HEVC-10bit AAC CHS&CHT]");
    expect(folderNames("[Nekomoe kissaten][Seitokai ni mo Ana wa Aru!][1080p][JPSC]")).toContain("[Seitokai ni mo Ana wa Aru!][1080p][JPSC]");
    const requestedUrls: string[] = [];
    const server = await startFakeDmhyServer((req, res) => {
      requestedUrls.push(req.url ?? "");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if ((req.url ?? "").includes("/topics/list/page/2")) res.end(DMHY_PAGE_2_HTML);
      else res.end(DMHY_PAGE_1_HTML);
    });

    const { ctx, ref } = await bootWithDmhy({ testOrigin: server.origin });
    const listed = await call(ctx, "acquisition.sources", {});
    expect(listed.status).toBe("ok");
    const sources = (listed.value as { sources: Array<{ ref: string; name: string; allowCustomBaseUrl: boolean }> }).sources;
    expect(sources).toEqual([expect.objectContaining({ ref, name: "动漫花园（DMHY）", allowCustomBaseUrl: true })]);

    const page1 = await call(ctx, "acquisition.search", {
      sourceRef: ref,
      query: "学生会也有洞",
      category: "2",
      order: "date-desc",
      page: 1,
    });
    expect(page1.status).toBe("ok");
    const r1 = page1.value as AcquisitionSearchResult;
    expect(r1.cached).toBe(false);
    expect(r1.hasNextPage).toBe(true);
    expect(r1.browseUrl).toBe("https://share.dmhy.org/topics/list?keyword=%E5%AD%A6%E7%94%9F%E4%BC%9A%E4%B9%9F%E6%9C%89%E6%B4%9E&sort_id=2&order=date-desc");
    expect(r1.items).toHaveLength(3);

    const ep1 = r1.items[0]!;
    expect(ep1.infoHash).toBe(HASH_1);
    expect(ep1.categoryId).toBe("2");
    expect(ep1.categoryLabel).toBe("動畫");
    expect(ep1.teamId).toBe("641");
    expect(ep1.teamName).toBe("桜都字幕组");
    expect(ep1.sizeText).toBe("512.5MB");
    expect(ep1.sizeBytes).toBe(Math.round(512.5 * 1024 ** 2));
    expect(ep1.seeders).toBe(128);
    expect(ep1.leechers).toBe(24);
    expect(ep1.completed).toBe(1542);
    expect(ep1.uploader).toBe("sakurato");
    expect(ep1.publishedAt).toBe("2026-12-12T10:30:00.000Z");
    expect(ep1.facets).toMatchObject({
      fansub: "桜都字幕组",
      resolution: "1080P",
      container: "MKV",
      isBatch: false,
      episode: 1,
    });
    expect(ep1.facets.subtitles).toEqual(expect.arrayContaining(["bilingual", "chs", "cht", "softsub"]));
    expect(ep1.facets.tags).toEqual(expect.arrayContaining(["HEVC", "10bit"]));

    const batch = r1.items[1]!;
    expect(batch.categoryId).toBe("31");
    expect(batch.facets).toMatchObject({
      fansub: "LoliHouse",
      resolution: "2160P",
      container: "MKV",
      isBatch: true,
      episode: null,
    });
    expect(batch.facets.tags).toEqual(expect.arrayContaining(["BDRip", "HEVC", "10bit"]));
    expect(batch.facets.normalizedTitle).toContain("学生会也有洞");

    const raw = r1.items[2]!;
    expect(raw.teamId).toBeNull();
    expect(raw.seeders).toBe(0);
    expect(raw.leechers).toBeNull();
    expect(raw.facets).toMatchObject({
      fansub: "Ohys-Raws",
      resolution: "720P",
      container: "MP4",
      isBatch: false,
      episode: 2,
    });
    expect(raw.facets.subtitles).toEqual(["raw"]);

    // Repeated identical query hits short-lived cache; bypassCache forces a fresh fetch.
    const cached = await call(ctx, "acquisition.search", {
      sourceRef: ref,
      query: "学生会也有洞",
      category: "2",
      order: "date-desc",
      page: 1,
    });
    expect((cached.value as AcquisitionSearchResult).cached).toBe(true);
    expect(requestedUrls).toHaveLength(1);

    const refreshed = await call(ctx, "acquisition.search", {
      sourceRef: ref,
      query: "学生会也有洞",
      category: "2",
      order: "date-desc",
      page: 1,
      bypassCache: true,
    });
    expect((refreshed.value as AcquisitionSearchResult).cached).toBe(false);
    expect(requestedUrls).toHaveLength(2);

    // Page 2 + dynamic team_id server-side filter.
    const page2 = await call(ctx, "acquisition.search", {
      sourceRef: ref,
      query: "学生会也有洞",
      category: "2",
      order: "date-desc",
      teamId: "641",
      page: 2,
    });
    expect(page2.status).toBe("ok");
    const r2 = page2.value as AcquisitionSearchResult;
    expect(r2.page).toBe(2);
    expect(r2.hasNextPage).toBe(false);
    expect(r2.items).toHaveLength(1);
    expect(r2.items[0]!.infoHash).toBe(HASH_4);
    expect(requestedUrls[2]).toContain("/topics/list/page/2?");
    expect(requestedUrls[2]).toContain("team_id=641");
  });

  it("classifies Cloudflare/Turnstile challenge and HTTP 429 cleanly with browseUrl and never bypasses", async () => {
    let mode: "challenge" | "429" | "broken" | "empty" = "challenge";
    let hits = 0;
    const server = await startFakeDmhyServer((_req, res) => {
      hits += 1;
      if (mode === "challenge") {
        res.writeHead(403, { "content-type": "text/html", "cf-mitigated": "challenge" });
        res.end("<html><title>Just a moment...</title><script src='https://challenges.cloudflare.com/turnstile/v0/api.js'></script></html>");
      } else if (mode === "429") {
        res.writeHead(429, { "content-type": "text/plain" });
        res.end("Too Many Requests");
      } else {
        res.writeHead(200, { "content-type": "text/html" });
        const page = mode === "empty" ? "沒有找到您所搜尋的相關資源" : "<script>no results</script>under maintenance";
        res.end("<html><body>" + "x".repeat(5000) + page + "</body></html>");
      }
    });

    const { ctx, ref } = await bootWithDmhy({ testOrigin: server.origin });
    const challenge = await call(ctx, "acquisition.search", { sourceRef: ref, query: "test", page: 1 });
    expect(challenge.status).toBe("error");
    expect(hits).toBe(1);
    expect(challenge.error?.details).toMatchObject({
      reason: "site-challenge",
      browseUrl: expect.stringContaining("https://share.dmhy.org/topics/list?keyword=test"),
    });

    mode = "429";
    const limited = await call(ctx, "acquisition.search", { sourceRef: ref, query: "test2", page: 1 });
    expect(limited.status).toBe("error");
    expect(limited.error?.code).toBe("RATE_LIMITED");
    expect(limited.error?.details).toMatchObject({ reason: "rate-limited" });

    mode = "broken";
    const broken = await call(ctx, "acquisition.search", { sourceRef: ref, query: "test3", page: 1 });
    expect(broken.status).toBe("error");
    expect(broken.error?.details).toMatchObject({ reason: "parse-failed" });
    mode = "empty";
    expect(await call(ctx, "acquisition.search", { sourceRef: ref, query: "empty", page: 1 }))
      .toMatchObject({ status: "ok", value: { items: [], hasNextPage: false } });
  });

  it("previews a rule without enqueuing, filters by publication time and persists selective subscription downloads", async () => {
    const bytes = Buffer.from(bencode.encode({ info: {
      name: "series", "piece length": 16384, pieces: Buffer.alloc(20),
      files: ["episode.mkv", "episode.ass", "extra.txt"].map(name => ({ path: [name], length: 5 })),
    } }));
    const torrent = parseTorrentBytes(bytes);
    let resolutions = 0;
    const engine = Object.assign(new FakeEngine(), { resolveMetadata: async () => { resolutions++; return bytes; } });
    let searches = 0;
    const server = await startFakeDmhyServer((req, res) => {
      searches++;
      res.end(req.url?.includes("/page/2") ? DMHY_PAGE_2_HTML : DMHY_PAGE_1_HTML.replace(HASH_1, torrent.infoHash));
    });
    const { ctx, ref, reopen } = await bootWithDmhy({ testOrigin: server.origin }, engine);
    const folder = await call(ctx, "library.paths.add", { pathHandle: ctx.app.registerPath("directory", tmpDir()), mediaKind: "video", autoScan: false });
    const pathId = (folder.value as { path: { id: string } }).path.id;
    const rule: SubscriptionRule = {
      sourceRef: ref, name: "test", query: "学生会", category: "2", teamId: "641", teamName: "桜都字幕组", order: "date-desc",
      filters: { ...INITIAL_LOCAL_FACETS, resolution: "1080P" }, exclude: "合集", pathId, subdir: "追番",
      start: Date.parse("2026-12-11T00:00Z"), end: null, interval: 30, files: "media", fileInclude: "", fileExclude: "",
    };
    expect(await call(ctx, "acquisition.testRule", { rule })).toMatchObject({ status: "ok", value: { matches: [{ eligible: true }] } });
    const atEnd = { ...rule, end: Date.parse("2026-12-12T10:30Z") };
    expect(await call(ctx, "acquisition.testRule", { rule: atEnd })).toMatchObject({ status: "ok", value: { matches: [{ eligible: false }] } });
    expect(ctx.app.acquisition.list().jobs).toHaveLength(0);
    const saved = await call(ctx, "acquisition.saveRule", { rule: { ...rule, files: "custom", fileInclude: ".zip" } });
    expect(saved.status).toBe("ok");
    const { id } = saved.value as { id: string };
    const item = () => ctx.app.subscriptions.list()[0]!;
    await until(item, result => !!result.lastCheck && !result.checking, 5000);
    expect(item()).toMatchObject({ error: null, history: [{ outcome: "没有符合规则的文件" }] });
    expect(ctx.app.acquisition.list().jobs).toHaveLength(0);
    const beforeCheck = searches;
    expect((await call(ctx, "acquisition.manageRule", { id, action: "check" })).status).toBe("ok");
    await until(item, result => searches > beforeCheck && !result.checking, 5000);
    expect(resolutions).toBe(1);
    expect((await call(ctx, "acquisition.saveRule", { id, rule })).status).toBe("ok");
    await until(item, result => result.history.length === 2 && !result.checking, 5000);
    expect(item().history[0]?.outcome).toBe("已加入下载");
    expect(ctx.app.acquisition.list().jobs).toMatchObject([{ subdir: "追番", counts: { selected: 2, files: 3 } }]);
    expect(engine.log.find(entry => entry.method === "engine.add")?.params.selected).toEqual([0, 1]);
    expect((await call(ctx, "acquisition.manageRule", { id, action: "pause" })).status).toBe("ok");
    expect(item().enabled).toBe(false);
    // Stop timers so only reopening the profile can run this due check.
    ctx.app.subscriptions.stop();
    expect((await call(ctx, "acquisition.manageRule", { id, action: "resume" })).status).toBe("ok");
    expect(ctx.app.store.getMeta("acquisition.subscriptions.v1")).not.toContain("magnet:");
    ctx.app.close();
    const before = searches;
    const reopened = await reopen();
    const checked = await until(() => reopened.app.subscriptions.list()[0]!, result => searches > before && !result.checking, 5000);
    expect(checked.history).toHaveLength(2);
    expect(checked.error).toBeNull();
    expect(resolutions).toBe(2);
    expect((await call(reopened, "acquisition.manageRule", { id, action: "delete" })).status).toBe("ok");
    expect(reopened.app.subscriptions.list()).toEqual([]);
    expect(reopened.app.acquisition.list().jobs).toHaveLength(1);
  });

  it("blocks redirect hops to undeclared hosts, blocks private DNS IPs, and allows TUN Fake-IP ranges", async () => {
    const server = await startFakeDmhyServer((_req, res) => {
      res.writeHead(302, { location: "https://evil.example/steal" });
      res.end();
    });
    const { ctx, ref } = await bootWithDmhy({ testOrigin: server.origin });
    const redirected = await call(ctx, "acquisition.search", { sourceRef: ref, query: "test", page: 1 });
    expect(redirected.status).toBe("error");
    expect(redirected.error?.code).toBe("FORBIDDEN");
    expect(redirected.error?.details).toMatchObject({ reason: "source-host" });

    // Without testOrigin: verify DNS private IP blocking vs Clash/Mihomo TUN Fake-IP (198.18.x.x) allowance.
    const privateApp = await bootWithDmhy({ lookup: async () => ["127.0.0.1"] });
    await expect(privateApp.ctx.app.acquisitionSources.checkAddress(["share.dmhy.org"], "https://share.dmhy.org/topics/list")).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { reason: "private-address" },
    });

    const lanApp = await bootWithDmhy({ lookup: async () => ["192.168.1.25"] });
    await expect(lanApp.ctx.app.acquisitionSources.checkAddress(["share.dmhy.org"], "https://share.dmhy.org/topics/list")).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { reason: "private-address" },
    });

    const tunApp = await bootWithDmhy({ lookup: async () => ["198.18.0.42"] });
    await expect(tunApp.ctx.app.acquisitionSources.checkAddress(["share.dmhy.org"], "https://share.dmhy.org/topics/list")).resolves.toBeInstanceOf(URL);

    await expect(tunApp.ctx.app.acquisitionSources.checkAddress(["share.dmhy.org"], "http://share.dmhy.org/topics/list")).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { reason: "source-host" },
    });
  });

  it("parses secondary RSS feeds via rss-torrent@1 cleanly without leaking raw HTML", () => {
    const rssFile: AcquisitionSourceFile = {
      ...DMHY_SOURCE,
      adapter: "rss-torrent@1",
      html: undefined,
      rss: { itemTag: "item", magnetFrom: "enclosure", categoryIdParam: "sort_id" },
    };
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <rss version="2.0"><channel><title>DMHY</title>
        <item>
          <title>[桜都字幕组] 学生会也有洞 [03][1080p][简日内封][MKV]</title>
          <link>https://share.dmhy.org/topics/view/680010.html</link>
          <pubDate>Sat, 12 Dec 2026 10:00:00 +0800</pubDate>
          <author>sakurato</author>
          <category domain="https://share.dmhy.org/topics/list/sort_id/2">動畫</category>
          <enclosure url="magnet:?xt=urn:btih:${HASH_1}&amp;dn=ep03" type="application/x-bittorrent" length="0" />
        </item>
      </channel></rss>`;
    const parsed = parseRssTorrentResponse(xml, {
      sourceRef: "demo/rss",
      file: rssFile,
      baseUrl: "https://share.dmhy.org",
      allowHttp: false,
    });
    expect(parsed.recognizedFeed).toBe(true);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]).toMatchObject({
      infoHash: HASH_1,
      categoryId: "2",
      categoryLabel: "動畫",
      uploader: "sakurato",
      seeders: null,
      sizeBytes: null,
      facets: expect.objectContaining({ fansub: "桜都字幕组", resolution: "1080P", container: "MKV", episode: 3 }),
    });
  });
});
