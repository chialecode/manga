/**
 * Pure Bangumi subject infobox classification and staff-credit merging helpers.
 * Keeps Bangumi wiki protocol field keys and role synonym maps outside renderer UI copy.
 */

export type BangumiInfoboxItem = { key: string; value: string };

type BangumiStaffPerson = {
  name: string;
  relation: string;
  episodes?: string;
};

type BangumiStaffRow = {
  key: string;
  value: string;
  canonicalRole: string;
};

type BangumiSidebarSections = {
  extraFacts: BangumiInfoboxItem[];
  staff: BangumiStaffRow[];
};

const EXCLUDED_INFOBOX_KEYS = new Set([
  "中文名",
  "简体中文名",
  "别名",
  "copyright",
  "版权",
]);

const SIDEBAR_EXTRA_SKIP_KEYS = new Set([
  ...EXCLUDED_INFOBOX_KEYS,
  "原名",
  "日文名",
  "英文名",
]);

const EPISODE_COUNT_KEYS = new Set(["话数", "集数"]);
const VOLUME_COUNT_KEYS = new Set(["册数", "卷数", "单行本册数"]);
const RELEASE_DATE_KEYS = new Set([
  "放送开始",
  "发售日",
  "发售日期",
  "发行日期",
  "出版日期",
  "上映年度",
  "上映日期",
  "公映日期",
  "开始",
  "连载开始",
  "首播",
  "开播",
]);
const PLATFORM_KEYS = new Set(["平台", "类型", "作品类型"]);
const STUDIO_FACT_KEYS = new Set([
  "出版社",
  "出版方",
  "连载杂志",
  "连载网站",
  "连载平台",
]);
const OTHER_BASIC_FACT_KEYS = new Set([
  "放送星期",
  "播放结束",
  "结束",
  "连载结束",
  "播放电视台",
  "其他电视台",
  "电视台",
  "播出平台",
  "播放平台",
  "在线播放平台",
  "官方网站",
  "官网",
  "官方微博",
  "官方推特",
  "twitter",
  "x",
  "youtube",
  "tiktok",
  "instagram",
  "facebook",
  "b站",
  "bilibili",
  "pixiv",
  "官方博客",
  "页数",
  "片长",
  "时长",
  "单集片长",
  "价格",
  "定价",
  "isbn",
  "asin",
  "issn",
  "文库",
  "丛书",
  "地区",
  "国家/地区",
  "语言",
  "分级",
  "imdb",
  "tmdb",
  "myanimelist",
  "anilist",
  "wikipedia",
  "维基百科",
]);

const STAFF_ROLE_SYNONYMS: Record<string, string> = {
  "监督": "导演",
  "監督": "导演",
  "导演": "导演",
  "总监督": "总导演",
  "總監督": "总导演",
  "总导演": "总导演",
  "總導演": "总导演",
  "副监督": "副导演",
  "助监督": "副导演",
  "副导演": "副导演",
  "角色设计": "人物设定",
  "人物设计": "人物设定",
  "人设": "人物设定",
  "人物设定": "人物设定",
  "角色原案": "人物原案",
  "人物原案": "人物原案",
  "总作画监督": "总作画监督",
  "总作监": "总作画监督",
  "作画监督": "作画监督",
  "作监": "作画监督",
  "脚本统筹": "系列构成",
  "系列构成": "系列构成",
  "故事板": "分镜",
  "分镜": "分镜",
  "配乐": "音乐",
  "音乐": "音乐",
  "音效监督": "音响监督",
  "声音指导": "音响监督",
  "音响监督": "音响监督",
  "艺术指导": "美术监督",
  "美术监督": "美术监督",
  "拍摄监督": "摄影监督",
  "摄影监督": "摄影监督",
  "剪接": "剪辑",
  "剪辑": "剪辑",
  "制作": "製作",
  "製作": "製作",
  "制作人": "制片人",
  "制片人": "制片人",
  "企划": "企画",
  "企画": "企画",
};

