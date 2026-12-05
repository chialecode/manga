/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "../../apps/desktop/src/renderer/App.tsx";
import { sidebarPillKey, tabShows } from "../../apps/desktop/src/renderer/sidebar.tsx";
import type { SidebarItem, SidebarWorkspaceEntry } from "@manga/contracts";
import { attempt } from "../../apps/desktop/src/renderer/lib/api.ts";
import { resetCovers } from "../../apps/desktop/src/renderer/lib/covers.ts";
import { LISTS_CHANGED_WAIT_MS, resetListsChanged } from "../../apps/desktop/src/renderer/lib/lists-changed.ts";
import { readerContext } from "../../apps/desktop/src/renderer/lib/reader-context.ts";
import { shelfMemory } from "../../apps/desktop/src/renderer/lib/shelf-memory.ts";
import { installHost, stay, type HostItem } from "../helpers/app-host.ts";
import { installMatchMedia, installMediaElement, installPointerEvent, removeMatchMedia } from "../helpers/dom.ts";
import { focusedTab, focusedTitle, showTab, tabTitles } from "../helpers/workspace-ui.ts";

Element.prototype.scrollIntoView = () => {};

const row = (sessionId: string, title: string, kind: string, contextId: string | null, extra: Record<string, unknown> = {}) => ({
  sessionId, title, kind, targetId: kind === "shared" ? null : `target_${sessionId}`, contextId, runCount: 0, activeRunId: null, activeRunStatus: null, updatedAt: "2026-01-02T00:00:00.000Z", ...extra,
});

const WORKSPACES: SidebarWorkspaceEntry[] = [
  { contextId: null, kind: "recent", name: "最近", lastActivityAt: "2026-01-05T00:00:00.000Z" },
  { contextId: "prj_a", kind: "project", name: "合集解说", lastActivityAt: "2026-01-04T00:00:00.000Z" },
  { contextId: "prj_b", kind: "project", name: "第二个项目", lastActivityAt: "2026-01-03T00:00:00.000Z" },
];

async function switchWorkspaceTo(id: string | null) {
  fireEvent.click(await screen.findByTestId("workspace-switcher"));
  fireEvent.click(await screen.findByTestId(id ? `workspace-option-${id}` : "workspace-option-recent"));
  await waitFor(() => expect(screen.getByTestId("workspace-switcher").getAttribute("data-context")).toBe(id ?? "recent"));
}

let media: ReturnType<typeof installMediaElement>;
beforeEach(() => {
  window.innerWidth = 1600;
  media = installMediaElement();
  installPointerEvent();
  installMatchMedia({ reducedMotion: true });
  resetCovers();
  resetListsChanged();
  shelfMemory.reset();
  readerContext.reset();
  try { window.localStorage.clear(); } catch { /* none */ }
});
afterEach(() => { cleanup(); media.restore(); vi.restoreAllMocks(); removeMatchMedia(); readerContext.reset(); });

const FACETS = ["agent", "library", "settings", "comic", "video", "notes", "projects", "whiteboard"];

function seed(host: ReturnType<typeof installHost>) {
  host.sessions.push(
    row("ses_old", "旧的一般对话", "shared", null, { runCount: 2 }),
    row("ses_book", "合成书", "resource", null, { runCount: 1 }),
    row("ses_quiet", "没人问过的书", "resource", null, { runCount: 0 }),
    row("ses_proj", "合集的一段对话", "project", "prj_a", { runCount: 1, activeRunId: "run_1", activeRunStatus: "running" }),
  );
}

function start(options: Parameters<typeof installHost>[0] = {}) {
  const host = installHost({ facets: FACETS, projects: [{ id: "prj_a", name: "合集解说" }, { id: "prj_b", name: "第二个项目" }], ...options });
  seed(host);
  render(<App />);
  return host;
}

describe("AT-111 AT-114 AT-119 the home view of the sidebar", () => {
  it("shows the active workspace with top workspace switcher, upper/lower sections and divider, and starts a project from the switcher bar (A-110, A-153)", async () => {
    start({ items: [{ type: "comic", id: "wc", title: "合成漫画", contextId: null }] });
    const sidebar = await screen.findByTestId("sidebar");
    const add = await within(sidebar).findByTestId("sidebar-new-project");
    expect(sidebar.getAttribute("data-view")).toBe("home");
    expect(within(sidebar).getByTestId("sidebar-title").textContent).toBe("主页");
    // The home has no "新对话"; "+" sits next to the workspace switcher to create a project.
    expect(within(sidebar).queryByTestId("sidebar-new-conversation")).toBeNull();
    expect(add.getAttribute("aria-label")).toBe("新建项目");
    expect(within(sidebar).getByTestId("sidebar-search")).toBeTruthy();
    expect(within(sidebar).getByTestId("sidebar-entry-library").textContent).toContain("资源总览");
    expect(within(sidebar).getByTestId("sidebar-entry-projects").textContent).toContain("项目总览");

    // Top switcher shows "最近" by default and lists active projects in its dropdown menu.
    expect(screen.getByTestId("workspace-switcher").getAttribute("data-context")).toBe("recent");
    expect(screen.getByTestId("workspace-switcher-label").textContent).toBe("最近");
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());
    expect(screen.getByTestId("session-open-ses_book")).toBeTruthy();
    expect(screen.queryByTestId("session-open-ses_quiet")).toBeNull();
    // Project-only conversations are NOT shown while viewing "最近".
    expect(screen.queryByTestId("session-open-ses_proj")).toBeNull();

    // Upper ("不属于作品") and lower ("作品") sections separated by a divider `<hr>`.
    expect(screen.getByTestId("sidebar-heading-workspace").textContent).toBe("不属于作品");
    expect(screen.getByTestId("sidebar-divider")).toBeTruthy();
    expect(screen.getByTestId("sidebar-heading-works").textContent).toBe("作品");
    expect(within(screen.getByTestId("sidebar-section-workspace")).getByTestId("session-open-ses_old")).toBeTruthy();
    expect(within(screen.getByTestId("sidebar-section-works")).getByTestId("sidebar-item-work-wc")).toBeTruthy();

    // Home rows carry kind pills and no leading icons.
    const old = screen.getByTestId("session-open-ses_old");
    expect(within(old).getByTestId("sidebar-pill").textContent).toBe("对话");
    expect(old.firstElementChild?.classList.contains("truncate")).toBe(true);
    expect(old.querySelector("svg")).toBeNull();

    // Open switcher menu to verify all switchable workspaces + "+ 新建项目" option.
    fireEvent.click(screen.getByTestId("workspace-switcher"));
    const menu = await screen.findByTestId("workspace-switcher-menu");
    expect(within(menu).getByTestId("workspace-option-recent").getAttribute("data-current")).toBe("true");
    expect(within(menu).getByTestId("workspace-option-prj_a").textContent).toContain("合集解说");
    expect(within(menu).getByTestId("workspace-option-prj_b").textContent).toContain("第二个项目");
    expect(within(menu).getByTestId("workspace-option-new")).toBeTruthy();
  });

  it("switches the whole workspace via the top switcher: upper heading turns to 仅本项目, shows that project's items and tabs, and keeps lastContext (A-153)", async () => {
    const host = start();
    await waitFor(() => expect(screen.getByTestId("workspace-switcher")).toBeTruthy());

    await switchWorkspaceTo("prj_a");
    expect(screen.getByTestId("workspace-switcher-label").textContent).toBe("合集解说");
    expect(screen.getByTestId("sidebar-heading-workspace").textContent).toBe("仅本项目");
    expect(screen.getByTestId("sidebar-heading-works").textContent).toBe("作品");
    await waitFor(() => expect(screen.getByTestId("session-open-ses_proj")).toBeTruthy());
    // The running conversation carries its mark; "最近" items are not mixed in.
    expect(within(screen.getByTestId("session-open-ses_proj")).getByRole("img").getAttribute("data-mark")).toBe("running");
    expect(screen.queryByTestId("session-open-ses_old")).toBeNull();
    await waitFor(() => expect(host.of("workspace.setLastContext").at(-1)?.input).toEqual({ contextId: "prj_a" }));
    expect(host.of("workspace.loadContext").map((call) => call.input.contextId)).toContain("prj_a");
    expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("home");

    // Back to "最近".
    await switchWorkspaceTo(null);
    expect(screen.getByTestId("workspace-switcher-label").textContent).toBe("最近");
    expect(screen.getByTestId("sidebar-heading-workspace").textContent).toBe("不属于作品");
    await waitFor(() => expect(host.of("workspace.setLastContext").at(-1)?.input).toEqual({ contextId: null }));
  });

  it("expands a work 1 level to list its notes, defaults expanded in note/conversation views, and opens a work's child note inside the active project without leaving it (A-153)", async () => {
    const NOTE_DOC = {
      kind: "note" as const, id: "note_w", title: "作品的笔记", preview: "一段合成文字", text: "一段合成文字", at: "2026-11-28T08:00:00.000Z",
      workId: "wv", workTitle: "合成动画", mediaKind: "video", resourceId: null, resourceLabel: null, unitKind: null, unitType: null, unitNumber: null, unitLabel: null,
      tags: [], stage: null, audioState: null, durationMs: null, positionMs: null, pageId: null, pageLabel: null, subtitleText: null, width: null, height: null,
      hasSource: false, quote: null, revision: 1,
    };
    const host = start({
      items: [
        {
          type: "video", id: "wv", title: "合成动画", contextId: "prj_a", updatedAt: "2026-01-05T00:00:00.000Z",
          children: [
            { type: "note", id: "note_w", title: "作品的笔记", updatedAt: "2026-01-05T01:00:00.000Z", place: { kind: "work", id: "wv", mediaKind: "video" } },
          ],
        },
        {
          type: "video", id: "wv", title: "合成动画", contextId: null, updatedAt: "2026-01-05T00:00:00.000Z",
          children: [
            { type: "note", id: "note_w", title: "作品的笔记", updatedAt: "2026-01-05T01:00:00.000Z", place: { kind: "work", id: "wv", mediaKind: "video" } },
            { type: "conversation", id: "ses_work_1", title: "作品话题", updatedAt: "2026-01-05T02:00:00.000Z", place: { kind: "work", id: "wv", mediaKind: "video" } },
          ],
        },
      ],
      overrides: {
        "scope.records": (input) => {
          const scope = input.scope as { kind: string; id?: string };
          const items = (scope.kind === "project" && scope.id === "prj_a") || (scope.kind === "work" && scope.id === "wv") ? [NOTE_DOC] : [];
          return { scope, items, total: items.length, counts: { all: items.length, note: items.length, recording: 0, screenshot: 0 } };
        },
      },
    });
    // Switch to Project A.
    await switchWorkspaceTo("prj_a");
    // In home view, work row starts collapsed; clicking chevron expands 1 level to show its notes.
    const expandBtn = await screen.findByTestId("work-expand-wv");
    expect(expandBtn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("work-children-wv")).toBeNull();
    fireEvent.click(expandBtn);
    await waitFor(() => expect(screen.getByTestId("work-children-wv")).toBeTruthy());
    expect(within(screen.getByTestId("work-children-wv")).getByTestId("sidebar-item-note-note_w")).toBeTruthy();

    // Clicking the work's child note inside Project A opens WorkHome + right dock focused on that note while STAYING in Project A!
    fireEvent.click(screen.getByTestId("sidebar-item-note-note_w"));
    await waitFor(() => expect(focusedTitle()).toBe("合成动画"));
    expect(screen.getByTestId("workspace-switcher").getAttribute("data-context")).toBe("prj_a");
    expect(host.of("workspace.setLastContext").at(-1)?.input).toEqual({ contextId: "prj_a" });
    await waitFor(() => expect(within(screen.getByTestId("shell-dock")).getByTestId("dock-note-card-note_w").getAttribute("data-focused")).toBe("true"));

    // Feature views (`note` and `conversation`) filter the same tree and expand works by default.
    fireEvent.click(screen.getByTestId("nav-note"));
    await waitFor(() => expect(screen.getByTestId("work-children-wv")).toBeTruthy());
    expect(within(screen.getByTestId("work-children-wv")).getByTestId("sidebar-item-note-note_w")).toBeTruthy();

    // In "最近", `conversation` view shows works with work conversations expanded by default (note children filtered out).
    await switchWorkspaceTo(null);
    fireEvent.click(screen.getByTestId("nav-conversation"));
    await waitFor(() => expect(screen.getByTestId("work-children-wv")).toBeTruthy());
    expect(within(screen.getByTestId("work-children-wv")).getByTestId("session-open-ses_work_1")).toBeTruthy();
    expect(within(screen.getByTestId("work-children-wv")).queryByTestId("sidebar-item-note-note_w")).toBeNull();
  });

  it("hides project controls while the projects module is off, and the new-conversation button while the agent is", async () => {
    installHost({ facets: ["library", "settings", "comic", "video", "notes"] });
    render(<App />);
    await screen.findByTestId("sidebar");
    await stay();
    expect(screen.queryByTestId("sidebar-new-project")).toBeNull();
    expect(screen.queryByTestId("sidebar-new-conversation")).toBeNull();
    expect(screen.queryByTestId("sidebar-entry-projects")).toBeNull();
    // Workspace switcher stays on "最近" and search stays available; no rail button for disabled modules.
    expect(screen.getByTestId("workspace-switcher-label").textContent).toBe("最近");
    expect(screen.getByTestId("sidebar-search")).toBeTruthy();
    expect(screen.queryByTestId("nav-conversation")).toBeNull();
    expect(screen.queryByTestId("nav-whiteboard")).toBeNull();
    expect(screen.getByTestId("nav-comic")).toBeTruthy();
    act(() => undefined);
  });
});

