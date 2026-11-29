import { formatClockMs } from "./lib/format.ts";
import type { NoteSourceMeta } from "./lib/types.ts";

export type SlashCommandId =
  | "heading1"
  | "heading2"
  | "heading3"
  | "bulletList"
  | "orderedList"
  | "quote"
  | "code"
  | "plaintext"
  | "screenshot"
  | "embed";

export type SlashCommand = {
  id: SlashCommandId;
  label: string;
  aliases: readonly string[];
  group: "block" | "insert";
};

export type SlashLabels = {
  heading1: string;
  heading2: string;
  heading3: string;
  bulletList: string;
  orderedList: string;
  quote: string;
  code: string;
  plaintext: string;
  screenshot?: string;
  embed?: string;
};

/** Builds the `/` slash command catalog with localized labels plus English & pinyin search aliases. */
export function buildSlashCommands(labels: SlashLabels): SlashCommand[] {
  const items: SlashCommand[] = [
    { id: "heading1", label: labels.heading1, aliases: ["h1", "heading1", "title", "biaoti", "biaoti1", "yiji"], group: "block" },
    { id: "heading2", label: labels.heading2, aliases: ["h2", "heading2", "biaoti", "biaoti2", "erji"], group: "block" },
    { id: "heading3", label: labels.heading3, aliases: ["h3", "heading3", "biaoti", "biaoti3", "sanji"], group: "block" },
    { id: "bulletList", label: labels.bulletList, aliases: ["ul", "list", "bullet", "liebiao", "wuxu"], group: "block" },
    { id: "orderedList", label: labels.orderedList, aliases: ["ol", "ordered", "num", "number", "liebiao", "youxu", "bianhao"], group: "block" },
    { id: "quote", label: labels.quote, aliases: ["quote", "blockquote", "yinyong"], group: "block" },
    { id: "code", label: labels.code, aliases: ["code", "fence", "daima"], group: "block" },
    { id: "plaintext", label: labels.plaintext, aliases: ["plain", "plaintext", "text", "chunwenben", "wenben"], group: "block" },
  ];
  if (labels.screenshot) {
    items.push({ id: "screenshot", label: labels.screenshot, aliases: ["screenshot", "shot", "image", "img", "jietu", "tupian"], group: "insert" });
  }
  if (labels.embed) {
    items.push({ id: "embed", label: labels.embed, aliases: ["embed", "ref", "card", "qianru", "baiban", "daotu"], group: "insert" });
  }
  return items;
}

/**
 * Detects an active `/` slash trigger only at block start (`^/query`) or immediately after whitespace (` /query`).
 * Never triggers inside URLs or paths like `https://example.com` or `a/b`.
 */
export function detectSlashQuery(textBeforeCaret: string): { startOffset: number; query: string } | null {
  const match = /(?:^|\s)\/([^\s/]*)$/.exec(textBeforeCaret);
  if (!match) return null;
  const slashAt = textBeforeCaret.lastIndexOf("/");
  if (slashAt < 0) return null;
  return { startOffset: slashAt, query: match[1] ?? "" };
}

/** Filters slash commands by case-insensitive substring match against localized label and English/pinyin aliases. */
export function filterSlashCommands(commands: readonly SlashCommand[], query: string): SlashCommand[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...commands];
  return commands.filter((cmd) => cmd.label.toLowerCase().includes(needle) || cmd.aliases.some((alias) => alias.includes(needle)));
}

/**
 * Formats a compact clickable source/timestamp badge label for an anchored note block, e.g.:
 * - Video: `相反的你和我 · 第 3 集 · 12:34` (or `12:34–12:50`)
 * - Comic: `合成漫画 · 第 12 页`
 * - Novel: `合成小说 · 选区`
 */
export function formatNoteSourceBadge(
  source: NoteSourceMeta | undefined,
  options: { fallback: string; pageLabel: (page: number) => string; selectionLabel: string },
): string {
  if (!source) return options.fallback;
  let position = "";
  try {
    const locator = JSON.parse(source.locator) as { kind?: string; startMs?: number; endMs?: number };
    if (locator.kind === "temporal" && typeof locator.startMs === "number") {
      const start = formatClockMs(locator.startMs);
      position = typeof locator.endMs === "number" && locator.endMs > locator.startMs
        ? `${start}–${formatClockMs(locator.endMs)}`
        : start;
    } else if (locator.kind === "image" && typeof source.pageNumber === "number" && source.pageNumber > 0) {
      position = options.pageLabel(source.pageNumber);
    } else if (locator.kind === "text") {
      position = options.selectionLabel;
    }
  } catch {
    // Keep position blank if locator JSON is unreadable.
  }
  const titlePart = source.resourceTitle?.trim() || source.workTitle?.trim() || "";
  const parts = [titlePart, position].filter(Boolean);
  return parts.length ? parts.join(" · ") : options.fallback;
}
