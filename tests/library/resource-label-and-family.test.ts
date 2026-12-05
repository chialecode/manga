import { afterEach, describe, expect, it } from "vitest";
import { formatRecordingDisplayName, formatResourceDisplayName } from "../../packages/app-core/src/domain/resource-label.ts";
import { resolveWorkFamily, workFamilyKey } from "../../packages/app-core/src/domain/virtual-entry.ts";
import { startApp } from "../helpers/app.ts";
import { seedComic, seedVideo } from "../helpers/media-seed.ts";

type App = Awaited<ReturnType<typeof startApp>>;
const apps: App[] = [];
afterEach(() => { while (apps.length) apps.pop()!.app.close(); });

async function boot() {
  const ctx = await startApp();
  apps.push(ctx);
  return ctx;
}

function linkBangumi(ctx: App, workId: string, externalId: string, options: { state?: string; confirmedAt?: string } = {}) {
  ctx.app.store.sqlite.prepare(
    "INSERT INTO work_links(work_id, provider_id, external_id, snapshot_json, confirmed_at, namespace, link_state) VALUES (?,?,?,?,?,?,?)",
  ).run(workId, "bangumi", externalId, "{}", options.confirmedAt ?? "2026-10-01T00:00:00.000Z", "bangumi:subject", options.state ?? "linked");
}

describe("formatResourceDisplayName", () => {
  it("formats work title + ordinal label and ignores raw fansub filenames", () => {
    expect(formatResourceDisplayName({
      resourceTitle: "[SweetSub] Seihantai na Kimi to Boku - 01 [1080p].mkv",
      workTitle: "相反的你和我",
      ordinalLabel: "第 1 集",
    })).toBe("相反的你和我 · 第 1 集");
  });

  it("omits work title when includeWorkTitle is false, when workTitle is absent, or when it duplicates ordinalLabel", () => {
    expect(formatResourceDisplayName({
      resourceTitle: "[SweetSub] Ep 01.mkv",
      workTitle: "相反的你和我",
      ordinalLabel: "第 1 集",
      includeWorkTitle: false,
    })).toBe("第 1 集");
    expect(formatResourceDisplayName({
      resourceTitle: "[SweetSub] Ep 01.mkv",
      workTitle: null,
      ordinalLabel: "第 1 集",
    })).toBe("第 1 集");
    expect(formatResourceDisplayName({
      resourceTitle: "raw.mkv",
      workTitle: "  第 1 集  ",
      ordinalLabel: "第 1 集",
    })).toBe("第 1 集");
  });

  it("falls back verbatim to resourceTitle with zero dangling separator when ordinalLabel is absent", () => {
    expect(formatResourceDisplayName({ resourceTitle: "第二部", workTitle: "第二部", ordinalLabel: null })).toBe("第二部");
    expect(formatResourceDisplayName({ resourceTitle: "某番第1话", workTitle: "某番", ordinalLabel: "   " })).toBe("某番第1话");
    expect(formatResourceDisplayName({ resourceTitle: "", workTitle: "兜底作品", ordinalLabel: null })).toBe("兜底作品");
    expect(formatResourceDisplayName({ resourceTitle: null, workTitle: null, ordinalLabel: null })).toBe("");
  });
});

describe("formatRecordingDisplayName", () => {
  it("joins work title and episode/resource label and deduplicates identical names", () => {
    expect(formatRecordingDisplayName({
      workTitle: "相反的你和我",
      resourceLabel: "第 1 集",
      createdAt: "2026-11-28T16:47:29.328Z",
    })).toBe("相反的你和我 · 第 1 集");
    expect(formatRecordingDisplayName({
      workTitle: "雨夜行人",
      resourceLabel: "  雨夜行人  ",
      createdAt: "2026-11-28T16:47:29.328Z",
    })).toBe("雨夜行人");
    expect(formatRecordingDisplayName({ workTitle: "雨夜行人", resourceLabel: null, createdAt: "2026-11-28T16:47:29.328Z" })).toBe("雨夜行人");
    expect(formatRecordingDisplayName({ workTitle: null, resourceLabel: "第 2 集", createdAt: "2026-11-28T16:47:29.328Z" })).toBe("第 2 集");
  });

  it("falls back to formatted timestamp or plain 录音 when neither work nor resource is present", () => {
    const label = formatRecordingDisplayName({ workTitle: null, resourceLabel: null, createdAt: "2026-11-28T16:47:29.328Z" });
    expect(label).toBe("录音 2026-11-28 16:47");
    expect(label).not.toContain("T");
    expect(formatRecordingDisplayName({ workTitle: "   ", resourceLabel: "", createdAt: "" })).toBe("录音");
    expect(formatRecordingDisplayName({ workTitle: null, resourceLabel: null, createdAt: null })).toBe("录音");
  });
});

