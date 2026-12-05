import {
  MangaError, OBJECT_KINDS, contextKey, itemTypeOfView, sidebarShown,
  type CommandEnvelope, type ContextId, type FindGroup, type FindItem, type FindType, type ObjectListKind, type ObjectRow, type RailView, type SidebarGroup, type SidebarHiddenRecent, type SidebarItem, type SidebarItemType,
  type SidebarLeafItem, type SidebarPlace, type SidebarProgress, type SidebarSection, type SidebarView, type SidebarWorkspaceEntry,
} from "@manga/contracts";
import type { DrizzleStore } from "@manga/storage-drizzle";
import { checkOpenable, inLibrarySql } from "./library-locations.ts";
import { formatResourceDisplayName } from "./domain/resource-label.ts";
import { resolveWorkFamily } from "./domain/virtual-entry.ts";
import { displayTitle } from "./works-service.ts";
import { availableResourceSql } from "./works-versions.ts";
import { escapeLike as escapeLikeRaw } from "./shared/utils.ts";

type Row = Record<string, unknown>;
/** A workspace the sidebar renders: "最近" (key "") or one project. */
type Place = { key: string; id: ContextId; kind: "recent" | "project"; name: string | null };

const RECENT_NAME = "最近";
const MEDIA = ["novel", "comic", "video"] as const;
const isMedia = (type: string): type is (typeof MEDIA)[number] => (MEDIA as readonly string[]).includes(type);
const isObjectType = (type: string): type is ObjectListKind => (OBJECT_KINDS as readonly string[]).includes(type);
/** The table each kind of project object is kept in. */
const OBJECT_TABLE: Record<ObjectListKind, string> = { whiteboard: "whiteboards", mindmap: "mindmaps", draft: "drafts", roughcut: "rough_cuts" };
const TRANSFERRING = new Set(["metadata", "choosing", "downloading", "verifying", "publishing", "importing"]);
const FINISHED = ["done", "failed"];

const escapeLike = (text: string) => `%${escapeLikeRaw(text)}%`;
/** The title the library shows for a work: the one the metadata chose, else the file's. */
const workTitle = (title: unknown, projection: unknown): string => displayTitle({ title: String(title ?? ""), projection_json: String(projection ?? "{}") });
/** Secondary tooltip line for a resource row: keeps the raw filename when formatted to `作品名 · 第 N 集`, else the work name when distinct. */
const resourceDetail = (rawTitle: string, formattedTitle: string, parentWorkTitle: string | null, ordinalLabel: string | null): string | null => {
  const raw = rawTitle.trim();
  const ordinal = ordinalLabel?.trim() ?? "";
  if (ordinal) return raw && raw !== formattedTitle && raw !== ordinal ? raw : null;
  if (raw && raw !== formattedTitle) return raw;
  return parentWorkTitle && parentWorkTitle !== formattedTitle ? parentWorkTitle : null;
};

/** What one command works out once and shares between its lists: which conversations hold a task, which files can be opened. */
class Scan {
  private readonly store: DrizzleStore;
  private runSessions: Set<string> | null = null;
  private activeSessions: Set<string> | null = null;
  private readonly openMemo = new Map<string, boolean>();
  private readonly familyMemo = new Map<string, Set<string>>();

  constructor(store: DrizzleStore) {
    this.store = store;
  }

  /** The sessions that have had a task: a conversation about a book or a work is listed once something was asked in it. */
  runs(): Set<string> {
    this.runSessions ??= new Set((this.store.sqlite.prepare("SELECT DISTINCT session_id AS id FROM agent_runs").all() as Array<{ id: string }>).map((row) => row.id));
    return this.runSessions;
  }

  active(): Set<string> {
    this.activeSessions ??= new Set((this.store.sqlite.prepare("SELECT DISTINCT session_id AS id FROM agent_runs WHERE status IN ('queued','running','waiting_input')").all() as Array<{ id: string }>).map((row) => row.id));
    return this.activeSessions;
  }

  /** The same question the conversation list has always asked: a resource whose file is outside every library path or gone is not offered for opening (A-86). */
  openable(resourceId: string): boolean {
    let known = this.openMemo.get(resourceId);
    if (known === undefined) {
      known = checkOpenable(this.store, resourceId).state === "open";
      this.openMemo.set(resourceId, known);
    }
    return known;
  }

  family(workId: string): Set<string> {
    let known = this.familyMemo.get(workId);
    if (!known) {
      known = new Set(resolveWorkFamily(this.store, workId));
      this.familyMemo.set(workId, known);
    }
    return known;
  }

  /** The conversations that are listed: topic conversations (project, global, and `最近` work/resource topics), plus legacy bound ones once spoken in. */
  listedSession(row: { id: string; kind: string; projectId?: string | null }): boolean {
    if (row.kind === "shared" || row.kind === "project") return true;
    if ((row.projectId ?? null) === null && (row.kind === "work" || row.kind === "resource")) return true;
    return this.runs().has(row.id);
  }
}

/** A thing a list offers and the time of its latest activity, which orders the list. */
type Entry = { at: string; item: SidebarItem };
/** Newest activity first; the same time is ordered by the stable key, so paging neither repeats nor skips. */
const byActivity = (a: Entry, b: Entry) => (a.at === b.at ? (a.item.key < b.item.key ? -1 : a.item.key > b.item.key ? 1 : 0) : a.at < b.at ? 1 : -1);
const byLeafActivity = (a: SidebarLeafItem, b: SidebarLeafItem) => {
  const atA = a.updatedAt ?? "";
  const atB = b.updatedAt ?? "";
  if (atA !== atB) return atA < atB ? 1 : -1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
};

/** Where a page ends: the activity time and key of its last entry, so the next page starts right after it however the list moved meanwhile. */
const cursorOf = (entry: Entry) => Buffer.from(JSON.stringify([entry.at, entry.item.key])).toString("base64url");
function afterCursor(cursor: string | undefined): ((entry: Entry) => boolean) | null {
  if (!cursor) return null;
  try {
    const [at, key] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as [unknown, unknown];
    if (typeof at !== "string" || typeof key !== "string") return null;
    return (entry) => entry.at < at || (entry.at === at && entry.item.key > key);
  } catch {
    return null;
  }
}
function cut(list: Entry[], cursor: string | undefined, limit: number): { items: SidebarItem[]; next: string | null } {
  const after = afterCursor(cursor);
  const start = after ? list.findIndex(after) : 0;
  if (start < 0) return { items: [], next: null };
  const page = list.slice(start, start + limit);
  const last = page.at(-1);
  return { items: page.map((entry) => entry.item), next: last && start + limit < list.length ? cursorOf(last) : null };
}

