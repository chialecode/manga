import { z } from "zod";

/**
 * Declarative acquisition source contract (ACQ-04, A-161): what a search-source plugin declares so MANGA can query an external torrent/release index
 * without running untrusted plugin code. Every HTTP request is made by the host through whitelisted adapters (`html-table@1`, `rss-torrent@1`,
 * `json-api@1`), bounded in size and time, restricted to declared public HTTPS hosts (or an owner-approved custom mirror host), and parsed with
 * linear-time, ReDoS-free transforms into sanitized plain-text DTOs.
 */
export const ACQUISITION_SOURCE_FORMAT = "manga-acquisition-source-v1";
export const ACQUISITION_SOURCE_MAX_BYTES = 64 * 1024;

export const ACQUISITION_SOURCE_ADAPTERS = ["html-table@1", "rss-torrent@1", "json-api@1"] as const;
export type AcquisitionSourceAdapter = (typeof ACQUISITION_SOURCE_ADAPTERS)[number];

export const ACQUISITION_SOURCE_TRANSFORMS = [
  "trim",
  "query-param",
  "path-after",
  "magnet-uri",
  "bytes",
  "int",
  "utc8-datetime",
  "rfc2822-datetime",
  "resolve-url",
] as const;
export type AcquisitionSourceTransform = (typeof ACQUISITION_SOURCE_TRANSFORMS)[number];

const LOCAL_HOST_SUFFIX = /(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/i;
const slug = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/);
const paramName = z.string().min(1).max(40).regex(/^[a-zA-Z0-9_-]+$/);
const text = (max: number) => z.string().trim().min(1).max(max);
const selector = z.string().trim().min(1).max(200).refine((value) => !/[\u0000-\u001f]/.test(value), "selector cannot contain control characters");
const dotPath = z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/);
const hostPattern = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export const SourceHostSchema = z.string().min(3).max(253)
  .regex(hostPattern, "a host is a lower-case domain name")
  .refine((value) => !LOCAL_HOST_SUFFIX.test(value), "a host must not be a local or internal domain");

export const SourceHttpsUrlSchema = z.string().max(2048).refine((value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.hash && SourceHostSchema.safeParse(parsed.hostname.toLowerCase()).success;
  } catch {
    return false;
  }
}, "an address must be a public https URL without credentials");

const safeRelativePath = z.string().min(1).max(200)
  .refine((value) => value.startsWith("/") && !value.startsWith("//") && !value.includes("://") && !/\s/.test(value), "a path must start with /")
  .refine((value) => !value.split("/").some((segment) => segment === "." || segment === ".."), "path traversal segments are not allowed");

const ALLOWED_HEADER_NAMES = new Set(["accept", "accept-language"]);
const SafeHeadersSchema = z.record(
  z.string().min(1).max(40),
  z.string().min(1).max(200).refine((value) => !/[\r\n\u0000]/.test(value), "header values must not contain line breaks or control characters"),
)
  .refine((headers) => Object.keys(headers).length <= 4, "at most 4 request headers may be declared")
  .refine((headers) => Object.keys(headers).every((name) => ALLOWED_HEADER_NAMES.has(name.toLowerCase())), "only Accept and Accept-Language headers may be declared");

export const SourceFilterOptionSchema = z.object({
  value: z.string().max(64),
  label: text(60),
  /** Marks categories that represent complete-season / batch releases (e.g. DMHY sort_id 31). */
  batch: z.boolean().optional(),
}).strict();
export type SourceFilterOption = z.infer<typeof SourceFilterOptionSchema>;

export const AcquisitionSourceFiltersSchema = z.object({
  category: z.object({
    param: paramName,
    default: z.string().max(64).optional(),
    mediaDefaults: z.object({
      video: z.string().max(64).optional(),
      comic: z.string().max(64).optional(),
      novel: z.string().max(64).optional(),
    }).strict().optional(),
    options: z.array(SourceFilterOptionSchema).min(1).max(40),
  }).strict().optional(),
  order: z.object({
    param: paramName,
    default: z.string().max(64).optional(),
    options: z.array(SourceFilterOptionSchema).min(1).max(16),
  }).strict().optional(),
  team: z.object({
    param: paramName,
    label: text(60).optional(),
  }).strict().optional(),
}).strict();
export type AcquisitionSourceFilters = z.infer<typeof AcquisitionSourceFiltersSchema>;

