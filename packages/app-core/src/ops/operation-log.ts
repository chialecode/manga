import type { DrizzleStore } from "@manga/storage-drizzle";
import { escapeLike } from "../shared/utils.ts";

/**
 * The operation log (A-49): what the user, the Agent and the system did that changed something. It is written by the one place
 * every command passes through, after the command finished, so a handler cannot forget it. Reading, paging and playing are not
 * logged. An entry holds names and identifiers, never credentials, text of notes or books, or pictures.
 */
export const LOG_RETENTION_DAYS = 180;
export const LOG_RETENTION_ROWS = 50_000;
const PRUNE_EVERY = 500;
/**
 * Changes made in a run, like the zoom and fit buttons of a reader or a dragged volume, are one line: a repeat of the newest entry by
 * the same actor on the same object within this window updates that line instead of adding another.
 */
export const LOG_COALESCE_MS = 60_000;
const COALESCED = new Set(["settings.setMedia"]);

export type LogActorKind = "user" | "agent" | "system";
export type LogEntry = {
  id: number;
  at: string;
  actorKind: LogActorKind;
  actorId: string | null;
  runId: string | null;
  category: string;
  action: string;
  objectKind: string | null;
  objectId: string | null;
  objectLabel: string | null;
  summaryKey: string;
  summaryParams: Record<string, string | number>;
  outcome: "ok" | "error";
  errorCode: string | null;
  requestId: string | null;
};

export type LogInput = {
  actorKind: LogActorKind;
  actorId?: string | null;
  runId?: string | null;
  category: string;
  action: string;
  objectKind?: string | null;
  objectId?: string | null;
  objectLabel?: string | null;
  summaryKey?: string;
  summaryParams?: Record<string, string | number>;
  outcome: "ok" | "error";
  errorCode?: string | null;
  requestId?: string | null;
};

