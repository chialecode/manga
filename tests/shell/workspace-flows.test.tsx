/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import { BUILTIN_QUICK_TASKS, type QuickTask } from "@manga/contracts";
import { DEFAULT_SHELL_PREFERENCE } from "@manga/contracts/reading";
import { App } from "../../apps/desktop/src/renderer/App.tsx";
import { EdgeHandle } from "../../apps/desktop/src/renderer/components/capture/edge-handle.tsx";
import { QuickNoteModal } from "../../apps/desktop/src/renderer/components/capture/quick-note-modal.tsx";
import { MessageList, type BubbleActions } from "../../apps/desktop/src/renderer/components/chat/messages.tsx";
import { resetCovers } from "../../apps/desktop/src/renderer/lib/covers.ts";
import { quoteTags } from "../../apps/desktop/src/renderer/lib/quote-tags.ts";
import { readerContext } from "../../apps/desktop/src/renderer/lib/reader-context.ts";
import { shelfMemory } from "../../apps/desktop/src/renderer/lib/shelf-memory.ts";
import { DebugPanel, DEFAULT_DEBUG_VIEW, type DebugView } from "../../apps/desktop/src/renderer/pages/debug-panel.tsx";
import { novelDebugOf, type NovelDebug } from "../../apps/desktop/src/renderer/lib/reader-context.ts";
import { MatchDialog } from "../../apps/desktop/src/renderer/pages/work-match.tsx";
import { draftProblem } from "../../apps/desktop/src/renderer/pages/settings/quick-tasks-page.tsx";
import { WorkHome } from "../../apps/desktop/src/renderer/pages/work-home.tsx";
import type { StreamNote } from "../../apps/desktop/src/renderer/hooks/use-session-stream.ts";
import { resetVideoSupport } from "../../apps/desktop/src/renderer/readers/video-support.ts";
import { installMatchMedia, installMediaElement, installPointerEvent, removeMatchMedia } from "../helpers/dom.ts";
import { contextHandlers } from "../helpers/app-host.ts";
import { closeFocusedTab, focusedTitle, openDockKind, openShelf, openWorkPage, tabTitles } from "../helpers/workspace-ui.ts";

Element.prototype.scrollIntoView = () => {};

/**
 * The pages that the other flow tests do not reach (A-47…A-52): the work's profile with its blanks, the match dialog's
 * reference and preview, the four kinds of note in the message list and the jump from each, the capsule, the debug panel, the
 * settings pages and what the records list asks for.
 */
const i18n = createTranslator("zh-CN");
const t = i18n.t;

type Handler = (input: Record<string, unknown>) => unknown;
type Call = { commandId: string; input: Record<string, unknown> };

function installHost(handlers: Record<string, Handler> = {}) {
  const calls: Call[] = [];
  const base: Record<string, Handler> = {
    ...contextHandlers({ facets: ["agent", "library", "settings", "comic", "video", "notes", "metadata"] }).handlers,
    "inventory.overview": () => ({ items: [], totals: {} }),
    "settings.get": () => ({ needsSetup: false, recoveryJobs: [], aiRuntime: "native", connections: [{ purpose: "text" }] }),
    "notes.list": () => [],
    "covers.list": () => ({ workId: "wc", state: "auto", coverId: null, covers: [] }),
    "quickTasks.list": () => ({ tasks: [] }),
    "session.open": (input) => ({ id: `ses_${String(input.kind)}_${String(input.targetId)}`, kind: input.kind, targetId: input.targetId }),
    "session.stream": () => ({ items: [], hasMore: false, session: { id: "ses", kind: "shared", targetId: null, workId: null, resourceId: null } }),
    "works.list": () => ({ items: [], total: 1, nextCursor: null }),
    ...handlers,
  };
  (window as unknown as { manga: unknown }).manga = {
    async state() { return { layout: { channel: "test", pointerPath: "pointer.json", partitions: { data: "d" }, writable: true, recovery: "none" }, writable: true, vaultAvailable: true }; },
    async command(payload: { commandId: string; input?: Record<string, unknown> }) {
      const input = payload.input ?? {};
      calls.push({ commandId: payload.commandId, input });
      const handler = base[payload.commandId];
      if (!handler) return { status: "ok", value: {} };
      try { return { status: "ok", value: handler(input) }; } catch (error) {
        const failure = error as { code?: string; message?: string; details?: unknown };
        return { status: "error", error: { code: failure.code ?? "INTERNAL", message: failure.message ?? "failed", ...(failure.details ? { details: failure.details } : {}) } };
      }
    },
    onNotice: () => () => undefined,
    async chooseDirectory() { return null; }, async chooseAudio() { return null; }, async stashSecret() { return null; },
    async reveal() { return { status: "ok", value: {} }; },
  };
  return { calls, of: (id: string) => calls.filter((call) => call.commandId === id) };
}

const fail = (code: string, message: string, details?: unknown) => Object.assign(new Error(message), { code, details });

beforeEach(() => {
  window.innerWidth = 1600;
  installMatchMedia({ reducedMotion: true });
  installPointerEvent();
  resetCovers();
  shelfMemory.reset();
  quoteTags.reset();
  readerContext.reset();
  try { window.localStorage.clear(); } catch { /* none */ }
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); removeMatchMedia(); quoteTags.reset(); readerContext.reset(); });

// ---- the work's profile -----------------------------------------------------------------------------------

type Field = { value: string | string[] | null; source: string | null; policy: string; candidates: unknown[] };
const field = (value: Field["value"], source: Field["source"] = null, policy = "none"): Field => ({ value, source, policy, candidates: [] });

describe("the work's profile: blanks can be filled, locked and put back (A-51)", () => {
  function profileHost() {
    let override = { fields: {} as Record<string, unknown>, locked: [] as string[], cleared: [] as string[] };
    const detail = () => {
      const fields: Record<string, Field> = {
        title: field("合成作品", "filename"),
        author: field(null),
        studio: field(null),
        releaseDate: field("2025-04-01", "online", "provider"),
        tags: field(["校园"], "online", "provider"),
      };
      for (const [key, value] of Object.entries(override.fields)) fields[key] = field(value as Field["value"], "user", override.locked.includes(key) ? "locked" : "user");
      for (const key of override.locked) if (!(key in override.fields) && fields[key]) fields[key] = { ...fields[key]!, policy: "locked" };
      return {
        id: "wc", title: "合成作品", author: null, mediaKind: "comic", shelf: "reading", coverId: null, lastResource: null, progress: 0, finishedCount: 0, resourceCount: 0, linked: false,
        createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null, originalTitle: "[RawGroup] 合成作品", fields, override, links: [], snapshots: [], coverState: "auto", coverCount: 0, resources: [],
      };
    };
    const host = installHost({
      "works.get": detail,
      "works.setOverride": (input) => { override = { fields: input.fields as Record<string, unknown>, locked: input.locked as string[], cleared: input.cleared as string[] }; return {}; },
    });
    return { host, override: () => override };
  }
  const mount = () => render(<WorkHome t={t} workId="wc" facets={new Set(["library", "comic"])} formatDate={i18n.formatDate} onBack={() => undefined} onOpenResource={() => undefined} onOpenNote={() => undefined} onOpenWork={() => undefined} onChanged={() => undefined} onError={() => undefined} onNotice={() => undefined} />);

  it("shows only what there is while reading, and every field while editing", async () => {
    profileHost();
    mount();
    await waitFor(() => expect(screen.getByTestId("detail-fields")).toBeTruthy());
    // Reading mode infobox shows supplementary facts without repeating hero title/tags or per-row provenance spam.
    expect(screen.getByTestId("detail-fields").getAttribute("data-editing")).toBe("false");
    expect(screen.getByTestId("detail-title").textContent).toBe("合成作品");
    expect(screen.getByTestId("work-tags").textContent).toContain("校园");
    expect(screen.queryByTestId("detail-subtitle")).toBeNull();
    expect(screen.getByTestId("field-releaseDate").textContent).toContain("2025-04-01");
    expect(screen.queryByTestId("field-source-releaseDate")).toBeNull();
    expect(screen.queryByTestId("field-title")).toBeNull();
    expect(screen.queryByTestId("field-tags")).toBeNull();
    expect(screen.queryByTestId("field-author")).toBeNull();
    expect(screen.queryByTestId("field-studio")).toBeNull();
    fireEvent.click(screen.getByTestId("detail-edit"));
    expect(screen.getByTestId("detail-fields").getAttribute("data-editing")).toBe("true");
    expect(screen.getByTestId("field-title")).toBeTruthy();
    expect(screen.getByTestId("field-tags")).toBeTruthy();
    expect(screen.getByTestId("field-source-title")).toBeTruthy();
    expect(screen.getByTestId("field-author").textContent).toContain("（空）");
    expect(screen.getByTestId("field-edit-author").textContent).toBe("填写");
    expect(screen.getByTestId("field-edit-title").textContent).toBe("编辑");
    // The count fields come from the source and are not typed by hand.
    expect(screen.queryByTestId("field-edit-episodeCount")).toBeNull();
    fireEvent.click(screen.getByTestId("detail-edit"));
    expect(screen.queryByTestId("field-author")).toBeNull();
  });

  it("fills an empty field, shows it as the user's own, locks it, and puts it back to automatic", async () => {
    const { host, override } = profileHost();
    mount();
    await waitFor(() => expect(screen.getByTestId("detail-edit")).toBeTruthy());
    fireEvent.click(screen.getByTestId("detail-edit"));
    fireEvent.click(screen.getByTestId("field-edit-author"));
    fireEvent.change(screen.getByTestId("field-input-author"), { target: { value: "  合成作者 " } });
    fireEvent.click(screen.getByTestId("field-save-author"));
    await waitFor(() => expect(host.of("works.setOverride")).toHaveLength(1));
    expect(host.of("works.setOverride")[0]!.input).toEqual({ workId: "wc", fields: { author: "合成作者" }, locked: [], cleared: [] });
    await waitFor(() => expect(screen.getByTestId("field-source-author").textContent).toBe("你自己填写"));
    expect(screen.getByTestId("field-author").textContent).toContain("合成作者");

    fireEvent.click(screen.getByTestId("field-lock-author"));
    await waitFor(() => expect(override().locked).toEqual(["author"]));
    expect(host.of("works.setOverride")[1]!.input).toEqual({ workId: "wc", fields: { author: "合成作者" }, locked: ["author"], cleared: [] });
    await waitFor(() => expect(screen.getByTestId("field-source-author").textContent).toBe("你自己填写 · 已锁定"));
    expect(screen.getByTestId("field-lock-author").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByTestId("field-reset-author"));
    await waitFor(() => expect(override()).toEqual({ fields: {}, locked: [], cleared: [] }));
    await waitFor(() => expect(screen.getByTestId("field-author").textContent).toContain("（空）"));
    expect(screen.queryByTestId("field-reset-author")).toBeNull();
  });

  it("keeps a locked blank visible after editing is over, and writes tags as a list", async () => {
    const { host } = profileHost();
    mount();
    await waitFor(() => expect(screen.getByTestId("detail-edit")).toBeTruthy());
    fireEvent.click(screen.getByTestId("detail-edit"));
    fireEvent.click(screen.getByTestId("field-lock-studio"));
    await waitFor(() => expect(host.of("works.setOverride")).toHaveLength(1));
    fireEvent.click(screen.getByTestId("detail-edit"));
    // A locked blank stays shown with a lock indicator, without verbose provenance clutter.
    await waitFor(() => expect(screen.getByTestId("field-studio")).toBeTruthy());
    expect(screen.getByTestId("field-locked-studio")).toBeTruthy();
    expect(screen.queryByTestId("field-source-studio")).toBeNull();
    fireEvent.click(screen.getByTestId("infobox-edit"));
    fireEvent.click(screen.getByTestId("field-edit-tags"));
    fireEvent.change(screen.getByTestId("field-input-tags"), { target: { value: "冒险，校园、 日常" } });
    fireEvent.click(screen.getByTestId("field-save-tags"));
    await waitFor(() => expect(host.of("works.setOverride")).toHaveLength(2));
    expect(host.of("works.setOverride")[1]!.input).toMatchObject({ fields: { tags: ["冒险", "校园", "日常"] }, locked: ["studio"] });
  });
});

