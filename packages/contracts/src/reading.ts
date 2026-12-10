import { z } from "zod";
import { SourceLocatorSchema } from "./location.ts";
import { DEFAULT_RAIL_PREFERENCE, RailPreferenceSchema } from "./sidebar.ts";

/**
 * What the right dock shows: flat equal-footing peer tabs (`all`, `note`, `screenshot`, `clip`, `voice`, `chat`;
 * `conversation` is retained for backward-compatible reading of persisted shell preferences and maps to `chat`).
 */
export const DOCK_TABS = ["chat", "all", "conversation", "note", "voice", "screenshot", "clip"] as const;
export type DockTab = (typeof DOCK_TABS)[number];
export const DockTabSchema = z.enum(DOCK_TABS);
/** Peer views of the dock other than live chat. */
export type DockKind = Exclude<DockTab, "chat">;

/** Contextual right-dock tab selection for a focused Rough Cut tab (independent of `dock.tab`, defaults to `"clip"`). */
export const ROUGHCUT_DOCK_TABS = ["clip", "chat"] as const;
export type RoughcutDockTab = (typeof ROUGHCUT_DOCK_TABS)[number];
export const RoughcutDockTabSchema = z.enum(ROUGHCUT_DOCK_TABS);

/** Visual shell preference. Distinct from storage-location layout (`settings.setLayout`). */
export const ShellPanelSchema = z.object({
  visible: z.boolean(),
  width: z.number().int().min(160).max(720),
}).strict();

/** Right dock shell preference: visibility, width, persisted active tab, and independent Rough Cut tab. */
export const DockPanelSchema = ShellPanelSchema.extend({
  tab: DockTabSchema.optional(),
  roughcutTab: RoughcutDockTabSchema.optional(),
}).strict();

/** Reader backgrounds: white, book yellow, eye-care green, teal and dark. Only the reading column takes the color, never the app shell. */
export const READING_THEMES = ["white", "paper", "green", "teal", "night"] as const;
export const FONT_PRESETS = ["sans", "serif", "mono"] as const;
export const READING_PAGE_MODES = ["single", "double"] as const;
export const READING_PAGE_RATIOS = ["book", "free"] as const;
/** How a reflowable book is read (A-115): page by page in a fixed frame, or one long column. */
export const READING_FLOWS = ["paged", "scroll"] as const;
/** The reader's left panel (contents, search, bookmarks; A-116). */
export const READER_PANEL_WIDTH = { min: 200, max: 480, initial: 280 } as const;

/**
 * A preset name or the family name of an installed font. The name goes into a CSS font stack, so it may not carry
 * quotes, backslashes, braces, semicolons or control characters.
 */
