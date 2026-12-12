import {
  MangaError, OBJECT_KINDS, contextKey, itemTypeOfView, sidebarShown,
  type CommandEnvelope, type ContextId, type ConversationSidebarFilter, type DownloadSidebarSummary, type FindGroup, type FindItem, type FindType, type NoteSidebarFilter,
  type ObjectListKind, type ObjectRow, type RailView, type SidebarGroup, type SidebarItem, type SidebarItemType,
  type SidebarOwner, type SidebarPlace, type SidebarProgress, type SidebarSection, type SidebarView,
} from "@manga/contracts";
import type { DrizzleStore } from "@manga/storage-drizzle";
import { readAcquisitionSettings } from "./acquisition/settings.ts";
import { checkOpenable, inLibrarySql } from "./library-locations.ts";
import { formatResourceDisplayName } from "./domain/resource-label.ts";
import { resolveWorkFamily } from "./domain/virtual-entry.ts";
import { displayTitle } from "./works-service.ts";
import { availableResourceSql } from "./works-versions.ts";
import { escapeLike as escapeLikeRaw } from "./shared/utils.ts";

type Row = Record<string, unknown>;
/** A place the sidebar lists things of: "最近" (key "") or one project. */
type Place = { key: string; id: ContextId; kind: "recent" | "project"; name: string | null };

const RECENT_NAME = "最近";
const SCRATCHPAD_ID = "scratchpad";
const SCRATCHPAD_NAME = "随手记";
/** Top-level entities listed in Home (A-157, 2026-12-06): excludes notes completely; conversation entries are further restricted to project/shared topics. */
const HOME_ITEM_TYPES: readonly SidebarItemType[] = ["conversation", "novel", "comic", "video", "whiteboard", "mindmap", "draft", "roughcut"];
const MEDIA = ["novel", "comic", "video"] as const;
const isMedia = (type: SidebarItemType): type is (typeof MEDIA)[number] => (MEDIA as readonly string[]).includes(type);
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

  /** The conversations that are listed: topic conversations (project, global, and `最近` work/resource topics), plus legacy bound ones once spoken in. */
  listedSession(row: { id: string; kind: string; projectId?: string | null }): boolean {
    if (row.kind === "shared" || row.kind === "project") return true;
    if ((row.projectId ?? null) === null && (row.kind === "work" || row.kind === "resource")) return true;
    return this.runs().has(row.id);
  }
}

/** A thing a list offers and the time of its latest activity, which orders the list (A-103, A-157). */
type Entry = { at: string; item: SidebarItem };
/** The later of a material's latest context activity and its `added_at` timestamp, so a re-added work rises to the top even with older progress. */
const latestMaterialAt = (seenAt: unknown, addedAt: unknown): string => {
  const seen = seenAt ? String(seenAt) : "";
  const added = String(addedAt);
  return seen > added ? seen : added;
};

/** Newest activity first; the same time is ordered by the stable key, so paging neither repeats nor skips. */
const byActivity = (a: Entry, b: Entry) => (a.at === b.at ? (a.item.key < b.item.key ? -1 : a.item.key > b.item.key ? 1 : 0) : a.at < b.at ? 1 : -1);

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