export const SourceExtractSpecSchema = z.object({
  selector,
  attr: z.string().trim().min(1).max(40).regex(/^[a-zA-Z][a-zA-Z0-9:_-]*$/).optional(),
  fallbackSelector: selector.optional(),
  fallbackAttr: z.string().trim().min(1).max(40).regex(/^[a-zA-Z][a-zA-Z0-9:_-]*$/).optional(),
  transform: z.enum(ACQUISITION_SOURCE_TRANSFORMS).optional(),
  param: z.string().trim().min(1).max(60).optional(),
}).strict();
export type SourceExtractSpec = z.infer<typeof SourceExtractSpecSchema>;

export const HtmlTableExtractSchema = z.object({
  rows: selector,
  nextPage: selector.optional(),
  fields: z.object({
    title: SourceExtractSpecSchema,
    magnet: SourceExtractSpecSchema,
    detailUrl: SourceExtractSpecSchema.optional(),
    publishedAt: SourceExtractSpecSchema.optional(),
    categoryLabel: SourceExtractSpecSchema.optional(),
    categoryId: SourceExtractSpecSchema.optional(),
    teamName: SourceExtractSpecSchema.optional(),
    teamId: SourceExtractSpecSchema.optional(),
    size: SourceExtractSpecSchema.optional(),
    seeders: SourceExtractSpecSchema.optional(),
    leechers: SourceExtractSpecSchema.optional(),
    completed: SourceExtractSpecSchema.optional(),
    uploader: SourceExtractSpecSchema.optional(),
  }).strict(),
}).strict();
export type HtmlTableExtract = z.infer<typeof HtmlTableExtractSchema>;

export const RssTorrentExtractSchema = z.object({
  itemTag: z.string().trim().min(1).max(40).regex(/^[a-zA-Z][a-zA-Z0-9:_-]*$/).default("item"),
  magnetFrom: z.enum(["enclosure", "description", "link"]).default("enclosure"),
  categoryIdParam: paramName.optional(),
}).strict();
export type RssTorrentExtract = z.infer<typeof RssTorrentExtractSchema>;

export const JsonApiExtractSchema = z.object({
  itemsPath: dotPath,
  hasNextPagePath: dotPath.optional(),
  fields: z.object({
    title: dotPath,
    magnet: dotPath,
    detailUrl: dotPath.optional(),
    publishedAt: dotPath.optional(),
    categoryLabel: dotPath.optional(),
    categoryId: dotPath.optional(),
    teamName: dotPath.optional(),
    teamId: dotPath.optional(),
    size: dotPath.optional(),
    seeders: dotPath.optional(),
    leechers: dotPath.optional(),
    completed: dotPath.optional(),
    uploader: dotPath.optional(),
  }).strict(),
}).strict();
export type JsonApiExtract = z.infer<typeof JsonApiExtractSchema>;

export const AcquisitionSourceSearchSchema = z.object({
  path: safeRelativePath,
  /** Optional path template for page >= 2 containing `{page}`, e.g. `/topics/list/page/{page}`. */
  pagedPath: safeRelativePath.refine((value) => value.includes("{page}"), "pagedPath must include {page}").optional(),
  /** Optional query param for page >= 2 when `pagedPath` is not used. */
  pageParam: paramName.optional(),
  queryParam: paramName,
  defaultParams: z.record(paramName, z.string().max(120)).refine((record) => Object.keys(record).length <= 8, "at most 8 defaultParams are allowed").optional(),
  headers: SafeHeadersSchema.optional(),
  maxPages: z.number().int().min(1).max(100).default(50),
}).strict();
export type AcquisitionSourceSearch = z.infer<typeof AcquisitionSourceSearchSchema>;