export const FontFamilySchema = z.string().min(1).max(64).regex(/^[^"'`\\;{}<>()\x00-\x1f]+$/, "a font family name has no quotes or markup");

/** Reader typography (READ-01): old saved values stay valid because every added field has a default. */
export const ReadingPreferenceSchema = z.object({
  measurePx: z.number().int().min(320).max(1200),
  fontSizePx: z.number().int().min(14).max(32),
  fontFamily: FontFamilySchema.default("sans"),
  lineHeight: z.number().min(1.2).max(2.4),
  /** Side padding of the reading column, independent of the measure. */
  marginPx: z.number().int().min(0).max(96).default(24),
  /** Space between paragraphs. */
  paragraphSpacingPx: z.number().int().min(0).max(40).default(0),
  theme: z.enum(READING_THEMES),
  pageMode: z.enum(READING_PAGE_MODES).default("single"),
  pageRatio: z.enum(READING_PAGE_RATIOS).default("book"),
  flow: z.enum(READING_FLOWS).default("paged"),
  panelPx: z.number().int().min(READER_PANEL_WIDTH.min).max(READER_PANEL_WIDTH.max).default(READER_PANEL_WIDTH.initial),
}).strict();

/** What the window does (A-136): its close button puts it into the tray, or closes MANGA. */
export const WindowPreferenceSchema = z.object({
  closeToTray: z.boolean(),
}).strict();

export type WindowPreference = z.infer<typeof WindowPreferenceSchema>;

/**
 * Where the quick note was dragged inside the app window, before it became a window of its own (A-149). Still read, so a saved
 * record stays valid; nothing writes it any more.
 */
export const QuickNotePositionSchema = z.object({
  x: z.number().int().min(0).max(32768),
  y: z.number().int().min(0).max(32768),
}).strict();

export type QuickNotePosition = z.infer<typeof QuickNotePositionSchema>;

/** The tool windows that pop out of the app window (A-149): 对话, 速记, the screenshot just taken, and 加入粗剪. */
export const POPOUT_KINDS = ["chat", "note", "shot", "roughcut"] as const;
export type PopoutKind = (typeof POPOUT_KINDS)[number];

/** Where a popout was left: screen pixels (negative on a screen left of or above the main one) and its size. */
export const PopoutBoundsSchema = z.object({
  x: z.number().int().min(-65536).max(65536),
  y: z.number().int().min(-65536).max(65536),
  width: z.number().int().min(160).max(16384),
  height: z.number().int().min(120).max(16384),
}).strict();

export type PopoutBounds = z.infer<typeof PopoutBoundsSchema>;

/** Each popout's last place; one never opened has none and opens beside the app window. */
export const PopoutPlacesSchema = z.object({
  chat: PopoutBoundsSchema.optional(),
  note: PopoutBoundsSchema.optional(),
  shot: PopoutBoundsSchema.optional(),
  roughcut: PopoutBoundsSchema.optional(),
}).strict();

export type PopoutPlaces = z.infer<typeof PopoutPlacesSchema>;

/**
 * The shell preference (A-94). One workspace, so one set of widths: the sidebar (projects and conversations) and the dock (the conversation on the right).
 * `lastContext` is where the person was working when the application was left: a project id, or null for "最近".
 */
export const ShellPreferenceSchema = z.object({
  version: z.literal(2),
  spoilerGuard: z.boolean(),
  sidebar: ShellPanelSchema,
  dock: DockPanelSchema,
  lastContext: z.string().min(1).max(256).nullable(),
  /** The icon rail and the settings page last visited (A-99, A-101). Version 2 was not released before these were added, so a saved record without them reads with their defaults. */
  rail: RailPreferenceSchema.default(() => structuredClone(DEFAULT_RAIL_PREFERENCE)),
  /** The window's close button (A-136); a record saved before it reads with the default, into the tray. */
  window: WindowPreferenceSchema.default(() => ({ closeToTray: true })),
  /** Where the quick note was dragged inside the window before A-149; read, never written. */
  quickNote: QuickNotePositionSchema.nullable().default(null),
  /** Where each tool window was left (A-149); a record saved before them reads with none. */
  popouts: PopoutPlacesSchema.default(() => ({})),
  reading: ReadingPreferenceSchema,
}).strict();

export type ShellPreference = z.infer<typeof ShellPreferenceSchema>;

/** What version 1 stored: two modes, each with its own columns. Read only to convert it (schema v12); nothing writes it any more. */
export const ShellPreferenceV1Schema = z.object({
  version: z.literal(1),
  mode: z.enum(["enthusiast", "creator"]),
  spoilerGuard: z.boolean(),
  layouts: z.object({
    enthusiast: z.object({ focus: z.boolean(), left: ShellPanelSchema, right: ShellPanelSchema }).strict(),
    creator: z.object({ focus: z.boolean(), left: ShellPanelSchema, right: ShellPanelSchema }).strict(),
  }).strict(),
  reading: ReadingPreferenceSchema,
}).strict();

export type ShellPreferenceV1 = z.infer<typeof ShellPreferenceV1Schema>;

/** Version 1 → 2: the columns of the entertainment mode become the sidebar and the dock; `lastContext` is set by whoever knows the projects. */
export function shellFromV1(old: ShellPreferenceV1, lastContext: string | null): ShellPreference {
  const columns = old.layouts.enthusiast;
  return {
    version: 2,
    spoilerGuard: old.spoilerGuard,
    sidebar: { visible: columns.left.visible, width: Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, columns.left.width)) },
    dock: { visible: columns.right.visible, width: Math.min(DOCK_WIDTH.max, Math.max(DOCK_WIDTH.min, columns.right.width)) },
    lastContext,
    rail: structuredClone(DEFAULT_RAIL_PREFERENCE),
    window: { closeToTray: true },
    quickNote: null,
    popouts: {},
    reading: old.reading,
  };
}