describe("AT-111 AT-114 AT-119 a view of one kind", () => {
  it("starts a conversation from the conversations' view, in a tab of the context on screen (AT-75, A-110)", async () => {
    const host = start();
    fireEvent.click(await screen.findByTestId("nav-conversation"));
    const sidebar = screen.getByTestId("sidebar");
    await waitFor(() => expect(sidebar.getAttribute("data-view")).toBe("conversation"));
    const before = tabTitles().length;
    fireEvent.click(within(sidebar).getByTestId("sidebar-new-conversation"));
    await waitFor(() => expect(host.of("conversation.new")).toHaveLength(1));
    expect(host.of("conversation.new")[0]?.input).toMatchObject({ contextId: null });
    await waitFor(() => expect(tabTitles().length).toBe(before + 1));
    expect(focusedTitle()).toContain("对话");
  });

  it("shows five conversations of the active workspace and the rest behind a button that says how many, and takes the rest a page at a time", async () => {
    const host = installHost({ facets: FACETS, projects: [{ id: "prj_a", name: "合集解说" }] });
    for (let n = 1; n <= 8; n += 1) host.sessions.push(row(`ses_n${n}`, `第 ${n} 段`, "shared", null));
    render(<App />);
    fireEvent.click(await screen.findByTestId("nav-conversation"));
    await waitFor(() => expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("conversation"));
    await waitFor(() => expect(screen.getByTestId("sidebar-more-workspace")).toBeTruthy());
    expect(screen.getAllByTestId(/^session-open-ses_/).length).toBe(5);
    // Nine conversations are listed ("会话 1" and the eight added): four stay behind the button.
    expect(screen.getByTestId("sidebar-more-workspace").textContent).toContain("4");
    fireEvent.click(screen.getByTestId("sidebar-more-workspace"));
    await waitFor(() => expect(screen.getAllByTestId(/^session-open-ses_/).length).toBe(9));
    expect(screen.queryByTestId("sidebar-more-workspace")).toBeNull();
    // The second page was asked with the cursor of the first and section "workspace".
    expect(host.of("workspace.items").at(-1)?.input).toMatchObject({ view: "conversation", contextId: null, section: "workspace", cursor: "5" });
  });

  it("filters the active workspace tree by kind, names the view and its management entry, and switches workspaces cleanly", async () => {
    const host = start({ items: [
      { type: "comic", id: "wc", title: "合成漫画", contextId: "prj_a" },
      { type: "comic", id: "wc2", title: "另一本漫画", contextId: null },
      { type: "video", id: "wv", title: "合成动画", contextId: null },
    ] });
    fireEvent.click(await screen.findByTestId("nav-comic"));
    const sidebar = await screen.findByTestId("sidebar");
    await waitFor(() => expect(sidebar.getAttribute("data-view")).toBe("comic"));
    expect(within(sidebar).getByTestId("sidebar-title").textContent).toBe("漫画");
    expect(screen.getByTestId("nav-comic").getAttribute("aria-current")).toBe("page");
    expect(within(sidebar).getByTestId("sidebar-manage").textContent).toContain("漫画管理");
    expect(within(sidebar).queryByTestId("sidebar-new-conversation")).toBeNull();
    expect(within(sidebar).queryAllByTestId("sidebar-new-project")).toHaveLength(1);
    // In "最近": only its comic is shown, not videos or Project A's comic.
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc2")).toBeTruthy());
    expect(screen.queryByTestId("sidebar-item-work-wv")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-work-wc")).toBeNull();
    await waitFor(() => expect(host.state.rail.view).toBe("comic"));

    // Switch to Project A: shows Project A's comic; sidebar stays on comic view.
    await switchWorkspaceTo("prj_a");
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc")).toBeTruthy());
    expect(screen.queryByTestId("sidebar-item-work-wc2")).toBeNull();
    expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("comic");

    // Switch to Project B (no comics): shows empty state.
    await switchWorkspaceTo("prj_b");
    await waitFor(() => expect(screen.getByTestId("sidebar-empty-works").textContent).toContain("还没有漫画"));
  });

  it("opens a thing of a project in that project's context, and leaves the sidebar on its view", async () => {
    const host = start({ items: [{ type: "comic", id: "wc", title: "合成漫画", contextId: "prj_a" }] });
    fireEvent.click(await screen.findByTestId("nav-comic"));
    await switchWorkspaceTo("prj_a");
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc")).toBeTruthy());
    fireEvent.click(screen.getByTestId("sidebar-item-work-wc"));
    await waitFor(() => expect(tabTitles()).toContain("合成漫画"));
    expect(focusedTitle()).toBe("合成漫画");
    expect(host.of("workspace.setLastContext").at(-1)?.input).toEqual({ contextId: "prj_a" });
    expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("comic");
  });

  it("opens the management tab of a kind from its entry, in the context on screen", async () => {
    start();
    fireEvent.click(await screen.findByTestId("nav-conversation"));
    fireEvent.click(await screen.findByTestId("sidebar-manage"));
    await waitFor(() => expect(tabTitles()).toContain("对话管理"));
    expect(focusedTitle()).toBe("对话管理");
  });

  it("keeps one library tab in a view: a work and the library pages go to it even with another tab in front (AT-147, LOOP-24 4)", async () => {
    start({ items: [{ type: "comic", id: "wc2", title: "另一本漫画", contextId: null }] });
    const libraryTabs = () => [...(document.querySelector("[data-testid='context-host'][data-active='true']") ?? document).querySelectorAll("[data-testid='tab'][data-kind='library']")];
    await waitFor(() => expect(libraryTabs()).toHaveLength(1));
    fireEvent.click(await screen.findByTestId("nav-conversation"));
    fireEvent.click(within(screen.getByTestId("sidebar")).getByTestId("sidebar-new-conversation"));
    await waitFor(() => expect(focusedTitle()).toContain("对话"));
    fireEvent.click(await screen.findByTestId("nav-home"));
    await showTab(/对话/);
    fireEvent.click(await screen.findByTestId("sidebar-item-work-wc2"));
    await waitFor(() => expect(focusedTitle()).toBe("另一本漫画"));
    expect(libraryTabs()).toHaveLength(1);
    fireEvent.click(await screen.findByTestId("nav-comic"));
    fireEvent.click(await screen.findByTestId("sidebar-manage"));
    await waitFor(() => expect(focusedTitle()).not.toBe("另一本漫画"));
    expect(libraryTabs()).toHaveLength(1);
    expect(libraryTabs()[0]!.getAttribute("data-focused")).toBe("true");
  });

  it("shows the downloads as one list that is not kept in a project", async () => {
    start({ facets: [...FACETS, "acquisition"] });
    fireEvent.click(await screen.findByTestId("nav-downloads"));
    await waitFor(() => expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("downloads"));
    expect(await screen.findByTestId("sidebar-downloads")).toBeTruthy();
    expect(screen.getByTestId("sidebar-empty-downloads").textContent).toContain("没有下载任务");
    expect(screen.queryByTestId("workspace-switcher")).toBeNull();
    expect(screen.getByTestId("sidebar-manage").textContent).toContain("下载管理");
  });

  it("reads its list again, once for a burst, when a change is made outside it, and not for a position saved inside a project", async () => {
    const items: HostItem[] = [{ type: "comic", id: "wc2", title: "另一本漫画", contextId: null }];
    const host = start({ items });
    fireEvent.click(await screen.findByTestId("nav-comic"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc2")).toBeTruthy());
    const pause = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, LISTS_CHANGED_WAIT_MS + 100)); });
    await pause();
    const asked = host.of("workspace.sidebar").length;
    items.push({ type: "comic", id: "wc3", title: "刚加入的漫画", contextId: null });
    await act(async () => {
      await attempt("project.addMaterial", { projectId: "prj_a", kind: "resource", targetId: "res_new", origin: "auto" });
      await attempt("notes.create", { title: "笔记" });
    });
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc3")).toBeTruthy());
    await pause();
    expect(host.of("workspace.sidebar").length).toBe(asked + 1);
    await act(async () => { await attempt("progress.setPage", { contextId: "prj_a", resourceId: "res_c1", pageId: "p1" }); });
    await pause();
    expect(host.of("workspace.sidebar").length).toBe(asked + 1);
    await act(async () => {
      await attempt("progress.setPage", { contextId: null, resourceId: "res_c1", pageId: "p1" });
      await attempt("progress.setPage", { contextId: null, resourceId: "res_c1", pageId: "p2" });
    });
    await waitFor(() => expect(host.of("workspace.sidebar").length).toBe(asked + 2));
    await act(async () => { await attempt("progress.setPage", { contextId: null, resourceId: "res_c1", pageId: "p3" }); });
    await pause();
    expect(host.of("workspace.sidebar").length).toBe(asked + 2);
  });

  it("asks again when the host answers wrongly, instead of drawing nothing", async () => {
    let calls = 0;
    start({ overrides: { "workspace.sidebar": () => { calls += 1; return calls === 1 ? { nonsense: true } : { view: "home", contextId: null, workspaces: WORKSPACES, groups: [], hiddenRecent: null, downloads: null }; } } });
    const retry = await screen.findByTestId("sidebar-retry");
    expect(retry.textContent).toContain("读取失败");
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByTestId("sidebar-retry")).toBeNull());
    expect(calls).toBe(2);
  });
});