/** The name a resource of no work is shown under: its title without the file's extension, as the shelf shows it (A-105). */
const shownName = (title: string) => title.replace(/\.[a-z0-9]{1,5}$/i, "") || title;

type WorkspaceTree = {
  upperConversations: Entry[];
  upperObjects: Entry[];
  upperNotes: Entry[];
  works: Entry[];
  hiddenRecent: SidebarLeafItem[];
};

type SectionData = {
  type: "workspace" | "works";
  entries: Entry[];
};

/**
 * What the sidebar lists for the active workspace (A-99, A-153, 交互设计 2.10):
 * - A top workspace switcher ("最近" and active projects ordered by most recent use).
 * - Inside the active workspace, an upper section of workspace-owned items ("仅本项目" / "不属于作品") and a lower section of works ("作品"),
 *   separated by a divider; expanding a work 1 level lists all notes about it (and, in "最近", its work conversations).
 * - Feature views (`novel`, `comic`, `video`, `note`, `conversation`, objects) filter the same workspace tree by kind.
 * - In "最近", hidden works are returned in `hiddenRecent` for the "已隐藏 N 部" restore footer.
 */
export class SidebarService {
  private readonly store: DrizzleStore;

  constructor(store: DrizzleStore) {
    this.store = store;
  }

  private all<T = Row>(sql: string, ...params: unknown[]): T[] {
    return this.store.sqlite.prepare(sql).all(...params) as T[];
  }
  private one<T = Row>(sql: string, ...params: unknown[]): T | undefined {
    return this.store.sqlite.prepare(sql).get(...params) as T | undefined;
  }

  /** Switchable workspaces: "最近" first, then active projects ordered by most recent use (A-153). */
  workspaces(): SidebarWorkspaceEntry[] {
    const saved = new Map(this.all<{ key: string; at: string }>("SELECT context_id AS key, updated_at AS at FROM workspace_contexts").map((row) => [row.key, row.at]));
    const chats = new Map(this.all<{ key: string; at: string | null }>("SELECT COALESCE(project_id, '') AS key, MAX(updated_at) AS at FROM agent_sessions GROUP BY COALESCE(project_id, '')").map((row) => [row.key, row.at]));
    const latestOf = (key: string, touched: string | null): string | null =>
      [touched, chats.get(key) ?? null, saved.get(key) ?? null].filter((value): value is string => Boolean(value)).sort().pop() ?? null;
    const projects = this.all<{ id: string; name: string; updatedAt: string }>("SELECT id, name, updated_at AS updatedAt FROM projects WHERE status = 'active'")
      .map((row): SidebarWorkspaceEntry => ({ contextId: row.id, kind: "project", name: row.name, lastActivityAt: latestOf(row.id, row.updatedAt) }))
      .sort((a, b) => {
        const atA = a.lastActivityAt ?? "";
        const atB = b.lastActivityAt ?? "";
        if (atA !== atB) return atA < atB ? 1 : -1;
        return (a.contextId ?? "").localeCompare(b.contextId ?? "");
      });
    return [{ contextId: null, kind: "recent", name: RECENT_NAME, lastActivityAt: latestOf("", null) }, ...projects];
  }

  private place(contextId: ContextId | undefined): Place {
    if (!contextId) return { key: "", id: null, kind: "recent", name: null };
    const row = this.one<{ id: string; name: string }>("SELECT id, name FROM projects WHERE id = ?", contextId);
    return row ? { key: row.id, id: row.id, kind: "project", name: row.name } : { key: "", id: null, kind: "recent", name: null };
  }

  private leaf(place: Place, fields: Pick<SidebarLeafItem, "key" | "type" | "title" | "open"> & Partial<SidebarLeafItem>): SidebarLeafItem {
    return { detail: null, updatedAt: null, running: false, materialId: null, coverId: null, progress: null, contextId: place.id, contextName: place.name, ...fields };
  }

  /** How far the person got with a resource, or with the resources of a work, in one context: the latest of them (A-105). */
  private progressOf(contextKeyStr: string, resourceId: string | null, workId: string | null): SidebarProgress | null {
    const row = this.one<{ percent: number | null; label: string | null; kind: string }>(
      `SELECT p.percent AS percent, rr.ordinal_label AS label, COALESCE(pw.media_kind, rr.kind) AS kind FROM progress p JOIN resources rr ON rr.id = p.resource_id
       LEFT JOIN works pw ON pw.id = rr.work_id
       WHERE p.context_id = ? AND (rr.id = ? OR rr.work_id = ?) ORDER BY p.last_interaction_at DESC LIMIT 1`, contextKeyStr, resourceId ?? "", workId ?? "");
    if (!row) return null;
    const percent = row.percent === null ? null : Math.round(Math.max(0, Math.min(1, row.percent)) * 100);
    return { percent, episode: row.kind === "video" && row.label ? row.label : null };
  }