/** How wide the sidebar and the dock may be made, in pixels. */
export const SIDEBAR_WIDTH = { min: 200, max: 400, initial: 260 } as const;
export const DOCK_WIDTH = { min: 320, max: 640, initial: 360 } as const;

export const NOTE_BLOCK_TYPES = ["paragraph", "heading", "list", "quote", "code", "plaintext"] as const;
export type NoteBlockType = (typeof NOTE_BLOCK_TYPES)[number];

export const NoteBlockSchema = z.object({
  id: z.string().min(1).max(256),
  type: z.string().min(1).max(64),
  text: z.string().max(200_000),
  level: z.number().int().min(1).max(3).optional(),
  ordered: z.boolean().optional(),
  anchorId: z.string().min(1).max(256).optional(),
  /** Unknown node payload from a newer editor build; preserved verbatim instead of being dropped. */
  attrs: z.record(z.string(), z.unknown()).optional(),
}).strict();

export const NOTE_TAG_MAX = 32;

export const NoteDocumentSchema = z.object({
  schemaVersion: z.literal(2),
  blocks: z.array(NoteBlockSchema).min(1).max(500),
  tags: z.array(z.string().min(1).max(64)).max(NOTE_TAG_MAX).optional(),
}).strict();

export type NoteBlock = z.infer<typeof NoteBlockSchema>;
export type NoteDocument = z.infer<typeof NoteDocumentSchema>;

export const NoteSummarySchema = z.object({
  objectId: z.string().min(1),
  revision: z.number().int().positive(),
  title: z.string(),
  tags: z.array(z.string()),
  preview: z.string(),
  resourceId: z.string().nullable(),
  anchorId: z.string().nullable(),
  sourceStatus: z.enum(["unresolved", "linked", "missing_resource", "missing_revision"]).optional(),
  updatedAt: z.string(),
}).strict();

export type NoteSummary = z.infer<typeof NoteSummarySchema>;

export const NoteRevisionSchema = z.object({
  revision: z.number().int().positive(),
  createdAt: z.string(),
  blockCount: z.number().int().nonnegative(),
  preview: z.string(),
}).strict();

export type NoteRevision = z.infer<typeof NoteRevisionSchema>;

export const BookmarkSchema = z.object({
  id: z.string().min(1),
  resourceId: z.string().min(1),
  resourceRevisionId: z.string().min(1),
  label: z.string().max(160),
  locator: SourceLocatorSchema,
  createdAt: z.string(),
}).strict();

export type Bookmark = z.infer<typeof BookmarkSchema>;

export const ReadingStylePatchSchema = z.object({
  measurePx: z.number().int().min(320).max(1200).optional(),
  fontSizePx: z.number().int().min(14).max(32).optional(),
  fontFamily: FontFamilySchema.optional(),
  lineHeight: z.number().min(1.2).max(2.4).optional(),
  marginPx: z.number().int().min(0).max(96).optional(),
  paragraphSpacingPx: z.number().int().min(0).max(40).optional(),
  theme: z.enum(READING_THEMES).optional(),
  pageMode: z.enum(READING_PAGE_MODES).optional(),
  pageRatio: z.enum(READING_PAGE_RATIOS).optional(),
  flow: z.enum(READING_FLOWS).optional(),
  panelPx: z.number().int().min(READER_PANEL_WIDTH.min).max(READER_PANEL_WIDTH.max).optional(),
}).strict();

export type ReadingStylePatch = z.infer<typeof ReadingStylePatchSchema>;

export const DEFAULT_SHELL_PREFERENCE: ShellPreference = {
  version: 2,
  spoilerGuard: false,
  sidebar: { visible: true, width: SIDEBAR_WIDTH.initial },
  dock: { visible: true, width: DOCK_WIDTH.initial },
  lastContext: null,
  rail: structuredClone(DEFAULT_RAIL_PREFERENCE),
  window: { closeToTray: true },
  quickNote: null,
  popouts: {},
  reading: { measurePx: 680, fontSizePx: 18, fontFamily: "sans", lineHeight: 1.7, marginPx: 24, paragraphSpacingPx: 0, theme: "white", pageMode: "single", pageRatio: "book", flow: "paged", panelPx: READER_PANEL_WIDTH.initial },
};

