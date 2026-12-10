/** The inventory module: what the profile holds on disk, its index and repair. */
import fs from "node:fs";
import path from "node:path";
import { MangaError, LOCATION_PARTITIONS, createId, type CommandEnvelope, type LocationLayout, type ScopeGrant } from "@manga/contracts";
import { defineModule, type MangaModule } from "@manga/plugin-sdk";
import { directoryStats, pathsOverlap, scanDirectoryBatched } from "../locations.ts";
import { absoluteIn } from "../library-locations.ts";
import type { MangaProductApp } from "../product-app.ts";
import { encodeResourceCursor } from "../product-helpers.ts";

/** What these commands use of the application. */
export type InventoryHost = Pick<MangaProductApp, "assertWritable" | "covers" | "grantOf" | "layout" | "resolvePath" | "runtime" | "scanAbort" | "screenshots" | "store" | "uiFacets" | "workFolders">;

export function inventoryModule(app: InventoryHost): MangaModule {
  return defineModule({
    manifest: {
      moduleId: "manga.inventory",
      version: "1.0.0",
      displayName: "资源总览",
      featureId: "inventory",
      contributes: [{ capabilityId: "manga.inventory", version: "1.0.0" }],
      needs: [{ capabilityId: "manga.library", version: "1.0.0", cardinality: "single", required: true }],
      facets: ["service", "ui"],
      conflictsWith: [],
      ownerModuleIds: [],
    },
    activate: (ctx) => {
      if ((ctx.hostFacets ?? []).includes("ui")) {
        app.uiFacets.add("inventory");
        ctx.register({ kind: "subscription", id: `inventory-ui-${ctx.epoch}`, dispose: () => {
          app.uiFacets.delete("inventory");
        } });
      }
      app.runtime.registerCommand("manga.inventory", "inventory.overview", (envelope, signal) => inventory(app, signal, false, app.grantOf(envelope)));
      app.runtime.registerCommand("manga.inventory", "inventory.scan", async (envelope, signal) => {
        app.assertWritable();
        app.scanAbort?.abort();
        app.scanAbort = new AbortController();
        const combined = AbortSignal.any([signal, app.scanAbort.signal]);
        return inventory(app, combined, true, app.grantOf(envelope));
      });
      app.runtime.registerCommand("manga.inventory", "inventory.cancelScan", () => {
        app.scanAbort?.abort();
        return { cancelled: true };
      });
      app.runtime.registerCommand("manga.inventory", "inventory.reveal", (envelope) => revealInventory(app, envelope));
      app.runtime.registerCommand("manga.inventory", "inventory.repair", (envelope) => repairInventory(app, envelope));
    },
    deactivate: () => app.scanAbort?.abort(),
  });
}

