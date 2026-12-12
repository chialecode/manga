import { DOMParser } from "linkedom";
import type { AcquisitionSearchItem, AcquisitionSourceFile } from "@manga/contracts";
import { extractFacets } from "./facets.ts";
import {
  cleanText,
  extractPathAfter,
  parseRfc2822Datetime,
  resolveSafeUrl,
  sanitizeMagnetUri,
} from "./transforms.ts";

const MAX_RSS_ITEMS = 200;

type XmlNode = {
  textContent: string | null;
  getAttribute(name: string): string | null;
  getElementsByTagName(name: string): Iterable<XmlNode>;
};

function firstChildText(parent: XmlNode, tag: string): string {
  for (const node of parent.getElementsByTagName(tag)) {
    return node.textContent ?? "";
  }
  return "";
}

function firstChildNode(parent: XmlNode, tag: string): XmlNode | null {
  for (const node of parent.getElementsByTagName(tag)) return node;
  return null;
}

export type RssParseResult = {
  items: AcquisitionSearchItem[];
  recognizedFeed: boolean;
};

/** Parses an RSS 2.0 torrent feed according to a declarative `rss-torrent@1` specification. */
export function parseRssTorrentResponse(
  xml: string,
  context: {
    sourceRef: string;
    file: AcquisitionSourceFile;
    baseUrl: string;
    allowHttp: boolean;
  },
): RssParseResult {
  const spec = context.file.rss;
  if (!spec) return { items: [], recognizedFeed: false };

  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, "text/xml") as unknown as XmlNode;
  const hasRssRoot = Boolean(firstChildNode(doc, "rss") || firstChildNode(doc, "channel") || firstChildNode(doc, "feed"));
  const rawItems = Array.from(doc.getElementsByTagName(spec.itemTag)).slice(0, MAX_RSS_ITEMS);

  const batchCategoryValues = new Set(
    (context.file.filters.category?.options ?? [])
      .filter((option) => option.batch === true)
      .map((option) => option.value),
  );

  const items: AcquisitionSearchItem[] = [];
  const seen = new Set<string>();

  for (let index = 0; index < rawItems.length; index += 1) {
    const node = rawItems[index]!;
    const title = cleanText(firstChildText(node, "title"), 400);
    const enclosure = firstChildNode(node, "enclosure");
    const linkText = firstChildText(node, "link");
    const descText = firstChildText(node, "description");

    const magnetCandidates =
      spec.magnetFrom === "description"
        ? [descText, enclosure?.getAttribute("url") ?? "", linkText]
        : spec.magnetFrom === "link"
          ? [linkText, enclosure?.getAttribute("url") ?? "", descText]
          : [enclosure?.getAttribute("url") ?? "", descText, linkText];

    let parsedMagnet: { magnet: string; infoHash: string | null } | null = null;
    for (const candidate of magnetCandidates) {
      parsedMagnet = sanitizeMagnetUri(candidate);
      if (parsedMagnet) break;
    }
    if (!title || !parsedMagnet) continue;

    const detailUrl = resolveSafeUrl(linkText, context.baseUrl, context.allowHttp);
    const pubDateRaw = cleanText(firstChildText(node, "pubDate"), 80);
    const publishedAt = parseRfc2822Datetime(pubDateRaw);
    const publishedLabel = pubDateRaw || null;

    const categoryNode = firstChildNode(node, "category");
    const categoryLabel = cleanText(categoryNode?.textContent, 60) || null;
    const categoryDomain = categoryNode?.getAttribute("domain") ?? "";
    const categoryId = spec.categoryIdParam && categoryDomain
      ? extractPathAfter(categoryDomain, spec.categoryIdParam, context.baseUrl)
      : null;

    const uploader = cleanText(firstChildText(node, "author"), 80) || null;
    const lengthAttr = enclosure?.getAttribute("length");
    const lengthNum = lengthAttr && /^\d+$/.test(lengthAttr) ? Number(lengthAttr) : 0;
    const sizeBytes = Number.isSafeInteger(lengthNum) && lengthNum > 0 ? lengthNum : null;

    const itemId = parsedMagnet.infoHash ?? `${context.sourceRef}:rss:${index}`;
    if (seen.has(itemId)) continue;
    seen.add(itemId);

    const isBatchCategory = Boolean(categoryId && batchCategoryValues.has(categoryId));
    const facets = extractFacets({ title, isBatchCategory });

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
      teamId: null,
      teamName: null,
      sizeText: null,
      sizeBytes,
      seeders: null,
      leechers: null,
      completed: null,
      uploader,
      facets,
    });
  }

  return { items, recognizedFeed: hasRssRoot || items.length > 0 };
}
