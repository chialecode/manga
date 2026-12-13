import net from "node:net";
import {
  MangaError,
  normalizeCustomSourceBaseUrl,
  sourceRef,
  stripTrailingSlashes,
  type AcquisitionSearchItem,
  type AcquisitionSearchResult,
  type AcquisitionSourceDescriptor,
  type AcquisitionSourceFile,
} from "@manga/contracts";
import type { DrizzleStore } from "@manga/storage-drizzle";
import { defaultLookup, isLocalHostname, isPrivateAddress, normalizeHostname } from "../../net/address.ts";
import { OfflinePrivacyLock } from "../../net/offline-lock.ts";
import type { PluginService } from "../../plugins/service.ts";
import { extractFacets } from "./facets.ts";
import { parseHtmlTableResponse } from "./html-table.ts";
import { parseRssTorrentResponse } from "./rss-torrent.ts";
import {
  cleanText,
  detectSiteChallenge,
  parseCountInt,
  parseSizeToBytes,
  resolveSafeUrl,
  sanitizeMagnetUri,
} from "./transforms.ts";

const CONFIG_META_KEY = "acquisition.source.configs";
const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 32;
const DEFAULT_MIN_INTERVAL_MS = 350;
const MAX_CONCURRENT_PER_SOURCE = 2;

export type AcquisitionSourceQuery = {
  query: string;
  category?: string;
  order?: string;
  teamId?: string;
  page: number;
  bypassCache?: boolean;
};

/**
 * Uniform host-side source contract consumed by the downloads UI and commands.
 * Declarative plugins (`manga-acquisition-source-v1`) implement this today; a future executable
 * source adapter can implement the exact same interface with zero UI or command changes.
 */
export interface AcquisitionSource {
  readonly ref: string;
  describe(): AcquisitionSourceDescriptor;
  search(input: AcquisitionSourceQuery, signal?: AbortSignal): Promise<AcquisitionSearchResult>;
  resolve?(itemId: string, signal?: AbortSignal): Promise<{ magnet?: string; detailUrl?: string }>;
}

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal; redirect?: "follow" | "manual" | "error" }) => Promise<Response>;

export type AcquisitionSourceRegistryOptions = {
  store: DrizzleStore;
  plugins: PluginService;
  /** Returns whether the `plugins` module is currently enabled; when false, declarative plugin sources are hidden and refused. */
  pluginsEnabled?: () => boolean;
  netFetch?: FetchLike;
  userAgent?: string;
  /** Tests only: route declarative source requests to a local loopback origin. Never set in product builds. */
  testOrigin?: string;
  lookup?: (host: string) => Promise<string[]>;
  now?: () => number;
  minIntervalMs?: number;
  timeoutMs?: number;
  /** Optional programmatic/executable source adapters sharing the same host contract. */
  extraSources?: readonly AcquisitionSource[];
  /** Transport-layer 0-Byte offline privacy lock; enforced before DNS lookup or outbound HTTP fetch. */
  offlineLock?: OfflinePrivacyLock;
};

type StoredSourceConfigs = Record<string, { customBaseUrl?: string }>;

function isPrivateSourceHost(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  return !host || net.isIP(host) !== 0 || isLocalHostname(host);
}