describe("work home unified Bangumi layout", () => {
  const makeEpisode = (ep: number, title: string, airdate: string) => ({ ep, sort: ep, type: 0, title, airdate });
  const makeResource = (n: number, extra: Record<string, unknown> = {}) => ({
    id: `res_${n}`,
    title: `EP${String(n).padStart(2, "0")}`,
    kind: "video",
    ordinalLabel: `第 ${n} 话`,
    ordinalNumber: n,
    ordinalType: "episode",
    revisionId: `rev_${n}`,
    available: true,
    outside: false,
    unit: "ms",
    total: 1_440_000,
    progress: { percent: 0, completion: "new", locator: null, lastInteractionAt: null, contextId: null, contextName: null },
    ...extra,
  });

  const bangumiDetail = (patch: Record<string, unknown> = {}) => ({
    id: "wv_bgm",
    title: "葬送的芙莉莲",
    author: "山田钟人",
    mediaKind: "video",
    shelf: "reading",
    coverId: null,
    lastResource: { id: "res_1", title: "EP01", ordinalLabel: "第 1 话", revisionId: "rev_1" },
    progress: 0.5,
    finishedCount: 1,
    resourceCount: 10,
    versionCount: 1,
    outsideCount: 0,
    missingCount: 0,
    linked: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    lastOpenedAt: null,
    originalTitle: "[SweetSub][Sousou no Frieren][01-28][WebRip 1080p]",
    fields: {
      title: field("葬送的芙莉莲", "online", "provider"),
      titleOriginal: field("葬送のフリーレン", "online", "provider"),
      author: field("山田钟人", "online", "provider"),
      studio: field("MADHOUSE", "online", "provider"),
      summary: field("勇者辛美尔一行人打倒魔王后迎来了和平的时代。".repeat(16), "online", "provider"),
      releaseDate: field("2023-09-29", "online", "provider"),
      platform: field("TV", "online", "provider"),
      episodeCount: { value: 28, source: "online", policy: "provider", candidates: [] },
      tags: field(["奇幻", "治愈", "冒险"], "online", "provider"),
    },
    override: { fields: {}, locked: [], cleared: [] },
    links: [{ providerId: "bangumi", externalId: "400602", namespace: "bangumi:subject", subjectType: 2, linkState: "linked", matchBasis: "manual", confirmedAt: "2026-10-01T00:00:00.000Z" }],
    snapshots: [],
    coverState: "auto",
    coverCount: 1,
    linkedSource: {
      providerId: "bangumi",
      externalId: "400602",
      namespace: "bangumi:subject",
      fetchedAt: "2026-10-01T00:00:00.000Z",
      detached: false,
      sourceUrl: "https://bgm.tv/subject/400602",
      rating: { score: 8.8, total: 15230, rank: 12, scale: "bangumi-10" },
      episodeCount: 28,
      relatedCount: 10,
      aliases: ["Frieren: Beyond Journey's End", "フリーレン"],
      episodes: Array.from({ length: 10 }, (_, idx) => makeEpisode(idx + 1, `第${idx + 1}集标题`, `2023-10-${String(idx + 1).padStart(2, "0")}`)),
    },
    resources: [
      makeResource(1, { progress: { percent: 1, completion: "completed", locator: null, lastInteractionAt: null, contextId: null, contextName: null } }),
      makeResource(2, { progress: { percent: 0.45, completion: "in_progress", locator: null, lastInteractionAt: null, contextId: null, contextName: null } }),
      makeResource(3, { available: false }),
      ...Array.from({ length: 7 }, (_, idx) => makeResource(idx + 4)),
    ],
    ...patch,
  });

  it("renders episodes first on the right, moves Bangumi infobox facts and merged staff to the left sidebar, and keeps two tabs only", async () => {
    const openedResources: string[] = [];
    const openedExternal: string[] = [];
    const host = installHost({
      "works.get": () => bangumiDetail({
        linkedSource: {
          providerId: "bangumi",
          externalId: "400602",
          namespace: "bangumi:subject",
          fetchedAt: "2026-10-01T00:00:00.000Z",
          detached: false,
          sourceUrl: "https://bgm.tv/subject/400602",
          rating: { score: 8.8, total: 15230, rank: 12, scale: "bangumi-10" },
          episodeCount: 28,
          relatedCount: 10,
          aliases: ["Frieren: Beyond Journey's End", "フリーレン"],
          episodes: Array.from({ length: 10 }, (_, idx) => makeEpisode(idx + 1, `第${idx + 1}集标题`, `2023-10-${String(idx + 1).padStart(2, "0")}`)),
          infobox: [
            { key: "话数", value: "28" },
            { key: "放送开始", value: "2023年9月29日" },
            { key: "放送星期", value: "星期五" },
            { key: "官方网站", value: `官网：https://frieren-anime.jp/、X：https://x.com/Anime_Frieren、凭证：${["https://", "demo:pw", "@evil.example/"].join("")}` },
            { key: "播放电视台", value: "javascript:alert(1)" },
            { key: "原作", value: "山田钟人" },
            { key: "导演", value: "斋藤圭一郎" },
            { key: "系列构成", value: "铃木智寻" },
            { key: "脚本", value: "铃木智寻" },
            { key: "分镜", value: "斋藤圭一郎、小岛庆祐" },
            { key: "演出", value: "北川朋哉" },
            { key: "人物设定", value: "长泽礼子" },
            { key: "道具设计", value: "簑岛绫香" },
            { key: "色彩设计", value: "大野春惠" },
            { key: "美术监督", value: "高木佐和子" },
            { key: "摄影监督", value: "伏原茜" },
            { key: "剪辑", value: "木村佳史子" },
            { key: "动画制作", value: "MADHOUSE" },
          ],
        },
      }),
      "metadata.characters": () => ({
        source: { providerId: "bangumi", fetchedAt: "2026-10-01T00:00:00.000Z" },
        characters: Array.from({ length: 10 }, (_, idx) => ({
          id: `c${idx + 1}`,
          name: `角色 ${idx + 1}`,
          relation: idx < 2 ? "主角" : "配角",
          summary: "",
          avatar: null,
          actors: [{ id: `a${idx + 1}`, name: `声优 ${idx + 1}` }],
        })),
        persons: [
          // Synonym roles already covered by infobox ("监督" -> "导演", "角色设计" -> "人物设定") must NOT duplicate.
          { id: "p_dup_dir", name: "重复监督", relation: "监督", career: ["director"], episodes: "1-28", avatar: null },
          { id: "p_dup_cd", name: "重复人设", relation: "角色设计", career: ["artist"], episodes: "", avatar: null },
          // Uncovered role ("音响监督") is appended with Bangumi `(episodes)` grouping.
          { id: "p_snd1", name: "秦昌二", relation: "音响监督", career: ["artist"], episodes: "1-12", avatar: null },
          { id: "p_snd2", name: "音效助理", relation: "音响监督", career: ["artist"], episodes: "13-28", avatar: null },
        ],
        avatarLimit: 8,
      }),
      "metadata.related": () => ({
        workId: "wv_bgm",
        source: { providerId: "bangumi", fetchedAt: "2026-10-01T00:00:00.000Z", detached: false },
        relations: Array.from({ length: 10 }, (_, idx) => ({
          relation: "续集",
          externalId: `rel_${idx + 1}`,
          title: `关联条目 ${idx + 1}`,
          subjectType: 2,
          providerId: "bangumi",
          inLibraryWorkId: idx === 0 ? "w_seq" : null,
          sourceUrl: `https://bgm.tv/subject/${5000 + idx}`,
        })),
        similar: [],
      }),
      "workFolders.forWork": () => ({ groups: [] }),
    });
    (window as unknown as { manga: { openExternal?: (url: string) => void } }).manga.openExternal = (url: string) => openedExternal.push(url);

    render(
      <WorkHome
        t={t}
        workId="wv_bgm"
        facets={new Set(["library", "video", "metadata", "voice"])}
        formatDate={i18n.formatDate}
        onBack={() => undefined}
        onOpenResource={(id) => openedResources.push(id)}
        onOpenNote={() => undefined}
        onOpenWork={() => undefined}
        onChanged={() => undefined}
        onError={() => undefined}
        onNotice={() => undefined}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("work-bangumi-layout")).toBeTruthy());

    // 1. Two tabs only, separating 作品资料 and 我的记录.
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((node) => node.textContent)).toEqual(["作品资料", "我的记录"]);
    expect(screen.queryByTestId("detail-tab-resources")).toBeNull();
    expect(screen.queryByTestId("detail-tab-characters")).toBeNull();
    expect(screen.queryByTestId("detail-tab-staff")).toBeNull();
    expect(screen.queryByTestId("detail-tab-related")).toBeNull();

    // 2. Hero header: true titleOriginal subtitle (NEVER raw release folder name), rating badge card with score/rank/votes.
    expect(screen.getByTestId("detail-subtitle").textContent).toBe("葬送のフリーレン");
    expect(screen.getByTestId("page-work").textContent).not.toContain("[SweetSub]");
    expect(screen.getByTestId("work-rating-score").textContent).toBe("8.8");
    expect(screen.getByTestId("work-rating-rank").textContent).toContain("#12");
    expect(screen.getByTestId("work-rating-votes").textContent).toContain("15230");

    // 3. Right column DOM order: detail-resources FIRST at very top -> work-summary -> detail-characters -> detail-related, NO Staff on the right.
    const resourcesSection = screen.getByTestId("detail-resources");
    const summarySection = screen.getByTestId("work-summary");
    const charactersSection = screen.getByTestId("detail-characters");
    const relatedSection = screen.getByTestId("detail-related");
    expect(resourcesSection.compareDocumentPosition(summarySection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(summarySection.compareDocumentPosition(charactersSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(charactersSection.compareDocumentPosition(relatedSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 4. Left sidebar infobox: core fields + supplementary non-staff Bangumi facts (safe URL link only) + single source footer.
    const infobox = screen.getByTestId("detail-fields");
    expect(within(infobox).getByTestId("field-aliases").textContent).toContain("Frieren: Beyond Journey's End");
    expect(within(infobox).getByTestId("field-studio").textContent).toContain("MADHOUSE");
    expect(within(infobox).queryByTestId("field-title")).toBeNull();
    expect(within(infobox).queryByTestId("field-tags")).toBeNull();
    expect(within(infobox).queryByTestId("field-summary")).toBeNull();
    expect(within(infobox).queryByTestId("field-titleOriginal")).toBeNull();
    expect(within(infobox).queryByTestId("field-source-studio")).toBeNull();
    // Supplementary facts kept ("放送星期", "官方网站", "播放电视台"), core duplicates ("话数", "放送开始") omitted.
    expect(within(infobox).getByTestId("infobox-extra-0").textContent).toContain("放送星期");
    expect(within(infobox).getByTestId("infobox-extra-0").textContent).toContain("星期五");
    expect(infobox.textContent).not.toContain("放送开始");
    // Labeled & multi-URL safe https links render as clickable buttons; credentialed & javascript: URLs stay plain text.
    fireEvent.click(within(infobox).getByTestId("infobox-url-1"));
    fireEvent.click(within(infobox).getByTestId("infobox-url-1-1"));
    expect(within(infobox).queryByTestId("infobox-url-1-2")).toBeNull();
    expect(within(infobox).getByTestId("infobox-extra-1").textContent).toContain("evil.example");
    expect(openedExternal).toEqual(["https://frieren-anime.jp/", "https://x.com/Anime_Frieren"]);
    expect(within(infobox).queryByTestId("infobox-url-2")).toBeNull();
    expect(within(infobox).getByTestId("infobox-extra-2").textContent).toContain("javascript:alert(1)");
    expect(within(infobox).getByTestId("detail-source-line").textContent).toContain("Bangumi");
    fireEvent.click(within(infobox).getByTestId("detail-open-page"));
    expect(openedExternal).toEqual(["https://frieren-anime.jp/", "https://x.com/Anime_Frieren", "https://bgm.tv/subject/400602"]);

    // 5. Left sidebar Staff block (NOT duplicated on the right): merged infobox + grouped persons, synonym-deduplicated, folds at 10 rows.
    await waitFor(() => expect(screen.getByTestId("credit-characters")).toBeTruthy());
    expect(screen.getAllByTestId("detail-staff")).toHaveLength(1);
    const staffSection = within(infobox).getByTestId("detail-staff");
    const staffList = within(staffSection).getByTestId("credit-persons");
    // 11 infobox staff roles minus "原作" (matches author) and "动画制作" (matches studio) = 11 kept infobox rows? Let's verify exact count:
    // Infobox staff: 导演, 系列构成, 脚本, 分镜, 演出, 人物设定, 道具设计, 色彩设计, 美术监督, 摄影监督, 剪辑 (11) + uncovered person role 音响监督 (1) = 12 total -> folds at 10.
    expect(within(staffList).getAllByRole("listitem")).toHaveLength(10);
    expect(staffList.textContent).toContain("导演：");
    expect(staffList.textContent).toContain("斋藤圭一郎");
    expect(staffList.textContent).not.toContain("重复监督");
    expect(staffList.textContent).not.toContain("重复人设");
    expect(staffList.textContent).not.toContain("原作：");
    expect(staffList.textContent).not.toContain("动画制作：");
    expect(staffList.textContent).not.toContain("音响监督");
    const staffToggle = within(staffSection).getByTestId("staff-toggle");
    expect(staffToggle.textContent).toContain("更多制作人员（共 12 项）");
    expect(staffToggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(staffToggle);
    expect(staffToggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(staffList).getAllByRole("listitem")).toHaveLength(12);
    expect(staffList.textContent).toContain("音响监督：");
    expect(staffList.textContent).toContain("秦昌二(1-12)、音效助理(13-28)");

    // 6. Synopsis block with collapse/expand.
    const sumToggle = screen.getByTestId("summary-toggle");
    expect(sumToggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(sumToggle);
    expect(sumToggle.getAttribute("aria-expanded")).toBe("true");

    // 7. Bangumi episode cell grid + resource list with Bangumi episode titles and fold/expand (> 8).
    expect(screen.getByTestId("work-episode-grid")).toBeTruthy();
    expect(screen.getByTestId("episode-cell-res_1").getAttribute("data-state")).toBe("completed");
    expect(screen.getByTestId("episode-cell-res_1").getAttribute("title")).toContain("第1集标题");
    expect(screen.getByTestId("episode-cell-res_1").getAttribute("title")).toContain("2023-10-01");
    expect(screen.getByTestId("episode-cell-res_2").getAttribute("data-state")).toBe("in-progress");
    expect(screen.getByTestId("episode-cell-res_3").getAttribute("data-state")).toBe("unavailable");
    expect(screen.getByTestId("episode-cell-res_4").getAttribute("data-state")).toBe("unwatched");
    fireEvent.click(screen.getByTestId("episode-cell-res_2"));
    expect(openedResources).toEqual(["res_2"]);
    expect(screen.getByTestId("detail-resource-ep-res_1").textContent).toContain("第1集标题");
    expect(screen.queryByTestId("detail-resource-res_9")).toBeNull();
    fireEvent.click(screen.getByTestId("resources-toggle"));
    expect(screen.getByTestId("detail-resource-res_9")).toBeTruthy();

    // 8. Eager characters with fold/expand (> 8) and avatar limit note (10 > 8).
    expect(host.of("metadata.characters")).toHaveLength(1);
    expect(screen.getByTestId("character-c1").textContent).toContain("声优 1");
    expect(screen.queryByTestId("character-c9")).toBeNull();
    fireEvent.click(screen.getByTestId("characters-toggle"));
    expect(screen.getByTestId("character-c9")).toBeTruthy();
    expect(screen.getByTestId("credits-limit").textContent).toContain("8");

    // 9. Related works with fold/expand (> 8) and no repeated per-row provider name matching the section source.
    await waitFor(() => expect(screen.getByTestId("related-relations")).toBeTruthy());
    expect(screen.getByTestId("related-relations").querySelectorAll("li")).toHaveLength(8);
    expect(screen.getByTestId("related-relations").textContent).not.toContain("Bangumi");
    expect(screen.getByTestId("detail-related").textContent).toContain("Bangumi");
    fireEvent.click(screen.getByTestId("related-toggle"));
    expect(screen.getByTestId("related-relations").querySelectorAll("li")).toHaveLength(10);

    // 10. Keyboard switch to 我的记录 tab separates personal notes/recordings/work folder.
    fireEvent.keyDown(screen.getByTestId("detail-tab-overview"), { key: "ArrowRight" });
    await waitFor(() => expect(screen.getByTestId("detail-notes")).toBeTruthy());
    expect(screen.queryByTestId("work-bangumi-layout")).toBeNull();
    expect(screen.getByTestId("work-folder")).toBeTruthy();
  });

  it("renders grouped credits.persons with episode annotations in the left sidebar for legacy linked works without infobox", async () => {
    installHost({
      "works.get": () => bangumiDetail(),
      "metadata.characters": () => ({
        source: { providerId: "bangumi", fetchedAt: "2026-10-01T00:00:00.000Z" },
        characters: [],
        persons: [
          { id: "p1", name: "龍輪直征", relation: "分镜", career: ["director"], episodes: "1-2", avatar: null },
          { id: "p2", name: "高橋丈夫", relation: "分镜", career: ["director"], episodes: "3,5-6", avatar: null },
          { id: "p3", name: "鈴木智尋", relation: "系列构成", career: ["writer"], episodes: "", avatar: null },
        ],
        avatarLimit: 20,
      }),
      "metadata.related": () => ({ workId: "wv_bgm", source: null, relations: [], similar: [] }),
    });

    render(
      <WorkHome
        t={t}
        workId="wv_bgm"
        facets={new Set(["library", "video", "metadata"])}
        formatDate={i18n.formatDate}
        onBack={() => undefined}
        onOpenResource={() => undefined}
        onOpenNote={() => undefined}
        onOpenWork={() => undefined}
        onChanged={() => undefined}
        onError={() => undefined}
        onNotice={() => undefined}
      />,
    );

    const infobox = await waitFor(() => screen.getByTestId("detail-fields"));
    const staffList = await waitFor(() => within(infobox).getByTestId("credit-persons"));
    const rows = within(staffList).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toBe("分镜：龍輪直征(1-2)、高橋丈夫(3,5-6)");
    expect(rows[1]!.textContent).toBe("系列构成：鈴木智尋");
  });

  it("routes basic-fact relations from credits.persons to basic info without duplicating studio or staff on manga works", async () => {
    installHost({
      "works.get": () => bangumiDetail({
        id: "wm_bgm",
        title: "合成漫画",
        mediaKind: "comic",
        fields: {
          title: field("合成漫画", "online", "provider"),
          author: field("原作甲", "online", "provider"),
          studio: field("集英社", "online", "provider"),
          platform: field("漫画", "online", "provider"),
        },
        linkedSource: {
          providerId: "bangumi",
          externalId: "500100",
          namespace: "bangumi:subject",
          fetchedAt: "2026-10-01T00:00:00.000Z",
          detached: false,
          sourceUrl: "https://bgm.tv/subject/500100",
          rating: null,
          episodeCount: 0,
          relatedCount: 0,
          aliases: [],
          episodes: [],
          infobox: [
            { key: "出版社", value: "集英社" },
            { key: "连载杂志", value: "周刊少年Jump" },
            { key: "制作", value: "制作甲" },
            { key: "製作", value: "制作乙" },
          ],
        },
        resources: [makeResource(1, { kind: "comic", ordinalLabel: "第 1 卷" })],
      }),
      "metadata.characters": () => ({
        source: { providerId: "bangumi", fetchedAt: "2026-10-01T00:00:00.000Z" },
        characters: [],
        persons: [
          { id: "p_pub", name: "集英社", relation: "出版社", career: ["publisher"], episodes: "", avatar: null },
          { id: "p_mag", name: "周刊少年Jump", relation: "连载杂志", career: ["magazine"], episodes: "", avatar: null },
          { id: "p_tv", name: "在线平台A", relation: "连载网站", career: [], episodes: "", avatar: null },
          { id: "p_art", name: "作画乙", relation: "作画", career: ["mangaka"], episodes: "", avatar: null },
        ],
        avatarLimit: 20,
      }),
      "metadata.related": () => ({ workId: "wm_bgm", source: null, relations: [], similar: [] }),
    });

    render(
      <WorkHome
        t={t}
        workId="wm_bgm"
        facets={new Set(["library", "comic", "metadata"])}
        formatDate={i18n.formatDate}
        onBack={() => undefined}
        onOpenResource={() => undefined}
        onOpenNote={() => undefined}
        onOpenWork={() => undefined}
        onChanged={() => undefined}
        onError={() => undefined}
        onNotice={() => undefined}
      />,
    );

    const infobox = await waitFor(() => screen.getByTestId("detail-fields"));
    const staffList = await waitFor(() => within(infobox).getByTestId("credit-persons"));
    // Basic facts: `连载杂志` (from infobox, not duplicated by persons) + `连载网站` (routed from persons); `出版社` deduplicated vs `studio`.
    expect(within(infobox).getByTestId("field-studio").textContent).toContain("集英社");
    expect(within(infobox).getByTestId("infobox-extra-0").textContent).toContain("连载杂志");
    expect(within(infobox).getByTestId("infobox-extra-1").textContent).toContain("连载网站");
    expect(within(infobox).getByTestId("infobox-extra-1").textContent).toContain("在线平台A");
    // Staff: synonym infobox rows `制作` + `製作` merged cleanly; basic-fact persons (`出版社`, `连载杂志`, `连载网站`) never leak into staff.
    const rows = within(staffList).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual(["制作：制作甲、制作乙", "作画：作画乙"]);
  });

  it("shows a quiet infobox hint and hides empty credits sections for an unlinked work", async () => {
    const host = installHost({
      "works.get": () => bangumiDetail({
        linked: false,
        linkedSource: null,
        fields: { title: field("未关联作品", "filename") },
        originalTitle: "[Raw] 未关联作品",
        resources: [makeResource(1)],
      }),
      "metadata.related": () => ({ workId: "wv_bgm", source: null, relations: [], similar: [] }),
    });
    render(
      <WorkHome
        t={t}
        workId="wv_bgm"
        facets={new Set(["library", "video", "metadata"])}
        formatDate={i18n.formatDate}
        onBack={() => undefined}
        onOpenResource={() => undefined}
        onOpenNote={() => undefined}
        onOpenWork={() => undefined}
        onChanged={() => undefined}
        onError={() => undefined}
        onNotice={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("infobox-empty")).toBeTruthy());
    expect(screen.queryByTestId("work-rating")).toBeNull();
    expect(screen.queryByTestId("work-summary")).toBeNull();
    expect(screen.queryByTestId("detail-characters")).toBeNull();
    expect(screen.queryByTestId("detail-staff")).toBeNull();
    expect(screen.queryByTestId("work-episode-grid")).toBeNull();
    expect(host.of("metadata.characters")).toHaveLength(0);
  });

  it("does not fire metadata.characters for a newly navigated unlinked work, and gives split-screen panes unique tab/panel IDs with roving tabindex", async () => {
    const host = installHost({
      "works.get": (input) => (input.workId === "wv_bgm"
        ? bangumiDetail({ id: "wv_bgm" })
        : bangumiDetail({
          id: "wv_unlinked",
          title: "未关联续作",
          linked: false,
          linkedSource: null,
          fields: { title: field("未关联续作", "filename") },
          resources: [makeResource(1, { progress: { percent: Number.NaN, completion: "new", locator: null, lastInteractionAt: null, contextId: null, contextName: null } })],
        })),
      "metadata.characters": () => ({
        source: { providerId: "bangumi", fetchedAt: "2026-10-01T00:00:00.000Z" },
        characters: [{ id: "c1", name: "芙莉莲", relation: "主角", summary: "", avatar: null, actors: [] }],
        persons: [],
        avatarLimit: 20,
      }),
      "metadata.related": () => ({ workId: "wv_bgm", source: null, relations: [], similar: [] }),
    });

    const props = (workId: string) => ({
      t,
      workId,
      facets: new Set(["library", "video", "metadata"]),
      formatDate: i18n.formatDate,
      onBack: () => undefined,
      onOpenResource: () => undefined,
      onOpenNote: () => undefined,
      onOpenWork: () => undefined,
      onChanged: () => undefined,
      onError: () => undefined,
      onNotice: () => undefined,
    });

    const { rerender } = render(<WorkHome {...props("wv_bgm")} />);
    await waitFor(() => expect(screen.getByTestId("character-c1")).toBeTruthy());
    expect(host.of("metadata.characters").map((call) => call.input.workId)).toEqual(["wv_bgm"]);

    // Switching the mounted WorkHome from a linked work to an unlinked work must NOT trigger a spurious credits fetch for the unlinked work.
    rerender(<WorkHome {...props("wv_unlinked")} />);
    await waitFor(() => expect(screen.getByTestId("detail-title").textContent).toBe("未关联续作"));
    expect(host.of("metadata.characters").map((call) => call.input.workId)).toEqual(["wv_bgm"]);
    // Malformed NaN progress renders safely as 0%, never NaN%.
    expect(screen.getByTestId("detail-resource-res_1").textContent).toContain("0%");
    expect(screen.getByTestId("detail-resource-res_1").textContent).not.toContain("NaN");

    // Two WorkHome panes mounted side by side (split-screen) have unique tab/panel IDs and roving tabindex.
    cleanup();
    render(
      <div>
        <WorkHome {...props("wv_bgm")} />
        <WorkHome {...props("wv_unlinked")} />
      </div>,
    );
    await waitFor(() => expect(screen.getAllByTestId("detail-tab-overview")).toHaveLength(2));
    const overviewTabs = screen.getAllByTestId("detail-tab-overview");
    const recordsTabs = screen.getAllByTestId("detail-tab-records");
    expect(overviewTabs[0]!.id).not.toBe(overviewTabs[1]!.id);
    expect(overviewTabs[0]!.getAttribute("aria-controls")).not.toBe(overviewTabs[1]!.getAttribute("aria-controls"));
    expect(overviewTabs[0]!.getAttribute("tabindex")).toBe("0");
    expect(recordsTabs[0]!.getAttribute("tabindex")).toBe("-1");
  });
});

// ---- the match dialog -------------------------------------------------------------------------------------

describe("matching a work: one box for a name, a number or a link, preview, and what is kept (A-51, A-62)", () => {
  const detail = (patch: Record<string, unknown> = {}) => ({
    id: "wc", title: "合成漫画", author: null, mediaKind: "comic", shelf: "reading", coverId: null, lastResource: null, progress: 0, finishedCount: 0, resourceCount: 0, linked: false,
    createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null, originalTitle: "合成漫画", fields: {}, override: { fields: {}, locked: [], cleared: [] }, links: [], snapshots: [], coverState: "auto", coverCount: 0, resources: [], ...patch,
  });
  const preview = () => ({
    workId: "wc", mode: "link", providerId: "bangumi", externalId: "42", sourceUrl: "https://bgm.tv/subject/42",
    entry: { title: "合成条目", titleOriginal: "Synthetic", subjectType: 1, episodes: 0, related: 2 },
    kindMismatch: null, linkedElsewhere: null, alreadyLinked: false, replacesLink: null,
    fields: [
      { key: "title", current: { value: "我改的标题", source: "user", policy: "user" }, incoming: "合成条目", status: "differs", protected: true, keepByDefault: true },
      { key: "author", current: { value: "旧作者", source: "filename", policy: "none" }, incoming: "新作者", status: "differs", protected: false, keepByDefault: false },
      { key: "summary", current: { value: "旧简介", source: "file", policy: "none" }, incoming: null, status: "remote-missing", protected: false, keepByDefault: true },
      { key: "tags", current: { value: ["校园"], source: "online", policy: "provider" }, incoming: ["校园"], status: "same", protected: false, keepByDefault: false },
    ],
    cover: { current: { coverId: "cv1", source: "user" }, state: "user", incoming: null, protected: true, willReplace: false },
    warnings: [],
  });
  const mount = (props: { onApplied?: (message: string) => void; onError?: (message: string) => void; onClose?: () => void; refresh?: boolean; detail?: ReturnType<typeof detail> } = {}) => render(
    <MatchDialog t={t} detail={(props.detail ?? detail()) as never} refresh={props.refresh} formatDate={i18n.formatDate} onClose={props.onClose ?? (() => undefined)} onApplied={props.onApplied ?? (() => undefined)} onOpenExternal={() => undefined} onError={props.onError ?? (() => undefined)} />,
  );
  const submit = (text: string) => {
    fireEvent.change(screen.getByTestId("match-query"), { target: { value: text } });
    fireEvent.click(screen.getByTestId("match-search"));
  };
  const lookup = async (text: string) => submit(text);
  const entry = (externalId: string, title = "合成条目") => ({ providerId: "bangumi", externalId, entry: { title, titleOriginal: "Synthetic", date: "2020-01-01", subjectType: 1, sourceUrl: `https://bgm.tv/subject/${externalId}` }, image: null, kindMismatch: null, linkedElsewhere: null, alreadyLinked: false });
  const found = (...candidates: Array<{ externalId: string; title: string }>) => ({
    searchId: "s1", failures: [], partial: false, searchedAt: "2026-10-01T00:00:00.000Z",
    results: candidates.map((candidate) => ({ id: `c${candidate.externalId}`, providerId: "bangumi", externalId: candidate.externalId, title: candidate.title, subjectType: 1, kindGuess: "comic", sourceUrl: `https://bgm.tv/subject/${candidate.externalId}`, state: "open", image: null, linkedElsewhere: null })),
  });

  it("takes a link, shows the entry, and says why an address was refused without searching for it", async () => {
    const host = installHost({
      "metadata.candidates": () => ({ candidates: [] }),
      "metadata.search": () => found(),
      "metadata.resolveRef": (input) => {
        if (input.ref === "https://bgm.tv/subject/7") throw fail("PROVIDER_UNAVAILABLE", "down");
        return { ...entry("42"), kindMismatch: { expected: "comic", actual: "video", subjectType: 2 } };
      },
    });
    mount();
    // An address that is not an entry page is refused by the box itself, with the reason; nothing is searched or looked up.
    submit("https://bgm.tv/character/9");
    await waitFor(() => expect(screen.getByTestId("match-direct-error").textContent).toContain("角色页面"));
    submit("https://example.com/subject/9");
    await waitFor(() => expect(screen.getByTestId("match-direct-error").textContent).toContain("bgm.tv"));
    expect(host.of("metadata.resolveRef")).toHaveLength(0);
    expect(host.of("metadata.search")).toHaveLength(0);
    submit("https://bgm.tv/subject/7");
    await waitFor(() => expect(screen.getByTestId("match-direct-error").textContent).toBe(t("match.offline")));
    submit("https://bgm.tv/subject/42");
    await waitFor(() => expect(screen.getByTestId("match-direct")).toBeTruthy());
    expect(screen.queryByTestId("match-direct-error")).toBeNull();
    expect(screen.getByTestId("match-direct").textContent).toContain("合成条目");
    expect(screen.getByTestId("match-direct-tag").textContent).toBe("条目 #42");
    // An entry of another kind is shown with a warning, not refused: the user decides.
    expect(screen.getByTestId("match-direct-mismatch")).toBeTruthy();
    expect(host.of("metadata.resolveRef").map((call) => call.input.ref)).toEqual(["https://bgm.tv/subject/7", "https://bgm.tv/subject/42"]);
    expect(host.of("metadata.resolveRef")[0]!.input).toMatchObject({ workId: "wc" });
    // A link names the entry: it is not also searched as a title.
    expect(host.of("metadata.search")).toHaveLength(0);
    // Looking an entry up writes nothing.
    expect(host.of("metadata.link")).toHaveLength(0);
  });

  it("gives both the entry and the name search for a bare number, since a title can be a number", async () => {
    const host = installHost({
      "metadata.candidates": () => ({ candidates: [] }),
      "metadata.resolveRef": () => entry("1984", "编号为 1984 的条目"),
      "metadata.search": () => found({ externalId: "7", title: "一九八四" }, { externalId: "8", title: "1984 的另一部" }),
    });
    mount();
    submit("1984");
    await waitFor(() => expect(screen.getByTestId("match-direct")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("match-results")).toBeTruthy());
    expect(screen.getByTestId("match-direct-tag").textContent).toBe("条目 #1984");
    expect(screen.getByTestId("match-direct").textContent).toContain("编号为 1984 的条目");
    expect(screen.getByTestId("match-by-name").textContent).toContain("1984");
    expect(screen.getByTestId("match-candidate-7").textContent).toContain("一九八四");
    expect(screen.getByTestId("match-candidate-8")).toBeTruthy();
    expect(host.of("metadata.resolveRef").map((call) => call.input.ref)).toEqual(["1984"]);
    expect(host.of("metadata.search")).toHaveLength(1);
    expect(host.of("metadata.search")[0]!.input).toMatchObject({ workId: "wc", query: "1984" });
    expect(host.of("metadata.link")).toHaveLength(0);
  });

  it("keeps the name results when the number is no entry, and keeps the entry when the search fails", async () => {
    let search: "ok" | "fail" = "ok";
    let lookupFails = true;
    installHost({
      "metadata.candidates": () => ({ candidates: [] }),
      "metadata.resolveRef": () => {
        if (lookupFails) throw fail("NOT_FOUND", "no entry");
        return entry("999");
      },
      "metadata.search": () => {
        if (search === "fail") throw fail("PROVIDER_UNAVAILABLE", "offline");
        return found({ externalId: "5", title: "名叫 999 的作品" });
      },
    });
    mount();
    submit("999");
    await waitFor(() => expect(screen.getByTestId("match-direct-error").textContent).toBe(t("match.ref.notFound")));
    await waitFor(() => expect(screen.getByTestId("match-candidate-5")).toBeTruthy());
    lookupFails = false;
    search = "fail";
    submit("999");
    await waitFor(() => expect(screen.getByTestId("match-failed").textContent).toContain(t("match.offline")));
    expect(screen.getByTestId("match-direct")).toBeTruthy();
  });

  it("searches a name only by name, and an entry path only as an entry", async () => {
    const host = installHost({
      "metadata.candidates": () => ({ candidates: [] }),
      "metadata.resolveRef": () => entry("464376"),
      "metadata.search": () => found({ externalId: "9", title: "芙莉莲" }),
    });
    mount();
    submit("芙莉莲");
    await waitFor(() => expect(screen.getByTestId("match-candidate-9")).toBeTruthy());
    expect(host.of("metadata.resolveRef")).toHaveLength(0);
    expect(screen.queryByTestId("match-direct")).toBeNull();
    expect(screen.queryByTestId("match-by-name")).toBeNull();
    submit("subject/464376");
    await waitFor(() => expect(screen.getByTestId("match-direct")).toBeTruthy());
    expect(host.of("metadata.resolveRef").map((call) => call.input.ref)).toEqual(["subject/464376"]);
    expect(host.of("metadata.search")).toHaveLength(1);
    // A title with a slash is a title.
    submit("Fate/Zero");
    await waitFor(() => expect(host.of("metadata.search")).toHaveLength(2));
    expect(host.of("metadata.search")[1]!.input).toMatchObject({ query: "Fate/Zero" });
    expect(host.of("metadata.resolveRef")).toHaveLength(1);
  });

  it("previews field by field, never overwrites what the user typed unless they say so, and applies exactly what was shown", async () => {
    const applied: string[] = [];
    const host = installHost({
      "metadata.candidates": () => ({ candidates: [] }),
      "metadata.resolveRef": () => entry("42"),
      "metadata.preview": preview,
      "metadata.link": () => ({}),
    });
    mount({ onApplied: (message) => applied.push(message) });
    await lookup("subject/42");
    await waitFor(() => expect(screen.getByTestId("match-direct-choose")).toBeTruthy());
    fireEvent.click(screen.getByTestId("match-direct-choose"));
    await waitFor(() => expect(screen.getByTestId("match-preview")).toBeTruthy());
    expect(host.of("metadata.preview")[0]!.input).toEqual({ workId: "wc", providerId: "bangumi", externalId: "42" });
    // Nothing is written by looking.
    expect(host.of("metadata.link")).toHaveLength(0);

    // The user's own title is protected: shown as theirs, kept, and cannot be unticked.
    const title = within(screen.getByTestId("match-field-title"));
    expect((title.getByTestId("match-keep-title") as HTMLInputElement).checked).toBe(true);
    expect((title.getByTestId("match-keep-title") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId("match-field-title").getAttribute("data-protected")).toBe("true");
    // A field the source does not have is kept and says so.
    expect((screen.getByTestId("match-keep-summary") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId("match-field-summary").textContent).toContain(t("match.remoteMissing"));
    // A field that differs starts as taken, and an unchanged field is not listed.
    expect((screen.getByTestId("match-keep-author") as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByTestId("match-field-tags")).toBeNull();
    // The cover the user chose is protected too.
    expect((screen.getByTestId("match-keep-cover") as HTMLInputElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId("match-keep-author"));
    fireEvent.click(screen.getByTestId("match-keep-author"));
    fireEvent.click(screen.getByTestId("match-apply"));
    await waitFor(() => expect(host.of("metadata.link")).toHaveLength(1));
    const sent = host.of("metadata.link")[0]!.input as { keepFields: string[]; keepCover?: boolean };
    expect(sent).toMatchObject({ workId: "wc", providerId: "bangumi", externalId: "42" });
    expect([...sent.keepFields].sort()).toEqual(["summary", "title"]);
    expect(sent.keepCover).toBe(true);
    await waitFor(() => expect(applied).toHaveLength(1));
  });

  it("keeps a field the user ticked, and writes nothing when the dialog is closed from the preview", async () => {
    const host = installHost({
      "metadata.candidates": () => ({ candidates: [] }),
      "metadata.resolveRef": () => entry("42"),
      "metadata.preview": preview,
      "metadata.link": () => ({}),
    });
    mount();
    await lookup("subject/42");
    await waitFor(() => expect(screen.getByTestId("match-direct-choose")).toBeTruthy());
    fireEvent.click(screen.getByTestId("match-direct-choose"));
    await waitFor(() => expect(screen.getByTestId("match-preview")).toBeTruthy());
    fireEvent.click(screen.getByTestId("match-keep-author"));
    fireEvent.click(screen.getByTestId("match-apply"));
    await waitFor(() => expect(host.of("metadata.link")).toHaveLength(1));
    expect([...(host.of("metadata.link")[0]!.input.keepFields as string[])].sort()).toEqual(["author", "summary", "title"]);
    cleanup();

    const second = installHost({
      "metadata.candidates": () => ({ candidates: [] }),
      "metadata.resolveRef": () => entry("42"),
      "metadata.preview": preview,
    });
    const closed: string[] = [];
    mount({ onClose: () => closed.push("closed") });
    await lookup("subject/42");
    await waitFor(() => expect(screen.getByTestId("match-direct-choose")).toBeTruthy());
    fireEvent.click(screen.getByTestId("match-direct-choose"));
    await waitFor(() => expect(screen.getByTestId("match-preview")).toBeTruthy());
    // "Back" returns to choosing; closing the dialog leaves everything as it was.
    fireEvent.click(screen.getByTestId("match-preview-back"));
    await waitFor(() => expect(screen.getByTestId("match-choose")).toBeTruthy());
    fireEvent.click(screen.getByTestId("work-match-close"));
    expect(closed).toEqual(["closed"]);
    expect(second.of("metadata.link")).toHaveLength(0);
    expect(second.of("metadata.refresh")).toHaveLength(0);
  });

  it("starts a refresh straight at the preview of the linked entry, and applies it as a refresh", async () => {
    const host = installHost({
      "metadata.preview": () => ({ ...preview(), mode: "refresh" }),
      "metadata.refresh": () => ({}),
    });
    mount({ refresh: true, detail: detail({ linked: true, linkedSource: { providerId: "bangumi", externalId: "42", namespace: "subject", fetchedAt: "2026-10-01T00:00:00.000Z", detached: false, sourceUrl: null, rating: null, episodeCount: 0, relatedCount: 0 } }) });
    await waitFor(() => expect(screen.getByTestId("match-preview").getAttribute("data-mode")).toBe("refresh"));
    expect(host.of("metadata.preview")[0]!.input).toMatchObject({ externalId: "42" });
    fireEvent.click(screen.getByTestId("match-apply"));
    await waitFor(() => expect(host.of("metadata.refresh")).toHaveLength(1));
    expect(host.of("metadata.refresh")[0]!.input).toMatchObject({ workId: "wc", providerId: "bangumi" });
    expect(host.of("metadata.link")).toHaveLength(0);
  });

  it("says a search failed instead of showing it as empty, and says a result is empty when it is", async () => {
    let mode: "fail" | "empty" = "fail";
    installHost({
      "metadata.candidates": () => ({ candidates: [] }),
      "metadata.search": () => {
        if (mode === "fail") throw fail("PROVIDER_UNAVAILABLE", "offline");
        return { searchId: "s1", results: [], failures: [], partial: false, searchedAt: "2026-10-01T00:00:00.000Z" };
      },
    });
    mount();
    fireEvent.click(screen.getByTestId("match-search"));
    await waitFor(() => expect(screen.getByTestId("match-failed").textContent).toContain(t("match.offline")));
    expect(screen.queryByTestId("match-empty")).toBeNull();
    mode = "empty";
    fireEvent.click(screen.getByTestId("match-search"));
    await waitFor(() => expect(screen.getByTestId("match-empty")).toBeTruthy());
  });
});

// ---- note bubbles: four sources and the jump back ----------------------------------------------------------

describe("notes in the message list: four kinds of source (A-48)", () => {
  const note = (id: string, patch: Partial<StreamNote> = {}): StreamNote => ({
    kind: "note", id, at: "2026-10-01T08:00:00.000Z", title: id, text: `笔记 ${id}`, quote: "", tags: [], revision: 1, resourceId: "res_1", resourceRevisionId: "rev_1", anchorId: "a", locator: null, pageNumber: null, ...patch,
  });
  const selection = note("sel", { quote: "被选中的句子", locator: { kind: "text", partId: "part1", representationId: "rep", normalizationVersion: "v1", range: { start: 10, end: 16 }, quote: { exact: "被选中的句子" } } as never });
  const region = note("reg", { pageNumber: 3, locator: { kind: "image", pageId: "p2", region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } } as never });
  const interval = note("int", { locator: { kind: "temporal", startMs: 30_000, endMs: 40_000 } as never });
  const plain = note("plain", { resourceId: null, resourceRevisionId: null, anchorId: null, locator: null });
  const actions = (jumps: StreamNote[]): BubbleActions => ({
    onJumpNote: (item) => jumps.push(item), onJumpVoice: () => undefined, onEditNote: async () => true, onDeleteNote: async () => undefined, onQuoteNote: () => undefined, onOpenRecording: () => undefined, onRetry: () => undefined,
  });

  it("labels each source as what it is, and jumps from the three that point somewhere", () => {
    const jumps: StreamNote[] = [];
    render(<MessageList t={t} items={[selection, region, interval, plain]} hasMore={false} onOlder={() => undefined} actions={actions(jumps)} empty={null} formatDate={i18n.formatDate} />);
    expect(screen.getByTestId("bubble-quote-sel").textContent).toBe("被选中的句子");
    expect(screen.getByTestId("bubble-source-reg").textContent).toContain("3");
    expect(screen.getByTestId("bubble-source-int").textContent).toContain("0:30");
    // A note with no source is not a button.
    expect(screen.getByTestId("bubble-source-plain").tagName).toBe("SPAN");
    for (const id of ["sel", "reg", "int"]) expect(screen.getByTestId(`bubble-source-${id}`).tagName).toBe("BUTTON");
    fireEvent.click(screen.getByTestId("bubble-source-sel"));
    fireEvent.click(screen.getByTestId("bubble-source-reg"));
    fireEvent.click(screen.getByTestId("bubble-source-int"));
    expect(jumps.map((item) => item.id)).toEqual(["sel", "reg", "int"]);
    expect(jumps[0]!.locator).toMatchObject({ kind: "text", range: { start: 10, end: 16 } });
    expect(jumps[1]!.locator).toMatchObject({ kind: "image", pageId: "p2", region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } });
    expect(jumps[2]!.locator).toMatchObject({ kind: "temporal", startMs: 30_000, endMs: 40_000 });
  });

  it("edits, quotes and deletes a note from its bubble, asking before it deletes", async () => {
    const edits: Array<[string, string]> = [];
    const deletes: string[] = [];
    const quotes: string[] = [];
    render(
      <MessageList t={t} items={[plain]} hasMore={false} onOlder={() => undefined} empty={null} formatDate={i18n.formatDate}
        actions={{ ...actions([]), onEditNote: async (item, text) => { edits.push([item.id, text]); return true; }, onDeleteNote: async (item) => { deletes.push(item.id); }, onQuoteNote: (item) => quotes.push(item.id) }} />,
    );
    fireEvent.click(screen.getByTestId("bubble-edit-open-plain"));
    fireEvent.change(screen.getByTestId("bubble-edit-plain"), { target: { value: "改过的笔记" } });
    fireEvent.click(screen.getByTestId("bubble-save-plain"));
    await waitFor(() => expect(edits).toEqual([["plain", "改过的笔记"]]));
    await waitFor(() => expect(screen.queryByTestId("bubble-edit-plain")).toBeNull());
    fireEvent.click(screen.getByTestId("bubble-quote-ask-plain"));
    expect(quotes).toEqual(["plain"]);
    fireEvent.click(screen.getByTestId("bubble-delete-plain"));
    expect(deletes).toEqual([]);
    expect(screen.getByTestId("bubble-confirm-plain")).toBeTruthy();
    fireEvent.click(screen.getByTestId("bubble-delete-confirm-plain"));
    await waitFor(() => expect(deletes).toEqual(["plain"]));
  });

  describe("in the app", () => {
    let media: ReturnType<typeof installMediaElement>;
    beforeEach(() => { media = installMediaElement(); resetVideoSupport(); });
    afterEach(() => { media.restore(); });

    const comicWork = { id: "wc", title: "合成漫画", author: "合成作者", mediaKind: "comic", shelf: "reading", coverId: null, lastResource: { id: "res_c1", title: "合成漫画", ordinalLabel: null, revisionId: "rev_res_c1" }, progress: 0.2, finishedCount: 0, resourceCount: 1, linked: false, createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null };
    const comicHost = (items: unknown[], extra: Record<string, Handler> = {}) => installHost({
      "works.list": (input) => ({ items: !input.kind || input.kind === "comic" ? [comicWork] : [], total: 1, nextCursor: null }),
      "works.get": () => ({ ...comicWork, originalTitle: "合成漫画", fields: {}, override: { fields: {}, locked: [], cleared: [] }, links: [], snapshots: [], coverState: "auto", coverCount: 0, resources: [{ id: "res_c1", title: "漫画一", kind: "comic", ordinalLabel: "第 1 话", available: true }] }),
      "progress.get": () => ({ locator: null, completion: "new" }),
      "comic.pages": (input) => ({
        resourceId: input.resourceId, revisionId: "rev_res_c1", title: "合成漫画", direction: null, available: true, warnings: [],
        pages: Array.from({ length: 6 }, (_, index) => ({ id: `p${index}`, index, name: `${index}.png`, width: 800, height: 1200, spread: false, ok: true })),
      }),
      "comic.pageHandles": (input) => ({ pages: (input.pageIds as string[]).map((pageId) => ({ pageId, available: true, kind: "image", url: `manga-media://h/${pageId}`, handle: pageId, mediaType: "image/png", width: 800, height: 1200 })) }),
      "settings.getMedia": () => ({}),
      "session.stream": () => ({ items, hasMore: false, session: { id: "ses", kind: "shared", targetId: null, workId: null, resourceId: null } }),
      ...extra,
    });

    const openedFrom = async (linked: boolean) => {
      comicHost([region], {
        "works.get": () => ({ ...comicWork, linked, originalTitle: "合成漫画", fields: {}, override: { fields: {}, locked: [], cleared: [] }, links: [], snapshots: [], coverState: "auto", coverCount: 0, resources: [{ id: "res_c1", title: "漫画一", kind: "comic", ordinalLabel: "第 1 话", available: true }] }),
        "works.open": () => ({ workId: "wc" }),
        "metadata.candidates": () => ({ candidates: [] }),
      });
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("shell-dock")).toBeTruthy());
      openDockKind("chat");
      await waitFor(() => expect(within(screen.getByTestId("shell-dock")).getByTestId("bubble-source-reg")).toBeTruthy());
      fireEvent.click(within(screen.getByTestId("shell-dock")).getByTestId("bubble-source-reg"));
      await waitFor(() => expect(screen.getByTestId("comic-reader")).toBeTruthy());
    };

    it("offers the Bangumi match in the reader's \"…\" panel while the work is not linked, and opens the same dialog", async () => {
      await openedFrom(false);
      await waitFor(() => expect(screen.getByTestId("comic-more-settings")).toBeTruthy());
      fireEvent.click(screen.getByTestId("comic-more-settings"));
      await waitFor(() => expect(screen.getByTestId("reader-match")).toBeTruthy());
      expect(screen.getByTestId("reader-match").textContent).toBe("匹配 Bangumi");
      fireEvent.click(screen.getByTestId("reader-match"));
      await waitFor(() => expect(screen.getByTestId("work-match")).toBeTruthy());
      expect((screen.getByTestId("match-query") as HTMLInputElement).value).toBe("合成漫画");
      fireEvent.click(screen.getByTestId("work-match-close"));
      await waitFor(() => expect(screen.queryByTestId("work-match")).toBeNull());
      expect(screen.getByTestId("comic-reader")).toBeTruthy();
    });

    it("does not offer the match in the reader once the work is linked", async () => {
      await openedFrom(true);
      await new Promise((resolve) => setTimeout(resolve, 80));
      fireEvent.click(screen.getByTestId("comic-more-settings"));
      expect(screen.getByTestId("comic-more-panel")).toBeTruthy();
      expect(screen.queryByTestId("reader-match")).toBeNull();
    });

    it("opens the comic page of a region note and leaves the reader back to where it was", async () => {
      comicHost([region]);
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("shell-dock")).toBeTruthy());
      openDockKind("chat");
      const pane = () => within(screen.getByTestId("shell-dock"));
      await waitFor(() => expect(pane().getByTestId("bubble-source-reg")).toBeTruthy());
      const before = tabTitles();
      fireEvent.click(pane().getByTestId("bubble-source-reg"));
      await waitFor(() => expect(screen.getByTestId("comic-reader")).toBeTruthy());
      await waitFor(() => expect(screen.getByTestId("comic-position").textContent).toContain("3 / 6"));
      // The reader is a tab of its own, with nothing before it; leaving it is closing it, and the tab it was opened from is where it was.
      expect(tabTitles().length).toBe(before.length + 1);
      fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
      expect(screen.getByTestId("comic-reader")).toBeTruthy();
      closeFocusedTab();
      await waitFor(() => expect(screen.queryByTestId("comic-reader")).toBeNull());
      expect(tabTitles()).toEqual(before);
    });
  });
});

// ---- the capsule ------------------------------------------------------------------------------------------

describe("the floating capsule: the same note and microphone as the pane (A-47)", () => {
  const idle = { phase: "idle" as const, elapsedMs: 0, level: 0 };
  const mic = (patch: Record<string, unknown> = {}) => ({ state: idle, enabled: true, toggleKey: "F8", onToggle: () => undefined, onStop: () => undefined, ...patch }) as never;

  it("writes a note from the centered quick-note modal and closes it once the note is saved", async () => {
    const notes: string[] = [];
    const drafts = new Map<string, string>();
    let open = false;
    let nonce = 0;
    const renderView = () => (
      <>
        <EdgeHandle t={t} mic={null} noteable={true} onOpenQuickNote={() => { open = true; nonce += 1; rerender(renderView()); }} />
        <QuickNoteModal
          t={t}
          open={open}
          openNonce={nonce}
          targetKey="t1"
          initialItems={[]}
          initialDraft={drafts.get("t1") ?? ""}
          onDraftChange={(k, v) => { if (v) drafts.set(k, v); else drafts.delete(k); }}
          onSave={async (text) => { notes.push(text); return true; }}
          onClose={() => { open = false; rerender(renderView()); }}
        />
      </>
    );
    const { rerender } = render(renderView());
    expect(screen.queryByTestId("quick-note-modal")).toBeNull();
    fireEvent.click(screen.getByTestId("edge-handle-hotzone"));
    fireEvent.click(screen.getByTestId("edge-note"));
    expect(screen.getByTestId("quick-note-modal")).toBeTruthy();
    expect((screen.getByTestId("quick-note-send") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("quick-note-input"), { target: { value: "右侧速记写的笔记" } });
    fireEvent.keyDown(screen.getByTestId("quick-note-input"), { key: "Enter" });
    await waitFor(() => expect(notes).toEqual(["右侧速记写的笔记"]));
    await waitFor(() => expect(screen.queryByTestId("quick-note-modal")).toBeNull());
    fireEvent.click(screen.getByTestId("edge-handle-hotzone"));
    fireEvent.click(screen.getByTestId("edge-note"));
    expect((screen.getByTestId("quick-note-input") as HTMLTextAreaElement).value).toBe("");
  });

  it("keeps the text when the note could not be saved, and does not send while composing", async () => {
    const notes: string[] = [];
    let open = true;
    const renderView = () => (
      <QuickNoteModal
        t={t}
        open={open}
        openNonce={1}
        targetKey="t1"
        initialItems={[]}
        initialDraft=""
        onDraftChange={() => undefined}
        onSave={async (text) => { notes.push(text); return false; }}
        onClose={() => { open = false; rerender(renderView()); }}
      />
    );
    const { rerender } = render(renderView());
    const input = screen.getByTestId("quick-note-input");
    fireEvent.change(input, { target: { value: "还没写完" } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(notes).toEqual([]);
    expect(screen.getByTestId("quick-note-modal")).toBeTruthy();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(notes).toEqual([]);
    fireEvent.click(screen.getByTestId("quick-note-send"));
    await waitFor(() => expect(notes).toEqual(["还没写完"]));
    expect((screen.getByTestId("quick-note-input") as HTMLTextAreaElement).value).toBe("还没写完");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("quick-note-modal")).toBeNull();
  });

  it("lets a tag alone make a note, and shows the tag it will anchor to", async () => {
    const notes: string[] = [];
    const tag = { id: "interval:r1", kind: "interval" as const, resourceId: "r1", revisionId: "v1", startMs: 10_000, endMs: 20_000, label: "0:10—0:20" };
    render(
      <QuickNoteModal
        t={t}
        open={true}
        openNonce={1}
        targetKey="r1"
        initialItems={[{ id: tag.id, kind: "interval", label: tag.label, tag }]}
        initialDraft=""
        onDraftChange={() => undefined}
        onSave={async (text) => { notes.push(text); return true; }}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByTestId("quick-note-tag-interval").textContent).toContain("0:10—0:20");
    fireEvent.click(screen.getByTestId("quick-note-send"));
    await waitFor(() => expect(notes).toEqual([""]));
  });

  it("has the microphone only when the voice module gives one, and starts a recording with it", () => {
    const toggles: string[] = [];
    const view = render(<EdgeHandle t={t} mic={null} noteable={true} onOpenQuickNote={() => undefined} />);
    expect(screen.queryByTestId("edge-mic")).toBeNull();
    view.unmount();
    render(<EdgeHandle t={t} mic={mic({ onToggle: () => toggles.push("toggle") })} noteable={true} onOpenQuickNote={() => undefined} />);
    const button = screen.getByTestId("edge-mic");
    expect(button.getAttribute("aria-label")).toContain("F8");
    fireEvent.click(button);
    expect(toggles).toEqual(["toggle"]);
  });

  it("shows the elapsed time while recording and stops with the same button", () => {
    const stops: string[] = [];
    render(<EdgeHandle t={t} mic={mic({ state: { phase: "recording", elapsedMs: 65_000, level: 0.4 }, onStop: () => stops.push("stop") })} noteable={true} onOpenQuickNote={() => undefined} />);
    expect(screen.getByTestId("edge-handle-recording-pill")).toBeTruthy();
    expect(screen.getByTestId("edge-mic-time").textContent).toBe("1:05");
    expect(screen.getByTestId("edge-mic").getAttribute("data-phase")).toBe("recording");
    fireEvent.click(screen.getByTestId("edge-mic"));
    expect(stops).toEqual(["stop"]);
  });

  it("has no note button where a note would belong to nothing", () => {
    render(<EdgeHandle t={t} mic={mic()} noteable={false} />);
    expect(screen.getByTestId("edge-mic")).toBeTruthy();
    expect(screen.queryByTestId("edge-note")).toBeNull();
  });
});

describe("where a note can be written: a resource or a work, never nowhere (A-48)", () => {
  const work = { id: "wc", title: "合成漫画", author: "合成作者", mediaKind: "comic", shelf: "reading", coverId: null, lastResource: { id: "res_c1", title: "合成漫画", ordinalLabel: null, revisionId: "rev" }, progress: 0, finishedCount: 0, resourceCount: 1, linked: false, createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null };
  const host = () => installHost({
    "works.list": (input) => ({ items: !input.kind || input.kind === "comic" ? [work] : [], total: 1, nextCursor: null }),
    "works.get": () => ({ ...work, originalTitle: "合成漫画", fields: {}, override: { fields: {}, locked: [], cleared: [] }, links: [], snapshots: [], coverState: "auto", coverCount: 0, resources: [{ id: "res_c1", title: "漫画一", kind: "comic", ordinalLabel: "第 1 话", available: true }] }),
    "progress.get": () => ({ locator: null, completion: "new" }),
    "agent.send": (input) => ({ runId: "run-1", id: "run-1", status: "running", sessionId: "ses_shared", inputText: String(input.text ?? ""), messages: [] }),
  });

  it("keeps the Chat tab pure AI on every page and writes notes from the dedicated Notes tab on a work", async () => {
    const calls = host();
    render(<App />);
    await openShelf("comic");
    const pane = () => within(screen.getByTestId("shell-dock"));
    openDockKind("chat");
    await waitFor(() => expect(pane().getByTestId("agent-composer")).toBeTruthy());
    expect(pane().queryByTestId("chat-mode-note")).toBeNull();
    expect(pane().getByTestId("agent-send").getAttribute("aria-label")).toBe(t("agent.send"));
    fireEvent.change(pane().getByTestId("agent-composer"), { target: { value: "书架上问一句" } });
    fireEvent.click(pane().getByTestId("agent-send"));
    await waitFor(() => expect(calls.of("agent.send").map((call) => call.input.text)).toEqual(["书架上问一句"]));
    expect(calls.of("notes.create")).toEqual([]);
    // Switching to the work page and the dedicated 笔记 tab lets the user save a note bound to the work.
    await openWorkPage("open-res_c1");
    openDockKind("note");
    await waitFor(() => expect(pane().getByTestId("dock-note-input")).toBeTruthy());
    fireEvent.change(pane().getByTestId("dock-note-input"), { target: { value: "作品主页的一条想法" } });
    fireEvent.click(pane().getByTestId("dock-note-save"));
    await waitFor(() => expect(calls.of("notes.create")).toHaveLength(1));
    expect(calls.of("notes.create")[0]!.input).toMatchObject({ text: "作品主页的一条想法", workId: "wc" });
  });
});

describe("the place a resource was left is written as its reader closes (A-47)", () => {
  it("writes the page a comic was left at as the reader's tab closes, even when the last page was written as it closed, and the next opening goes to it", async () => {
    let saved = 0;
    const pageIds = Array.from({ length: 6 }, (_, index) => `p${index}`);
    const work = { id: "wc", title: "合成漫画", author: "合成作者", mediaKind: "comic", shelf: "reading", coverId: null, lastResource: { id: "res_c1", title: "合成漫画", ordinalLabel: null, revisionId: "rev_res_c1" }, progress: 0, finishedCount: 0, resourceCount: 1, linked: false, createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null };
    installHost({
      "works.list": (input) => ({ items: !input.kind || input.kind === "comic" ? [work] : [], total: 1, nextCursor: null }),
      "works.get": () => ({ ...work, originalTitle: "合成漫画", fields: {}, override: { fields: {}, locked: [], cleared: [] }, links: [], snapshots: [], coverState: "auto", coverCount: 0, resources: [{ id: "res_c1", title: "漫画一", kind: "comic", ordinalLabel: null, available: true }] }),
      "progress.get": () => (saved > 0 ? { locator: { kind: "image", pageId: pageIds[saved] }, completion: "in_progress" } : { locator: null, completion: "new" }),
      "progress.setPage": (input) => { saved = pageIds.indexOf(String(input.pageId)); return {}; },
      "comic.pages": (input) => ({ resourceId: input.resourceId, revisionId: "rev_res_c1", title: "合成漫画", direction: null, available: true, warnings: [], pages: pageIds.map((id, index) => ({ id, index, name: `${index}.png`, width: 800, height: 1200, spread: false, ok: true })) }),
      "comic.pageHandles": (input) => ({ pages: (input.pageIds as string[]).map((pageId) => ({ pageId, available: true, kind: "image", url: `manga-media://h/${pageId}`, handle: pageId, mediaType: "image/png", width: 800, height: 1200 })) }),
      "settings.getMedia": () => ({}),
    });
    render(<App />);
    await openShelf("comic");
    await openWorkPage("open-res_c1");
    fireEvent.click(screen.getByTestId("work-read"));
    await waitFor(() => expect(screen.getByTestId("comic-position").textContent).toContain("1 / 6"));
    fireEvent.click(screen.getByTestId("comic-next"));
    fireEvent.click(screen.getByTestId("comic-next"));
    await waitFor(() => expect(screen.getByTestId("comic-position").textContent).toContain("3 / 6"));
    // Straight out of the reader: page 3 has not been written yet, so it is written as the reader's tab closes.
    closeFocusedTab();
    await waitFor(() => expect(screen.queryByTestId("comic-reader")).toBeNull());
    await waitFor(() => expect(saved).toBe(2));
    // The way back reads the place that was left.
    await waitFor(() => expect((screen.getByTestId("work-read") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("work-read"));
    await waitFor(() => expect(screen.getByTestId("comic-position").textContent).toContain("3 / 6"));
  });
});

// ---- the debug panel --------------------------------------------------------------------------------------

describe("the debug panel: what the next task is given, and nothing secret (A-48)", () => {
  const secretKey = ["sk", "-", "A".repeat(24)].join("");
  const dataUrl = `data:image/png;base64,${"A".repeat(900)}`;
  const mountPanel = (view: Partial<DebugView> = {}, overrides: { onView?: (view: DebugView) => void; live?: Record<string, unknown>; reading?: NovelDebug | null; events?: Array<{ at: string; topic: string; payload: unknown }>; onNotice?: (message: string) => void } = {}) => render(
    <DebugPanel
      t={t}
      view={{ ...DEFAULT_DEBUG_VIEW, open: true, ...view }}
      onView={overrides.onView ?? (() => undefined)}
      scope={{ sessionId: "ses_1", resourceId: "res_1", page: "comic" }}
      live={overrides.live ?? { page: "comic", position: "第 3/6 页", apiKey: secretKey, image: dataUrl }}
      reading={overrides.reading}
      events={overrides.events ?? []}
      version={0}
      onNotice={overrides.onNotice ?? (() => undefined)}
    />,
  );
  const report = (lastRun: unknown) => ({
    generatedAt: "2026-10-01T08:00:00.000Z", scope: { resourceId: "res_1" }, model: { id: "model-1", name: "合成模型" }, tools: [{ id: "library.search", description: "x" }], budget: { chars: 1000 }, lastRun,
  });

  it("asks the host once for the scope, shows the live values with credentials and pictures hidden, and does nothing when closed", async () => {
    const host = installHost({ "debug.context": () => report(null) });
    const closed = mountPanel({ open: false });
    expect(closed.container.firstChild).toBeNull();
    expect(host.of("debug.context")).toHaveLength(0);
    closed.unmount();
    mountPanel();
    await waitFor(() => expect(screen.getByTestId("debug-model")).toBeTruthy());
    expect(host.of("debug.context")[0]!.input).toEqual({ sessionId: "ses_1", resourceId: "res_1", page: "comic" });
    const body = screen.getByTestId("debug-body-current").textContent ?? "";
    expect(body).toContain("第 3/6 页");
    expect(body).toContain("library.search");
    expect(body).not.toContain(secretKey);
    expect(body).toContain("[已隐去]");
    // A picture is shown by size and hash, never as its bytes.
    expect(body).not.toContain("AAAAAAAAAA");
    expect(body).toMatch(/\[图像 \d+ 字符 #[0-9a-f]{8}\]/);
  });

  it("shows where the novel reader's position came from, the read ranges and the part's source file, which the reading area no longer shows (A-63)", async () => {
    installHost({ "debug.context": () => report(null) });
    mountPanel({}, { reading: novelDebugOf({ restoredFrom: "progress", restoredRange: { start: 4 } }, [{ start: 0, end: 4 }], { sourceHref: "OEBPS/ch2.xhtml" }) });
    await waitFor(() => expect(screen.getByTestId("debug-reading")).toBeTruthy());
    const row = screen.getByTestId("debug-reading");
    expect(row.getAttribute("data-restored")).toBe("progress");
    expect(row.getAttribute("data-offset")).toBe("4");
    expect(screen.getByTestId("debug-reading-restored").textContent).toBe(`${t("reading.restored")} · ${t("reading.restoredOffset", { offset: 4 })}`);
    expect(screen.getByTestId("debug-reading-ranges").textContent).toBe(t("reading.rangeRead", { count: 1 }));
    expect(screen.getByTestId("debug-reading-part").textContent).toBe(t("reading.partSource", { href: "OEBPS/ch2.xhtml" }));
    cleanup();
    // A book opened at its start has no stored position, no read range and, for a plain text, no source file.
    mountPanel({}, { reading: novelDebugOf(null, undefined, undefined) });
    await waitFor(() => expect(screen.getByTestId("debug-reading")).toBeTruthy());
    expect(screen.getByTestId("debug-reading").getAttribute("data-restored")).toBe("start");
    expect(screen.getByTestId("debug-reading").getAttribute("data-offset")).toBe("0");
    expect(screen.getByTestId("debug-reading-restored").textContent).toBe(t("reading.restoredStart"));
    expect(screen.getByTestId("debug-reading-ranges").textContent).toBe(t("reading.rangeNone"));
    expect(screen.queryByTestId("debug-reading-part")).toBeNull();
    cleanup();
    // Another page has no reading section.
    mountPanel();
    await waitFor(() => expect(screen.getByTestId("debug-model")).toBeTruthy());
    expect(screen.queryByTestId("debug-reading")).toBeNull();
  });

  it("shows what the last task was given, or says no task has run", async () => {
    const lastRun = { runId: "run_1", status: "completed", question: "这一页讲了什么", materials: [{ id: "mat_1" }], notes: [], history: { turns: 2 }, modelId: "model-1", inputTokens: 120, outputTokens: 30, contextText: "当前页文字" };
    installHost({ "debug.context": () => report(lastRun) });
    mountPanel({ tab: "last" });
    await waitFor(() => expect(screen.getByTestId("debug-last")).toBeTruthy());
    const text = screen.getByTestId("debug-last").textContent ?? "";
    expect(text).toContain("这一页讲了什么");
    expect(text).toContain("run_1");
    expect(text).toContain("120 / 30");
    expect(text).toContain("当前页文字");
    cleanup();
    installHost({ "debug.context": () => report(null) });
    mountPanel({ tab: "last" });
    await waitFor(() => expect(screen.getByTestId("debug-last-none")).toBeTruthy());
  });

  it("lists the latest events newest first with their payloads redacted", async () => {
    installHost({ "debug.context": () => report(null) });
    mountPanel({ tab: "events" }, { events: [
      { at: "2026-10-01T08:00:01.000Z", topic: "capture.changed", payload: { id: "cap_1" } },
      { at: "2026-10-01T08:00:02.000Z", topic: "run.changed", payload: { token: "abcdef", note: "保留" } },
    ] });
    await waitFor(() => expect(screen.getByTestId("debug-events")).toBeTruthy());
    const rows = [...screen.getByTestId("debug-events").querySelectorAll("li")].map((row) => row.textContent ?? "");
    expect(rows[0]).toContain("run.changed");
    expect(rows[1]).toContain("capture.changed");
    expect(rows[0]).not.toContain("abcdef");
    expect(rows[0]).toContain("保留");
  });

  it("copies one redacted document, and says so when copying is refused", async () => {
    installHost({ "debug.context": () => report({ runId: "run_1", status: "completed", question: "问题", contextText: `Bearer ${"x".repeat(20)}` }) });
    const written: string[] = [];
    const notices: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { written.push(text); } } });
    mountPanel({}, { onNotice: (message) => notices.push(message) });
    await waitFor(() => expect(screen.getByTestId("debug-model")).toBeTruthy());
    fireEvent.click(screen.getByTestId("debug-copy"));
    await waitFor(() => expect(written).toHaveLength(1));
    const document = JSON.parse(written[0]!) as { page: string; lastRun: { question: string; contextText: string }; current: Record<string, unknown> };
    expect(document.page).toBe("comic");
    expect(document.lastRun.question).toBe("问题");
    expect(written[0]).not.toContain(secretKey);
    expect(written[0]).not.toContain("x".repeat(20));
    expect(document.current.apiKey).toBe("[已隐去]");
    expect(notices).toEqual([t("debug.copied")]);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("denied"); } } });
    fireEvent.click(screen.getByTestId("debug-copy"));
    await waitFor(() => expect(notices).toEqual([t("debug.copied"), t("debug.copyFailed")]));
  });

  it("switches tabs, closes, and is resized with the keyboard within its limits", async () => {
    installHost({ "debug.context": () => report(null) });
    const views: DebugView[] = [];
    mountPanel({}, { onView: (view) => views.push(view) });
    fireEvent.click(screen.getByTestId("debug-tab-events"));
    expect(views.at(-1)).toMatchObject({ tab: "events", open: true });
    fireEvent.keyDown(screen.getByTestId("debug-grip"), { key: "ArrowUp" });
    expect(views.at(-1)!.height).toBe(DEFAULT_DEBUG_VIEW.height + 24);
    cleanup();
    mountPanel({ height: 130 }, { onView: (view) => views.push(view) });
    fireEvent.keyDown(screen.getByTestId("debug-grip"), { key: "ArrowDown" });
    expect(views.at(-1)!.height).toBe(120);
    fireEvent.click(screen.getByTestId("debug-close"));
    expect(views.at(-1)!.open).toBe(false);
  });
});

// ---- settings: pages, quick tasks, records ----------------------------------------------------------------

const quickList = (): QuickTask[] => BUILTIN_QUICK_TASKS.map((task, order) => ({ ...task, id: `qt_${task.builtinKey}`, builtin: true, enabled: true, order }) as QuickTask);

describe("settings pages inside the app (A-49, A-52)", () => {
  const shelfHost = (handlers: Record<string, Handler> = {}) => installHost({
    "works.list": (input) => ({ items: input.kind === "comic" || !input.kind ? [{ id: "wc", title: "合成漫画", author: "合成作者", mediaKind: "comic", shelf: "reading", coverId: null, lastResource: { id: "res_c1", title: "合成漫画", ordinalLabel: null, revisionId: "rev" }, progress: 0, finishedCount: 0, resourceCount: 1, linked: false, createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null }] : [], total: 1, nextCursor: null }),
    "quickTasks.list": () => ({ tasks: quickList() }),
    ...handlers,
  });

  it("opens settings from a shelf, reaches the quick-task page, and goes back to the same shelf", async () => {
    shelfHost();
    render(<App />);
    await openShelf("comic");
    const library = tabTitles()[0]!;
    fireEvent.click(screen.getByTestId("nav-settings"));
    await waitFor(() => expect(screen.getByTestId("settings-nav")).toBeTruthy());
    const first = screen.getByTestId("settings-area").getAttribute("data-page");
    fireEvent.click(screen.getByTestId("settings-nav-quick"));
    await waitFor(() => expect(screen.getByTestId("quick-task-introduce-work")).toBeTruthy());
    expect(screen.getByTestId("settings-nav-quick").getAttribute("aria-current")).toBe("page");
    // The settings are over the workspace and not a tab: the shelf is still in the page under them, and the tabs are the ones there were.
    expect(tabTitles()).toEqual([library]);
    expect(screen.getByTestId("shelf-comic")).toBeTruthy();
    // Back walks the pages that were visited; from the first page it leaves the settings, and the shelf is where it was.
    fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
    await waitFor(() => expect(screen.getByTestId("settings-area").getAttribute("data-page")).toBe(first));
    fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
    await waitFor(() => expect(screen.queryByTestId("settings-nav")).toBeNull());
    expect(screen.getByTestId("shelf-comic")).toBeTruthy();
    expect(screen.getByTestId("workspace-area").getAttribute("data-suspended")).toBe("false");
    expect(tabTitles()).toEqual([library]);
  });

  it("checks a quick task's wording before it can be saved, and sends what was written", async () => {
    const host = shelfHost({ "quickTasks.save": () => ({ id: "qt_new" }) });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("nav-settings")).toBeTruthy());
    fireEvent.click(screen.getByTestId("nav-settings"));
    await waitFor(() => expect(screen.getByTestId("settings-nav-quick")).toBeTruthy());
    fireEvent.click(screen.getByTestId("settings-nav-quick"));
    await waitFor(() => expect(screen.getByTestId("quick-new")).toBeTruthy());
    fireEvent.click(screen.getByTestId("quick-new"));
    const save = () => screen.getByTestId("quick-save") as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    expect(screen.getByTestId("quick-error").textContent).toBe(t("quick.errName"));
    fireEvent.change(screen.getByTestId("quick-name"), { target: { value: "我的任务" } });
    expect(screen.getByTestId("quick-error").textContent).toBe(t("quick.errTemplate"));
    fireEvent.change(screen.getByTestId("quick-template"), { target: { value: "请说说{不存在的位置}" } });
    expect(screen.getByTestId("quick-error").textContent).toContain("不存在的位置");
    expect(save().disabled).toBe(true);
    fireEvent.change(screen.getByTestId("quick-template"), { target: { value: "请说说《{作品}》{当前位置}" } });
    expect(screen.queryByTestId("quick-error")).toBeNull();
    for (const page of ["library", "work", "novel", "comic", "video", "chat"]) fireEvent.click(screen.getByTestId(`quick-page-${page}`));
    expect(screen.getByTestId("quick-error").textContent).toBe(t("quick.errPages"));
    fireEvent.click(screen.getByTestId("quick-page-comic"));
    expect(save().disabled).toBe(false);
    fireEvent.click(save());
    await waitFor(() => expect(host.of("quickTasks.save")).toHaveLength(1));
    expect(host.of("quickTasks.save")[0]!.input).toEqual({ name: "我的任务", template: "请说说《{作品}》{当前位置}", pages: ["comic"], includeFrame: false, sendMode: "send", enabled: true });
  });

  it("states every reason a draft cannot be saved, and accepts a good one", () => {
    const good = { name: "n", template: "{作品}", pages: ["comic"] as never, includeFrame: false, sendMode: "send" as const, enabled: true };
    expect(draftProblem(t, good)).toBeNull();
    expect(draftProblem(t, { ...good, name: "  " })).toBe(t("quick.errName"));
    expect(draftProblem(t, { ...good, template: "" })).toBe(t("quick.errTemplate"));
    expect(draftProblem(t, { ...good, template: "{甲}{乙}" })).toBe(t("quick.errUnknown", { names: "甲、乙" }));
    expect(draftProblem(t, { ...good, pages: [] })).toBe(t("quick.errPages"));
  });

  it("asks the records list for exactly the filters chosen, pages in the host, and restores a deleted note", async () => {
    const record = (id: string, patch: Record<string, unknown> = {}) => ({ kind: "note", id, title: `笔记 ${id}`, preview: "", at: "2026-10-01T08:00:00.000Z", deleted: false, workId: "wc", workTitle: "合成漫画", mediaKind: "comic", resourceId: "res_c1", resourceTitle: "合成漫画", tags: [], stage: null, audioState: null, durationMs: null, hasSource: false, ...patch });
    const host = shelfHost({
      "records.list": (input) => ({ total: input.deleted ? 1 : 2, items: input.deleted ? [record("n_gone", { deleted: true })] : [record("n1"), record("n2")] }),
      "notes.undelete": () => ({}),
    });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("nav-note")).toBeTruthy());
    // The notes and recordings are managed from the notes view of the sidebar (A-101), in a tab of the context.
    fireEvent.click(screen.getByTestId("nav-note"));
    fireEvent.click(await screen.findByTestId("sidebar-manage"));
    await waitFor(() => expect(screen.getByTestId("record-n1")).toBeTruthy());
    expect(screen.getByTestId("records-tab").getAttribute("data-type")).toBe("note");
    const last = () => host.of("records.list").at(-1)!.input;
    expect(last()).toEqual({ type: "all", limit: 30, offset: 0 });
    fireEvent.change(screen.getByTestId("records-kind"), { target: { value: "comic" } });
    await waitFor(() => expect(last()).toMatchObject({ mediaKind: "comic" }));
    // Choosing a recording state means recordings.
    fireEvent.change(screen.getByTestId("records-state"), { target: { value: "failed" } });
    await waitFor(() => expect(last()).toMatchObject({ type: "recording", state: "failed", mediaKind: "comic" }));
    fireEvent.change(screen.getByTestId("records-state"), { target: { value: "" } });
    fireEvent.change(screen.getByTestId("records-type"), { target: { value: "note" } });
    await waitFor(() => expect(last()).toMatchObject({ type: "note" }));
    expect((screen.getByTestId("records-state") as HTMLSelectElement).disabled).toBe(true);
    // Typing waits a moment, then asks once with the text.
    const before = host.of("records.list").length;
    fireEvent.change(screen.getByTestId("records-search"), { target: { value: "合成" } });
    await waitFor(() => expect(last()).toMatchObject({ q: "合成", offset: 0 }));
    expect(host.of("records.list").length).toBe(before + 1);
    // The deleted view lists hidden notes and brings one back.
    fireEvent.click(screen.getByTestId("records-deleted"));
    await waitFor(() => expect(screen.getByTestId("record-n_gone")).toBeTruthy());
    expect(last()).toMatchObject({ deleted: true, type: "note" });
    expect(screen.getByTestId("record-n_gone").getAttribute("data-deleted")).toBe("true");
    fireEvent.click(screen.getByTestId("record-restore-n_gone"));
    await waitFor(() => expect(host.of("notes.undelete")).toHaveLength(1));
    expect(host.of("notes.undelete")[0]!.input).toEqual({ objectId: "n_gone" });
  });

  it("returns from a note to the page it was opened from: the work's records, or the records list", async () => {
    shelfHost({
      "works.get": () => ({ id: "wc", title: "合成漫画", originalTitle: "合成漫画", author: "合成作者", mediaKind: "comic", fields: {}, override: { fields: {}, locked: [], cleared: [] }, links: [], snapshots: [], coverState: "auto", coverCount: 0, resources: [{ id: "res_c1", title: "漫画一", kind: "comic", ordinalLabel: null, available: true }] }),
      "notes.list": (input) => (input.resourceId === "res_c1" ? [{ objectId: "obj_n1", title: "作品里的笔记", preview: "正文" }] : []),
      "notes.get": () => ({ objectId: "obj_n1", revision: 1, title: "作品里的笔记", tags: [], document: { blocks: [] } }),
      "records.list": () => ({ items: [{ kind: "note", id: "obj_n1", title: "作品里的笔记", preview: "正文", at: "2026-01-01T00:00:00.000Z", deleted: false, workId: "wc", workTitle: "合成漫画", mediaKind: "comic", resourceId: "res_c1", resourceTitle: "漫画一", tags: [], stage: null, audioState: null, durationMs: null, hasSource: false }], total: 1 }),
    });
    render(<App />);
    await openShelf("comic");
    await openWorkPage("open-res_c1");
    await waitFor(() => expect(screen.getByTestId("detail-tab-records")).toBeTruthy());
    fireEvent.click(screen.getByTestId("detail-tab-records"));
    await waitFor(() => expect(screen.getByTestId("detail-note-obj_n1")).toBeTruthy());
    const before = tabTitles();
    fireEvent.click(screen.getByTestId("detail-note-obj_n1"));
    // A note is a tab of its own, and the work's page stays where it was in the tab it is in; closing the note is the way back.
    await waitFor(() => expect(tabTitles().length).toBe(before.length + 1));
    expect(focusedTitle()).not.toBe(before[0]);
    closeFocusedTab();
    await waitFor(() => expect(focusedTitle()).toBe(before[0]));
    expect(screen.getByTestId("page-work")).toBeTruthy();
    expect(tabTitles()).toEqual(before);
    expect(screen.queryByTestId("settings-nav")).toBeNull();

    // From the notes' management tab, the way back is that tab.
    fireEvent.click(screen.getByTestId("nav-note"));
    fireEvent.click(await screen.findByTestId("sidebar-manage"));
    await waitFor(() => expect(screen.getByTestId("record-open-obj_n1")).toBeTruthy());
    const inRecords = tabTitles();
    expect(focusedTitle()).toBe("笔记管理");
    fireEvent.click(screen.getByTestId("record-open-obj_n1"));
    await waitFor(() => expect(tabTitles().length).toBe(inRecords.length + 1));
    closeFocusedTab();
    await waitFor(() => expect(tabTitles()).toEqual(inRecords));
    expect(focusedTitle()).toBe("笔记管理");
    expect(screen.getByTestId("records-tab").getAttribute("data-type")).toBe("note");
  });

  it("leaves the pages that need a module out of the navigation, keeps modules and logs reachable, and has no records page among the settings", async () => {
    shelfHost({ "workspace.get": () => ({ uiFacets: ["library", "settings", "comic"], sessions: [], runs: [], notes: [], resources: [], shell: DEFAULT_SHELL_PREFERENCE }) });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("nav-settings")).toBeTruthy());
    fireEvent.click(screen.getByTestId("nav-settings"));
    await waitFor(() => expect(screen.getByTestId("settings-nav")).toBeTruthy());
    for (const page of ["general", "library", "modules", "logs"]) expect(screen.getByTestId(`settings-nav-${page}`)).toBeTruthy();
    for (const page of ["models", "quick", "usage", "recording", "sources", "records"]) expect(screen.queryByTestId(`settings-nav-${page}`)).toBeNull();
    // The records are the views of the conversations and the notes (A-101): a window without those modules has no entry for them, and one with them has.
    fireEvent.click(screen.getByTestId("nav-home"));
    await waitFor(() => expect(screen.queryByTestId("settings-nav")).toBeNull());
    expect(screen.queryByTestId("nav-note")).toBeNull();
    expect(screen.queryByTestId("nav-conversation")).toBeNull();
    expect(screen.getByTestId("nav-comic")).toBeTruthy();
  });
});