describe("AT-111 AT-114 the sidebar's own menus", () => {
  it("opens a general conversation as the context's current one, and renames, moves and deletes from the right-click menu", async () => {
    const host = start({ overrides: {
      "conversation.rename": () => ({}),
      "conversation.move": () => ({}),
      "conversation.delete": () => ({ removed: ["ses_old"], skipped: [] }),
    } });
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());
    fireEvent.contextMenu(screen.getByTestId("session-open-ses_old"), { clientX: 40, clientY: 200 });
    const menu = screen.getByTestId("sidebar-menu");
    expect(within(menu).getAllByRole("menuitem").map((node) => (node.textContent ?? "").trim())).toEqual(["打开对话", "重命名", "移到“合集解说”", "移到“第二个项目”", "删除对话…"]);
    // Rename: the row turns into a field that Escape leaves as it was and Enter commits.
    fireEvent.click(within(menu).getByRole("menuitem", { name: "重命名" }));
    const field = screen.getByTestId("sidebar-rename") as HTMLInputElement;
    expect(field.value).toBe("旧的一般对话");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByTestId("sidebar-rename")).toBeNull();
    fireEvent.contextMenu(screen.getByTestId("session-open-ses_old"), { clientX: 40, clientY: 200 });
    fireEvent.click(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "重命名" }));
    fireEvent.change(screen.getByTestId("sidebar-rename"), { target: { value: "新名字" } });
    fireEvent.submit(screen.getByTestId("sidebar-rename").closest("form")!);
    await waitFor(() => expect(host.of("conversation.rename").at(-1)?.input).toEqual({ sessionId: "ses_old", title: "新名字" }));
    // Move into a project.
    fireEvent.contextMenu(screen.getByTestId("session-open-ses_old"), { clientX: 40, clientY: 200 });
    fireEvent.click(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "移到“合集解说”" }));
    await waitFor(() => expect(host.of("conversation.move").at(-1)?.input).toEqual({ sessionId: "ses_old", contextId: "prj_a" }));
    // Delete asks first and then goes through the one deletion of conversations.
    fireEvent.contextMenu(screen.getByTestId("session-open-ses_old"), { clientX: 40, clientY: 200 });
    fireEvent.click(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "删除对话…" }));
    expect(host.of("conversation.delete").length).toBe(0);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getAllByRole("button").find((node) => /删除/.test(node.textContent ?? ""))!);
    await waitFor(() => expect(host.of("conversation.delete").at(-1)?.input).toEqual({ sessionIds: ["ses_old"] }));
  });

  it("offers a project's home, a new name and archiving from its right-click menu on the switcher or menu option, and no move or delete there", async () => {
    const host = start({ overrides: { "project.update": () => ({}) } });
    await switchWorkspaceTo("prj_a");
    fireEvent.contextMenu(screen.getByTestId("workspace-switcher"), { clientX: 40, clientY: 100 });
    const menu = screen.getByTestId("sidebar-menu");
    expect(within(menu).getAllByRole("menuitem").map((node) => (node.textContent ?? "").trim())).toEqual(["打开项目主页", "重命名", "归档项目"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "归档项目" }));
    await waitFor(() => expect(host.of("project.update").at(-1)?.input).toEqual({ projectId: "prj_a", status: "archived" }));
    // Escape and a click elsewhere dismiss a menu opened on a project option inside the switcher.
    fireEvent.click(screen.getByTestId("workspace-switcher"));
    fireEvent.contextMenu(await screen.findByTestId("workspace-option-prj_b"), { clientX: 40, clientY: 100 });
    expect(screen.getByTestId("sidebar-menu")).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId("sidebar-menu"), { key: "Escape" });
    expect(screen.queryByTestId("sidebar-menu")).toBeNull();
    fireEvent.click(screen.getByTestId("workspace-switcher"));
    fireEvent.contextMenu(await screen.findByTestId("workspace-option-prj_b"), { clientX: 40, clientY: 100 });
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId("sidebar-menu")).toBeNull();
  });

  it("offers to open a thing behind the page and to take a material out of its project, and keeps the rows' text as they were named", async () => {
    const host = start({ items: [{ type: "comic", id: "wc", title: "合成漫画", contextId: "prj_a" }], overrides: { "project.removeMaterial": () => ({}) } });
    fireEvent.click(await screen.findByTestId("nav-comic"));
    await switchWorkspaceTo("prj_a");
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc")).toBeTruthy());
    // A medium lists covers by default (A-105): the name, then how far the person got.
    expect([...screen.getByTestId("sidebar").querySelectorAll("[data-opens] .sidebar-cover-title")].map((node) => node.textContent)).toEqual(["合成漫画"]);
    expect(screen.getByTestId("sidebar-covers")).toBeTruthy();
    expect(screen.getByTestId("sidebar-item-work-wc").getAttribute("aria-label")).toBe("合成漫画，没看过");
    fireEvent.contextMenu(screen.getByTestId("sidebar-item-work-wc"), { clientX: 40, clientY: 200 });
    expect(within(screen.getByTestId("sidebar-menu")).getAllByRole("menuitem").map((node) => (node.textContent ?? "").trim())).toEqual(["打开", "在后台打开", "从这个项目移除"]);
    fireEvent.click(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "从这个项目移除" }));
    await waitFor(() => expect(host.of("project.removeMaterial").at(-1)?.input).toEqual({ projectId: "prj_a", materialId: "mat_wc" }));
  });
});