/** Tolerant reader (LESSONS.md): ignores unknown keys or malformed JSON instead of losing saved source settings. */
function readStoredConfigs(store: DrizzleStore): StoredSourceConfigs {
  const raw = store.getMeta(CONFIG_META_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: StoredSourceConfigs = {};
    for (const [ref, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const candidate = (entry as { customBaseUrl?: unknown }).customBaseUrl;
      if (typeof candidate === "string") {
        const checked = normalizeCustomSourceBaseUrl(candidate);
        if (checked.ok) out[ref] = { customBaseUrl: checked.url };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeStoredConfigs(store: DrizzleStore, configs: StoredSourceConfigs): void {
  store.setMeta(CONFIG_META_KEY, JSON.stringify(configs));
}

function getDotPath(value: unknown, dotPath: string): unknown {
  let current: unknown = value;
  for (const part of dotPath.split(".")) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    if (!Object.hasOwn(current, part)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function parseJsonApiResponse(
  body: string,
  context: { sourceRef: string; file: AcquisitionSourceFile; baseUrl: string; page: number; allowHttp: boolean },
): { items: AcquisitionSearchItem[]; hasNextPage: boolean; recognized: boolean } {
  const spec = context.file.json;
  if (!spec) return { items: [], hasNextPage: false, recognized: false };
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return { items: [], hasNextPage: false, recognized: false }; }
  const rawItems = getDotPath(parsed, spec.itemsPath);
  if (!Array.isArray(rawItems)) return { items: [], hasNextPage: false, recognized: false };

  const batchCategoryValues = new Set(
    (context.file.filters.category?.options ?? [])
      .filter((option) => option.batch === true)
      .map((option) => option.value),
  );
  const items: AcquisitionSearchItem[] = [];
  const seen = new Set<string>();
  const str = (item: unknown, path?: string): string => {
    if (!path) return "";
    const val = getDotPath(item, path);
    return typeof val === "string" || typeof val === "number" ? String(val) : "";
  };

  for (let index = 0; index < Math.min(rawItems.length, 200); index += 1) {
    const row = rawItems[index];
    const title = cleanText(str(row, spec.fields.title), 400);
    const magnet = sanitizeMagnetUri(str(row, spec.fields.magnet));
    if (!title || !magnet) continue;
    const itemId = magnet.infoHash ?? `${context.sourceRef}:json:${context.page}:${index}`;
    if (seen.has(itemId)) continue;
    seen.add(itemId);
    const categoryId = cleanText(str(row, spec.fields.categoryId), 40) || null;
    const teamName = cleanText(str(row, spec.fields.teamName), 80) || null;
    const rawSize = str(row, spec.fields.size);
    const sizeBytes = /^\d+$/.test(rawSize.trim()) ? Number(rawSize.trim()) : parseSizeToBytes(rawSize);
    const facets = extractFacets({ title, teamName, isBatchCategory: Boolean(categoryId && batchCategoryValues.has(categoryId)) });
    items.push({
      id: itemId,
      sourceRef: context.sourceRef,
      title,
      magnet: magnet.magnet,
      infoHash: magnet.infoHash,
      detailUrl: resolveSafeUrl(str(row, spec.fields.detailUrl), context.baseUrl, context.allowHttp),
      publishedAt: cleanText(str(row, spec.fields.publishedAt), 64) || null,
      publishedLabel: cleanText(str(row, spec.fields.publishedAt), 64) || null,
      categoryId,
      categoryLabel: cleanText(str(row, spec.fields.categoryLabel), 60) || null,
      teamId: cleanText(str(row, spec.fields.teamId), 40) || null,
      teamName,
      sizeText: cleanText(rawSize, 40) || null,
      sizeBytes,
      seeders: parseCountInt(str(row, spec.fields.seeders)),
      leechers: parseCountInt(str(row, spec.fields.leechers)),
      completed: parseCountInt(str(row, spec.fields.completed)),
      uploader: cleanText(str(row, spec.fields.uploader), 80) || null,
      facets,
    });
  }
  const hasNextRaw = spec.hasNextPagePath ? getDotPath(parsed, spec.hasNextPagePath) : false;
  return { items, hasNextPage: Boolean(hasNextRaw), recognized: true };
}

export const sourceUnavailable = (ref: string) =>
  new MangaError("PROVIDER_UNAVAILABLE", "下载来源插件未启用：请前往「设置 › 插件」启用", {
    details: { reason: "plugin-disabled", sourceRef: ref },
  });

type CacheEntry = { expiresAt: number; result: AcquisitionSearchResult };

/**
 * Registry and host execution gate for enabled `acquisition.source` plugins (ACQ-04, A-161).
 * Mirrors `ProviderRegistry`: re-reads verified declarative plugins on demand, enforces public HTTPS + host allowlists
 * (with TUN Fake-IP support for mainland China proxy setups), performs manual per-hop redirect validation, caps response
 * size and latency, and aborts inflight requests immediately when a plugin is disabled or untrusted.
 */
export class AcquisitionSourceRegistry {
  private readonly o: AcquisitionSourceRegistryOptions;
  private readonly inflight = new Map<string, Set<AbortController>>();
  private readonly activeCounts = new Map<string, number>();
  private readonly lastRequestAt = new Map<string, number>();
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: AcquisitionSourceRegistryOptions) {
    this.o = options;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private declarativeEntries(): Array<{
    ref: string;
    pluginId: string;
    file: AcquisitionSourceFile;
    defaultBaseUrl: string;
    customBaseUrl: string | null;
    effectiveBaseUrl: string;
    allowedHosts: string[];
  }> {
    if (this.o.pluginsEnabled && !this.o.pluginsEnabled()) return [];
    const configs = readStoredConfigs(this.o.store);
    const testOrigin = this.o.testOrigin;
    const testHost = testOrigin ? new URL(testOrigin).hostname.toLowerCase() : null;

    return this.o.plugins.acquisitionSourceFilesEnabled().map(({ pluginId, file }) => {
      const ref = sourceRef(pluginId, file.id);
      const savedCustom = file.allowCustomBaseUrl ? configs[ref]?.customBaseUrl ?? null : null;
      const defaultBaseUrl = stripTrailingSlashes(file.baseUrl);
      const effectiveBaseUrl = testOrigin ? stripTrailingSlashes(testOrigin) : (savedCustom ?? defaultBaseUrl);
      const allowedHosts = new Set<string>(file.hosts);
      if (savedCustom) {
        try { allowedHosts.add(new URL(savedCustom).hostname.toLowerCase()); } catch { /* ignore */ }
      }
      if (testHost) allowedHosts.add(testHost);
      return {
        ref,
        pluginId,
        file,
        defaultBaseUrl,
        customBaseUrl: savedCustom,
        effectiveBaseUrl,
        allowedHosts: [...allowedHosts],
      };
    });
  }

  private resolveSource(ref: string): AcquisitionSource | undefined {
    const extra = this.o.extraSources?.find((source) => source.ref === ref);
    if (extra) return extra;
    const entry = this.declarativeEntries().find((item) => item.ref === ref);
    if (!entry) return undefined;
    return {
      ref: entry.ref,
      describe: () => ({
        ref: entry.ref,
        pluginId: entry.pluginId,
        sourceId: entry.file.id,
        name: entry.file.name,
        description: entry.file.description,
        adapter: entry.file.adapter,
        defaultBaseUrl: entry.defaultBaseUrl,
        baseUrl: entry.customBaseUrl ?? entry.defaultBaseUrl,
        customBaseUrl: entry.customBaseUrl,
        allowCustomBaseUrl: entry.file.allowCustomBaseUrl,
        hosts: entry.allowedHosts,
        filters: entry.file.filters,
      }),
      search: (input, signal) => this.executeDeclarativeSearch(entry, input, signal),
    };
  }

  /** Lists all enabled acquisition sources (declarative plugins + any registered host adapters). */
  list(): AcquisitionSourceDescriptor[] {
    const descriptors: AcquisitionSourceDescriptor[] = this.declarativeEntries().map((entry) => ({
      ref: entry.ref,
      pluginId: entry.pluginId,
      sourceId: entry.file.id,
      name: entry.file.name,
      description: entry.file.description,
      adapter: entry.file.adapter,
      defaultBaseUrl: entry.defaultBaseUrl,
      baseUrl: entry.customBaseUrl ?? entry.defaultBaseUrl,
      customBaseUrl: entry.customBaseUrl,
      allowCustomBaseUrl: entry.file.allowCustomBaseUrl,
      hosts: entry.allowedHosts,
      filters: entry.file.filters,
    }));
    for (const extra of this.o.extraSources ?? []) descriptors.push(extra.describe());
    return descriptors;
  }

  /** Searches an enabled source by ref. */
  async search(ref: string, input: AcquisitionSourceQuery, signal?: AbortSignal): Promise<AcquisitionSearchResult> {
    const source = this.resolveSource(ref);
    if (!source) throw sourceUnavailable(ref);
    return source.search(input, signal);
  }

  /** Persists or clears an owner-approved custom mirror baseUrl for a declarative source that permits it. */
  setSourceConfig(ref: string, customBaseUrl: string | null): AcquisitionSourceDescriptor {
    const entry = this.declarativeEntries().find((item) => item.ref === ref);
    if (!entry) throw sourceUnavailable(ref);
    if (!entry.file.allowCustomBaseUrl && customBaseUrl !== null) {
      throw new MangaError("FORBIDDEN", "该来源不允许自定义镜像地址", { details: { reason: "custom-url-disallowed", sourceRef: ref } });
    }
    const configs = readStoredConfigs(this.o.store);
    if (customBaseUrl === null || !customBaseUrl.trim()) {
      delete configs[ref];
    } else {
      const checked = normalizeCustomSourceBaseUrl(customBaseUrl);
      if (!checked.ok) {
        throw new MangaError("VALIDATION_ERROR", checked.problem, { details: { reason: "invalid-base-url", sourceRef: ref } });
      }
      if (isPrivateSourceHost(checked.host)) {
        throw new MangaError("FORBIDDEN", "不允许使用本机或内网地址作为镜像", { details: { reason: "private-address", host: checked.host } });
      }
      configs[ref] = { customBaseUrl: checked.url };
    }
    writeStoredConfigs(this.o.store, configs);
    this.clearCacheFor(ref);
    const updated = this.resolveSource(ref);
    if (!updated) throw sourceUnavailable(ref);
    return updated.describe();
  }

  /** Builds the exact request URL and public browse URL for a declarative source search. */
  buildSearchUrl(file: AcquisitionSourceFile, baseUrl: string, input: AcquisitionSourceQuery): URL {
    const page = Math.max(1, Math.min(input.page, file.search.maxPages));
    const pathTemplate = page > 1 && file.search.pagedPath
      ? file.search.pagedPath.replace("{page}", String(page))
      : file.search.path;
    const url = new URL(`${stripTrailingSlashes(baseUrl)}${pathTemplate}`);
    for (const [k, v] of Object.entries(file.search.defaultParams ?? {})) {
      url.searchParams.set(k, v);
    }
    if (page > 1 && !file.search.pagedPath && file.search.pageParam) {
      url.searchParams.set(file.search.pageParam, String(page));
    }
    const query = input.query.trim();
    if (query) url.searchParams.set(file.search.queryParam, query);
    if (file.filters.category) {
      const category = input.category ?? file.filters.category.default;
      if (category !== undefined && category !== "") url.searchParams.set(file.filters.category.param, category);
    }
    if (file.filters.order) {
      const order = input.order ?? file.filters.order.default;
      if (order !== undefined && order !== "") url.searchParams.set(file.filters.order.param, order);
    }
    if (file.filters.team && input.teamId && input.teamId !== "0") {
      url.searchParams.set(file.filters.team.param, input.teamId);
    }
    return url;
  }

  /** Validates every request/redirect URL against the source's declared hosts, HTTPS rule, and private IP blocklist (allowing TUN Fake-IP). */
  async checkAddress(allowedHosts: readonly string[], rawUrl: string): Promise<URL> {
    let url: URL;
    try { url = new URL(rawUrl); } catch {
      throw new MangaError("VALIDATION_ERROR", "the source address is not valid", { details: { reason: "invalid-url" } });
    }
    if (url.username || url.password) {
      throw new MangaError("VALIDATION_ERROR", "an address with credentials is not fetched", { details: { reason: "credentials" } });
    }
    // Enforce transport-layer offline privacy lock BEFORE host/DNS resolution (0 DNS queries, 0 bytes).
    (this.o.offlineLock ?? new OfflinePrivacyLock()).assertAllowed(url.toString(), "acquisition-source");
    const test = this.o.testOrigin ? new URL(this.o.testOrigin) : undefined;
    const isTest = Boolean(test && url.host === test.host);
    const hostname = url.hostname.toLowerCase();
    if (!allowedHosts.includes(hostname) || (url.protocol !== "https:" && !isTest)) {
      throw new MangaError("FORBIDDEN", "the address is outside the source host allowlist", {
        details: { reason: "source-host", host: hostname },
      });
    }
    if (isTest) return url;
    if (isPrivateSourceHost(hostname)) {
      throw new MangaError("FORBIDDEN", "private addresses are not allowed", {
        details: { reason: "private-address", host: hostname },
      });
    }
    let addresses: string[] = [];
    try { addresses = await (this.o.lookup ?? defaultLookup)(hostname); } catch {
      // A domain unreachable via local DNS may still resolve through the system proxy; let the network stack decide.
      addresses = [];
    }
    if (addresses.some((addr) => isPrivateAddress(addr, { allowTunnelRanges: true }))) {
      throw new MangaError("FORBIDDEN", "private addresses are not allowed", {
        details: { reason: "private-address", host: hostname },
      });
    }
    return url;
  }

  /** Cancels every inflight request for sources that are no longer enabled/trusted and drops their cache. */
  cancelUnavailable(): number {
    const available = new Set(this.list().map((entry) => entry.ref));
    let cancelled = 0;
    for (const [ref, controllers] of this.inflight) {
      if (available.has(ref)) continue;
      for (const controller of controllers) {
        controller.abort(sourceUnavailable(ref));
        cancelled += 1;
      }
    }
    for (const key of [...this.cache.keys()]) {
      const ref = key.split("\u0000")[0] ?? "";
      if (!available.has(ref)) this.cache.delete(key);
    }
    return cancelled;
  }

  /** Cancels every inflight declarative plugin source search and drops their cache (e.g. when the `plugins` module deactivates). */
  cancelDeclarative(): number {
    const extra = new Set((this.o.extraSources ?? []).map((source) => source.ref));
    let cancelled = 0;
    for (const [ref, controllers] of this.inflight) {
      if (extra.has(ref)) continue;
      for (const controller of controllers) {
        controller.abort(sourceUnavailable(ref));
        cancelled += 1;
      }
    }
    for (const key of [...this.cache.keys()]) {
      const ref = key.split("\u0000")[0] ?? "";
      if (!extra.has(ref)) this.cache.delete(key);
    }
    return cancelled;
  }

  /** Cancels every inflight search request (declarative or host-adapter) and clears cached search pages. */
  cancelAll(): number {
    let cancelled = 0;
    for (const [ref, controllers] of this.inflight) {
      for (const controller of controllers) {
        controller.abort(sourceUnavailable(ref));
        cancelled += 1;
      }
    }
    this.cache.clear();
    return cancelled;
  }

  private clearCacheFor(ref: string): void {
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(`${ref}\u0000`)) this.cache.delete(key);
    }
  }

  private track(ref: string, signal?: AbortSignal): { signal: AbortSignal; release: () => void } {
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    if (signal?.aborted) controller.abort(signal.reason);
    else signal?.addEventListener("abort", onAbort, { once: true });
    let set = this.inflight.get(ref);
    if (!set) this.inflight.set(ref, set = new Set());
    set.add(controller);
    return {
      signal: controller.signal,
      release: () => {
        signal?.removeEventListener("abort", onAbort);
        set!.delete(controller);
        if (!set!.size) this.inflight.delete(ref);
      },
    };
  }

  private async readBoundedText(response: Response, browseUrl: string): Promise<string> {
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
      throw new MangaError("PROVIDER_UNAVAILABLE", "来源返回的页面过大，已中止读取", {
        retryable: false,
        details: { reason: "response-too-large", browseUrl },
      });
    }
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new MangaError("PROVIDER_UNAVAILABLE", "来源返回的页面过大，已中止读取", {
            retryable: false,
            details: { reason: "response-too-large", browseUrl },
          });
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(merged);
  }

  private async executeDeclarativeSearch(
    entry: {
      ref: string;
      pluginId: string;
      file: AcquisitionSourceFile;
      defaultBaseUrl: string;
      customBaseUrl: string | null;
      effectiveBaseUrl: string;
      allowedHosts: string[];
    },
    input: AcquisitionSourceQuery,
    callerSignal?: AbortSignal,
  ): Promise<AcquisitionSearchResult> {
    const page = Math.max(1, Math.min(input.page, entry.file.search.maxPages));
    const requestUrl = this.buildSearchUrl(entry.file, entry.effectiveBaseUrl, { ...input, page });
    const browseUrl = this.buildSearchUrl(entry.file, entry.customBaseUrl ?? entry.defaultBaseUrl, { ...input, page }).toString();
    const cacheKey = `${entry.ref}\u0000${requestUrl.toString()}`;

    if (!input.bypassCache) {
      const hit = this.cache.get(cacheKey);
      if (hit && hit.expiresAt > this.now()) {
        return { ...hit.result, cached: true };
      }
      if (hit) this.cache.delete(cacheKey);
    }

    const active = this.activeCounts.get(entry.ref) ?? 0;
    if (active >= MAX_CONCURRENT_PER_SOURCE) {
      throw new MangaError("RATE_LIMITED", "该来源已有搜索请求在进行中，请稍候", {
        retryable: true,
        details: { reason: "rate-limited", browseUrl },
      });
    }

    const minInterval = this.o.minIntervalMs ?? (this.o.testOrigin ? 0 : DEFAULT_MIN_INTERVAL_MS);
    const last = this.lastRequestAt.get(entry.ref) ?? 0;
    const waitMs = minInterval > 0 ? Math.max(0, last + minInterval - this.now()) : 0;

    const tracked = this.track(entry.ref, callerSignal);
    const timeoutMs = this.o.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new Error("timeout")), timeoutMs);
    const onTrackedAbort = () => timeout.abort(tracked.signal.reason);
    if (tracked.signal.aborted) timeout.abort(tracked.signal.reason);
    else tracked.signal.addEventListener("abort", onTrackedAbort, { once: true });

    this.activeCounts.set(entry.ref, active + 1);
    try {
      if (waitMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, waitMs);
          timeout.signal.addEventListener("abort", () => { clearTimeout(t); reject(timeout.signal.reason); }, { once: true });
        });
      }
      this.lastRequestAt.set(entry.ref, this.now());

      const fetchFn: FetchLike = this.o.netFetch ?? ((url, init) => fetch(url, init as RequestInit));
      const headers: Record<string, string> = {
        "User-Agent": this.o.userAgent ?? "MANGA/0.1.0 (local reader)",
        Accept: entry.file.adapter === "rss-torrent@1"
          ? "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5"
          : entry.file.adapter === "json-api@1"
            ? "application/json, */*;q=0.5"
            : "text/html, application/xhtml+xml;q=0.9, */*;q=0.5",
        ...(entry.file.search.headers ?? {}),
      };

      let currentUrl = await this.checkAddress(entry.allowedHosts, requestUrl.toString());
      let response: Response | null = null;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        if (timeout.signal.aborted) throw timeout.signal.reason;
        response = await fetchFn(currentUrl.toString(), {
          method: "GET",
          headers,
          redirect: "manual",
          signal: timeout.signal,
        });
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          void response.body?.cancel().catch(() => undefined);
          if (!location || hop === MAX_REDIRECTS) {
            throw new MangaError("PROVIDER_UNAVAILABLE", "来源重定向次数过多或地址无效", {
              retryable: false,
              details: { reason: "redirect-blocked", browseUrl },
            });
          }
          currentUrl = await this.checkAddress(entry.allowedHosts, new URL(location, currentUrl).toString());
          continue;
        }
        break;
      }

      if (!response) {
        throw new MangaError("PROVIDER_UNAVAILABLE", "无法连接来源站点", {
          retryable: true,
          details: { reason: "network-unreachable", browseUrl },
        });
      }

      const body = await this.readBoundedText(response, browseUrl);
      if (detectSiteChallenge(response.status, response.headers, body)) {
        throw new MangaError("PROVIDER_UNAVAILABLE", "来源站点触发了人机验证，请稍后重试或直接在浏览器打开", {
          retryable: false,
          details: { reason: "site-challenge", status: response.status, browseUrl },
        });
      }
      if (response.status === 429) {
        throw new MangaError("RATE_LIMITED", "请求过于频繁，请稍后再试", {
          retryable: true,
          details: { reason: "rate-limited", status: 429, browseUrl },
        });
      }
      if (response.status < 200 || response.status >= 300) {
        throw new MangaError("PROVIDER_UNAVAILABLE", `来源站点返回错误（HTTP ${response.status}）`, {
          retryable: response.status >= 500,
          details: { reason: "http-error", status: response.status, browseUrl },
        });
      }

      const allowHttp = Boolean(this.o.testOrigin);
      let items: AcquisitionSearchItem[] = [];
      let hasNextPage = false;

      if (entry.file.adapter === "html-table@1") {
        const parsed = parseHtmlTableResponse(body, {
          sourceRef: entry.ref,
          file: entry.file,
          baseUrl: currentUrl.origin,
          page,
          allowHttp,
        });
        if (!parsed.recognizedPage) {
          throw new MangaError("PROVIDER_UNAVAILABLE", "来源页面结构与插件规则不匹配，可能需要更新插件或在浏览器中查看", {
            retryable: false,
            details: { reason: "parse-failed", browseUrl },
          });
        }
        items = parsed.items;
        hasNextPage = parsed.hasNextPage;
      } else if (entry.file.adapter === "rss-torrent@1") {
        const parsed = parseRssTorrentResponse(body, {
          sourceRef: entry.ref,
          file: entry.file,
          baseUrl: currentUrl.origin,
          allowHttp,
        });
        if (!parsed.recognizedFeed) {
          throw new MangaError("PROVIDER_UNAVAILABLE", "来源 RSS 结构与插件规则不匹配", {
            retryable: false,
            details: { reason: "parse-failed", browseUrl },
          });
        }
        items = parsed.items;
        hasNextPage = false;
      } else {
        const parsed = parseJsonApiResponse(body, {
          sourceRef: entry.ref,
          file: entry.file,
          baseUrl: currentUrl.origin,
          page,
          allowHttp,
        });
        if (!parsed.recognized) {
          throw new MangaError("PROVIDER_UNAVAILABLE", "来源接口数据与插件规则不匹配", {
            retryable: false,
            details: { reason: "parse-failed", browseUrl },
          });
        }
        items = parsed.items;
        hasNextPage = parsed.hasNextPage;
      }

      const result: AcquisitionSearchResult = {
        sourceRef: entry.ref,
        sourceName: entry.file.name,
        query: input.query.trim(),
        page,
        hasNextPage: hasNextPage && page < entry.file.search.maxPages,
        browseUrl,
        items,
        fetchedAt: new Date(this.now()).toISOString(),
        cached: false,
      };
      if (this.cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(cacheKey, { expiresAt: this.now() + CACHE_TTL_MS, result });
      return result;
    } catch (error) {
      if (error instanceof MangaError) throw error;
      if (tracked.signal.reason instanceof MangaError) throw tracked.signal.reason;
      if (callerSignal?.aborted) {
        throw new MangaError("CANCELLED", "搜索已取消", { retryable: false, details: { reason: "cancelled", browseUrl } });
      }
      throw new MangaError("PROVIDER_UNAVAILABLE", "无法连接来源站点，请检查系统代理或镜像地址", {
        retryable: true,
        details: { reason: "network-unreachable", browseUrl },
      });
    } finally {
      clearTimeout(timer);
      tracked.signal.removeEventListener("abort", onTrackedAbort);
      tracked.release();
      const remaining = (this.activeCounts.get(entry.ref) ?? 1) - 1;
      if (remaining <= 0) this.activeCounts.delete(entry.ref);
      else this.activeCounts.set(entry.ref, remaining);
    }
  }
}
