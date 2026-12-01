import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  logicalUnitOfResource,
  resolveEntryIdentity,
  resolveVirtualMediaTarget,
  resolveWorkFamily,
  setPreferredWork,
  setVersionTimeOffset,
} from "@manga/app-core";
import { createId } from "@manga/contracts";
import { startApp, libraryRoot } from "../helpers/app.ts";
import { seedComic, seedVideo } from "../helpers/media-seed.ts";
import { testTempRoot } from "../helpers/global-temp.ts";

type AppCtx = Awaited<ReturnType<typeof startApp>>;
const apps: AppCtx[] = [];
const dirs: string[] = [];
let seq = 0;

function makeTempDir(tag: string): string {
  const dir = fs.mkdtempSync(path.join(testTempRoot(), `ve-${tag}-`));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (apps.length) apps.pop()!.app.close();
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function boot() {
  const ctx = await startApp();
  apps.push(ctx);
  return ctx;
}

async function run(ctx: AppCtx, commandId: string, input: Record<string, unknown>) {
  seq += 1;
  return ctx.app.call(ctx.actor, { commandId, idempotencyKey: `ve-${seq}`, input }, ctx.grant.handle);
}

function ok<T = Record<string, any>>(res: Awaited<ReturnType<typeof run>>): T {
  expect(res.status, JSON.stringify(res)).toBe("ok");
  return res.value as T;
}

function linkBangumi(ctx: AppCtx, workId: string, externalId: string, confirmedAt = "2026-10-01T00:00:00.000Z") {
  ctx.app.store.sqlite.prepare(
    "INSERT INTO work_links(work_id, provider_id, external_id, snapshot_json, confirmed_at, namespace, link_state) VALUES (?,?,?,?,?,?,?)",
  ).run(workId, "bangumi", externalId, "{}", confirmedAt, "bangumi:subject", "linked");
}

function markLocationUnavailable(ctx: AppCtx, revisionId: string) {
  ctx.app.store.sqlite.prepare("UPDATE file_locations SET available = 0 WHERE resource_revision_id = ?").run(revisionId);
}

function seedMediaFile(dir: string, name: string): string {
  const filePath = path.join(dir, name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(`synthetic-${name}`));
  return filePath;
}

function seedComicWithHashes(
  ctx: AppCtx,
  input: {
    title: string;
    workId?: string;
    ordinal?: { label?: string; number?: number; type?: string };
    pages: Array<{ id: string; hash: string }>;
    filePath: string;
  },
) {
  const now = new Date().toISOString();
  const workId = input.workId ?? createId("work");
  const resourceId = createId("res");
  const revisionId = createId("rev");
  const pages = input.pages.map((p, index) => ({
    id: p.id,
    index,
    name: p.id,
    width: 800,
    height: 1200,
    hash: p.hash,
    ok: true,
    ref: { kind: "file", relativePath: p.id },
  }));
  const payload = { id: revisionId, format: "comic-dir", parserId: "comic-dir-v1", comic: { source: "dir", pages, warnings: [] }, parts: [], warnings: [] };
  const db = ctx.app.store.sqlite;
  if (!input.workId) db.prepare("INSERT INTO works(id,title,created_at,media_kind,updated_at) VALUES (?,?,?,?,?)").run(workId, input.title, now, "comic", now);
  db.prepare("INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at, ordinal_label, ordinal_number, ordinal_type, sort_key) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(resourceId, workId, "comic", input.title, "[]", now, input.ordinal?.label ?? null, input.ordinal?.number ?? null, input.ordinal?.type ?? null, "");
  db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at) VALUES (?,?,?,?,?,?)")
    .run(revisionId, resourceId, createHash("sha256").update(input.filePath).digest("hex"), "comic-dir-v1", JSON.stringify(payload), now);
  libraryRoot(ctx.app, path.dirname(input.filePath));
  const rootRow = db.prepare("SELECT id, path FROM library_paths WHERE managed = 0").all()
    .map((r) => r as { id: string; path: string })
    .filter((r) => path.relative(r.path, input.filePath).split(path.sep)[0] !== "..")
    .sort((a, b) => b.path.length - a.path.length)[0]!;
  db.prepare("INSERT INTO file_locations(id, resource_revision_id, library_path_id, relative_path, fingerprint, available, hosted) VALUES (?,?,?,?,?,1,0)")
    .run(createId("loc"), revisionId, rootRow.id, path.relative(rootRow.path, input.filePath).split(path.sep).join("/"), createHash("sha256").update(input.filePath).digest("hex"));
  return { workId, resourceId, revisionId };
}

function seedNovel(
  ctx: AppCtx,
  input: {
    title: string;
    workId?: string;
    ordinal?: { label?: string; number?: number; type?: string };
    parts: Array<{ id: string; normalized: string }>;
    filePath: string;
  },
) {
  const now = new Date().toISOString();
  const workId = input.workId ?? createId("work");
  const resourceId = createId("res");
  const revisionId = createId("rev");
  const payload = {
    id: revisionId,
    format: "epub",
    parserId: "epub-v1",
    parts: input.parts.map((part) => ({ id: part.id, title: part.id, kind: "chapter", normalized: part.normalized })),
    warnings: [],
  };
  const db = ctx.app.store.sqlite;
  if (!input.workId) db.prepare("INSERT INTO works(id,title,created_at,media_kind,updated_at) VALUES (?,?,?,?,?)").run(workId, input.title, now, "novel", now);
  db.prepare("INSERT INTO resources(id, work_id, kind, title, aliases_json, created_at, ordinal_label, ordinal_number, ordinal_type, sort_key) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(resourceId, workId, "novel", input.title, "[]", now, input.ordinal?.label ?? null, input.ordinal?.number ?? null, input.ordinal?.type ?? null, "");
  db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at) VALUES (?,?,?,?,?,?)")
    .run(revisionId, resourceId, createHash("sha256").update(input.filePath).digest("hex"), "epub-v1", JSON.stringify(payload), now);
  libraryRoot(ctx.app, path.dirname(input.filePath));
  const rootRow = db.prepare("SELECT id, path FROM library_paths WHERE managed = 0").all()
    .map((r) => r as { id: string; path: string })
    .filter((r) => path.relative(r.path, input.filePath).split(path.sep)[0] !== "..")
    .sort((a, b) => b.path.length - a.path.length)[0]!;
  db.prepare("INSERT INTO file_locations(id, resource_revision_id, library_path_id, relative_path, fingerprint, available, hosted) VALUES (?,?,?,?,?,1,0)")
    .run(createId("loc"), revisionId, rootRow.id, path.relative(rootRow.path, input.filePath).split(path.sep).join("/"), createHash("sha256").update(input.filePath).digest("hex"));
  return { workId, resourceId, revisionId };
}

describe("virtual-entry resolver & dual-write", () => {
  it("resolves same-folder fansub swaps, Bangumi sibling swaps, entry_preferences, and deleted legacy works", async () => {
    const ctx = await boot();
    const mediaDir = makeTempDir("fansub");

    // Same-folder fansub swap inside one work
    const ep1Old = seedVideo(ctx.app, {
      title: "[FansubA] Show - 01.mkv",
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "workA/fansubA-01.mkv"),
    });
    const ep1New = seedVideo(ctx.app, {
      title: "[FansubB] Show - 01.mkv",
      workId: ep1Old.workId,
      durationMs: 1_441_500, // +1.5s, within 3s tolerance
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "workA/fansubB-01.mkv"),
    });
    markLocationUnavailable(ctx, ep1Old.revisionId);

    const sameFolder = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: ep1Old.resourceId,
      workId: ep1Old.workId,
      unit: { kind: "ordinal", type: "episode", number: 1, label: "第 1 集" },
      locator: { kind: "temporal", startMs: 120_000, endMs: 130_000 },
      sourceDurationMs: 1_440_000,
    });
    expect(sameFolder.status).toBe("resolved_virtual");
    expect(sameFolder.resourceId).toBe(ep1New.resourceId);
    expect(sameFolder.locator).toEqual({ kind: "temporal", startMs: 120_000, endMs: 130_000 });
    expect(sameFolder.durationDeltaMs).toBe(1500);

    // Bangumi sibling work swap + entry_preferences override
    const siblingB = seedVideo(ctx.app, {
      title: "[BDrip] Show - 01.mkv",
      durationMs: 1_440_800,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "workB/bdrip-01.mkv"),
    });
    linkBangumi(ctx, ep1Old.workId, "420001");
    linkBangumi(ctx, siblingB.workId, "420001");

    const identity = resolveEntryIdentity(ctx.app.store, { workId: ep1Old.workId })!;
    expect(identity.kind).toBe("bangumi");
    expect(identity.key).toBe("bgm:video:420001");
    expect(new Set(identity.familyWorkIds)).toEqual(new Set([ep1Old.workId, siblingB.workId]));

    // With preferred work set to siblingB, even an available ep1New resolves to siblingB!
    setPreferredWork(ctx.app.store, identity.key, siblingB.workId);
    const viaPref = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: ep1New.resourceId,
      workId: ep1Old.workId,
      locator: { kind: "temporal", startMs: 50_000 },
    });
    expect(viaPref.status).toBe("resolved_virtual");
    expect(viaPref.resourceId).toBe(siblingB.resourceId);
    expect(viaPref.workId).toBe(siblingB.workId);

    // Deleted legacy work recorded in removed_works with surviving work_links stays in family
    const legacyWorkId = "work_deleted_legacy";
    ctx.app.store.sqlite.prepare("INSERT INTO removed_works(id, title, media_kind, removed_at) VALUES (?,?,?,?)")
      .run(legacyWorkId, "旧版番剧", "video", "2026-09-01T00:00:00.000Z");
    linkBangumi(ctx, legacyWorkId, "420001");

    expect(resolveWorkFamily(ctx.app.store, legacyWorkId)).toContain(siblingB.workId);
    const fromDeleted = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: "res_gone_forever",
      workId: legacyWorkId,
      unit: { kind: "ordinal", type: "episode", number: 1, label: "第 1 集" },
      locator: { kind: "temporal", startMs: 90_000 },
    });
    expect(fromDeleted.status).toBe("resolved_virtual");
    expect(fromDeleted.resourceId).toBe(siblingB.resourceId);
    expect(fromDeleted.workId).toBe(siblingB.workId);
  });

  it("matches single-file sole works across Bangumi siblings and refuses to guess on multi-file un-numbered works", async () => {
    const ctx = await boot();
    const mediaDir = makeTempDir("sole");

    const movieA = seedVideo(ctx.app, {
      title: "Movie (WebRip).mkv",
      durationMs: 5_400_000,
      file: seedMediaFile(mediaDir, "movieA/movie.mkv"),
    });
    const movieB = seedVideo(ctx.app, {
      title: "Movie (BDRip).mkv",
      durationMs: 5_401_000,
      file: seedMediaFile(mediaDir, "movieB/movie.mkv"),
    });
    linkBangumi(ctx, movieA.workId, "990011");
    linkBangumi(ctx, movieB.workId, "990011");
    expect(logicalUnitOfResource(ctx.app.store, movieA.resourceId)).toEqual({ kind: "sole", label: null });

    markLocationUnavailable(ctx, movieA.revisionId);
    const resolved = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: movieA.resourceId,
      workId: movieA.workId,
      unit: { kind: "sole" },
      locator: { kind: "temporal", startMs: 300_000 },
      sourceDurationMs: 5_400_000,
    });
    expect(resolved.status).toBe("resolved_virtual");
    expect(resolved.resourceId).toBe(movieB.resourceId);

    // Add a second un-numbered file to movieB: now movieB is multi-file un-numbered, so sole must NOT guess!
    seedVideo(ctx.app, {
      title: "Movie Bonus.mkv",
      workId: movieB.workId,
      durationMs: 600_000,
      file: seedMediaFile(mediaDir, "movieB/bonus.mkv"),
    });
    const refused = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: movieA.resourceId,
      workId: movieA.workId,
      unit: { kind: "sole" },
      locator: { kind: "temporal", startMs: 300_000 },
    });
    expect(refused.status).toBe("unavailable");
    expect(refused.resourceId).toBeNull();
  });

  it("projects video timestamps without linear scaling and honors bidirectional version_time_offsets", async () => {
    const ctx = await boot();
    const mediaDir = makeTempDir("vid-offset");

    // Version A: 24:00 (1,440,000 ms), Version B: 24:15 (1,455,000 ms, +15s > 3s tolerance)
    const verA = seedVideo(ctx.app, {
      title: "Show 01 [Web].mkv",
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "vA/01.mkv"),
    });
    const verB = seedVideo(ctx.app, {
      title: "Show 01 [BD].mkv",
      durationMs: 1_455_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "vB/01.mkv"),
    });
    linkBangumi(ctx, verA.workId, "771122");
    linkBangumi(ctx, verB.workId, "771122");
    markLocationUnavailable(ctx, verA.revisionId);

    // Without calibrated offset: returns resolved_virtual_offset with raw timestamp (NO linear scaling!)
    const uncalibrated = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: verA.resourceId,
      workId: verA.workId,
      unit: { kind: "ordinal", type: "episode", number: 1 },
      locator: { kind: "temporal", startMs: 600_000, endMs: 610_000 },
      sourceDurationMs: 1_440_000,
    });
    expect(uncalibrated.status).toBe("resolved_virtual_offset");
    expect(uncalibrated.resourceId).toBe(verB.resourceId);
    expect(uncalibrated.locator).toEqual({ kind: "temporal", startMs: 600_000, endMs: 610_000 });
    expect(uncalibrated.durationDeltaMs).toBe(15_000);
    expect(uncalibrated.appliedOffsetMs).toBeNull();

    // Calibrate forward offset (+15,000 ms from verA -> verB)
    setVersionTimeOffset(ctx.app.store, `res:${verA.resourceId}`, `res:${verB.resourceId}`, 15_000);
    const calibrated = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: verA.resourceId,
      workId: verA.workId,
      unit: { kind: "ordinal", type: "episode", number: 1 },
      locator: { kind: "temporal", startMs: 600_000, endMs: 610_000 },
      sourceDurationMs: 1_440_000,
    });
    expect(calibrated.status).toBe("resolved_virtual");
    expect(calibrated.appliedOffsetMs).toBe(15_000);
    expect(calibrated.locator).toEqual({ kind: "temporal", startMs: 615_000, endMs: 625_000 });

    // Verify reverse lookup negates the offset (verB -> verA = -15,000 ms)
    ctx.app.store.sqlite.prepare("UPDATE file_locations SET available = 1 WHERE resource_revision_id = ?").run(verA.revisionId);
    markLocationUnavailable(ctx, verB.revisionId);
    const reverse = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: verB.resourceId,
      workId: verB.workId,
      unit: { kind: "ordinal", type: "episode", number: 1 },
      locator: { kind: "temporal", startMs: 615_000, endMs: 625_000 },
      sourceDurationMs: 1_455_000,
    });
    expect(reverse.status).toBe("resolved_virtual");
    expect(reverse.resourceId).toBe(verA.resourceId);
    expect(reverse.appliedOffsetMs).toBe(-15_000);
    expect(reverse.locator).toEqual({ kind: "temporal", startMs: 600_000, endMs: 610_000 });
  });

  it("projects comic locators via sourcePageHash first and falls back to ratio projection when scans differ", async () => {
    const ctx = await boot();
    const mediaDir = makeTempDir("comic-proj");

    const comicA = seedComicWithHashes(ctx, {
      title: "Manga Vol 1 [Scan A]",
      ordinal: { type: "volume", number: 1, label: "第 1 卷" },
      filePath: seedMediaFile(mediaDir, "cA/vol1.cbz"),
      pages: [
        { id: "p001.png", hash: "hash-p1" },
        { id: "p002.png", hash: "hash-p2" },
        { id: "p003.png", hash: "hash-p3" },
        { id: "p004.png", hash: "hash-p4" },
      ],
    });
    // Scan B inserts an extra cover page so hash-p2 moves to p003.png
    const comicB = seedComicWithHashes(ctx, {
      title: "Manga Vol 1 [Scan B]",
      workId: comicA.workId,
      ordinal: { type: "volume", number: 1, label: "第 1 卷" },
      filePath: seedMediaFile(mediaDir, "cB/vol1.cbz"),
      pages: [
        { id: "p001.png", hash: "hash-extra-cover" },
        { id: "p002.png", hash: "hash-p1" },
        { id: "p003.png", hash: "hash-p2" },
        { id: "p004.png", hash: "hash-p3" },
        { id: "p005.png", hash: "hash-p4" },
      ],
    });
    markLocationUnavailable(ctx, comicA.revisionId);

    // 1. Hash match finds exact shifted page p003.png even though p002.png also exists in comicB!
    const byHash = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: comicA.resourceId,
      resourceRevisionId: comicA.revisionId,
      workId: comicA.workId,
      unit: { kind: "ordinal", type: "volume", number: 1 },
      locator: { kind: "image", pageId: "p002.png" },
      sourcePageIndex: 1,
      sourcePageCount: 4,
      sourcePageHash: "hash-p2",
    });
    expect(byHash.status).toBe("resolved_virtual");
    expect(byHash.resourceId).toBe(comicB.resourceId);
    expect(byHash.locator).toEqual({ kind: "image", pageId: "p003.png" });

    // 2. Re-compressed scan with non-matching hash & different page count projects by ratio -> resolved_virtual_approx
    const comicC = seedComicWithHashes(ctx, {
      title: "Manga Vol 1 [Re-encoded]",
      workId: comicA.workId,
      ordinal: { type: "volume", number: 1, label: "第 1 卷" },
      filePath: seedMediaFile(mediaDir, "cC/vol1.cbz"),
      pages: Array.from({ length: 9 }, (_, i) => ({ id: `img_${i + 1}.jpg`, hash: `reenc-${i}` })),
    });
    markLocationUnavailable(ctx, comicB.revisionId);

    const byRatio = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: comicA.resourceId,
      workId: comicA.workId,
      unit: { kind: "ordinal", type: "volume", number: 1 },
      locator: { kind: "image", pageId: "p003.png" },
      sourcePageIndex: 2, // 2 / 3 * 8 = 5.33 -> index 5 => img_6.jpg
      sourcePageCount: 4,
      sourcePageHash: "hash-p3",
    });
    expect(byRatio.status).toBe("resolved_virtual_approx");
    expect(byRatio.resourceId).toBe(comicC.resourceId);
    expect(byRatio.locator).toEqual({ kind: "image", pageId: "img_6.jpg" });
  });

  it("projects novel locators via exact quote + prefix/suffix disambiguation and returns needs_review on ambiguity or miss", async () => {
    const ctx = await boot();
    const mediaDir = makeTempDir("novel-proj");

    const novelA = seedNovel(ctx, {
      title: "Light Novel Vol 1 [Old]",
      ordinal: { type: "volume", number: 1, label: "第 1 卷" },
      filePath: seedMediaFile(mediaDir, "nA/vol1.epub"),
      parts: [
        { id: "ch1", normalized: "清晨的风吹过。主人公推开门说道。夜晚的风吹过。主人公推开门沉默。" },
      ],
    });
    // New edition splits chapters differently (ch1 -> part_a, part_b)
    const novelB = seedNovel(ctx, {
      title: "Light Novel Vol 1 [New]",
      workId: novelA.workId,
      ordinal: { type: "volume", number: 1, label: "第 1 卷" },
      filePath: seedMediaFile(mediaDir, "nB/vol1.epub"),
      parts: [
        { id: "part_a", normalized: "序言。清晨的风吹过。主人公推开门说道。随后出发。" },
        { id: "part_b", normalized: "夜晚的风吹过。主人公推开门沉默。唯一句子在这里。" },
      ],
    });
    markLocationUnavailable(ctx, novelA.revisionId);

    // 1. Unique full-book quote match in renamed chapter -> resolved_virtual
    const uniqueHit = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: novelA.resourceId,
      workId: novelA.workId,
      unit: { kind: "ordinal", type: "volume", number: 1 },
      locator: {
        kind: "text",
        partId: "ch1",
        representationId: novelA.revisionId,
        range: { start: 0, end: 7 },
        quote: { exact: "唯一句子在这里" },
      },
    });
    expect(uniqueHit.status).toBe("resolved_virtual");
    expect(uniqueHit.resourceId).toBe(novelB.resourceId);
    expect(uniqueHit.locator).toMatchObject({ kind: "text", partId: "part_b", representationId: novelB.revisionId });

    // 2. Repeated quote disambiguated by prefix/suffix -> resolved_virtual
    const disambiguated = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: novelA.resourceId,
      workId: novelA.workId,
      unit: { kind: "ordinal", type: "volume", number: 1 },
      locator: {
        kind: "text",
        partId: "ch1",
        representationId: novelA.revisionId,
        range: { start: 0, end: 6 },
        quote: { exact: "主人公推开门", prefix: "夜晚的风吹过。", suffix: "沉默" },
      },
    });
    expect(disambiguated.status).toBe("resolved_virtual");
    expect(disambiguated.locator).toMatchObject({ kind: "text", partId: "part_b", range: { start: 7, end: 13 } });

    // 3. Repeated quote without distinguishing prefix/suffix -> needs_review with matches (NEVER silent wrong offset)
    const ambiguous = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: novelA.resourceId,
      workId: novelA.workId,
      unit: { kind: "ordinal", type: "volume", number: 1 },
      locator: {
        kind: "text",
        partId: "ch1",
        representationId: novelA.revisionId,
        range: { start: 0, end: 6 },
        quote: { exact: "主人公推开门" },
      },
    });
    expect(ambiguous.status).toBe("needs_review");
    expect(ambiguous.locator).toBeNull();
    expect(ambiguous.matches?.length).toBe(2);

    // 4. Missing quote -> needs_review
    const notFound = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: novelA.resourceId,
      workId: novelA.workId,
      unit: { kind: "ordinal", type: "volume", number: 1 },
      locator: {
        kind: "text",
        partId: "ch1",
        representationId: novelA.revisionId,
        range: { start: 0, end: 5 },
        quote: { exact: "根本不存在的段落" },
      },
    });
    expect(notFound.status).toBe("needs_review");
    expect(notFound.locator).toBeNull();
    expect(notFound.reason).toBe("text_quote_not_found");
  });

  it("enforces mode='exact' strict refusal for roughcut while surfacing openable relink candidates, and supports library.resolveTarget", async () => {
    const ctx = await boot();
    const mediaDir = makeTempDir("exact-mode");

    const epOld = seedVideo(ctx.app, {
      title: "Show 01 [Old].mkv",
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "exact/old-01.mkv"),
    });
    const epNew = seedVideo(ctx.app, {
      title: "Show 01 [New].mkv",
      workId: epOld.workId,
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      file: seedMediaFile(mediaDir, "exact/new-01.mkv"),
    });

    // While original is openable, exact mode returns resolved_exact
    const exactOk = ok(await run(ctx, "library.resolveTarget", {
      resourceId: epOld.resourceId,
      resourceRevisionId: epOld.revisionId,
      mode: "exact",
      locator: { kind: "temporal", startMs: 10_000, endMs: 20_000 },
    }));
    expect(exactOk.status).toBe("resolved_exact");
    expect(exactOk.resourceId).toBe(epOld.resourceId);

    // Once original disappears, exact mode MUST NOT silently substitute, yet provides epNew as candidate
    markLocationUnavailable(ctx, epOld.revisionId);
    const exactMissing = ok(await run(ctx, "library.resolveTarget", {
      resourceId: epOld.resourceId,
      resourceRevisionId: epOld.revisionId,
      workId: epOld.workId,
      unit: { kind: "ordinal", type: "episode", number: 1, label: "第 1 集" },
      mode: "exact",
      locator: { kind: "temporal", startMs: 10_000, endMs: 20_000 },
    }));
    expect(exactMissing.status).toBe("unavailable");
    expect(exactMissing.resourceId).toBe(epOld.resourceId);
    expect(exactMissing.candidates.map((c: { resourceId: string }) => c.resourceId)).toEqual([epNew.resourceId]);

    // Meanwhile logical mode resolves straight to epNew
    const logical = ok(await run(ctx, "library.resolveTarget", {
      resourceId: epOld.resourceId,
      workId: epOld.workId,
      unit: { kind: "ordinal", type: "episode", number: 1, label: "第 1 集" },
      mode: "logical",
      locator: { kind: "temporal", startMs: 10_000, endMs: 20_000 },
    }));
    expect(logical.status).toBe("resolved_virtual");
    expect(logical.resourceId).toBe(epNew.resourceId);
  });

  it("checks the requested revision's own location in multi-revision resources (missing or outside old revision refuses exact and projects logical to latest)", async () => {
    const ctx = await boot();
    const mediaDir = makeTempDir("multi-rev");

    // Seed rev1 on disk, then add a newer rev2 for the SAME resourceId
    const fileRev1 = seedMediaFile(mediaDir, "multi/v1.mkv");
    const vid = seedVideo(ctx.app, {
      title: "MultiRev 01.mkv",
      durationMs: 1_440_000,
      ordinal: { type: "episode", number: 1, label: "第 1 集" },
      probe: true,
      file: fileRev1,
    });
    const fileRev2 = seedMediaFile(mediaDir, "multi/v2.mkv");
    const rev2Id = createId("rev");
    const db = ctx.app.store.sqlite;
    // rev2 is newer than rev1 whenever the test runs: rev1 was stamped with the clock just now.
    const rev1At = (db.prepare("SELECT created_at AS at FROM resource_revisions WHERE id = ?").get(vid.revisionId) as { at: string }).at;
    const later = new Date(Date.parse(rev1At) + 60_000).toISOString();
    const libRow = db.prepare("SELECT id, path FROM library_paths WHERE managed = 0").get() as { id: string; path: string };
    db.prepare("INSERT INTO resource_revisions(id, resource_id, fingerprint, parser_version, payload_json, created_at) VALUES (?,?,?,?,?,?)")
      .run(rev2Id, vid.resourceId, createHash("sha256").update(fileRev2).digest("hex"), "video-probe-v1", JSON.stringify({ id: rev2Id, format: "video", parserId: "video-probe-v1", video: { durationMs: 1_450_000, container: "matroska", startMs: 0, hasSubtitles: false }, parts: [], warnings: [] }), later);
    db.prepare("INSERT INTO media_probes(resource_revision_id, probe_json, tool_version, created_at) VALUES (?,?,?,?)")
      .run(rev2Id, JSON.stringify({ container: "mov", formatNames: ["mp4"], durationMs: 1_450_000, startMs: 0, keyframesMs: [], keyframesTruncated: true, variableFrameRate: false, externalSubtitles: [], chapters: [], tool: { name: "ffprobe", version: "test" }, streams: [] }), "ffprobe test", later);
    db.prepare("INSERT INTO file_locations(id, resource_revision_id, library_path_id, relative_path, fingerprint, available, hosted) VALUES (?,?,?,?,?,1,0)")
      .run(createId("loc"), rev2Id, libRow.id, path.relative(libRow.path, fileRev2).split(path.sep).join("/"), createHash("sha256").update(fileRev2).digest("hex"));

    // Case A: rev1 file is deleted on disk BEFORE scan updates file_locations.available (still 1), while rev2 is openable!
    fs.rmSync(fileRev1);
    const exactMissing = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: vid.resourceId,
      resourceRevisionId: vid.revisionId,
      locator: { kind: "temporal", startMs: 30_000 },
      sourceDurationMs: 1_440_000,
    }, { mode: "exact" });
    expect(exactMissing.status).toBe("unavailable");
    expect(exactMissing.openBlock?.state).toBe("missing");

    // In logical mode, missing rev1 must NOT return resolved_exact on rev1; it projects onto rev2 (+10s delta -> resolved_virtual_offset)!
    const logicalProjected = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: vid.resourceId,
      resourceRevisionId: vid.revisionId,
      locator: { kind: "temporal", startMs: 30_000 },
      sourceDurationMs: 1_440_000,
    }, { mode: "logical" });
    expect(logicalProjected.status).toBe("resolved_virtual_offset");
    expect(logicalProjected.revisionId).toBe(rev2Id);
    expect(logicalProjected.durationDeltaMs).toBe(10_000);

    // Case B: rev1 location is outside every library path (library_path_id = NULL, available = 1) while rev2 is in-library!
    db.prepare("UPDATE file_locations SET library_path_id = NULL, legacy_path = ?, available = 1 WHERE resource_revision_id = ?")
      .run(fileRev1, vid.revisionId);
    const exactOutside = resolveVirtualMediaTarget(ctx.app.store, {
      resourceId: vid.resourceId,
      resourceRevisionId: vid.revisionId,
      locator: { kind: "temporal", startMs: 30_000 },
    }, { mode: "exact" });
    expect(exactOutside.status).toBe("unavailable");
    expect(exactOutside.openBlock?.state).toBe("outside");
  });

  it("dual-writes virtual coordinates when creating anchors, bookmarks, screenshots, capture_events, and rough_cut_clips", async () => {
    const ctx = await boot();
    const mediaDir = makeTempDir("dual-write");
    const vid = seedVideo(ctx.app, {
      title: "DualWrite EP03.mkv",
      durationMs: 1_420_000,
      ordinal: { type: "episode", number: 3, label: "第 3 集" },
      probe: true,
      file: seedMediaFile(mediaDir, "dw/ep03.mkv"),
    });
    const comic = seedComic(ctx.app, {
      title: "DualWrite Comic Vol 2",
      pageCount: 5,
      ordinal: { type: "volume", number: 2, label: "第 2 卷" },
    });

    // 1. Anchor via notes.create
    const note = ok<{ objectId: string }>(await run(ctx, "notes.create", {
      title: "视频笔记",
      text: "关键镜头",
      resourceId: vid.resourceId,
      resourceRevisionId: vid.revisionId,
      locator: { kind: "temporal", startMs: 42_000, endMs: 45_000 },
    }));
    const ancRow = ctx.app.store.sqlite.prepare(
      "SELECT work_id, unit_kind, unit_type, unit_number, unit_label, source_duration_ms FROM anchors WHERE resource_id = ?",
    ).get(vid.resourceId);
    expect(note.objectId).toBeTruthy();
    expect(ancRow).toEqual({
      work_id: vid.workId,
      unit_kind: "ordinal",
      unit_type: "episode",
      unit_number: 3,
      unit_label: "第 3 集",
      source_duration_ms: 1_420_000,
    });

    // 2. Bookmark via reading.setBookmark
    const bm = ok<{ bookmarkId?: string; id?: string }>(await run(ctx, "reading.setBookmark", {
      resourceId: comic.resourceId,
      resourceRevisionId: comic.revisionId,
      locator: { kind: "image", pageId: comic.pageIds[2]! },
      label: "第三页",
    }));
    const bmRow = ctx.app.store.sqlite.prepare(
      "SELECT work_id, unit_kind, unit_type, unit_number, source_page_index, source_page_count FROM bookmarks WHERE id = ?",
    ).get(bm.bookmarkId ?? bm.id);
    expect(bmRow).toEqual({
      work_id: comic.workId,
      unit_kind: "ordinal",
      unit_type: "volume",
      unit_number: 2,
      source_page_index: 2,
      source_page_count: 5,
    });

    // 3. Screenshot via app.screenshots.save (valid 1x1 PNG base64)
    const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const shot = ctx.app.screenshots.save({
      resourceId: comic.resourceId,
      resourceRevisionId: comic.revisionId,
      comic: { pageId: comic.pageIds[1]!, pageIndex: 1, pageLabel: "P2" },
      data: PNG_1X1,
    });
    const shotRow = ctx.app.store.sqlite.prepare(
      "SELECT work_id, unit_kind, unit_type, unit_number, source_page_index, source_page_count, source_page_hash FROM screenshots WHERE id = ?",
    ).get(shot.id) as Record<string, unknown>;
    expect(shotRow).toMatchObject({
      work_id: comic.workId,
      unit_kind: "ordinal",
      unit_type: "volume",
      unit_number: 2,
      source_page_index: 1,
      source_page_count: 5,
    });
    expect(typeof shotRow.source_page_hash).toBe("string");
    expect(String(shotRow.source_page_hash).length).toBeGreaterThan(10);

    // 4. Capture event via capture.start
    const cap = ok<{ sessionId: string }>(await run(ctx, "capture.start", {
      mode: "hold",
      resourceId: vid.resourceId,
      resourceRevisionId: vid.revisionId,
      locator: { kind: "temporal", startMs: 50_000 },
    }));
    const evRow = ctx.app.store.sqlite.prepare(
      "SELECT work_id, unit_kind, unit_type, unit_number, source_duration_ms FROM capture_events WHERE session_id = ? LIMIT 1",
    ).get(cap.sessionId);
    expect(evRow).toEqual({
      work_id: vid.workId,
      unit_kind: "ordinal",
      unit_type: "episode",
      unit_number: 3,
      source_duration_ms: 1_420_000,
    });

    // 5. Rough-cut clip via roughcut.edit({ type: "add" })
    const prj = ok<{ id: string }>(await run(ctx, "project.create", { name: "粗剪测试" }));
    const createdCut = ok<{ cut?: { id: string }; id?: string }>(await run(ctx, "roughcut.create", { projectId: prj.id, title: "片段一" }));
    const cutId = createdCut.cut?.id ?? createdCut.id!;
    ok(await run(ctx, "roughcut.edit", {
      cutId,
      actions: [{ type: "add", resourceId: vid.resourceId, resourceRevisionId: vid.revisionId, inMs: 10_000, outMs: 25_000 }],
    }));
    const clipRow = ctx.app.store.sqlite.prepare(
      "SELECT work_id, unit_kind, unit_type, unit_number, source_duration_ms FROM rough_cut_clips WHERE cut_id = ?",
    ).get(cutId);
    expect(clipRow).toEqual({
      work_id: vid.workId,
      unit_kind: "ordinal",
      unit_type: "episode",
      unit_number: 3,
      source_duration_ms: 1_420_000,
    });
  });
});