  /** Builds the complete upper/lower tree (and hidden "最近" items) for a single active workspace (A-153). */
  private buildWorkspaceTree(place: Place, scan: Scan): WorkspaceTree {
    const upperConversations: Entry[] = [];
    const upperObjects: Entry[] = [];
    const upperNotes: Entry[] = [];
    const works: Entry[] = [];
    const hiddenRecent: SidebarLeafItem[] = [];

    // 1. Load lower-section works & standalone resources for this workspace.
    // Track which work families and standalone resources are listed in the lower section so children attach cleanly without duplication.
    type WorkSlot = {
      entry: Entry;
      workId: string | null;
      family: Set<string>;
      resourceId: string | null;
      mediaKind: string;
      children: SidebarLeafItem[];
    };
    const workSlots: WorkSlot[] = [];
    const hiddenWorkIds = new Set<string>();
    const hiddenResourceIds = new Set<string>();
    const listedWorkIds = new Set<string>();
    const listedStandaloneResourceIds = new Set<string>();

    if (place.kind === "recent") {
      // "最近" lists ONLY works & standalone resources opened outside projects (progress.context_id = '') (A-153).
      const dismissals = new Map(this.all<{ key: string; at: string }>("SELECT key, dismissed_at AS at FROM recent_dismissals").map((row) => [row.key, row.at]));
      const seen = new Set<string>();
      const hiddenEntries: Array<{ dismissedAt: string; item: SidebarLeafItem }> = [];
      for (const row of this.all<Row>(
        `SELECT r.id AS id, r.title AS title, r.work_id AS workId, COALESCE(w.media_kind, r.kind) AS mediaKind,
           w.title AS wTitle, w.projection_json AS wProjection, w.cover_id AS coverId, p.last_interaction_at AS at
         FROM progress p JOIN resources r ON r.id = p.resource_id LEFT JOIN works w ON w.id = r.work_id
         WHERE p.context_id = '' AND ${inLibrarySql("r")} ORDER BY p.last_interaction_at DESC, r.id`)) {
        const mediaKind = String(row.mediaKind);
        if (!isMedia(mediaKind)) continue;
        const id = String(row.id);
        const workId = row.workId && row.wTitle !== null ? String(row.workId) : null;
        const key = workId ? `work:${workId}` : `resource:${id}`;
        if (seen.has(key) || !scan.openable(id)) continue;
        seen.add(key);
        const at = String(row.at);
        const title = workId ? workTitle(row.wTitle, row.wProjection) : shownName(String(row.title));
        const baseItem = this.leaf(place, {
          key, type: mediaKind, title, open: { kind: "resource", id, workId, mediaKind }, updatedAt: at,
          coverId: row.coverId ? String(row.coverId) : null, progress: this.progressOf("", id, workId),
        });
        const dismissedAt = dismissals.get(key);
        if (dismissedAt !== undefined && at <= dismissedAt) {
          hiddenEntries.push({ dismissedAt, item: baseItem });
          if (workId) {
            for (const fid of scan.family(workId)) hiddenWorkIds.add(fid);
          } else {
            hiddenResourceIds.add(id);
          }
          continue;
        }
        const entry: Entry = { at, item: baseItem };
        const family = workId ? scan.family(workId) : new Set<string>();
        if (workId) {
          for (const fid of family) listedWorkIds.add(fid);
        } else {
          listedStandaloneResourceIds.add(id);
        }
        workSlots.push({ entry, workId, family, resourceId: workId ? null : id, mediaKind, children: [] });
        works.push(entry);
      }
      hiddenEntries.sort((a, b) => (a.dismissedAt === b.dismissedAt ? a.item.key.localeCompare(b.item.key) : a.dismissedAt < b.dismissedAt ? 1 : -1));
      for (const hidden of hiddenEntries) hiddenRecent.push(hidden.item);
    } else {
      // Project lower section: project_materials works & non-covered resources, preserving #196 `autoAdded` and episode collapse.
      const projectRows = this.all<Row>(
        `SELECT pm.id AS materialId, pm.kind AS materialKind, pm.origin AS materialOrigin, pm.target_id AS targetId, pm.added_at AS addedAt,
           w.media_kind AS wMedia, w.title AS wTitle, w.projection_json AS wProjection, w.cover_id AS wCover,
           r.title AS rTitle, r.ordinal_label AS rOrdinal, r.work_id AS rWork,
           COALESCE(rw.media_kind, remw.media_kind, r.kind) AS rMedia,
           COALESCE(rw.title, remw.title) AS rwTitle, rw.projection_json AS rwProjection, rw.cover_id AS rwCover,
           (SELECT MAX(p.last_interaction_at) FROM progress p JOIN resources pr ON pr.id = p.resource_id
             WHERE p.context_id = pm.project_id AND ((pm.kind = 'work' AND pr.work_id = pm.target_id) OR (pm.kind = 'resource' AND pr.id = pm.target_id))) AS seenAt
         FROM project_materials pm
         LEFT JOIN works w ON pm.kind = 'work' AND w.id = pm.target_id
         LEFT JOIN resources r ON pm.kind = 'resource' AND r.id = pm.target_id
         LEFT JOIN works rw ON rw.id = r.work_id
         LEFT JOIN removed_works remw ON remw.id = r.work_id
         WHERE pm.project_id = ?
           AND ((pm.kind = 'work' AND w.id IS NOT NULL AND EXISTS (SELECT 1 FROM resources wr WHERE wr.work_id = w.id AND ${inLibrarySql("wr")} AND ${availableResourceSql("wr")}))
             OR (pm.kind = 'resource' AND r.id IS NOT NULL AND ${inLibrarySql("r")}))`, place.key);
      // Pass 1: whole-work rows.
      const coveredWorks = new Set<string>();
      for (const row of projectRows) {
        if (row.materialKind !== "work") continue;
        const mediaKind = String(row.wMedia ?? "");
        if (!isMedia(mediaKind)) continue;
        const targetId = String(row.targetId);
        const at = String(row.seenAt ?? row.addedAt);
        const family = scan.family(targetId);
        for (const fid of family) {
          coveredWorks.add(fid);
          listedWorkIds.add(fid);
        }
        const item: SidebarItem = this.leaf(place, {
          key: `work:${targetId}`, type: mediaKind, title: workTitle(row.wTitle, row.wProjection),
          open: { kind: "work", id: targetId, mediaKind }, updatedAt: at,
          materialId: String(row.materialId), ...(row.materialOrigin === "auto" ? { autoAdded: true } : {}),
          coverId: row.wCover ? String(row.wCover) : null, progress: this.progressOf(place.key, null, targetId),
        });
        const entry: Entry = { at, item };
        workSlots.push({ entry, workId: targetId, family, resourceId: null, mediaKind, children: [] });
        works.push(entry);
      }
      // Pass 2: standalone or explicitly pinned resources not collapsed under a whole-work row.
      for (const row of projectRows) {
        if (row.materialKind !== "resource") continue;
        const mediaKind = String(row.rMedia ?? "");
        if (!isMedia(mediaKind)) continue;
        const targetId = String(row.targetId);
        const rWork = row.rWork ? String(row.rWork) : null;
        if (row.materialOrigin === "auto" && rWork && coveredWorks.has(rWork)) continue;
        if (!scan.openable(targetId)) continue;
        const at = String(row.seenAt ?? row.addedAt);
        const parent = rWork && row.rwTitle ? workTitle(row.rwTitle, row.rwProjection) : null;
        const ordinal = row.rOrdinal ? String(row.rOrdinal) : null;
        const raw = String(row.rTitle);
        const title = formatResourceDisplayName({ resourceTitle: raw, workTitle: parent, ordinalLabel: ordinal });
        const item: SidebarItem = this.leaf(place, {
          key: `resource:${targetId}`, type: mediaKind, title, detail: resourceDetail(raw, title, parent, ordinal),
          open: { kind: "resource", id: targetId, workId: rWork, mediaKind }, updatedAt: at, materialId: String(row.materialId),
          ...(row.materialOrigin === "auto" ? { autoAdded: true } : {}),
          coverId: row.rwCover ? String(row.rwCover) : null, progress: this.progressOf(place.key, targetId, null),
        });
        const entry: Entry = { at, item };
        // If this resource has no whole-work row in the project, its own work family (if any) or standalone id receives notes.
        const slotWorkId = rWork && !coveredWorks.has(rWork) ? rWork : null;
        const family = slotWorkId ? scan.family(slotWorkId) : new Set<string>();
        if (slotWorkId) {
          for (const fid of family) listedWorkIds.add(fid);
        } else if (!rWork) {
          listedStandaloneResourceIds.add(targetId);
        }
        workSlots.push({ entry, workId: slotWorkId, family, resourceId: targetId, mediaKind, children: [] });
        works.push(entry);
      }
    }
    works.sort(byActivity);

    // 2. Load project objects for projects (upper section only; "最近" has none).
    if (place.kind === "project") {
      for (const objectType of OBJECT_KINDS) {
        for (const row of this.all<Row>(`SELECT id, title, updated_at AS updatedAt FROM ${OBJECT_TABLE[objectType]} WHERE project_id = ?`, place.key)) {
          const at = String(row.updatedAt);
          upperObjects.push({
            at,
            item: this.leaf(place, { key: `${objectType}:${row.id}`, type: objectType, title: String(row.title), open: { kind: objectType, id: String(row.id) }, updatedAt: at }),
          });
        }
      }
    }

    // 3. Load conversations:
    // - In a project: ALL project conversations go in upper section ("仅本项目", ownership split is in #191).
    // - In "最近": work conversations attach as 1-level children under their work (or stay in upper section for A-156 outside-library / unprogress works);
    //   free/shared and unlisted standalone conversations go in upper section ("不属于作品").
    const convRows = this.all<Row>(
      `SELECT s.id AS id, s.title AS title, s.kind AS kind, s.target_id AS targetId, s.updated_at AS updatedAt, COALESCE(s.project_id, '') AS k,
         r.title AS resourceTitle, r.ordinal_label AS resourceOrdinal,
         COALESCE(rw.title, remw.title) AS resourceWorkTitle, rw.projection_json AS resourceWorkProjection,
         COALESCE(w.title, remw2.title) AS workTitle, w.projection_json AS workProjection,
         w.id AS liveWork, w.media_kind AS liveWorkMedia, r.work_id AS resourceWork, r.kind AS resourceKind
       FROM agent_sessions s
       LEFT JOIN resources r ON s.kind = 'resource' AND r.id = s.target_id
       LEFT JOIN works rw ON rw.id = r.work_id
       LEFT JOIN removed_works remw ON remw.id = r.work_id
       LEFT JOIN works w ON s.kind = 'work' AND w.id = s.target_id
       LEFT JOIN removed_works remw2 ON s.kind = 'work' AND remw2.id = s.target_id
       WHERE COALESCE(s.project_id, '') = ?`, place.key);

    for (const row of convRows) {
      const id = String(row.id);
      const kind = String(row.kind);
      const projectId = place.id;
      if (!scan.listedSession({ id, kind, projectId })) continue;
      if (kind === "resource" && row.targetId && !scan.openable(String(row.targetId))) continue;
      const isTopic = kind === "shared" || kind === "project" || (projectId === null && (kind === "work" || kind === "resource"));
      let title = String(row.title);
      let detail: string | null = null;
      if (row.resourceTitle) {
        const raw = String(row.resourceTitle);
        const parent = row.resourceWorkTitle ? workTitle(row.resourceWorkTitle, row.resourceWorkProjection) : null;
        const ordinal = row.resourceOrdinal ? String(row.resourceOrdinal) : null;
        const formatted = formatResourceDisplayName({ resourceTitle: raw, workTitle: parent, ordinalLabel: ordinal });
        if (projectId === null && title !== raw && title !== formatted) detail = formatted;
        else { title = formatted; detail = resourceDetail(raw, title, parent, ordinal); }
      } else if (row.workTitle) {
        const wTitle = workTitle(row.workTitle, row.workProjection);
        if (projectId === null && title !== wTitle) detail = wTitle;
        else title = wTitle;
      }
      const dockPlace: SidebarPlace | undefined = kind === "project" && projectId
        ? { kind: "project", id: projectId }
        : projectId === null && kind === "work" && row.liveWork
          ? { kind: "work", id: String(row.targetId), mediaKind: row.liveWorkMedia ? String(row.liveWorkMedia) : null }
          : projectId === null && kind === "resource" && row.resourceKind && !row.resourceWork
            ? { kind: "resource", id: String(row.targetId), mediaKind: String(row.resourceKind) }
            : undefined;
      const at = String(row.updatedAt);
      const convItem = this.leaf(place, {
        key: `conversation:${id}`, type: "conversation", title, detail,
        open: { kind: "conversation", id, general: isTopic, ...(dockPlace ? { place: dockPlace } : {}) },
        updatedAt: at, running: scan.active().has(id),
      });

      if (place.kind === "project") {
        upperConversations.push({ at, item: convItem });
        continue;
      }
      // In "最近": attach to matching lower work / standalone resource when present.
      const convWorkId = kind === "work" && row.liveWork ? String(row.targetId) : kind === "resource" && row.resourceWork ? String(row.resourceWork) : null;
      const convStandaloneResId = kind === "resource" && !row.resourceWork && row.targetId ? String(row.targetId) : null;
      let attached = false;
      if (convWorkId) {
        for (const slot of workSlots) {
          if (slot.workId && slot.family.has(convWorkId)) {
            slot.children.push(convItem);
            attached = true;
          }
        }
        if (attached) continue;
        // Hidden work in "最近": keep its conversations tucked away until unhidden (A-153).
        if (hiddenWorkIds.has(convWorkId)) continue;
      } else if (convStandaloneResId) {
        for (const slot of workSlots) {
          if (slot.resourceId === convStandaloneResId && !slot.workId) {
            slot.children.push(convItem);
            attached = true;
          }
        }
        if (attached) continue;
        if (hiddenResourceIds.has(convStandaloneResId)) continue;
      }
      upperConversations.push({ at, item: convItem });
    }

    // 4. Load notes:
    // - Expanding ANY work lists ALL notes about that work (unfiltered, work-family, matching scope-records.ts) in both projects and "最近" (A-153).
    // - In a project: pinned work-less notes (or pinned notes whose work is not in this project) stay in upper section ("仅本项目").
    // - In "最近": free notes ("随手记") stay in upper section ("不属于作品"); outside-library work notes (A-156) & non-project unprogress work notes stay reachable in upper section.
    const resourceWorkMap = new Map(this.all<{ id: string; workId: string | null; kind: string }>("SELECT id, work_id AS workId, kind FROM resources").map((row) => [row.id, row]));
    const workMetaMap = new Map(this.all<{ id: string; mediaKind: string | null }>("SELECT id, media_kind AS mediaKind FROM works").map((row) => [row.id, row]));
    const openableWorks = new Set(
      this.all<{ workId: string }>(
        `SELECT DISTINCT work_id AS workId FROM resources WHERE work_id IS NOT NULL AND ${inLibrarySql("resources")} AND ${availableResourceSql("resources")}`,
      ).map((row) => row.workId),
    );
    const projectOnlyWorkIds = place.kind === "recent"
      ? new Set([
        ...this.all<{ id: string }>("SELECT DISTINCT target_id AS id FROM project_materials WHERE kind = 'work'").map((row) => row.id),
        ...this.all<{ id: string }>("SELECT DISTINCT r.work_id AS id FROM progress p JOIN resources r ON r.id = p.resource_id WHERE p.context_id <> '' AND r.work_id IS NOT NULL").map((row) => row.id),
      ])
      : new Set<string>();

    const anchorsByNote = new Map<string, Array<{ resourceId: string; workId: string | null }>>();
    for (const ref of this.all<{ noteId: string; resourceId: string; workId: string | null }>(
      "SELECT f.from_object_id AS noteId, a.resource_id AS resourceId, a.work_id AS workId FROM refs f JOIN anchors a ON a.id = f.to_id WHERE f.to_kind = 'anchor' ORDER BY f.rowid",
    )) {
      const list = anchorsByNote.get(ref.noteId) ?? [];
      list.push({ resourceId: ref.resourceId, workId: ref.workId });
      anchorsByNote.set(ref.noteId, list);
    }

    const noteMaterialsAll = this.all<{ noteId: string; projectId: string; materialId: string }>(
      "SELECT target_id AS noteId, project_id AS projectId, id AS materialId FROM project_materials WHERE kind = 'note'",
    );
    const noteInAnyProject = new Set<string>();
    const currentProjectNoteMaterials = new Map<string, string>();
    for (const pm of noteMaterialsAll) {
      noteInAnyProject.add(pm.noteId);
      if (place.kind === "project" && pm.projectId === place.key) currentProjectNoteMaterials.set(pm.noteId, pm.materialId);
    }

    const noteRows = this.all<{ id: string; title: string; updatedAt: string; ownWork: string | null; scopeResource: string | null }>(
      `SELECT o.id AS id, o.title AS title, o.updated_at AS updatedAt, o.work_id AS ownWork,
         CASE WHEN json_valid(o.scope_json) THEN json_extract(o.scope_json, '$.resourceId') END AS scopeResource
       FROM content_objects o
       WHERE o.type = 'notes.document' AND o.deleted_at IS NULL`,
    );

    for (const row of noteRows) {
      const anchors = anchorsByNote.get(row.id) ?? [];
      const relatedWorkIds = new Set<string>();
      const relatedResourceIds = new Set<string>();
      if (row.ownWork) relatedWorkIds.add(row.ownWork);
      if (row.scopeResource) {
        relatedResourceIds.add(row.scopeResource);
        const sw = resourceWorkMap.get(row.scopeResource)?.workId;
        if (sw) relatedWorkIds.add(sw);
      }
      for (const anchor of anchors) {
        relatedResourceIds.add(anchor.resourceId);
        const aw = anchor.workId ?? resourceWorkMap.get(anchor.resourceId)?.workId ?? null;
        if (aw) relatedWorkIds.add(aw);
      }
      const primaryResourceId = anchors[0]?.resourceId ?? row.scopeResource ?? null;
      const primaryResource = primaryResourceId ? resourceWorkMap.get(primaryResourceId) : undefined;
      const primaryWorkId = row.ownWork ?? anchors.find((a) => a.workId)?.workId ?? primaryResource?.workId ?? null;
      const primaryWork = primaryWorkId ? workMetaMap.get(primaryWorkId) : undefined;

      // Attach to any matching work / resource slot in this workspace's lower section.
      let attached = false;
      for (const slot of workSlots) {
        if (slot.workId) {
          let matches = false;
          for (const wid of relatedWorkIds) {
            if (slot.family.has(wid)) { matches = true; break; }
          }
          if (matches) {
            slot.children.push(this.leaf(place, {
              key: `note:${row.id}`, type: "note", title: row.title,
              open: { kind: "note", id: row.id, place: { kind: "work", id: slot.workId, mediaKind: slot.mediaKind } },
              updatedAt: row.updatedAt,
              materialId: currentProjectNoteMaterials.get(row.id) ?? null,
            }));
            attached = true;
          }
        } else if (slot.resourceId && relatedResourceIds.has(slot.resourceId)) {
          slot.children.push(this.leaf(place, {
            key: `note:${row.id}`, type: "note", title: row.title,
            open: { kind: "note", id: row.id, place: { kind: "resource", id: slot.resourceId, mediaKind: slot.mediaKind } },
            updatedAt: row.updatedAt,
            materialId: currentProjectNoteMaterials.get(row.id) ?? null,
          }));
          attached = true;
        }
      }
      if (attached) continue;

      if (place.kind === "project") {
        // Keep explicitly pinned project notes that did not attach to any work row in this project.
        const materialId = currentProjectNoteMaterials.get(row.id);
        if (!materialId) continue;
        upperNotes.push({
          at: row.updatedAt,
          item: this.leaf(place, {
            key: `note:${row.id}`, type: "note", title: row.title,
            open: { kind: "note", id: row.id, place: { kind: "project", id: place.key } },
            updatedAt: row.updatedAt, materialId,
          }),
        });
      } else {
        // In "最近": only non-project notes appear here; work notes whose work is hidden or project-only stay out of "不属于作品".
        if (noteInAnyProject.has(row.id)) continue;
        if (primaryWorkId) {
          if (hiddenWorkIds.has(primaryWorkId)) continue;
          if (openableWorks.has(primaryWorkId) && projectOnlyWorkIds.has(primaryWorkId)) continue;
        } else if (primaryResourceId && hiddenResourceIds.has(primaryResourceId)) {
          continue;
        }
        let dockPlace: SidebarPlace | undefined;
        if (primaryWorkId && primaryWork) {
          // Includes A-156 outside-library works (and non-project works with notes before any progress row).
          dockPlace = { kind: "work", id: primaryWorkId, mediaKind: primaryWork.mediaKind };
        } else if (primaryResourceId && primaryResource && !primaryResource.workId && scan.openable(primaryResourceId)) {
          dockPlace = { kind: "resource", id: primaryResourceId, mediaKind: primaryResource.kind };
        }
        upperNotes.push({
          at: row.updatedAt,
          item: this.leaf(place, {
            key: `note:${row.id}`, type: "note", title: row.title,
            open: { kind: "note", id: row.id, ...(dockPlace ? { place: dockPlace } : {}) },
            updatedAt: row.updatedAt, materialId: null,
          }),
        });
      }
    }

    // Sort children on every work slot (newest first, deduplicated by key).
    for (const slot of workSlots) {
      if (slot.children.length === 0) continue;
      const seenChild = new Set<string>();
      const unique = slot.children.filter((child) => {
        if (seenChild.has(child.key)) return false;
        seenChild.add(child.key);
        return true;
      });
      unique.sort(byLeafActivity);
      slot.entry.item.children = unique;
    }

    return { upperConversations, upperObjects, upperNotes, works, hiddenRecent };
  }

