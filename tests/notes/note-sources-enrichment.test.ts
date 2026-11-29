import { afterEach, describe, expect, it } from "vitest";
import { startApp } from "../helpers/app.ts";
import { ok, run } from "../helpers/creative-project.ts";
import { seedComic, seedVideo } from "../helpers/media-seed.ts";

type App = Awaited<ReturnType<typeof startApp>>;
const apps: App[] = [];
afterEach(() => { while (apps.length) apps.pop()!.app.close(); });

async function boot() {
  const ctx = await startApp();
  apps.push(ctx);
  return ctx;
}

describe("notes.get enriched source metadata (readNote)", () => {
  it("enriches video and comic note sources with workTitle, formatted resourceTitle, ordinalLabel, mediaKind, pageNumber, and createdAt", async () => {
    const ctx = await boot();
    const video = seedVideo(ctx.app, { title: "相反的你和我" });
    ctx.app.store.sqlite.prepare("UPDATE resources SET title = ?, ordinal_label = ? WHERE id = ?")
      .run("[SweetSub] Seihantai - 03 [1080p].mkv", "第 3 集", video.resourceId);

    const videoNote = ok<{ objectId: string }>(await run(ctx, "notes.create", {
      title: "动画片段笔记",
      text: "这一段镜头切换很顺滑",
      resourceId: video.resourceId,
      resourceRevisionId: video.revisionId,
      locator: { kind: "temporal", startMs: 4_000, endMs: 9_000 },
    }));
    const readVideo = ok<{ sources: Array<Record<string, unknown>> }>(await run(ctx, "notes.get", { objectId: videoNote.objectId }));
    expect(readVideo.sources).toHaveLength(1);
    expect(readVideo.sources[0]).toMatchObject({
      resourceId: video.resourceId,
      revisionId: video.revisionId,
      workId: video.workId,
      workTitle: "相反的你和我",
      resourceTitle: "相反的你和我 · 第 3 集",
      ordinalLabel: "第 3 集",
      mediaKind: "video",
      pageNumber: null,
      createdAt: expect.any(String),
    });

    const comic = seedComic(ctx.app, { title: "合成漫画集", pageCount: 5 });
    const comicNote = ok<{ objectId: string }>(await run(ctx, "notes.create", {
      title: "漫画分镜笔记",
      text: "第三页跨页构图",
      resourceId: comic.resourceId,
      resourceRevisionId: comic.revisionId,
      locator: { kind: "image", pageId: comic.pageIds[2]! },
    }));
    const readComic = ok<{ sources: Array<Record<string, unknown>> }>(await run(ctx, "notes.get", { objectId: comicNote.objectId }));
    expect(readComic.sources).toHaveLength(1);
    expect(readComic.sources[0]).toMatchObject({
      resourceId: comic.resourceId,
      revisionId: comic.revisionId,
      workId: comic.workId,
      workTitle: "合成漫画集",
      resourceTitle: "合成漫画集",
      ordinalLabel: null,
      mediaKind: "comic",
      pageNumber: 3,
      createdAt: expect.any(String),
    });
  });

  it("falls back to removed_works.title when a resource's work was archived into removed_works", async () => {
    const ctx = await boot();
    const video = seedVideo(ctx.app, { title: "将被移除的作品" });
    ctx.app.store.sqlite.prepare("UPDATE resources SET title = ?, ordinal_label = ? WHERE id = ?")
      .run("[Sub] Archived - 02.mkv", "第 2 集", video.resourceId);
    const created = ok<{ objectId: string }>(await run(ctx, "notes.create", {
      title: "旧作笔记",
      text: "留档",
      resourceId: video.resourceId,
      resourceRevisionId: video.revisionId,
      locator: { kind: "temporal", startMs: 3_000 },
    }));
    ctx.app.store.sqlite.prepare("INSERT INTO removed_works(id, title, media_kind, removed_at) VALUES (?,?,?,?)")
      .run("work-removed-note", "归档动画", "video", "2026-10-08T00:00:00.000Z");
    ctx.app.store.sqlite.prepare("UPDATE resources SET work_id = ? WHERE id = ?").run("work-removed-note", video.resourceId);

    const read = ok<{ sources: Array<Record<string, unknown>> }>(await run(ctx, "notes.get", { objectId: created.objectId }));
    expect(read.sources[0]).toMatchObject({
      workId: "work-removed-note",
      workTitle: "归档动画",
      resourceTitle: "归档动画 · 第 2 集",
      ordinalLabel: "第 2 集",
      mediaKind: "video",
    });
  });
});
