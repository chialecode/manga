import { codePointLength, codePointLengthRange } from "./text.ts";

/** Hard cap on split chapters so pathological/adversarial files fall back cleanly to a single body part. */
export const MAX_TXT_CHAPTERS = 10_000;
const MAX_HEADING_CODE_POINTS = 60;

export type TxtChapterPart = {
  id: string;
  title?: string;
  normalized: string;
  kind: "text";
  parserVersion: string;
  index?: number;
  /** Starting code-point offset of this part in the unsplit normalized text, used for legacy "body" progress migration. */
  sourceOffset?: number;
};

export type TxtChapterSplit = {
  parts: TxtChapterPart[];
  toc: Array<{ label: string; partId: string }>;
  chaptered: boolean;
};

type HeadingMatch = {
  heading: string;
  normKey: string;
  markerKey: string;
  isVolume: boolean;
};

type CandidateHeading = HeadingMatch & {
  lineStart: number;
  lineEnd: number;
  hasBody: boolean;
};

const CN_NUMBER = "[零〇一二三四五六七八九十百千万两兩壹贰叁肆伍陆柒捌玖拾佰仟0-9０-９]{1,12}";
const CN_CHAPTER_RE = new RegExp(
  `^(?:[【\\[]\\s*)?(?:正文(?:卷|篇)?\\s+)?(第${CN_NUMBER}([章节回卷部篇集话話折幕]))(\\s*[\\]】])?`,
);
const CN_SUBCHAPTER_RE = /第[零〇一二三四五六七八九十百千万两兩0-9０-９]{1,12}[章节回]/;
const CN_VOL_SHORT_RE = /^(?:[【\[]\s*)?(卷[零〇一二三四五六七八九十百千万两兩0-9０-９]{1,8})(\s*[\]】])?(?=$|[\s\u3000\u00a0:：、·\-—–_.])/;
const CN_SPECIAL_RE = /^(?:[【\[]\s*)?((?:序章|序幕|序言|前言|引子|楔子|终章|終章|尾声|尾聲|番外|外传|外傳|后记|後記|大结局|大結局|完本感言)(?:篇?[零〇一二三四五六七八九十百千万两兩0-9０-９]{1,6}|篇|之[零〇一二三四五六七八九十百千万两兩0-9０-９]{1,6})?|序)(\s*[\]】])?(?=$|[\s\u3000\u00a0:：、·\-—–_.()（）【】\[\]])/;
const EN_WORD_NUM = "(?:One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten|Eleven|Twelve)";
const EN_WORD_NUM_RE = new RegExp(`^${EN_WORD_NUM}$`, "i");
const EN_CHAPTER_RE = new RegExp(
  `^(?:[【\\[]\\s*)?((?:Chapter|Ch\\.|Volume|Vol\\.|Book|Part|Act|Section)\\s+(\\d{1,6}|[IVXLCDM]{1,7}|${EN_WORD_NUM}))\\b(\\s*[\\]】])?`,
  "i",
);
const EN_SPECIAL_RE = /^(?:[【\[]\s*)?((?:Prologue|Epilogue|Prelude|Interlude|Afterword|Foreword|Preface)(?:\s+\d{1,4})?)\b(\s*[\]】])?/i;

/**
 * Chinese particles, pronouns and common prose verbs that immediately follow `第X章` in narration
 * (e.g. "第一章的时候", "第一章里他死了") rather than forming a chapter title without whitespace.
 */
const CN_PROSE_START_RE = /^[的了就才都也还還很太真说說里裡中后後前时時是在有被把给給让讓从從对對向到完去来來见見看听聽写寫读讀讲講要会會能可不没沒这這那它他她我你]/;

/** Lowercase English verbs/connectors that indicate prose ("Chapter 1 was long") when no punctuation separates the title. */
const EN_PROSE_START_RE = /^(?:is|was|were|are|am|be|been|has|have|had|will|would|can|could|should|may|might|must|does|did|do|in|of|on|at|to|for|with|from|by|as|that|which|who|where|when|while|and|or|but|so|not|no|begins|starts|ends|shows|tells|introduces|contains|describes|explains|takes|makes|gives|sets|follows|opens|closes)\b/;

