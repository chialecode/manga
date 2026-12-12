import { z } from "zod";
import { ContextIdSchema } from "./workspace-state.ts";

/**
 * The views of the icon rail (A-99): each icon is a view of the sidebar that lists one kind of thing, grouped by project; the home lists everything of
 * every project. Settings is not one of them: it is a state of the shell, not a list (A-101).
 */
/** The icons a person may take out of the rail: every one but the home. */
export const HIDEABLE_RAIL_VIEWS = ["conversation", "novel", "comic", "video", "note", "whiteboard", "mindmap", "draft", "roughcut", "downloads"] as const;
export type HideableRailView = (typeof HIDEABLE_RAIL_VIEWS)[number];
export const RAIL_VIEWS = ["home", ...HIDEABLE_RAIL_VIEWS] as const;
export type RailView = (typeof RAIL_VIEWS)[number];
export const RailViewSchema = z.enum(RAIL_VIEWS);

/**
 * Commands after whose success the sidebar lists read again (交互设计 2.10): what a reader adds to a project's materials, and the making, renaming,
 * deleting and restoring of notes and project objects. A test lists every registered command of these kinds and requires it here or in its exceptions.
 */
export const LIST_CHANGING_COMMANDS = [
  "project.addMaterial", "project.removeMaterial",
  "workspace.dismissRecent", "workspace.undismissRecent",
  "notes.create", "notes.rename", "notes.setWork", "notes.delete", "notes.undelete",
  "conversation.promoteToProject",
  "whiteboard.create", "whiteboard.rename", "whiteboard.delete",
  "mindmap.create", "mindmap.rename", "mindmap.delete",
  "draft.create", "draft.rename", "draft.delete",
  "roughcut.create", "roughcut.rename", "roughcut.delete",
  "proposal.apply",
] as const;

/** The kinds of thing a project or "最近" lists in the sidebar. The home shows top-level entities only (A-157). */
export const SIDEBAR_ITEM_TYPES = ["conversation", "novel", "comic", "video", "note", "whiteboard", "mindmap", "draft", "roughcut"] as const;
export type SidebarItemType = (typeof SIDEBAR_ITEM_TYPES)[number];
export const SidebarItemTypeSchema = z.enum(SIDEBAR_ITEM_TYPES);

/** Filter pills in the Note (`笔记`) sidebar view (A-157, #210). */
export const NOTE_SIDEBAR_FILTERS = ["all", "project"] as const;
export type NoteSidebarFilter = (typeof NOTE_SIDEBAR_FILTERS)[number];
export const NoteSidebarFilterSchema = z.enum(NOTE_SIDEBAR_FILTERS);

/** Filter pills in the Conversation (`对话`) sidebar view (A-157, #210). */
export const CONVERSATION_SIDEBAR_FILTERS = ["all", "project", "work", "free"] as const;
export type ConversationSidebarFilter = (typeof CONVERSATION_SIDEBAR_FILTERS)[number];
export const ConversationSidebarFilterSchema = z.enum(CONVERSATION_SIDEBAR_FILTERS);

/** Lightweight ownership indicator on a flat-timeline conversation row (A-157, #210). */
export const SidebarOwnerSchema = z.object({
  kind: z.enum(["project", "work", "free"]),
  label: z.string().nullable(),
}).strict();
export type SidebarOwner = z.infer<typeof SidebarOwnerSchema>;

/** The one kind a view lists; the home and the downloads have none (the home lists all kinds, the downloads are not kept in a project). */
export function itemTypeOfView(view: RailView): SidebarItemType | null {
  return (SIDEBAR_ITEM_TYPES as readonly string[]).includes(view) ? (view as SidebarItemType) : null;
}

/** Each group lists this many things before "更多" (A-94, 交互设计 2.10); the home's mixed list shows 8 (Q-35 1), a medium's cover grid 6 (Q-35 5). */
export const SIDEBAR_GROUP_SHOWN = 5;
export const SIDEBAR_HOME_SHOWN = 8;
export const SIDEBAR_COVER_SHOWN = 6;
/** The media views, which list their things as covers by default (A-105). */
export const COVER_VIEWS = ["novel", "comic", "video"] as const;
export type CoverView = (typeof COVER_VIEWS)[number];
export const isCoverView = (view: RailView): view is CoverView => (COVER_VIEWS as readonly string[]).includes(view);
/** How many things an open group of a view lists before "更多". */
export function sidebarShown(view: RailView): number {
  return view === "home" ? SIDEBAR_HOME_SHOWN : isCoverView(view) ? SIDEBAR_COVER_SHOWN : SIDEBAR_GROUP_SHOWN;
}
/** The most things one page of a list answers with. */
export const SIDEBAR_PAGE_MAX = 100;
/** The most characters of a name that is looked for, and how many things of one kind a name search answers with. */
export const FIND_QUERY_MAX = 128;
export const FIND_PER_TYPE_MAX = 10;

