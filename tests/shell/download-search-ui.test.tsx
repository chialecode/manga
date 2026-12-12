/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AcquisitionSearchResult, AcquisitionSourceDescriptor } from "@manga/contracts/acquisition-source";
import { createTranslator } from "@manga/i18n";
import { DownloadsPage } from "../../apps/desktop/src/renderer/pages/downloads/downloads-page.tsx";
import { applyLocalFacets, INITIAL_LOCAL_FACETS } from "../../apps/desktop/src/renderer/pages/downloads/search-view.tsx";
import { WorkHome } from "../../apps/desktop/src/renderer/pages/work-home.tsx";
import { createOpeners } from "../../apps/desktop/src/renderer/workspace/openers.ts";
import type { WorkDetail } from "../../apps/desktop/src/renderer/lib/works.ts";

const i18n = createTranslator("zh-CN");

const DMHY_DESCRIPTOR: AcquisitionSourceDescriptor = {
  ref: "manga.source-dmhy/dmhy",
  pluginId: "manga.source-dmhy",
  sourceId: "dmhy",
  name: "动漫花园（DMHY）",
  description: "动漫花园",
  adapter: "html-table@1",
  defaultBaseUrl: "https://share.dmhy.org",
  baseUrl: "https://share.dmhy.org",
  customBaseUrl: null,
  allowCustomBaseUrl: true,
  hosts: ["share.dmhy.org"],
  filters: {
    category: {
      param: "sort_id",
      default: "0",
      mediaDefaults: { video: "2", comic: "3", novel: "0" },
      options: [
        { value: "0", label: "全部" },
        { value: "2", label: "动画" },
        { value: "31", label: "季度全集", batch: true },
        { value: "3", label: "漫画" },
      ],
    },
    order: {
      param: "order",
      default: "date-desc",
      options: [
        { value: "date-desc", label: "最新发布" },
        { value: "rel", label: "相关度" },
      ],
    },
    team: { param: "team_id", label: "字幕组" },
  },
};

