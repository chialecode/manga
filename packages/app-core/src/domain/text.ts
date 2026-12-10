import {
  MangaError,
  NORMALIZATION_V1,
  PARSER_V1,
  type TextLocator,
} from "@manga/contracts";

export const TEXT_ENCODINGS = ["auto", "utf-8", "utf-16le", "utf-16be", "gb18030", "gbk"] as const;
export type TextEncoding = (typeof TEXT_ENCODINGS)[number];
export type ResolvedTextEncoding = Exclude<TextEncoding, "auto">;

const EXPLICIT_ENCODINGS: readonly ResolvedTextEncoding[] = ["utf-8", "utf-16le", "utf-16be", "gb18030", "gbk"];

const ENCODING_LABELS: Record<ResolvedTextEncoding, string> = {
  "utf-8": "UTF-8",
  "utf-16le": "UTF-16LE",
  "utf-16be": "UTF-16BE",
  gb18030: "GB18030",
  gbk: "GBK",
};

export function codePoints(text: string): string[] {
  return [...text];
}

export function codePointLengthRange(text: string, start: number, end: number): number {
  let count = 0;
  for (let index = start; index < end; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < end) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
    }
    count += 1;
  }
  return count;
}

export function codePointLength(text: string): number {
  return codePointLengthRange(text, 0, text.length);
}

export function sliceCodePoints(text: string, start: number, end: number): string {
  let s = start;
  let e = end;
  if (s < 0 || e < 0) {
    const len = codePointLength(text);
    if (s < 0) s = Math.max(0, len + s);
    if (e < 0) e = Math.max(0, len + e);
  }
  if (e <= s || text.length === 0) return "";
  let cp = 0;
  let utf16Start = text.length;
  let utf16End = text.length;
  for (let index = 0; index < text.length; index += 1) {
    if (cp === s) utf16Start = index;
    if (cp === e) {
      utf16End = index;
      break;
    }
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
    }
    cp += 1;
  }
  if (cp === s) utf16Start = text.length;
  return utf16Start >= utf16End ? "" : text.slice(utf16Start, utf16End);
}

/** Code-point search. Callers use this instead of UTF-16 indexOf when a quote may contain an EOL or a surrogate pair. */
export function findQuoteMatches(text: string, quote: string): Array<{ start: number; end: number }> {
  const hay = codePoints(text);
  const needle = codePoints(quote);
  const matches: Array<{ start: number; end: number }> = [];
  if (!needle.length) return matches;
  for (let index = 0; index <= hay.length - needle.length; index += 1) {
    if (needle.every((char, offset) => hay[index + offset] === char)) matches.push({ start: index, end: index + needle.length });
  }
  return matches;
}

function detectBom(buffer: Uint8Array): { encoding: ResolvedTextEncoding; length: number } | null {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return { encoding: "utf-8", length: 3 };
  }
  if (buffer.length >= 4 && buffer[0] === 0x84 && buffer[1] === 0x31 && buffer[2] === 0x95 && buffer[3] === 0x33) {
    return { encoding: "gb18030", length: 4 };
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { encoding: "utf-16le", length: 2 };
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return { encoding: "utf-16be", length: 2 };
  }
  return null;
}

function matchingBomLength(buffer: Uint8Array, encoding: ResolvedTextEncoding): number {
  const detected = detectBom(buffer);
  if (!detected) return 0;
  if (detected.encoding === encoding) return detected.length;
  if (encoding === "gbk" && detected.encoding === "gb18030") return detected.length;
  return 0;
}

function decodeStrict(buffer: Uint8Array, encoding: ResolvedTextEncoding, stripBom: boolean): { text: string; bom: boolean; encoding: ResolvedTextEncoding } {
  const bomLength = stripBom ? matchingBomLength(buffer, encoding) : 0;
  const bom = bomLength > 0;
  const slice = bom ? buffer.subarray(bomLength) : buffer;
  const text = new TextDecoder(encoding, { fatal: true }).decode(slice);
  return { text, bom, encoding };
}

/**
 * Decode raw text bytes without silently replacing invalid byte sequences.
 * In `auto` mode, inspects BOMs (UTF-8, UTF-16LE, UTF-16BE, GB18030), then attempts strict UTF-8,
 * then falls back to strict GB18030 (superset of GBK and GB2312).
 */
export function decodeTextBuffer(
  buffer: Uint8Array,
  encoding: TextEncoding = "auto",
): { text: string; bom: boolean; encoding: ResolvedTextEncoding } {
  if (encoding === "auto") {
    const bom = detectBom(buffer);
    if (bom) {
      try {
        return decodeStrict(buffer, bom.encoding, true);
      } catch (error) {
        throw new MangaError(
          "VALIDATION_ERROR",
          `无法按文件头声明的 ${ENCODING_LABELS[bom.encoding]} 解码文本，请确认文件是否损坏或手动选择编码（UTF-8 / UTF-16 / GB18030 / GBK）。`,
          { cause: error, details: { encoding: "auto", detectedBom: bom.encoding, supported: EXPLICIT_ENCODINGS } },
        );
      }
    }
    try {
      return decodeStrict(buffer, "utf-8", false);
    } catch {
      try {
        return decodeStrict(buffer, "gb18030", false);
      } catch (error) {
        throw new MangaError(
          "VALIDATION_ERROR",
          "文本编码识别失败：文件不是有效的 UTF-8 或 GB18030/GBK 编码，请确认文件是否损坏或手动选择编码（UTF-8 / UTF-16 / GB18030 / GBK）。",
          { cause: error, details: { encoding: "auto", tried: ["utf-8", "gb18030"], supported: EXPLICIT_ENCODINGS } },
        );
      }
    }
  }
  try {
    return decodeStrict(buffer, encoding, true);
  } catch (error) {
    throw new MangaError(
      "VALIDATION_ERROR",
      `文本无法按 ${ENCODING_LABELS[encoding]} 解码，请确认文件编码或手动选择其他编码（UTF-8 / UTF-16 / GB18030 / GBK）。`,
      { cause: error, details: { encoding, supported: EXPLICIT_ENCODINGS } },
    );
  }
}

export function normalizeText(text: string, parserVersion = PARSER_V1): { normalized: string; parserVersion: string; bom: boolean } {
  const bom = text.charCodeAt(0) === 0xfeff;
  const withoutBom = bom ? text.slice(1) : text;
  const normalized = withoutBom.normalize("NFC").replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  return { normalized, parserVersion, bom };
}

export function createTextLocator(input: {
  partId: string;
  representationId: string;
  normalized: string;
  start: number;
  end: number;
}): TextLocator {
  return {
    kind: "text",
    partId: input.partId,
    representationId: input.representationId,
    normalizationVersion: NORMALIZATION_V1,
    range: { start: input.start, end: input.end },
    quote: { exact: sliceCodePoints(input.normalized, input.start, input.end) },
  };
}