function isLineSpace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x3000 || code === 0x00a0 || code === 0x0b || code === 0x0c || code === 0xfeff;
}

function hasNonSpace(text: string, start: number, end: number): boolean {
  for (let index = start; index < end; index += 1) {
    const code = text.charCodeAt(index);
    if (code !== 0x0a && code !== 0x0d && !isLineSpace(code)) return true;
  }
  return false;
}

function trimEndNewlines(text: string, start: number, end: number): string {
  let last = end;
  while (last > start && text.charCodeAt(last - 1) === 0x0a) last -= 1;
  return text.slice(start, last);
}

function normalizeHeadingKey(value: string): string {
  return value
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
    .replace(/[\s\u3000\u00a0:：、·\-—–_.【】\[\]()（）]+/g, "")
    .toLowerCase();
}

function hasSentenceEndingPeriod(trimmed: string, rest: string): boolean {
  if (!trimmed.endsWith(".") || trimmed.endsWith("...")) return false;
  // Allow a bare chapter marker with a trailing dot ("Chapter 1.", "第1章.") while rejecting prose sentences.
  return rest.replace(/^[\s\]】]+/, "").length > 1;
}

function isEnglishRestValid(trimmed: string, rest: string, hasClosingBracket: boolean): boolean {
  if (!rest) return true;
  if (hasSentenceEndingPeriod(trimmed, rest)) return false;
  const body = rest.trimStart();
  if (hasClosingBracket || /^[:：\-—–.|/()（）【】\[\]]/.test(body)) return true;
  const hasLeadingSpace = body.length < rest.length && body.length > 0;
  if (!hasLeadingSpace) return false;
  return !EN_PROSE_START_RE.test(body);
}

/**
 * Determine whether a single trimmed line is a novel chapter/volume heading while guarding against
 * dialogue, narration sentences, and long prose lines.
 */