/** What opening a thing of the sidebar asks the workspace for (the opener of its kind). */
export const SIDEBAR_OPEN_KINDS = ["conversation", "work", "resource", "note", "whiteboard", "mindmap", "draft", "roughcut", "download", "project"] as const;

/**
 * The place a conversation or a note belongs to (A-148): the project, the work or the resource whose right dock lists it (and, for a conversation, shows
 * it as the current one once it is continued). The home opens that place in the main area and the thing in its dock; a free conversation, a note of
 * nothing, and a conversation about an episode whose dock shows its work's conversations have none and open in the main area.
 */
export const SidebarPlaceSchema = z.object({
  kind: z.enum(["project", "work", "resource"]),
  id: z.string().min(1).max(256),
  /** For a work or a resource: the medium (novel, comic, video). */
  mediaKind: z.string().min(1).max(32).nullable().optional(),
}).strict();
export type SidebarPlace = z.infer<typeof SidebarPlaceSchema>;

export const SidebarOpenSchema = z.object({
  kind: z.enum(SIDEBAR_OPEN_KINDS),
  id: z.string().min(1).max(256),
  /** For a resource: the work it belongs to. */
  workId: z.string().min(1).max(256).nullable().optional(),
  /** For a work or a resource: the medium (novel, comic, video). */
  mediaKind: z.string().min(1).max(32).nullable().optional(),
  /** For a conversation: a general one (continued from the history) or one about a book or a work. */
  general: z.boolean().optional(),
  /** For a conversation or a note: the place whose right dock it opens in from the home (A-148). */
  place: SidebarPlaceSchema.optional(),
}).strict();
export type SidebarOpen = z.infer<typeof SidebarOpenSchema>;

export const SidebarProgressSchema = z.object({
  /** 0–100, how much of the resource last opened was read or watched. */
  percent: z.number().min(0).max(100).nullable(),
  /** The episode label of the resource last opened (a video's "第 3 集"), when it has one. */
  episode: z.string().nullable(),
}).strict();
export type SidebarProgress = z.infer<typeof SidebarProgressSchema>;

/** One thing in a list: what it is called, where it opens, where it belongs, and what can be done to it. */
export const SidebarItemSchema = z.object({
  /** Stable among the items of a context: the same thing keeps its key while the list changes. */
  key: z.string().min(1).max(300),
  type: z.enum([...SIDEBAR_ITEM_TYPES, "download", "project"]),
  title: z.string(),
  /** A second line for the information card: the work of an episode, the state of a download. */
  detail: z.string().nullable(),
  open: SidebarOpenSchema,
  /** The context it opens in: a project id, null for "最近". For a download, which is in none, null. */
  contextId: ContextIdSchema,
  /** The name of that project; null for "最近" (and for a download). */
  contextName: z.string().nullable(),
  updatedAt: z.string().nullable(),
  /** A conversation with a task running. */
  running: z.boolean(),
  /** A material of a project (a work, a resource or a note): its id, so it can be taken out of the project. */
  materialId: z.string().nullable(),
  /** Deprecated optional wire field kept for backward compatibility (the "自动" badge was removed per revised A-155). */
  autoAdded: z.boolean().optional(),
  /** A work's cover, or the cover of the work a resource belongs to (A-105); null when there is none. */
  coverId: z.string().nullable(),
  /**
   * How far the person got (A-105), for the small line under a cover: the percent of the book or the episode last watched, in the context the item is
   * listed in. Null when it was never opened there.
   */
  progress: SidebarProgressSchema.nullable(),
  /** Lightweight ownership tag for flat-timeline conversation rows (A-157, #210). */
  owner: SidebarOwnerSchema.optional(),
}).strict();
export type SidebarItem = z.infer<typeof SidebarItemSchema>;

/**
 * The things of one kind in one context, or (`all`, the home, A-103, A-157) of every kind in one list by latest activity: how many there are —
 * exactly the number the list holds — the first of them (when the group is open) and where the rest start.
 */
