import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startApp } from "../helpers/app.ts";
import { seedComic, seedVideo } from "../helpers/media-seed.ts";

type App = Awaited<ReturnType<typeof startApp>>;
let counter = 0;
const apps: App[] = [];
afterEach(() => { while (apps.length) apps.pop()!.app.close(); });

async function boot() {
  const ctx = await startApp();
  apps.push(ctx);
  return ctx;
}
async function run(ctx: App, commandId: string, input: Record<string, unknown> = {}) {
  counter += 1;
  return ctx.app.call(ctx.actor, { commandId, idempotencyKey: `inv-${counter}`, input }, ctx.grant.handle);
}
type Item = Record<string, any>;
async function overview(ctx: App) {
  const result = await run(ctx, "inventory.overview");
  expect(result.status, JSON.stringify(result)).toBe("ok");
  return result.value as { items: Item[]; totals: Record<string, any> };
}
const category = (view: { items: Item[] }, id: string) => view.items.find((item) => item.id === `category:${id}`)!;

/** A profile holding one of everything the media modules store: hosted and indexed media, kept and cleaned recordings, covers, a playback copy. */
function seed(ctx: App) {
  const db = ctx.app.store.sqlite;
  const attachments = ctx.app.store.attachmentsDir;
  fs.mkdirSync(attachments, { recursive: true });
  const now = "2026-10-01T08:00:00.000Z";
  const comic = seedComic(ctx.app, { title: "合成漫画" });
  const video = seedVideo(ctx.app, { title: "合成动画" });
  const indexedVideo = seedVideo(ctx.app, { title: "原位置动画", workId: video.workId });

  // The comic is hosted (a copy MANGA keeps in its own library path, A-80); the first video is hosted too, the second stays where the user keeps it.
  const managed = ctx.app.store.ensureManagedLibraryPath();
  const hostedComic = path.join(managed.path, `${comic.revisionId}.bin`);
  fs.writeFileSync(hostedComic, Buffer.alloc(3000, 1));
  const insertLocation = db.prepare("INSERT INTO file_locations(id, resource_revision_id, library_path_id, relative_path, legacy_path, fingerprint, available, hosted) VALUES (?,?,?,?,?,?,?,?)");
  insertLocation.run("loc-c", comic.revisionId, managed.id, `${comic.revisionId}.bin`, null, "f1", 1, 1);
  const hostedVideo = path.join(managed.path, `${video.revisionId}.bin`);
  fs.writeFileSync(hostedVideo, Buffer.alloc(5000, 2));
  insertLocation.run("loc-v", video.revisionId, managed.id, `${video.revisionId}.bin`, null, "f2", 1, 1);
  // A file in one of the user's folders, indexed where it is.
  insertLocation.run("loc-i", indexedVideo.revisionId, null, "episode.mkv", path.join(attachments, "..", "not-managed", "episode.mkv"), "f3", 1, 0);

  // Two recordings: one kept as audio, one whose audio the user chose not to keep.
  fs.writeFileSync(path.join(attachments, "cap-kept.opus"), Buffer.alloc(700, 3));
  const insertCapture = (id: string, opus: string | null, audioState: string, createdAt: string) => db.prepare("INSERT INTO capture_sessions(id, clock_json, status, attachment_id, created_at, mode, retention, audio_state, stage, duration_ms, stopped_at, staging_name, opus_name, device_label, work_id, vad_json, error_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, '{"domainId":"d","startedAtMs":0,"sampleRate":16000}', "saved", opus, createdAt, "toggle", opus ? "keep" : "discard", audioState, "done", 65_000, createdAt, null, opus, "合成麦克风", video.workId, "{}", null, createdAt);
  insertCapture("cap-kept", "cap-kept.opus", "retained", "2026-10-02T09:00:00.000Z");
  insertCapture("cap-cleaned", null, "cleaned", "2026-10-01T09:00:00.000Z");

  // One cover stored in attachments, one extracted into the cache.
  fs.writeFileSync(path.join(attachments, "cover-a.jpg"), Buffer.alloc(400, 4));
  const insertCover = (id: string, area: string, file: string, bytes: number) => db.prepare("INSERT INTO covers(id, work_id, source, provider_id, external_id, content_hash, media_type, width, height, bytes, area, file_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, comic.workId, area === "attachments" ? "user" : "file", null, null, id.padEnd(64, "0"), "image/jpeg", 10, 10, bytes, area, file, now);
  insertCover("cov-a", "attachments", "cover-a.jpg", 400);
  insertCover("cov-b", "cache", "cover-b.jpg", 250);

  db.prepare("INSERT INTO play_copies(id, resource_revision_id, reason, state, audio_stream_index, file_name, bytes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run("pc-1", video.revisionId, "hevc", "ready", null, "pc-1.mp4", 9000, now, now);

  fs.writeFileSync(path.join(attachments, "stray-note.txt"), "x");
  return { comic, video, indexedVideo, attachments, managed: managed.path };
}

describe("resource overview categories for media (LIB-04)", () => {
  it("counts comics, videos, recordings, covers and playback copies, with the space each holds", async () => {
    const ctx = await boot();
    seed(ctx);
    const view = await overview(ctx);
    expect(view.totals.comic).toMatchObject({ count: 1, bytes: 3000, hosted: 1, missing: 0 });
    expect(view.totals.video).toMatchObject({ count: 2, bytes: 5000, hosted: 1 });
    expect(view.totals.recording).toMatchObject({ count: 2, bytes: 700, missing: 0 });
    expect(view.totals.cover).toMatchObject({ count: 2, bytes: 650 });
    expect(view.totals.playCopy).toMatchObject({ count: 1, bytes: 9000 });
    // Resources keep their own total and the rest of the existing totals are still there.
    expect(view.totals.resource.count).toBe(3);
    expect(Object.keys(view.totals)).toEqual(expect.arrayContaining(["note", "attachment", "backup", "cache", "indexedRoot"]));

    expect(category(view, "comic")).toMatchObject({ kind: "media-category", count: 1, bytes: 3000, status: "ready", moduleEnabled: true, indexed: false });
    expect(category(view, "video")).toMatchObject({ count: 2, indexed: true });
    expect(category(view, "recording")).toMatchObject({ count: 2, bytes: 700 });
    expect(category(view, "cover")).toMatchObject({ count: 2, bytes: 650 });
    expect(category(view, "playCopy")).toMatchObject({ count: 1, bytes: 9000 });
  });

  it("lists each recording with its length and whether its audio was kept, and does not repeat media files as loose attachments", async () => {
    const ctx = await boot();
    seed(ctx);
    const view = await overview(ctx);
    const kept = view.items.find((item) => item.id === "capture:cap-kept")!;
    const cleaned = view.items.find((item) => item.id === "capture:cap-cleaned")!;
    expect(kept).toMatchObject({ kind: "recording", bytes: 700, durationMs: 65_000, status: "ready", revealable: true });
    expect(kept.title).toContain("合成动画");
    // Not keeping the audio is the user's choice, not a fault: nothing is missing and there is nothing to reveal.
    expect(cleaned).toMatchObject({ kind: "recording", bytes: 0, status: "cleaned", available: true, revealable: false });

    const attachmentTitles = view.items.filter((item) => item.kind === "attachment").map((item) => item.title);
    expect(attachmentTitles).toEqual(["stray-note.txt"]);
    // The flat total still counts every file so the number matches the folder.
    expect(view.totals.attachment.count).toBe(3);
  });

  it("keeps the numbers and the entry for a switched-off module, marked as such", async () => {
    const ctx = await boot();
    seed(ctx);
    for (const featureId of ["comic", "video", "voice", "metadata"]) {
      const off = await run(ctx, "settings.setModule", { featureId, enabled: false });
      expect(off.status).toBe("ok");
    }
    const view = await overview(ctx);
    for (const id of ["comic", "video", "recording", "cover", "playCopy"]) expect(category(view, id), id).toMatchObject({ status: "disabled", moduleEnabled: false });
    expect(category(view, "comic").count).toBe(1);
    expect(category(view, "recording").bytes).toBe(700);
    expect(view.items.find((item) => item.id === "capture:cap-kept")).toMatchObject({ status: "disabled", moduleEnabled: false });
    // The data is still reachable: a recording's location can be revealed while the voice module is off.
    const reveal = await run(ctx, "inventory.reveal", { id: "capture:cap-kept" });
    expect(reveal.status, JSON.stringify(reveal)).toBe("ok");
    expect((reveal.value as { path: string }).path.endsWith("cap-kept.opus")).toBe(true);
  });

  it("reports hosted media or recordings whose file is gone as missing instead of counting them as present", async () => {
    const ctx = await boot();
    const seeded = seed(ctx);
    fs.rmSync(path.join(seeded.managed, `${seeded.comic.revisionId}.bin`));
    fs.rmSync(path.join(seeded.attachments, "cap-kept.opus"));
    const view = await overview(ctx);
    expect(category(view, "comic")).toMatchObject({ status: "missing", available: false, missing: 1, bytes: 0 });
    expect(category(view, "recording")).toMatchObject({ status: "missing", missing: 1, bytes: 0 });
    expect(view.items.find((item) => item.id === "capture:cap-kept")).toMatchObject({ status: "missing", available: false });
    expect(category(view, "video").status).toBe("ready");
  });

  it("an empty profile shows every category with zero, not a missing one", async () => {
    const ctx = await boot();
    const view = await overview(ctx);
    for (const id of ["novel", "comic", "video", "recording", "cover", "playCopy"]) expect(category(view, id), id).toMatchObject({ count: 0, bytes: 0, status: "ready" });
  });

  it("reads real library_files sizes, paths, availability, workTitle, novel category, and cover/playCopy rows", async () => {
    const ctx = await boot();
    const db = ctx.app.store.sqlite;
    const now = "2026-10-03T10:00:00.000Z";
    const libRoot = path.join(ctx.profileRoot, "user-library");
    const animeDir = path.join(libRoot, "anime");
    const novelDir = path.join(libRoot, "novels");
    fs.mkdirSync(path.join(animeDir, "星际巡航"), { recursive: true });
    fs.mkdirSync(novelDir, { recursive: true });
    const ep1 = path.join(animeDir, "星际巡航", "EP01.mkv");
    const book1 = path.join(novelDir, "星海卷一.txt");
    fs.writeFileSync(ep1, Buffer.alloc(128, 7));
    fs.writeFileSync(book1, "正文内容");

    db.prepare("INSERT INTO library_paths(id, path, media_kind, auto_scan, created_at, managed) VALUES (?,?,?,?,?,0)").run("lp-video", animeDir, "video", 1, now);
    db.prepare("INSERT INTO library_paths(id, path, media_kind, auto_scan, created_at, managed) VALUES (?,?,?,?,?,0)").run("lp-novel", novelDir, "novel", 1, now);

    const videoPresent = seedVideo(ctx.app, { title: "EP01" });
    db.prepare("UPDATE works SET title = ? WHERE id = ?").run("星际巡航", videoPresent.workId);
    const videoMissing = seedVideo(ctx.app, { title: "EP02", workId: videoPresent.workId });
    db.prepare("INSERT INTO library_files(path_id, relative_path, size, mtime_ms, fingerprint, resource_id, resource_revision_id, state, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("lp-video", "星际巡航/EP01.mkv", 450_000_000, 1000, "fp-ep1", videoPresent.resourceId, videoPresent.revisionId, "present", now);
    db.prepare("INSERT INTO library_files(path_id, relative_path, size, mtime_ms, fingerprint, resource_id, resource_revision_id, state, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("lp-video", "星际巡航/EP02.mkv", 500_000_000, 1000, "fp-ep2", videoMissing.resourceId, videoMissing.revisionId, "unavailable", now);

    db.prepare("INSERT INTO works(id, title, created_at, updated_at, media_kind) VALUES (?,?,?,?,?)").run("wrk-novel", "星海物语", now, now, "novel");
    db.prepare("INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at) VALUES (?,?,?,?,?,?)").run("res-novel-file", "wrk-novel", "novel", "星海卷一", "[]", now);
    db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at) VALUES (?,?,?,?,?,?)").run("rev-novel-file", "res-novel-file", "fp-n1", "1", '{"text":"stub"}', now);
    db.prepare("INSERT INTO library_files(path_id, relative_path, size, mtime_ms, fingerprint, resource_id, resource_revision_id, state, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("lp-novel", "星海卷一.txt", 240_000, 1000, "fp-n1", "res-novel-file", "rev-novel-file", "present", now);

    const attachments = ctx.app.store.attachmentsDir;
    fs.mkdirSync(attachments, { recursive: true });
    fs.writeFileSync(path.join(attachments, "cover-star.jpg"), Buffer.alloc(1234, 5));
    db.prepare("INSERT INTO covers(id, work_id, source, provider_id, external_id, content_hash, media_type, width, height, bytes, area, file_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("cov-star", videoPresent.workId, "user", null, null, "a".repeat(64), "image/jpeg", 100, 100, 1234, "attachments", "cover-star.jpg", now);

    const playCopyDir = path.join(ctx.app.layout.partitions.cache, "play-copies");
    fs.mkdirSync(playCopyDir, { recursive: true });
    const copyPath = path.join(playCopyDir, "pc-star.mp4");
    fs.writeFileSync(copyPath, Buffer.alloc(8192, 9));
    db.prepare("INSERT INTO play_copies(id, resource_revision_id, reason, state, audio_stream_index, file_name, bytes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("pc-star", videoPresent.revisionId, "hevc", "ready", null, "pc-star.mp4", 8192, now, now);

    const view = await overview(ctx);
    expect(view.totals.video).toMatchObject({ count: 2, bytes: 450_000_000, hosted: 0, missing: 1 });
    expect(view.totals.novel).toMatchObject({ count: 1, bytes: 240_000, hosted: 0, missing: 0 });
    expect(category(view, "novel")).toMatchObject({ kind: "media-category", category: "novel", count: 1, bytes: 240_000, status: "ready", indexed: true });
    expect(category(view, "video")).toMatchObject({ kind: "media-category", category: "video", count: 2, bytes: 450_000_000, status: "missing", missing: 1 });

    const ep1Row = view.items.find((item) => item.id === videoPresent.resourceId)!;
    const ep2Row = view.items.find((item) => item.id === videoMissing.resourceId)!;
    const novelRow = view.items.find((item) => item.id === "res-novel-file")!;
    expect(ep1Row).toMatchObject({ kind: "resource", mediaKind: "video", workTitle: "星际巡航", bytes: 450_000_000, location: ep1, available: true, status: "ready", revealable: true });
    expect(ep2Row).toMatchObject({ kind: "resource", mediaKind: "video", workTitle: "星际巡航", bytes: 0, available: false, status: "missing", revealable: false });
    expect(novelRow).toMatchObject({ kind: "resource", mediaKind: "novel", workTitle: "星海物语", bytes: 240_000, location: book1, available: true, revealable: true });

    const revealEp1 = await run(ctx, "inventory.reveal", { id: videoPresent.resourceId });
    expect(revealEp1.status, JSON.stringify(revealEp1)).toBe("ok");
    expect((revealEp1.value as { path: string }).path).toBe(ep1);

    const coverRow = view.items.find((item) => item.id === "cover:cov-star")!;
    expect(coverRow).toMatchObject({ kind: "cover", workTitle: "星际巡航", bytes: 1234, available: true, revealable: true });
    const revealCover = await run(ctx, "inventory.reveal", { id: "cover:cov-star" });
    expect(revealCover.status, JSON.stringify(revealCover)).toBe("ok");
    expect((revealCover.value as { path: string }).path.endsWith("cover-star.jpg")).toBe(true);

    const playCopyRow = view.items.find((item) => item.id === "playcopy:pc-star")!;
    expect(playCopyRow).toMatchObject({ kind: "play-copy", title: "EP01", workTitle: "星际巡航", bytes: 8192, available: true, revealable: true });
    const revealCopy = await run(ctx, "inventory.reveal", { id: "playcopy:pc-star" });
    expect(revealCopy.status, JSON.stringify(revealCopy)).toBe("ok");
    expect((revealCopy.value as { path: string }).path).toBe(copyPath);
  });

  it("treats path-escaping library/cover/playCopy entries as missing and non-revealable, and resolves multi-revision file_locations from the newest revision only", async () => {
    const ctx = await boot();
    const db = ctx.app.store.sqlite;
    const now = new Date().toISOString();
    const libRoot = path.join(ctx.profileRoot, "safe-lib");
    fs.mkdirSync(libRoot, { recursive: true });
    // Create a file outside libRoot / attachments / play-copies so raw path traversal would find it on disk if not blocked.
    const outsideSecret = path.join(ctx.profileRoot, "outside-secret.bin");
    fs.writeFileSync(outsideSecret, Buffer.alloc(999, 1));
    db.prepare("INSERT INTO library_paths(id, path, media_kind, auto_scan, created_at, managed) VALUES (?,?,?,?,?,0)").run("lp-safe", libRoot, "video", 1, now);

    // 1. Escaping library_files row must never resolve to libRoot or outsideSecret.
    const escapedVideo = seedVideo(ctx.app, { title: "越界视频" });
    db.prepare("INSERT INTO library_files(path_id, relative_path, size, mtime_ms, fingerprint, resource_id, resource_revision_id, state, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("lp-safe", "../outside-secret.bin", 999, 1000, "fp-esc", escapedVideo.resourceId, escapedVideo.revisionId, "present", now);

    // 2. Escaping & missing cover and playCopy rows must report status="missing", available=false, revealable=false.
    db.prepare("INSERT INTO covers(id, work_id, source, provider_id, external_id, content_hash, media_type, width, height, bytes, area, file_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("cov-esc", escapedVideo.workId, "user", null, null, "b".repeat(64), "image/jpeg", 10, 10, 500, "attachments", "../outside-secret.bin", now);
    db.prepare("INSERT INTO covers(id, work_id, source, provider_id, external_id, content_hash, media_type, width, height, bytes, area, file_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("cov-miss", escapedVideo.workId, "file", null, null, "c".repeat(64), "image/jpeg", 10, 10, 300, "cache", "missing-cover.jpg", now);
    db.prepare("INSERT INTO play_copies(id, resource_revision_id, reason, state, audio_stream_index, file_name, bytes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("pc-esc", escapedVideo.revisionId, "hevc", "ready", null, "../../outside-secret.bin", 999, now, now);
    db.prepare("INSERT INTO play_copies(id, resource_revision_id, reason, state, audio_stream_index, file_name, bytes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("pc-miss", escapedVideo.revisionId, "hevc", "ready", null, "absent-copy.mp4", 777, now, now);

    // 3. Multi-revision file_locations fallback: older unavailable revision must not poison or double-count a newer present revision.
    const managed = ctx.app.store.ensureManagedLibraryPath();
    const multiComic = seedComic(ctx.app, { title: "多版本漫画" });
    const oldRevId = multiComic.revisionId;
    const oldCreatedAt = (db.prepare("SELECT created_at FROM resource_revisions WHERE id = ?").get(oldRevId) as { created_at: string }).created_at;
    const newer = new Date(Date.parse(oldCreatedAt) + 60_000).toISOString();
    const newRevId = "rev-multi-new";
    db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at) VALUES (?,?,?,?,?,?)")
      .run(newRevId, multiComic.resourceId, "fp-multi-new", "1", "{}", newer);
    const newComicFile = path.join(managed.path, `${newRevId}.bin`);
    fs.writeFileSync(newComicFile, Buffer.alloc(4200, 3));
    const insertLoc = db.prepare("INSERT INTO file_locations(id, resource_revision_id, library_path_id, relative_path, legacy_path, fingerprint, available, hosted) VALUES (?,?,?,?,?,?,?,?)");
    // Older revision points at a deleted/missing file; newer revision points at the live 4200 B file.
    insertLoc.run("loc-old", oldRevId, managed.id, "deleted-old.bin", null, "fp-old", 0, 1);
    insertLoc.run("loc-new", newRevId, managed.id, `${newRevId}.bin`, null, "fp-new", 1, 1);

    const view = await overview(ctx);
    const escRow = view.items.find((item) => item.id === escapedVideo.resourceId)!;
    expect(escRow).toMatchObject({ available: false, status: "missing", bytes: 0, revealable: false });
    expect(escRow.location).toBeUndefined();
    expect((await run(ctx, "inventory.reveal", { id: escapedVideo.resourceId })).status).toBe("error");

    for (const id of ["cover:cov-esc", "cover:cov-miss", "playcopy:pc-esc", "playcopy:pc-miss"]) {
      const item = view.items.find((entry) => entry.id === id)!;
      expect(item, id).toMatchObject({ available: false, status: "missing", revealable: false });
      expect((await run(ctx, "inventory.reveal", { id })).status, id).toBe("error");
    }
    expect(view.items.find((item) => item.id === "cover:cov-esc")!.location).toBeUndefined();
    expect(view.items.find((item) => item.id === "playcopy:pc-esc")!.location).toBeUndefined();

    const multiRow = view.items.find((item) => item.id === multiComic.resourceId)!;
    expect(multiRow).toMatchObject({ available: true, status: "ready", bytes: 4200, location: newComicFile, revealable: true });
    expect(view.totals.comic).toMatchObject({ count: 1, bytes: 4200, hosted: 1, missing: 0 });
  });
});
