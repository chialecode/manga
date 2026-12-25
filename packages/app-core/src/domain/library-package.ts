import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LibraryPackageManifestSchema, MangaError, PackageAttachmentNameSchema, createId, type LibraryPackageManifest, type PackageConflict, type PackageImportStrategy, type PackageRowKind } from "@manga/contracts";
import { backfillV18VirtualColumns, type DrizzleStore } from "@manga/storage-drizzle";
import { applyCreative, checkCreative, collectCreative, creativeIsEmpty, type CreativeHooks, type CreativeSection } from "../creative/library-section.ts";
import { placeInLibrary, resolveLocation } from "../library-locations.ts";
import { sha256File, writeFileAtomic } from "../shared/utils.ts";
import { pngSize } from "../screenshots.ts";
import { WorkFolders } from "../work-folders.ts";
import { PACKAGE_COPIED_MANIFEST, recoverOrRollback } from "./location-recovery.ts";

export { recoverOrRollback };

const FORMAT = "manga-library-package-v1";
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 2 * 1024 * 1024 * 1024;
const LINK_FALLBACK = new Set(["EXDEV", "EPERM", "ENOSYS", "ENOTSUP", "EOPNOTSUPP", "UNKNOWN", "EMLINK", "EACCES"]);

function sqlValue(value: unknown): string | number | bigint | Buffer | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "bigint") return value;
  if (typeof value === "string") return value;
  // Picture bytes go in as bytes; turning them into JSON text would store something that is no longer the picture.
  if (Buffer.isBuffer(value)) return value;
  return JSON.stringify(value);
}

function locatePackageFile(root: string, relative: string): string | undefined {
  const target = path.resolve(root, relative);
  const rel = path.relative(path.resolve(root), target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new MangaError("VALIDATION_ERROR", "package path escapes root");
  let current = path.resolve(root);
  if (fs.lstatSync(current).isSymbolicLink()) throw new MangaError("VALIDATION_ERROR", "package root cannot be a link");
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part);
    if (!fs.existsSync(current)) return undefined;
    if (fs.lstatSync(current).isSymbolicLink()) throw new MangaError("VALIDATION_ERROR", "package path cannot contain links");
  }
  if (!fs.statSync(target).isFile()) throw new MangaError("VALIDATION_ERROR", "package attachment must be a regular file");
  return target;
}

function checkedFile(root: string, relative: string): string {
  const target = locatePackageFile(root, relative);
  if (!target) throw new MangaError("VALIDATION_ERROR", `package file missing: ${relative}`);
  return target;
}

// An illustrated book may switch from comic to novel while retaining the same source revision.
function screenshotSourceMatches(medium: string, kind: string | undefined): boolean {
  return medium === kind || (medium === "comic" && kind === "novel");
}

function validateReferences(manifest: LibraryPackageManifest): void {
  const attachments = new Set(manifest.attachments.map((item) => item.id));
  const revisions = new Map(manifest.revisions.map((item) => [item.id, item.resource_id]));
  const resources = new Set(manifest.resources.map((item) => item.id));
  const objects = new Set(manifest.objects.map((item) => item.id));
  // A package whose own ids collide is malformed; replacing rows would silently drop content.
  const unique = (rows: Array<{ id: string }>, label: string) => {
    const seen = new Set<string>();
    for (const row of rows) {
      if (seen.has(row.id)) throw new MangaError("VALIDATION_ERROR", `package has a duplicate ${label} id`);
      seen.add(row.id);
    }
  };
  unique(manifest.works, "work");
  unique(manifest.resources, "resource");
  unique(manifest.revisions, "resource revision");
  unique(manifest.objects, "object");
  unique(manifest.anchors, "anchor");
  unique(manifest.refs, "reference");
  unique(manifest.captures, "capture");
  unique(manifest.attachments.map((item) => ({ id: item.id })), "attachment");
  for (const row of manifest.objectRevisions) if (!objects.has(row.object_id)) throw new MangaError("VALIDATION_ERROR", "package object revision owner missing");
  for (const row of manifest.refs) if (!objects.has(row.from_object_id)) throw new MangaError("VALIDATION_ERROR", "package reference owner missing");
  const scoped = new Set<string>();
  for (const row of manifest.noteScopes ?? []) {
    if (!objects.has(row.objectId) || scoped.has(row.objectId)) throw new MangaError("VALIDATION_ERROR", "package note scope owner missing or duplicate");
    scoped.add(row.objectId);
  }
  for (const item of manifest.revisions) if (!resources.has(item.resource_id)) throw new MangaError("VALIDATION_ERROR", "package revision resource missing");
  for (const item of [...manifest.anchors, ...manifest.progress]) {
    if (revisions.get(item.resource_revision_id) !== item.resource_id) throw new MangaError("VALIDATION_ERROR", "package resource revision mismatch");
  }
  const shots = manifest.screenshots ?? [];
  unique(shots, "screenshot");
  const pictures = new Set<string>();
  const kinds = new Map(manifest.resources.map((row) => [row.id, row.kind]));
  for (const shot of shots) {
    if (shot.detached ? resources.has(shot.resource_id) || revisions.has(shot.resource_revision_id)
      : revisions.get(shot.resource_revision_id) !== shot.resource_id || !screenshotSourceMatches(shot.media_kind, kinds.get(shot.resource_id))) {
      throw new MangaError("VALIDATION_ERROR", "package screenshot source mismatch");
    }
    if (!shot.attachment) continue;
    if (!attachments.has(shot.attachment) || pictures.has(shot.attachment)) throw new MangaError("VALIDATION_ERROR", "invalid screenshot attachment");
    pictures.add(shot.attachment);
  }
  // A screenshot leaves the attachment area after commit. Other records cannot share that copy.
  for (const name of [...(manifest.covers ?? []).map((row) => row.file_name), ...(manifest.assets ?? []).map((row) => row.attachment)]) {
    if (pictures.has(name)) throw new MangaError("VALIDATION_ERROR", "shared screenshot attachment");
  }
  for (const item of manifest.objects) {
    const ids = JSON.parse(item.attachment_ids_json) as unknown;
    if (!Array.isArray(ids)) throw new MangaError("VALIDATION_ERROR", "package attachment list must be an array");
    for (const id of ids) PackageAttachmentNameSchema.parse(id);
    if (ids.some((id) => !attachments.has(String(id)) || pictures.has(String(id)))) throw new MangaError("VALIDATION_ERROR", "package object attachment missing");
  }
  for (const item of manifest.captures) {
    for (const name of [item.attachment_id, item.staging_name, item.opus_name]) {
      if (name && (!attachments.has(name) || pictures.has(name))) throw new MangaError("VALIDATION_ERROR", "package capture attachment missing");
    }
  }
  const sessions = new Set(manifest.captures.map((item) => item.id));
  const works = new Set(manifest.works.map((item) => item.id));
  const removedWorks = new Set((manifest.removedWorks ?? []).map((item) => item.id));
  unique(manifest.covers ?? [], "cover");
  unique(manifest.transcriptSegments ?? [], "transcript segment");
  unique(manifest.captureDrafts ?? [], "capture draft");
  unique(manifest.videoClips ?? [], "video clip");
  for (const item of manifest.covers ?? []) {
    if (!works.has(item.work_id)) throw new MangaError("VALIDATION_ERROR", "package cover owner missing");
    if (!attachments.has(item.file_name)) throw new MangaError("VALIDATION_ERROR", "package cover attachment missing");
  }
  for (const item of [...(manifest.characters ?? []), ...(manifest.persons ?? [])]) {
    if (!works.has(item.work_id)) throw new MangaError("VALIDATION_ERROR", "package credit owner missing");
    if (item.image && !attachments.has(imageAttachmentName(item.image.hash))) throw new MangaError("VALIDATION_ERROR", "package credit picture missing");
  }
  for (const item of manifest.captureEvents ?? []) if (!sessions.has(item.session_id)) throw new MangaError("VALIDATION_ERROR", "package capture event owner missing");
  for (const item of [...(manifest.transcriptSegments ?? []), ...(manifest.captureDrafts ?? [])]) if (!sessions.has(item.session_id)) throw new MangaError("VALIDATION_ERROR", "package transcript owner missing");
  for (const item of manifest.workTerms ?? []) if (!works.has(item.work_id)) throw new MangaError("VALIDATION_ERROR", "package term owner missing");
  for (const item of manifest.dictionary ?? []) {
    if ((item.scope === "work") !== Boolean(item.work_id)) throw new MangaError("VALIDATION_ERROR", "package dictionary term scope does not match its owner");
    if (item.scope === "work" && !works.has(item.work_id)) throw new MangaError("VALIDATION_ERROR", "package term owner missing");
  }
  for (const item of manifest.mediaProbes ?? []) if (!revisions.has(item.resource_revision_id)) throw new MangaError("VALIDATION_ERROR", "package media probe owner missing");
  for (const item of manifest.fileLocations ?? []) {
    if (!revisions.has(item.resource_revision_id)) throw new MangaError("VALIDATION_ERROR", "package file location owner missing");
  }
  for (const item of manifest.assets ?? []) {
    if (revisions.get(item.resource_revision_id) !== item.resource_id) throw new MangaError("VALIDATION_ERROR", "package asset revision mismatch");
    if (!attachments.has(item.attachment)) throw new MangaError("VALIDATION_ERROR", "package asset attachment missing");
  }
  for (const item of manifest.videoClips ?? []) {
    if (revisions.get(item.resource_revision_id) !== item.resource_id) throw new MangaError("VALIDATION_ERROR", "package video clip revision mismatch");
    if (item.work_id !== null && !works.has(item.work_id) && !removedWorks.has(item.work_id)) {
      throw new MangaError("VALIDATION_ERROR", "package video clip work owner missing");
    }
  }
}

export type PackageExportOptions = {
  /** Picture originals of covers travel with the package unless the owner leaves them out. */
  includeCovers?: boolean;
  signal?: AbortSignal;
};

/** Package attachment that carries one image of the images table. These are read back into the table on import and are not published as files. */
export const IMAGE_ATTACHMENT_PREFIX = "img-";
const imageAttachmentName = (hash: string) => `${IMAGE_ATTACHMENT_PREFIX}${hash}.bin`;

/**
 * The export as steps: it yields between files, so a caller that can wait (the desktop host) gives the event loop a turn and can stop it
 * between two files, and a caller that cannot (tests, tools) just runs it to the end.
 */