export const AcquisitionSourceFileSchema = z.object({
  format: z.literal(ACQUISITION_SOURCE_FORMAT),
  id: slug,
  name: text(80),
  description: z.string().max(300).default(""),
  baseUrl: SourceHttpsUrlSchema,
  hosts: z.array(SourceHostSchema).min(1).max(8),
  allowCustomBaseUrl: z.boolean().default(false),
  adapter: z.enum(ACQUISITION_SOURCE_ADAPTERS),
  search: AcquisitionSourceSearchSchema,
  filters: AcquisitionSourceFiltersSchema.default({}),
  html: HtmlTableExtractSchema.optional(),
  rss: RssTorrentExtractSchema.optional(),
  json: JsonApiExtractSchema.optional(),
}).strict().superRefine((file, ctx) => {
  let baseHost = "";
  try { baseHost = new URL(file.baseUrl).hostname.toLowerCase(); } catch { /* validated above */ }
  if (baseHost && !file.hosts.includes(baseHost)) {
    ctx.addIssue({ code: "custom", message: "the baseUrl host is not listed in hosts", path: ["baseUrl"] });
  }
  if (new Set(file.hosts).size !== file.hosts.length) {
    ctx.addIssue({ code: "custom", message: "a host is listed twice", path: ["hosts"] });
  }
  if (file.adapter === "html-table@1" && !file.html) {
    ctx.addIssue({ code: "custom", message: "html-table@1 requires an html extraction block", path: ["html"] });
  }
  if (file.adapter === "rss-torrent@1" && !file.rss) {
    ctx.addIssue({ code: "custom", message: "rss-torrent@1 requires an rss extraction block", path: ["rss"] });
  }
  if (file.adapter === "json-api@1" && !file.json) {
    ctx.addIssue({ code: "custom", message: "json-api@1 requires a json extraction block", path: ["json"] });
  }
});
export type AcquisitionSourceFile = z.infer<typeof AcquisitionSourceFileSchema>;

/** Reads a declarative acquisition source file's bytes: size cap, UTF-8 JSON, and strict schema validation. */
export function parseAcquisitionSourceFile(bytes: Uint8Array): { ok: true; file: AcquisitionSourceFile } | { ok: false; problem: string } {
  if (bytes.length > ACQUISITION_SOURCE_MAX_BYTES) return { ok: false, problem: "the source file is larger than 64 KiB" };
  let json: unknown;
  try { json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return { ok: false, problem: "the source file is not JSON" }; }
  const parsed = AcquisitionSourceFileSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, problem: `${issue?.path.join(".") || "file"}: ${issue?.message ?? "not valid"}`.slice(0, 300) };
  }
  return { ok: true, file: parsed.data };
}

/** Strips trailing `/` characters in linear O(n) time without backtracking regexes. */
export function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return end === value.length ? value : value.slice(0, end);
}

/** Validates an owner-configured mirror baseUrl (trimmed origin/path, public HTTPS host, no credentials). */
export function normalizeCustomSourceBaseUrl(raw: string): { ok: true; url: string; host: string } | { ok: false; problem: string } {
  const trimmed = stripTrailingSlashes(raw.trim());
  if (!trimmed) return { ok: false, problem: "baseUrl cannot be empty" };
  const check = SourceHttpsUrlSchema.safeParse(trimmed);
  if (!check.success) return { ok: false, problem: check.error.issues[0]?.message ?? "invalid baseUrl" };
  const parsed = new URL(trimmed);
  return { ok: true, url: `${parsed.origin}${stripTrailingSlashes(parsed.pathname)}`, host: parsed.hostname.toLowerCase() };
}

/** Reference identifying one acquisition source: `<plugin id>/<source id>`. */
export const sourceRef = (pluginId: string, sourceId: string): string => `${pluginId}/${sourceId}`;
export function splitSourceRef(ref: string): { pluginId: string; sourceId: string } | null {
  const at = ref.lastIndexOf("/");
  return at > 0 && at < ref.length - 1 ? { pluginId: ref.slice(0, at), sourceId: ref.slice(at + 1) } : null;
}

// --------------------------------------------------------------------------------------------------------- DTOs & inputs

export type AcquisitionSubtitleTag = "chs" | "cht" | "bilingual" | "softsub" | "hardsub" | "raw";
export type AcquisitionCodecTag = "HEVC" | "AVC" | "10bit" | "BDRip" | "WebRip";
export type AcquisitionResolution = "2160P" | "1080P" | "720P";

