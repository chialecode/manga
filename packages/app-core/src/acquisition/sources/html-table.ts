import { parseHTML } from "linkedom";
import type {
  AcquisitionSearchItem,
  AcquisitionSourceFile,
  SourceExtractSpec,
} from "@manga/contracts";
import { extractFacets } from "./facets.ts";
import {
  applyExtractTransform,
  cleanText,
  parseCountInt,
  parseSizeToBytes,
  parseUtc8Datetime,
  resolveSafeUrl,
  sanitizeMagnetUri,
} from "./transforms.ts";

const MAX_ITEMS_PER_PAGE = 200;

type DomNode = {
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): DomNode | null;
  querySelectorAll(selector: string): Iterable<DomNode>;
};

function readRawField(row: DomNode, spec: SourceExtractSpec): string {
  const pick = (sel: string, attr?: string): string => {
    const node = sel === ":self" ? row : row.querySelector(sel);
    if (!node) return "";
    const raw = attr ? node.getAttribute(attr) : node.textContent;
    return raw ?? "";
  };
  const primary = pick(spec.selector, spec.attr);
  if (cleanText(primary, 2048)) return primary;
  if (spec.fallbackSelector) return pick(spec.fallbackSelector, spec.fallbackAttr ?? spec.attr);
  return "";
}

function extractField(
  row: DomNode,
  spec: SourceExtractSpec | undefined,
  context: { baseUrl: string; allowHttp: boolean },
): string {
  if (!spec) return "";
  const raw = readRawField(row, spec);
  if (!raw) return "";
  return applyExtractTransform(raw, spec, context);
}

function isEmptyResultMessage(text: string) {
  const message = text.replace(/\s+/g, "");
  const noMatches = /(?:[没沒]有|[无無]|未找到|未搜[索尋]到|找不到|查[无無])[^。！？<>]{0,40}(?:[資资]源|[種种]子|[結结]果|[資资]料|[記记][錄录]|主[題题]|[內内]容)/;
  return noMatches.test(message) || /noresults|(?:^|\D)0(?:results|[條条個个筆笔](?:[資资]源|[結结]果|[記记][錄录]))/i.test(message);
}

function detectNextPage(document: DomNode, selector: string | undefined, currentPage: number): boolean {
  if (!selector) return false;
  for (const node of document.querySelectorAll(selector)) {
    const href = node.getAttribute("href") ?? "";
    const text = cleanText(node.textContent, 80);
    const pageFromPath = /\/page\/(\d+)/i.exec(href);
    const pageFromQuery = /[?&](?:page|p)=(\d+)/i.exec(href);
    const targetPage = Number(pageFromPath?.[1] ?? pageFromQuery?.[1] ?? "NaN");
    if (Number.isFinite(targetPage)) {
      if (targetPage > currentPage) return true;
      continue;
    }
    if (/下一[页頁]|next/i.test(text)) return true;
  }
  return false;
}

export type HtmlTableParseResult = {
  items: AcquisitionSearchItem[];
  hasNextPage: boolean;
  /** False when the HTML lacks both the expected list container and any known empty-list markers. */
  recognizedPage: boolean;
};

/** Parses an HTML search results page according to a declarative `html-table@1` source specification. */
export function parseHtmlTableResponse(
  html: string,
  context: {
    sourceRef: string;
    file: AcquisitionSourceFile;
    baseUrl: string;
    page: number;
    allowHttp: boolean;
  },
): HtmlTableParseResult {
  const spec = context.file.html;
  if (!spec) return { items: [], hasNextPage: false, recognizedPage: false };

  const { document } = parseHTML(html);
  const root = document as unknown as DomNode;
  const rows = Array.from(root.querySelectorAll(spec.rows)).slice(0, MAX_ITEMS_PER_PAGE);

  const batchCategoryValues = new Set(
    (context.file.filters.category?.options ?? [])
      .filter((option) => option.batch === true)
      .map((option) => option.value),
  );

  const items: AcquisitionSearchItem[] = [];
  const seen = new Set<string>();

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const title = cleanText(extractField(row, spec.fields.title, context), 400);
    const rawMagnet = readRawField(row, spec.fields.magnet);
    const parsedMagnet = sanitizeMagnetUri(rawMagnet);
    if (!title || !parsedMagnet) continue;

    const detailUrl = spec.fields.detailUrl
      ? resolveSafeUrl(readRawField(row, spec.fields.detailUrl), context.baseUrl, context.allowHttp)
      : null;

    const rawDate = spec.fields.publishedAt ? readRawField(row, spec.fields.publishedAt) : "";
    const publishedLabel = cleanText(rawDate, 64) || null;
    const publishedAt = spec.fields.publishedAt
      ? (applyExtractTransform(rawDate, spec.fields.publishedAt, context) || parseUtc8Datetime(rawDate) || null)
      : null;

    const categoryLabel = cleanText(extractField(row, spec.fields.categoryLabel, context), 60) || null;
    const categoryId = cleanText(extractField(row, spec.fields.categoryId, context), 40) || null;
    const teamName = cleanText(extractField(row, spec.fields.teamName, context), 80) || null;
    const teamId = cleanText(extractField(row, spec.fields.teamId, context), 40) || null;

    const rawSize = spec.fields.size ? cleanText(readRawField(row, spec.fields.size), 40) : "";
    const sizeText = rawSize || null;
    const sizeBytes = parseSizeToBytes(rawSize);

    const seeders = spec.fields.seeders ? parseCountInt(readRawField(row, spec.fields.seeders)) : null;
    const leechers = spec.fields.leechers ? parseCountInt(readRawField(row, spec.fields.leechers)) : null;
    const completed = spec.fields.completed ? parseCountInt(readRawField(row, spec.fields.completed)) : null;
    const uploader = cleanText(extractField(row, spec.fields.uploader, context), 80) || null;

    const itemId = parsedMagnet.infoHash ?? `${context.sourceRef}:${context.page}:${index}`;
    if (seen.has(itemId)) continue;
    seen.add(itemId);

    const isBatchCategory = Boolean(categoryId && batchCategoryValues.has(categoryId));
    const facets = extractFacets({ title, teamName, isBatchCategory });

    items.push({
      id: itemId,
      sourceRef: context.sourceRef,
      title,
      magnet: parsedMagnet.magnet,
      infoHash: parsedMagnet.infoHash,
      detailUrl,
      publishedAt,
      publishedLabel,
      categoryId,
      categoryLabel,
      teamId,
      teamName,
      sizeText,
      sizeBytes,
      seeders,
      leechers,
      completed,
      uploader,
      facets,
    });
  }

  // Check whether the page structure looks like the declared site even when 0 rows matched the search query.
  const containerSelector = spec.rows.split(/\s+/)[0] ?? "";
  const hasContainer = Boolean(containerSelector && root.querySelector(containerSelector));
  // Some providers replace the entire results table with a short message. Ignore scripts,
  // templates and navigation markup, even when they occupy the first several KB of the page.
  if (!hasContainer && !rows.length) {
    for (const node of document.querySelectorAll("script, style, template, noscript")) node.remove();
  }
  const hasEmptyMarker = !hasContainer && !rows.length && isEmptyResultMessage(document.body?.textContent || document.documentElement?.textContent || "");
  const recognizedPage = items.length > 0 || hasContainer || hasEmptyMarker;
  const hasNextPage = detectNextPage(root, spec.nextPage, context.page);

  return { items, hasNextPage, recognizedPage };
}