function* exportSteps(store: DrizzleStore, destDir: string, options: PackageExportOptions): Generator<void, LibraryPackageManifest, void> {
  const resolvedDest = path.resolve(destDir);
  const attachmentsRoot = path.resolve(store.attachmentsDir);
  if (resolvedDest === attachmentsRoot || resolvedDest.startsWith(attachmentsRoot + path.sep)) {
    throw new MangaError("PUBLISH_CONFLICT", "package destination is inside attachments");
  }
  if (fs.existsSync(destDir) && fs.readdirSync(destDir).length) throw new MangaError("PUBLISH_CONFLICT", "package destination requires an empty directory");
  fs.mkdirSync(destDir, { recursive: true });
  const attachmentsDir = path.join(destDir, "attachments");
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const attachments: Array<{ id: string; hash: string; relativePath: string; bytes: number }> = [];
  let total = 0;
  const cancelled = () => {
    if (!options.signal?.aborted) return;
    // A cancelled export leaves nothing behind: the half-written folder is removed.
    fs.rmSync(destDir, { recursive: true, force: true });
    throw new MangaError("CANCELLED", "the export was cancelled");
  };
  cancelled();
  const copiedAttachments = new Map<string, string>();
  if (fs.existsSync(store.attachmentsDir)) {
    for (const name of fs.readdirSync(store.attachmentsDir)) {
      yield;
      if (name.startsWith(".import-")) continue;
      PackageAttachmentNameSchema.parse(name);
      const source = checkedFile(store.attachmentsDir, name);
      copiedAttachments.set(source, name);
      const dest = path.join(attachmentsDir, name);
      fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL);
      const bytes = fs.statSync(dest).size;
      total += bytes;
      if (total > MAX_PACKAGE_BYTES) throw new MangaError("VALIDATION_ERROR", "package attachments exceed budget");
      attachments.push({ id: name, hash: sha256File(dest), relativePath: `attachments/${name}`, bytes });
    }
  }
  // What the application keeps in its own library path (pasted text, hosted copies) travels the same way; a name already taken by an older copy is not added twice.
  if (fs.existsSync(store.managedLibraryDir)) {
    const taken = new Set(attachments.map((item) => item.id));
    for (const name of fs.readdirSync(store.managedLibraryDir)) {
      yield;
      if (name.endsWith(".part") || taken.has(name)) continue;
      PackageAttachmentNameSchema.parse(name);
      const source = checkedFile(store.managedLibraryDir, name);
      const dest = path.join(attachmentsDir, name);
      fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL);
      const bytes = fs.statSync(dest).size;
      total += bytes;
      if (total > MAX_PACKAGE_BYTES) throw new MangaError("VALIDATION_ERROR", "package attachments exceed budget");
      attachments.push({ id: name, hash: sha256File(dest), relativePath: `attachments/${name}`, bytes });
    }
  }
  const query = (sql: string) => store.sqlite.prepare(sql).all();
  // Extracted page and illustration payloads travel as package attachments so a fixed page reopens offline.
  const assetRows = store.sqlite.prepare("SELECT id, resource_id, resource_revision_id, part_id, name, media_type, hash, bytes, payload FROM resource_assets").all() as Array<{
    id: string;
    resource_id: string;
    resource_revision_id: string;
    part_id: string;
    name: string;
    media_type: string;
    hash: string;
    bytes: number;
    payload: Buffer;
  }>;
  const assets = [];
  for (const [index, row] of assetRows.entries()) {
    const attachmentName = `asset-${index + 1}-${row.hash.slice(0, 16)}.bin`;
    const target = path.join(attachmentsDir, attachmentName);
    fs.writeFileSync(target, row.payload, { flag: "wx" });
    const bytes = fs.statSync(target).size;
    total += bytes;
    if (total > MAX_PACKAGE_BYTES) throw new MangaError("VALIDATION_ERROR", "package assets exceed budget");
    attachments.push({ id: attachmentName, hash: row.hash, relativePath: `attachments/${attachmentName}`, bytes });
    assets.push({
      id: row.id,
      resource_id: row.resource_id,
      resource_revision_id: row.resource_revision_id,
      part_id: row.part_id,
      name: row.name,
      media_type: row.media_type,
      hash: row.hash,
      bytes: row.bytes,
      attachment: attachmentName,
    });
  }
  // Pictures live in the images table. Each distinct picture is written once, named by its content.
  const writtenImages = new Set<string>();
  const writeImage = (hash: string): { name: string; media_type: string; width: number | null; height: number | null } | null => {
    const image = store.sqlite.prepare("SELECT payload, media_type, width, height FROM images WHERE hash = ?").get(hash) as { payload: Buffer; media_type: string; width: number | null; height: number | null } | undefined;
    if (!image) return null;
    const name = imageAttachmentName(hash);
    if (!writtenImages.has(name)) {
      fs.writeFileSync(path.join(attachmentsDir, name), image.payload, { flag: "wx" });
      total += image.payload.byteLength;
      if (total > MAX_PACKAGE_BYTES) throw new MangaError("VALIDATION_ERROR", "package attachments exceed budget");
      attachments.push({ id: name, hash, relativePath: `attachments/${name}`, bytes: image.payload.byteLength });
      writtenImages.add(name);
    }
    return { name, media_type: image.media_type, width: image.width, height: image.height };
  };
  const imageCovers: Array<Record<string, unknown>> = [];
  if (options.includeCovers !== false) {
    const rows = store.sqlite.prepare("SELECT id, work_id, source, provider_id, external_id, content_hash, media_type, width, height, bytes, area, created_at, image_hash FROM covers WHERE area = 'images' AND image_hash IS NOT NULL").all() as Array<Record<string, unknown> & { image_hash: string }>;
    for (const row of rows) {
      yield;
      const written = writeImage(row.image_hash);
      if (!written) continue;
      const { image_hash: _hash, ...cover } = row;
      imageCovers.push({ ...cover, file_name: written.name });
    }
  }
  // The small pictures of characters and staff go along with their rows.
  const creditRows = (table: "subject_characters" | "subject_persons") => (store.sqlite.prepare(`SELECT * FROM ${table} ORDER BY work_id, provider_id, subject_id, position`).all() as Array<Record<string, unknown> & { image_hash: string | null }>).map((row) => {
    const { image_hash, ...rest } = row;
    const written = image_hash ? writeImage(image_hash) : null;
    return { ...rest, image: written && image_hash ? { hash: image_hash, media_type: written.media_type, width: written.width, height: written.height } : null };
  });
  const characters = creditRows("subject_characters");
  yield;
  const persons = creditRows("subject_persons");
  yield;
  yield;
  // A recording kept in its work's folder travels as a package attachment, like the ones kept before the works had folders.
  const folders = new WorkFolders(store);
  const captureRows = (query("SELECT * FROM capture_sessions") as Array<Record<string, unknown> & { id: string; audio_file_id?: string | null; opus_name?: string | null; audio_state?: string | null }>).map((row) => {
    if (!row.audio_file_id) return row;
    const source = folders.pathOf(row.audio_file_id);
    const { audio_file_id: _file, ...rest } = row;
    if (!source) return { ...rest, opus_name: null, audio_state: "cleaned" };
    const ext = path.extname(source) || ".webm";
    const preferred = "rec-" + row.id + ext;
    const name = PackageAttachmentNameSchema.safeParse(preferred).success && !fs.existsSync(path.join(attachmentsDir, preferred))
      ? preferred : createId("rec") + ext;
    const dest = path.join(attachmentsDir, name);
    fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL);
    const bytes = fs.statSync(dest).size;
    total += bytes;
    if (total > MAX_PACKAGE_BYTES) throw new MangaError("VALIDATION_ERROR", "package attachments exceed budget");
    attachments.push({ id: name, hash: sha256File(dest), relativePath: `attachments/${name}`, bytes });
    return { ...rest, opus_name: name };
  });
  yield;
  const screenshots = [];
  const shotRows = query("SELECT s.*, r.id IS NULL AS detached FROM screenshots s LEFT JOIN resources r ON r.id = s.resource_id") as Array<{ file_id: string; work_id: string | null; detached: number }>;
  for (const row of shotRows) {
    yield;
    const { file_id, work_id: _work, detached, ...fields } = row;
    const shot = { ...fields, detached: Boolean(detached) };
    const source = folders.pathOf(file_id);
    if (!source) {
      screenshots.push({ ...shot, attachment: null });
      continue;
    }
    // A committed screenshot may still be waiting for its move from attachments to works.
    const pending = copiedAttachments.get(path.resolve(source));
    if (pending) {
      screenshots.push({ ...shot, attachment: pending });
      continue;
    }
    const attachment = createId("shot") + ".png";
    const dest = path.join(attachmentsDir, attachment);
    fs.copyFileSync(checkedFile(store.worksDir, path.relative(store.worksDir, source)), dest, fs.constants.COPYFILE_EXCL);
    const bytes = fs.statSync(dest).size;
    total += bytes;
    if (total > MAX_PACKAGE_BYTES) throw new MangaError("VALIDATION_ERROR", "package attachments exceed budget");
    attachments.push({ id: attachment, hash: sha256File(dest), relativePath: "attachments/" + attachment, bytes });
    screenshots.push({ ...shot, attachment });
  }
  const creative = collectCreative(store);
  const manifest = LibraryPackageManifestSchema.parse({
    format: FORMAT,
    createdAt: new Date().toISOString(),
    works: query("SELECT * FROM works"),
    resources: query("SELECT * FROM resources"),
    removedWorks: query("SELECT id, title, media_kind, removed_at FROM removed_works"),
    revisions: query("SELECT * FROM resource_revisions"),
    objects: query("SELECT * FROM content_objects"),
    objectRevisions: query("SELECT object_id, revision, payload_json, created_at FROM object_revisions"),
    anchors: query("SELECT * FROM anchors"),
    refs: query("SELECT * FROM refs"),
    // The positions of "最近"; the ones kept inside a project travel with the project (creative section), so they come back under the project's own id.
    progress: query("SELECT * FROM progress WHERE context_id = ''"),
    captures: captureRows,
    ...(screenshots.length ? { screenshots } : {}),
    metadataSnapshots: query("SELECT * FROM metadata_snapshots"),
    metadataOverrides: query("SELECT * FROM metadata_overrides"),
    metadataCandidates: query("SELECT * FROM metadata_candidates"),
    workLinks: query("SELECT * FROM work_links"),
    covers: [...(options.includeCovers === false ? [] : query("SELECT id, work_id, source, provider_id, external_id, content_hash, media_type, width, height, bytes, area, file_name, created_at FROM covers WHERE area = 'attachments'")), ...imageCovers],
    characters,
    persons,
    captureEvents: query("SELECT session_id, offset_ms, reason, resource_id, resource_revision_id, payload_json, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms FROM capture_events ORDER BY id"),
    transcriptSegments: query("SELECT id, session_id, seq, chunk_key, start_ms, end_ms, text, revised_text, state, precision, calibrated, anchors_json, attempts, error_json, created_at, updated_at FROM transcript_segments"),
    captureDrafts: query("SELECT id, session_id, state, text, edited_text, note_object_id, error_json, created_at, updated_at FROM capture_drafts"),
    dictionary: (() => {
      const aliasesByTerm = new Map<string, Array<{ id: string; alias: string; kind: string; source: string; created_at: string }>>();
      for (const a of store.sqlite.prepare("SELECT id, term_id, alias, kind, source, created_at FROM dictionary_aliases ORDER BY created_at, id").all() as Array<{ id: string; term_id: string; alias: string; kind: string; source: string; created_at: string }>) {
        const list = aliasesByTerm.get(a.term_id) ?? [];
        list.push({ id: a.id, alias: a.alias, kind: a.kind, source: a.source, created_at: a.created_at });
        aliasesByTerm.set(a.term_id, list);
      }
      return (store.sqlite.prepare("SELECT id, scope, work_id, term, heard, source, category, disabled, blocked_json, created_at, updated_at FROM dictionary_terms").all() as Array<Record<string, unknown>>).map((row) => ({
        ...row,
        aliases: aliasesByTerm.get(String(row.id)) ?? [],
      }));
    })(),
    mediaProbes: query("SELECT resource_revision_id, probe_json, tool_version, created_at FROM media_probes"),
    noteScopes: query("SELECT object_id AS objectId, resource_id AS resourceId FROM text_fragments WHERE kind='note' AND object_id IS NOT NULL GROUP BY object_id, resource_id"),
    fileLocations: query("SELECT id, resource_revision_id, relative_path, fingerprint, available, hosted FROM file_locations"),
    // Reading bookmarks travel with the package so a restore keeps the reader's own marks.
    bookmarks: query("SELECT id, resource_id, resource_revision_id, label, locator_json, created_at, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms, source_page_index, source_page_count FROM bookmarks"),
    // Standalone saved video clips (Schema v21) travel with the package and remain optional when importing older v20 packages.
    videoClips: query("SELECT id, work_id, resource_id, resource_revision_id, in_ms, out_ms, title, note, tags_json, unit_kind, unit_type, unit_number, unit_label, source_duration_ms, created_at, updated_at FROM video_clips"),
    ...(creativeIsEmpty(creative) ? {} : { creative }),
    assets,
    attachments,
  });
  validateReferences(manifest);
  const serialized = JSON.stringify(manifest, null, 2) + "\n";
  if (Buffer.byteLength(serialized) > MAX_MANIFEST_BYTES) throw new MangaError("VALIDATION_ERROR", "package manifest exceeds budget", { details: { reason: "manifest-too-large" } });
  fs.writeFileSync(path.join(destDir, "manifest.json"), serialized, { flag: "wx" });
  return manifest;
}

export function exportLibraryPackage(store: DrizzleStore, destDir: string, options: PackageExportOptions = {}): LibraryPackageManifest {
  const steps = exportSteps(store, destDir, options);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** The same export, written so it can be stopped: nothing stays on disk when it is. */
export async function exportLibraryPackageCancellable(store: DrizzleStore, destDir: string, options: PackageExportOptions = {}): Promise<LibraryPackageManifest> {
  const resolvedDest = path.resolve(destDir);
  const attachmentsRoot = path.resolve(store.attachmentsDir);
  if (resolvedDest === attachmentsRoot || resolvedDest.startsWith(attachmentsRoot + path.sep)) {
    throw new MangaError("PUBLISH_CONFLICT", "package destination is inside attachments");
  }
  const existed = fs.existsSync(destDir);
  if (existed && fs.readdirSync(destDir).length) {
    throw new MangaError("PUBLISH_CONFLICT", "package destination requires an empty directory");
  }
  const steps = exportSteps(store, destDir, options);
  try {
    let step = steps.next();
    while (!step.done) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (options.signal?.aborted) throw new MangaError("CANCELLED", "the export was cancelled");
      step = steps.next();
    }
    return step.value;
  } catch (error) {
    steps.return(undefined as never);
    // A stopped or failed export leaves nothing behind: what it wrote is removed, a folder that was there before stays.
    if (!existed) fs.rmSync(destDir, { recursive: true, force: true });
    else if (fs.existsSync(destDir)) for (const name of fs.readdirSync(destDir)) fs.rmSync(path.join(destDir, name), { recursive: true, force: true });
    throw error;
  }
}