export function matchTxtHeading(trimmed: string): HeadingMatch | null {
  if (!trimmed || /[\r\n\u2028\u2029]/.test(trimmed)) return null;
  const cpLen = codePointLength(trimmed);
  if (cpLen > MAX_HEADING_CODE_POINTS) return null;
  // Dialogue, quotation, or narrative dash lines are never chapter headings.
  if (/^[“”「」『』"'‘’《〈—–…·•*#\-]/.test(trimmed)) return null;
  // Hard sentence stops and semicolons indicate body prose.
  if (/[。；;]/.test(trimmed)) return null;
  if (/[，,、:：]$/.test(trimmed)) return null;
  const quoteStart = trimmed.search(/[“「『"]/);
  if (quoteStart >= 0 && /[！？!?]/.test(trimmed.slice(quoteStart + 1))) return null;
  const commas = (trimmed.match(/[，,]/g) ?? []).length;
  if (commas > 1) return null;
  if (commas === 1 && (cpLen > 30 || /[！？!?]/.test(trimmed))) return null;
  if (trimmed.startsWith("【") && !trimmed.includes("】")) return null;
  if (trimmed.startsWith("[") && !trimmed.includes("]")) return null;

  const cnChapter = CN_CHAPTER_RE.exec(trimmed);
  if (cnChapter) {
    const marker = cnChapter[1]!;
    const unit = cnChapter[2]!;
    const hasBracketClose = Boolean(cnChapter[3]);
    const rest = trimmed.slice(cnChapter[0].length);
    if (hasSentenceEndingPeriod(trimmed, rest)) return null;
    if (rest) {
      const delimited = hasBracketClose || /^[\s\u3000\u00a0:：、·\-—–_.()（）【】\[\]《》「」『』“”]/.test(rest);
      if (!delimited) {
        // Without a separator, only 章/篇/话 allow direct titles ("第一章开端"), avoiding everyday classifiers ("第一节课", "第一部电影", "第一回见面").
        if (unit !== "章" && unit !== "篇" && unit !== "话" && unit !== "話") return null;
        if (CN_PROSE_START_RE.test(rest)) return null;
      }
    }
    const isVolume = (unit === "卷" || unit === "部" || unit === "篇") && !CN_SUBCHAPTER_RE.test(rest);
    return {
      heading: trimmed,
      normKey: normalizeHeadingKey(trimmed),
      markerKey: normalizeHeadingKey(marker),
      isVolume,
    };
  }

  const cnVol = CN_VOL_SHORT_RE.exec(trimmed);
  if (cnVol) {
    const marker = cnVol[1]!;
    const rest = trimmed.slice(cnVol[0].length);
    if (hasSentenceEndingPeriod(trimmed, rest)) return null;
    const isVolume = !CN_SUBCHAPTER_RE.test(rest);
    return {
      heading: trimmed,
      normKey: normalizeHeadingKey(trimmed),
      markerKey: normalizeHeadingKey(marker),
      isVolume,
    };
  }

  const cnSpecial = CN_SPECIAL_RE.exec(trimmed);
  if (cnSpecial) {
    const marker = cnSpecial[1]!;
    const rest = trimmed.slice(cnSpecial[0].length);
    if (hasSentenceEndingPeriod(trimmed, rest)) return null;
    return {
      heading: trimmed,
      normKey: normalizeHeadingKey(trimmed),
      markerKey: normalizeHeadingKey(marker),
      isVolume: false,
    };
  }

  const enChapter = EN_CHAPTER_RE.exec(trimmed);
  if (enChapter) {
    const marker = enChapter[1]!;
    const numToken = enChapter[2]!;
    const hasBracketClose = Boolean(enChapter[3]);
    const rest = trimmed.slice(enChapter[0].length);
    const isDigits = /^\d+$/.test(numToken);
    const isWordNum = EN_WORD_NUM_RE.test(numToken);
    // Roman numerals must be uppercase to avoid matching lowercase words like "i" or "mix".
    if (!isDigits && !isWordNum && !/^[IVXLCDM]+$/.test(numToken)) return null;
    if (!isEnglishRestValid(trimmed, rest, hasBracketClose)) return null;
    return {
      heading: trimmed,
      normKey: normalizeHeadingKey(trimmed),
      markerKey: normalizeHeadingKey(marker),
      isVolume: /^(?:Volume|Vol\.|Book|Part)\b/i.test(marker),
    };
  }

  const enSpecial = EN_SPECIAL_RE.exec(trimmed);
  if (enSpecial) {
    const marker = enSpecial[1]!;
    const hasBracketClose = Boolean(enSpecial[2]);
    const rest = trimmed.slice(enSpecial[0].length);
    if (!isEnglishRestValid(trimmed, rest, hasBracketClose)) return null;
    return {
      heading: trimmed,
      normKey: normalizeHeadingKey(trimmed),
      markerKey: normalizeHeadingKey(marker),
      isVolume: false,
    };
  }

  return null;
}

/**
 * Filter out Table-of-Contents heading runs and empty duplicate headings that appear before the real chapter body.
 * Skipped lines stay in the preceding section (usually the preamble) so zero text is ever lost.
 */
function filterTocDuplicates(candidates: CandidateHeading[]): CandidateHeading[] {
  if (candidates.length < 2) return candidates;
  const lastBodyByNorm = new Map<string, number>();
  const lastBodyByMarker = new Map<string, number>();
  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i]!;
    if (!item.hasBody) continue;
    lastBodyByNorm.set(item.normKey, i);
    lastBodyByMarker.set(item.markerKey, i);
  }
  const drop = new Set<number>();
  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i]!;
    if (!item.hasBody && (lastBodyByNorm.get(item.normKey) ?? -1) > i) {
      drop.add(i);
    }
  }
  // Drop contiguous runs of >= 2 empty non-volume headings (e.g. a top-of-file TOC listing bare "第一章\n第二章")
  // whenever at least one of those markers appears later with actual chapter body text.
  let runStart = -1;
  for (let i = 0; i <= candidates.length; i += 1) {
    const item = candidates[i];
    const inEmptyRun = Boolean(item && !item.hasBody && !item.isVolume);
    if (inEmptyRun) {
      if (runStart < 0) runStart = i;
      continue;
    }
    if (runStart >= 0 && i - runStart >= 2) {
      let repeatsLater = false;
      for (let k = runStart; k < i; k += 1) {
        if ((lastBodyByMarker.get(candidates[k]!.markerKey) ?? -1) >= i) {
          repeatsLater = true;
          break;
        }
      }
      if (repeatsLater) {
        for (let k = runStart; k < i; k += 1) drop.add(k);
      }
    }
    runStart = -1;
  }
  return drop.size ? candidates.filter((_, index) => !drop.has(index)) : candidates;
}