const AUTHOR_EQUIVALENT_ROLES = new Set(["原作", "作者", "导演", "作画"]);
const STUDIO_EQUIVALENT_ROLES = new Set(["动画制作", "製作", "制作方"]);

export function isExcludedBangumiInfoboxKey(key: string): boolean {
  return EXCLUDED_INFOBOX_KEYS.has(key.trim().toLowerCase());
}

function canonicalStaffRole(role: string): string {
  const trimmed = role.trim();
  if (!trimmed) return "";
  return STAFF_ROLE_SYNONYMS[trimmed] ?? trimmed.toLowerCase();
}

function normalizeDateValue(raw: string): string | null {
  const text = raw.trim();
  const ymd = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(text);
  if (ymd) return `${ymd[1]}-${ymd[2]!.padStart(2, "0")}-${ymd[3]!.padStart(2, "0")}`;
  const ym = /^(\d{4})[-/.年](\d{1,2})月?$/.exec(text);
  if (ym) return `${ym[1]}-${ym[2]!.padStart(2, "0")}`;
  const year = /^(\d{4})年?$/.exec(text);
  if (year) return year[1]!;
  return null;
}

function sameDateValue(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const trimmedA = a.trim();
  const trimmedB = b.trim();
  if (!trimmedA || !trimmedB) return false;
  if (trimmedA === trimmedB) return true;
  const normA = normalizeDateValue(trimmedA);
  const normB = normalizeDateValue(trimmedB);
  return Boolean(normA && normB && normA === normB);
}

function valueTokens(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[/、,，]/)
    .map((part) => part.replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean);
}

function sameValueTokens(a: string | undefined, b: string | undefined): boolean {
  const leftSet = new Set(valueTokens(a));
  const rightSet = new Set(valueTokens(b));
  if (leftSet.size === 0 || leftSet.size !== rightSet.size) return false;
  for (const token of leftSet) {
    if (!rightSet.has(token)) return false;
  }
  return true;
}

function isBasicFactKey(lowerKey: string): boolean {
  return (
    EPISODE_COUNT_KEYS.has(lowerKey)
    || VOLUME_COUNT_KEYS.has(lowerKey)
    || RELEASE_DATE_KEYS.has(lowerKey)
    || PLATFORM_KEYS.has(lowerKey)
    || STUDIO_FACT_KEYS.has(lowerKey)
    || OTHER_BASIC_FACT_KEYS.has(lowerKey)
  );
}

function isDuplicateBasicFact(
  lowerKey: string,
  value: string,
  shownFields: {
    studio?: string;
    releaseDate?: string;
    platform?: string;
    hasEpisodeCount?: boolean;
    hasVolumeCount?: boolean;
  },
): boolean {
  if (EPISODE_COUNT_KEYS.has(lowerKey)) return Boolean(shownFields.hasEpisodeCount);
  if (VOLUME_COUNT_KEYS.has(lowerKey)) return Boolean(shownFields.hasVolumeCount);
  if (RELEASE_DATE_KEYS.has(lowerKey)) return sameDateValue(value, shownFields.releaseDate);
  if (PLATFORM_KEYS.has(lowerKey)) return sameValueTokens(value, shownFields.platform);
  if (STUDIO_FACT_KEYS.has(lowerKey)) return sameValueTokens(value, shownFields.studio);
  return false;
}

function isDuplicateHeaderCredit(
  canonicalRole: string,
  value: string,
  shownFields: { author?: string; studio?: string },
): boolean {
  if (AUTHOR_EQUIVALENT_ROLES.has(canonicalRole) && sameValueTokens(value, shownFields.author)) return true;
  if (STUDIO_EQUIVALENT_ROLES.has(canonicalRole) && sameValueTokens(value, shownFields.studio)) return true;
  return false;
}

/**
 * Splits Bangumi `infobox` entries into supplementary basic facts and staff rows, then merges grouped
 * `/persons` credits into the staff list without duplicating roles or already-shown core facts.
 */