/**
 * What the sidebar lists (A-99, 交互设计 2.10): for each view of the icon rail, the projects and "最近" with the things of one kind (the home: of every
 * kind), counted in a few queries however many projects there are, and listed a page at a time. Nothing here changes anything; it reads what the
 * other services keep, and what the person's own opening of a thing does stays with the openers of the interface.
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

  private activeProjects(): Array<{ id: string; name: string }> {
    return this.all<{ id: string; name: string }>("SELECT id, name FROM projects WHERE status = 'active' ORDER BY updated_at DESC, id");
  }

  /** "最近" and the projects that are not archived, in the order the sidebar shows them. */
  private places(): Place[] {
    const projects = this.activeProjects();
    return [{ key: "", id: null, kind: "recent", name: null }, ...projects.map((row): Place => ({ key: row.id, id: row.id, kind: "project", name: row.name }))];
  }

  private place(contextId: ContextId): Place | null {
    if (!contextId) return { key: "", id: null, kind: "recent", name: null };
    const row = this.one<{ id: string; name: string }>("SELECT id, name FROM projects WHERE id = ?", contextId);
    return row ? { key: row.id, id: row.id, kind: "project", name: row.name } : null;
  }

  // ----------------------------------------------------------------------------------------------------------------------- entries

  private item(place: Place, fields: Pick<SidebarItem, "key" | "type" | "title" | "open"> & Partial<SidebarItem>): SidebarItem {
    return { detail: null, updatedAt: null, running: false, materialId: null, coverId: null, progress: null, contextId: place.id, contextName: place.name, ...fields };
  }

  /** How far the person got with a resource, or with the resources of a work, in one context: the latest of them (A-105). */
  private progressOf(contextKey: string, resourceId: string | null, workId: string | null): SidebarProgress | null {
    const row = this.one<{ percent: number | null; label: string | null; kind: string }>(
      `SELECT p.percent AS percent, rr.ordinal_label AS label, COALESCE(pw.media_kind, rr.kind) AS kind FROM progress p JOIN resources rr ON rr.id = p.resource_id
       LEFT JOIN works pw ON pw.id = rr.work_id
       WHERE p.context_id = ? AND (rr.id = ? OR rr.work_id = ?) ORDER BY p.last_interaction_at DESC LIMIT 1`, contextKey, resourceId ?? "", workId ?? "");
    if (!row) return null;
    const percent = row.percent === null ? null : Math.round(Math.max(0, Math.min(1, row.percent)) * 100);
    return { percent, episode: row.kind === "video" && row.label ? row.label : null };
  }

  /**
   * Every thing of one kind each place offers (`only`: one place), newest activity first, as the entries the lists are cut from. What cannot be opened
   * (a file outside every library path or gone, A-86) is not offered, so a count is the number of rows the list holds.
   */
  private entries(type: SidebarItemType, places: Map<string, Place>, scan: Scan, only?: string, homeOnly = false): Map<string, Entry[]> {
    const found = new Map<string, Entry[]>();
    const add = (key: string, item: SidebarItem, at: string) => {
      const list = found.get(key) ?? [];
      list.push({ at, item });
      found.set(key, list);
    };
    const one = only !== undefined;
    if (type === "conversation") {
      for (const row of this.all<Row>(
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
         ${one ? "WHERE COALESCE(s.project_id, '') = ?" : ""}`, ...(one ? [only] : []))) {
        const place = places.get(String(row.k));
        const id = String(row.id);
        const kind = String(row.kind);
        const projectId = row.k ? String(row.k) : null;
        if (!place || !scan.listedSession({ id, kind, projectId })) continue;
        // Home shows strictly top-level conversations (A-157): project conversations inside projects and free (`shared`) conversations in "最近".
        if (homeOnly) {
          if (projectId !== null && kind !== "project") continue;
          if (projectId === null && kind !== "shared") continue;
        }
        if (kind === "resource" && row.targetId && !scan.openable(String(row.targetId))) continue;
        const isTopic = kind === "shared" || kind === "project" || (projectId === null && (kind === "work" || kind === "resource"));
        let title = String(row.title);
        let detail: string | null = null;
        if (row.resourceTitle) {
          const raw = String(row.resourceTitle);
          const parent = row.resourceWorkTitle ? workTitle(row.resourceWorkTitle, row.resourceWorkProjection) : null;
          const ordinal = row.resourceOrdinal ? String(row.resourceOrdinal) : null;
          const formatted = formatResourceDisplayName({ resourceTitle: raw, workTitle: parent, ordinalLabel: ordinal });
          if (projectId === null && title !== raw && title !== formatted) {
            detail = formatted;
          } else {
            title = formatted;
            detail = resourceDetail(raw, title, parent, ordinal);
          }
        } else if (row.workTitle) {
          const wTitle = workTitle(row.workTitle, row.workProjection);
          if (projectId === null && title !== wTitle) {
            detail = wTitle;
          } else {
            title = wTitle;
          }
        }
        // Project conversations open directly in the main panel from Home (A-159). Work/resource conversations outside a project
        // keep their `place` so Home opens the work/file with the conversation in its right dock.
        const dockPlace: SidebarPlace | undefined = projectId === null && kind === "work" && row.liveWork
          ? { kind: "work", id: String(row.targetId), mediaKind: row.liveWorkMedia ? String(row.liveWorkMedia) : null }
          : projectId === null && kind === "resource" && row.resourceKind && !row.resourceWork
            ? { kind: "resource", id: String(row.targetId), mediaKind: String(row.resourceKind) }
            : undefined;
        add(place.key, this.item(place, { key: `conversation:${id}`, type, title, detail, open: { kind: "conversation", id, general: isTopic, ...(dockPlace ? { place: dockPlace } : {}) }, updatedAt: String(row.updatedAt), running: scan.active().has(id) }), String(row.updatedAt));
      }
    } else if (isMedia(type)) {
      const recent = places.get("");
      if (recent && (!one || only === "")) {
        // "最近" lists a work once (A-105): the resource of it last read or watched there is what opens. A resource of no work is its own entry.
        // An item dismissed in “最近” stays hidden until a newer action on it happens in “最近” (A-129).
        const dismissals = new Map(this.all<{ key: string; at: string }>("SELECT key, dismissed_at AS at FROM recent_dismissals").map((row) => [row.key, row.at]));
        const seen = new Set<string>();
        for (const row of this.all<Row>(
          `SELECT r.id AS id, r.title AS title, r.work_id AS workId, w.title AS wTitle, w.projection_json AS wProjection, w.cover_id AS coverId, p.last_interaction_at AS at
           FROM progress p JOIN resources r ON r.id = p.resource_id LEFT JOIN works w ON w.id = r.work_id
           WHERE p.context_id = '' AND COALESCE(w.media_kind, r.kind) = ? AND ${inLibrarySql("r")} ORDER BY p.last_interaction_at DESC, r.id`, type)) {
          const id = String(row.id);
          const workId = row.workId && row.wTitle !== null ? String(row.workId) : null;
          const key = workId ? `work:${workId}` : `resource:${id}`;
          if (seen.has(key) || !scan.openable(id)) continue;
          seen.add(key);
          const dismissedAt = dismissals.get(key);
          if (dismissedAt !== undefined && String(row.at) <= dismissedAt) continue;
          const title = workId ? workTitle(row.wTitle, row.wProjection) : shownName(String(row.title));
          add("", this.item(recent, {
            key, type, title, open: { kind: "resource", id, workId, mediaKind: type }, updatedAt: String(row.at),
            coverId: row.coverId ? String(row.coverId) : null, progress: this.progressOf("", id, null),
          }), String(row.at));
        }
      }
      const projectRows = this.all<Row>(
        `SELECT pm.id AS materialId, pm.kind AS materialKind, pm.origin AS materialOrigin, pm.target_id AS targetId, pm.added_at AS addedAt, pm.project_id AS k,
           w.title AS wTitle, w.projection_json AS wProjection, w.cover_id AS wCover,
           r.title AS rTitle, r.ordinal_label AS rOrdinal, r.work_id AS rWork,
           COALESCE(rw.title, remw.title) AS rwTitle, rw.projection_json AS rwProjection, rw.cover_id AS rwCover,
           (SELECT MAX(p.last_interaction_at) FROM progress p JOIN resources pr ON pr.id = p.resource_id
             WHERE p.context_id = pm.project_id AND ((pm.kind = 'work' AND pr.work_id = pm.target_id) OR (pm.kind = 'resource' AND pr.id = pm.target_id))) AS seenAt
         FROM project_materials pm
         LEFT JOIN works w ON pm.kind = 'work' AND w.id = pm.target_id
         LEFT JOIN resources r ON pm.kind = 'resource' AND r.id = pm.target_id
         LEFT JOIN works rw ON rw.id = r.work_id
         LEFT JOIN removed_works remw ON remw.id = r.work_id
         WHERE ((pm.kind = 'work' AND w.media_kind = ? AND EXISTS (SELECT 1 FROM resources wr WHERE wr.work_id = w.id AND ${inLibrarySql("wr")} AND ${availableResourceSql("wr")}))
             OR (pm.kind = 'resource' AND COALESCE(rw.media_kind, remw.media_kind, r.kind) = ? AND ${inLibrarySql("r")}))
           ${one ? "AND pm.project_id = ?" : ""}`, type, type, ...(one ? [only] : []));
      // Pass 1: emit whole-work rows and record every work family they cover so auto-opened episode rows collapse under the work.
      const coveredWorks = new Map<string, Set<string>>();
      for (const row of projectRows) {
        if (row.materialKind !== "work") continue;
        const place = places.get(String(row.k));
        if (!place) continue;
        const targetId = String(row.targetId);
        const at = latestMaterialAt(row.seenAt, row.addedAt);
        let covered = coveredWorks.get(place.key);
        if (!covered) {
          covered = new Set<string>();
          coveredWorks.set(place.key, covered);
        }
        for (const familyId of resolveWorkFamily(this.store, targetId)) covered.add(familyId);
        add(place.key, this.item(place, {
          key: `work:${targetId}`, type, title: workTitle(row.wTitle, row.wProjection), open: { kind: "work", id: targetId, mediaKind: type }, updatedAt: at,
          materialId: String(row.materialId),
          coverId: row.wCover ? String(row.wCover) : null, progress: this.progressOf(place.key, null, targetId),
        }), at);
      }
      // Pass 2: emit standalone or manually pinned resource rows; skip auto-added episodes covered by a work row in the same project.
      for (const row of projectRows) {
        if (row.materialKind !== "resource") continue;
        const place = places.get(String(row.k));
        if (!place) continue;
        const targetId = String(row.targetId);
        const rWork = row.rWork ? String(row.rWork) : null;
        if (row.materialOrigin === "auto" && rWork && coveredWorks.get(place.key)?.has(rWork)) continue;
        if (!scan.openable(targetId)) continue;
        const at = latestMaterialAt(row.seenAt, row.addedAt);
        const parent = rWork && row.rwTitle ? workTitle(row.rwTitle, row.rwProjection) : null;
        const ordinal = row.rOrdinal ? String(row.rOrdinal) : null;
        const raw = String(row.rTitle);
        const title = formatResourceDisplayName({ resourceTitle: raw, workTitle: parent, ordinalLabel: ordinal });
        add(place.key, this.item(place, {
          key: `resource:${targetId}`, type, title, detail: resourceDetail(raw, title, parent, ordinal),
          open: { kind: "resource", id: targetId, workId: rWork, mediaKind: type }, updatedAt: at, materialId: String(row.materialId),
          coverId: row.rwCover ? String(row.rwCover) : null, progress: this.progressOf(place.key, targetId, null),
        }), at);
      }
    } else if (isObjectType(type)) {
      for (const row of this.all<Row>(`SELECT id, title, updated_at AS updatedAt, project_id AS k FROM ${OBJECT_TABLE[type]} WHERE project_id IS NOT NULL ${one ? "AND project_id = ?" : ""}`, ...(one ? [only] : []))) {
        // The objects of a project belong to the project: "最近" has none.
        const place = places.get(String(row.k));
        if (!place || place.kind === "recent") continue;
        add(place.key, this.item(place, { key: `${type}:${row.id}`, type, title: String(row.title), open: { kind: type, id: String(row.id) }, updatedAt: String(row.updatedAt) }), String(row.updatedAt));
      }
    }
    for (const list of found.values()) list.sort(byActivity);
    return found;
  }

  /** The things each place offers of the kinds asked for: per kind, and (`all`) every kind in one list by latest activity (A-103, A-157). */
  private lists(types: readonly SidebarItemType[], places: Map<string, Place>, scan: Scan, only?: string, homeOnly = false): Map<string, Map<SidebarItemType | "all", Entry[]>> {
    const found = new Map<string, Map<SidebarItemType | "all", Entry[]>>();
    for (const type of types) {
      for (const [key, list] of this.entries(type, places, scan, only, homeOnly)) {
        const inner = found.get(key) ?? new Map<SidebarItemType | "all", Entry[]>();
        inner.set(type, list);
        found.set(key, inner);
      }
    }
    if (types.length > 1) {
      for (const inner of found.values()) inner.set("all", [...inner.values()].flat().sort(byActivity));
    }
    return found;
  }

  /**
   * Note view (`view === "note"`, A-157 / #210): groups every non-deleted note by its work (canonicalized across Bangumi virtual entry siblings so
   * a work referenced by multiple projects appears once with all its notes) plus a bottom "随手记" bucket for work-less notes (omitted when empty
   * or under `noteFilter === "project"`).
   */
  private noteBuckets(scan: Scan, noteFilter: NoteSidebarFilter, contextId: ContextId): Array<{ groupId: string; kind: "work" | "scratchpad"; mediaKind: string | null; name: string; entries: Entry[] }> {
    const filterByProject = noteFilter === "project" && Boolean(contextId) && Boolean(this.one("SELECT 1 FROM projects WHERE id = ?", contextId));
    const allowedWorkIds = new Set<string>();
    const familyMemo = new Map<string, string[]>();
    const familyOf = (workId: string): string[] => {
      let family = familyMemo.get(workId);
      if (!family) {
        family = resolveWorkFamily(this.store, workId);
        familyMemo.set(workId, family);
      }
      return family;
    };
    if (filterByProject && contextId) {
      const directWorks = this.all<{ id: string }>("SELECT target_id AS id FROM project_materials WHERE project_id = ? AND kind = 'work'", contextId);
      const resourceWorks = this.all<{ id: string }>(
        "SELECT DISTINCT r.work_id AS id FROM project_materials pm JOIN resources r ON r.id = pm.target_id WHERE pm.project_id = ? AND pm.kind = 'resource' AND r.work_id IS NOT NULL",
        contextId,
      );
      for (const row of [...directWorks, ...resourceWorks]) {
        for (const fid of familyOf(row.id)) allowedWorkIds.add(fid);
      }
    }

    const resourcesMap = new Map(this.all<{ id: string; workId: string | null; kind: string }>("SELECT id, work_id AS workId, kind FROM resources").map((row) => [row.id, row]));
    const worksMap = new Map(this.all<{ id: string; title: string; projection: string; mediaKind: string | null }>("SELECT id, title, projection_json AS projection, media_kind AS mediaKind FROM works").map((row) => [row.id, row]));
    const removedWorksMap = new Map(this.all<{ id: string; title: string }>("SELECT id, title FROM removed_works").map((row) => [row.id, row.title]));
    const sources = new Map<string, { resourceId: string; workId: string | null }>();
    for (const ref of this.all<Row>("SELECT f.from_object_id AS noteId, a.resource_id AS resourceId, a.work_id AS workId FROM refs f JOIN anchors a ON a.id = f.to_id WHERE f.to_kind = 'anchor' ORDER BY f.rowid")) {
      const id = String(ref.noteId);
      const known = sources.get(id);
      if (!known) sources.set(id, { resourceId: String(ref.resourceId), workId: ref.workId ? String(ref.workId) : null });
      else if (!known.workId && ref.workId) known.workId = String(ref.workId);
    }

    const recentPlace: Place = { key: "", id: null, kind: "recent", name: null };
    const workBuckets = new Map<string, { groupId: string; mediaKind: string | null; name: string; entries: Entry[] }>();
    const scratchpadEntries: Entry[] = [];

    for (const row of this.all<{ id: string; title: string; updatedAt: string; ownWork: string | null; scopeResource: string | null }>(
      `SELECT o.id AS id, o.title AS title, o.updated_at AS updatedAt, o.work_id AS ownWork,
         CASE WHEN json_valid(o.scope_json) THEN json_extract(o.scope_json, '$.resourceId') END AS scopeResource
       FROM content_objects o
       WHERE o.type = 'notes.document' AND o.deleted_at IS NULL`,
    )) {
      const source = sources.get(row.id);
      const resourceId = source?.resourceId ?? row.scopeResource ?? null;
      const resource = resourceId ? resourcesMap.get(resourceId) : undefined;
      const rawWorkId = row.ownWork ?? source?.workId ?? resource?.workId ?? null;
      if (rawWorkId) {
        const family = familyOf(rawWorkId);
        if (filterByProject && !family.some((fid) => allowedWorkIds.has(fid))) continue;
        const canonicalId = family.find((fid) => worksMap.has(fid)) ?? family[0] ?? rawWorkId;
        const liveWork = worksMap.get(canonicalId) ?? worksMap.get(rawWorkId);
        const name = liveWork ? workTitle(liveWork.title, liveWork.projection) : (removedWorksMap.get(canonicalId) ?? removedWorksMap.get(rawWorkId) ?? rawWorkId);
        const mediaKind = liveWork?.mediaKind ?? null;
        const dockPlace: SidebarPlace | undefined = liveWork ? { kind: "work", id: liveWork.id, mediaKind } : undefined;
        let bucket = workBuckets.get(canonicalId);
        if (!bucket) {
          bucket = { groupId: canonicalId, mediaKind, name, entries: [] };
          workBuckets.set(canonicalId, bucket);
        }
        bucket.entries.push({
          at: row.updatedAt,
          item: this.item(recentPlace, {
            key: `note:${row.id}`,
            type: "note",
            title: row.title,
            detail: name,
            open: { kind: "note", id: row.id, ...(dockPlace ? { place: dockPlace } : {}) },
            updatedAt: row.updatedAt,
            materialId: null,
          }),
        });
      } else {
        if (filterByProject) continue;
        const dockPlace: SidebarPlace | undefined = resourceId && resource && !resource.workId && scan.openable(resourceId)
          ? { kind: "resource", id: resourceId, mediaKind: resource.kind }
          : undefined;
        scratchpadEntries.push({
          at: row.updatedAt,
          item: this.item(recentPlace, {
            key: `note:${row.id}`,
            type: "note",
            title: row.title,
            detail: null,
            open: { kind: "note", id: row.id, ...(dockPlace ? { place: dockPlace } : {}) },
            updatedAt: row.updatedAt,
            materialId: null,
          }),
        });
      }
    }

    const sortedWorks: Array<{ groupId: string; kind: "work" | "scratchpad"; mediaKind: string | null; name: string; entries: Entry[] }> = [];
    for (const bucket of workBuckets.values()) {
      bucket.entries.sort(byActivity);
      sortedWorks.push({ ...bucket, kind: "work" });
    }
    sortedWorks.sort((a, b) => {
      const atA = a.entries[0]?.at ?? "";
      const atB = b.entries[0]?.at ?? "";
      if (atA !== atB) return atA < atB ? 1 : -1;
      return a.groupId.localeCompare(b.groupId);
    });
    if (scratchpadEntries.length > 0) {
      scratchpadEntries.sort(byActivity);
      sortedWorks.push({ groupId: SCRATCHPAD_ID, kind: "scratchpad", mediaKind: null, name: SCRATCHPAD_NAME, entries: scratchpadEntries });
    }
    return sortedWorks;
  }

  /**
   * Conversation view (`view === "conversation"`, A-157 / #210): flat recency timeline across active projects, works/resources, and free chats,
   * with lightweight ownership tags and filter support (`all` | `project` | `work` | `free`).
   */
  private conversationEntries(scan: Scan, filter: ConversationSidebarFilter): { entries: Entry[]; projects: Array<{ id: string; name: string }> } {
    const projects = this.activeProjects();
    const projectNames = new Map(projects.map((p) => [p.id, p.name]));
    const entries: Entry[] = [];
    for (const row of this.all<Row>(
      `SELECT s.id AS id, s.title AS title, s.kind AS kind, s.target_id AS targetId, s.updated_at AS updatedAt, COALESCE(s.project_id, '') AS k,
         r.title AS resourceTitle, r.ordinal_label AS resourceOrdinal,
         COALESCE(rw.title, remw.title) AS resourceWorkTitle, rw.projection_json AS resourceWorkProjection,
         COALESCE(w.title, remw2.title) AS workTitle, w.projection_json AS workProjection,
         w.id AS liveWork, w.media_kind AS liveWorkMedia, r.work_id AS resourceWork, r.kind AS resourceKind
       FROM agent_sessions s
       LEFT JOIN projects p ON p.id = s.project_id
       LEFT JOIN resources r ON s.kind = 'resource' AND r.id = s.target_id
       LEFT JOIN works rw ON rw.id = r.work_id
       LEFT JOIN removed_works remw ON remw.id = r.work_id
       LEFT JOIN works w ON s.kind = 'work' AND w.id = s.target_id
       LEFT JOIN removed_works remw2 ON s.kind = 'work' AND remw2.id = s.target_id
       WHERE s.project_id IS NULL OR p.status = 'active'`)) {
      const id = String(row.id);
      const kind = String(row.kind);
      const projectId = row.k ? String(row.k) : null;
      if (!scan.listedSession({ id, kind, projectId })) continue;
      if (kind === "resource" && row.targetId && !scan.openable(String(row.targetId))) continue;
      const isTopic = kind === "shared" || kind === "project" || (projectId === null && (kind === "work" || kind === "resource"));
      let title = String(row.title);
      let detail: string | null = null;
      let workLabel: string | null = null;
      if (row.resourceTitle) {
        const raw = String(row.resourceTitle);
        const parent = row.resourceWorkTitle ? workTitle(row.resourceWorkTitle, row.resourceWorkProjection) : null;
        const ordinal = row.resourceOrdinal ? String(row.resourceOrdinal) : null;
        const formatted = formatResourceDisplayName({ resourceTitle: raw, workTitle: parent, ordinalLabel: ordinal });
        workLabel = parent ?? formatted;
        if (projectId === null && title !== raw && title !== formatted) {
          detail = formatted;
        } else {
          title = formatted;
          detail = resourceDetail(raw, title, parent, ordinal);
        }
      } else if (row.workTitle) {
        const wTitle = workTitle(row.workTitle, row.workProjection);
        workLabel = wTitle;
        if (projectId === null && title !== wTitle) {
          detail = wTitle;
        } else {
          title = wTitle;
        }
      }
      const owner: SidebarOwner = projectId !== null
        ? { kind: "project", label: projectNames.get(projectId) ?? null }
        : kind === "work" || kind === "resource"
          ? { kind: "work", label: workLabel }
          : { kind: "free", label: null };
      if (filter !== "all" && owner.kind !== filter) continue;

      const dockPlace: SidebarPlace | undefined = projectId === null && kind === "work" && row.liveWork
        ? { kind: "work", id: String(row.targetId), mediaKind: row.liveWorkMedia ? String(row.liveWorkMedia) : null }
        : projectId === null && kind === "resource" && row.resourceKind && !row.resourceWork
          ? { kind: "resource", id: String(row.targetId), mediaKind: String(row.resourceKind) }
          : undefined;
      const place: Place = projectId
        ? { key: projectId, id: projectId, kind: "project", name: projectNames.get(projectId) ?? null }
        : { key: "", id: null, kind: "recent", name: null };
      entries.push({
        at: String(row.updatedAt),
        item: this.item(place, {
          key: `conversation:${id}`,
          type: "conversation",
          title,
          detail,
          owner,
          open: { kind: "conversation", id, general: isTopic, ...(dockPlace ? { place: dockPlace } : {}) },
          updatedAt: String(row.updatedAt),
          running: scan.active().has(id),
        }),
      });
    }
    entries.sort(byActivity);
    return { entries, projects };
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

  private downloadSummary(): DownloadSidebarSummary {
    const rows = this.all<{ state: string; seeding: number }>("SELECT state, seeding FROM acquisition_jobs");
    const counts = { all: rows.length, active: 0, queued: 0, paused: 0, seeding: 0, done: 0, problem: 0 };
    for (const row of rows) {
      if (row.state === "queued") counts.queued += 1;
      else if (row.state === "paused") counts.paused += 1;
      else if (row.state === "done") {
        counts.done += 1;
        if (row.seeding === 1) counts.seeding += 1;
      } else if (row.state === "failed" || row.state === "cancelled") counts.problem += 1;
      else counts.active += 1;
    }
    const workRows = this.all<{ workId: string; title: string | null; mediaKind: string | null; count: number }>(
      `SELECT j.work_id AS workId, COALESCE(w.title, MAX(j.name)) AS title, w.media_kind AS mediaKind, COUNT(*) AS count
       FROM acquisition_jobs j
       LEFT JOIN works w ON w.id = j.work_id
       WHERE j.work_id IS NOT NULL AND j.work_id <> ''
       GROUP BY j.work_id
       ORDER BY MAX(j.updated_at) DESC
       LIMIT 20`,
    );
    const settings = readAcquisitionSettings(this.store.sqlite);
    return {
      counts,
      works: workRows.map((row) => ({
        workId: row.workId,
        title: String(row.title || row.workId),
        mediaKind: row.mediaKind ?? null,
        count: Number(row.count) || 0,
      })),
      speedLimits: { downKbps: settings.downKbps, upKbps: settings.upKbps },
    };
  }

  /** Hide a work (`work:<id>`) or standalone resource (`resource:<id>`) in "最近" until a newer action happens there (A-129). */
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

  /** Restore an item dismissed in “最近” (`workspace.undismissRecent`, A-129). */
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

  /** The sidebar of one view (`workspace.sidebar`, A-157). */
  sidebar(input: { view: RailView; perGroup?: number; open?: ContextId[]; contextId?: ContextId; noteFilter?: NoteSidebarFilter; conversationFilter?: ConversationSidebarFilter }): SidebarView {
    const perGroup = input.perGroup ?? sidebarShown(input.view);
    if (input.view === "downloads") {
      return {
        view: input.view,
        groups: [],
        conversations: null,
        downloads: this.downloads(undefined, perGroup),
        downloadSummary: this.downloadSummary(),
      };
    }
    const scan = new Scan(this.store);
    if (input.view === "note") {
      const buckets = this.noteBuckets(scan, input.noteFilter ?? "all", input.contextId ?? null);
      const groups: SidebarGroup[] = buckets.map((bucket) => {
        const { items, next } = cut(bucket.entries, undefined, perGroup);
        return {
          contextId: null,
          kind: bucket.kind,
          groupId: bucket.groupId,
          ...(bucket.kind === "work" ? { mediaKind: bucket.mediaKind } : {}),
          name: bucket.name,
          sections: [{ type: "note", total: bucket.entries.length, items, loaded: true, nextCursor: next }],
        };
      });
      return { view: input.view, groups, conversations: null, downloads: null };
    }
    if (input.view === "conversation") {
      const { entries, projects } = this.conversationEntries(scan, input.conversationFilter ?? "all");
      const { items, next } = cut(entries, undefined, perGroup);
      return {
        view: input.view,
        groups: [],
        conversations: { type: "conversation", total: entries.length, items, loaded: true, nextCursor: next },
        projects,
        downloads: null,
      };
    }
    const own = itemTypeOfView(input.view);
    const homeOnly = input.view === "home";
    const places = this.places();
    const lists = this.lists(own ? [own] : HOME_ITEM_TYPES, new Map(places.map((place) => [place.key, place])), scan, undefined, homeOnly);
    const wanted = input.open ? new Set(input.open.map(contextKey)) : null;
    const groups: SidebarGroup[] = [];
    for (const place of places) {
      // The objects of a project belong to the project: a view of them has no "最近".
      if (place.kind === "recent" && own && isObjectType(own)) continue;
      // The home lists top-level kinds in one mixed list (A-103, A-157); a view of one kind lists the place even when it is empty, so it can say so.
      const type: SidebarItemType | "all" = own ?? "all";
      const list = lists.get(place.key)?.get(type) ?? [];
      const open = wanted === null || wanted.has(place.key);
      const { items, next } = open ? cut(list, undefined, perGroup) : { items: [], next: null };
      groups.push({ contextId: place.id, kind: place.kind, name: place.name ?? RECENT_NAME, sections: [{ type, total: list.length, items, loaded: open || list.length === 0, nextCursor: next }] });
    }
    return { view: input.view, groups, conversations: null, downloads: null };
  }

  /** More of one list (`workspace.items`, A-157). A project or group that is gone answers with an empty list. */
  items(input: { view: RailView; contextId: ContextId; type?: SidebarItemType; groupId?: string; conversationFilter?: ConversationSidebarFilter; limit: number; cursor?: string }): { type: SidebarItemType | "download" | "all"; contextId: ContextId; total: number; items: SidebarItem[]; nextCursor: string | null } {
    if (input.view === "downloads") {
      const section = this.downloads(input.cursor, input.limit);
      return { type: "download", contextId: null, total: section.total, items: section.items, nextCursor: section.nextCursor };
    }
    const scan = new Scan(this.store);
    if (input.view === "note") {
      if (!input.groupId) return { type: "note", contextId: input.contextId, total: 0, items: [], nextCursor: null };
      const bucket = this.noteBuckets(scan, "all", null).find((item) => item.groupId === input.groupId);
      if (!bucket) return { type: "note", contextId: input.contextId, total: 0, items: [], nextCursor: null };
      const { items, next } = cut(bucket.entries, input.cursor, input.limit);
      return { type: "note", contextId: input.contextId, total: bucket.entries.length, items, nextCursor: next };
    }
    if (input.view === "conversation") {
      const { entries } = this.conversationEntries(scan, input.conversationFilter ?? "all");
      const { items, next } = cut(entries, input.cursor, input.limit);
      return { type: "conversation", contextId: input.contextId, total: entries.length, items, nextCursor: next };
    }
    const own = itemTypeOfView(input.view) ?? input.type ?? null;
    const type: SidebarItemType | "all" = own ?? "all";
    const homeOnly = input.view === "home";
    if (homeOnly && own === "note") return { type: "note", contextId: input.contextId, total: 0, items: [], nextCursor: null };
    const place = this.place(input.contextId);
    if (!place || (place.kind === "recent" && own && isObjectType(own))) return { type, contextId: input.contextId, total: 0, items: [], nextCursor: null };
    const list = this.lists(own ? [own] : HOME_ITEM_TYPES, new Map([[place.key, place]]), scan, place.key, homeOnly).get(place.key)?.get(type) ?? [];
    const { items, next } = cut(list, input.cursor, input.limit);
    return { type, contextId: input.contextId, total: list.length, items, nextCursor: next };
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
          if (projectId === null && title !== raw && title !== formatted) {
            detail = formatted;
          } else {
            title = formatted;
            detail = resourceDetail(raw, title, parent, ordinal);
          }
        } else if (row.workTitle) {
          const wTitle = workTitle(row.workTitle, row.workProjection);
          if (projectId === null && title !== wTitle) {
            detail = wTitle;
          } else {
            title = wTitle;
          }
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
