import { parse as parseAnimeName } from "anitomy";
import type {
  AcquisitionCodecTag,
  AcquisitionResolution,
  AcquisitionSourceFacets,
  AcquisitionSubtitleTag,
} from "@manga/contracts";
import { convertChineseVariant } from "../../voice/polish/opencc.ts";

/** Normalizes CJK/Latin text to lowercase Simplified Chinese (NFKC) for variant-insensitive filtering. */
export function normalizeSearchText(input: string): string {
  const collapsed = input.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return convertChineseVariant(collapsed, "simplified").toLowerCase();
}

/** Normalizes CJK/Latin text to lowercase Traditional Chinese (NFKC) for bidirectional S2T/T2S local filtering. */
export function normalizeSearchTextTraditional(input: string): string {
  const collapsed = input.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return convertChineseVariant(collapsed, "traditional").toLowerCase();
}

/** Converts a Simplified Chinese title to Traditional Chinese when it differs; returns null when identical. */
export function toTraditionalVariant(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const converted = convertChineseVariant(trimmed, "traditional").trim();
  return converted && converted !== trimmed ? converted : null;
}

/**
 * Builds an ordered, deduplicated list of query candidates for jumping from a work homepage to download search:
 * display title -> Traditional variant (if distinct) -> original Japanese title -> cleaned suggestedQuery -> concise aliases.
 */
export function buildWorkSearchCandidates(input: {
  title?: string | null;
  titleOriginal?: string | null;
  suggestedQuery?: string | null;
  aliases?: readonly string[] | null;
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | null | undefined) => {
    const value = (raw ?? "").replace(/\s+/g, " ").trim();
    if (!value || value.length > 120) return;
    const key = value.normalize("NFKC").toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(value);
  };

  push(input.title);
  if (input.title) push(toTraditionalVariant(input.title));
  push(input.titleOriginal);
  push(input.suggestedQuery);
  for (const alias of input.aliases ?? []) {
    if (out.length >= 6) break;
    push(alias);
  }
  return out;
}

const NON_FANSUB_BRACKET = /^(?:\d{1,4}p|4k|uhd|hevc|avc|x26[45]|h\.?26[45]|10bit|8bit|mp4|mkv|aac|flac|webrip|web-dl|bdrip|bd-?box|raw|chs|cht|gb|big5|简|繁|简繁|双语|雙語|内封|內封|内嵌|內嵌|合集|全集|\d{2,4}(?:-\d{2,4})?|\d{4})$/i;

function extractLeadingBracketGroup(title: string): string | null {
  const match = /^\s*(?:\[([^\[\]]{1,48})\]|【([^【】]{1,48})】)/.exec(title);
  const raw = (match?.[1] ?? match?.[2] ?? "").trim();
  if (!raw || NON_FANSUB_BRACKET.test(raw)) return null;
  return raw;
}

function parsePositiveEpisode(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d{1,4}(?:\.\d)?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 && value <= 2000 ? value : null;
}

function detectResolution(title: string, parsedResolution?: string): AcquisitionResolution | null {
  const combined = `${title} ${parsedResolution ?? ""}`;
  if (/(?:^|[\s[\]()【】._-])(?:2160p|4k|uhd|3840x2160)(?:$|[\s[\]()【】._-])/i.test(combined)) return "2160P";
  if (/(?:^|[\s[\]()【】._-])(?:1080[pi]|1920x1080)(?:$|[\s[\]()【】._-])/i.test(combined)) return "1080P";
  if (/(?:^|[\s[\]()【】._-])(?:720p|1280x720)(?:$|[\s[\]()【】._-])/i.test(combined)) return "720P";
  return null;
}

function detectSubtitles(title: string): AcquisitionSubtitleTag[] {
  const found = new Set<AcquisitionSubtitleTag>();
  const hasBilingual = /双语|雙語|简繁|簡繁|简日|簡日|繁日|中日|chs\s*[&+_/]\s*cht|cht\s*[&+_/]\s*chs|gb\s*[&+_/]\s*big5|big5\s*[&+_/]\s*gb|jp[ _-]?(?:sc|tc|chs|cht)|(?:sc|tc|chs|cht)[ _-]?jp/i.test(title);
  const hasChs = /简体|簡體|简中|簡中|简日|簡日|简繁|簡繁|(?<![a-z])(?:chs|gb|sc)(?![a-z])|[\[\(【_+\s/&-]简[\]\)】_+\s/&-]/i.test(title);
  const hasCht = /繁体|繁體|繁中|繁日|简繁|簡繁|(?<![a-z])(?:cht|big5|tc)(?![a-z])|[\[\(【_+\s/&-]繁[\]\)】_+\s/&-]/i.test(title);
  const hasSoftsub = /内封|內封|外挂|外掛|软字幕|軟字幕|多字幕|(?<![a-z])(?:ass|srt|sub)(?![a-z])/i.test(title);
  const hasHardsub = /内嵌|內嵌|硬字幕/i.test(title);
  const hasRaw = /生肉|无字幕|無字幕|(?<![a-z])raws?(?![a-z])/i.test(title);

  if (hasBilingual || (hasChs && hasCht)) found.add("bilingual");
  if (hasChs) found.add("chs");
  if (hasCht) found.add("cht");
  if (hasSoftsub) found.add("softsub");
  if (hasHardsub) found.add("hardsub");
  if (hasRaw && !hasChs && !hasCht && !hasBilingual) found.add("raw");
  return [...found];
}