export function partitionBangumiSidebar(input: {
  infobox: readonly BangumiInfoboxItem[];
  persons: readonly BangumiStaffPerson[];
  shownFields: {
    author?: string;
    studio?: string;
    releaseDate?: string;
    platform?: string;
    hasEpisodeCount?: boolean;
    hasVolumeCount?: boolean;
  };
}): BangumiSidebarSections {
  const extraFacts: BangumiInfoboxItem[] = [];
  const seenFactKeys = new Set<string>();
  const staff: BangumiStaffRow[] = [];
  const coveredRoles = new Set<string>();
  const infoboxStaffByRole = new Map<string, { key: string; parts: string[]; seen: Set<string> }>();

  for (const item of input.infobox) {
    if (!item || typeof item.key !== "string" || typeof item.value !== "string") continue;
    const key = item.key.trim();
    const value = item.value.trim();
    if (!key || !value) continue;
    const lowerKey = key.toLowerCase();
    if (SIDEBAR_EXTRA_SKIP_KEYS.has(lowerKey)) continue;

    if (isBasicFactKey(lowerKey)) {
      if (seenFactKeys.has(lowerKey)) continue;
      seenFactKeys.add(lowerKey);
      if (isDuplicateBasicFact(lowerKey, value, input.shownFields)) continue;
      extraFacts.push({ key, value });
      continue;
    }

    const canonicalRole = canonicalStaffRole(key);
    if (!canonicalRole) continue;
    let bucket = infoboxStaffByRole.get(canonicalRole);
    if (!bucket) {
      bucket = { key, parts: [], seen: new Set() };
      infoboxStaffByRole.set(canonicalRole, bucket);
    }
    for (const part of value.split("、").map((segment) => segment.trim()).filter(Boolean)) {
      if (!bucket.seen.has(part)) {
        bucket.seen.add(part);
        bucket.parts.push(part);
      }
    }
  }

  for (const [canonicalRole, bucket] of infoboxStaffByRole) {
    coveredRoles.add(canonicalRole);
    const value = bucket.parts.join("、");
    if (!value || isDuplicateHeaderCredit(canonicalRole, value, input.shownFields)) continue;
    staff.push({ key: bucket.key, value, canonicalRole });
  }

  // Group `/persons` rows by canonical role (preserving Bangumi order) and format `name(episodes)`.
  const grouped = new Map<string, { label: string; entries: string[]; seen: Set<string> }>();
  for (const person of input.persons) {
    if (!person || typeof person.name !== "string") continue;
    const name = person.name.trim();
    if (!name) continue;
    const relation = typeof person.relation === "string" ? person.relation.trim() : "";
    const canonicalRole = canonicalStaffRole(relation);
    const episodes = typeof person.episodes === "string" ? person.episodes.trim() : "";
    const formatted = episodes ? `${name}(${episodes})` : name;
    let bucket = grouped.get(canonicalRole);
    if (!bucket) {
      bucket = { label: relation, entries: [], seen: new Set() };
      grouped.set(canonicalRole, bucket);
    }
    if (!bucket.seen.has(formatted)) {
      bucket.seen.add(formatted);
      bucket.entries.push(formatted);
    }
  }

  for (const [canonicalRole, bucket] of grouped) {
    const value = bucket.entries.join("、");
    if (!value) continue;
    const lowerKey = bucket.label.toLowerCase();
    if (lowerKey && SIDEBAR_EXTRA_SKIP_KEYS.has(lowerKey)) continue;
    if (lowerKey && isBasicFactKey(lowerKey)) {
      if (seenFactKeys.has(lowerKey)) continue;
      seenFactKeys.add(lowerKey);
      if (isDuplicateBasicFact(lowerKey, value, input.shownFields)) continue;
      extraFacts.push({ key: bucket.label, value });
      continue;
    }
    if (canonicalRole && coveredRoles.has(canonicalRole)) continue;
    if (canonicalRole) coveredRoles.add(canonicalRole);
    if (canonicalRole && isDuplicateHeaderCredit(canonicalRole, value, input.shownFields)) continue;
    staff.push({ key: bucket.label, value, canonicalRole: canonicalRole || "__other__" });
  }

  return { extraFacts, staff };
}