  /** Filters the workspace tree into the sections appropriate for `view` (A-153: every feature view filters the same tree). */
  private buildViewSections(view: RailView, place: Place, scan: Scan): { sections: SectionData[]; hiddenRecent: SidebarHiddenRecent | null } {
    const tree = this.buildWorkspaceTree(place, scan);
    const filterWorksByChildType = (childType: "note" | "conversation"): Entry[] => {
      const out: Entry[] = [];
      for (const entry of tree.works) {
        const filtered = (entry.item.children ?? []).filter((child) => child.type === childType);
        if (filtered.length === 0) continue;
        const newestChildAt = filtered[0]?.updatedAt ?? entry.at;
        out.push({
          at: newestChildAt > entry.at ? newestChildAt : entry.at,
          item: { ...entry.item, children: filtered },
        });
      }
      out.sort(byActivity);
      return out;
    };

    if (view === "home") {
      const upper = [...tree.upperConversations, ...tree.upperObjects, ...tree.upperNotes].sort(byActivity);
      return {
        sections: [
          { type: "workspace", entries: upper },
          { type: "works", entries: tree.works },
        ],
        hiddenRecent: place.kind === "recent" ? { total: tree.hiddenRecent.length, items: tree.hiddenRecent } : null,
      };
    }
    if (view === "note") {
      return {
        sections: [
          { type: "workspace", entries: [...tree.upperNotes].sort(byActivity) },
          { type: "works", entries: filterWorksByChildType("note") },
        ],
        hiddenRecent: null,
      };
    }
    if (view === "conversation") {
      const sections: SectionData[] = [{ type: "workspace", entries: [...tree.upperConversations].sort(byActivity) }];
      if (place.kind === "recent") {
        sections.push({ type: "works", entries: filterWorksByChildType("conversation") });
      }
      return { sections, hiddenRecent: null };
    }
    if (isMedia(view)) {
      const filteredWorks = tree.works.filter((entry) => entry.item.type === view);
      const hidden = place.kind === "recent" ? tree.hiddenRecent.filter((item) => item.type === view) : null;
      return {
        sections: [{ type: "works", entries: filteredWorks }],
        hiddenRecent: hidden ? { total: hidden.length, items: hidden } : null,
      };
    }
    if (isObjectType(view)) {
      return {
        sections: [{ type: "workspace", entries: tree.upperObjects.filter((entry) => entry.item.type === view).sort(byActivity) }],
        hiddenRecent: null,
      };
    }
    return { sections: [], hiddenRecent: null };
  }