const SAMPLE_RESULT: AcquisitionSearchResult = {
  sourceRef: DMHY_DESCRIPTOR.ref,
  sourceName: DMHY_DESCRIPTOR.name,
  query: "学生会也有洞",
  page: 1,
  hasNextPage: true,
  browseUrl: "https://share.dmhy.org/topics/list?keyword=%E5%AD%A6%E7%94%9F%E4%BC%9A%E4%B9%9F%E6%9C%89%E6%B4%9E&sort_id=2",
  fetchedAt: "2026-12-12T10:30:00.000Z",
  cached: false,
  items: [
    {
      id: "1111111111111111111111111111111111111111",
      sourceRef: DMHY_DESCRIPTOR.ref,
      title: "[桜都字幕组] 学生会也有洞 [01][1080p][简繁日内封][MKV]",
      magnet: "magnet:?xt=urn:btih:1111111111111111111111111111111111111111",
      infoHash: "1111111111111111111111111111111111111111",
      detailUrl: "https://share.dmhy.org/topics/view/680001.html",
      publishedAt: "2026-12-12T10:30:00.000Z",
      publishedLabel: "2026/12/12 18:30",
      categoryId: "2",
      categoryLabel: "动画",
      teamId: "641",
      teamName: "桜都字幕组",
      sizeText: "512MB",
      sizeBytes: 512 * 1024 ** 2,
      seeders: 120,
      leechers: 15,
      completed: 800,
      uploader: "sakurato",
      facets: {
        fansub: "桜都字幕组",
        resolution: "1080P",
        subtitles: ["bilingual", "chs", "cht", "softsub"],
        container: "MKV",
        tags: ["HEVC", "10bit"],
        isBatch: false,
        episode: 1,
        normalizedTitle: "[桜都字幕组] 学生会也有洞 [01][1080p][简繁日内封][mkv] 桜都字幕组",
        normalizedTitleTrad: "[桜都字幕組] 學生會也有洞 [01][1080p][簡繁日內封][mkv] 桜都字幕組",
      },
    },
    {
      id: "2222222222222222222222222222222222222222",
      sourceRef: DMHY_DESCRIPTOR.ref,
      title: "[LoliHouse] 學生會也有洞 [02][2160P][繁中][MP4]",
      magnet: "magnet:?xt=urn:btih:2222222222222222222222222222222222222222",
      infoHash: "2222222222222222222222222222222222222222",
      detailUrl: "https://share.dmhy.org/topics/view/680002.html",
      publishedAt: "2026-12-12T11:30:00.000Z",
      publishedLabel: "2026/12/12 19:30",
      categoryId: "2",
      categoryLabel: "动画",
      teamId: "303",
      teamName: "LoliHouse",
      sizeText: "1.5GB",
      sizeBytes: Math.round(1.5 * 1024 ** 3),
      seeders: 0,
      leechers: 2,
      completed: 50,
      uploader: "lolihouse",
      facets: {
        fansub: "LoliHouse",
        resolution: "2160P",
        subtitles: ["cht"],
        container: "MP4",
        tags: ["BDRip"],
        isBatch: false,
        episode: 2,
        normalizedTitle: "[lolihouse] 学生会也有洞 [02][2160p][繁中][mp4] lolihouse",
        normalizedTitleTrad: "[lolihouse] 學生會也有洞 [02][2160p][繁中][mp4] lolihouse",
      },
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("downloads search UI and work homepage jump-to-search", () => {
  it("guides the user to plugin settings when no acquisition source plugin is enabled", async () => {
    const onOpenSettings = vi.fn();
    (window as unknown as { manga: unknown }).manga = {
      command: async ({ commandId }: { commandId: string }) => {
        if (commandId === "acquisition.list") return { status: "ok", value: { engine: { available: true, running: true, engineId: "builtin.rqbit", state: "running", reason: null }, jobs: [] } };
        if (commandId === "library.paths.list") return { status: "ok", value: { paths: [] } };
        if (commandId === "acquisition.sources") return { status: "ok", value: { sources: [] } };
        return { status: "ok", value: {} };
      },
    };
    render(<DownloadsPage t={i18n.t} onOpenSettings={onOpenSettings} onError={vi.fn()} onNotice={vi.fn()} />);
    fireEvent.click(screen.getByTestId("downloads-view-search"));
    await waitFor(() => expect(screen.getByTestId("download-search-no-sources")).toBeTruthy());
    fireEvent.click(screen.getByTestId("download-search-open-plugins"));
    expect(onOpenSettings).toHaveBeenCalledWith("plugins");
  });

  it("consumes work launch payload, supports candidate switching, local smart facets, server team filter, and 1-click download", async () => {
    const searchCalls: Array<Record<string, unknown>> = [];
    const addCalls: Array<Record<string, unknown>> = [];
    const openExternal = vi.fn(async () => true);

    (window as unknown as { manga: unknown }).manga = {
      openExternal,
      command: async ({ commandId, input }: { commandId: string; input: Record<string, unknown> }) => {
        if (commandId === "acquisition.list") return { status: "ok", value: { engine: { available: true, running: true, engineId: "builtin.rqbit", state: "running", reason: null }, jobs: [] } };
        if (commandId === "library.paths.list") return { status: "ok", value: { paths: [{ id: "path-video", path: "/library/anime", mediaKind: "video", reachable: true }] } };
        if (commandId === "acquisition.sources") return { status: "ok", value: { sources: [DMHY_DESCRIPTOR] } };
        if (commandId === "acquisition.search") {
          searchCalls.push(input);
          if (input.query === "challenge-me") {
            return {
              status: "error",
              error: {
                code: "PROVIDER_UNAVAILABLE",
                message: "challenge",
                details: { reason: "site-challenge", browseUrl: "https://share.dmhy.org/topics/list?keyword=challenge-me" },
              },
            };
          }
          return { status: "ok", value: SAMPLE_RESULT };
        }
        if (commandId === "acquisition.add") {
          addCalls.push(input);
          return {
            status: "ok",
            value: {
              job: {
                id: "job-1", name: "ep01", state: "metadata", pausedReason: null, stage: null, error: null, infoHash: null,
                pathId: "path-video", subdir: "学生会也有洞", budget: {}, totalBytes: 0, selectedBytes: 0, downloadedBytes: 0, uploadedBytes: 0,
                speeds: { down: 0, up: 0, peers: 0 }, counts: { files: 0, selected: 0, published: 0, imported: 0, skipped: 0, failed: 0 },
                seeding: { enabled: false, active: false, ratio: 0, upKbps: 0, possible: false }, createdAt: "", updatedAt: "", finishedAt: null,
              },
            },
          };
        }
        return { status: "ok", value: {} };
      },
    };

    const onNotice = vi.fn();
    render(
      <DownloadsPage
        t={i18n.t}
        launch={{
          n: 1,
          view: "search",
          query: "学生会也有洞",
          candidates: ["学生会也有洞", "學生會也有洞", "生徒会にも穴はある！"],
          workId: "work-1",
          workTitle: "学生会也有洞",
          mediaKind: "video",
          ownedOrdinals: [1],
        }}
        onOpenSettings={vi.fn()}
        onError={vi.fn()}
        onNotice={onNotice}
      />,
    );

    // Auto-searched with video default category sort_id=2 and displayed both results + owned/missing badges.
    await waitFor(() => expect(screen.getAllByTestId("download-search-item")).toHaveLength(2));
    expect(searchCalls[0]).toMatchObject({ sourceRef: DMHY_DESCRIPTOR.ref, query: "学生会也有洞", category: "2", page: 1 });
    expect(screen.getByTestId("download-search-owned")).toBeTruthy();
    expect(screen.getByTestId("download-search-missing")).toBeTruthy();

    // Client-side smart facet filtering runs with zero extra server requests.
    const callsBeforeFacet = searchCalls.length;
    fireEvent.click(screen.getByTestId("download-search-facet-seeded"));
    expect(screen.getAllByTestId("download-search-item")).toHaveLength(1);
    expect(searchCalls).toHaveLength(callsBeforeFacet);
    fireEvent.click(screen.getByTestId("download-search-clear-facets"));
    expect(screen.getAllByTestId("download-search-item")).toHaveLength(2);

    // Clicking a result fansub tag triggers server-side team_id filtering.
    fireEvent.click(screen.getAllByTestId("download-search-item-team")[0]!);
    await waitFor(() => expect(searchCalls.at(-1)).toMatchObject({ teamId: "641", page: 1 }));
    expect(screen.getByTestId("download-search-active-team")).toBeTruthy();

    // Clicking a candidate title switches query immediately.
    const candidateButtons = screen.getAllByTestId("download-search-candidate");
    fireEvent.click(candidateButtons[2]!);
    await waitFor(() => expect(searchCalls.at(-1)).toMatchObject({ query: "生徒会にも穴はある！", page: 1 }));

    // 1-click Download calls acquisition.add with the item magnet, suggested work subdir, and Schema v22 work/source linking.
    fireEvent.click(screen.getAllByTestId("download-search-add")[0]!);
    await waitFor(() => expect(addCalls).toHaveLength(1));
    expect(addCalls[0]).toEqual({
      magnet: SAMPLE_RESULT.items[0]!.magnet,
      pathId: "path-video",
      subdir: "学生会也有洞",
      workId: "work-1",
      sourceId: DMHY_DESCRIPTOR.ref,
      externalRef: SAMPLE_RESULT.items[0]!.id,
      externalUrl: SAMPLE_RESULT.items[0]!.detailUrl,
    });
    expect(onNotice).toHaveBeenCalled();

    // Cloudflare challenge error surfaces browser handoff button without bypassing.
    fireEvent.change(screen.getByTestId("download-search-input"), { target: { value: "challenge-me" } });
    fireEvent.submit(screen.getByTestId("download-search-form"));
    await waitFor(() => expect(screen.getByTestId("download-search-open-browser")).toBeTruthy());
    fireEvent.click(screen.getByTestId("download-search-open-browser"));
    expect(openExternal).toHaveBeenCalledWith("https://share.dmhy.org/topics/list?keyword=challenge-me");
  });

  it("renders a 1-click search button on WorkHome and passes candidates, mediaKind, and owned ordinals", async () => {
    const workDetail: WorkDetail = {
      id: "work-anime-1",
      title: "学生会也有洞",
      originalTitle: "学生会也有洞",
      author: null,
      mediaKind: "video",
      shelf: "reading",
      coverId: null,
      coverWidth: null,
      coverHeight: null,
      resourceCount: 1,
      outsideCount: 0,
      noteCount: 0,
      progress: { percent: 0, completion: "new", lastInteractionAt: null },
      lastResource: null,
      fields: {
        titleOriginal: { value: "生徒会にも穴はある！", source: "online", policy: "provider", candidates: [] },
      },
      override: { fields: {}, locked: [], cleared: [] },
      links: [],
      snapshots: [],
      coverState: "none",
      coverCount: 0,
      resources: [
        {
          id: "res-1", title: "第 1 话", kind: "video", ordinalLabel: "第 1 话", ordinalNumber: 1, ordinalType: "episode",
          revisionId: "rev-1", progress: { percent: 0, completion: "new", locator: null, lastInteractionAt: null, contextId: null, contextName: null },
          unit: null, total: 0, available: true, outside: false,
        },
      ],
      suggestedQuery: "学生会也有洞",
      searchCandidates: ["学生会也有洞", "學生會也有洞", "生徒会にも穴はある！"],
      linkedSource: {
        providerId: "bangumi", externalId: "12345", namespace: "bangumi:subject", fetchedAt: null, detached: false,
        sourceUrl: null, rating: null, episodeCount: 12, relatedCount: 0, aliases: ["生穴"], episodes: [], infobox: [],
      },
    };
    (window as unknown as { manga: unknown }).manga = {
      command: async ({ commandId }: { commandId: string }) => {
        if (commandId === "works.get") return { status: "ok", value: workDetail };
        if (commandId === "covers.list") return { status: "ok", value: { covers: [] } };
        if (commandId === "notes.list") return { status: "ok", value: { items: [] } };
        if (commandId === "records.list") return { status: "ok", value: { items: [], total: 0 } };
        if (commandId === "metadata.related") return { status: "ok", value: { workId: workDetail.id, source: null, relations: [], similar: [] } };
        if (commandId === "metadata.characters") return { status: "ok", value: { workId: workDetail.id, characters: [], staff: [] } };
        if (commandId === "workFolders.forWork") return { status: "ok", value: { folders: [] } };
        return { status: "ok", value: {} };
      },
    };

    const onSearchDownload = vi.fn();
    render(
      <WorkHome
        t={i18n.t}
        workId={workDetail.id}
        facets={new Set(["acquisition", "metadata"])}
        formatDate={(value) => String(value)}
        onBack={vi.fn()}
        onOpenResource={vi.fn()}
        onOpenNote={vi.fn()}
        onOpenWork={vi.fn()}
        onSearchDownload={onSearchDownload}
        onChanged={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
      />,
    );

    const btn = await screen.findByTestId("work-search-download");
    fireEvent.click(btn);
    expect(onSearchDownload).toHaveBeenCalledWith({
      view: "search",
      query: "学生会也有洞",
      candidates: ["学生会也有洞", "學生會也有洞", "生徒会にも穴はある！", "生穴"],
      workId: "work-anime-1",
      workTitle: "学生会也有洞",
      mediaKind: "video",
      ownedOrdinals: [1],
    });
  });

  it("preserves active search state and workContext on plain { tab: 'search' } navigation and consumes one-shot launch payloads", async () => {
    const navigate = vi.fn();
    const launch = vi.fn();
    const focusTab = vi.fn();
    const open = vi.fn();
    const existingTab = { id: "tab-dl", kind: "downloads", target: { tab: "search" } };
    const openers = createOpeners(() => ({
      controller: {
        tabsOf: () => [existingTab],
        navigate,
        launch,
        focusTab,
        open,
      } as never,
      t: i18n.t,
      setError: vi.fn(),
      setNotice: vi.fn(),
      setOpenBlock: vi.fn(),
      reviewRecording: vi.fn(),
      switchContext: vi.fn(async () => undefined),
      conversationsChanged: vi.fn(),
      changed: vi.fn(),
      newProject: vi.fn(),
      enterSettings: vi.fn(),
      leaveSettings: vi.fn(),
      openSearch: vi.fn(),
      showInDock: vi.fn(),
    }));

    // Plain sidebar/tab click `{ tab: "search" }` must NOT emit a blank launch payload.
    openers.downloads({ tab: "search" });
    expect(launch).not.toHaveBeenCalled();
    expect(focusTab).toHaveBeenCalledWith("tab-dl");

    // WorkHome jump DOES emit a launch payload without overwriting task-list `target.workId`.
    openers.downloads({ view: "search", query: "学生会也有洞", workId: "work-1" });
    expect(launch).toHaveBeenCalledWith("tab-dl", { view: "search", query: "学生会也有洞", workId: "work-1" });
    expect(navigate).not.toHaveBeenCalled();

    // Verify DownloadsPage consumes launch once, ignores empty launch payloads, and does not replay on tasks -> search remount.
    const searchCalls: Array<Record<string, unknown>> = [];
    const addCalls: Array<Record<string, unknown>> = [];
    (window as unknown as { manga: unknown }).manga = {
      command: async ({ commandId, input }: { commandId: string; input: Record<string, unknown> }) => {
        if (commandId === "acquisition.list") return { status: "ok", value: { engine: { available: true, running: true, engineId: "builtin.rqbit", state: "running", reason: null }, jobs: [] } };
        if (commandId === "library.paths.list") return { status: "ok", value: { paths: [{ id: "path-video", path: "/library/anime", mediaKind: "video", reachable: true }] } };
        if (commandId === "acquisition.sources") return { status: "ok", value: { sources: [DMHY_DESCRIPTOR] } };
        if (commandId === "acquisition.search") { searchCalls.push(input); return { status: "ok", value: SAMPLE_RESULT }; }
        if (commandId === "acquisition.add") { addCalls.push(input); return { status: "ok", value: { job: { id: "job-1" } } }; }
        return { status: "ok", value: {} };
      },
    };

    const consumed: number[] = [];
    const initialLaunch = {
      n: 1,
      view: "search" as const,
      query: "学生会也有洞",
      candidates: ["学生会也有洞", "學生會也有洞"],
      workId: "work-1",
      workTitle: "学生会也有洞",
      mediaKind: "video" as const,
      ownedOrdinals: [1],
    };
    const view = render(
      <DownloadsPage
        t={i18n.t}
        tab="search"
        launch={initialLaunch}
        onConsumeLaunch={(n) => consumed.push(n)}
        onOpenSettings={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
      />,
    );

    await waitFor(() => expect(searchCalls).toHaveLength(1));
    expect(consumed).toEqual([1]);

    // An empty `{ view: "search" }` launch must NOT wipe query or workContext.
    view.rerender(
      <DownloadsPage
        t={i18n.t}
        tab="search"
        launch={{ n: 2, view: "search" }}
        onConsumeLaunch={(n) => consumed.push(n)}
        onOpenSettings={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
      />,
    );
    expect((screen.getByTestId("download-search-input") as HTMLInputElement).value).toBe("学生会也有洞");
    expect(screen.getByTestId("download-search-owned")).toBeTruthy();

    // 1-click Download still carries `workId: "work-1"`.
    fireEvent.click(screen.getAllByTestId("download-search-add")[0]!);
    await waitFor(() => expect(addCalls).toHaveLength(1));
    expect(addCalls[0]).toMatchObject({ workId: "work-1" });

    // Simulate parent clearing consumed launch (`launch={null}`), switching to Tasks and back to Search: no replay!
    view.rerender(
      <DownloadsPage
        t={i18n.t}
        tab="tasks"
        launch={null}
        onConsumeLaunch={(n) => consumed.push(n)}
        onOpenSettings={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
      />,
    );
    view.rerender(
      <DownloadsPage
        t={i18n.t}
        tab="search"
        launch={null}
        onConsumeLaunch={(n) => consumed.push(n)}
        onOpenSettings={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("download-search-input")).toBeTruthy());
    expect(searchCalls).toHaveLength(1);
  });

  it("matches Simplified and Traditional Chinese bidirectionally in local facet keyword filtering", () => {
    // Simplified title matched by Traditional keyword, and Traditional title matched by Simplified keyword.
    const tradQuery = applyLocalFacets(SAMPLE_RESULT.items, { ...INITIAL_LOCAL_FACETS, keyword: "學生會也有洞" });
    expect(tradQuery).toHaveLength(2);
    const simpQuery = applyLocalFacets(SAMPLE_RESULT.items, { ...INITIAL_LOCAL_FACETS, keyword: "学生会也有洞" });
    expect(simpQuery).toHaveLength(2);
  });
});