export const SidebarSectionSchema = z.object({
  type: z.enum([...SIDEBAR_ITEM_TYPES, "download", "all"]),
  total: z.number().int().nonnegative(),
  items: z.array(SidebarItemSchema),
  /** False when the group was not open: the count is there, the items are asked for when it is opened. */
  loaded: z.boolean(),
  nextCursor: z.string().nullable(),
}).strict();
export type SidebarSection = z.infer<typeof SidebarSectionSchema>;

export const SidebarGroupSchema = z.object({
  contextId: ContextIdSchema,
  kind: z.enum(["recent", "project", "work", "scratchpad"]),
  /** Stable identifier for non-context groups (canonical work id or `"scratchpad"` in Note view, A-157). */
  groupId: z.string().min(1).max(256).optional(),
  /** For a live work group in Note view: its medium (`novel` / `comic` / `video`) so WorkHome can be opened. */
  mediaKind: z.string().min(1).max(32).nullable().optional(),
  name: z.string(),
  sections: z.array(SidebarSectionSchema),
}).strict();
export type SidebarGroup = z.infer<typeof SidebarGroupSchema>;

export const DownloadSidebarWorkSchema = z.object({
  workId: z.string().min(1).max(256),
  title: z.string(),
  mediaKind: z.string().min(1).max(32).nullable(),
  count: z.number().int().nonnegative(),
}).strict();
export type DownloadSidebarWork = z.infer<typeof DownloadSidebarWorkSchema>;

export const DownloadSidebarSummarySchema = z.object({
  counts: z.object({
    all: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    queued: z.number().int().nonnegative(),
    paused: z.number().int().nonnegative(),
    seeding: z.number().int().nonnegative(),
    done: z.number().int().nonnegative(),
    problem: z.number().int().nonnegative(),
  }).strict(),
  works: z.array(DownloadSidebarWorkSchema),
  speedLimits: z.object({
    downKbps: z.number().int().nonnegative(),
    upKbps: z.number().int().nonnegative(),
  }).strict(),
}).strict();
export type DownloadSidebarSummary = z.infer<typeof DownloadSidebarSummarySchema>;

/** The answer for one view: project/recent groups, work/scratchpad note groups, flat conversation timeline, or downloads (A-157). */
export const SidebarViewSchema = z.object({
  view: RailViewSchema,
  groups: z.array(SidebarGroupSchema),
  /** Flat recency timeline for the Conversation view (`null` or omitted on other views, A-157). */
  conversations: SidebarSectionSchema.nullable().optional(),
  /** Active projects supplied to flat Conversation view so right-click "移到" still offers project targets (A-157). */
  projects: z.array(z.object({ id: z.string().min(1).max(256), name: z.string() }).strict()).optional(),
  downloads: SidebarSectionSchema.nullable(),
  /** Download navigation counts, linked works, and active global speed limits for the Downloads sidebar. */
  downloadSummary: DownloadSidebarSummarySchema.nullable().optional(),
}).strict();
export type SidebarView = z.infer<typeof SidebarViewSchema>;

/** A thing found by name: which kind, what it is called, where it belongs and where it opens. */
export const FIND_TYPES = ["project", ...SIDEBAR_ITEM_TYPES] as const;
export type FindType = (typeof FIND_TYPES)[number];
/** A thing found by name opens in `contextId` when it has one of its own (a conversation, a project's object, a project); the rest opens where the person is. */
export const FindItemSchema = SidebarItemSchema.omit({ contextId: true }).extend({ contextId: ContextIdSchema.optional() }).strict();
export type FindItem = z.infer<typeof FindItemSchema>;
export const FindGroupSchema = z.object({
  type: z.enum(FIND_TYPES),
  items: z.array(FindItemSchema),
}).strict();
export type FindGroup = z.infer<typeof FindGroupSchema>;

/** The projects' objects of one kind in a list of their own (the management tab of whiteboards, maps, drafts and cuts). */
export const OBJECT_KINDS = ["whiteboard", "mindmap", "draft", "roughcut"] as const;
export type ObjectListKind = (typeof OBJECT_KINDS)[number];
export const ObjectRowSchema = z.object({
  kind: z.enum(OBJECT_KINDS),
  id: z.string(),
  title: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  projectArchived: z.boolean(),
  updatedAt: z.string(),
}).strict();
export type ObjectRow = z.infer<typeof ObjectRowSchema>;