export function readLibraryPackage(sourceDir: string): LibraryPackageManifest {
  const file = checkedFile(sourceDir, "manifest.json");
  if (fs.statSync(file).size > MAX_MANIFEST_BYTES) throw new MangaError("VALIDATION_ERROR", "package manifest exceeds budget");
  const manifest = LibraryPackageManifestSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  const names = new Set<string>();
  let total = 0;
  for (const attachment of manifest.attachments) {
    if (attachment.relativePath !== `attachments/${attachment.id}` || names.has(attachment.id.toLowerCase())) {
      throw new MangaError("VALIDATION_ERROR", "unsafe or duplicate package attachment path");
    }
    names.add(attachment.id.toLowerCase());
    // A declared file that is absent stays in the manifest. Import records it as unavailable instead of rejecting the package.
    const abs = locatePackageFile(sourceDir, attachment.relativePath);
    if (!abs) continue;
    const size = fs.statSync(abs).size;
    total += size;
    if (size !== attachment.bytes || total > MAX_PACKAGE_BYTES) throw new MangaError("VALIDATION_ERROR", "package attachment size/budget mismatch");
    if (sha256File(abs) !== attachment.hash) throw new MangaError("VALIDATION_ERROR", `package attachment hash mismatch: ${attachment.id}`);
  }
  validateReferences(manifest);
  // Projects and their parts are checked row by row, so a bad one refuses the whole package before anything is written.
  if (manifest.creative) checkCreative(manifest.creative);
  return manifest;
}

export type PackageImportDecision = { kind: PackageRowKind; id: string; action: PackageImportStrategy };
export type PackageImportOptions = {
  crashAt?: string;
  receipt?: { key: string; commandId: string };
  strategy?: PackageImportStrategy;
  decisions?: PackageImportDecision[];
  /** What the creative part of the package needs from the application; a package that holds projects cannot be imported without it. */
  creative?: Omit<CreativeHooks, "mapTarget">;
  queueNote?: (objectId: string) => void;
};