/** Which commands are logged and under which category. Anything not listed is a read, or a change too frequent to be worth a line (page turns, bookmarks, typing). */
export const LOGGED_COMMANDS: Readonly<Record<string, string>> = {
  "library.importText": "library", "library.importEpub": "library", "library.importDocument": "library", "works.importDirectory": "library",
  "library.indexExternal": "library", "library.rebuildIndex": "library", "library.repairSource": "library",
  "works.setKind": "library", "works.moveResource": "library", "works.reidentify": "library", "library.removeOutside": "library", "works.delete": "library", "works.setOrdinal": "library", "works.setShelf": "library",
  "library.paths.add": "scan", "library.paths.update": "scan", "library.paths.remove": "scan", "library.scan.start": "scan", "library.scan.cancel": "scan", "library.scan.setSchedule": "scan",
  "works.setOverride": "metadata", "covers.select": "metadata", "covers.lock": "metadata", "covers.fromImage": "metadata",
  "metadata.setProvider": "metadata", "metadata.createWork": "metadata", "metadata.link": "metadata", "metadata.unlink": "metadata", "metadata.refresh": "metadata", "metadata.findMissing": "metadata",
  "notes.create": "notes", "notes.setWork": "notes", "notes.delete": "notes", "notes.undelete": "notes", "notes.restore": "notes", "notes.undo": "notes", "screenshot.tags": "notes", "records.batchTags": "notes",
  "capture.start": "recording", "capture.stop": "recording", "capture.retain": "recording", "capture.tags": "recording", "capture.delete": "recording", "capture.transcribe": "recording", "capture.retry": "recording", "capture.cancel": "recording", "capture.organize": "recording", "capture.acceptDraft": "recording",
  "agent.send": "agent", "agent.cancel": "agent", "agent.retry": "agent",
  "settings.setModule": "settings", "settings.setRuntime": "settings", "settings.setRecording": "settings", "settings.setMedia": "settings", "settings.skipAi": "settings",
  "quickTasks.save": "settings", "quickTasks.delete": "settings", "quickTasks.reorder": "settings", "quickTasks.restore": "settings",
  "connections.upsert": "connections", "connections.delete": "connections", "connections.test": "connections", "connections.setProfile": "connections", "connections.probe": "connections",
  "providers.add": "connections", "providers.setKey": "connections", "providers.deleteAccount": "connections",
  "settings.setAgent": "settings", "agent.trace.clear": "settings",
  "library.exportPackage": "backup", "library.importPackage": "backup", "package.importResolved": "backup",
  "settings.proposeLocations": "backup", "settings.applyLocations": "backup", "settings.setLayout": "backup", "settings.cleanLegacyLocation": "backup", "settings.recoverJobs": "backup",
  "inventory.repair": "backup", "inventory.scan": "backup",
  "video.playCopy": "library",
  "project.create": "projects", "project.update": "projects", "project.delete": "projects", "project.addMaterial": "projects", "project.removeMaterial": "projects", "project.importTerms": "projects", "project.exportPackage": "projects", "project.importPackage": "projects",
  "conversation.new": "agent", "conversation.resume": "agent", "conversation.rename": "agent", "conversation.move": "agent", "conversation.promoteToProject": "agent", "conversation.delete": "agent", "conversation.deleteAll": "agent",
  "whiteboard.create": "canvas", "whiteboard.rename": "canvas", "whiteboard.delete": "canvas",
  "mindmap.create": "canvas", "mindmap.rename": "canvas", "mindmap.delete": "canvas", "mindmap.setTheme": "canvas", "mindmap.export": "canvas",
  "draft.create": "copy", "draft.rename": "copy", "draft.delete": "copy", "draft.restore": "copy",
  "draft.suggest": "copy", "draft.adopt": "copy", "draft.undoAdopt": "copy",
  "semantic.configure": "semantic", "semantic.rebuild": "semantic", "semantic.cancel": "semantic", "semantic.update": "semantic", "semantic.clear": "semantic",
  "webpage.fetch": "research", "webpage.delete": "research", "excerpt.create": "research", "excerpt.update": "research", "excerpt.delete": "research", "excerpt.follow": "research",
  "plugin.install": "plugins", "plugin.enable": "plugins", "plugin.disable": "plugins", "plugin.rollback": "plugins", "plugin.uninstall": "plugins", "plugin.exportData": "plugins", "plugin.deleteData": "plugins",
  "plugin.trust.add": "plugins", "plugin.trust.remove": "plugins",
  "acquisition.confirm": "acquisition", "acquisition.saveRule": "acquisition", "acquisition.manageRule": "acquisition",
  "acquisition.add": "acquisition", "acquisition.addBatch": "acquisition", "acquisition.select": "acquisition", "acquisition.updateFiles": "acquisition", "acquisition.pause": "acquisition", "acquisition.resume": "acquisition", "acquisition.cancel": "acquisition", "acquisition.remove": "acquisition",
  "acquisition.retryPublish": "acquisition", "acquisition.retryImport": "acquisition", "acquisition.restart": "acquisition", "acquisition.setSeeding": "acquisition", "acquisition.updateSettings": "acquisition", "acquisition.revealEntry": "acquisition", "acquisition.setSourceConfig": "acquisition",
  "danmaku.choose": "danmaku", "danmaku.setCredentials": "danmaku", "danmaku.clearCache": "danmaku",
  "roughcut.create": "roughcut", "roughcut.rename": "roughcut", "roughcut.delete": "roughcut", "roughcut.export": "roughcut", "roughcut.cancel": "roughcut",
  "clip.create": "clips", "clip.update": "clips", "clip.delete": "clips", "clip.tags": "clips",
  "dictionary.add": "recording", "dictionary.update": "recording", "dictionary.remove": "recording", "dictionary.importMetadata": "recording",
  "update.check": "settings", "update.restartToUpdate": "settings", "update.settings.set": "settings", "update.unskip": "settings",
};

type Row = {
  id: number; at: string; actor_kind: LogActorKind; actor_id: string | null; run_id: string | null; category: string; action: string;
  object_kind: string | null; object_id: string | null; object_label: string | null; summary_key: string; summary_params_json: string;
  outcome: "ok" | "error"; error_code: string | null; request_id: string | null;
};

const entryOf = (row: Row): LogEntry => ({
  id: row.id, at: row.at, actorKind: row.actor_kind, actorId: row.actor_id, runId: row.run_id, category: row.category, action: row.action,
  objectKind: row.object_kind, objectId: row.object_id, objectLabel: row.object_label, summaryKey: row.summary_key,
  summaryParams: JSON.parse(row.summary_params_json) as Record<string, string | number>, outcome: row.outcome, errorCode: row.error_code, requestId: row.request_id,
});

const clip = (value: string | null | undefined, max: number) => (value && value.length > max ? `${value.slice(0, max)}…` : value ?? null);

export class OperationLog {
  private readonly store: DrizzleStore;
  private readonly now: () => number;
  private since = 0;

