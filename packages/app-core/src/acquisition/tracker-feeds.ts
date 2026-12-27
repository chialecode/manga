import { isIP } from "node:net";
import { z } from "zod";
import { isValidTrackerUrl, MangaError, type SiteBinding } from "@manga/contracts";
import type { DrizzleStore } from "@manga/storage-drizzle";
import { isLocalHostname, isPrivateAddress, normalizeHostname } from "../net/address.ts";
import type { NetworkBroker } from "../net/broker.ts";
import { hasCredentialedTracker } from "./rqbit/bencode.ts";

const KEY = "acquisition.trackerFeeds.v1";
const DAY = 86_400_000;
const feedSchema = z.object({
  url: z.string(), updated: z.number(), failed: z.boolean(), entries: z.array(z.string()).max(256),
});
type Feed = z.infer<typeof feedSchema>;
type Dependencies = {
  site: () => SiteBinding<"trackers"> | undefined;
  enabled: () => boolean;
  store: DrizzleStore;
  broker: NetworkBroker;
  changed: () => void;
  failure: (code: string) => void;
  writable: () => void;
};

/** Downloaded feeds are untrusted, even when the plugin that names the feed is signed. */
export function publicEntries(body: string): string[] {
  const entries = new Set<string>();
  for (const raw of body.split(/\r?\n/)) {
    const value = raw.trim();
    if (!isValidTrackerUrl(value) || hasCredentialedTracker([value])) continue;
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || !/^\/[\w./-]*$/.test(url.pathname)) continue;
    const host = normalizeHostname(url.hostname);
    if (isIP(host) ? isPrivateAddress(host) : isLocalHostname(host) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) continue;
    entries.add(url.href);
    if (entries.size === 256) break;
  }
  return [...entries];
}

export class TrackerFeeds {
  private readonly deps: Dependencies;
  private feeds?: Feed[];
  private due = 0;
  private timer?: NodeJS.Timeout;
  private current?: AbortController;
  private active = false;

  constructor(deps: Dependencies) {
    this.deps = deps;
    try {
      const data = z.object({ due: z.number(), feeds: z.array(feedSchema).max(10) }).parse(JSON.parse(deps.store.getMeta(KEY) ?? "null"));
      this.feeds = data.feeds;
      this.due = data.due;
    } catch { /* first run uses the signed defaults */ }
  }

  state() {
    const site = this.deps.site();
    if (!site) return null;
    const defaults = site.feeds ?? [];
    return { defaults, urls: this.feeds?.map(feed => feed.url) ?? defaults.map(item => item.url),
      results: (this.feeds ?? []).map(({ entries, ...feed }) => ({ ...feed, count: entries.length })), count: this.entries().length };
  }

  entries() {
    const site = this.deps.site();
    if (!site || !this.deps.enabled()) return [];
    // Prefer fresh, curated lists. A failed mirror retains its last working data after healthy sources.
    const ordered = [...(this.feeds ?? [])].sort((left, right) => Number(left.failed) - Number(right.failed));
    return publicEntries([...ordered.flatMap(feed => feed.entries), ...site.trackers].join("\n"));
  }

  activate(active: boolean) {
    this.active = active;
    clearTimeout(this.timer);
    if (!active || !this.deps.enabled() || !this.deps.site()) {
      this.current?.abort();
      return;
    }
    if (this.current) return;
    const urls = this.state()?.urls;
    if (!urls?.length) return;
    this.timer = setTimeout(() => {
      void this.refresh(urls).catch(() => this.deps.failure("UPDATE_FAILED"));
    }, Math.min(DAY, Math.max(5000, this.due - Date.now()))).unref();
  }

  async refresh(urls: string[], caller?: AbortSignal) {
    const site = this.deps.site();
    if (!site || !this.active || !this.deps.enabled()) throw new MangaError("CAPABILITY_UNAVAILABLE", "请启用公共 Tracker 列表");
    this.current?.abort();
    clearTimeout(this.timer);
    const controller = new AbortController();
    this.current = controller;
    const signal = AbortSignal.any([site.signal, controller.signal, ...(caller ? [caller] : [])]);
    const feeds: Feed[] = [];
    try {
      for (const url of new Set(urls)) {
        signal.throwIfAborted();
        const previous = this.feeds?.find(item => item.url === url);
        try {
          const response = await this.deps.broker.fetchText(url, signal);
          const entries = publicEntries(response.text);
          if (!entries.length) throw new MangaError("UNSUPPORTED_FORMAT", "列表没有有效 Tracker");
          feeds.push({ url, entries, updated: Date.now(), failed: false });
        } catch (error) {
          signal.throwIfAborted();
          this.deps.failure(error instanceof MangaError ? error.code : "FETCH_FAILED");
          feeds.push({ url, entries: previous?.entries ?? [], updated: previous?.updated ?? 0, failed: true });
        }
      }
      signal.throwIfAborted();
      this.deps.writable();
      const due = Date.now() + DAY;
      this.deps.store.setMeta(KEY, JSON.stringify({ feeds, due }));
      this.feeds = feeds;
      this.due = due;
      this.deps.changed();
      return this.state();
    } finally {
      if (this.current === controller) {
        this.current = undefined;
        if (!signal.aborted && this.due <= Date.now()) this.due = Date.now() + DAY;
        if (this.active) this.activate(true);
      }
    }
  }
}