  private downloads(cursor: string | undefined, limit: number): SidebarSection {
    const rows = this.all<Row>(`SELECT id, name, state, updated_at AS updatedAt FROM acquisition_jobs WHERE state <> 'cancelled'
      ORDER BY (state IN (${FINISHED.map(() => "?").join(",")})) ASC, updated_at DESC, id`, ...FINISHED);
    const items = rows.map((row): SidebarItem => ({
      key: `download:${row.id}`, type: "download", title: String(row.name || ""), detail: String(row.state), open: { kind: "download", id: String(row.id) },
      contextId: null, contextName: null, updatedAt: String(row.updatedAt), running: TRANSFERRING.has(String(row.state)), materialId: null, coverId: null, progress: null,
    }));
    const offset = cursor && /^\d{1,7}$/.test(cursor) ? Number(cursor) : 0;
    const next = offset + limit < items.length ? String(offset + limit) : null;
    return { type: "download", total: items.length, items: items.slice(offset, offset + limit), loaded: true, nextCursor: next };
  }

  /** Hide a work (`work:<id>`) or standalone resource (`resource:<id>`) in "最近" until a newer action happens there (A-129, A-153). */
  dismissRecent(key: string, envelope?: CommandEnvelope): { key: string; dismissedAt: string; previousDismissedAt: string | null } {
    const colon = key.indexOf(":");
    const kind = colon > 0 ? key.slice(0, colon) : "";
    const targetId = colon > 0 ? key.slice(colon + 1) : "";
    if ((kind !== "work" && kind !== "resource") || !targetId) throw new MangaError("VALIDATION_ERROR", "invalid recent item key");
    const exists = kind === "work"
      ? this.one("SELECT 1 AS ok FROM works WHERE id = ?", targetId)
      : this.one("SELECT 1 AS ok FROM resources WHERE id = ?", targetId);
    if (!exists) throw new MangaError("NOT_FOUND", "the recent item does not exist");
    const previous = this.one<{ at: string }>("SELECT dismissed_at AS at FROM recent_dismissals WHERE key = ?", key)?.at ?? null;
    const latest = kind === "work"
      ? this.one<{ at: string | null }>("SELECT MAX(p.last_interaction_at) AS at FROM progress p JOIN resources r ON r.id = p.resource_id WHERE p.context_id = '' AND r.work_id = ?", targetId)?.at ?? null
      : this.one<{ at: string | null }>("SELECT MAX(last_interaction_at) AS at FROM progress WHERE context_id = '' AND resource_id = ?", targetId)?.at ?? null;
    const now = new Date().toISOString();
    const dismissedAt = latest && latest > now ? latest : now;
    const result = { key, dismissedAt, previousDismissedAt: previous };
    this.store.commit({
      mutations: [{ sql: "INSERT INTO recent_dismissals(key, dismissed_at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET dismissed_at = excluded.dismissed_at", params: [key, dismissedAt] }],
      events: [{ type: "recent.dismissed", payload: { key, dismissedAt } }],
      idempotencyKey: envelope?.idempotencyKey,
      commandId: envelope?.commandId,
      result,
    });
    return result;
  }