export type AcquisitionSourceFacets = {
  fansub: string | null;
  resolution: AcquisitionResolution | null;
  subtitles: AcquisitionSubtitleTag[];
  container: "MKV" | "MP4" | null;
  tags: AcquisitionCodecTag[];
  isBatch: boolean;
  episode: number | null;
  /** Simplified-normalized lowercase text for S2T/T2S-insensitive client-side filtering. */
  normalizedTitle: string;
  /** Traditional-normalized lowercase text for bidirectional S2T/T2S client-side filtering. */
  normalizedTitleTrad?: string;
};

export type AcquisitionSearchItem = {
  id: string;
  sourceRef: string;
  title: string;
  magnet: string;
  infoHash: string | null;
  detailUrl: string | null;
  publishedAt: string | null;
  publishedLabel: string | null;
  categoryId: string | null;
  categoryLabel: string | null;
  teamId: string | null;
  teamName: string | null;
  sizeText: string | null;
  sizeBytes: number | null;
  seeders: number | null;
  leechers: number | null;
  completed: number | null;
  uploader: string | null;
  facets: AcquisitionSourceFacets;
};

export type AcquisitionSourceDescriptor = {
  ref: string;
  pluginId: string;
  sourceId: string;
  name: string;
  description: string;
  adapter: AcquisitionSourceAdapter;
  defaultBaseUrl: string;
  baseUrl: string;
  customBaseUrl: string | null;
  allowCustomBaseUrl: boolean;
  hosts: string[];
  filters: AcquisitionSourceFilters;
};

export type AcquisitionSearchResult = {
  sourceRef: string;
  sourceName: string;
  query: string;
  page: number;
  hasNextPage: boolean;
  browseUrl: string;
  items: AcquisitionSearchItem[];
  fetchedAt: string;
  cached: boolean;
};

const localFacets = z.object({
  fansub: z.string().max(200),
  resolution: z.enum(["", "2160P", "1080P", "720P"]),
  subtitle: z.enum(["", "chs", "cht", "bilingual", "softsub", "hardsub", "raw"]),
  container: z.enum(["", "MKV", "MP4"]),
  release: z.enum(["", "batch", "single"]),
  onlySeeded: z.boolean(),
  keyword: z.string().max(200),
  sort: z.enum(["default", "seeders", "sizeDesc", "sizeAsc", "completed"]),
}).strict();
export type LocalFacetState = z.infer<typeof localFacets>;

export const INITIAL_LOCAL_FACETS: LocalFacetState = {
  fansub: "",
  resolution: "",
  subtitle: "",
  container: "",
  release: "",
  onlySeeded: false,
  keyword: "",
  sort: "default",
};

/** Shared filter & sort over a fetched search page (zero extra network calls). */
export function applyLocalFacets(items: readonly AcquisitionSearchItem[], state: LocalFacetState): AcquisitionSearchItem[] {
  const kw = state.keyword.normalize("NFKC").trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (state.fansub && (item.teamName ?? item.facets.fansub ?? "") !== state.fansub) return false;
    if (state.resolution && item.facets.resolution !== state.resolution) return false;
    if (state.subtitle && !item.facets.subtitles.includes(state.subtitle)) return false;
    if (state.container && item.facets.container !== state.container) return false;
    if (state.release === "batch" && !item.facets.isBatch) return false;
    if (state.release === "single" && item.facets.isBatch) return false;
    if (state.onlySeeded && (item.seeders === null || item.seeders <= 0)) return false;
    if (kw) {
      const rawHit = item.title.normalize("NFKC").toLowerCase().includes(kw) || (item.teamName ?? "").normalize("NFKC").toLowerCase().includes(kw);
      const simpHit = item.facets.normalizedTitle.includes(kw);
      const tradHit = (item.facets.normalizedTitleTrad ?? "").includes(kw);
      if (!rawHit && !simpHit && !tradHit) return false;
    }
    return true;
  });

  if (state.sort === "default") return filtered;
  filtered.sort((a, b) => {
    if (state.sort === "seeders") return (b.seeders ?? -1) - (a.seeders ?? -1);
    if (state.sort === "sizeDesc") return (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1);
    if (state.sort === "sizeAsc") return (a.sizeBytes ?? Number.MAX_SAFE_INTEGER) - (b.sizeBytes ?? Number.MAX_SAFE_INTEGER);
    return (b.completed ?? -1) - (a.completed ?? -1);
  });
  return filtered;
}