/** What the shell keeps of the rail and the settings (交互设计 2.2): not per context. */
export const RailPreferenceSchema = z.object({
  /** The icons the person took out of the rail; they are found again under "…". */
  hidden: z.array(z.enum(HIDEABLE_RAIL_VIEWS)).max(HIDEABLE_RAIL_VIEWS.length).default([]),
  /** The view the sidebar shows. */
  view: RailViewSchema.default("home"),
  /**
   * Per view, the groups that are open: "" is "最近", else a project id. A view that is not named has its default (最近 and the current context open); the
   * context on screen is open whatever is kept here.
   */
  open: z.partialRecord(RailViewSchema, z.array(z.string().max(256)).max(200)).default({}),
  /** The settings page the person was on last. */
  settingsPage: z.string().min(1).max(32).nullable().default(null),
  /**
   * The order of the icons between the home and the settings (A-108), as the person dragged them; a hidden one keeps its place. Icons it does not name
   * (one that came with a plugin later) take their place from the default order (`railOrder`).
   */
  order: z.array(z.enum(HIDEABLE_RAIL_VIEWS)).max(HIDEABLE_RAIL_VIEWS.length).default([]),
  /** How each media view lists its things (A-105): covers, the default, or rows. */
  display: z.partialRecord(z.enum(COVER_VIEWS), z.enum(["cover", "list"])).default({}),
}).strict();
export type RailPreference = z.infer<typeof RailPreferenceSchema>;
export const DEFAULT_RAIL_PREFERENCE: RailPreference = { hidden: [], view: "home", open: {}, settingsPage: null, order: [], display: {} };

/** The icons of the rail in the person's order: the ones they placed, then each one they did not name at its default place (after its default predecessor). */
export function railOrder(order: readonly HideableRailView[]): HideableRailView[] {
  const placed = [...new Set(order.filter((view) => (HIDEABLE_RAIL_VIEWS as readonly string[]).includes(view)))];
  for (const [index, view] of HIDEABLE_RAIL_VIEWS.entries()) {
    if (placed.includes(view)) continue;
    const before = HIDEABLE_RAIL_VIEWS.slice(0, index).reverse().find((item) => placed.includes(item));
    placed.splice(before ? placed.indexOf(before) + 1 : 0, 0, view);
  }
  return placed;
}

/**
 * The order after the person moved `view` to place `to` among the icons they see (`visible`, in their order, the home not among them; A-108): it goes
 * right before the icon that is at that place after it left, or right after the last one. The icons they do not see (hidden, of a module that is off)
 * keep their places.
 */
export function moveRailView(order: readonly HideableRailView[], visible: readonly HideableRailView[], view: HideableRailView, to: number): HideableRailView[] {
  const full = railOrder(order).filter((item) => item !== view);
  const others = visible.filter((item) => item !== view);
  const at = Math.max(0, Math.min(others.length, to));
  const before = others[at];
  const after = others[at - 1];
  const index = before ? full.indexOf(before) : after ? full.indexOf(after) + 1 : 0;
  full.splice(index, 0, view);
  return full;
}

/** A change to it: what is named is replaced (a view named in `open` takes the list it is given), the rest is left alone. */
export const RailPatchSchema = z.object({
  hidden: z.array(z.enum(HIDEABLE_RAIL_VIEWS)).max(HIDEABLE_RAIL_VIEWS.length).optional(),
  view: RailViewSchema.optional(),
  open: z.partialRecord(RailViewSchema, z.array(z.string().max(256)).max(200)).optional(),
  settingsPage: z.string().min(1).max(32).nullable().optional(),
  order: z.array(z.enum(HIDEABLE_RAIL_VIEWS)).max(HIDEABLE_RAIL_VIEWS.length).optional(),
  display: z.partialRecord(z.enum(COVER_VIEWS), z.enum(["cover", "list"])).optional(),
}).strict();
export type RailPatch = z.infer<typeof RailPatchSchema>;

/** What the rail's preference is after a patch: what the patch names replaces what was there; a view named in `open` takes its list, the other views keep theirs. */
export function applyRailPatch(current: RailPreference, patch: RailPatch | undefined): RailPreference {
  return {
    hidden: patch?.hidden ?? current.hidden,
    view: patch?.view ?? current.view,
    open: { ...current.open, ...patch?.open },
    settingsPage: patch?.settingsPage === undefined ? current.settingsPage : patch.settingsPage,
    order: patch?.order ?? current.order,
    display: { ...current.display, ...patch?.display },
  };
}