/**
 * Split normalized TXT content into chapter parts and a matching TOC.
 * Falls back to a single `{ id: "body" }` part ("正文") when no chapter headings exist or when headings exceed the safety cap.
 */
export function splitTxtChapters(normalized: string, parserVersion: string): TxtChapterSplit {
  const rawMatches: Array<{ lineStart: number; lineEnd: number } & HeadingMatch> = [];
  let cursor = 0;
  const totalLen = normalized.length;
  while (cursor <= totalLen) {
    const nl = normalized.indexOf("\n", cursor);
    const lineEnd = nl < 0 ? totalLen : nl;
    let trimStart = cursor;
    while (trimStart < lineEnd && isLineSpace(normalized.charCodeAt(trimStart))) trimStart += 1;
    let trimEnd = lineEnd;
    while (trimEnd > trimStart && isLineSpace(normalized.charCodeAt(trimEnd - 1))) trimEnd -= 1;
    if (trimEnd > trimStart && trimEnd - trimStart <= MAX_HEADING_CODE_POINTS * 2) {
      const matched = matchTxtHeading(normalized.slice(trimStart, trimEnd));
      if (matched) rawMatches.push({ ...matched, lineStart: cursor, lineEnd });
    }
    if (nl < 0) break;
    cursor = nl + 1;
  }

  const candidates: CandidateHeading[] = rawMatches.map((item, index) => {
    const nextStart = index + 1 < rawMatches.length ? rawMatches[index + 1]!.lineStart : totalLen;
    return {
      ...item,
      hasBody: hasNonSpace(normalized, item.lineEnd, nextStart),
    };
  });
  const surviving = filterTocDuplicates(candidates);

  if (surviving.length === 0 || surviving.length > MAX_TXT_CHAPTERS) {
    return {
      parts: [{ id: "body", normalized, kind: "text", parserVersion }],
      toc: [{ label: "正文", partId: "body" }],
      chaptered: false,
    };
  }

  const firstStart = surviving[0]!.lineStart;
  const hasPreamble = hasNonSpace(normalized, 0, firstStart);
  if (surviving.length === 1 && !hasPreamble) {
    const heading = surviving[0]!.heading;
    return {
      parts: [{ id: "body", title: heading, normalized, kind: "text", parserVersion, index: 0, sourceOffset: 0 }],
      toc: [{ label: heading, partId: "body" }],
      chaptered: true,
    };
  }

  const parts: TxtChapterPart[] = [];
  let utf16Pos = 0;
  let cpPos = 0;
  const offsetAt = (targetUtf16: number): number => {
    if (targetUtf16 > utf16Pos) {
      cpPos += codePointLengthRange(normalized, utf16Pos, targetUtf16);
      utf16Pos = targetUtf16;
    }
    return cpPos;
  };

  if (hasPreamble) {
    parts.push({
      id: "ch-0",
      title: "前言",
      normalized: trimEndNewlines(normalized, 0, firstStart),
      kind: "text",
      parserVersion,
      index: 0,
      sourceOffset: 0,
    });
  }

  for (let index = 0; index < surviving.length; index += 1) {
    const item = surviving[index]!;
    const endUtf16 = index + 1 < surviving.length ? surviving[index + 1]!.lineStart : totalLen;
    const sourceOffset = offsetAt(item.lineStart);
    parts.push({
      id: `ch-${index + 1}`,
      title: item.heading,
      normalized: trimEndNewlines(normalized, item.lineStart, endUtf16),
      kind: "text",
      parserVersion,
      index: parts.length,
      sourceOffset,
    });
  }

  return {
    parts,
    toc: parts.map((part) => ({ label: part.title ?? part.id, partId: part.id })),
    chaptered: true,
  };
}