const destination = z.object({
  pathId: z.string().min(1).max(256), subdir: z.string().max(200), workId: z.string().min(1).max(256).optional(),
}).strict();
export type DownloadDestination = z.infer<typeof destination>;
export const SubscriptionRuleSchema = destination.extend({
  name: z.string().trim().min(1).max(200),
  sourceRef: z.string().min(3).max(140),
  query: z.string().trim().min(1).max(200),
  category: z.string().max(64), order: z.string().max(64),
  teamId: z.string().max(64), teamName: z.string().max(100),
  filters: localFacets,
  exclude: z.string().max(200),
  start: z.number().int().nonnegative().max(8640000000000000),
  end: z.number().int().positive().max(8640000000000000).nullable(),
  interval: z.number().int().min(5).max(1440),
  files: z.enum(["all", "video", "media", "custom"]),
  fileInclude: z.string().max(200), fileExclude: z.string().max(200),
}).refine((rule) => rule.end === null || rule.start < rule.end, { message: "结束时间应晚于开始时间" });
export type SubscriptionRule = z.infer<typeof SubscriptionRuleSchema>;
export type DownloadSubscription = {
  id: string;
  rule: SubscriptionRule;
  enabled: boolean;
  lastCheck: number | null;
  nextCheck: number | null;
  error: string | null;
  checking: boolean;
  history: Array<{ at: number; title: string; outcome: string; jobId?: string }>;
};
export type DownloadPreview = {
  id: string; name: string; infoHash: string;
  entries: import("./acquisition.ts").AcquisitionEntryView[];
};
const id = z.string().min(1).max(128);
export const AcquisitionSourceCommandInputs = {
  "acquisition.preview": z.object({
    id, magnet: z.string().min(8).max(8192).optional(), pathHandle: z.string().min(1).max(256).optional(),
  }).strict().refine((input) => Boolean(input.magnet) !== Boolean(input.pathHandle)),
  "acquisition.discard": z.object({ id }).strict(),
  "acquisition.refreshTrackers": z.object({
    urls: z.array(z.url({ protocol: /^https$/ }).max(512).refine(value => {
      const url = new URL(value);
      return !url.username && !url.password && !url.search && !url.hash;
    })).max(10),
  }).strict(),
  "acquisition.space": z.object({ pathId: destination.shape.pathId }).strict(),
  "acquisition.confirm": destination.extend({
    id, indexes: z.array(z.number().int().nonnegative()).min(1).max(100_000),
    sourceId: z.string().max(140).optional(), externalRef: z.string().max(512).optional(),
    externalUrl: z.string().max(2048).regex(/^https?:\/\//i).optional(),
  }),
  "acquisition.subscriptions": z.object({}).strict(),
  "acquisition.testRule": z.object({ rule: SubscriptionRuleSchema }).strict(),
  "acquisition.saveRule": z.object({ id: id.optional(), rule: SubscriptionRuleSchema }).strict(),
  "acquisition.manageRule": z.object({ id, action: z.enum(["pause", "resume", "delete", "check"]) }).strict(),
  /** Enabled acquisition sources and their declarative filter schemas + active baseUrl settings. */
  "acquisition.sources": z.object({}).strict(),
  /** Searches an enabled acquisition source with server-side filters and pagination. */
  "acquisition.search": z.object({
    sourceRef: z.string().min(3).max(140),
    query: z.string().max(200).default(""),
    category: z.string().max(64).optional(),
    order: z.string().max(64).optional(),
    teamId: z.string().max(64).optional(),
    page: z.number().int().min(1).max(100).default(1),
    bypassCache: z.boolean().optional(),
  }).strict(),
  /** Sets or clears an owner-approved custom mirror baseUrl for a source that allows it. */
  "acquisition.setSourceConfig": z.object({
    sourceRef: z.string().min(3).max(140),
    customBaseUrl: z.string().max(2048).nullable(),
  }).strict(),
};