const isObject = (value: unknown): value is Record<PropertyKey, unknown> => typeof value === "object" && value !== null;
const valueAt = (root: unknown, path: readonly PropertyKey[]): unknown => path.reduce<unknown>((node, key) => (isObject(node) ? node[key] : undefined), root);

/**
 * Reads a saved shell preference (a value from `JSON.parse`); null when it is not a version 2 record. A record a newer version wrote may
 * hold what this version does not know (going back a version after a failed update, or a dev build without the change). Instead of all of it
 * going back to the defaults: the fields it does not know are dropped, at any depth; a value it does not read inside a part (a theme or a
 * view added later) takes that field's default, or leaves its list; and a part that still does not read takes the part's default.
 */
export function readShellPreference(json: unknown): ShellPreference | null {
  const exact = ShellPreferenceSchema.safeParse(json);
  if (exact.success) return exact.data;
  if (!isObject(json) || Array.isArray(json) || json.version !== 2) return null;
  const record = structuredClone(json);
  const leaving = new Map<unknown[], number[]>();
  for (const issue of exact.error.issues) {
    if (issue.code === "unrecognized_keys") {
      const owner = valueAt(record, issue.path);
      if (isObject(owner)) for (const key of issue.keys) delete owner[key];
      continue;
    }
    // A whole part that does not read is put back below; inside a part only the one value goes.
    if (issue.path.length < 2) continue;
    const key = issue.path[issue.path.length - 1]!;
    const owner = valueAt(record, issue.path.slice(0, -1));
    if (Array.isArray(owner) && typeof key === "number") leaving.set(owner, [...(leaving.get(owner) ?? []), key]);
    else if (isObject(owner)) {
      const fallback = valueAt(DEFAULT_SHELL_PREFERENCE, issue.path);
      if (fallback === undefined) delete owner[key];
      else owner[key] = structuredClone(fallback);
    }
  }
  for (const [list, indexes] of leaving) for (const index of [...new Set(indexes)].sort((a, b) => b - a)) list.splice(index, 1);
  const parts = Object.fromEntries(Object.entries(ShellPreferenceSchema.shape).map(([key, part]) => {
    const read = part.safeParse(record[key]);
    return [key, read.success ? read.data : structuredClone(DEFAULT_SHELL_PREFERENCE[key as keyof ShellPreference])];
  }));
  const kept = ShellPreferenceSchema.safeParse(parts);
  return kept.success ? kept.data : null;
}

/** Candidate parsers are reversible adapters. `accepted` stays false until a separate decision. */
export const PARSER_CANDIDATES = [
  {
    id: "candidate:text-nfc-lf-v1",
    format: "txt",
    license: "in-repo adapter, MIT",
    offline: true,
    sourceMap: "unicode code points after NFC/LF",
    replaceable: true,
    accepted: false,
  },
  {
    id: "candidate:epub-zip-html-v1",
    format: "epub",
    license: "in-repo ZIP/HTML adapter using Node zlib; no third-party parser package",
    offline: true,
    sourceMap: "spine part id plus code points of extracted text; author CSS is not applied",
    replaceable: true,
    accepted: false,
  },
  {
    id: "candidate:mobi-palmdoc-v1",
    format: "mobi",
    license: "in-repo PalmDOC/MOBI adapter, MIT",
    offline: true,
    sourceMap: "body plus page-N parts split on page breaks; recindex and kindle:embed image references; uncompressed and PalmDOC compression; encrypted MOBI rejected",
    replaceable: true,
    accepted: false,
  },
  {
    id: "pdfjs-dist@6.5.438",
    format: "pdf",
    license: "Apache-2.0",
    offline: true,
    sourceMap: "page-N from the PDF page tree; PDF.js text layer mapped to NFC/LF code points; scanned pages have no OCR",
    replaceable: true,
    accepted: true,
  },
] as const;