  private readonly build: Record<string, string>;

  constructor(store: DrizzleStore, now: () => number = Date.now, build: Record<string, string> = {}) {
    this.build = build;
    this.store = store;
    this.now = now;
    this.prune();
  }

  /** Only structured classifications cross this boundary. Network responses, paths and command payloads stay out. */
  failure(action: string, reason: string, fields: Record<string, string | number> = {}, objectId?: string) {
    try {
      this.record({ actorKind: "system", category: action.split(".")[0]!, action, objectId,
        outcome: "error", errorCode: /^[A-Za-z0-9_-]{1,48}$/.test(reason) ? reason : "UNKNOWN", summaryParams: fields });
    } catch { /* diagnostics must not interrupt recovery or shutdown */ }
  }

  record(input: LogInput): void {
    const params = { ...(input.summaryParams ?? {}), ...(input.outcome === "error" ? this.build : {}) };
    for (const [key, value] of Object.entries(params)) if (typeof value === "string") params[key] = clip(value, 120) ?? "";
    const at = new Date(this.now()).toISOString();
    if (input.outcome === "ok" && COALESCED.has(input.action)) {
      const last = this.store.sqlite.prepare("SELECT id, at, actor_kind, actor_id, action, object_id, outcome FROM operation_log ORDER BY id DESC LIMIT 1").get() as
        Pick<Row, "id" | "at" | "actor_kind" | "actor_id" | "action" | "object_id" | "outcome"> | undefined;
      if (last && last.action === input.action && last.outcome === "ok" && last.actor_kind === input.actorKind && last.actor_id === (input.actorId ?? null)
        && last.object_id === (input.objectId ?? null) && this.now() - Date.parse(last.at) < LOG_COALESCE_MS) {
        this.store.sqlite.prepare("UPDATE operation_log SET at = ?, summary_params_json = ?, request_id = ? WHERE id = ?").run(at, JSON.stringify(params), input.requestId ?? null, last.id);
        return;
      }
    }
    this.store.sqlite.prepare(`INSERT INTO operation_log(at, actor_kind, actor_id, run_id, category, action, object_kind, object_id, object_label, summary_key, summary_params_json, outcome, error_code, request_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      at, input.actorKind, input.actorId ?? null, input.runId ?? null, input.category, input.action,
      input.objectKind ?? null, input.objectId ?? null, clip(input.objectLabel, 160), input.summaryKey ?? `log.${input.action}`, JSON.stringify(params), input.outcome, input.errorCode ?? null, input.requestId ?? null,
    );
    this.since += 1;
    if (this.since >= PRUNE_EVERY) this.prune();
  }

  /** Entries newest first. `before` is the id of the last entry the caller already has. */
  query(filter: { category?: string; actorKind?: LogActorKind; outcome?: "ok" | "error"; q?: string; from?: string; to?: string; limit?: number; before?: number } = {}): { entries: LogEntry[]; nextBefore: number | null; total: number } {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (filter.category) { where.push("category = ?"); params.push(filter.category); }
    if (filter.actorKind) { where.push("actor_kind = ?"); params.push(filter.actorKind); }
    if (filter.outcome) { where.push("outcome = ?"); params.push(filter.outcome); }
    if (filter.from) { where.push("at >= ?"); params.push(filter.from); }
    if (filter.to) { where.push("at <= ?"); params.push(filter.to); }
    if (filter.q) { where.push("(object_label LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR object_id = ? OR error_code = ? OR request_id = ?)"); const like = `%${escapeLike(filter.q)}%`; params.push(like, like, filter.q, filter.q, filter.q); }
    const base = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = (this.store.sqlite.prepare(`SELECT COUNT(*) AS n FROM operation_log ${base}`).get(...params) as { n: number }).n;
    const limit = Math.max(1, Math.min(200, Math.floor(filter.limit ?? 50)));
    const paged = filter.before ? `${base ? `${base} AND` : "WHERE"} id < ?` : base;
    const rows = this.store.sqlite.prepare(`SELECT * FROM operation_log ${paged} ORDER BY id DESC LIMIT ?`).all(...params, ...(filter.before ? [filter.before] : []), limit + 1) as Row[];
    const entries = rows.slice(0, limit).map(entryOf);
    return { entries, nextBefore: rows.length > limit ? entries.at(-1)!.id : null, total };
  }

  categories(): string[] {
    return (this.store.sqlite.prepare("SELECT DISTINCT category FROM operation_log ORDER BY category").all() as Array<{ category: string }>).map((row) => row.category);
  }

  /** Drops what is older than the retention window, and the oldest rows beyond the cap. */
  prune(): { removed: number } {
    this.since = 0;
    const cutoff = new Date(this.now() - LOG_RETENTION_DAYS * 86_400_000).toISOString();
    let removed = this.store.sqlite.prepare("DELETE FROM operation_log WHERE at < ?").run(cutoff).changes;
    const over = (this.store.sqlite.prepare("SELECT COUNT(*) AS n FROM operation_log").get() as { n: number }).n - LOG_RETENTION_ROWS;
    if (over > 0) removed += this.store.sqlite.prepare("DELETE FROM operation_log WHERE id IN (SELECT id FROM operation_log ORDER BY id LIMIT ?)").run(over).changes;
    return { removed: Number(removed) };
  }
}

/** The thing a command acted on, found from its input (and result), with a display name read from the library. */
export function describeObject(store: DrizzleStore, input: unknown, value: unknown, action?: string): { kind: string; id: string; label: string | null } | null {
  const source = { ...(typeof value === "object" && value ? value as Record<string, unknown> : {}), ...(typeof input === "object" && input ? input as Record<string, unknown> : {}) };
  const pick = (key: string): string | null => (typeof source[key] === "string" && source[key] ? String(source[key]) : null);
  const label = (sql: string, id: string): string | null => {
    try { return (store.sqlite.prepare(sql).get(id) as { label?: string } | undefined)?.label ?? null; } catch { return null; }
  };
  const exists = (sql: string, id: string): boolean => {
    try { return Boolean(store.sqlite.prepare(sql).get(id)); } catch { return false; }
  };
  // A created draft comes back as `{ draft }`, and it, not the project it was made in, is what the entry is about.
  const created = source.draft && typeof source.draft === "object" && typeof (source.draft as { id?: unknown }).id === "string" ? String((source.draft as { id: string }).id) : null;
  const draftId = pick("draftId") ?? created;
  if (draftId) {
    if (action === "capture.acceptDraft") return { kind: "recording", id: draftId, label: null };
    const draftLabel = label("SELECT title AS label FROM drafts WHERE id = ?", draftId);
    if (draftLabel !== null || exists("SELECT 1 FROM drafts WHERE id = ?", draftId)) {
      return { kind: "draft", id: draftId, label: draftLabel };
    }
    if (exists("SELECT 1 FROM capture_drafts WHERE id = ?", draftId)) {
      return { kind: "recording", id: draftId, label: null };
    }
    return { kind: "draft", id: draftId, label: null };
  }
  const nested = (key: string): string | null => (source[key] && typeof source[key] === "object" && typeof (source[key] as { id?: unknown }).id === "string" ? String((source[key] as { id: string }).id) : null);
  const excerptId = pick("excerptId") ?? nested("excerpt");
  if (excerptId) return { kind: "excerpt", id: excerptId, label: label("SELECT title AS label FROM excerpts WHERE id = ?", excerptId) };
  // Only the page's title is kept, not its address: the entry says which page was meant without writing where it is.
  const pageId = pick("pageId") ?? nested("page");
  if (pageId) return { kind: "page", id: pageId, label: label("SELECT title AS label FROM excerpt_pages WHERE id = ?", pageId) };
  const boardId = pick("boardId");
  if (boardId) return { kind: "whiteboard", id: boardId, label: label("SELECT title AS label FROM whiteboards WHERE id = ?", boardId) };
  const mapId = pick("mapId");
  if (mapId) return { kind: "mindmap", id: mapId, label: label("SELECT title AS label FROM mindmaps WHERE id = ?", mapId) };
  // A sequence's own commands name it; an export, when cancelled, is found by the sequence it belongs to. The entry never says where a finished file went.
  const exported = source.export && typeof source.export === "object" ? (source.export as { cutId?: unknown }).cutId : undefined;
  const cutId = pick("cutId") ?? (typeof exported === "string" && exported ? exported : null) ?? nested("cut");
  if (cutId) return { kind: "roughcut", id: cutId, label: label("SELECT title AS label FROM rough_cuts WHERE id = ?", cutId) };
  const clipId = pick("clipId") ?? nested("clip");
  if (clipId) {
    const clipTitle = source.clip && typeof source.clip === "object" && typeof (source.clip as { title?: unknown }).title === "string"
      ? String((source.clip as { title: string }).title)
      : null;
    return { kind: "clip", id: clipId, label: label("SELECT title AS label FROM video_clips WHERE id = ?", clipId) ?? clipTitle };
  }
  // A plugin is named by its own id (the publisher's), and its label is the name it declares; a trusted key is named by its label.
  const pluginId = pick("pluginId");
  if (pluginId) {
    const name = pick("pluginName") ?? label("SELECT json_extract(manifest_json, '$.name') AS label FROM plugin_versions WHERE plugin_id = ? ORDER BY installed_at DESC LIMIT 1", pluginId) ?? label("SELECT name AS label FROM plugin_leftovers WHERE plugin_id = ?", pluginId);
    return { kind: "plugin", id: pluginId, label: name ?? pluginId };
  }
  // A download is named by the torrent's name once it is known; its source (a magnet link can carry a tracker key) is never part of an entry.
  const downloadId = pick("jobId");
  const download = downloadId ? pick("jobName") ?? label("SELECT name AS label FROM acquisition_jobs WHERE id = ?", downloadId) : null;
  if (downloadId && download !== null) return { kind: "download", id: downloadId, label: download || null };
  // A search source mirror update records only the source identifier and display name, never the user's custom URL.
  const sourceRef = pick("sourceRef");
  if (sourceRef && action === "acquisition.setSourceConfig") {
    const sourceName = source.source && typeof source.source === "object" && typeof (source.source as { name?: unknown }).name === "string"
      ? String((source.source as { name: string }).name)
      : null;
    return { kind: "acquisitionSource", id: sourceRef, label: sourceName ?? sourceRef };
  }
  const keyId = pick("keyId");
  if (keyId) return { kind: "pluginKey", id: keyId, label: label("SELECT label FROM plugin_keys WHERE key_id = ?", keyId) };
  const projectId = pick("projectId");
  if (projectId) return { kind: "project", id: projectId, label: label("SELECT name AS label FROM projects WHERE id = ?", projectId) };
  const workId = pick("workId");
  if (workId) return { kind: "work", id: workId, label: label("SELECT title AS label FROM works WHERE id = ?", workId) };
  const resourceId = pick("resourceId");
  if (resourceId) return { kind: "resource", id: resourceId, label: label("SELECT title AS label FROM resources WHERE id = ?", resourceId) };
  const objectId = pick("objectId");
  if (objectId) return { kind: "note", id: objectId, label: label("SELECT title AS label FROM content_objects WHERE id = ?", objectId) };
  const screenshotId = pick("screenshotId") ?? nested("screenshot");
  if (screenshotId) return { kind: "screenshot", id: screenshotId, label: label("SELECT title AS label FROM screenshots WHERE id = ?", screenshotId) };
  if (action === "records.batchTags" && Array.isArray(source.items)) {
    return { kind: "records", id: String(source.items.length), label: null };
  }
  const pathId = pick("pathId");
  // Only the folder's own name is kept: the log says which path was meant without writing where it is on this machine.
  if (pathId) return { kind: "libraryPath", id: pathId, label: label("SELECT path AS label FROM library_paths WHERE id = ?", pathId)?.split(/[\\/]/).filter(Boolean).pop() ?? null };
  const connectionId = pick("connectionId") ?? pick("id");
  if (connectionId && (pick("connectionId") || pick("baseUrl"))) return { kind: "connection", id: connectionId, label: label("SELECT label FROM provider_connections WHERE id = ?", connectionId) };
  const featureId = pick("featureId");
  if (featureId) return { kind: "module", id: featureId, label: featureId };
  const captureId = pick("captureId");
  if (captureId) return { kind: "recording", id: captureId, label: null };
  const sessionId = pick("sessionId");
  if (sessionId) {
    if (action?.startsWith("capture.")) return { kind: "recording", id: sessionId, label: null };
    const sessionLabel = label("SELECT title AS label FROM agent_sessions WHERE id = ?", sessionId);
    if (sessionLabel !== null || exists("SELECT 1 FROM agent_sessions WHERE id = ?", sessionId)) {
      return { kind: "session", id: sessionId, label: sessionLabel };
    }
    if (exists("SELECT 1 FROM capture_sessions WHERE id = ?", sessionId)) {
      return { kind: "recording", id: sessionId, label: null };
    }
    return { kind: "session", id: sessionId, label: null };
  }
  const runId = pick("runId");
  if (runId) return { kind: "run", id: runId, label: null };
  return null;
}