  /** Restore a hidden item in “最近” (`workspace.undismissRecent`, A-129, A-153). */
  undismissRecent(key: string, previousDismissedAt?: string | null, envelope?: CommandEnvelope): { key: string; restored: boolean } {
    const result = { key, restored: true };
    this.store.commit({
      mutations: [
        previousDismissedAt
          ? { sql: "INSERT INTO recent_dismissals(key, dismissed_at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET dismissed_at = excluded.dismissed_at", params: [key, previousDismissedAt] }
          : { sql: "DELETE FROM recent_dismissals WHERE key = ?", params: [key] },
      ],
      events: [{ type: "recent.undismissed", payload: { key } }],
      idempotencyKey: envelope?.idempotencyKey,
      commandId: envelope?.commandId,
      result,
    });
    return result;
  }

  /** The sidebar of one view for the active workspace (`workspace.sidebar`, A-153). */
  sidebar(input: { view: RailView; contextId?: ContextId; perGroup?: number; open?: ContextId[] }): SidebarView {
    const perGroup = input.perGroup ?? sidebarShown(input.view);
    const workspaces = this.workspaces();
    if (input.view === "downloads") {
      return { view: input.view, contextId: null, workspaces, groups: [], hiddenRecent: null, downloads: this.downloads(undefined, perGroup) };
    }
    const place = this.place(input.contextId);
    const scan = new Scan(this.store);
    const { sections, hiddenRecent } = this.buildViewSections(input.view, place, scan);
    const pagedSections: SidebarSection[] = sections.map((section) => {
      const { items, next } = cut(section.entries, undefined, perGroup);
      return { type: section.type, total: section.entries.length, items, loaded: true, nextCursor: next };
    });
    const groups: SidebarGroup[] = [{ contextId: place.id, kind: place.kind, name: place.name ?? RECENT_NAME, sections: pagedSections }];
    return { view: input.view, contextId: place.id, workspaces, groups, hiddenRecent, downloads: null };
  }