export function resourceBytes(app: InventoryHost, resourceId: string): number {
  const lf = app.store.sqlite.prepare("SELECT COALESCE(SUM(CASE WHEN state NOT IN ('unavailable', 'missing') THEN size ELSE 0 END), 0) AS bytes, COUNT(*) AS n FROM library_files WHERE resource_id = ?").get(resourceId) as { bytes: number; n: number } | undefined;
  if (lf && lf.n > 0) return Math.max(0, lf.bytes);
  const row = app.store.sqlite.prepare("SELECT length(CAST(payload_json AS BLOB)) AS bytes FROM resource_revisions WHERE resource_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(resourceId) as { bytes: number } | undefined;
  return row?.bytes ?? 0;
}

export function noteBytes(app: InventoryHost, objectId: string): number {
  const row = app.store.sqlite.prepare("SELECT length(CAST(payload_json AS BLOB)) AS bytes FROM content_objects WHERE id = ?").get(objectId) as { bytes: number } | undefined;
  return row?.bytes ?? 0;
}

function safeAbsoluteIn(root: string, relativePath: string): string | null {
  try { return absoluteIn(root, relativePath); } catch { return null; }
}

function safeFileIn(dir: string, fileName: string | null | undefined): string | null {
  if (!fileName || fileName === "." || fileName.includes("/")) return null;
  return safeAbsoluteIn(dir, fileName);
}

function diskSizeOf(file: string): number | undefined {
  try { return fs.statSync(file).size; } catch { return undefined; }
}

type ResourceFact = {
  id: string;
  title: string;
  kind: string;
  workId: string | null;
  workTitle: string | null;
  createdAt: string;
  bytes: number;
  mediaBytes: number;
  location: string | null;
  hosted: boolean;
  indexed: boolean;
  available: boolean;
  missing: boolean;
};

type ResourceSnapshot = {
  resources: ResourceFact[];
  claimed: Set<string>;
};

function collectResourceSnapshot(app: InventoryHost, attachmentDir: string): ResourceSnapshot {
  const db = app.store.sqlite;
  const claimed = new Set<string>();
  const claim = (file: string) => { if (path.dirname(file) === attachmentDir) claimed.add(path.basename(file)); };

  const revisionSizes = db.prepare("SELECT resource_id AS resourceId, length(CAST(payload_json AS BLOB)) AS bytes, created_at AS createdAt, rowid FROM resource_revisions").all() as Array<{ resourceId: string; bytes: number; createdAt: string; rowid: number }>;
  const latestBytes = new Map<string, { bytes: number; createdAt: string; rowid: number }>();
  for (const row of revisionSizes) {
    const prev = latestBytes.get(row.resourceId);
    if (!prev || row.createdAt > prev.createdAt || (row.createdAt === prev.createdAt && row.rowid > prev.rowid)) latestBytes.set(row.resourceId, row);
  }

  const lfRows = db.prepare(`SELECT lf.resource_id AS resourceId, lf.size AS size, lf.state AS state, lf.relative_path AS relativePath, lp.path AS rootPath, lp.managed AS managed
    FROM library_files lf JOIN library_paths lp ON lp.id = lf.path_id
    WHERE lf.resource_id IS NOT NULL ORDER BY lf.updated_at DESC, lf.rowid DESC`).all() as Array<{
      resourceId: string;
      size: number;
      state: string;
      relativePath: string;
      rootPath: string;
      managed: number;
    }>;
  const lfByResource = new Map<string, { bytes: number; present: number; missing: number; hosted: boolean; location: string | null }>();
  for (const row of lfRows) {
    const entry = lfByResource.get(row.resourceId) ?? { bytes: 0, present: 0, missing: 0, hosted: false, location: null };
    const managed = row.managed === 1;
    const root = managed ? app.store.managedLibraryDir : path.resolve(row.rootPath);
    const abs = safeAbsoluteIn(root, row.relativePath);
    if (managed) {
      entry.hosted = true;
      if (abs) claim(abs);
    }
    const isGone = abs === null || row.state === "unavailable" || row.state === "missing";
    if (isGone) {
      entry.missing += 1;
      if (abs) entry.location ??= abs;
    } else if (managed) {
      const disk = diskSizeOf(abs);
      if (disk === undefined) {
        entry.missing += 1;
        entry.location ??= abs;
      } else {
        entry.present += 1;
        entry.bytes += disk;
        if (entry.present === 1) entry.location = abs;
      }
    } else {
      entry.present += 1;
      entry.bytes += Math.max(0, row.size);
      if (entry.present === 1) entry.location = abs;
    }
    lfByResource.set(row.resourceId, entry);
  }

  const flRows = db.prepare(`SELECT v.resource_id AS resourceId, f.relative_path AS relativePath, f.legacy_path AS legacyPath, f.hosted AS hosted, f.available AS available,
      f.library_path_id AS libraryPathId, lp.path AS rootPath, lp.managed AS managed
    FROM file_locations f JOIN resource_revisions v ON v.id = f.resource_revision_id LEFT JOIN library_paths lp ON lp.id = f.library_path_id
    ORDER BY v.created_at DESC, v.rowid DESC, f.rowid DESC`).all() as Array<{
      resourceId: string;
      relativePath: string;
      legacyPath: string | null;
      hosted: number;
      available: number;
      libraryPathId: string | null;
      rootPath: string | null;
      managed: number | null;
    }>;
  const flByResource = new Map<string, { bytes: number; present: number; missing: number; hosted: boolean; location: string | null }>();
  for (const row of flRows) {
    const isHosted = row.hosted === 1;
    const hostedFile = isHosted ? safeAbsoluteIn(app.store.managedLibraryDir, row.relativePath) : null;
    if (hostedFile) claim(hostedFile);
    if (lfByResource.has(row.resourceId) || flByResource.has(row.resourceId)) continue;
    const entry = { bytes: 0, present: 0, missing: 0, hosted: false, location: null as string | null };
    if (isHosted) {
      entry.hosted = true;
      if (hostedFile === null) {
        entry.missing += 1;
      } else {
        const size = diskSizeOf(hostedFile);
        entry.location = hostedFile;
        if (size === undefined) {
          entry.missing += 1;
        } else {
          entry.present += 1;
          entry.bytes += size;
        }
      }
    } else if (row.libraryPathId && row.rootPath) {
      const root = row.managed === 1 ? app.store.managedLibraryDir : path.resolve(row.rootPath);
      const file = safeAbsoluteIn(root, row.relativePath);
      if (file === null) {
        entry.missing += 1;
      } else {
        entry.location = file;
        if (!row.available) {
          entry.missing += 1;
        } else {
          entry.present += 1;
          const size = diskSizeOf(file);
          if (size !== undefined) entry.bytes += size;
        }
      }
    } else {
      if (row.legacyPath) entry.location = row.legacyPath;
      if (!row.available) entry.missing += 1;
      else entry.present += 1;
    }
    flByResource.set(row.resourceId, entry);
  }

  const rawResources = db.prepare("SELECT r.id AS id, r.title AS title, r.kind AS kind, r.work_id AS workId, w.title AS workTitle, r.created_at AS createdAt FROM resources r LEFT JOIN works w ON w.id = r.work_id ORDER BY r.created_at DESC, r.id DESC").all() as Array<{
    id: string;
    title: string;
    kind: string;
    workId: string | null;
    workTitle: string | null;
    createdAt: string;
  }>;

  const resources: ResourceFact[] = rawResources.map((row) => {
    const revBytes = latestBytes.get(row.id)?.bytes ?? 0;
    const lf = lfByResource.get(row.id);
    if (lf) {
      const available = lf.present > 0;
      const bytes = available ? lf.bytes : 0;
      return {
        id: row.id,
        title: row.title,
        kind: row.kind,
        workId: row.workId,
        workTitle: row.workTitle,
        createdAt: row.createdAt,
        bytes,
        mediaBytes: bytes,
        location: lf.location,
        hosted: lf.hosted,
        indexed: !lf.hosted,
        available,
        missing: !available,
      };
    }
    const fl = flByResource.get(row.id);
    if (fl) {
      const missing = fl.missing > 0;
      const available = fl.present > 0 && !missing;
      const itemBytes = fl.bytes > 0 || missing ? fl.bytes : revBytes;
      return {
        id: row.id,
        title: row.title,
        kind: row.kind,
        workId: row.workId,
        workTitle: row.workTitle,
        createdAt: row.createdAt,
        bytes: itemBytes,
        mediaBytes: fl.bytes,
        location: fl.location,
        hosted: fl.hosted,
        indexed: !fl.hosted,
        available,
        missing,
      };
    }
    return {
      id: row.id,
      title: row.title,
      kind: row.kind,
      workId: row.workId,
      workTitle: row.workTitle,
      createdAt: row.createdAt,
      bytes: revBytes,
      mediaBytes: revBytes,
      location: app.layout.partitions.resources,
      hosted: true,
      indexed: false,
      available: true,
      missing: false,
    };
  });

  return { resources, claimed };
}

export function inventoryItemForResource(
  app: InventoryHost,
  row: {
    id: string;
    title: string;
    kind?: string;
    workId?: string | null;
    workTitle?: string | null;
    bytes?: number;
    location?: string | null;
    hosted?: boolean;
    indexed?: boolean;
    available?: boolean;
  },
  grant: ScopeGrant,
) {
  const bytes = row.bytes ?? resourceBytes(app, row.id);
  const facet = row.kind === "comic" ? "comic" : row.kind === "video" ? "video" : "library";
  const moduleEnabled = app.uiFacets.has(facet);
  const available = row.available ?? true;
  const location = grant.access === "owner" ? (row.location === undefined ? app.layout.partitions.resources : (row.location ?? undefined)) : undefined;
  return {
    id: row.id,
    kind: "resource" as const,
    // The medium the resource belongs to; the overview groups its rows by it.
    mediaKind: row.kind ?? null,
    workId: row.workId ?? null,
    workTitle: row.workTitle ?? null,
    title: row.title,
    bytes,
    location,
    hosted: row.hosted ?? true,
    indexed: row.indexed ?? true,
    available,
    moduleEnabled,
    status: !available ? "missing" as const : moduleEnabled ? "ready" as const : "disabled" as const,
    revealable: grant.access === "owner" && Boolean(location) && available,
  };
}

/**
 * The media part of the overview (LIB-04): novel, comic and video resources, recordings, covers and playback copies, each with a count,
 * the space it holds, and whether its module is on. In-place library files use their recorded `library_files.size`; managed copies and
 * DB-only text fall back to disk stats or latest revision payload size. `claimed` names the attachment files these categories own, so
 * the flat attachment list does not repeat them.
 */
export function mediaInventory(app: InventoryHost, attachmentDir: string, snapshot?: ResourceSnapshot) {
  const db = app.store.sqlite;
  const resolved = snapshot ?? collectResourceSnapshot(app, attachmentDir);
  const claimed = new Set<string>(resolved.claimed);
  const userLibraryRoots = db.prepare("SELECT media_kind AS mediaKind, path FROM library_paths WHERE managed = 0 ORDER BY created_at ASC, rowid ASC").all() as Array<{ mediaKind: string; path: string }>;
  const categoryLocation = (kind: "novel" | "comic" | "video", hostedCount: number): string => {
    if (hostedCount > 0 && fs.existsSync(app.store.managedLibraryDir)) return app.store.managedLibraryDir;
    const match = userLibraryRoots.find((entry) => entry.mediaKind === kind && fs.existsSync(entry.path));
    return match ? path.resolve(match.path) : app.store.managedLibraryDir;
  };
  const mediaKind = (kind: "novel" | "comic" | "video") => {
    let count = 0;
    let bytes = 0;
    let hosted = 0;
    let missing = 0;
    for (const item of resolved.resources) {
      if (item.kind !== kind) continue;
      count += 1;
      if (item.hosted) hosted += 1;
      if (item.missing) missing += 1;
      else bytes += item.mediaBytes;
    }
    return { count, hosted, bytes, missing };
  };
  const novel = mediaKind("novel");
  const comic = mediaKind("comic");
  const video = mediaKind("video");

  const sessions = db.prepare("SELECT c.id AS id, c.created_at AS createdAt, c.duration_ms AS durationMs, c.audio_state AS audioState, c.opus_name AS opus, c.audio_file_id AS audioFile, c.staging_name AS staging, w.title AS workTitle FROM capture_sessions c LEFT JOIN works w ON w.id = c.work_id ORDER BY c.created_at DESC, c.id DESC").all() as Array<{ id: string; createdAt: string; durationMs: number | null; audioState: string | null; opus: string | null; audioFile: string | null; staging: string | null; workTitle: string | null }>;
  let recordingBytes = 0;
  let recordingMissing = 0;
  const recordings = sessions.map((row) => {
    let bytes = 0;
    let location: string | undefined;
    let missing = false;
    for (const name of [row.opus, row.staging]) {
      if (!name) continue;
      const file = path.join(attachmentDir, name);
      claimed.add(name);
      const size = diskSizeOf(file);
      if (size === undefined) missing = true; else { bytes += size; location ??= file; }
    }
    if (row.audioFile) {
      // A recording kept in the folder of its work.
      const file = app.workFolders.pathOf(row.audioFile);
      const size = file ? diskSizeOf(file) : undefined;
      if (!file || size === undefined) missing = true; else { bytes += size; location ??= file; }
    }
    recordingBytes += bytes;
    if (missing) recordingMissing += 1;
    return { row, bytes, location, missing };
  });

  const covers = db.prepare(`SELECT c.id AS id, c.work_id AS workId, c.source AS source, c.area AS area, c.file_name AS fileName, c.bytes AS bytes,
      c.image_hash AS imageHash, c.content_hash AS contentHash, w.title AS workTitle
    FROM covers c LEFT JOIN works w ON w.id = c.work_id ORDER BY c.created_at DESC, c.id DESC`).all() as Array<{
      id: string;
      workId: string;
      source: string;
      area: string;
      fileName: string;
      bytes: number;
      imageHash: string | null;
      contentHash: string;
      workTitle: string | null;
    }>;
  let coverBytes = 0;
  for (const cover of covers) {
    coverBytes += cover.bytes;
    if (cover.area === "attachments" && safeFileIn(attachmentDir, cover.fileName)) claimed.add(cover.fileName);
  }
  const metadataOn = app.uiFacets.has("metadata");
  const coverCacheDir = path.join(app.layout.partitions.cache, "covers");
  const coverItems = covers.slice(0, 50).map((cover) => {
    const resolvedPath = cover.area === "attachments"
      ? safeFileIn(attachmentDir, cover.fileName)
      : cover.area === "cache"
        ? safeFileIn(coverCacheDir, cover.fileName)
        : null;
    const location = resolvedPath ?? undefined;
    const onDisk = Boolean(location && fs.existsSync(location));
    const available = cover.area === "images" ? app.covers.images.has(cover.imageHash ?? cover.contentHash) : onDisk;
    return {
      id: `cover:${cover.id}`,
      kind: "cover" as const,
      title: cover.workTitle || cover.fileName || cover.id,
      workId: cover.workId,
      workTitle: cover.workTitle ?? null,
      bytes: cover.bytes,
      location,
      hosted: true,
      indexed: false,
      available,
      moduleEnabled: metadataOn,
      status: !available ? "missing" as const : metadataOn ? "ready" as const : "disabled" as const,
      revealable: onDisk,
    };
  });

  const playCopyDir = path.join(app.layout.partitions.cache, "play-copies");
  const playCopyRows = db.prepare(`SELECT pc.id AS id, pc.file_name AS fileName, pc.bytes AS bytes, pc.reason AS reason,
      r.id AS resourceId, r.title AS resourceTitle, w.id AS workId, w.title AS workTitle
    FROM play_copies pc
    LEFT JOIN resource_revisions rv ON rv.id = pc.resource_revision_id
    LEFT JOIN resources r ON r.id = rv.resource_id
    LEFT JOIN works w ON w.id = r.work_id
    WHERE pc.state = 'ready'
    ORDER BY pc.updated_at DESC, pc.id DESC`).all() as Array<{
      id: string;
      fileName: string | null;
      bytes: number | null;
      reason: string;
      resourceId: string | null;
      resourceTitle: string | null;
      workId: string | null;
      workTitle: string | null;
    }>;
  const playCopyBytes = playCopyRows.reduce((sum, row) => sum + (row.bytes ?? 0), 0);
  const videoOn = app.uiFacets.has("video");
  const playCopyItems = playCopyRows.slice(0, 50).map((copy) => {
    const location = safeFileIn(playCopyDir, copy.fileName) ?? undefined;
    const onDisk = Boolean(location && fs.existsSync(location));
    return {
      id: `playcopy:${copy.id}`,
      kind: "play-copy" as const,
      title: copy.resourceTitle || copy.fileName || copy.id,
      workId: copy.workId ?? null,
      workTitle: copy.workTitle ?? null,
      bytes: copy.bytes ?? 0,
      location,
      hosted: true,
      indexed: false,
      available: onDisk,
      moduleEnabled: videoOn,
      status: !onDisk ? "missing" as const : videoOn ? "ready" as const : "disabled" as const,
      revealable: onDisk,
    };
  });

  const category = (id: string, facet: string, entry: { count: number; bytes: number; missing?: number; location: string; indexedInPlace?: boolean }) => {
    const enabled = app.uiFacets.has(facet);
    const missing = entry.missing ?? 0;
    return {
      id: `category:${id}`,
      kind: "media-category" as const,
      category: id,
      title: id,
      count: entry.count,
      bytes: entry.bytes,
      location: entry.location,
      hosted: true,
      indexed: Boolean(entry.indexedInPlace),
      available: missing === 0,
      moduleEnabled: enabled,
      // A switched-off module's data stays counted and manageable; only the module's own screens are gone.
      status: missing > 0 ? "missing" as const : enabled ? "ready" as const : "disabled" as const,
      revealable: fs.existsSync(entry.location),
      missing,
    };
  };
  const categories = [
    category("novel", "library", { count: novel.count, bytes: novel.bytes, missing: novel.missing, location: categoryLocation("novel", novel.hosted), indexedInPlace: novel.count > novel.hosted }),
    category("comic", "comic", { count: comic.count, bytes: comic.bytes, missing: comic.missing, location: categoryLocation("comic", comic.hosted), indexedInPlace: comic.count > comic.hosted }),
    category("video", "video", { count: video.count, bytes: video.bytes, missing: video.missing, location: categoryLocation("video", video.hosted), indexedInPlace: video.count > video.hosted }),
    category("recording", "voice", { count: recordings.length, bytes: recordingBytes, missing: recordingMissing, location: attachmentDir }),
    category("cover", "metadata", { count: covers.length, bytes: coverBytes, location: attachmentDir }),
    category("playCopy", "video", { count: playCopyRows.length, bytes: playCopyBytes, location: playCopyDir }),
  ];
  const voiceOn = app.uiFacets.has("voice");
  const recordingItems = recordings.slice(0, 50).map(({ row, bytes, location, missing }) => ({
    id: `capture:${row.id}`,
    kind: "recording" as const,
    title: `${row.workTitle ? `${row.workTitle} · ` : ""}${row.createdAt.slice(0, 16).replace("T", " ")}`,
    bytes,
    durationMs: row.durationMs ?? 0,
    location,
    hosted: true,
    indexed: false,
    available: !missing,
    moduleEnabled: voiceOn,
    // `cleaned` is the user's own choice (not kept); it is not a fault.
    status: missing ? "missing" as const : row.audioState === "cleaned" ? "cleaned" as const : voiceOn ? "ready" as const : "disabled" as const,
    revealable: Boolean(location),
  }));
  return {
    categories,
    recordingItems,
    coverItems,
    playCopyItems,
    claimed,
    totals: {
      novel: { count: novel.count, bytes: novel.bytes, hosted: novel.hosted, missing: novel.missing },
      comic: { count: comic.count, bytes: comic.bytes, hosted: comic.hosted, missing: comic.missing },
      video: { count: video.count, bytes: video.bytes, hosted: video.hosted, missing: video.missing },
      recording: { count: recordings.length, bytes: recordingBytes, missing: recordingMissing },
      cover: { count: covers.length, bytes: coverBytes },
      // Pictures the database itself keeps (covers from a source or chosen by the user, and avatars): they are part of the library file, not of the attachments folder.
      image: app.covers.images.usage(),
      playCopy: { count: playCopyRows.length, bytes: playCopyBytes },
    },
  };
}

export function inventorySync(app: InventoryHost, signal: AbortSignal, grant: ScopeGrant) {
  if (signal.aborted) return { generatedAt: new Date().toISOString(), totals: {}, items: [], cancelled: true };
  if (grant.access !== "owner") {
    const resources = grant.readResourceIds.flatMap((id) => {
      const row = app.store.sqlite.prepare("SELECT r.id AS id, r.title AS title, r.kind AS kind, r.work_id AS workId, w.title AS workTitle FROM resources r LEFT JOIN works w ON w.id = r.work_id WHERE r.id = ?").get(id) as { id: string; title: string; kind: string; workId: string | null; workTitle: string | null } | undefined;
      return row ? [inventoryItemForResource(app, row, grant)] : [];
    });
    const notes = grant.writeObjectIds.flatMap((id) => {
      const row = app.store.sqlite.prepare("SELECT id, title FROM content_objects WHERE id = ? AND type = 'notes.document' AND deleted_at IS NULL").get(id) as { id: string; title: string } | undefined;
      return row ? [{ id: row.id, kind: "note" as const, title: row.title, bytes: noteBytes(app, row.id), moduleEnabled: app.uiFacets.has("notes") }] : [];
    });
    return { generatedAt: new Date().toISOString(), items: [...resources, ...notes], totals: { resource: { count: resources.length, bytes: resources.reduce((sum, item) => sum + item.bytes, 0) }, note: { count: notes.length, bytes: notes.reduce((sum, item) => sum + item.bytes, 0) } }, cancelled: false };
  }
  // Byte sizes stay in SQLite. Copying every payload into the process, then painting every row, is what
  // made a 10k library miss the cold-start and click budgets.
  const attachmentDir = app.layout.partitions.attachments;
  const snapshot = collectResourceSnapshot(app, attachmentDir);
  const resources = snapshot.resources;
  const resourceBytesTotal = resources.reduce((sum, row) => sum + row.bytes, 0);
  const listedResources = resources.slice(0, 100).map((row) => inventoryItemForResource(app, {
    id: row.id,
    title: row.title,
    kind: row.kind,
    workId: row.workId,
    workTitle: row.workTitle,
    bytes: row.bytes,
    location: row.location,
    hosted: row.hosted,
    indexed: row.indexed,
    available: row.available,
  }, grant));
  const notes = app.store.sqlite.prepare("SELECT id, title, length(CAST(payload_json AS BLOB)) AS bytes FROM content_objects WHERE type='notes.document' AND deleted_at IS NULL").all() as Array<{ id: string; title: string; bytes: number }>;
  const attachments = fs.existsSync(attachmentDir) ? fs.readdirSync(attachmentDir).filter((name) => !name.startsWith(".")) : [];
  const indexed = app.store.sqlite.prepare("SELECT id, path, kind, hosted, bytes, file_count AS fileCount FROM indexed_roots").all() as Array<{ id: string; path: string; kind: string; hosted: number; bytes: number; fileCount: number }>;
  const mediaInfo = mediaInventory(app, attachmentDir, snapshot);
  let attachmentBytesTotal = 0;
  const listedAttachments: Array<{
    id: string;
    kind: "attachment";
    title: string;
    bytes: number;
    location: string;
    hosted: boolean;
    indexed: boolean;
    available: boolean;
    moduleEnabled: boolean;
    status: "ready" | "missing";
    revealable: boolean;
  }> = [];
  for (const name of attachments) {
    const location = path.join(attachmentDir, name);
    const exists = fs.existsSync(location);
    const bytes = exists ? fs.statSync(location).size : 0;
    attachmentBytesTotal += bytes;
    if (!mediaInfo.claimed.has(name) && listedAttachments.length < 200) {
      listedAttachments.push({
        id: name,
        kind: "attachment",
        title: name,
        bytes,
        location,
        hosted: true,
        indexed: false,
        available: exists,
        moduleEnabled: true,
        status: exists ? "ready" : "missing",
        revealable: exists,
      });
    }
  }
  const partitionStat = (name: string) => app.store.sqlite.prepare("SELECT bytes, file_count AS fileCount, missing, scanned_at AS scannedAt FROM partition_stats WHERE name = ?").get(name) as { bytes: number; fileCount: number; missing: number; scannedAt: string | null } | undefined;
  const backup = partitionStat("backups") ?? { bytes: 0, fileCount: 0, missing: fs.existsSync(app.layout.partitions.backups) ? 0 : 1, scannedAt: null };
  const cache = partitionStat("cache") ?? { bytes: 0, fileCount: 0, missing: fs.existsSync(app.layout.partitions.cache) ? 0 : 1, scannedAt: null };
  const partitionItems = (["backups", "cache", "attachments", "resources", "works", "downloads", "exports"] as const).map((name) => {
    const location = app.layout.partitions[name];
    const exists = fs.existsSync(location);
    // The Downloads folder is made when something is first saved there: not having it yet is not a missing location.
    const notYet = name === "downloads" && !exists;
    const stats = partitionStat(name);
    return {
      id: name,
      kind: "partition" as const,
      title: name,
      bytes: stats?.bytes ?? 0,
      location,
      hosted: true,
      indexed: false,
      available: exists,
      moduleEnabled: true,
      status: exists || notYet ? "ready" as const : "missing" as const,
      revealable: exists,
      scannedAt: stats?.scannedAt ?? null,
      missing: notYet ? false : Boolean(stats?.missing) || !exists,
      fileCount: stats?.fileCount ?? 0,
    };
  });
  const items = [
    ...listedResources,
    ...partitionItems,
    ...notes.map((row) => ({
      id: row.id,
      kind: "note" as const,
      title: row.title,
      bytes: row.bytes,
      location: app.layout.partitions.projects,
      hosted: true,
      indexed: true,
      available: true,
      moduleEnabled: app.uiFacets.has("notes"),
      status: app.uiFacets.has("notes") ? "ready" as const : "disabled" as const,
      revealable: true,
    })),
    ...mediaInfo.categories,
    ...mediaInfo.recordingItems,
    ...mediaInfo.coverItems,
    ...mediaInfo.playCopyItems,
    ...app.workFolders.list().slice(0, 200).map((folder) => {
      const location = app.workFolders.absolute(folder);
      const exists = fs.existsSync(location);
      return {
        id: `workfolder:${folder.id}`,
        kind: "work-folder" as const,
        title: folder.relDir,
        bytes: folder.bytes,
        location,
        hosted: true,
        indexed: false,
        available: exists,
        moduleEnabled: app.uiFacets.has("library"),
        status: exists ? "ready" as const : "missing" as const,
        revealable: exists,
        fileCount: folder.files,
      };
    }),
    ...listedAttachments,
    ...indexed.map((root) => ({
      id: root.id,
      kind: "indexed-root" as const,
      title: root.path,
      bytes: root.bytes,
      location: root.path,
      hosted: root.hosted === 1,
      indexed: true,
      available: fs.existsSync(root.path),
      moduleEnabled: true,
      status: fs.existsSync(root.path) ? "indexed" as const : "missing" as const,
      revealable: fs.existsSync(root.path),
      fileCount: root.fileCount,
    })),
  ];
  if (signal.aborted) return { generatedAt: new Date().toISOString(), totals: {}, items: [], cancelled: true };
  // Resources past the bounded page stay reachable: the cursor names the next older row for library.list.
  const resourcePagination = {
    resource: {
      total: resources.length,
      listed: listedResources.length,
      nextCursor: resources.length > 100 && listedResources.length
        ? encodeResourceCursor({ createdAt: resources[99]!.createdAt, id: resources[99]!.id })
        : null,
    },
  };
  const totals = {
    resource: { count: resources.length, bytes: resourceBytesTotal },
    note: { count: notes.length, bytes: notes.reduce((sum, item) => sum + item.bytes, 0) },
    attachment: { count: attachments.length, bytes: attachmentBytesTotal },
    ...mediaInfo.totals,
    backup: { count: backup.fileCount, bytes: backup.bytes, missing: Boolean(backup.missing), scanned: Boolean(backup.scannedAt) },
    cache: { count: cache.fileCount, bytes: cache.bytes, missing: Boolean(cache.missing), scanned: Boolean(cache.scannedAt) },
    indexedRoot: { count: indexed.length, bytes: indexed.reduce((sum, item) => sum + item.bytes, 0) },
  };
  return { generatedAt: new Date().toISOString(), totals, items, pagination: resourcePagination, cancelled: false };
}

export async function inventory(app: InventoryHost, signal: AbortSignal, scan: boolean, grant: ScopeGrant) {
  if (!scan) return inventorySync(app, signal, grant);
  const cancelled = () => ({ generatedAt: new Date().toISOString(), totals: {}, items: [], cancelled: true });
  const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
  await yieldTurn();
  if (signal.aborted) return cancelled();
  if (grant.access === "owner") {
    for (const name of ["backups", "cache", "attachments", "resources", "works", "downloads", "exports"] as const) {
      if (signal.aborted) return cancelled();
      const stats = await scanDirectoryBatched(app.layout.partitions[name], signal);
      if (stats.cancelled) return cancelled();
      app.store.sqlite.prepare("INSERT INTO partition_stats(name, bytes, file_count, missing, scanned_at) VALUES (?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET bytes=excluded.bytes, file_count=excluded.file_count, missing=excluded.missing, scanned_at=excluded.scanned_at").run(
        name, stats.bytes, stats.fileCount, stats.missing ? 1 : 0, new Date().toISOString(),
      );
    }
    const roots = app.store.sqlite.prepare("SELECT id, path FROM indexed_roots").all() as Array<{ id: string; path: string }>;
    for (const root of roots) {
      if (signal.aborted) return cancelled();
      const stats = await scanDirectoryBatched(root.path, signal);
      if (stats.cancelled) return cancelled();
      app.store.sqlite.prepare("UPDATE indexed_roots SET bytes = ?, file_count = ? WHERE id = ?").run(stats.bytes, stats.fileCount, root.id);
    }
  }
  await yieldTurn();
  if (signal.aborted) return cancelled();
  const result = inventorySync(app, signal, grant);
  await yieldTurn();
  if (signal.aborted) return cancelled();
  return result;
}

export function indexRootRecord(app: InventoryHost, target: string, kind: string) {
  const stats = directoryStats(target);
  const existing = app.store.sqlite.prepare("SELECT id FROM indexed_roots WHERE path = ?").get(target) as { id: string } | undefined;
  const id = existing?.id ?? createId("idx");
  app.store.sqlite.prepare("INSERT OR REPLACE INTO indexed_roots(id, path, kind, hosted, bytes, file_count, created_at) VALUES (?,?,?,?,?,?,?)").run(
    id, target, kind, 0, stats.bytes, stats.fileCount, new Date().toISOString(),
  );
  return { id, path: target, bytes: stats.bytes, fileCount: stats.fileCount };
}

export function indexExternalRoot(app: InventoryHost, envelope: CommandEnvelope) {
  app.assertWritable();
  const input = envelope.input as { pathHandle: string; kind?: "novel" | "comic" | "video" | "audio" | "file" };
  const target = app.resolvePath(input.pathHandle);
  if (pathsOverlap(target, app.layout.defaultRoot)) {
    throw new MangaError("PUBLISH_CONFLICT", "indexed external roots cannot overlap the active profile");
  }
  return indexRootRecord(app, target, input.kind ?? "file");
}

export function revealInventory(app: InventoryHost, envelope: CommandEnvelope) {
  const grant = app.grantOf(envelope);
  if (grant.access !== "owner") throw new MangaError("FORBIDDEN", "only the owner can reveal inventory locations");
  const input = envelope.input as { id: string };
  // A folder of a work, or the folder a screenshot is in: opened directly, they do not wait for the overview to list them.
  if (input.id.startsWith("workfolder:")) {
    const folder = app.workFolders.folder(input.id.slice("workfolder:".length));
    if (!folder) throw new MangaError("NOT_FOUND", "folder missing");
    const dir = app.workFolders.absolute(folder);
    fs.mkdirSync(dir, { recursive: true });
    return { id: input.id, path: dir, kind: "work-folder" };
  }
  if (input.id.startsWith("screenshot:")) {
    return { id: input.id, path: path.dirname(app.screenshots.pathOf(input.id.slice("screenshot:".length))), kind: "screenshot" };
  }
  const overview = inventorySync(app, new AbortController().signal, grant);
  const item = overview.items.find((entry) => entry.id === input.id);
  if (!item || !("location" in item) || !item.location) throw new MangaError("NOT_FOUND", "inventory item missing");
  if (!fs.existsSync(item.location)) throw new MangaError("NOT_FOUND", "inventory location is not available");
  return { id: item.id, path: item.location, kind: item.kind };
}

export function repairInventory(app: InventoryHost, envelope: CommandEnvelope) {
  app.assertWritable();
  const grant = app.grantOf(envelope);
  if (grant.access !== "owner") throw new MangaError("FORBIDDEN", "only the owner can repair inventory locations");
  const input = envelope.input as { id: string; pathHandle?: string };
  const root = app.store.sqlite.prepare("SELECT id, path, kind FROM indexed_roots WHERE id = ?").get(input.id) as { id: string; path: string; kind: string } | undefined;
  if (root) {
    const next = input.pathHandle ? app.resolvePath(input.pathHandle) : root.path;
    if (pathsOverlap(next, app.layout.defaultRoot)) {
      throw new MangaError("PUBLISH_CONFLICT", "indexed external roots cannot overlap the active profile");
    }
    if (!fs.existsSync(next)) throw new MangaError("NOT_FOUND", "repair target is missing");
    const stats = directoryStats(next);
    app.store.sqlite.prepare("UPDATE indexed_roots SET path = ?, bytes = ?, file_count = ? WHERE id = ?").run(next, stats.bytes, stats.fileCount, root.id);
    return { id: root.id, path: next, repaired: true, kind: "indexed-root", available: true };
  }
  const partition = (LOCATION_PARTITIONS as readonly string[]).includes(input.id) ? input.id as keyof LocationLayout["partitions"] : undefined;
  if (!partition) throw new MangaError("NOT_FOUND", "inventory item missing");
  if (input.pathHandle) {
    throw new MangaError("CAPABILITY_UNAVAILABLE", "per-partition relocation is not available yet; migrate the profile root instead");
  }
  const location = app.layout.partitions[partition];
  fs.mkdirSync(location, { recursive: true });
  const stats = directoryStats(location);
  app.store.sqlite.prepare("INSERT INTO partition_stats(name, bytes, file_count, missing, scanned_at) VALUES (?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET bytes=excluded.bytes, file_count=excluded.file_count, missing=excluded.missing, scanned_at=excluded.scanned_at").run(
    partition, stats.bytes, stats.fileCount, 0, new Date().toISOString(),
  );
  return { id: partition, path: location, repaired: true, kind: "partition", available: true };
}
