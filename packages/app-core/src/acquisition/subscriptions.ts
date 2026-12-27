import { z } from "zod";
import {
  applyLocalFacets, createId, MangaError, SubscriptionRuleSchema,
  type AcquisitionSearchItem, type DownloadSubscription, type SubscriptionRule,
} from "@manga/contracts";
import type { DrizzleStore } from "@manga/storage-drizzle";
import { normalizeSubdir } from "./files.ts";
import type { AcquisitionService } from "./service.ts";
import type { AcquisitionSourceRegistry } from "./sources/registry.ts";

const META = "acquisition.subscriptions.v1";
const recordSchema = z.object({
  id: z.string(), rule: SubscriptionRuleSchema, enabled: z.boolean(),
  lastCheck: z.number().nullable(), nextCheck: z.number().nullable(), error: z.string().nullable(),
  seen: z.array(z.string()),
  skipped: z.array(z.string()).default([]),
  history: z.array(z.object({ at: z.number(), title: z.string(), outcome: z.string(), jobId: z.string().optional() })),
});
type Subscription = z.infer<typeof recordSchema>;

function containsAny(text: string, terms: string) {
  const value = text.normalize("NFKC").toLowerCase();
  return terms.normalize("NFKC").toLowerCase().split(/[,，\n]/).some(term => term.trim() && value.includes(term.trim()));
}

function wantedFile(path: string, rule: SubscriptionRule) {
  if (rule.files === "all") return true;
  if (rule.files === "custom") {
    return (!rule.fileInclude.trim() || containsAny(path, rule.fileInclude)) && !containsAny(path, rule.fileExclude);
  }
  return /\.(mp4|mkv|avi|mov|wmv|flv|webm|m4v|ts|m2ts)$/i.test(path)
    || (rule.files === "media" && /\.(ass|ssa|srt|vtt|sub|sup|idx)$/i.test(path));
}

function inWindow(item: AcquisitionSearchItem, rule: SubscriptionRule, now: number) {
  const published = Date.parse(item.publishedAt ?? "");
  return published >= rule.start && published <= now && (rule.end === null || published < rule.end);
}

/** One scheduler per active download module. Edits, pause, shutdown and plugin removal revoke in-flight work. */
export class DownloadSubscriptions {
  private records = new Map<string, Subscription>();
  private readonly running = new Map<string, AbortController>();
  private timer?: NodeJS.Timeout;
  private active = false;
  private invalid = false;

  private readonly store: DrizzleStore;
  private readonly downloads: AcquisitionService;
  private readonly sources: AcquisitionSourceRegistry;
  private readonly changed: () => void;
  private readonly assertWritable: () => void;
  private readonly onFailure: (id: string, stage: string, code: string) => void;

  constructor(store: DrizzleStore, downloads: AcquisitionService, sources: AcquisitionSourceRegistry,
    changed: () => void, assertWritable: () => void, onFailure: DownloadSubscriptions["onFailure"]) {
    this.store = store;
    this.downloads = downloads;
    this.sources = sources;
    this.changed = changed;
    this.assertWritable = assertWritable;
    this.onFailure = onFailure;
    try {
      for (const record of recordSchema.array().parse(JSON.parse(store.getMeta(META) ?? "[]"))) this.records.set(record.id, record);
    } catch {
      this.invalid = true;
    }
  }

  start() {
    this.active = true;
    this.schedule();
  }

  stop() {
    this.active = false;
    clearTimeout(this.timer);
    for (const controller of this.running.values()) controller.abort();
    this.running.clear();
  }

  cancelUnavailable() {
    if (!this.running.size) return;
    const available = new Set(this.sources.list().map(source => source.ref));
    for (const [id, controller] of this.running) {
      const record = this.records.get(id);
      if (!record || !available.has(record.rule.sourceRef)) controller.abort();
    }
  }

  private schedule() {
    clearTimeout(this.timer);
    if (!this.active || this.running.size) return;
    const due = [...this.records.values()].filter(record => record.enabled && record.nextCheck !== null)
      .sort((a, b) => a.nextCheck! - b.nextCheck!)[0];
    if (!due) return;
    const delay = Math.min(2_000_000_000, Math.max(0, due.nextCheck! - Date.now()));
    this.timer = setTimeout(() => {
      if (due.nextCheck! > Date.now()) this.schedule();
      else this.check(due);
    }, delay).unref();
  }

  private replace(id: string, record?: Subscription) {
    const next = new Map(this.records);
    if (record) next.set(id, record);
    else next.delete(id);
    this.persist(next);
    this.running.get(id)?.abort();
    this.records = next;
    this.changed();
    this.schedule();
  }

  private persist(records = this.records) {
    this.assertWritable();
    this.store.setMeta(META, JSON.stringify([...records.values()]));
    if (records === this.records) this.changed();
  }

  list(): DownloadSubscription[] {
    if (this.invalid) throw new MangaError("VALIDATION_ERROR", "订阅配置损坏，已停止自动检查");
    return [...this.records.values()].map(({ seen: _seen, skipped: _skipped, ...record }) => ({ ...record, checking: this.running.has(record.id) }));
  }

  private require(id: string) {
    const record = this.records.get(id);
    if (!record) throw new MangaError("NOT_FOUND", "找不到此订阅");
    return record;
  }