describe("AT-123 AT-124 AT-126 the lists after A-103 and A-105", () => {
  it("lists eight things of the home's upper section, the rest behind 更多 with its number, and folds them back with 收起", async () => {
    const items: HostItem[] = Array.from({ length: 9 }, (_, index) => ({ type: "note", id: `n${index}`, title: `笔记 ${index}`, contextId: null, updatedAt: `2026-01-0${index + 1}T00:00:00.000Z` }));
    const host = start({ items });
    await waitFor(() => expect(screen.getByTestId("sidebar-more-workspace")).toBeTruthy());
    // Three conversations and nine notes: twelve in the upper section, eight shown.
    const upper = screen.getByTestId("sidebar-section-workspace");
    expect(upper.querySelectorAll("[data-opens]")).toHaveLength(8);
    expect(screen.getByTestId("sidebar-more-workspace").textContent).toBe("更多（4）");
    fireEvent.click(screen.getByTestId("sidebar-more-workspace"));
    await waitFor(() => expect(screen.getByTestId("sidebar-section-workspace").querySelectorAll("[data-opens]")).toHaveLength(12));
    expect(host.of("workspace.items").at(-1)?.input).toMatchObject({ view: "home", contextId: null, section: "workspace" });
    expect(screen.queryByTestId("sidebar-more-workspace")).toBeNull();
    fireEvent.click(screen.getByTestId("sidebar-less-workspace"));
    await waitFor(() => expect(screen.getByTestId("sidebar-section-workspace").querySelectorAll("[data-opens]")).toHaveLength(8));
    expect(screen.getByTestId("sidebar-more-workspace")).toBeTruthy();
  });

  it("lists a medium as covers with how far the person got, switches to rows and keeps the choice for the next start", async () => {
    const host = start({ items: [
      { type: "video", id: "wv", title: "合成动画", contextId: null, coverId: null, progress: { percent: 30, episode: "第 3 集" } },
      { type: "video", id: "wv2", title: "另一部动画", contextId: null, progress: { percent: 42, episode: null } },
    ] });
    fireEvent.click(await screen.findByTestId("nav-video"));
    await waitFor(() => expect(screen.getByTestId("sidebar-covers")).toBeTruthy());
    expect(screen.getByTestId("sidebar-item-work-wv").getAttribute("aria-label")).toBe("合成动画，看到第 3 集");
    expect(screen.getByTestId("sidebar-item-work-wv2").getAttribute("aria-label")).toBe("另一部动画，看到 42%");
    expect(screen.getByTestId("sidebar-display").getAttribute("aria-label")).toBe("以列表列出");
    fireEvent.click(screen.getByTestId("sidebar-display"));
    await waitFor(() => expect(screen.queryByTestId("sidebar-covers")).toBeNull());
    expect(screen.getByTestId("sidebar-item-work-wv").textContent).toBe("合成动画看到第 3 集");
    await waitFor(() => expect(host.state.rail.display.video).toBe("list"));
    cleanup();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wv")).toBeTruthy());
    expect(screen.queryByTestId("sidebar-covers")).toBeNull();
    expect(screen.getByTestId("sidebar-display").getAttribute("data-display")).toBe("list");
  });

  it("marks the row of the tab in front of the main area (A-107)", async () => {
    start();
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());
    expect(screen.getByTestId("session-open-ses_old").getAttribute("aria-current")).toBeNull();
    fireEvent.click(screen.getByTestId("session-open-ses_book"));
    await waitFor(() => expect(screen.getByTestId("session-open-ses_book").getAttribute("aria-current")).toBe("true"));
    expect(screen.getByTestId("session-open-ses_old").getAttribute("aria-current")).toBeNull();
  });
});

describe("AT-199 the home opens a conversation or a note at its place (A-148)", () => {
  const dock = () => within(screen.getByTestId("shell-dock"));
  const NOTE = {
    kind: "note" as const, id: "note_w", title: "作品的笔记", preview: "一段合成文字", text: "一段合成文字", at: "2026-11-28T08:00:00.000Z",
    workId: "wv", workTitle: "合成动画", mediaKind: "video", resourceId: null, resourceLabel: null, unitKind: null, unitType: null, unitNumber: null, unitLabel: null,
    tags: [], stage: null, audioState: null, durationMs: null, positionMs: null, pageId: null, pageLabel: null, subtitleText: null, width: null, height: null,
    hasSource: false, quote: null, revision: 1,
  };

  it("opens a work's conversation at the work, as the current one of its dock, and a project's in the project; a free one stays in the main area", async () => {
    const host = installHost({ facets: FACETS, projects: [{ id: "prj_a", name: "合集解说" }] });
    seed(host);
    host.sessions.push(
      row("ses_w_new", "作品的新话题", "work", null, { targetId: "wv", runCount: 1, place: { kind: "work", id: "wv", mediaKind: "video" }, updatedAt: "2026-01-03T00:00:00.000Z" }),
      row("ses_w_old", "作品的旧话题", "work", null, { targetId: "wv", runCount: 1, place: { kind: "work", id: "wv", mediaKind: "video" }, updatedAt: "2026-01-01T00:00:00.000Z" }),
    );
    (host.sessions.find((item) => item.sessionId === "ses_proj")!).place = { kind: "project", id: "prj_a" };
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("session-open-ses_w_old")).toBeTruthy());

    // The older topic of the work: the work's page comes to the main area and its dock continues that topic, not the newest one.
    fireEvent.click(screen.getByTestId("session-open-ses_w_old"));
    await waitFor(() => expect(host.of("conversation.resume").some((call) => call.input.sessionId === "ses_w_old")).toBe(true));
    await waitFor(() => expect(focusedTitle()).toBe("合成动画"));
    await waitFor(() => expect(dock().getByTestId("conversation-title").textContent).toBe("作品的旧话题"));
    expect(screen.getByTestId("shell-dock").getAttribute("data-shell-state")).not.toBe("hidden");
    expect(tabTitles()).not.toContain("作品的旧话题");

    // A free conversation has no place: it opens in the main area, as from the conversations' view.
    fireEvent.click(screen.getByTestId("session-open-ses_old"));
    await waitFor(() => expect(focusedTitle()).toBe("旧的一般对话"));

    // Switch to Project A and click its conversation: the project comes to the main area with it in the dock.
    await switchWorkspaceTo("prj_a");
    fireEvent.click(await screen.findByTestId("session-open-ses_proj"));
    await waitFor(() => expect(dock().getByTestId("conversation-title").textContent).toBe("合集的一段对话"));
    expect(tabTitles()).not.toContain("合集的一段对话");
  });

  it("opens a note of a work at the work with its card shown in the dock's 笔记; 在后台打开 keeps it in the main area; editing shows the shared-work warning banner in both dock and note page (A-148, A-153)", async () => {
    const FREE_NOTE = {
      ...NOTE, id: "note_loose", title: "随手记", workId: null, workTitle: null, mediaKind: null,
    };
    const host = installHost({
      facets: FACETS,
      projects: [{ id: "prj_a", name: "合集解说" }],
      items: [
        { type: "note", id: "note_w", title: "作品的笔记", contextId: null, updatedAt: "2026-01-05T00:00:00.000Z", place: { kind: "work", id: "wv", mediaKind: "video" } },
        { type: "note", id: "note_c", title: "漫画的笔记", contextId: null, updatedAt: "2026-01-04T12:00:00.000Z", place: { kind: "work", id: "wc", mediaKind: "comic" } },
        { type: "note", id: "note_loose", title: "随手记", contextId: null, updatedAt: "2026-01-04T00:00:00.000Z" },
      ],
      overrides: {
        "notes.get": (input) => (input.objectId === "note_w"
          ? { objectId: "note_w", revision: 1, title: "作品的笔记", tags: [], blocks: [{ id: "b1", type: "paragraph", text: "一段合成文字" }], workId: "wv", workTitle: "合成动画" }
          : { objectId: String(input.objectId), revision: 1, title: "随手记", tags: [], blocks: [{ id: "b1", type: "paragraph", text: "随手写的" }], workId: null, workTitle: null }),
        "scope.records": (input) => {
          const scope = input.scope as { kind: string; id?: string };
          const items = scope.kind === "work" && scope.id === "wv"
            ? [NOTE]
            : scope.kind === "work" && scope.id === "wc"
              ? [{ ...NOTE, id: "note_c", title: "漫画的笔记", workId: "wc", workTitle: "合成漫画", mediaKind: "comic" }]
              : [FREE_NOTE];
          return { scope, items, total: items.length, counts: { all: items.length, note: items.length, recording: 0, screenshot: 0 } };
        },
      },
    });
    seed(host);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("sidebar-item-note-note_w")).toBeTruthy());

    fireEvent.click(screen.getByTestId("sidebar-item-note-note_w"));
    await waitFor(() => expect(focusedTitle()).toBe("合成动画"));
    await waitFor(() => expect(dock().getByTestId("dock-note-card-note_w").getAttribute("data-focused")).toBe("true"));
    expect(dock().getByTestId("dock-tab-note").getAttribute("aria-pressed")).toBe("true");
    expect(tabTitles()).not.toContain("作品的笔记");

    // Inline editing a work note in the right dock shows the A-153 shared-work warning banner!
    fireEvent.click(dock().getByTestId("dock-note-edit-note_w"));
    const dockHint = await dock().findByTestId("dock-note-shared-hint-note_w");
    expect(dockHint.textContent).toBe("这条笔记属于《合成动画》，其他地方也会看到这次修改");

    // With the dock already on 笔记, a note of the other work focuses that card in the other work's list.
    fireEvent.click(screen.getByTestId("sidebar-item-note-note_c"));
    await waitFor(() => expect(focusedTitle()).toBe("合成漫画"));
    await waitFor(() => expect(dock().getByTestId("dock-note-card-note_c").getAttribute("data-focused")).toBe("true"));

    // A note of nothing opens in the main area with NO shared-work banner.
    fireEvent.click(screen.getByTestId("sidebar-item-note-note_loose"));
    await waitFor(() => expect(focusedTitle()).toBe("随手记"));
    await waitFor(() => expect(screen.getByTestId("note-title")).toBeTruthy());
    expect(screen.queryByTestId("note-shared-work-banner")).toBeNull();
    const front = focusedTab();

    // 在后台打开 from the home's menu opens the work note behind, and switching to it shows the A-153 shared-work banner on NotesPage!
    fireEvent.contextMenu(screen.getByTestId("sidebar-item-note-note_w"), { clientX: 40, clientY: 200 });
    fireEvent.click(await screen.findByText("在后台打开"));
    await waitFor(() => expect(tabTitles()).toContain("作品的笔记"));
    expect(focusedTab()).toBe(front);
    await showTab("作品的笔记");
    const pageBanner = await screen.findByTestId("note-shared-work-banner");
    expect(pageBanner.textContent).toBe("这条笔记属于《合成动画》，其他地方也会看到这次修改");
  });

  it("slides the dock out over the main area when it was put away, and leaves Ctrl + click and a file that cannot be opened to the main area", async () => {
    const host = installHost({
      facets: FACETS,
      dock: { visible: false },
      overrides: {
        "library.openable": (input) => (input.resourceId === "res_gone"
          ? { state: "missing", resourceId: "res_gone", mediaKind: "video", title: "不见了的一集", workId: null }
          : { state: "ok" }),
      },
    });
    seed(host);
    host.sessions.push(
      row("ses_w", "作品的话题", "work", null, { targetId: "wv", runCount: 1, place: { kind: "work", id: "wv", mediaKind: "video" }, updatedAt: "2026-01-03T00:00:00.000Z" }),
      row("ses_gone", "不见了的那一集", "resource", null, { targetId: "res_gone", runCount: 1, place: { kind: "resource", id: "res_gone", mediaKind: "video" }, updatedAt: "2026-01-02T12:00:00.000Z" }),
    );
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("session-open-ses_w")).toBeTruthy());
    expect(screen.queryByTestId("shell-dock")?.getAttribute("data-shell-state") ?? null).not.toBe("overlay");

    // Ctrl + click opens it behind, in the main area, and does not continue it.
    fireEvent.click(screen.getByTestId("session-open-ses_w"), { ctrlKey: true });
    await waitFor(() => expect(tabTitles()).toContain("作品的话题"));
    expect(host.of("conversation.resume").some((call) => call.input.sessionId === "ses_w")).toBe(false);

    // A plain click: the work in front, the dock slid out over the main area with the conversation.
    fireEvent.click(screen.getByTestId("session-open-ses_w"));
    await waitFor(() => expect(focusedTitle()).toBe("合成动画"));
    await waitFor(() => expect(screen.getByTestId("shell-dock").getAttribute("data-shell-state")).toBe("overlay"));
    await waitFor(() => expect(within(screen.getByTestId("shell-dock")).getByTestId("conversation-title").textContent).toBe("作品的话题"));
    fireEvent.keyDown(window, { key: "Escape" });

    // A file that cannot be opened is told in its dialog; the dock is not asked to show its conversation.
    expect(host.of("settings.setShell").some((call) => call.input.dock?.tab === "chat")).toBe(true);
    const asked = host.of("settings.setShell").length;
    fireEvent.click(screen.getByTestId("session-open-ses_gone"));
    await screen.findByTestId("open-blocked");
    expect(focusedTitle()).toBe("合成动画");
    expect(host.of("settings.setShell").slice(asked).some((call) => call.input.dock?.tab === "chat")).toBe(false);
  });

  it("opens an outside-library work's home with outside guidance while showing the clicked note or conversation in the right dock (A-156)", async () => {
    const outsideNote = { ...NOTE, id: "note_out", title: "库外作品的笔记", workId: "wv_out", workTitle: "库外动画" };
    const host = installHost({
      facets: FACETS,
      items: [
        { type: "note", id: "note_out", title: "库外作品的笔记", contextId: null, updatedAt: "2026-01-05T00:00:00.000Z", place: { kind: "work", id: "wv_out", mediaKind: "video" } },
      ],
      overrides: {
        "works.get": (input) => (input.workId === "wv_out"
          ? {
            id: "wv_out", title: "库外动画", originalTitle: "库外动画", author: null, mediaKind: "video", shelf: "reading", coverId: null,
            lastResource: null, progress: 0, finishedCount: 0, resourceCount: 1, versionCount: 1, outsideCount: 1, missingCount: 0, linked: false,
            createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null, fields: {}, override: { fields: {}, locked: [], cleared: [] }, links: [], snapshots: [],
            coverState: "auto", coverCount: 0, folderToAdd: "media/outside-anime", outsideFolders: ["media/outside-anime"],
            resources: [{ id: "r_out", title: "第 1 话", kind: "video", ordinalLabel: "第 1 话", revisionId: "rev_out", available: false, outside: true, total: 1, progress: { percent: 0, completion: "new", locator: null, lastInteractionAt: null } }],
          }
          : {
            id: String(input.workId ?? "wv"), title: "合成动画", originalTitle: "合成动画", author: null, mediaKind: "video", shelf: "reading", coverId: null,
            lastResource: null, progress: 0, finishedCount: 0, resourceCount: 0, versionCount: 1, outsideCount: 0, missingCount: 0, linked: false,
            createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null, fields: {}, override: { fields: {}, locked: [], cleared: [] }, links: [], snapshots: [],
            coverState: "auto", coverCount: 0, resources: [],
          }),
        "scope.records": (input) => {
          const scope = input.scope as { kind: string; id?: string };
          const items = scope.kind === "work" && scope.id === "wv_out" ? [outsideNote] : [];
          return { scope, items, total: items.length, counts: { all: items.length, note: items.length, recording: 0, screenshot: 0 } };
        },
      },
    });
    seed(host);
    host.sessions.push(
      row("ses_out", "库外作品的对话", "work", null, { targetId: "wv_out", runCount: 1, place: { kind: "work", id: "wv_out", mediaKind: "video" }, updatedAt: "2026-01-04T00:00:00.000Z" }),
    );
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("sidebar-item-note-note_out")).toBeTruthy());

    // Clicking the note opens the outside-library work home in the main area and flashes the note in the right dock.
    fireEvent.click(screen.getByTestId("sidebar-item-note-note_out"));
    await waitFor(() => expect(focusedTitle()).toBe("库外动画"));
    await waitFor(() => expect(screen.getByTestId("work-outside").textContent).toContain("这部作品的文件不在资源库位置里"));
    expect(screen.getByTestId("work-outside-add").textContent).toContain("把文件夹加为资源库位置");
    await waitFor(() => expect(dock().getByTestId("dock-note-card-note_out").getAttribute("data-focused")).toBe("true"));

    // Clicking the conversation opens the same work home in the main area and resumes that conversation in the right dock.
    fireEvent.click(screen.getByTestId("session-open-ses_out"));
    await waitFor(() => expect(host.of("conversation.resume").some((call) => call.input.sessionId === "ses_out")).toBe(true));
    await waitFor(() => expect(dock().getByTestId("conversation-title").textContent).toBe("库外作品的对话"));
    expect(focusedTitle()).toBe("库外动画");
  });
});