  /** More of one section of the sidebar (`workspace.items`, A-153). */
  items(input: { view: RailView; contextId: ContextId; type?: SidebarItemType; section?: "workspace" | "works"; limit: number; cursor?: string }): { type: SidebarItemType | "download" | "all" | "workspace" | "works"; contextId: ContextId; total: number; items: SidebarItem[]; nextCursor: string | null } {
    if (input.view === "downloads") {
      const section = this.downloads(input.cursor, input.limit);
      return { type: "download", contextId: null, total: section.total, items: section.items, nextCursor: section.nextCursor };
    }
    const targetExists = input.contextId === null || Boolean(this.one("SELECT 1 FROM projects WHERE id = ?", input.contextId));
    const fallbackType = input.section ?? itemTypeOfView(input.view) ?? input.type ?? "workspace";
    if (!targetExists) return { type: fallbackType, contextId: input.contextId, total: 0, items: [], nextCursor: null };
    const place = this.place(input.contextId);
    const { sections } = this.buildViewSections(input.view, place, new Scan(this.store));
    let targetSection: SectionData | undefined;
    if (input.section) {
      targetSection = sections.find((item) => item.type === input.section);
    } else if (sections.length === 1) {
      targetSection = sections[0];
    } else if (input.type) {
      targetSection = sections.find((item) => item.type === (isMedia(input.type!) ? "works" : "workspace"));
    } else {
      targetSection = sections[0];
    }
    if (!targetSection) return { type: fallbackType, contextId: input.contextId, total: 0, items: [], nextCursor: null };
    const filtered = input.type && input.view === "home"
      ? targetSection.entries.filter((entry) => entry.item.type === input.type)
      : targetSection.entries;
    const { items, next } = cut(filtered, input.cursor, input.limit);
    return { type: input.section ?? (input.type ?? targetSection.type), contextId: input.contextId, total: filtered.length, items, nextCursor: next };
  }

  /** The whiteboards, maps, drafts or cuts of every project, newest first (`workspace.objects`). */
  objects(input: { kind: ObjectListKind; q?: string; limit: number; offset: number }): { items: ObjectRow[]; total: number; nextOffset: number | null } {
    const table = OBJECT_TABLE[input.kind];
    const like = input.q ? escapeLike(input.q) : null;
    const where = `FROM ${table} o JOIN projects p ON p.id = o.project_id ${like ? "WHERE o.title LIKE ? ESCAPE '\\'" : ""}`;
    const params = like ? [like] : [];
    const total = this.one<{ n: number }>(`SELECT COUNT(*) AS n ${where}`, ...params)?.n ?? 0;
    const rows = this.all<{ id: string; title: string; updatedAt: string; projectId: string; projectName: string; status: string }>(
      `SELECT o.id AS id, o.title AS title, o.updated_at AS updatedAt, o.project_id AS projectId, p.name AS projectName, p.status AS status ${where} ORDER BY o.updated_at DESC, o.id LIMIT ? OFFSET ?`, ...params, input.limit, input.offset);
    const items: ObjectRow[] = rows.map((row) => ({ kind: input.kind, id: row.id, title: row.title, projectId: row.projectId, projectName: row.projectName, projectArchived: row.status === "archived", updatedAt: row.updatedAt }));
    return { items, total, nextOffset: input.offset + rows.length < total ? input.offset + rows.length : null };
  }

  // -------------------------------------------------------------------------------------------------------------------------- find