describe("resolveWorkFamily and workFamilyKey", () => {
  it("returns [workId] and work:<id> for unlinked or unknown works", async () => {
    const ctx = await boot();
    const video = seedVideo(ctx.app, { title: "未关联番剧" });
    expect(resolveWorkFamily(ctx.app.store, video.workId)).toEqual([video.workId]);
    expect(workFamilyKey(ctx.app.store, video.workId)).toBe(`work:${video.workId}`);
    expect(resolveWorkFamily(ctx.app.store, "work-missing")).toEqual(["work-missing"]);
    expect(workFamilyKey(ctx.app.store, "work-missing")).toBe("work:work-missing");
  });

  it("groups Bangumi sibling works of the same media kind including empty legacy works, while excluding other kinds and unlinked/superseded links", async () => {
    const ctx = await boot();
    const active = seedVideo(ctx.app, { title: "相反的你和我 [B站版本]" });
    const sibling = seedVideo(ctx.app, { title: "相反的你和我 [SweetSub]" });
    const comicSameId = seedComic(ctx.app, { title: "相反的你和我（漫画）", pageCount: 2 });
    const unlinkedSibling = seedVideo(ctx.app, { title: "已取消关联版本" });
    const supersededSibling = seedVideo(ctx.app, { title: "改绑到别条目的版本" });

    // An empty legacy work with zero resources that still anchors historical notes/project links.
    const legacyId = "work-legacy-empty";
    ctx.app.store.sqlite.prepare(
      "INSERT INTO works(id, title, media_kind, shelf_state, created_at, updated_at) VALUES (?,?,?,?,?,?)",
    ).run(legacyId, "相反的你和我 [旧字幕组]", "video", "reading", "2026-09-01T00:00:00.000Z", "2026-09-01T00:00:00.000Z");

    linkBangumi(ctx, active.workId, "540123", { confirmedAt: "2026-10-02T00:00:00.000Z" });
    linkBangumi(ctx, sibling.workId, "540123", { confirmedAt: "2026-10-03T00:00:00.000Z" });
    linkBangumi(ctx, legacyId, "540123", { confirmedAt: "2026-09-15T00:00:00.000Z" });
    linkBangumi(ctx, comicSameId.workId, "540123", { confirmedAt: "2026-10-01T00:00:00.000Z" });
    linkBangumi(ctx, unlinkedSibling.workId, "540123", { state: "unlinked", confirmedAt: "2026-10-04T00:00:00.000Z" });
    // Superseded link: first linked to 540123, later re-linked to 999999.
    linkBangumi(ctx, supersededSibling.workId, "540123", { confirmedAt: "2026-10-01T00:00:00.000Z" });
    linkBangumi(ctx, supersededSibling.workId, "999999", { confirmedAt: "2026-10-05T00:00:00.000Z" });

    const expected = new Set([active.workId, sibling.workId, legacyId]);
    expect(new Set(resolveWorkFamily(ctx.app.store, active.workId))).toEqual(expected);
    expect(new Set(resolveWorkFamily(ctx.app.store, sibling.workId))).toEqual(expected);
    expect(new Set(resolveWorkFamily(ctx.app.store, legacyId))).toEqual(expected);

    expect(workFamilyKey(ctx.app.store, active.workId)).toBe("bgm:video:540123");
    expect(workFamilyKey(ctx.app.store, sibling.workId)).toBe("bgm:video:540123");
    expect(workFamilyKey(ctx.app.store, legacyId)).toBe("bgm:video:540123");

    // Different media kind keeps its own family key and does not mix with video works.
    expect(resolveWorkFamily(ctx.app.store, comicSameId.workId)).toEqual([comicSameId.workId]);
    expect(workFamilyKey(ctx.app.store, comicSameId.workId)).toBe("bgm:comic:540123");
    expect(resolveWorkFamily(ctx.app.store, unlinkedSibling.workId)).toEqual([unlinkedSibling.workId]);
    expect(resolveWorkFamily(ctx.app.store, supersededSibling.workId)).toEqual([supersededSibling.workId]);
  });
});