describe("AT-128 the keys on a tab (LOOP-24 3)", () => {
  it("does not close a tab on Delete or Backspace, and leaves the other keys and the text boxes alone", async () => {
    start();
    await waitFor(() => expect(screen.getByTestId("session-open-ses_book")).toBeTruthy());
    fireEvent.click(screen.getByTestId("session-open-ses_book"));
    await waitFor(() => expect(tabTitles().length).toBeGreaterThan(0));
    const before = tabTitles();
    const strip = document.querySelector<HTMLElement>("[data-testid='context-host'][data-active='true'] .dv-tab")!;
    expect(strip).toBeTruthy();
    for (const key of ["Delete", "Backspace"]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      strip.dispatchEvent(event);
      expect(event.defaultPrevented, key).toBe(true);
      expect(tabTitles()).toEqual(before);
    }
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    strip.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    const box = document.createElement("textarea");
    document.querySelector("[data-testid='context-host'][data-active='true'] [data-testid='tab-panel']")!.appendChild(box);
    const typed = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
    box.dispatchEvent(typed);
    expect(typed.defaultPrevented).toBe(false);
    box.remove();
  });
});

describe("sidebar active row highlight: single-context and 1-to-1 work vs resource", () => {
  const mkItem = (patch: Partial<SidebarItem> & Pick<SidebarItem, "key" | "type" | "title" | "open">): SidebarItem => ({
    detail: null,
    contextId: null,
    contextName: null,
    updatedAt: "2026-01-02T00:00:00.000Z",
    running: false,
    materialId: null,
    coverId: null,
    progress: null,
    ...patch,
  });

  const markedIn = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-opens][aria-current="true"]')];
  const singleView = (view: string, contextId: string | null, items: SidebarItem[], upper: SidebarItem[] = []) => ({
    view,
    contextId,
    workspaces: WORKSPACES,
    groups: [{
      contextId,
      kind: contextId ? "project" as const : "recent" as const,
      name: contextId === "prj_a" ? "合集解说" : contextId === "prj_b" ? "第二个项目" : "最近",
      sections: view === "home"
        ? [
          { type: "workspace" as const, total: upper.length, items: upper, loaded: true, nextCursor: null },
          { type: "works" as const, total: items.length, items, loaded: true, nextCursor: null },
        ]
        : [{ type: "works" as const, total: items.length, items, loaded: true, nextCursor: null }],
    }],
    hiddenRecent: null,
    downloads: null,
  });

  it("tabShows matches work rows only to Work Home tabs, keeps 最近 merged-work matching episodes, and rejects inactive contexts", () => {
    const projectWork = mkItem({
      key: "work:wv", type: "video", title: "合成动画", contextId: "prj_a", contextName: "合集解说", materialId: "mat_w",
      open: { kind: "work", id: "wv", mediaKind: "video" },
    });
    const projectEp1 = mkItem({
      key: "resource:res_v1", type: "video", title: "开场", contextId: "prj_a", contextName: "合集解说", materialId: "mat_r1",
      open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" },
    });
    const projectEp2 = mkItem({
      key: "resource:res_v2", type: "video", title: "后续", contextId: "prj_a", contextName: "合集解说", materialId: "mat_r2",
      open: { kind: "resource", id: "res_v2", workId: "wv", mediaKind: "video" },
    });
    const recentMergedWork = mkItem({
      key: "work:wv", type: "video", title: "合成动画", contextId: null, contextName: null,
      open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" },
    });
    const noteA = mkItem({
      key: "note:n1", type: "note", title: "共享笔记", contextId: "prj_a", contextName: "合集解说", materialId: "mat_na",
      open: { kind: "note", id: "n1" },
    });
    const noteB = mkItem({
      key: "note:n1", type: "note", title: "共享笔记", contextId: "prj_b", contextName: "第二个项目", materialId: "mat_nb",
      open: { kind: "note", id: "n1" },
    });

    const readerEp1 = { kind: "reader" as const, target: { resourceId: "res_v1", workId: "wv", mediaKind: "video" } };
    const readerEp2 = { kind: "reader" as const, target: { resourceId: "res_v2", workId: "wv", mediaKind: "video" } };
    const workHome = { kind: "library" as const, target: { page: "work", workId: "wv" } };
    const noteTab = { kind: "note" as const, target: { objectId: "n1" } };

    expect(tabShows(readerEp1, projectEp1, "prj_a")).toBe(true);
    expect(tabShows(readerEp1, projectWork, "prj_a")).toBe(false);
    expect(tabShows(readerEp1, projectEp2, "prj_a")).toBe(false);
    expect(tabShows(workHome, projectWork, "prj_a")).toBe(true);
    expect(tabShows(workHome, projectEp1, "prj_a")).toBe(false);
    expect(tabShows(readerEp1, recentMergedWork, null)).toBe(true);
    expect(tabShows(readerEp2, recentMergedWork, null)).toBe(true);
    expect(tabShows(readerEp1, recentMergedWork, "prj_a")).toBe(false);
    expect(tabShows(readerEp1, projectEp1, null)).toBe(false);
    expect(tabShows(readerEp1, projectEp1, "prj_b")).toBe(false);
    expect(tabShows(workHome, projectWork, null)).toBe(false);
    expect(tabShows(noteTab, noteA, "prj_a")).toBe(true);
    expect(tabShows(noteTab, noteB, "prj_a")).toBe(false);
    expect(tabShows(noteTab, noteA, "prj_b")).toBe(false);
    expect(tabShows(noteTab, noteB, "prj_b")).toBe(true);
  });

  it("highlights only the resource row when reading and only the work row on Work Home inside a project (video, comic, novel)", async () => {
    const projectItems: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "合成动画", contextId: "prj_a", contextName: "合集解说", materialId: "mat_wv", open: { kind: "work", id: "wv", mediaKind: "video" } }),
      mkItem({ key: "resource:res_v1", type: "video", title: "开场", contextId: "prj_a", contextName: "合集解说", materialId: "mat_v1", open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
      mkItem({ key: "work:wc", type: "comic", title: "合成漫画", contextId: "prj_a", contextName: "合集解说", materialId: "mat_wc", open: { kind: "work", id: "wc", mediaKind: "comic" } }),
      mkItem({ key: "resource:res_c1", type: "comic", title: "漫画一", contextId: "prj_a", contextName: "合集解说", materialId: "mat_c1", open: { kind: "resource", id: "res_c1", workId: "wc", mediaKind: "comic" } }),
      mkItem({ key: "work:wn", type: "novel", title: "合成小说", contextId: "prj_a", contextName: "合集解说", materialId: "mat_wn", open: { kind: "work", id: "wn", mediaKind: "novel" } }),
      mkItem({ key: "resource:res_n1", type: "novel", title: "小说正文", contextId: "prj_a", contextName: "合集解说", materialId: "mat_n1", open: { kind: "resource", id: "res_n1", workId: "wn", mediaKind: "novel" } }),
    ];
    start({
      overrides: {
        "workspace.sidebar": (input) => singleView(String(input.view), (input.contextId as string | null) ?? null, input.contextId === "prj_a" ? projectItems : []),
        "works.open": (input) => ({
          workId: input.resourceId === "res_c1" ? "wc" : input.resourceId === "res_n1" ? "wn" : "wv",
          shelf: "reading",
          promoted: false,
        }),
        "library.read": (input) => ({
          resourceId: String(input.resourceId),
          revisionId: "rev_res_n1",
          title: "合成小说",
          format: "txt",
          warnings: [],
          toc: [],
          parts: [{ id: "body", kind: "body", length: 11, textLayer: true }],
          slice: { partId: "body", text: "这是一段合成小说正文。", start: 0, end: 11, kind: "text", textLayer: true },
          source: { available: true },
        }),
      },
    });

    const sidebar = await screen.findByTestId("sidebar");
    await switchWorkspaceTo("prj_a");
    await waitFor(() => expect(screen.getByTestId("sidebar-item-resource-res_v1")).toBeTruthy());

    fireEvent.click(screen.getByTestId("sidebar-item-resource-res_v1"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBe("true"));
    expect(screen.getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    fireEvent.click(screen.getByTestId("sidebar-item-work-wv"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBe("true"));
    expect(screen.getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    fireEvent.click(screen.getByTestId("sidebar-item-resource-res_c1"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-resource-res_c1").getAttribute("aria-current")).toBe("true"));
    expect(screen.getByTestId("sidebar-item-work-wc").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    fireEvent.click(screen.getByTestId("sidebar-item-resource-res_n1"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-resource-res_n1").getAttribute("aria-current")).toBe("true"));
    expect(screen.getByTestId("sidebar-item-work-wn").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);
  });

  it("highlights only the active workspace's row when switching across 最近 and multiple projects with shared items", async () => {
    const recentItems: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "合成动画", contextId: null, contextName: null, open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
    ];
    const itemsA: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "合成动画", contextId: "prj_a", contextName: "合集解说", materialId: "mat_wa", open: { kind: "work", id: "wv", mediaKind: "video" } }),
      mkItem({ key: "resource:res_v1", type: "video", title: "开场", contextId: "prj_a", contextName: "合集解说", materialId: "mat_ra", open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
    ];
    const upperA: SidebarItem[] = [
      mkItem({ key: "note:n1", type: "note", title: "共享笔记", contextId: "prj_a", contextName: "合集解说", materialId: "mat_na", open: { kind: "note", id: "n1" } }),
    ];
    const itemsB: SidebarItem[] = [
      mkItem({ key: "resource:res_v1", type: "video", title: "开场", contextId: "prj_b", contextName: "第二个项目", materialId: "mat_rb", open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
    ];
    const upperB: SidebarItem[] = [
      mkItem({ key: "note:n1", type: "note", title: "共享笔记", contextId: "prj_b", contextName: "第二个项目", materialId: "mat_nb", open: { kind: "note", id: "n1" } }),
    ];
    start({
      overrides: {
        "workspace.sidebar": (input) => {
          const cid = (input.contextId as string | null) ?? null;
          if (cid === "prj_a") return singleView(String(input.view), "prj_a", itemsA, upperA);
          if (cid === "prj_b") return singleView(String(input.view), "prj_b", itemsB, upperB);
          return singleView(String(input.view), null, recentItems, []);
        },
        "notes.get": () => ({ objectId: "n1", revision: 1, title: "共享笔记", tags: [], blocks: [] }),
      },
    });

    const sidebar = await screen.findByTestId("sidebar");
    await switchWorkspaceTo("prj_a");
    await waitFor(() => expect(screen.getByTestId("sidebar-item-resource-res_v1")).toBeTruthy());

    fireEvent.click(screen.getByTestId("sidebar-item-resource-res_v1"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBe("true"));
    expect(screen.getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    fireEvent.click(screen.getByTestId("sidebar-item-note-n1"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-note-n1").getAttribute("aria-current")).toBe("true"));
    expect(markedIn(sidebar)).toHaveLength(1);

    await switchWorkspaceTo("prj_b");
    await waitFor(() => expect(screen.getByTestId("sidebar-item-note-n1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("sidebar-item-note-n1"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-note-n1").getAttribute("aria-current")).toBe("true"));
    expect(markedIn(sidebar)).toHaveLength(1);
  });

  it("keeps the merged 最近 work row highlighted when switching episodes while 最近 is active", async () => {
    const recentItems: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "合成动画", contextId: null, contextName: null, open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
    ];
    start({
      overrides: {
        "workspace.sidebar": (input) => singleView(String(input.view), (input.contextId as string | null) ?? null, input.contextId ? [] : recentItems),
      },
    });

    const sidebar = await screen.findByTestId("sidebar");
    await waitFor(() => expect(screen.getByTestId("sidebar-item-resource-res_v1")).toBeTruthy());

    fireEvent.click(screen.getByTestId("sidebar-item-resource-res_v1"));
    await waitFor(() => expect(screen.getByTestId("video-reader")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBe("true"));
    expect(markedIn(sidebar)).toHaveLength(1);

    fireEvent.click(screen.getByTestId("video-episodes"));
    fireEvent.click(screen.getByTestId("video-episodes-res_v2"));
    await waitFor(() => expect(focusedTitle()).toContain("第 2 话"));
    expect(screen.getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBe("true");
    expect(markedIn(sidebar)).toHaveLength(1);
  });

  it("keeps the delete confirmation modal alive past the hover-close timer when deleting from a folded sidebar card", async () => {
    const deleted: string[][] = [];
    const host = start({
      overrides: {
        "conversation.delete": (input) => {
          const ids = input.sessionIds as string[];
          deleted.push(ids);
          return { removed: ids, skipped: [], counts: { sessions: ids.length }, replaced: {} };
        },
      },
    });
    await waitFor(() => expect(screen.getByTestId("shell-sidebar")).toBeTruthy());
    fireEvent.click(screen.getByTestId("shell-sidebar-toggle"));
    await waitFor(() => expect(screen.queryByTestId("shell-sidebar")).toBeNull());
    fireEvent.mouseEnter(screen.getByTestId("shell-sidebar-toggle"));
    await waitFor(() => expect(screen.getByTestId("shell-sidebar").getAttribute("data-shell-state")).toBe("overlay"));
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());

    fireEvent.contextMenu(screen.getByTestId("session-open-ses_old"));
    fireEvent.click(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "删除对话…" }));
    await waitFor(() => expect(screen.getByTestId("sidebar-delete-confirm")).toBeTruthy());

    fireEvent.mouseLeave(screen.getByTestId("shell-sidebar"));
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(screen.getByTestId("sidebar-delete-confirm")).toBeTruthy();

    fireEvent.click(screen.getByTestId("sidebar-delete-cancel"));
    await waitFor(() => expect(screen.queryByTestId("sidebar-delete-confirm")).toBeNull());
    await waitFor(() => expect(screen.queryByTestId("shell-sidebar")).toBeNull());
    expect(deleted).toEqual([]);

    fireEvent.mouseEnter(screen.getByTestId("shell-sidebar-toggle"));
    await waitFor(() => expect(screen.getByTestId("shell-sidebar").getAttribute("data-shell-state")).toBe("overlay"));
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());
    fireEvent.contextMenu(screen.getByTestId("session-open-ses_old"));
    fireEvent.click(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "删除对话…" }));
    await waitFor(() => expect(screen.getByTestId("sidebar-delete-confirm")).toBeTruthy());
    fireEvent.mouseLeave(screen.getByTestId("shell-sidebar"));
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(screen.getByTestId("sidebar-delete-confirm")).toBeTruthy();

    fireEvent.click(screen.getByTestId("sidebar-delete-ok"));
    await waitFor(() => expect(deleted).toEqual([["ses_old"]]));
    expect(host.of("conversation.delete")).toHaveLength(1);
    await waitFor(() => expect(screen.queryByTestId("sidebar-delete-confirm")).toBeNull());
    await waitFor(() => expect(screen.queryByTestId("shell-sidebar")).toBeNull());
  });

  it("does not show the running-task toast when conversation.delete skips a missing session", async () => {
    start({
      overrides: {
        "conversation.delete": (input) => ({
          removed: [],
          skipped: (input.sessionIds as string[]).map((sessionId) => ({ sessionId, reason: "missing" })),
          counts: { sessions: 0 },
          replaced: {},
        }),
      },
    });
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());
    fireEvent.contextMenu(screen.getByTestId("session-open-ses_old"));
    fireEvent.click(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "删除对话…" }));
    await waitFor(() => expect(screen.getByTestId("sidebar-delete-ok")).toBeTruthy());
    fireEvent.click(screen.getByTestId("sidebar-delete-ok"));
    await waitFor(() => expect(screen.queryByTestId("sidebar-delete-confirm")).toBeNull());
    expect(document.body.textContent).not.toContain("任务还在进行");
  });

  it("distinguishes Home mixed-list pills for works (动漫/漫画/小说) vs standalone episodes (剧集/单话/分卷)", async () => {
    const projectItems: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "相反的你和我", contextId: "prj_a", contextName: "合集解说", materialId: "mat_wv", open: { kind: "work", id: "wv", mediaKind: "video" } }),
      mkItem({ key: "resource:res_v1", type: "video", title: "相反的你和我 · 第 1 集", detail: "[SweetSub] Ep 01.mkv", contextId: "prj_a", contextName: "合集解说", materialId: "mat_rv1", open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
      mkItem({ key: "work:wc", type: "comic", title: "合成漫画", contextId: "prj_a", contextName: "合集解说", materialId: "mat_wc", open: { kind: "work", id: "wc", mediaKind: "comic" } }),
      mkItem({ key: "resource:res_c1", type: "comic", title: "合成漫画 · 第 1 话", contextId: "prj_a", contextName: "合集解说", materialId: "mat_rc1", open: { kind: "resource", id: "res_c1", workId: "wc", mediaKind: "comic" } }),
      mkItem({ key: "work:wn", type: "novel", title: "合成小说", contextId: "prj_a", contextName: "合集解说", materialId: "mat_wn", open: { kind: "work", id: "wn", mediaKind: "novel" } }),
      mkItem({ key: "resource:res_n1", type: "novel", title: "合成小说 · 第 1 卷", contextId: "prj_a", contextName: "合集解说", materialId: "mat_rn1", open: { kind: "resource", id: "res_n1", workId: "wn", mediaKind: "novel" } }),
    ];
    const recentItems: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "相反的你和我", contextId: null, contextName: null, open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
      mkItem({ key: "resource:res_solo", type: "video", title: "孤立单集", contextId: null, contextName: null, open: { kind: "resource", id: "res_solo", workId: null, mediaKind: "video" } }),
    ];

    expect(sidebarPillKey(projectItems[0]!)).toBe("nav.video");
    expect(sidebarPillKey(projectItems[1]!)).toBe("sidebar.pill.episode.video");
    expect(sidebarPillKey(projectItems[3]!)).toBe("sidebar.pill.episode.comic");
    expect(sidebarPillKey(projectItems[5]!)).toBe("sidebar.pill.episode.novel");
    expect(sidebarPillKey(recentItems[0]!)).toBe("nav.video");
    expect(sidebarPillKey(recentItems[1]!)).toBe("sidebar.pill.episode.video");

    start({
      overrides: {
        "workspace.sidebar": (input) => singleView(String(input.view), (input.contextId as string | null) ?? null, input.contextId === "prj_a" ? projectItems : recentItems),
      },
    });

    // In "最近": merged work keeps 动漫, solo file shows 剧集.
    await waitFor(() => expect(screen.getByTestId("sidebar-item-resource-res_v1")).toBeTruthy());
    expect(within(screen.getByTestId("sidebar-item-resource-res_v1")).getByTestId("sidebar-pill").textContent).toBe("动漫");
    expect(within(screen.getByTestId("sidebar-item-resource-res_solo")).getByTestId("sidebar-pill").textContent).toBe("剧集");

    // In Project A: works show 动漫/漫画/小说 and explicit episodes show 剧集/单话/分卷.
    await switchWorkspaceTo("prj_a");
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wv")).toBeTruthy());
    expect(within(screen.getByTestId("sidebar-item-work-wv")).getByTestId("sidebar-pill").textContent).toBe("动漫");
    expect(within(screen.getByTestId("sidebar-item-resource-res_v1")).getByTestId("sidebar-pill").textContent).toBe("剧集");
    expect(within(screen.getByTestId("sidebar-item-work-wc")).getByTestId("sidebar-pill").textContent).toBe("漫画");
    expect(within(screen.getByTestId("sidebar-item-resource-res_c1")).getByTestId("sidebar-pill").textContent).toBe("单话");
    expect(within(screen.getByTestId("sidebar-item-work-wn")).getByTestId("sidebar-pill").textContent).toBe("小说");
    expect(within(screen.getByTestId("sidebar-item-resource-res_n1")).getByTestId("sidebar-pill").textContent).toBe("分卷");
  });

  it("highlights a collapsed project work row while reading its episode, and keeps strict single highlight when an explicit resource row exists", async () => {
    const projectWork = mkItem({
      key: "work:wv", type: "video", title: "合成动画", contextId: "prj_a", contextName: "合集解说", materialId: "mat_wa",
      open: { kind: "work", id: "wv", mediaKind: "video" },
    });
    const readerEp1 = { kind: "reader" as const, target: { resourceId: "res_v1", workId: "wv", mediaKind: "video" } };
    expect(tabShows(readerEp1, projectWork, "prj_a", { hasExplicitResource: false })).toBe(true);
    expect(tabShows(readerEp1, projectWork, "prj_a", { hasExplicitResource: true })).toBe(false);
    expect(tabShows(readerEp1, projectWork, "prj_b", { hasExplicitResource: false })).toBe(false);

    const itemsA: SidebarItem[] = [projectWork];
    const itemsB: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "合成动画", contextId: "prj_b", contextName: "第二个项目", materialId: "mat_wb", open: { kind: "work", id: "wv", mediaKind: "video" } }),
      mkItem({ key: "resource:res_v1", type: "video", title: "合成动画 · 第 1 话", contextId: "prj_b", contextName: "第二个项目", materialId: "mat_rb1", open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
    ];
    start({
      overrides: {
        "workspace.sidebar": (input) => {
          const cid = (input.contextId as string | null) ?? null;
          return singleView(String(input.view), cid, cid === "prj_a" ? itemsA : cid === "prj_b" ? itemsB : []);
        },
      },
    });

    const sidebar = await screen.findByTestId("sidebar");
    await switchWorkspaceTo("prj_a");
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wv")).toBeTruthy());

    // Open Work Home in prj_a, then launch episode 1 inside prj_a: collapsed work row stays highlighted alone.
    fireEvent.click(screen.getByTestId("sidebar-item-work-wv"));
    await waitFor(() => expect(screen.getByTestId("work-read")).toBeTruthy());
    fireEvent.click(screen.getByTestId("work-read"));
    await waitFor(() => expect(screen.getByTestId("video-reader")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBe("true"));
    expect(markedIn(sidebar)).toHaveLength(1);

    // Switch to prj_b where explicit resource:res_v1 IS present: only resource:res_v1 highlights.
    await switchWorkspaceTo("prj_b");
    await waitFor(() => expect(screen.getByTestId("sidebar-item-resource-res_v1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("sidebar-item-resource-res_v1"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBe("true"));
    expect(screen.getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    // Switch to episode 2 inside prj_b (no explicit resource:res_v2 row): highlight falls back cleanly to prj_b's work:wv row alone.
    const visibleTestId = (id: string) => screen.queryAllByTestId(id).find((node) => !node.closest('[data-hidden-layer="true"]'));
    await waitFor(() => expect(visibleTestId("video-episodes")).toBeTruthy());
    fireEvent.click(visibleTestId("video-episodes")!);
    fireEvent.click(visibleTestId("video-episodes-res_v2")!);
    await waitFor(() => expect(focusedTitle()).toContain("第 2 话"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBe("true"));
    expect(screen.getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);
  });
});

describe("A-155 auto-added project materials badge and undo toast", () => {
  const makeItem = (item: Pick<SidebarItem, "key" | "type" | "title" | "open"> & Partial<SidebarItem>): SidebarItem => ({
    detail: null, contextId: null, contextName: null, updatedAt: "2026-01-05T00:00:00.000Z", running: false, materialId: null, coverId: null, progress: null,
    ...item,
  });

  it("marks auto-added works with 自动 in both home list and media cover views, and omits it on manual works and recent rows", async () => {
    const projectItems: SidebarItem[] = [
      makeItem({ key: "work:wc_auto", type: "comic", title: "自动加入漫画", contextId: "prj_a", contextName: "合集解说", materialId: "mat_auto", autoAdded: true, open: { kind: "work", id: "wc_auto", mediaKind: "comic" } }),
      makeItem({ key: "work:wc_manual", type: "comic", title: "手动加入漫画", contextId: "prj_a", contextName: "合集解说", materialId: "mat_manual", open: { kind: "work", id: "wc_manual", mediaKind: "comic" } }),
    ];
    const recentItems: SidebarItem[] = [
      makeItem({ key: "work:wc_auto", type: "comic", title: "自动加入漫画", contextId: null, contextName: null, open: { kind: "resource", id: "res_c1", workId: "wc_auto", mediaKind: "comic" } }),
    ];
    start({
      overrides: {
        "workspace.sidebar": (input) => {
          const view = String(input.view);
          const cid = (input.contextId as string | null) ?? null;
          const items = cid === "prj_a" ? projectItems : recentItems;
          return {
            view,
            contextId: cid,
            workspaces: WORKSPACES,
            groups: [{
              contextId: cid,
              kind: cid ? "project" : "recent",
              name: cid ? "合集解说" : "最近",
              sections: view === "home"
                ? [{ type: "workspace", total: 0, items: [], loaded: true, nextCursor: null }, { type: "works", total: items.length, items, loaded: true, nextCursor: null }]
                : [{ type: "works", total: items.length, items, loaded: true, nextCursor: null }],
            }],
            hiddenRecent: null,
            downloads: null,
          };
        },
      },
    });

    // In "最近": no 自动 badge.
    const recentRow = await screen.findByTestId("sidebar-item-resource-res_c1");
    expect(within(recentRow).queryByTestId("sidebar-auto-badge")).toBeNull();

    // Switch to Project A: auto-added work shows both 自动 badge and kind pill; manual work shows no 自动 badge.
    await switchWorkspaceTo("prj_a");
    const autoRow = await screen.findByTestId("sidebar-item-work-wc_auto");
    const manualRow = screen.getByTestId("sidebar-item-work-wc_manual");
    expect(within(autoRow).getByTestId("sidebar-auto-badge").textContent).toBe("自动");
    expect(within(autoRow).getByTestId("sidebar-pill").textContent).toBe("漫画");
    expect(within(manualRow).queryByTestId("sidebar-auto-badge")).toBeNull();
    expect(within(manualRow).getByTestId("sidebar-pill").textContent).toBe("漫画");

    // Comic view defaults to cover grid: 自动 badge still renders on the auto-added cover, not on the manual cover.
    fireEvent.click(screen.getByTestId("nav-comic"));
    await waitFor(() => expect(screen.getByTestId("sidebar-covers")).toBeTruthy());
    expect(within(screen.getByTestId("sidebar-item-work-wc_auto")).getByTestId("sidebar-auto-badge").textContent).toBe("自动");
    expect(within(screen.getByTestId("sidebar-item-work-wc_manual")).queryByTestId("sidebar-auto-badge")).toBeNull();
  });

  it("shows an undo toast when opening a new work in a project, removes and excludes it on undo, and does not re-toast already-present works", async () => {
    let materials: Array<{ id: string; kind: string; targetId: string; label: string; origin: "manual" | "auto" }> = [];
    const excluded = new Set<string>();
    const workList = [
      { id: "wc_new", title: "新打开漫画", mediaKind: "comic", author: null, shelf: "none", coverId: null, lastResource: { id: "res_cnew", title: "第 1 话" }, progress: 0, finishedCount: 0, resourceCount: 1, versionCount: 1, outsideCount: 0, missingCount: 0, linked: false, createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null },
      { id: "wc_kept", title: "已有漫画", mediaKind: "comic", author: null, shelf: "none", coverId: null, lastResource: { id: "res_ckept", title: "第 1 话" }, progress: 0, finishedCount: 0, resourceCount: 1, versionCount: 1, outsideCount: 0, missingCount: 0, linked: false, createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null },
    ];
    materials.push({ id: "mat_kept", kind: "work", targetId: "wc_kept", label: "已有漫画", origin: "manual" });

    const host = start({
      overrides: {
        "workspace.sidebar": (input) => {
          const view = String(input.view);
          const cid = (input.contextId as string | null) ?? null;
          const items: SidebarItem[] = cid === "prj_a"
            ? materials.map((entry) => makeItem({
              key: `work:${entry.targetId}`, type: "comic", title: entry.label, contextId: "prj_a", contextName: "合集解说",
              materialId: entry.id, ...(entry.origin === "auto" ? { autoAdded: true } : {}),
              open: { kind: "work", id: entry.targetId, mediaKind: "comic" },
            }))
            : [];
          return {
            view,
            contextId: cid,
            workspaces: WORKSPACES,
            groups: [{
              contextId: cid,
              kind: cid ? "project" : "recent",
              name: cid ? "合集解说" : "最近",
              sections: view === "home"
                ? [{ type: "workspace", total: 0, items: [], loaded: true, nextCursor: null }, { type: "works", total: items.length, items, loaded: true, nextCursor: null }]
                : [{ type: "works", total: items.length, items, loaded: true, nextCursor: null }],
            }],
            hiddenRecent: null,
            downloads: null,
          };
        },
        "works.list": (input) => {
          const items = input.kind === "comic" || !input.kind ? workList : [];
          return { items, total: items.length, nextCursor: null };
        },
        "works.get": (input) => {
          const id = String(input.workId ?? "wc_new");
          const entry = workList.find((item) => item.id === id) ?? workList[0]!;
          return {
            ...entry,
            originalTitle: entry.title, fields: {}, override: { fields: {}, locked: [], cleared: [] }, links: [], snapshots: [],
            coverState: "auto", coverCount: 0,
            resources: [{ id: entry.lastResource!.id, title: "第 1 话", kind: "comic", ordinalLabel: "第 1 话", revisionId: `rev_${id}`, available: true, outside: false, total: 1, progress: { percent: 0, completion: "new", locator: null, lastInteractionAt: null } }],
          };
        },
        "project.addMaterial": (input) => {
          const kind = String(input.kind);
          const targetId = String(input.targetId);
          const origin = (input.origin === "auto" ? "auto" : "manual") as "auto" | "manual";
          const existing = materials.find((entry) => entry.kind === kind && entry.targetId === targetId);
          if (existing) return { ...existing, state: "ok", addedAt: "2026-01-01T00:00:00.000Z", created: false };
          if (origin === "auto" && excluded.has(`${kind}:${targetId}`)) return { skipped: "excluded" };
          const added = { id: `mat_${materials.length + 1}`, kind, targetId, label: String(input.label ?? targetId), origin };
          materials = [...materials, added];
          return { ...added, state: "ok", addedAt: "2026-01-01T00:00:00.000Z", created: true };
        },
        "project.removeMaterial": (input) => {
          const removed = materials.find((entry) => entry.id === input.materialId);
          if (removed) {
            excluded.add(`${removed.kind}:${removed.targetId}`);
            materials = materials.filter((entry) => entry.id !== input.materialId);
          }
          return { projectId: input.projectId, materialId: input.materialId };
        },
      },
    });

    const activeHost = () => within(document.querySelector('[data-testid="context-host"][data-active="true"]') as HTMLElement);
    await switchWorkspaceTo("prj_a");
    fireEvent.click(screen.getByTestId("sidebar-entry-library"));
    await waitFor(() => expect(activeHost().getByTestId("open-res_cnew")).toBeTruthy());
    fireEvent.click(activeHost().getByTestId("open-res_cnew"));

    await waitFor(() => expect(screen.getByTestId("toast-notice").textContent).toContain("已自动将《新打开漫画》加入当前项目"));
    const undoBtn = screen.getByTestId("toast-notice-action");
    expect(undoBtn.textContent).toBe("撤销");
    await waitFor(() => {
      expect(within(screen.getByTestId("sidebar-item-work-wc_new")).getByTestId("sidebar-auto-badge").textContent).toBe("自动");
    });

    fireEvent.click(undoBtn);
    await waitFor(() => expect(host.of("project.removeMaterial")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("sidebar-item-work-wc_new")).toBeNull());

    fireEvent.click(activeHost().getByTestId("work-back"));
    await waitFor(() => expect(activeHost().getByTestId("open-res_cnew")).toBeTruthy());
    fireEvent.click(activeHost().getByTestId("open-res_cnew"));
    await waitFor(() => expect(activeHost().getByTestId("detail-title").textContent).toBe("新打开漫画"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(screen.queryByTestId("toast-notice")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-work-wc_new")).toBeNull();

    fireEvent.click(activeHost().getByTestId("work-back"));
    await waitFor(() => expect(activeHost().getByTestId("open-res_ckept")).toBeTruthy());
    fireEvent.click(activeHost().getByTestId("open-res_ckept"));
    await waitFor(() => expect(activeHost().getByTestId("detail-title").textContent).toBe("已有漫画"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(screen.queryByTestId("toast-notice")).toBeNull();
  });

  it("shows an undo toast for a newly auto-added standalone resource when opened in a reader inside a project, and suppresses it when already present or skipped", async () => {
    const host = start({
      overrides: {
        "project.addMaterial": (input) => {
          if (input.targetId === "res_new") return { id: "mat_r1", kind: "resource", targetId: "res_new", label: "独立资源", state: "ok", addedAt: "2026-01-01T00:00:00.000Z", origin: "auto", created: true };
          if (input.targetId === "res_existing") return { id: "mat_r2", kind: "resource", targetId: "res_existing", label: "已有资源", state: "ok", addedAt: "2026-01-01T00:00:00.000Z", origin: "auto", created: false };
          return { skipped: "excluded" };
        },
        "project.removeMaterial": (input) => ({ projectId: input.projectId, materialId: input.materialId }),
      },
    });
    const notices: Array<{ text?: string; action?: { label: string; onClick: () => void } }> = [];
    const { autoAddMaterial } = await import("../../apps/desktop/src/renderer/lib/materials.ts");
    const { createTranslator } = await import("@manga/i18n");
    const i18n = createTranslator("zh-CN");
    const feedback = { t: i18n.t, setNotice: (text?: string, action?: { label: string; onClick: () => void }) => { notices.push({ text, action }); } };

    await autoAddMaterial("prj_a", "resource", "res_new", "独立资源", feedback);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).toContain("独立资源");
    expect(notices[0]!.action?.label).toBe("撤销");
    notices[0]!.action!.onClick();
    await waitFor(() => expect(host.of("project.removeMaterial").at(-1)?.input).toEqual({ projectId: "prj_a", materialId: "mat_r1" }));

    await autoAddMaterial("prj_a", "resource", "res_existing", "已有资源", feedback);
    await autoAddMaterial("prj_a", "resource", "res_excluded", "已排除资源", feedback);
    await autoAddMaterial(null, "work", "wc_new", "最近作品", feedback);
    expect(notices).toHaveLength(1);
  });
});