/** Which rows in the target library already use an id the package also wants. */
export function planPackageImport(store: DrizzleStore, manifest: LibraryPackageManifest, sourceDir?: string) {
  const conflicts: PackageConflict[] = [];
  const has = (sql: string, ...ids: string[]) => Boolean(store.sqlite.prepare(sql).get(...ids));
  const check = (kind: PackageRowKind, id: string, label: string, sql: string, reason: string) => {
    if (has(sql, id)) conflicts.push({ kind, id, label, reason });
  };
  for (const row of manifest.works) check("work", row.id, row.title, "SELECT id FROM works WHERE id = ?", "work id already exists");
  for (const row of manifest.resources) check("resource", row.id, row.title, "SELECT id FROM resources WHERE id = ?", "resource id already exists");
  for (const row of manifest.objects) check("object", row.id, row.title, "SELECT id FROM content_objects WHERE id = ?", "note id already exists");
  for (const row of manifest.anchors) check("anchor", row.id, row.id, "SELECT id FROM anchors WHERE id = ?", "anchor id already exists");
  for (const row of manifest.refs) check("ref", row.id, row.id, "SELECT id FROM refs WHERE id = ?", "reference id already exists");
  for (const row of manifest.screenshots ?? []) check("screenshot", row.id, row.title, "SELECT id FROM screenshots WHERE id = ?", "screenshot id already exists");
  for (const row of manifest.captures) check("capture", row.id, row.id, "SELECT id FROM capture_sessions WHERE id = ?", "capture id already exists");
  for (const row of manifest.progress) {
    if (has("SELECT resource_id FROM progress WHERE context_id = ? AND resource_id = ? AND resource_revision_id = ?", row.context_id ?? "", row.resource_id, row.resource_revision_id)) {
      conflicts.push({ kind: "progress", id: progressRowId(row), label: row.resource_id, reason: "progress row already exists" });
    }
  }
  // Revisions may collide without their owner colliding, and a client must be able to decide on them by id.
  for (const row of manifest.revisions) {
    if (has("SELECT id FROM resource_revisions WHERE id = ?", row.id)) {
      conflicts.push({ kind: "resource_revision", id: row.id, label: row.fingerprint.slice(0, 12), reason: "resource revision id already exists" });
    }
  }
  for (const row of manifest.bookmarks ?? []) {
    check("bookmark", row.id, row.label, "SELECT id FROM bookmarks WHERE id = ?", "bookmark id already exists");
  }
  for (const row of manifest.videoClips ?? []) {
    check("clip", row.id, row.title || row.id, "SELECT id FROM video_clips WHERE id = ?", "video clip id already exists");
  }
  for (const item of manifest.creative?.projects ?? []) {
    const project = (item as { project?: { id?: unknown; name?: unknown } }).project;
    if (typeof project?.id === "string") check("project", project.id, String(project.name ?? project.id), "SELECT id FROM projects WHERE id = ?", "project id already exists");
  }
  const presentTables = ["projects", "excerpt_pages", "works", "resources", "resource_revisions", "content_objects", "anchors", "refs", "progress", "file_locations", "bookmarks", "capture_sessions", "screenshots", "video_clips", "covers", "work_links", "metadata_snapshots"];
  const attachmentsPresent = fs.existsSync(store.attachmentsDir) ? fs.readdirSync(store.attachmentsDir).some((name) => !name.startsWith(".import-")) : false;
  // A profile that only holds progress, locations or bookmarks is not empty either.
  const empty = !presentTables.some((table) => Number((store.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n) > 0) && !attachmentsPresent;
  // Missing media means the package itself no longer carries the payload it declares.
  const missingAttachments = sourceDir
    ? manifest.attachments.filter((attachment) => !fs.existsSync(path.join(sourceDir, attachment.relativePath))).map((attachment) => attachment.id)
    : [];
  const objectIds = new Set(manifest.objects.map((row) => row.id));
  const anchorIds = new Set(manifest.anchors.map((row) => row.id));
  // A rescan before import gives the very same media fresh ids. Never silently merge by title or fingerprint.
  const localFingerprints = new Map<string, Set<string>>();
  for (const row of store.sqlite.prepare("SELECT resource_id, fingerprint FROM resource_revisions").iterate() as Iterable<{ resource_id: string; fingerprint: string }>) {
    const ids = localFingerprints.get(row.fingerprint) ?? new Set<string>();
    ids.add(row.resource_id);
    localFingerprints.set(row.fingerprint, ids);
  }
  const matchingResources = new Set(manifest.revisions.filter((row) => {
    const ids = localFingerprints.get(row.fingerprint);
    return ids && !ids.has(row.resource_id);
  }).map((row) => row.resource_id));
  const orphanRefs = manifest.refs.filter((row) => !objectIds.has(row.from_object_id) || (row.to_kind === "anchor" && !anchorIds.has(row.to_id))).length;
  return {
    format: FORMAT as "manga-library-package-v1",
    createdAt: manifest.createdAt,
    counts: {
      works: manifest.works.length,
      resources: manifest.resources.length,
      revisions: manifest.revisions.length,
      objects: manifest.objects.length,
      notes: manifest.objects.filter((row) => row.type === "notes.document" && !row.deleted_at).length,
      recordings: manifest.captures.length,
      screenshots: manifest.screenshots?.length ?? 0,
      matchingResources: matchingResources.size,
      unavailableScreenshots: manifest.screenshots?.filter((row) => !row.attachment).length ?? 0,
      anchors: manifest.anchors.length,
      refs: manifest.refs.length,
      progress: manifest.progress.length,
      attachments: manifest.attachments.length,
      ...(manifest.videoClips?.length ? { videoClips: manifest.videoClips.length } : {}),
      ...(manifest.creative ? { projects: manifest.creative.projects.length } : {}),
    },
    empty,
    conflicts,
    missingAttachments,
    orphanRefs,
    defaultStrategy: empty ? ("replace" as const) : conflicts.length ? ("duplicate" as const) : ("replace" as const),
  };
}

export function previewLibraryPackage(store: DrizzleStore, sourceDir: string): ReturnType<typeof planPackageImport> {
  const manifest = readLibraryPackage(sourceDir);
  return planPackageImport(store, manifest, sourceDir);
}

export function importLibraryPackage(store: DrizzleStore, sourceDir: string, options: Omit<PackageImportOptions, "strategy" | "decisions"> = {}): LibraryPackageManifest {
  // A plain import keeps the historical empty-profile guarantee.
  const preview = previewLibraryPackage(store, sourceDir);
  if (!preview.empty) throw new MangaError("PUBLISH_CONFLICT", "import requires an empty profile; use the conflict preview instead");
  return importLibraryPackageResolved(store, sourceDir, { ...options, strategy: "replace" });
}

/**
 * Import into an empty or conflicting library. `duplicate` remaps ids so an existing library keeps
 * its rows, `replace` overwrites the colliding rows, `skip` leaves them untouched.
 */
export function importLibraryPackageResolved(store: DrizzleStore, sourceDir: string, options: PackageImportOptions = {}): LibraryPackageManifest {
  const manifest = readLibraryPackage(sourceDir);
  const creative: CreativeSection | undefined = manifest.creative ? checkCreative(manifest.creative) : undefined;
  const strategy: PackageImportStrategy = options.strategy ?? "duplicate";
  const decisions = new Map<string, PackageImportStrategy>();
  for (const decision of options.decisions ?? []) decisions.set(`${decision.kind}:${decision.id}`, decision.action);
  // A caller that only decided on the resource also decides for its revisions.
  const revisionOwner = new Map(manifest.revisions.map((row) => [row.id, row.resource_id]));
  const decidedAction = (kind: PackageRowKind, id: string): PackageImportStrategy | undefined => {
    const decided = decisions.get(`${kind}:${id}`);
    if (decided) return decided;
    if (kind === "resource_revision") {
      const owner = revisionOwner.get(id);
      const ownerDecision = owner ? decisions.get(`resource:${owner}`) : undefined;
      if (ownerDecision) return ownerDecision;
    }
    return undefined;
  };
  const actionOr = (kind: PackageRowKind, id: string): PackageImportStrategy => decidedAction(kind, id) ?? strategy;
  const preview = planPackageImport(store, manifest, sourceDir);
  if (preview.orphanRefs > 0) throw new MangaError("VALIDATION_ERROR", "package contains references whose target is missing");
  const jobId = createId("pkg");
  // Media the application keeps for the user goes to its own library path, not next to the recordings (A-80).
  const managedNames = new Set((manifest.fileLocations ?? []).filter((row) => row.hosted === 1).map((row) => path.basename(row.relative_path)));
  const shotNames = new Set(manifest.screenshots?.flatMap((row) => row.attachment ? [row.attachment] : []));
  for (const name of shotNames) {
    if (managedNames.has(name)) throw new MangaError("VALIDATION_ERROR", "shared screenshot attachment");
  }
  const staging = path.join(store.attachmentsDir, `.import-${jobId}`);
  fs.mkdirSync(staging, { recursive: true });
  store.sqlite.prepare("INSERT INTO recovery_jobs(id, kind, stage, status, staging_path, payload_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)").run(
    jobId, "package-import", "copy", "running", staging, JSON.stringify({ sourceDir, attachments: manifest.attachments.map((item) => item.id), managed: [...managedNames] }), new Date().toISOString(), new Date().toISOString(),
  );
  const maybeCrash = (stage: string) => {
    store.sqlite.prepare("UPDATE recovery_jobs SET stage = ?, updated_at = ? WHERE id = ?").run(stage, new Date().toISOString(), jobId);
    if (options.crashAt === stage) process.exit(99);
  };
  const published: string[] = [];
  const created: string[] = [];
  const missingMedia = new Set<string>();
  let committed = false;
  try {
    maybeCrash("copy");
    for (const attachment of manifest.attachments) {
      if (!packageFileExists(sourceDir, attachment.relativePath)) {
        // A missing illustration is recorded as unavailable. It does not abort the rest of the package or touch originals.
        missingMedia.add(attachment.id);
        continue;
      }
      const staged = path.join(staging, attachment.id);
      fs.copyFileSync(checkedFile(sourceDir, attachment.relativePath), staged, fs.constants.COPYFILE_EXCL);
      const fd = fs.openSync(staged, "r+");
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
    maybeCrash("verify");
    for (const attachment of manifest.attachments) {
      if (missingMedia.has(attachment.id)) continue;
      const staged = path.join(staging, attachment.id);
      if (sha256File(staged) !== attachment.hash) throw new MangaError("VALIDATION_ERROR", "package attachment changed during copy");
    }
    // Ids the package wants but the library already uses are remapped for the `duplicate` action.
    const workIds = remap(manifest.works.map((row) => row.id), (id) => hasRow(store, "works", id), actionOr, "work");
    const resourceIds = remap(manifest.resources.map((row) => row.id), (id) => hasRow(store, "resources", id), actionOr, "resource");
    const objectIds = remap(manifest.objects.map((row) => row.id), (id) => hasRow(store, "content_objects", id), actionOr, "object");
    const anchorIds = remap(manifest.anchors.map((row) => row.id), (id) => hasRow(store, "anchors", id), actionOr, "anchor");
    const refIds = remap(manifest.refs.map((row) => row.id), (id) => hasRow(store, "refs", id), actionOr, "ref");
    const bookmarkIds = remap((manifest.bookmarks ?? []).map((row) => row.id), (id) => hasRow(store, "bookmarks", id), actionOr, "bookmark");
    const clipIds = remap((manifest.videoClips ?? []).map((row) => row.id), (id) => hasRow(store, "video_clips", id), actionOr, "clip");
    const screenshotIds = remap((manifest.screenshots ?? []).map((row) => row.id), (id) => hasRow(store, "screenshots", id), actionOr, "screenshot");
    const captureIds = remap(manifest.captures.map((row) => row.id), (id) => hasRow(store, "capture_sessions", id), actionOr, "capture");
    // A local reference this import does not rewrite keeps naming its anchor, so an anchor write that would
    // overwrite that row must not move the source behind the ref: refs of kept objects, of copies whose
    // original stays, and of local objects the package never mentions all survive.
    const replacedObjectIds = [...new Set(manifest.objects.filter((row) => actionOr("object", row.id) === "replace" && hasRow(store, "content_objects", row.id)).map((row) => row.id))];
    const survivingRefs = (replacedObjectIds.length
      ? store.sqlite.prepare(`SELECT DISTINCT to_id AS toId FROM refs WHERE to_kind = 'anchor' AND from_object_id NOT IN (${replacedObjectIds.map(() => "?").join(",")})`).all(...replacedObjectIds)
      : store.sqlite.prepare("SELECT DISTINCT to_id AS toId FROM refs WHERE to_kind = 'anchor'").all()) as Array<{ toId: string }>;
    const protectedAnchors = new Set(survivingRefs.map((row) => row.toId).filter((anchorId) => hasRow(store, "anchors", anchorId)));
    // An explicit skip keeps that edge even when the import replaces the note that owns it. Those anchors
    // have to enter owner planning now: a later "preserve the row" pass cannot put the revision back.
    for (const row of manifest.refs) {
      if (actionOr("ref", row.id) !== "skip") continue;
      const local = store.sqlite.prepare("SELECT to_kind AS kind, to_id AS tid FROM refs WHERE id = ?").get(row.id) as { kind: string; tid: string } | undefined;
      if (local?.kind === "anchor" && hasRow(store, "anchors", local.tid)) protectedAnchors.add(local.tid);
    }
    // A ref id the library already holds is only replaceable when its owning object is rewritten by this
    // import. Otherwise the row belongs to a surviving source, and a package ref must not move it.
    const rewrittenFromObjects = new Set(replacedObjectIds);
    const localRefRows = new Map<string, { from: string; kind: string; to: string }>();
    for (const row of manifest.refs) {
      const local = store.sqlite.prepare("SELECT from_object_id AS frm, to_kind AS kind, to_id AS tid FROM refs WHERE id = ?").get(row.id) as { frm: string; kind: string; tid: string } | undefined;
      if (local && !rewrittenFromObjects.has(local.frm)) localRefRows.set(row.id, { from: local.frm, kind: local.kind, to: local.tid });
    }
    // Anchors that survive this import pin the revision they name to the owner their row declares:
    // rewriting that revision under a different resource would leave every surviving source pointing at
    // a revision that no longer names it. A source survives when a reference from any object this import
    // does not rewrite names the anchor — including objects the package never mentions (created after the
    // export), and rows kept by an explicit skip. One revision pinned to two owners cannot be combined.
    const pinnedRevisionOwners = new Map<string, string>();
    const pinRevisionOwner = (revision: string, resource: string) => {
      const pinned = pinnedRevisionOwners.get(revision);
      if (pinned && pinned !== resource) {
        throw new MangaError("PUBLISH_CONFLICT", `kept sources pin revision ${revision} to different resources; the decisions cannot be combined`);
      }
      pinnedRevisionOwners.set(revision, resource);
    };
    const localShots = store.sqlite.prepare("SELECT id, resource_id, resource_revision_id FROM screenshots").all() as Array<{ id: string; resource_id: string; resource_revision_id: string }>;
    // Metadata alone never displaces a local PNG, so its original revision must remain pinned too.
    const replacingShots = new Set(manifest.screenshots?.filter((row) => row.attachment && actionOr("screenshot", row.id) === "replace").map((row) => row.id));
    for (const shot of localShots) if (!replacingShots.has(shot.id)) pinRevisionOwner(shot.resource_revision_id, shot.resource_id);
    const localAnchorOwner = (id: string) =>
      store.sqlite.prepare("SELECT resource_id AS resource, resource_revision_id AS revision FROM anchors WHERE id = ?").get(id) as { resource: string; revision: string } | undefined;
    for (const anchorId of protectedAnchors) {
      const local = localAnchorOwner(anchorId);
      if (local) pinRevisionOwner(local.revision, local.resource);
    }
    for (const row of manifest.anchors) {
      const action = actionOr("anchor", row.id);
      const localExists = hasRow(store, "anchors", row.id);
      const kept = (action === "skip" && localExists) || (action === "replace" && localExists && protectedAnchors.has(row.id));
      if (!kept) continue;
      const local = localAnchorOwner(row.id);
      if (local) pinRevisionOwner(local.revision, local.resource);
    }
    // One dependency plan decides, before any write, what each package row becomes: inserted/replaced under a
    // target id, kept as the library's own row (a skipped collision), or dropped because what it depends on
    // is not persisted. Every dependent row (notes, history, refs, index, media, locations) follows this plan.
    const keptResource = new Set(manifest.resources.filter((row) => actionOr("resource", row.id) === "skip" && hasRow(store, "resources", row.id)).map((row) => row.id));
    const revisionIds = new Map<string, string>();
    /** Revisions whose package payload is persisted; only these are indexed or receive package media. */
    const writtenRevisions = new Set<string>();
    const replacedRevisions = new Set<string>();
    /** The resource each revision row names after this import; every dependent must agree with it. */
    const finalRevisionOwner = new Map<string, string>();
    for (const row of manifest.revisions) {
      const local = store.sqlite.prepare("SELECT resource_id FROM resource_revisions WHERE id = ?").get(row.id) as { resource_id: string } | undefined;
      if (keptResource.has(row.resource_id)) {
        // The library keeps its own resource. A revision it already holds stays the source; anything else is not added to it.
        if (local && local.resource_id === row.resource_id) { revisionIds.set(row.id, row.id); finalRevisionOwner.set(row.id, row.resource_id); }
        continue;
      }
      if (!local) { revisionIds.set(row.id, row.id); writtenRevisions.add(row.id); finalRevisionOwner.set(row.id, resourceIds.get(row.resource_id) ?? row.resource_id); continue; }
      const action = actionOr("resource_revision", row.id);
      if (action === "skip") {
        // The local revision is kept untouched. It can stand in for the package's when it is the same
        // revision row (same id under the same original owner), so a duplicated resource cannot hide an
        // otherwise resolvable revision behind its remapped owner.
        if (local.resource_id === row.resource_id) { revisionIds.set(row.id, row.id); finalRevisionOwner.set(row.id, row.resource_id); }
      } else if (action === "replace") {
        revisionIds.set(row.id, row.id);
        writtenRevisions.add(row.id);
        replacedRevisions.add(row.id);
        // A kept source pins the replaced revision to the owner it still names; the package's payload
        // takes that place instead of silently moving the revision to a duplicated resource. Otherwise
        // the revision follows its resource mapping like any other written row.
        finalRevisionOwner.set(row.id, pinnedRevisionOwners.get(row.id) ?? (resourceIds.get(row.resource_id) ?? row.resource_id));
      } else {
        revisionIds.set(row.id, createId("rev"));
        writtenRevisions.add(row.id);
        finalRevisionOwner.set(row.id, resourceIds.get(row.resource_id) ?? row.resource_id);
      }
    }
    /** Resource a dependent row must name: the owner the revision row actually carries. */
    const revisionOwnerResource = (packageRevisionId: string, packageResourceId: string): string =>
      finalRevisionOwner.get(packageRevisionId) ?? (resourceIds.get(packageResourceId) ?? packageResourceId);
    const anchorPlan = new Map<string, string>();
    /** Anchors this import writes (package id → target id with the resolved owner pair). */
    const writtenAnchors = new Map<string, { target: string; resource: string; revision: string; action: PackageImportStrategy }>();
    for (const row of manifest.anchors) {
      // The package revision was not persisted, so the package cannot provide this anchor. An existing local
      // anchor with the same id stays the resolvable source for copied notes.
      const revisionTarget = revisionIds.get(row.resource_revision_id);
      if (revisionTarget === undefined) {
        if (hasRow(store, "anchors", row.id)) anchorPlan.set(row.id, row.id);
        continue;
      }
      const action = actionOr("anchor", row.id);
      if (action === "skip" && hasRow(store, "anchors", row.id)) { anchorPlan.set(row.id, row.id); continue; }
      const target = action === "replace" ? row.id : (anchorIds.get(row.id) ?? row.id);
      // A surviving local reference pins the local anchor row: a write that would overwrite that row is
      // suppressed, so the ref's source does not silently move. Copies resolve onto the kept anchor.
      if (target === row.id && hasRow(store, "anchors", row.id) && protectedAnchors.has(row.id)) {
        anchorPlan.set(row.id, row.id);
        continue;
      }
      anchorPlan.set(row.id, target);
      writtenAnchors.set(row.id, {
        target,
        resource: revisionOwnerResource(row.resource_revision_id, row.resource_id),
        revision: revisionTarget,
        action,
      });
    }
    const noteObjectIds = new Set(manifest.objects.filter((row) => row.type === "notes.document").map((row) => row.id));
    const skippedWork = new Set<string>();
    const skippedResource = keptResource;
    const skippedObject = new Set<string>();
    const movedResources: string[] = [];
    // An explicit `skip` on a reference is a caller decision to keep the library's own row untouched.
    // A replaced object would delete that row and re-derive the public link from the package payload,
    // silently dropping the decision and the kept row's own fields (mode, block, layout). The row is
    // preserved instead — but only when the combination is satisfiable: its target must still exist
    // after the import and the replaced payload must still name its block. Anything else cannot be
    // combined and is rejected before any write, so the content snapshot stays untouched.
    const preservedSkipRefs = new Map<string, Set<string>>();
    const replacedNoteBlocks = new Map<string, Set<string | null>>();
    for (const object of manifest.objects) {
      if (object.type !== "notes.document" || !replacedObjectIds.includes(object.id)) continue;
      try {
        const payload = JSON.parse(object.payload_json) as { blocks?: Array<{ id?: string }> };
        replacedNoteBlocks.set(object.id, new Set((payload.blocks ?? []).map((block) => block?.id ?? null)));
      } catch { /* a malformed package payload fails its own write below */ }
    }
    for (const row of manifest.refs) {
      if (actionOr("ref", row.id) !== "skip") continue;
      const local = store.sqlite.prepare("SELECT from_object_id AS frm, from_block_id AS block, to_kind AS kind, to_id AS tid FROM refs WHERE id = ?").get(row.id) as { frm: string; block: string | null; kind: string; tid: string } | undefined;
      if (!local || !replacedObjectIds.includes(local.frm)) continue;
      // Anchors and objects are only ever overwritten in place, never deleted, so a target that exists
      // now survives; a target the package re-inserts under the same id survives too. Anything else —
      // a dangling row, or a package row remapped to a fresh id — cannot back the kept reference.
      const targetSurvives = local.kind === "anchor"
        ? hasRow(store, "anchors", local.tid) || anchorPlan.get(local.tid) === local.tid
        : hasRow(store, "content_objects", local.tid) || (objectIds.get(local.tid) !== undefined && objectIds.get(local.tid) === local.tid);
      const blocks = replacedNoteBlocks.get(local.frm);
      if (!targetSurvives || (blocks && !blocks.has(local.block))) {
        throw new MangaError("PUBLISH_CONFLICT", `kept reference ${row.id} cannot survive replacing its note: its target or block would not exist after the import`);
      }
      const kept = preservedSkipRefs.get(local.frm) ?? new Set<string>();
      kept.add(row.id);
      preservedSkipRefs.set(local.frm, kept);
    }
    // The plan is complete and nothing authoritative has been written. A kept edge, the note that will
    // replace its owner, and the revision that edge still names have to describe one source.
    for (const [objectId, kept] of preservedSkipRefs) {
      const object = manifest.objects.find((item) => item.id === objectId);
      if (!object) continue;
      const bodies = [
        JSON.parse(rewriteNoteReferences(object.payload_json, anchorPlan, screenshotIds)) as { blocks?: Array<{ id?: string | null; anchorId?: string }> },
        ...manifest.objectRevisions.filter((item) => item.object_id === objectId).map((item) => JSON.parse(rewriteNoteReferences(item.payload_json, anchorPlan, screenshotIds)) as { blocks?: Array<{ id?: string | null; anchorId?: string }> }),
      ];
      for (const refId of kept) {
        const local = store.sqlite.prepare("SELECT from_block_id AS block, to_id AS tid FROM refs WHERE id = ?").get(refId) as { block: string | null; tid: string };
        for (const body of bodies) {
          for (const block of body.blocks ?? []) {
            if ((block?.id ?? null) !== local.block) continue;
            if (block.anchorId !== local.tid) {
              throw new MangaError("PUBLISH_CONFLICT", `kept reference ${refId} does not agree with the replaced note`);
            }
          }
        }
        const anchor = store.sqlite.prepare("SELECT resource_id AS resource, resource_revision_id AS revision FROM anchors WHERE id = ?").get(local.tid) as { resource: string; revision: string } | undefined;
        const planned = [...writtenAnchors.values()].find((item) => item.target === local.tid);
        const anchorResource = planned?.resource ?? anchor?.resource;
        const anchorRevision = planned?.revision ?? anchor?.revision;
        const owner = anchorRevision
          ? finalRevisionOwner.get(anchorRevision) ?? (store.sqlite.prepare("SELECT resource_id AS resource FROM resource_revisions WHERE id = ?").get(anchorRevision) as { resource: string } | undefined)?.resource
          : undefined;
        if (!anchorResource || !owner || owner !== anchorResource) {
          throw new MangaError("PUBLISH_CONFLICT", `kept reference ${refId} would split its anchor from the revision owner`);
        }
      }
    }
    store.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const run = (sql: string, ...params: unknown[]) => store.sqlite.prepare(sql).run(...params.map(sqlValue));
      for (const row of manifest.works) {
        const action = actionOr("work", row.id);
        if (action === "skip" && hasRow(store, "works", row.id)) { skippedWork.add(row.id); continue; }
        // The cover pointer is set after covers are written, because a cover can only be named once it exists here.
        const lastResource = row.last_resource_id ? (resourceIds.get(row.last_resource_id) ?? row.last_resource_id) : null;
        const values = [row.title, row.created_at, row.media_kind ?? "novel", row.shelf_state ?? "none", row.author ?? null, row.cover_state ?? "auto", lastResource, row.last_opened_at ?? null, row.projection_json ?? "{}", row.updated_at ?? row.created_at];
        const columns = "works(id,title,created_at,media_kind,shelf_state,author,cover_state,last_resource_id,last_opened_at,projection_json,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)";
        if (action === "replace") run(`INSERT OR REPLACE INTO ${columns}`, row.id, ...values);
        else run(`INSERT INTO ${columns}`, workIds.get(row.id), ...values);
      }
      for (const row of manifest.resources) {
        const action = actionOr("resource", row.id);
        if (action === "skip" && hasRow(store, "resources", row.id)) { skippedResource.add(row.id); continue; }
        const workId = row.work_id ? (workIds.get(row.work_id) ?? row.work_id) : null;
        if (action === "replace" && store.sqlite.prepare("SELECT 1 FROM resources WHERE id = ? AND work_id IS NOT ?").get(row.id, workId)) {
          movedResources.push(row.id);
        }
        const columns = "resources(id, work_id, kind, title, aliases_json, created_at, ordinal_label, ordinal_number, ordinal_type, sort_key, left_work_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)";
        const ordinal = [row.ordinal_label ?? null, row.ordinal_number ?? null, row.ordinal_type ?? null, row.sort_key ?? "", row.left_work_at ?? null];
        if (action === "replace") run(`INSERT OR REPLACE INTO ${columns}`, row.id, workId, row.kind, row.title, row.aliases_json, row.created_at, ...ordinal);
        else run(`INSERT INTO ${columns}`, resourceIds.get(row.id), workId, row.kind, row.title, row.aliases_json, row.created_at, ...ordinal);
      }
      for (const row of manifest.removedWorks ?? []) run("INSERT OR IGNORE INTO removed_works(id, title, media_kind, removed_at) VALUES (?,?,?,?)", row.id, row.title, row.media_kind, row.removed_at);
      const keptLocations = new Set<string>();
      for (const row of manifest.revisions) {
        if (!writtenRevisions.has(row.id)) continue;
        const resourceId = finalRevisionOwner.get(row.id) ?? row.resource_id;
        const revisionId = revisionIds.get(row.id)!;
        if (replacedRevisions.has(row.id)) {
          // Rebuild the index and media. A verified local source stays connected across an in-place restore.
          run("DELETE FROM search_idx WHERE fragment_id IN (SELECT id FROM text_fragments WHERE resource_revision_id = ? AND object_id IS NULL)", row.id);
          run("DELETE FROM text_fragments WHERE resource_revision_id = ? AND object_id IS NULL", row.id);
          const location = resolveLocation(store, row.id);
          if (location?.available && !location.managed && location.path && fs.existsSync(location.path)
            && store.sqlite.prepare("SELECT 1 FROM resource_revisions WHERE id = ? AND resource_id = ? AND fingerprint = ?").get(row.id, resourceId, row.fingerprint)) {
            keptLocations.add(row.id);
          } else {
            run("DELETE FROM file_locations WHERE resource_revision_id = ?", row.id);
          }
          run("DELETE FROM resource_assets WHERE resource_revision_id = ?", row.id);
          run("DELETE FROM resource_revisions WHERE id = ?", row.id);
        }
        run("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at, layout_json) VALUES (?,?,?,?,?,?,?)", revisionId, resourceId, row.fingerprint, row.parser_version, row.payload_json, row.created_at, row.layout_json ?? null);
      }
      for (const row of manifest.objects) {
        const action = actionOr("object", row.id);
        if (action === "skip" && hasRow(store, "content_objects", row.id)) { skippedObject.add(row.id); continue; }
        const scope = remapScope(row.scope_json, resourceIds);
        const tags = row.tags_json ?? "[]";
        const payload = noteObjectIds.has(row.id) ? rewriteNoteReferences(row.payload_json, anchorPlan, screenshotIds) : row.payload_json;
        if (action === "replace" && hasRow(store, "content_objects", row.id)) {
          // A replaced note takes the package's history, references and index; the old ones would
          // contradict it. Rows an explicit skip decided to keep are excluded: deleting and re-deriving
          // them would drop the kept row's own mode, block and layout fields.
          const keptRefs = preservedSkipRefs.get(row.id);
          if (keptRefs?.size) run(`DELETE FROM refs WHERE from_object_id = ? AND id NOT IN (${[...keptRefs].map(() => "?").join(",")})`, row.id, ...keptRefs);
          else run("DELETE FROM refs WHERE from_object_id = ?", row.id);
          run("DELETE FROM object_revisions WHERE object_id = ?", row.id);
          run("DELETE FROM search_idx WHERE fragment_id IN (SELECT id FROM text_fragments WHERE object_id = ?)", row.id);
          run("DELETE FROM text_fragments WHERE object_id = ?", row.id);
        }
        const noteWork = row.work_id ? (workIds.get(row.work_id) ?? row.work_id) : null;
        if (action === "replace") run("INSERT OR REPLACE INTO content_objects(id, type, owner_module_id, scope_json, schema_version, revision, title, payload_json, tags_json, attachment_ids_json, preview_json, created_at, updated_at, deleted_at, work_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          row.id, row.type, row.owner_module_id, scope, row.schema_version, row.revision, row.title, payload, tags, row.attachment_ids_json, row.preview_json, row.created_at, row.updated_at, row.deleted_at, noteWork);
        else run("INSERT INTO content_objects(id, type, owner_module_id, scope_json, schema_version, revision, title, payload_json, tags_json, attachment_ids_json, preview_json, created_at, updated_at, deleted_at, work_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          objectIds.get(row.id), row.type, row.owner_module_id, scope, row.schema_version, row.revision, row.title, payload, tags, row.attachment_ids_json, row.preview_json, row.created_at, row.updated_at, row.deleted_at, noteWork);
      }
      for (const row of manifest.objectRevisions) {
        if (skippedObject.has(row.object_id)) continue;
        const objectId = objectIds.get(row.object_id) ?? row.object_id;
        const payload = noteObjectIds.has(row.object_id) ? rewriteNoteReferences(row.payload_json, anchorPlan, screenshotIds) : row.payload_json;
        run("INSERT OR REPLACE INTO object_revisions(object_id, revision, payload_json, created_at) VALUES (?,?,?,?)", objectId, row.revision, payload, row.created_at);
      }
      for (const row of manifest.anchors) {
        const write = writtenAnchors.get(row.id);
        if (!write) continue;
        // A locator keeps a representation id, which must follow a remapped revision.
        const locator = remapLocator(row.locator_json, revisionIds);
        const workId = row.work_id ? (workIds.get(row.work_id) ?? row.work_id) : null;
        const sql = write.action === "replace"
          ? "INSERT OR REPLACE INTO anchors(id, resource_id, resource_revision_id, locator_json, preview_json, created_at, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms, source_page_index, source_page_count, source_page_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
          : "INSERT INTO anchors(id, resource_id, resource_revision_id, locator_json, preview_json, created_at, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms, source_page_index, source_page_count, source_page_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
        run(sql, write.target, write.resource, write.revision, locator, row.preview_json, row.created_at,
          workId, row.unit_kind ?? null, row.unit_type ?? null, row.unit_number ?? null, row.unit_label ?? null,
          row.source_duration_ms ?? null, row.source_page_index ?? null, row.source_page_count ?? null, row.source_page_hash ?? null);
      }
      for (const row of manifest.refs) {
        if (skippedObject.has(row.from_object_id)) continue;
        const action = actionOr("ref", row.id);
        if (action === "skip" && hasRow(store, "refs", row.id)) continue;
        const objectId = objectIds.get(row.from_object_id) ?? row.from_object_id;
        const toId = row.to_kind === "anchor" ? anchorPlan.get(row.to_id) : (objectIds.get(row.to_id) ?? row.to_id);
        // A reference whose target was not imported is dropped instead of pointing nowhere.
        if (row.to_kind === "anchor" && !toId) continue;
        if (!toId) continue;
        const columns = "refs(id, from_object_id, from_block_id, to_kind, to_id, mode, instance_layout_json, created_at)";
        const values = [objectId, row.from_block_id, row.to_kind, toId, row.mode, row.instance_layout_json, row.created_at];
        const local = localRefRows.get(row.id);
        if (action === "replace" && local) {
          // The row this import would overwrite belongs to a surviving source. When the package's link is
          // the same one the survivor already holds, keep it; otherwise the package's link is written
          // under a fresh id so both the survivor and the copy keep their reference.
          if (local.from === objectId && local.kind === row.to_kind && local.to === toId) continue;
          run(`INSERT INTO ${columns} VALUES (?,?,?,?,?,?,?,?)`, createId("ref"), ...values);
          continue;
        }
        if (action === "replace") run(`INSERT OR REPLACE INTO ${columns} VALUES (?,?,?,?,?,?,?,?)`, row.id, ...values);
        else run(`INSERT INTO ${columns} VALUES (?,?,?,?,?,?,?,?)`, refIds.get(row.id), ...values);
      }
      // A note this import writes must keep a public source link: its blocks name anchors, so a package
      // ref row that was skipped or never declared would otherwise leave the written object unresolvable.
      // The link is re-derived from the persisted payload instead of trusting ref rows alone — but a
      // block that already holds a resolvable edge (an explicitly kept row, or the package's own) gains
      // no second, derived one: derivation only fills a genuinely missing edge.
      for (const object of manifest.objects) {
        if (object.type !== "notes.document" || skippedObject.has(object.id)) continue;
        const objectId = objectIds.get(object.id) ?? object.id;
        let payload: { blocks?: Array<{ id?: string; anchorId?: string }> };
        try { payload = JSON.parse(object.payload_json); } catch { continue; }
        for (const block of payload.blocks ?? []) {
          if (!block || typeof block !== "object" || typeof block.anchorId !== "string") continue;
          const targetAnchor = anchorPlan.get(block.anchorId) ?? block.anchorId;
          if (!targetAnchor || !hasRow(store, "anchors", targetAnchor)) continue;
          const existing = store.sqlite.prepare("SELECT to_id AS toId FROM refs WHERE from_object_id = ? AND from_block_id IS ? AND to_kind = 'anchor'").get(objectId, block.id ?? null) as { toId: string } | undefined;
          if (existing?.toId === targetAnchor) continue;
          if (existing) throw new MangaError("PUBLISH_CONFLICT", `block ${block.id ?? ""} already references a different anchor than the note names`);
          run("INSERT INTO refs(id, from_object_id, from_block_id, to_kind, to_id, mode, instance_layout_json, created_at) VALUES (?,?,?,?,?,?,?,?)",
            createId("ref"), objectId, block.id ?? null, "anchor", targetAnchor, "live", null, new Date().toISOString());
        }
      }
      for (const row of manifest.progress) {
        if (skippedResource.has(row.resource_id) || !revisionIds.has(row.resource_revision_id)) continue;
        const resourceId = revisionOwnerResource(row.resource_revision_id, row.resource_id);
        const revisionId = revisionIds.get(row.resource_revision_id) ?? row.resource_revision_id;
        if (actionOr("progress", progressRowId(row)) === "skip") continue;
        const lastLocator = row.last_locator_json ? remapLocator(row.last_locator_json, revisionIds) : row.last_locator_json;
        // A position kept for a project this profile does not have goes to "最近"; there, the later one of two positions for the same revision stays.
        const contextId = row.context_id && hasRow(store, "projects", row.context_id) ? row.context_id : "";
        if (contextId !== (row.context_id ?? "")) {
          const there = store.sqlite.prepare("SELECT last_interaction_at AS at FROM progress WHERE context_id = '' AND resource_id = ? AND resource_revision_id = ?").get(resourceId, revisionId) as { at: string } | undefined;
          if (there && there.at >= row.last_interaction_at) continue;
        }
        run("INSERT OR REPLACE INTO progress(context_id, resource_id, resource_revision_id, last_locator_json, consumed_ranges_json, completion_state, last_interaction_at, percent) VALUES (?,?,?,?,?,?,?,?)", contextId, resourceId, revisionId, lastLocator, row.consumed_ranges_json, row.completion_state, row.last_interaction_at, row.percent ?? 0);
      }
      for (const row of manifest.bookmarks ?? []) {
        if (skippedResource.has(row.resource_id) || !revisionIds.has(row.resource_revision_id)) continue;
        const action = actionOr("bookmark", row.id);
        if (action === "skip" && hasRow(store, "bookmarks", row.id)) continue;
        const resourceId = revisionOwnerResource(row.resource_revision_id, row.resource_id);
        const revisionId = revisionIds.get(row.resource_revision_id) ?? row.resource_revision_id;
        const bookmarkId = action === "replace" ? row.id : (bookmarkIds.get(row.id) ?? row.id);
        const workId = row.work_id ? (workIds.get(row.work_id) ?? row.work_id) : null;
        run("INSERT OR REPLACE INTO bookmarks(id, resource_id, resource_revision_id, label, locator_json, created_at, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms, source_page_index, source_page_count) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          bookmarkId, resourceId, revisionId, row.label, remapLocator(row.locator_json, revisionIds), row.created_at,
          workId, row.unit_kind ?? null, row.unit_type ?? null, row.unit_number ?? null, row.unit_label ?? null,
          row.source_duration_ms ?? null, row.source_page_index ?? null, row.source_page_count ?? null);
      }
      for (const row of manifest.videoClips ?? []) {
        if (skippedResource.has(row.resource_id) || !revisionIds.has(row.resource_revision_id)) continue;
        const action = actionOr("clip", row.id);
        if (action === "skip" && hasRow(store, "video_clips", row.id)) continue;
        const resourceId = revisionOwnerResource(row.resource_revision_id, row.resource_id);
        const revisionId = revisionIds.get(row.resource_revision_id) ?? row.resource_revision_id;
        const clipId = action === "replace" ? row.id : (clipIds.get(row.id) ?? row.id);
        const workId = row.work_id ? (workIds.get(row.work_id) ?? row.work_id) : null;
        run(
          `${action === "replace" ? "INSERT OR REPLACE" : "INSERT"} INTO video_clips(id, work_id, resource_id, resource_revision_id, in_ms, out_ms, title, note, tags_json, unit_kind, unit_type, unit_number, unit_label, source_duration_ms, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          clipId, workId, resourceId, revisionId, row.in_ms, row.out_ms, row.title, row.note, row.tags_json ?? "[]",
          row.unit_kind ?? null, row.unit_type ?? null, row.unit_number ?? null, row.unit_label ?? null, row.source_duration_ms ?? null,
          row.created_at, row.updated_at,
        );
      }
      const skippedCapture = new Set<string>();
      for (const row of manifest.captures) {
        const action = actionOr("capture", row.id);
        if (action === "skip" && hasRow(store, "capture_sessions", row.id)) { skippedCapture.add(row.id); continue; }
        const target = action === "replace" ? row.id : (captureIds.get(row.id) ?? row.id);
        if (action === "replace" && hasRow(store, "capture_sessions", row.id)) {
          // A replaced session takes the package's events and transcript; the old ones would contradict it.
          run("DELETE FROM capture_events WHERE session_id = ?", row.id);
          run("DELETE FROM transcript_segments WHERE session_id = ?", row.id);
          run("DELETE FROM capture_drafts WHERE session_id = ?", row.id);
        }
        // Audio the package no longer carries is recorded as gone instead of leaving a replay entry that cannot play.
        const gone = (name: string | null | undefined) => Boolean(name && missingMedia.has(name));
        const stagingGone = gone(row.staging_name);
        const opusGone = gone(row.opus_name);
        const audioGone = stagingGone || opusGone || gone(row.attachment_id);
        run(`${action === "replace" ? "INSERT OR REPLACE" : "INSERT"} INTO capture_sessions(id, clock_json, status, attachment_id, created_at, mode, retention, audio_state, stage, duration_ms, stopped_at, staging_name, opus_name, device_label, work_id, vad_json, error_json, updated_at, tags_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          target, row.clock_json, row.status, gone(row.attachment_id) ? null : row.attachment_id, row.created_at, row.mode ?? null, row.retention ?? "discard",
          audioGone && (row.audio_state ?? "staged") !== "none" ? "cleaned" : (row.audio_state ?? "staged"), row.stage ?? "done", row.duration_ms ?? 0, row.stopped_at ?? null,
          stagingGone ? null : row.staging_name ?? null, opusGone ? null : row.opus_name ?? null, row.device_label ?? null,
          row.work_id ? (workIds.get(row.work_id) ?? row.work_id) : null, row.vad_json ?? null, row.error_json ?? null, row.updated_at ?? row.created_at, row.tags_json ?? "[]");
      }
      const targetSession = (id: string) => captureIds.get(id) ?? id;
      for (const row of manifest.captureEvents ?? []) {
        if (skippedCapture.has(row.session_id)) continue;
        const workId = row.work_id ? (workIds.get(row.work_id) ?? row.work_id) : null;
        run("INSERT INTO capture_events(session_id, payload_json, offset_ms, reason, resource_id, resource_revision_id, work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
          targetSession(row.session_id), remapEventPayload(row.payload_json, resourceIds, revisionIds, workIds), row.offset_ms, row.reason,
          row.resource_id ? (resourceIds.get(row.resource_id) ?? row.resource_id) : null,
          row.resource_revision_id ? (revisionIds.get(row.resource_revision_id) ?? row.resource_revision_id) : null,
          workId, row.unit_kind ?? null, row.unit_type ?? null, row.unit_number ?? null, row.unit_label ?? null, row.source_duration_ms ?? null);
      }
      for (const row of manifest.transcriptSegments ?? []) {
        if (skippedCapture.has(row.session_id)) continue;
        const target = actionOr("capture", row.session_id) === "replace" || !hasRow(store, "transcript_segments", row.id) ? row.id : createId("seg");
        run("INSERT OR REPLACE INTO transcript_segments(id, session_id, seq, chunk_key, start_ms, end_ms, text, revised_text, state, precision, calibrated, anchors_json, attempts, error_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          target, targetSession(row.session_id), row.seq, row.chunk_key, row.start_ms, row.end_ms, row.text, row.revised_text, row.state, row.precision, row.calibrated,
          remapAnchors(row.anchors_json, resourceIds, revisionIds, workIds), row.attempts, row.error_json, row.created_at, row.updated_at);
      }
      for (const row of manifest.captureDrafts ?? []) {
        if (skippedCapture.has(row.session_id)) continue;
        const target = actionOr("capture", row.session_id) === "replace" || !hasRow(store, "capture_drafts", row.id) ? row.id : createId("drf");
        run("INSERT OR REPLACE INTO capture_drafts(id, session_id, state, text, edited_text, note_object_id, error_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
          target, targetSession(row.session_id), row.state, row.text, row.edited_text, row.note_object_id ? (objectIds.get(row.note_object_id) ?? row.note_object_id) : null, row.error_json, row.created_at, row.updated_at);
      }
      // A term the dictionary already has (same scope, work and wording) is kept as it is; a package never overwrites the person's own wording.
      const inferCategory = (source: string): string => {
        if (/^metadata:[^:]+:character:/.test(source)) return "character";
        if (/^metadata:[^:]+:(?:actor|person):/.test(source)) return "actor";
        if (/^metadata:[^:]+:work:/.test(source)) return "work";
        if (source === "manual") return "term";
        return "other";
      };
      const putTerm = (row: {
        id: string;
        scope: "global" | "work";
        work_id: string;
        term: string;
        heard: string | null;
        source: string;
        created_at: string;
        updated_at: string;
        category?: string;
        disabled?: boolean | number;
        blocked?: string[];
        blocked_json?: string;
        aliases?: Array<{ id?: string; alias: string; kind: string; source?: string; created_at?: string }>;
      }) => {
        const targetTermId = hasRow(store, "dictionary_terms", row.id) ? createId("trm") : row.id;
        const targetWorkId = row.scope === "work" ? (workIds.get(row.work_id) ?? row.work_id) : "";
        const category = row.category ?? inferCategory(row.source);
        const disabled = row.disabled ? 1 : 0;
        const blockedJson = row.blocked_json ?? JSON.stringify(row.blocked ?? []);
        const info = run(
          "INSERT OR IGNORE INTO dictionary_terms(id, scope, work_id, term, heard, source, category, disabled, blocked_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          targetTermId,
          row.scope,
          targetWorkId,
          row.term,
          row.heard,
          row.source,
          category,
          disabled,
          blockedJson,
          row.created_at,
          row.updated_at,
        );
        if (info.changes === 0) return;
        const aliases = row.aliases && row.aliases.length > 0
          ? row.aliases
          : (row.heard && row.heard.trim() ? [{ alias: row.heard.trim(), kind: "heard", source: row.source, created_at: row.created_at }] : []);
        for (const a of aliases) {
          const aliasText = a.alias.trim();
          if (!aliasText) continue;
          const aliasId = a.id && !hasRow(store, "dictionary_aliases", a.id) ? a.id : createId("als");
          run(
            "INSERT OR IGNORE INTO dictionary_aliases(id, term_id, alias, kind, source, created_at) VALUES (?,?,?,?,?,?)",
            aliasId,
            targetTermId,
            aliasText,
            a.kind,
            a.source ?? row.source,
            a.created_at ?? row.created_at,
          );
        }
      };
      for (const row of manifest.workTerms ?? []) {
        if (skippedWork.has(row.work_id)) continue;
        putTerm({ id: row.id, scope: "work", work_id: row.work_id, term: row.term, heard: row.heard, source: "manual", created_at: row.created_at, updated_at: row.created_at });
      }
      for (const row of manifest.dictionary ?? []) {
        if (row.scope === "work" && skippedWork.has(row.work_id)) continue;
        putTerm(row);
      }
      for (const row of manifest.mediaProbes ?? []) {
        if (!writtenRevisions.has(row.resource_revision_id)) continue;
        run("INSERT OR REPLACE INTO media_probes(resource_revision_id, probe_json, tool_version, created_at) VALUES (?,?,?,?)", revisionIds.get(row.resource_revision_id) ?? row.resource_revision_id, row.probe_json, row.tool_version, row.created_at);
      }
      // Backfill virtual-entry coordinates only when importing legacy packages written before v18.
      const hasLegacyVirtualRows = manifest.anchors.some((r) => r.work_id === undefined)
        || (manifest.bookmarks ?? []).some((r) => r.work_id === undefined)
        || (manifest.captureEvents ?? []).some((r) => r.work_id === undefined);
      if (hasLegacyVirtualRows) {
        backfillV18VirtualColumns(store.sqlite);
      }
      // A cover belongs to the work it was saved with. One the work already holds (same image) is reused, never doubled.
      const coverTargets = new Map<string, string>();
      for (const row of manifest.covers ?? []) {
        if (skippedWork.has(row.work_id) || missingMedia.has(row.file_name)) continue;
        const workId = workIds.get(row.work_id) ?? row.work_id;
        const same = store.sqlite.prepare("SELECT id FROM covers WHERE work_id = ? AND content_hash = ?").get(workId, row.content_hash) as { id: string } | undefined;
        if (same) { coverTargets.set(row.id, same.id); continue; }
        const coverId = hasRow(store, "covers", row.id) ? createId("cov") : row.id;
        coverTargets.set(row.id, coverId);
        if (row.area === "images") {
          // The original goes back into the images table, once per picture; the staged file was already checked against the manifest hash.
          const payload = fs.readFileSync(path.join(staging, row.file_name));
          if (createHash("sha256").update(payload).digest("hex") !== row.content_hash) throw new MangaError("VALIDATION_ERROR", "package cover does not match its hash");
          run("INSERT OR IGNORE INTO images(hash, media_type, width, height, bytes, payload, source_url, fetched_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
            row.content_hash, row.media_type, row.width ?? 0, row.height ?? 0, payload.byteLength, payload, null, null, row.created_at);
          run("INSERT INTO covers(id, work_id, source, provider_id, external_id, content_hash, media_type, width, height, bytes, area, file_name, image_hash, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            coverId, workId, row.source, row.provider_id, row.external_id, row.content_hash, row.media_type, row.width, row.height, row.bytes, "images", "", row.content_hash, row.created_at);
          continue;
        }
        run("INSERT INTO covers(id, work_id, source, provider_id, external_id, content_hash, media_type, width, height, bytes, area, file_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
          coverId, workId, row.source, row.provider_id, row.external_id, row.content_hash, row.media_type, row.width, row.height, row.bytes, row.area, row.file_name, row.created_at);
      }
      for (const row of manifest.works) {
        if (skippedWork.has(row.id) || !row.cover_id) continue;
        const coverId = coverTargets.get(row.cover_id);
        // A cover that was only extracted into the cache is rebuilt from the file; its pointer is not carried over.
        if (coverId) run("UPDATE works SET cover_id = ? WHERE id = ?", coverId, actionOr("work", row.id) === "replace" ? row.id : (workIds.get(row.id) ?? row.id));
      }
      // Characters and staff follow their work. Their pictures go back into the images table; a missing or damaged picture only costs the picture.
      const creditImage = (image: { hash: string; media_type: string; width: number | null; height: number | null } | null | undefined, savedAt: string): string | null => {
        if (!image) return null;
        const file = path.join(staging, imageAttachmentName(image.hash));
        if (!fs.existsSync(file)) return null;
        const payload = fs.readFileSync(file);
        if (createHash("sha256").update(payload).digest("hex") !== image.hash) throw new MangaError("VALIDATION_ERROR", "package credit picture does not match its hash");
        run("INSERT OR IGNORE INTO images(hash, media_type, width, height, bytes, payload, source_url, fetched_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)", image.hash, image.media_type, image.width ?? 0, image.height ?? 0, payload.byteLength, payload, null, null, savedAt);
        return image.hash;
      };
      for (const row of manifest.characters ?? []) {
        if (skippedWork.has(row.work_id)) continue;
        run("INSERT OR REPLACE INTO subject_characters(work_id, provider_id, subject_id, character_id, position, name, relation, summary, actors_json, image_hash, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          workIds.get(row.work_id) ?? row.work_id, row.provider_id, row.subject_id, row.character_id, row.position, row.name, row.relation, row.summary, row.actors_json, creditImage(row.image, row.fetched_at), row.fetched_at);
      }
      for (const row of manifest.persons ?? []) {
        if (skippedWork.has(row.work_id)) continue;
        run("INSERT OR REPLACE INTO subject_persons(work_id, provider_id, subject_id, person_id, position, name, relation, career_json, episodes, image_hash, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          workIds.get(row.work_id) ?? row.work_id, row.provider_id, row.subject_id, row.person_id, row.position, row.name, row.relation, row.career_json, row.episodes, creditImage(row.image, row.fetched_at), row.fetched_at);
      }
      for (const row of manifest.metadataSnapshots) {
        if (skippedWork.has(row.work_id)) continue;
        run("INSERT OR REPLACE INTO metadata_snapshots(work_id, provider_id, external_id, snapshot_json, fetched_at, source_url, api_version, detached) VALUES (?,?,?,?,?,?,?,?)", workIds.get(row.work_id) ?? row.work_id, row.provider_id, row.external_id, row.snapshot_json, row.fetched_at ?? null, row.source_url ?? null, row.api_version ?? null, row.detached ?? 0);
      }
      for (const row of manifest.metadataOverrides) {
        if (skippedWork.has(row.work_id)) continue;
        run("INSERT OR REPLACE INTO metadata_overrides(work_id, fields_json, locked_json, cleared_json) VALUES (?,?,?,?)", workIds.get(row.work_id) ?? row.work_id, row.fields_json, row.locked_json, row.cleared_json);
      }
      for (const row of manifest.metadataCandidates) {
        if (row.work_id && skippedWork.has(row.work_id)) continue;
        const candidateId = hasRow(store, "metadata_candidates", row.id) ? createId("cand") : row.id;
        run("INSERT OR REPLACE INTO metadata_candidates(id, work_id, provider_id, payload_json, external_id, search_id, state, created_at) VALUES (?,?,?,?,?,?,?,?)", candidateId, row.work_id ? (workIds.get(row.work_id) ?? row.work_id) : null, row.provider_id, row.payload_json, row.external_id ?? null, row.search_id ?? null, row.state ?? "open", row.created_at ?? null);
      }
      for (const row of manifest.workLinks) {
        if (skippedWork.has(row.work_id)) continue;
        run("INSERT OR REPLACE INTO work_links(work_id, provider_id, external_id, snapshot_json, confirmed_at, namespace, subject_type, link_state, match_basis) VALUES (?,?,?,?,?,?,?,?,?)", workIds.get(row.work_id) ?? row.work_id, row.provider_id, row.external_id, row.snapshot_json, row.confirmed_at, row.namespace ?? "", row.subject_type ?? null, row.link_state ?? "linked", row.match_basis ?? null);
      }
      // Media the application keeps gets a real location row in its own library path, so a hosted book stays readable after the round trip.
      // Usability is judged from the verified staging copy, because durable files are published after these inserts.
      // A file of the user's own folders comes back as a location outside the library, unless an older package names a path that is
      // still inside one of this machine's library paths (A-80): the folder is added as a library path and a scan finds it again.
      for (const row of manifest.fileLocations ?? []) {
        const packageResource = packageResourceOf(manifest, row.resource_revision_id);
        // Locations describe the package's copy of a revision, so a kept local revision does not gain them.
        if (keptLocations.has(row.resource_revision_id) || skippedResource.has(packageResource) || !writtenRevisions.has(row.resource_revision_id)) continue;
        const revisionId = revisionIds.get(row.resource_revision_id) ?? row.resource_revision_id;
        const locationId = hasRow(store, "file_locations", row.id) ? createId("loc") : row.id;
        if (row.hosted === 1) {
          const hostedName = path.basename(row.relative_path);
          const usable = !missingMedia.has(hostedName) && fs.existsSync(path.join(staging, hostedName));
          const managed = store.ensureManagedLibraryPath();
          run("INSERT INTO file_locations(id, resource_revision_id, library_path_id, relative_path, fingerprint, available, hosted) VALUES (?,?,?,?,?,?,1)",
            locationId, revisionId, managed.id, hostedName, row.fingerprint, usable ? 1 : 0);
          continue;
        }
        const here = path.isAbsolute(row.relative_path) ? placeInLibrary(store, row.relative_path) : null;
        if (here && !here.managed && fs.existsSync(row.relative_path)) {
          run("INSERT INTO file_locations(id, resource_revision_id, library_path_id, relative_path, fingerprint, available, hosted) VALUES (?,?,?,?,?,1,0)",
            locationId, revisionId, here.libraryPathId, here.relativePath, row.fingerprint);
          continue;
        }
        run("INSERT INTO file_locations(id, resource_revision_id, library_path_id, relative_path, legacy_path, fingerprint, available, hosted) VALUES (?,?,NULL,?,?,?,0,0)",
          locationId, revisionId, path.basename(row.relative_path.replace(/\\/g, "/")) || row.relative_path, path.isAbsolute(row.relative_path) ? null : row.relative_path, row.fingerprint);
      }
      for (const row of manifest.assets ?? []) {
        if (!writtenRevisions.has(row.resource_revision_id) || missingMedia.has(row.attachment)) continue;
        // Media follows the revision: the owner pair must match the row the index and anchors name.
        const resourceId = revisionOwnerResource(row.resource_revision_id, row.resource_id);
        const revisionId = revisionIds.get(row.resource_revision_id) ?? row.resource_revision_id;
        const payload = fs.readFileSync(path.join(staging, row.attachment));
        run("INSERT OR REPLACE INTO resource_assets(id, resource_id, resource_revision_id, part_id, name, media_type, hash, bytes, payload, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
          `${revisionId}:${row.id.includes(":") ? row.id.slice(row.id.indexOf(":") + 1) : row.id}`, resourceId, revisionId, row.part_id, row.name, row.media_type, row.hash, row.bytes, payload, new Date().toISOString());
      }
      for (const revision of manifest.revisions) {
        // Only a payload this import wrote is indexed; a kept local revision keeps its own index.
        if (!writtenRevisions.has(revision.id)) continue;
        const revisionId = revisionIds.get(revision.id) ?? revision.id;
        const resourceId = finalRevisionOwner.get(revision.id) ?? revision.resource_id;
        const payload = JSON.parse(revision.payload_json) as { normalized?: string; parts?: Array<{ id?: string; normalized?: string; kind?: string }> };
        const parts = payload.parts?.length ? payload.parts : [{ id: "body", normalized: payload.normalized ?? "" }];
        for (const part of parts) {
          if (part.kind === "image") continue;
          for (const mutation of store.indexTextChunks({
            resourceId,
            resourceRevisionId: revisionId,
            partId: part.id || "body",
            representationId: revisionId,
            kind: "body",
            text: part.normalized ?? "",
          })) {
            store.sqlite.prepare(mutation.sql).run(...(mutation.params ?? []));
          }
        }
      }
      for (const object of manifest.objects) {
        if (object.type !== "notes.document" || object.deleted_at) continue;
        const objectId = objectIds.get(object.id) ?? object.id;
        if (skippedObject.has(object.id)) continue;
        const payload = JSON.parse(object.payload_json) as { blocks?: Array<{ id?: string; text?: string }> };
        // The indexed resource must be the one this note's anchor names in the library after the import,
        // so search, authorization and source resolution agree; a scope remap only stands in when the
        // note carries no anchor.
        const anchored = store.sqlite.prepare("SELECT a.resource_id AS rid FROM refs r JOIN anchors a ON a.id = r.to_id WHERE r.from_object_id = ? AND r.to_kind = 'anchor' ORDER BY r.id LIMIT 1").get(objectId) as { rid: string } | undefined;
        const scope = manifest.noteScopes?.find((item) => item.objectId === object.id);
        const fallbackResource = scope ? scope.resourceId ?? undefined : undefined;
        const resourceId = anchored?.rid ?? (fallbackResource ? resourceIds.get(fallbackResource) ?? fallbackResource : undefined);
        for (const block of payload.blocks ?? []) {
          for (const mutation of store.indexTextChunks({
            objectId,
            resourceId,
            partId: block.id || "block",
            representationId: objectId,
            kind: "note",
            text: block.text ?? "",
          })) {
            store.sqlite.prepare(mutation.sql).run(...(mutation.params ?? []));
          }
        }
      }
      // Folder ownership depends on the resolved resource, location and entry link.
      const folders = new WorkFolders(store);
      const pendingShots = new Set<string>();
      // A removed source may have multiple pictures. Keep them together without adopting a live local id.
      const detachedResources = new Map<string, string>();
      const detachedRevisions = new Map<string, string>();
      const fingerprints = new Map(manifest.revisions.map((row) => [row.id, row.fingerprint]));
      for (const shot of manifest.screenshots ?? []) {
        const action = actionOr("screenshot", shot.id);
        const existing = store.sqlite.prepare("SELECT file_id, resource_id, resource_revision_id, work_id FROM screenshots WHERE id = ?").get(shot.id) as
          { file_id: string; resource_id: string; resource_revision_id: string; work_id: string | null } | undefined;
        if (existing && action === "skip") continue;
        const id = screenshotIds.get(shot.id)!;
        const replacing = existing && action === "replace" ? existing : undefined;
        if (shot.detached) {
          const priorSource = replacing && !hasRow(store, "resources", replacing.resource_id) && !hasRow(store, "resource_revisions", replacing.resource_revision_id) ? replacing : undefined;
          if (!detachedResources.has(shot.resource_id)) detachedResources.set(shot.resource_id, priorSource?.resource_id ?? createId("res"));
          if (!detachedRevisions.has(shot.resource_revision_id)) detachedRevisions.set(shot.resource_revision_id, priorSource?.resource_revision_id ?? createId("rev"));
        }
        const revisionId = detachedRevisions.get(shot.resource_revision_id) ?? revisionIds.get(shot.resource_revision_id);
        const resourceId = detachedResources.get(shot.resource_id) ?? revisionOwnerResource(shot.resource_revision_id, shot.resource_id);
        const resource = store.sqlite.prepare("SELECT r.work_id, r.kind, v.fingerprint FROM resources r JOIN resource_revisions v ON v.resource_id = r.id WHERE r.id = ? AND v.id = ?")
          .get(resourceId, revisionId ?? null) as { work_id: string | null; kind: string; fingerprint: string } | undefined;
        if (!shot.detached && (!resource || !screenshotSourceMatches(shot.media_kind, resource.kind) || resource.fingerprint !== fingerprints.get(shot.resource_revision_id))) {
          throw new MangaError("PUBLISH_CONFLICT", "screenshot source was not imported");
        }
        const { attachment, detached, ...fields } = shot;
        const workId = resource?.work_id ?? null;
        const prior = replacing && folders.pathOf(replacing.file_id);
        let fileId: string;
        if (!attachment) {
          // A picture already absent at export can only restore its description. Keep a working local original.
          if (prior) continue;
          fileId = createId("wfile");
        } else {
          if (missingMedia.has(attachment)) throw new MangaError("VALIDATION_ERROR", "screenshot missing from package");
          const staged = path.join(staging, attachment);
          const png = fs.readFileSync(staged);
          const size = pngSize(png);
          if (size.width !== shot.width || size.height !== shot.height) throw new MangaError("VALIDATION_ERROR", "screenshot dimensions changed");
          if (prior && replacing.resource_id === resourceId && replacing.work_id === workId && sha256File(prior) === sha256File(staged)) {
            fileId = replacing.file_id;
          } else {
            pendingShots.add(attachment);
            fileId = folders.planScreenshot(resourceId, id, shot.title, path.join(store.attachmentsDir, attachment), png.length, detached ? shot.media_kind : undefined);
          }
        }
        // Replacing a record leaves the person's previous PNG on disk.
        if (replacing && replacing.file_id !== fileId) run("DELETE FROM work_files WHERE id = ? AND ref_kind = 'screenshot' AND ref_id = ?", replacing.file_id, id);
        const row = { ...fields, id, resource_id: resourceId, resource_revision_id: revisionId, work_id: workId, file_id: fileId };
        // Keys come exclusively from the strict screenshot schema and the two local columns above.
        const columns = Object.keys(row);
        run("INSERT OR REPLACE INTO screenshots(" + columns.join(",") + ") VALUES (" + columns.map(() => "?").join(",") + ")", ...Object.values(row));
      }
      // Projects come last: everything they refer to is in the library by now, under the ids this import gave it.
      if (creative && !creativeIsEmpty(creative)) {
        if (!options.creative) throw new MangaError("VALIDATION_ERROR", "this package holds projects and the application gave no way to import them", { details: { reason: "creative" } });
        const targets: Record<string, Map<string, string>> = { work: workIds, resource: resourceIds, revision: revisionIds, note: objectIds, anchor: anchorIds, recording: captureIds, screenshot: screenshotIds, clip: clipIds };
        applyCreative(store, creative, { ...options.creative, mapTarget: (kind, id) => targets[kind]?.get(id) ?? id }, (projectId) => actionOr("project", projectId), strategy);
      }
      // Publish durable files before the DB commit so committed rows never refer to missing copies.
      const copiedAcrossVolumes: string[] = [];
      for (const attachment of manifest.attachments) {
        if (missingMedia.has(attachment.id)) continue;
        // Pictures of the images table were read into it above; they are not kept as files as well.
        if (attachment.id.startsWith(IMAGE_ATTACHMENT_PREFIX)) continue;
        if (shotNames.has(attachment.id) && !pendingShots.has(attachment.id)) continue;
        const home = managedNames.has(attachment.id) ? store.managedLibraryDir : store.attachmentsDir;
        const target = path.join(home, attachment.id);
        if (fs.existsSync(target)) {
          if (!pendingShots.has(attachment.id) && sha256File(target) === attachment.hash) continue;
          throw new MangaError("PUBLISH_CONFLICT", `attachment already exists with different content: ${attachment.id}`);
        }
        fs.mkdirSync(home, { recursive: true });
        const stagedFile = path.join(staging, attachment.id);
        try {
          fs.linkSync(stagedFile, target);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | undefined)?.code ?? "";
          if (!LINK_FALLBACK.has(code)) throw error;
          // Cross-volume fallback (e.g. attachments and managed library on different drives): record ownership in staging first, then atomic copy + fsync + rename.
          copiedAcrossVolumes.push(attachment.id);
          writeFileAtomic(path.join(staging, PACKAGE_COPIED_MANIFEST), JSON.stringify(copiedAcrossVolumes));
          const tmp = path.join(home, `.${attachment.id}.${jobId.slice(-8)}.tmp`);
          try {
            fs.copyFileSync(stagedFile, tmp, fs.constants.COPYFILE_EXCL);
            const fd = fs.openSync(tmp, "r+");
            try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
            if (fs.existsSync(target)) throw new MangaError("PUBLISH_CONFLICT", `attachment appeared concurrently: ${attachment.id}`);
            fs.renameSync(tmp, target);
          } catch (copyError) {
            try { fs.rmSync(tmp, { force: true }); } catch { /* ignore cleanup error */ }
            throw copyError;
          }
        }
        published.push(target);
        created.push(target);
      }
      // Commit pending work with its rows so a stop before the first move is recoverable.
      if (movedResources.length) store.setMeta("packageResources:" + jobId, JSON.stringify(movedResources));
      for (const id of noteObjectIds) {
        if (skippedObject.has(id)) continue;
        const target = objectIds.get(id) ?? id;
        store.setMeta("packageNote:" + target, target);
      }
      maybeCrash("publish");
      maybeCrash("commit");
      const now = new Date().toISOString();
      store.sqlite.prepare("INSERT INTO domain_events(event_id,type,payload_json,created_at) VALUES (?,?,?,?)").run(createId("evt"), "library.packageImported", JSON.stringify({ objects: manifest.objects.length, strategy }), now);
      if (options.receipt) {
        store.sqlite.prepare("INSERT INTO operations(idempotency_key,command_id,result_json,committed_at) VALUES (?,?,?,?)").run(
          options.receipt.key, options.receipt.commandId, JSON.stringify({ status: "ok", value: { format: manifest.format, attachments: manifest.attachments.length, objects: manifest.objects.length, works: manifest.works.length, strategy } }), now,
        );
      }
      store.sqlite.prepare("UPDATE recovery_jobs SET status = 'succeeded', stage = 'done', updated_at = ? WHERE id = ?").run(now, jobId);
      store.sqlite.exec("COMMIT");
      committed = true;
    } catch (error) {
      try { store.sqlite.exec("ROLLBACK"); } catch { /* ignore */ }
      throw error;
    }
    if (shotNames.size || movedResources.length) new WorkFolders(store).resumeMoves();
    for (const id of noteObjectIds) if (!skippedObject.has(id)) options.queueNote?.(objectIds.get(id) ?? id);
    return manifest;
  } catch (error) {
    if (committed) throw error;
    store.sqlite.prepare("UPDATE recovery_jobs SET status = 'failed', updated_at = ? WHERE id = ?").run(new Date().toISOString(), jobId);
    throw error;
  } finally {
    if (!committed) {
      // Ordinary failure: the transaction is rolled back, so remove our own published links and staging.
      // A process exit skips this block; recoverOrRollback then handles the recorded job.
      for (const target of published) {
        try { fs.unlinkSync(target); } catch { /* keep going */ }
      }
      fs.rmSync(staging, { recursive: true, force: true });
      store.sqlite.prepare("UPDATE recovery_jobs SET status = 'rolled-back', updated_at = ? WHERE id = ?").run(new Date().toISOString(), jobId);
    } else {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
}

/** Resource and revision ids inside a recorded position event follow the same remapping as the rows they name. */
function remapEventPayload(payloadJson: string, resources: Map<string, string>, revisions: Map<string, string>, works?: Map<string, string>): string {
  let payload: unknown;
  try { payload = JSON.parse(payloadJson); } catch { return payloadJson; }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payloadJson;
  const event = payload as { resourceId?: string; resourceRevisionId?: string; workId?: string; locator?: unknown };
  if (typeof event.resourceId === "string") event.resourceId = resources.get(event.resourceId) ?? event.resourceId;
  if (typeof event.resourceRevisionId === "string") event.resourceRevisionId = revisions.get(event.resourceRevisionId) ?? event.resourceRevisionId;
  if (works && typeof event.workId === "string") event.workId = works.get(event.workId) ?? event.workId;
  if (event.locator) event.locator = JSON.parse(remapLocator(JSON.stringify(event.locator), revisions));
  return JSON.stringify(event);
}

/** A transcript segment carries one anchor per stretch of source it covered; each follows the remapped resource and revision. */
function remapAnchors(anchorsJson: string, resources: Map<string, string>, revisions: Map<string, string>, works?: Map<string, string>): string {
  let anchors: unknown;
  try { anchors = JSON.parse(anchorsJson); } catch { return anchorsJson; }
  if (!Array.isArray(anchors)) return anchorsJson;
  return JSON.stringify(anchors.map((anchor) => (anchor && typeof anchor === "object" ? JSON.parse(remapEventPayload(JSON.stringify(anchor), resources, revisions, works)) : anchor)));
}

/** Revision ids remapped by the `duplicate` action, shared by every dependent row in one import. */
function packageResourceOf(manifest: LibraryPackageManifest, revisionId: string): string {
  return manifest.revisions.find((row) => row.id === revisionId)?.resource_id ?? "";
}

function hasRow(store: DrizzleStore, table: string, id: string): boolean {
  return Boolean(store.sqlite.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));
}

/** The id a decision about a progress row names: the resource and revision, with the project in front when the position was kept for one. */
function progressRowId(row: { context_id?: string; resource_id: string; resource_revision_id: string }): string {
  return `${row.context_id ? `${row.context_id}:` : ""}${row.resource_id}:${row.resource_revision_id}`;
}

function remap(ids: string[], exists: (id: string) => boolean, actionFor: (kind: PackageRowKind, id: string) => PackageImportStrategy, kind: PackageRowKind): Map<string, string> {
  const mapping = new Map<string, string>();
  for (const id of ids) {
    // A non-conflicting id keeps the package identity. Only a duplicate collision receives a new id.
    if (exists(id) && actionFor(kind, id) === "duplicate") mapping.set(id, createId(kind === "clip" ? "vclip" : kind.slice(0, 3)));
    else mapping.set(id, id);
  }
  return mapping;
}

/**
 * Rewrite known note-block screenshot and anchor ids so the payload, its history and the reference row name the same anchor.
 * Unknown attrs and non-note payloads are left untouched.
 */
function rewriteNoteReferences(payloadJson: string, anchors: Map<string, string>, screenshots: Map<string, string>): string {
  let payload: unknown;
  try { payload = JSON.parse(payloadJson); } catch { return payloadJson; }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payloadJson;
  const blocks = (payload as { blocks?: unknown }).blocks;
  if (!Array.isArray(blocks)) return payloadJson;
  let changed = false;
  for (const block of blocks) {
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    const row = block as { anchorId?: unknown; attrs?: { screenshotId?: unknown } };
    if (typeof row.attrs?.screenshotId === "string") {
      const target = screenshots.get(row.attrs.screenshotId);
      if (target && target !== row.attrs.screenshotId) {
        row.attrs.screenshotId = target;
        changed = true;
      }
    }
    if (typeof row.anchorId !== "string") continue;
    const mapped = anchors.get(row.anchorId);
    if (!mapped) {
      delete row.anchorId;
      changed = true;
    } else if (mapped !== row.anchorId) {
      row.anchorId = mapped;
      changed = true;
    }
  }
  return changed ? JSON.stringify(payload) : payloadJson;
}

function packageFileExists(root: string, relative: string): boolean {
  const target = path.resolve(root, relative);
  const rel = path.relative(path.resolve(root), target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new MangaError("VALIDATION_ERROR", "package path escapes root");
  return fs.existsSync(target);
}

/** Keep a note's scope pointing at the resource id the import actually created. */
function remapScope(scopeJson: string, resourceIds: Map<string, string>): string {
  try {
    const scope = JSON.parse(scopeJson) as { resourceId?: string | null };
    if (scope.resourceId && resourceIds.has(scope.resourceId)) return JSON.stringify({ ...scope, resourceId: resourceIds.get(scope.resourceId) });
    return scopeJson;
  } catch {
    return scopeJson;
  }
}

/** A stored locator names the revision it was resolved against, so a remapped revision must follow. */
export function remapLocator(locatorJson: string, revisionIds: Map<string, string>): string {
  if (!revisionIds.size) return locatorJson;
  try {
    const walk = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(walk);
      if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
          key,
          key === "representationId" && typeof item === "string" && revisionIds.has(item) ? revisionIds.get(item) : walk(item),
        ]));
      }
      return value;
    };
    return JSON.stringify(walk(JSON.parse(locatorJson)));
  } catch {
    return locatorJson;
  }
}