  /** The things whose name has the text in it, a few of each kind (`workspace.find`). */
  find(input: { q: string; view?: RailView; perType: number }): { groups: FindGroup[] } {
    const scan = new Scan(this.store);
    const like = escapeLike(input.q.trim());
    const own = input.view ? itemTypeOfView(input.view) : null;
    const wants = (type: FindType) => (input.view === "downloads" ? false : type === "project" ? !own : own ? type === own : true);
    const groups: FindGroup[] = [];
    const push = (type: FindType, items: FindItem[]) => { if (items.length) groups.push({ type, items }); };
    const limit = input.perType;
    const named = (id: string | null, name: string | null) => ({ contextId: id, contextName: name });

    if (wants("project")) {
      push("project", this.all<{ id: string; name: string; updatedAt: string }>("SELECT id, name, updated_at AS updatedAt FROM projects WHERE status = 'active' AND name LIKE ? ESCAPE '\\' ORDER BY updated_at DESC, id LIMIT ?", like, limit)
        .map((row): FindItem => ({ key: `project:${row.id}`, type: "project", title: row.name, detail: null, open: { kind: "project", id: row.id }, ...named(row.id, row.name), updatedAt: row.updatedAt, running: false, materialId: null, coverId: null, progress: null })));
    }
    if (wants("conversation")) {
      const rows = this.all<Row>(
        `SELECT s.id AS id, s.title AS title, s.kind AS kind, s.target_id AS targetId, s.updated_at AS updatedAt, s.project_id AS projectId, p.name AS projectName,
           r.title AS resourceTitle, r.ordinal_label AS resourceOrdinal,
           COALESCE(rw.title, remw.title) AS resourceWorkTitle, rw.projection_json AS resourceWorkProjection,
           COALESCE(w.title, remw2.title) AS workTitle, w.projection_json AS workProjection
         FROM agent_sessions s
         LEFT JOIN projects p ON p.id = s.project_id
         LEFT JOIN resources r ON s.kind = 'resource' AND r.id = s.target_id
         LEFT JOIN works rw ON rw.id = r.work_id
         LEFT JOIN removed_works remw ON remw.id = r.work_id
         LEFT JOIN works w ON s.kind = 'work' AND w.id = s.target_id
         LEFT JOIN removed_works remw2 ON s.kind = 'work' AND remw2.id = s.target_id
         WHERE s.title LIKE ? ESCAPE '\\'
            OR (s.kind = 'resource' AND (r.title LIKE ? ESCAPE '\\' OR r.ordinal_label LIKE ? ESCAPE '\\' OR rw.title LIKE ? ESCAPE '\\' OR json_extract(rw.projection_json, '$.title.value') LIKE ? ESCAPE '\\' OR remw.title LIKE ? ESCAPE '\\'))
            OR (s.kind = 'work' AND (w.title LIKE ? ESCAPE '\\' OR json_extract(w.projection_json, '$.title.value') LIKE ? ESCAPE '\\' OR remw2.title LIKE ? ESCAPE '\\'))
         ORDER BY s.updated_at DESC, s.id LIMIT 200`, like, like, like, like, like, like, like, like, like);
      const made: FindItem[] = [];
      for (const row of rows) {
        if (made.length >= limit) break;
        const kind = String(row.kind);
        const projectId = row.projectId ? String(row.projectId) : null;
        if (!scan.listedSession({ id: String(row.id), kind, projectId })) continue;
        if (kind === "resource" && row.targetId && !scan.openable(String(row.targetId))) continue;
        const general = kind === "shared" || kind === "project" || (projectId === null && (kind === "work" || kind === "resource"));
        let title = String(row.title);
        let detail: string | null = null;
        if (row.resourceTitle) {
          const raw = String(row.resourceTitle);
          const parent = row.resourceWorkTitle ? workTitle(row.resourceWorkTitle, row.resourceWorkProjection) : null;
          const ordinal = row.resourceOrdinal ? String(row.resourceOrdinal) : null;
          const formatted = formatResourceDisplayName({ resourceTitle: raw, workTitle: parent, ordinalLabel: ordinal });
          if (projectId === null && title !== raw && title !== formatted) detail = formatted;
          else { title = formatted; detail = resourceDetail(raw, title, parent, ordinal); }
        } else if (row.workTitle) {
          const wTitle = workTitle(row.workTitle, row.workProjection);
          if (projectId === null && title !== wTitle) detail = wTitle;
          else title = wTitle;
        }
        made.push({ key: `conversation:${row.id}`, type: "conversation", title, detail, open: { kind: "conversation", id: String(row.id), general }, ...named(projectId, row.projectName ? String(row.projectName) : null), updatedAt: String(row.updatedAt), running: scan.active().has(String(row.id)), materialId: null, coverId: null, progress: null });
      }
      push("conversation", made);
    }
    for (const type of MEDIA) {
      if (!wants(type)) continue;
      const works = this.all<Row>(
        `SELECT id, title, projection_json AS projection, created_at AS createdAt, cover_id AS coverId FROM works w
         WHERE media_kind = ? AND EXISTS (SELECT 1 FROM resources rr WHERE rr.work_id = w.id AND ${inLibrarySql("rr")} AND ${availableResourceSql("rr")})
           AND (title LIKE ? ESCAPE '\\' OR author LIKE ? ESCAPE '\\' OR json_extract(projection_json, '$.title.value') LIKE ? ESCAPE '\\' OR json_extract(projection_json, '$.titleOriginal.value') LIKE ? ESCAPE '\\')
         ORDER BY COALESCE(last_opened_at, '') DESC, created_at DESC, id LIMIT ?`, type, like, like, like, like, limit);
      const items: FindItem[] = works.map((row) => ({ key: `work:${row.id}`, type, title: workTitle(row.title, row.projection), detail: null, open: { kind: "work", id: String(row.id), mediaKind: type }, contextName: null, updatedAt: String(row.createdAt), running: false, materialId: null, coverId: row.coverId ? String(row.coverId) : null, progress: null }));
      if (items.length < limit) {
        const resources = this.all<Row>(
          `SELECT r.id AS id, r.title AS title, r.ordinal_label AS ordinalLabel, r.work_id AS workId, r.created_at AS createdAt,
             COALESCE(w.title, remw.title) AS wTitle, w.projection_json AS wProjection, w.cover_id AS coverId
           FROM resources r LEFT JOIN works w ON w.id = r.work_id LEFT JOIN removed_works remw ON remw.id = r.work_id
           WHERE COALESCE(w.media_kind, remw.media_kind, r.kind) = ? AND ${inLibrarySql("r")}
             AND (r.title LIKE ? ESCAPE '\\' OR r.ordinal_label LIKE ? ESCAPE '\\')
           ORDER BY r.created_at DESC, r.id LIMIT ?`, type, like, like, (limit - items.length) * 3 + 6);
        for (const row of resources) {
          if (items.length >= limit) break;
          if (!scan.openable(String(row.id))) continue;
          const parent = row.workId && row.wTitle ? workTitle(row.wTitle, row.wProjection) : null;
          const ordinal = row.ordinalLabel ? String(row.ordinalLabel) : null;
          const raw = String(row.title);
          const title = formatResourceDisplayName({ resourceTitle: raw, workTitle: parent, ordinalLabel: ordinal });
          items.push({ key: `resource:${row.id}`, type, title, detail: resourceDetail(raw, title, parent, ordinal), open: { kind: "resource", id: String(row.id), workId: row.workId ? String(row.workId) : null, mediaKind: type }, contextName: null, updatedAt: String(row.createdAt), running: false, materialId: null, coverId: row.coverId ? String(row.coverId) : null, progress: null });
        }
      }
      push(type, items);
    }
    if (wants("note")) {
      push("note", this.all<Row>("SELECT id, title, updated_at AS updatedAt FROM content_objects WHERE type = 'notes.document' AND deleted_at IS NULL AND title LIKE ? ESCAPE '\\' ORDER BY updated_at DESC, id LIMIT ?", like, limit)
        .map((row): FindItem => ({ key: `note:${row.id}`, type: "note", title: String(row.title), detail: null, open: { kind: "note", id: String(row.id) }, contextName: null, updatedAt: String(row.updatedAt), running: false, materialId: null, coverId: null, progress: null })));
    }
    for (const type of OBJECT_KINDS) {
      if (!wants(type)) continue;
      push(type, this.all<Row>(`SELECT o.id AS id, o.title AS title, o.updated_at AS updatedAt, o.project_id AS projectId, p.name AS projectName FROM ${OBJECT_TABLE[type]} o JOIN projects p ON p.id = o.project_id
        WHERE o.title LIKE ? ESCAPE '\\' ORDER BY o.updated_at DESC, o.id LIMIT ?`, like, limit)
        .map((row): FindItem => ({ key: `${type}:${row.id}`, type, title: String(row.title), detail: null, open: { kind: type, id: String(row.id) }, ...named(String(row.projectId), String(row.projectName)), updatedAt: String(row.updatedAt), running: false, materialId: null, coverId: null, progress: null })));
    }
    return { groups };
  }
}