function detectContainer(title: string): "MKV" | "MP4" | null {
  if (/(?:^|[\s[\]()【】._-])mkv(?:$|[\s[\]()【】._-])/i.test(title)) return "MKV";
  if (/(?:^|[\s[\]()【】._-])mp4(?:$|[\s[\]()【】._-])/i.test(title)) return "MP4";
  return null;
}

function detectCodecTags(title: string): AcquisitionCodecTag[] {
  const tags = new Set<AcquisitionCodecTag>();
  if (/(?:^|[\s[\]()【】._-])(?:hevc|x265|h\.?265)(?:$|[\s[\]()【】._-])/i.test(title)) tags.add("HEVC");
  if (/(?:^|[\s[\]()【】._-])(?:avc|x264|h\.?264)(?:$|[\s[\]()【】._-])/i.test(title)) tags.add("AVC");
  if (/(?:^|[\s[\]()【】._-])(?:10-?bit|hi10p)(?:$|[\s[\]()【】._-])/i.test(title)) tags.add("10bit");
  if (/(?:^|[\s[\]()【】._-])(?:bdrip|bd-?box|blu-?ray)(?:$|[\s[\]()【】._-])/i.test(title)) tags.add("BDRip");
  if (/(?:^|[\s[\]()【】._-])(?:webrip|web-?dl|baha|b-?global|abema)(?:$|[\s[\]()【】._-])/i.test(title)) tags.add("WebRip");
  return [...tags];
}

function detectBatch(title: string, isBatchCategory: boolean): boolean {
  if (isBatchCategory) return true;
  if (/合集|全集|全\s*\d{1,3}\s*[话話集]|(?:\[|【|\s)(?:0?1)\s*[-~～]\s*\d{2,3}(?:\s*Fin)?(?:\]|】|\s|$)/i.test(title)) return true;
  if (/(?:^|[\s[\]()【】._-])(?:batch|complete|bd-?box)(?:$|[\s[\]()【】._-])/i.test(title)) return true;
  return false;
}

function detectEpisode(title: string, parsedEpisode: number | undefined, isBatch: boolean): number | null {
  if (isBatch) return null;
  if (typeof parsedEpisode === "number" && Number.isFinite(parsedEpisode) && parsedEpisode >= 0 && parsedEpisode <= 2000) {
    return parsedEpisode;
  }
  const zh = /第\s*(\d{1,4})\s*[话話集]/.exec(title);
  if (zh) return parsePositiveEpisode(zh[1]);
  const bracket = /[\[\(【]\s*(\d{2,3})(?:v\d)?\s*[\]\)】]/i.exec(title);
  if (bracket) return parsePositiveEpisode(bracket[1]);
  const ep = /(?<![a-z0-9])E(?:P)?\s*(\d{2,3})(?:v\d)?(?![a-z0-9])/i.exec(title);
  if (ep) return parsePositiveEpisode(ep[1]);
  return null;
}

/** Extracts structured anime torrent facets from a release title using `anitomy` plus Chinese fansub rules. */
export function extractFacets(input: {
  title: string;
  teamName?: string | null;
  isBatchCategory?: boolean;
}): AcquisitionSourceFacets {
  const title = input.title.trim();
  type AnitomyParsed = { group?: string; video?: { resolution?: string }; episode?: { number?: number } };
  let parsed: AnitomyParsed | null = null;
  try {
    parsed = parseAnimeName(title) as AnitomyParsed;
  } catch {
    parsed = null;
  }
  const anitomyGroup = typeof parsed?.group === "string" && !NON_FANSUB_BRACKET.test(parsed.group) ? parsed.group.trim() : null;
  const fansub = (input.teamName?.trim() || null) ?? extractLeadingBracketGroup(title) ?? anitomyGroup;
  const isBatch = detectBatch(title, input.isBatchCategory === true);
  const resolution = detectResolution(title, typeof parsed?.video?.resolution === "string" ? parsed.video.resolution : undefined);
  const subtitles = detectSubtitles(title);
  const container = detectContainer(title);
  const tags = detectCodecTags(title);
  const episode = detectEpisode(title, parsed?.episode?.number, isBatch);
  const combined = fansub ? `${title} ${fansub}` : title;
  const normalizedTitle = normalizeSearchText(combined);
  const normalizedTitleTrad = normalizeSearchTextTraditional(combined);
  return { fansub, resolution, subtitles, container, tags, isBatch, episode, normalizedTitle, normalizedTitleTrad };
}