  save({ id, rule }: { id?: string; rule: SubscriptionRule }) {
    if (this.invalid) throw new MangaError("VALIDATION_ERROR", "订阅配置损坏，无法保存");
    if (rule.files === "custom" && !rule.fileInclude.trim() && !rule.fileExclude.trim()) throw new MangaError("VALIDATION_ERROR", "请填写文件路径筛选条件");
    this.downloads.space(rule.pathId);
    if (normalizeSubdir(rule.subdir) === null) throw new MangaError("VALIDATION_ERROR", "子文件夹名称无效");
    if (!this.sources.list().some(source => source.ref === rule.sourceRef)) throw new MangaError("NOT_FOUND", "请启用订阅来源");
    const previous = id ? this.require(id) : undefined;
    const sameFiles = previous && previous.rule.files === rule.files
      && previous.rule.fileInclude === rule.fileInclude && previous.rule.fileExclude === rule.fileExclude;
    const record: Subscription = {
      id: id ?? createId("subscription"), rule, enabled: previous?.enabled ?? true,
      lastCheck: previous?.lastCheck ?? null, nextCheck: Math.max(Date.now(), rule.start),
      history: previous?.history ?? [], seen: previous?.seen ?? [], skipped: sameFiles ? previous.skipped : [], error: null,
    };
    this.replace(record.id, record);
    return { id: record.id };
  }

  manage({ id, action }: { id: string; action: "pause" | "resume" | "delete" | "check" }) {
    const record = this.require(id);
    if (action === "check") {
      if (this.active && record.enabled && record.nextCheck !== null && !this.running.has(id)) this.check(record);
    } else if (action === "delete") {
      this.replace(id);
    } else {
      const enabled = action === "resume";
      this.replace(id, { ...record, enabled, nextCheck: enabled ? Math.max(record.rule.start, Date.now()) : null });
    }
    return { id };
  }

  private async matches(rule: SubscriptionRule, page: number, signal: AbortSignal) {
    const result = await this.sources.search(rule.sourceRef, {
      query: rule.query, category: rule.category || undefined, order: rule.order || undefined,
      teamId: rule.teamId || undefined, page, bypassCache: true,
    }, signal);
    signal.throwIfAborted();
    const items = applyLocalFacets(result.items, rule.filters).filter(item =>
      (!rule.teamId || item.teamId === rule.teamId) && !containsAny(item.title, rule.exclude));
    const pastStart = rule.order === "date-desc" && result.items.length > 0
      && result.items.every(item => Date.parse(item.publishedAt ?? "") < rule.start);
    return { items, more: result.hasNextPage && !pastStart && page < 50 };
  }

  async test(rule: SubscriptionRule, signal: AbortSignal) {
    const { items } = await this.matches(rule, 1, signal);
    return { matches: items.map(item => ({ title: item.title, eligible: inWindow(item, rule, Date.now()) })) };
  }

  private check(record: Subscription) {
    const { id, rule } = record;
    clearTimeout(this.timer);
    const controller = new AbortController();
    this.running.set(id, controller);
    this.changed();
    const started = Date.now();
    record.error = null;
    void this.scan(record, controller.signal).catch(error => {
      if (controller.signal.aborted) return;
      this.onFailure(id, "search", error instanceof MangaError ? error.code : "SEARCH_FAILED");
      record.error = error instanceof MangaError ? error.message : "检查失败，请稍后重试";
    }).finally(() => {
      if (this.running.get(id) !== controller) return;
      this.running.delete(id);
      if (this.records.get(id) === record && record.enabled) {
        const now = Date.now();
        record.lastCheck = now;
        record.nextCheck = rule.end !== null && started >= rule.end ? null
          : Math.min(rule.end ?? Infinity, Math.max(rule.start, now + rule.interval * 60_000));
        this.persist();
      } else {
        this.changed();
      }
      this.schedule();
    }).catch(() => this.stop());
  }

  private async scan(record: Subscription, signal: AbortSignal) {
    const { rule } = record;
    const scanned = new Set([...record.seen, ...record.skipped]);
    for (let page = 1; ; page++) {
      this.assertWritable();
      signal.throwIfAborted();
      const { items, more } = await this.matches(rule, page, signal);
      for (const item of items) {
        signal.throwIfAborted();
        if (!inWindow(item, rule, Date.now()) || !item.infoHash || scanned.has(item.infoHash)) continue;
        scanned.add(item.infoHash);
        const id = createId("preview");
        const event: Subscription["history"][number] = { at: Date.now(), title: item.title, outcome: "没有符合规则的文件" };
        try {
          const preview = await this.downloads.preview({ id, magnet: item.magnet }, signal);
          signal.throwIfAborted();
          if (preview.infoHash !== item.infoHash) throw new MangaError("VALIDATION_ERROR", "来源标识与文件不一致");
          this.assertWritable();
          const indexes = preview.entries.filter(file => wantedFile(file.path, rule)).map(file => file.index);
          if (indexes.length) {
            const { jobId } = await this.downloads.confirm({
              id, indexes, pathId: rule.pathId, subdir: rule.subdir, workId: rule.workId,
              sourceId: rule.sourceRef, externalRef: item.id, externalUrl: item.detailUrl ?? undefined,
            }, signal);
            event.jobId = jobId;
            event.outcome = "已加入下载";
            record.seen.push(item.infoHash);
          } else {
            record.skipped.push(item.infoHash);
          }
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof MangaError && error.details?.reason === "duplicate") {
            record.seen.push(item.infoHash);
            event.outcome = "已在下载列表";
          } else {
            event.outcome = error instanceof MangaError ? error.message : "获取文件失败";
            record.error = event.outcome;
            this.onFailure(record.id, "download", error instanceof MangaError ? error.code : "DOWNLOAD_FAILED");
          }
        } finally {
          this.downloads.discard(id);
        }
        signal.throwIfAborted();
        record.history = [event, ...record.history.slice(0, 49)];
        this.persist();
      }
      if (!more) break;
    }
  }
}