type PartSpan = { id: string; start: number; end: number; length: number };

function partSpansOf(parts: Array<{ id: string; normalized: string; kind?: string; sourceOffset?: number }>): PartSpan[] {
  const textParts = parts.filter((part) => (part.kind ?? "text") === "text");
  if (!textParts.length) return [];
  const hasExplicitOffsets = textParts.every((part) => typeof part.sourceOffset === "number" && part.sourceOffset >= 0);
  const spans: PartSpan[] = [];
  let cursor = 0;
  for (const part of textParts) {
    const length = codePointLength(part.normalized);
    const start = hasExplicitOffsets ? part.sourceOffset! : cursor;
    spans.push({ id: part.id, start, end: start + length, length });
    cursor = start + length + 1;
  }
  return spans;
}

/**
 * Map a legacy single-part `"body"` code-point range onto chapter-split TXT parts.
 * Returns `null` when the offset falls outside the new document's bounds so callers never guess.
 */
export function mapLegacyBodyRange(
  parts: Array<{ id: string; normalized: string; kind?: string; sourceOffset?: number }>,
  range: { start: number; end: number },
): { partId: string; range: { start: number; end: number } } | null {
  const spans = partSpansOf(parts);
  if (!spans.length) return null;
  const docEnd = spans[spans.length - 1]!.end;
  if (range.start < 0 || range.start > docEnd) return null;
  for (let index = 0; index < spans.length; index += 1) {
    const span = spans[index]!;
    if (range.start >= span.start && range.start < span.end) {
      const localStart = range.start - span.start;
      const localEnd = Math.min(span.length, Math.max(localStart, range.end - span.start));
      return { partId: span.id, range: { start: localStart, end: localEnd } };
    }
    if (range.start < span.start) {
      // Fell inside trimmed blank lines right before this chapter: snap cleanly to the chapter start.
      const localEnd = range.end > span.start ? Math.min(span.length, range.end - span.start) : 0;
      return { partId: span.id, range: { start: 0, end: Math.max(0, localEnd) } };
    }
  }
  const last = spans[spans.length - 1]!;
  return { partId: last.id, range: { start: last.length, end: last.length } };
}

/** Split legacy single-part `"body"` consumed progress ranges across chapter-split TXT parts. */
export function migrateLegacyBodyConsumed(
  ranges: Array<{ partId?: string; start: number; end: number }>,
  parts: Array<{ id: string; normalized: string; kind?: string; sourceOffset?: number }>,
): Array<{ partId?: string; start: number; end: number }> {
  if (parts.some((part) => part.id === "body")) return ranges;
  const spans = partSpansOf(parts);
  if (!spans.length) return ranges;
  const out: Array<{ partId?: string; start: number; end: number }> = [];
  for (const range of ranges) {
    if (range.partId && range.partId !== "body") {
      out.push(range);
      continue;
    }
    const rStart = Math.min(range.start, range.end);
    const rEnd = Math.max(range.start, range.end);
    for (const span of spans) {
      const lo = Math.max(rStart, span.start);
      const hi = Math.min(rEnd, span.end);
      if (hi > lo) {
        out.push({ partId: span.id, start: lo - span.start, end: hi - span.start });
      }
    }
  }
  return out;
}
