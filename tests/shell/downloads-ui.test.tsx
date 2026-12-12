/** @vitest-environment jsdom */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import { DownloadsPage } from "../../apps/desktop/src/renderer/pages/downloads/downloads-page.tsx";
import { SettingsDownloadsPage } from "../../apps/desktop/src/renderer/pages/settings/downloads-page.tsx";
import { HASH, MAGNET, addLibrary, boot, emit, engineLog, jobOf, stage, until, type Rig } from "../helpers/acquisition-app.ts";
import { bridgeToApp } from "../helpers/ui-host.ts";

const i18n = createTranslator("zh-CN");
const rigs: Rig[] = [];
const disposers: Array<() => void> = [];
afterEach(() => { cleanup(); while (disposers.length) disposers.pop()!(); while (rigs.length) { try { rigs.pop()!.app.close(); } catch { /* closed */ } } });

const chapter = (title: string) => `${title}\n\n${"这是用于下载页测试的一段合成文字。".repeat(20)}\n`;
const FILES = [
  { path: "季卷/第1话.txt", text: chapter("第一话") },
  { path: "季卷/第2话.txt", text: chapter("第二话") },
  { path: "季卷/说明.nfo", text: "not a book" },
];

async function mount(options: {
  engine?: boolean;
  library?: boolean;
  acquisition?: Parameters<typeof boot>[0] extends infer O ? (O extends { acquisition?: infer A } ? A : never) : never;
  filter?: "all" | "active" | "queued" | "paused" | "seeding" | "done" | "problem";
  workId?: string | null;
} = {}) {
  const rig = await boot({ acquisition: options.acquisition });
  rigs.push(rig);
  if (options.engine === false) rig.fake!.available = false;
  const library = options.library === false ? null : await addLibrary(rig);
  const queue: string[] = [];
  const pick = vi.fn(async () => { const next = queue.shift(); return next ? { pathHandle: rig.app.registerPath("file", next), name: path.basename(next), mode: "file" as const } : null; });
  const stashAttachment = vi.fn(async (input: { name: string; mimeType: string; bytes: Uint8Array }) => {
    const dir = library?.dir ?? rig.profileRoot;
    const file = path.join(dir, `stashed-${Date.now()}-${input.name}`);
    fs.writeFileSync(file, Buffer.from(input.bytes));
    return { pathHandle: rig.app.registerPath("file", file), name: input.name, size: input.bytes.byteLength };
  });
  const bridge = bridgeToApp(rig, { pick, stashAttachment });
  disposers.push(bridge.dispose);
  const errors: string[] = [];
  const notices: string[] = [];
  const openSettings = vi.fn();
  const openResource = vi.fn();
  const openWork = vi.fn();
  render(
    <DownloadsPage
      t={i18n.t}
      filter={options.filter}
      workId={options.workId}
      onOpenSettings={openSettings}
      onOpenResource={openResource}
      onOpenWork={openWork}
      onError={(message) => errors.push(message)}
      onNotice={(message) => notices.push(message)}
    />,
  );
  await screen.findByTestId("page-downloads");
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  return { rig, library, errors, notices, openSettings, openResource, openWork, offerFile: (file: string) => queue.push(file) };
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const text = (id: string) => screen.getByTestId(id).textContent ?? "";

async function openAddModal() {
  click("downloads-add");
  await screen.findByTestId("downloads-add-modal");
}

async function addByMagnet(h: Mounted, n: number): Promise<string> {
  await openAddModal();
  fireEvent.change(screen.getByTestId("downloads-add-magnet"), { target: { value: MAGNET(HASH(n)) } });
  fireEvent.change(screen.getByTestId("downloads-add-subdir"), { target: { value: "下载" } });
  await waitFor(() => expect((screen.getByTestId("downloads-add-submit") as HTMLButtonElement).disabled).toBe(false));
  click("downloads-add-submit");
  const row = await until(() => h.rig.app.store.sqlite.prepare("SELECT id FROM acquisition_jobs ORDER BY created_at DESC, rowid DESC LIMIT 1").get() as { id: string } | undefined, (value) => Boolean(value), 10_000, "the job to be added") as { id: string };
  await screen.findByTestId(`download-${row.id}`);
  return row.id;
}

async function metadata(h: Mounted, jobId: string, n: number, files = FILES) {
  await emit(h.rig, "acq.metadata", {
    jobId,
    infoHash: HASH(n),
    name: "季卷",
    totalLength: files.reduce((s, f) => s + Buffer.byteLength(f.text), 0),
    pieceLength: 16384,
    files: files.map((file, index) => ({ index, path: file.path, length: Buffer.byteLength(file.text) })),
  });
  await screen.findByTestId(`download-${jobId}-files`);
}

describe("the downloads page", () => {
  it("says when the built-in engine is missing and offers nothing to start until a library path exists", async () => {
    const h = await mount({ engine: false, library: false });
    expect(text("downloads-engine")).toContain("引擎缺失");
    expect(text("downloads-engine-missing")).toContain("文件不完整");
    expect(screen.queryByTestId("downloads-open-plugins")).toBeNull();
    expect(text("downloads-add-no-path")).toContain("添加一个资源库路径");
    expect(text("downloads-empty")).toContain("还没有下载");
    expect(text("downloads-legal")).toContain("有权获取");
    click("downloads-open-library");
    expect(h.openSettings).toHaveBeenCalledWith("library");
    click("downloads-speed-pill");
    expect(h.openSettings).toHaveBeenCalledWith("downloads");
    await openAddModal();
    expect((screen.getByTestId("downloads-add-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(h.errors).toEqual([]);
  });

  it("separates choosing (folder-tree + smart presets) from downloading (clean compact row without choosing clutter)", async () => {
    const h = await mount();
    expect(text("downloads-engine")).toContain("引擎就绪");
    const jobId = await addByMagnet(h, 1);
    expect(text(`download-${jobId}-state`)).toBe("解析元数据");
    expect(text(`download-${jobId}-name`)).toContain("正在获取种子信息");
    // The source is not shown anywhere on the page.
    expect(document.body.textContent).not.toContain("SECRETKEY123");

    const animeFiles = [
      { path: "番剧/正片/EP01.mkv", text: chapter("ep1") },
      { path: "番剧/正片/EP01.ass", text: chapter("sub1") },
      { path: "番剧/SP/NCOP.mkv", text: chapter("ncop") },
      { path: "番剧/Fonts/font.ttf", text: "font" },
    ];
    await metadata(h, jobId, 1, animeFiles);
    await waitFor(() => expect(text(`download-${jobId}-state`)).toBe("待选择文件"));
    expect(text(`download-${jobId}-name`)).toBe("季卷");

    // Smart presets in choosing card work cleanly.
    click(`download-${jobId}-preset-no-extras`);
    await waitFor(() => expect(text(`download-${jobId}-start`)).toContain("2 个"));
    expect((screen.getByTestId(`download-${jobId}-file-0`) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId(`download-${jobId}-file-1`) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId(`download-${jobId}-file-2`) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId(`download-${jobId}-file-3`) as HTMLInputElement).checked).toBe(false);

    click(`download-${jobId}-preset-media`);
    await waitFor(() => expect(text(`download-${jobId}-start`)).toContain("3 个"));

    click(`download-${jobId}-none`);
    await waitFor(() => expect((screen.getByTestId(`download-${jobId}-start`) as HTMLButtonElement).disabled).toBe(true));

    click(`download-${jobId}-all`);
    fireEvent.click(screen.getByTestId(`download-${jobId}-file-2`));
    fireEvent.click(screen.getByTestId(`download-${jobId}-file-3`));
    click(`download-${jobId}-start`);
    await waitFor(() => expect(text(`download-${jobId}-state`)).toBe("下载中"));
    expect((await engineLog(h.rig)).filter((call) => call.method === "engine.select").map((call) => call.params.indexes)).toEqual([[0, 1]]);

    // Lifecycle separation: downloading row uses themed progressbar and has ZERO choosing clutter (no 全选/全不选/开始下载).
    const bar = screen.getByTestId(`download-${jobId}-bar`);
    expect(bar.getAttribute("role")).toBe("progressbar");
    expect(bar.tagName).toBe("DIV");
    expect(screen.queryByTestId(`download-${jobId}-all`)).toBeNull();
    expect(screen.queryByTestId(`download-${jobId}-none`)).toBeNull();
    expect(screen.queryByTestId(`download-${jobId}-start`)).toBeNull();
    expect(h.errors).toEqual([]);
  });

  it("shows speed/ETA while downloading, 3-tab Task Detail Drawer with updateFiles, and 1-click Open/Reveal/Remove when done", async () => {
    const h = await mount();
    const jobId = await addByMagnet(h, 2);
    await metadata(h, jobId, 2);
    click(`download-${jobId}-start`);
    await waitFor(() => expect(text(`download-${jobId}-state`)).toBe("下载中"));
    await emit(h.rig, "acq.progress", { jobId, state: "downloading", downloaded: 1500, uploaded: 0, downloadSpeed: 2048, uploadSpeed: 512, peers: 3 });
    await waitFor(() => expect(text(`download-${jobId}-speed`)).toContain("3 个连接"));

    // Populate live peers to verify Peers table address, client, and normalized protocol badges AND bounded IPC calls (no render loop).
    h.rig.fake!.diagnostics.set(jobId, {
      peers: [
        { address: "198.51.100.10:51413", state: "live", downloadedBytes: 1024, uploadedBytes: 256, client: "qBittorrent/5.0", connKind: "tcp", errors: 0, checkedPieces: 4 },
        { address: "198.51.100.11:6881", state: "live", downloadedBytes: 512, uploadedBytes: 128, client: "Transmission/4.0", connKind: "utp", errors: 1, checkedPieces: 2 },
        { address: "198.51.100.12:1080", state: "live", downloadedBytes: 256, uploadedBytes: 64, client: "rqbit/9.1", connKind: "socks", errors: 0, checkedPieces: 1 },
      ],
      peerCounts: { live: 3, seeders: 1, connecting: 0, queued: 0, dead: 0, seen: 3 },
      trackers: ["udp://tracker.opentrackr.org:1337/announce"],
      dht: { enabled: true, nodes: 42, port: 51413 },
      version: "9.1.0",
      pid: 4242,
      fileProgress: { 0: 1000, 1: 500 },
    });

    const commandSpy = vi.spyOn(window.manga, "command");
    // Open Task Detail Drawer: inspect Files, edit selected files via acquisition.updateFiles, inspect Peers & Diagnostics.
    click(`download-${jobId}-detail`);
    await screen.findByTestId("download-detail-drawer");
    expect(screen.getByTestId("detail-pane-files")).toBeTruthy();

    // Regression guard: opening TaskDetailDrawer must NOT enter an infinite inspect/get re-render loop.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const inspectCalls = commandSpy.mock.calls.filter(([req]) => (req as { commandId?: string } | undefined)?.commandId === "acquisition.inspect").length;
    expect(inspectCalls).toBe(1);
    commandSpy.mockRestore();

    click("detail-edit-files");
    fireEvent.click(screen.getByTestId(`detail-${jobId}-file-2`));
    click("detail-save-files");
    await waitFor(() => expect(h.notices.some((n) => n.includes("已更新下载文件选择"))).toBe(true));

    click("detail-tab-peers");
    const peersTable = await screen.findByTestId("detail-peers-table");
    expect(peersTable.textContent).toContain("198.51.100.10:51413");
    expect(peersTable.textContent).toContain("qBittorrent/5.0");
    expect(peersTable.textContent).toContain("TCP");
    expect(peersTable.textContent).toContain("uTP");
    expect(peersTable.textContent).toContain("SOCKS");
    click("detail-tab-diagnostics");
    expect(screen.getByTestId("detail-pane-diagnostics")).toBeTruthy();
    expect(text("detail-diag-hash")).toContain(HASH(2));
    expect(text("detail-diag-dht")).toBe("42");
    expect(text("detail-diag-trackers")).toContain("udp://tracker.opentrackr.org:1337/announce");
    click("download-detail-drawer-close");

    // Re-select all 3 and complete transfer.
    for (const file of FILES) stage(h.rig, jobId, file.path, file.text);
    await emit(h.rig, "acq.verified", { jobId, files: FILES.map((file, index) => ({ index, path: file.path, length: Buffer.byteLength(file.text) })), downloaded: 3000, uploaded: 0 });
    await waitFor(() => expect(text(`download-${jobId}-state`)).toBe("已完成"), { timeout: 15_000 });
    expect(text(`download-${jobId}-result`)).toContain("已入库 2 个");
    expect(h.notices.some((notice) => notice.includes("下载完成"))).toBe(true);

    // 1-click Open opens the first imported resource right in MANGA!
    const openBtn = await screen.findByTestId(`download-${jobId}-open`);
    fireEvent.click(openBtn);
    expect(h.openResource).toHaveBeenCalledTimes(1);
    expect(h.openResource.mock.calls[0]![0]).toMatchObject({ resourceId: expect.any(String) });

    // Open Detail Drawer on done job to check per-file import status (file 2 was unchecked via updateFiles!) and seeding impossible state.
    click(`download-${jobId}-detail`);
    await screen.findByTestId("download-detail-drawer");
    await waitFor(() => expect(text(`detail-${jobId}-file-0-status`)).toBe("已入库"));
    expect(text(`detail-${jobId}-file-1-status`)).toBe("已入库");
    expect(text(`detail-${jobId}-file-2-status`)).toBe("未勾选");
    click("detail-tab-diagnostics");
    expect(text(`download-${jobId}-share-impossible`)).toContain("无法做种");
    click("download-detail-drawer-close");

    click(`download-${jobId}-remove`);
    await waitFor(() => expect(screen.queryByTestId(`download-${jobId}`)).toBeNull());
    expect(text("downloads-empty")).toContain("还没有下载");
    expect(fs.existsSync(h.library!.dir)).toBe(true);
    expect((h.rig.app.store.sqlite.prepare("SELECT COUNT(*) AS n FROM resources").get() as { n: number }).n).toBe(2);
  });

  it("names the stage a download stopped in and offers the retry that fits it", async () => {
    let room: number | null = 10;
    const h = await mount({ acquisition: { forceCopy: true, freeBytes: () => room } });
    const jobId = await addByMagnet(h, 3);
    await metadata(h, jobId, 3);
    room = null;
    click(`download-${jobId}-none`);
    fireEvent.click(screen.getByTestId(`download-${jobId}-file-0`));
    click(`download-${jobId}-start`);
    await waitFor(() => expect(text(`download-${jobId}-state`)).toBe("下载中"));
    room = 10;
    stage(h.rig, jobId, FILES[0]!.path, FILES[0]!.text);
    await emit(h.rig, "acq.verified", { jobId, files: [{ index: 0, path: FILES[0]!.path, length: Buffer.byteLength(FILES[0]!.text) }], downloaded: 100, uploaded: 0 });
    await waitFor(() => expect(text(`download-${jobId}-state`)).toBe("出错"), { timeout: 15_000 });
    expect(text(`download-${jobId}-error`)).toContain("移入资源库阶段");
    expect(text(`download-${jobId}-error`)).toContain("磁盘空间不够");
    expect(screen.queryByTestId(`download-${jobId}-retry-import`)).toBeNull();
    room = null;
    click(`download-${jobId}-retry-publish`);
    await waitFor(() => expect(text(`download-${jobId}-state`)).toBe("已完成"), { timeout: 15_000 });
  });

  it("asks before stopping a download, says what is kept, and stops it", async () => {
    const h = await mount();
    const jobId = await addByMagnet(h, 4);
    await metadata(h, jobId, 4);
    click(`download-${jobId}-cancel`);
    expect(text("download-cancel-text")).toContain("不会受影响");
    click("download-cancel-keep");
    await waitFor(() => expect(screen.queryByTestId("download-cancel-confirm")).toBeNull());
    expect(text(`download-${jobId}-state`)).toBe("待选择文件");
    click(`download-${jobId}-cancel`);
    click("download-cancel-do");
    await waitFor(() => expect(text(`download-${jobId}-state`)).toBe("已取消"));
    expect(fs.existsSync(h.rig.app.acquisition.stagingOf(jobId))).toBe(false);
  });

  it("says why a download waits when the engine ends unexpectedly, and continues when it runs again", async () => {
    const h = await mount();
    const jobId = await addByMagnet(h, 5);
    await metadata(h, jobId, 5);
    click(`download-${jobId}-start`);
    await waitFor(() => expect(text(`download-${jobId}-state`)).toBe("下载中"));
    h.rig.fake!.crash();
    await waitFor(() => expect(text(`download-${jobId}-state`)).toBe("已暂停"));
    expect(text(`download-${jobId}-paused`)).toContain("暂时停止");
    h.rig.fake!.revive();
    await waitFor(() => expect(text(`download-${jobId}-state`)).toBe("下载中"), { timeout: 15_000 });
    expect((await jobOf(h.rig, jobId)).pausedReason).toBeNull();
    expect(text("downloads-engine")).toContain("引擎就绪");
  });

  it("supports batch magnet paste, torrent file pick, drag-and-drop .torrent, and localized validation refusals", async () => {
    const h = await mount();
    await openAddModal();
    fireEvent.change(screen.getByTestId("downloads-add-magnet"), { target: { value: "https://example.invalid/not-a-torrent" } });
    fireEvent.change(screen.getByTestId("downloads-add-subdir"), { target: { value: "../outside" } });
    click("downloads-add-submit");
    await waitFor(() => expect(h.errors).toEqual(["这个子文件夹名不能用：不要用 .. 或盘符，也不要用系统不允许的字符。"]));
    fireEvent.change(screen.getByTestId("downloads-add-subdir"), { target: { value: "" } });
    click("downloads-add-submit");
    await waitFor(() => expect(h.errors.at(-1)).toBe("这不是可用的磁力链接或种子文件。"));
    fireEvent.change(screen.getByTestId("downloads-add-magnet"), { target: { value: `magnet:?xt=urn:btmh:1220${"d".repeat(64)}&dn=v2` } });
    click("downloads-add-submit");
    await waitFor(() => expect(h.errors.at(-1)).toContain("BitTorrent v2"));

    // Multi-line batch paste triggers acquisition.addBatch.
    fireEvent.change(screen.getByTestId("downloads-add-magnet"), {
      target: { value: `${MAGNET(HASH(11))}\n${MAGNET(HASH(12))}` },
    });
    expect(text("downloads-add-batch-hint")).toContain("2 条");
    click("downloads-add-submit");
    await waitFor(() => expect(h.notices.some((n) => n.includes("成功 2 个"))).toBe(true));

    // Drag-and-drop a .torrent onto the page opens AddDownloadModal with file pre-attached.
    const torrentBytes = Buffer.from("d4:infod4:name1:xee");
    const fakeFile = new File([torrentBytes], "dropped.torrent", { type: "application/x-bittorrent" });
    Object.defineProperty(fakeFile, "arrayBuffer", { value: async () => torrentBytes.buffer.slice(torrentBytes.byteOffset, torrentBytes.byteOffset + torrentBytes.byteLength) });
    fireEvent.drop(screen.getByTestId("page-downloads"), { dataTransfer: { types: ["Files"], files: [fakeFile] } });
    await screen.findByTestId("downloads-add-modal");
    await waitFor(() => expect(text("downloads-add-file")).toContain("dropped.torrent"));
    expect((screen.getByTestId("downloads-add-magnet") as HTMLTextAreaElement).disabled).toBe(true);
    click("downloads-add-submit");
    await waitFor(() => expect(h.notices).toContain("已添加下载。"));
  });
});

describe("SettingsDownloadsPage (设置 › 下载)", () => {
  it("loads and persists speed limits, queue settings, custom trackers, and validates proxy/port/tracker URLs", async () => {
    const rig = await boot();
    rigs.push(rig);
    await addLibrary(rig);
    const bridge = bridgeToApp(rig, {});
    disposers.push(bridge.dispose);
    const errors: string[] = [];
    const notices: string[] = [];

    render(
      <SettingsDownloadsPage
        t={i18n.t}
        moduleOn
        onError={(m) => errors.push(m)}
        onNotice={(m) => notices.push(m)}
      />,
    );
    await screen.findByTestId("settings-page-downloads");
    await waitFor(() => expect((screen.getByTestId("dlsettings-max-active") as HTMLInputElement).value).toBe("3"));

    // Global speed limit hot-saves cleanly.
    const down = screen.getByTestId("dlsettings-down-kbps") as HTMLInputElement;
    fireEvent.change(down, { target: { value: "2048" } });
    fireEvent.blur(down);
    await waitFor(() => expect(notices.at(-1)).toContain("下载设置已保存"));
    expect(rig.app.acquisition.getSettings().downKbps).toBe(2048);

    // Invalid custom tracker shows line-numbered inline alert without calling backend.
    const trackers = screen.getByTestId("dlsettings-custom-trackers") as HTMLTextAreaElement;
    fireEvent.change(trackers, { target: { value: "udp://good.example:1337/announce\nwss://bad.example/announce" } });
    fireEvent.blur(trackers);
    expect(text("dlsettings-custom-trackers-error")).toContain("第 2 行");

    // Valid custom tracker saves cleanly.
    fireEvent.change(trackers, { target: { value: "udp://good.example:1337/announce" } });
    fireEvent.blur(trackers);
    await waitFor(() => expect(rig.app.acquisition.getSettings().customTrackers).toEqual(["udp://good.example:1337/announce"]));

    // Invalid SOCKS5 proxy shows inline error; valid socks5h:// persists and triggers engine restart notice.
    const proxy = screen.getByTestId("dlsettings-socks-proxy") as HTMLInputElement;
    fireEvent.change(proxy, { target: { value: "http://127.0.0.1:8080" } });
    fireEvent.blur(proxy);
    expect(text("dlsettings-socks-proxy-error")).toContain("socks5://");

    fireEvent.change(proxy, { target: { value: "socks5h://127.0.0.1:1080" } });
    fireEvent.blur(proxy);
    await waitFor(() => expect(rig.app.acquisition.getSettings().socksProxyUrl).toBe("socks5h://127.0.0.1:1080"));

    // Invalid listenPort shows inline error.
    const port = screen.getByTestId("dlsettings-listen-port") as HTMLInputElement;
    fireEvent.change(port, { target: { value: "80" } });
    fireEvent.blur(port);
    expect(text("dlsettings-listen-port-error")).toContain("1024");
    expect(errors).toEqual([]);
  });
});
