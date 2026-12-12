/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "../../apps/desktop/src/renderer/App.tsx";
import { sidebarPillKey, tabShows } from "../../apps/desktop/src/renderer/sidebar.tsx";
import type { SidebarItem } from "@manga/contracts";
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

const rowsOf = (sidebar: HTMLElement) => [...sidebar.querySelectorAll("[data-opens]")].map((node) => node.textContent);

describe("AT-111 AT-114 AT-119 the home view of the sidebar", () => {
  it("starts a project from the projects' title, lists the projects before the recent things, and names the one on screen (A-110)", async () => {
    start();
    const sidebar = await screen.findByTestId("sidebar");
    // The home's own content comes after its first render; under a loaded parallel run that can be a moment later (LOOP-27).
    const add = await within(sidebar).findByTestId("sidebar-new-project");
    expect(sidebar.getAttribute("data-view")).toBe("home");
    expect(within(sidebar).getByTestId("sidebar-title").textContent).toBe("主页");
    // The home has no "新对话"; "新建项目" is the "+" at the end of the projects' title.
    expect(within(sidebar).queryByTestId("sidebar-new-conversation")).toBeNull();
    expect(add.getAttribute("aria-label")).toBe("新建项目");
    expect(add.closest(".sidebar-group-head")?.querySelector(".sidebar-group-title")?.textContent).toBe("项目");
    expect(within(sidebar).getByTestId("sidebar-search")).toBeTruthy();
    expect(within(sidebar).getByTestId("sidebar-entry-library").textContent).toContain("资源总览");
    expect(within(sidebar).getByTestId("sidebar-entry-projects").textContent).toContain("项目总览");
    await waitFor(() => expect(screen.getByTestId("context-prj_a")).toBeTruthy());
    // The projects come first and then "最近"; the project list holds the unarchived projects.
    const groups = [...sidebar.querySelectorAll("[data-testid='sidebar-projects'], [data-testid='sidebar-recent']")].map((node) => node.getAttribute("data-testid"));
    expect(groups).toEqual(["sidebar-projects", "sidebar-recent"]);
    expect(within(screen.getByTestId("sidebar-projects")).getByText("合集解说")).toBeTruthy();
    expect(within(screen.getByTestId("sidebar-projects")).getByText("第二个项目")).toBeTruthy();
    // The context on screen ("最近" at the start) is marked and open: only free conversations appear in Home "最近" (A-157 Clean Home).
    expect(screen.getByTestId("context-recent").getAttribute("data-current")).toBe("true");
    expect(screen.getByTestId("context-prj_a").getAttribute("data-current")).toBe("false");
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());
    expect(screen.queryByTestId("session-open-ses_book")).toBeNull();
    expect(screen.queryByTestId("session-open-ses_quiet")).toBeNull();
    expect(screen.queryByTestId("session-open-ses_proj")).toBeNull();
    // The home lists every kind in one list (A-103): no kind headings; a pill after each name says the kind, and no row has a leading icon.
    expect(sidebar.querySelector("[data-testid^='sidebar-type-']")).toBeNull();
    const old = screen.getByTestId("session-open-ses_old");
    expect(within(old).getByTestId("sidebar-pill").textContent).toBe("对话");
    expect(old.firstElementChild?.classList.contains("truncate")).toBe(true);
    expect(old.querySelector("svg")).toBeNull();
    expect(screen.getByTestId("sidebar-section-recent-all")).toBeTruthy();
    // "最近" has one title: its own context row, with the clock as its toggle; a project's toggle is a folder, closed while folded.
    expect(within(screen.getByTestId("sidebar-recent")).queryByRole("heading")).toBeNull();
    expect(screen.getByTestId("context-toggle-recent").querySelector("svg")?.getAttribute("class")).toContain("clock");
    expect(screen.getByTestId("context-toggle-prj_a").querySelector("svg")?.getAttribute("class")).toMatch(/lucide-folder(?!-open)/);
    // The open context's list hangs from its guide line.
    expect(screen.getByTestId("guide-recent").contains(old)).toBe(true);
    expect(screen.queryByTestId("guide-prj_a")).toBeNull();
  });

  it("opens and folds a project's things without leaving the context on screen, and keeps what was left open for the next start", async () => {
    const host = start();
    await waitFor(() => expect(screen.getByTestId("context-toggle-prj_a")).toBeTruthy());
    expect(screen.getByTestId("context-toggle-prj_a").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByTestId("context-toggle-prj_a"));
    await waitFor(() => expect(screen.getByTestId("session-open-ses_proj")).toBeTruthy());
    expect(screen.getByTestId("context-toggle-prj_a").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("context-toggle-prj_a").querySelector("svg")?.getAttribute("class")).toContain("folder-open");
    // The running conversation carries the mark; the context on screen stays "最近".
    expect(within(screen.getByTestId("session-open-ses_proj")).getByRole("img").getAttribute("data-mark")).toBe("running");
    expect(screen.getByTestId("context-recent").getAttribute("data-current")).toBe("true");
    // The choice is saved with the rail's own preference, in the order it was made, and outlives the window being drawn again.
    await waitFor(() => expect(host.state.rail.open.home).toContain("prj_a"));
    expect(host.of("settings.setShell").at(-1)?.input.rail.open.home).toContain("prj_a");
    cleanup();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("session-open-ses_proj")).toBeTruthy());
    fireEvent.click(screen.getByTestId("context-toggle-prj_a"));
    await waitFor(() => expect(screen.queryByTestId("session-open-ses_proj")).toBeNull());
    // The context on screen cannot be folded away: its own toggle is off.
    expect((screen.getByTestId("context-toggle-recent") as HTMLButtonElement).disabled).toBe(true);
  });

  it("switches the context from a project's name: its own tabs and conversation, and the last context is kept for the next start", async () => {
    const host = start();
    await waitFor(() => expect(screen.getByTestId("context-open-prj_a")).toBeTruthy());
    fireEvent.click(screen.getByTestId("context-open-prj_a"));
    await waitFor(() => expect(screen.getByTestId("context-prj_a").getAttribute("data-current")).toBe("true"));
    expect(screen.getByTestId("context-recent").getAttribute("data-current")).toBe("false");
    // The project's own conversations are in view now (the context on screen is open), and the recent ones are not.
    await waitFor(() => expect(screen.getByTestId("session-open-ses_proj")).toBeTruthy());
    await waitFor(() => expect(host.of("workspace.setLastContext").at(-1)?.input).toEqual({ contextId: "prj_a" }));
    // A project's tabs are loaded from its own saved arrangement, and the sidebar stays on the view it was on.
    expect(host.of("workspace.loadContext").map((call) => call.input.contextId)).toContain("prj_a");
    expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("home");
    // Back to "最近".
    fireEvent.click(screen.getByTestId("context-open-recent"));
    await waitFor(() => expect(screen.getByTestId("context-recent").getAttribute("data-current")).toBe("true"));
    await waitFor(() => expect(host.of("workspace.setLastContext").at(-1)?.input).toEqual({ contextId: null }));
  });

  it("hides the project group and the new-project button while the projects module is off, and the new-conversation button while the agent is", async () => {
    installHost({ facets: ["library", "settings", "comic", "video", "notes"] });
    render(<App />);
    await screen.findByTestId("sidebar");
    await stay();
    expect(screen.queryByTestId("sidebar-new-project")).toBeNull();
    expect(screen.queryByTestId("sidebar-projects")).toBeNull();
    expect(screen.queryByTestId("sidebar-new-conversation")).toBeNull();
    expect(screen.queryByTestId("sidebar-entry-projects")).toBeNull();
    // What stays is the recent group and the search; no view of the rail is offered for a module that is off.
    expect(screen.getByTestId("sidebar-recent")).toBeTruthy();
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

  it("shows five conversations in the flat timeline and the rest behind a button that says how many, and takes the rest a page at a time", async () => {
    const host = installHost({ facets: FACETS, projects: [{ id: "prj_a", name: "合集解说" }] });
    for (let n = 1; n <= 8; n += 1) host.sessions.push(row(`ses_n${n}`, `第 ${n} 段`, "shared", null));
    render(<App />);
    fireEvent.click(await screen.findByTestId("nav-conversation"));
    await waitFor(() => expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("conversation"));
    await waitFor(() => expect(screen.getByTestId("sidebar-more-conversation")).toBeTruthy());
    expect(screen.getAllByTestId(/^session-open-ses_/).length).toBe(5);
    // Nine conversations are listed ("会话 1" and the eight added): four stay behind the button.
    expect(screen.getByTestId("sidebar-more-conversation").textContent).toContain("4");
    fireEvent.click(screen.getByTestId("sidebar-more-conversation"));
    await waitFor(() => expect(screen.getAllByTestId(/^session-open-ses_/).length).toBe(9));
    expect(screen.queryByTestId("sidebar-more-conversation")).toBeNull();
    // The second page was asked with the cursor of the first, and not every conversation again.
    expect(host.of("workspace.items").at(-1)?.input).toMatchObject({ view: "conversation", contextId: null, conversationFilter: "all", cursor: "5" });
  });

  it("lists the one kind of the view by project, names the view and its management entry, and keeps the view for the next start", async () => {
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
    // A view of one kind has the entries of that kind only: no conversation button; a project is still made from the projects' title.
    expect(within(sidebar).queryByTestId("sidebar-new-conversation")).toBeNull();
    expect(within(sidebar).queryAllByTestId("sidebar-new-project")).toHaveLength(1);
    expect(within(sidebar).getByTestId("sidebar-new-project").closest(".sidebar-group-head")).toBeTruthy();
    // "最近" is open: the comic of no project is in view, the other kind is not, and the project's own comic waits behind its group.
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc2")).toBeTruthy());
    expect(screen.queryByTestId("sidebar-item-work-wv")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-work-wc")).toBeNull();
    expect(screen.queryByTestId("sidebar-type-recent-comic")).toBeNull();
    fireEvent.click(screen.getByTestId("context-toggle-prj_a"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc")).toBeTruthy());
    await waitFor(() => expect(host.state.rail.view).toBe("comic"));
    // A project with nothing of the kind says so once it is opened.
    fireEvent.click(screen.getByTestId("context-toggle-prj_b"));
    await waitFor(() => expect(screen.getByTestId("sidebar-empty-prj_b").textContent).toContain("还没有漫画"));
  });

  it("opens a thing of a project in that project's context, and leaves the sidebar on its view", async () => {
    const host = start({ items: [{ type: "comic", id: "wc", title: "合成漫画", contextId: "prj_a" }] });
    fireEvent.click(await screen.findByTestId("nav-comic"));
    await waitFor(() => expect(screen.getByTestId("context-toggle-prj_a")).toBeTruthy());
    fireEvent.click(screen.getByTestId("context-toggle-prj_a"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc")).toBeTruthy());
    fireEvent.click(screen.getByTestId("sidebar-item-work-wc"));
    // The context is switched first, so the tab opens in the project's own arrangement, and the view is still the comic's.
    await waitFor(() => expect(screen.getByTestId("context-prj_a").getAttribute("data-current")).toBe("true"));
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
    // A conversation tab in front of the home's library tab.
    fireEvent.click(await screen.findByTestId("nav-conversation"));
    fireEvent.click(within(screen.getByTestId("sidebar")).getByTestId("sidebar-new-conversation"));
    await waitFor(() => expect(focusedTitle()).toContain("对话"));
    // A work from the home's list: the home's library tab goes to it and comes in front, no second one.
    fireEvent.click(await screen.findByTestId("nav-home"));
    await showTab(/对话/);
    fireEvent.click(await screen.findByTestId("sidebar-item-work-wc2"));
    await waitFor(() => expect(focusedTitle()).toBe("另一本漫画"));
    expect(libraryTabs()).toHaveLength(1);
    // Another tab in front again, then the comic view's management entry: in that view a library tab of its own, one.
    fireEvent.click(await screen.findByTestId("nav-comic"));
    fireEvent.click(await screen.findByTestId("sidebar-manage"));
    await waitFor(() => expect(focusedTitle()).not.toBe("另一本漫画"));
    expect(libraryTabs()).toHaveLength(1);
    expect(libraryTabs()[0]!.getAttribute("data-focused")).toBe("true");
  });

  it("shows the downloads navigation sidebar with status filters, speed pill, and settings shortcut without projects", async () => {
    start({ facets: [...FACETS, "acquisition"] });
    fireEvent.click(await screen.findByTestId("nav-downloads"));
    await waitFor(() => expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("downloads"));
    expect(await screen.findByTestId("sidebar-downloads")).toBeTruthy();
    expect(screen.getByTestId("sidebar-downloads-filters")).toBeTruthy();
    expect(screen.getByTestId("sidebar-downloads-count-all").textContent).toBe("0");
    expect(screen.getByTestId("sidebar-downloads-speed").textContent).toContain("不限速");
    expect(screen.getByTestId("sidebar-downloads-settings").textContent).toContain("下载设置");
    expect(screen.queryByTestId("sidebar-projects")).toBeNull();
    expect(screen.getByTestId("sidebar-manage").textContent).toContain("全部任务");
    expect(screen.getByTestId("sidebar-downloads-search").textContent).toContain("搜索资源");
  });

  it("reads its list again, once for a burst, when a change is made outside it, and not for a position saved inside a project", async () => {
    const items: HostItem[] = [{ type: "comic", id: "wc2", title: "另一本漫画", contextId: null }];
    const host = start({ items });
    fireEvent.click(await screen.findByTestId("nav-comic"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc2")).toBeTruthy());
    const pause = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, LISTS_CHANGED_WAIT_MS + 100)); });
    await pause();
    const asked = host.of("workspace.sidebar").length;
    // A reader adds what it opened to the materials and a note is written at once: the new row comes without a click, from one question.
    items.push({ type: "comic", id: "wc3", title: "刚加入的漫画", contextId: null });
    await act(async () => {
      await attempt("project.addMaterial", { projectId: "prj_a", kind: "resource", targetId: "res_new", origin: "auto" });
      await attempt("notes.create", { title: "笔记" });
    });
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc3")).toBeTruthy());
    await pause();
    expect(host.of("workspace.sidebar").length).toBe(asked + 1);
    // A position saved in a project is not a change of "最近"; one saved in "最近" is, once for the same resource.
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
    start({ overrides: { "workspace.sidebar": () => { calls += 1; return calls === 1 ? { nonsense: true } : { view: "home", groups: [], downloads: null }; } } });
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

  it("offers a project's home, a new name and archiving from its right-click menu, and no move or delete there", async () => {
    const host = start({ overrides: { "project.update": () => ({}) } });
    await waitFor(() => expect(screen.getByTestId("context-open-prj_a")).toBeTruthy());
    fireEvent.contextMenu(screen.getByTestId("context-open-prj_a"), { clientX: 40, clientY: 100 });
    const menu = screen.getByTestId("sidebar-menu");
    expect(within(menu).getAllByRole("menuitem").map((node) => (node.textContent ?? "").trim())).toEqual(["打开项目主页", "重命名", "归档项目"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "归档项目" }));
    await waitFor(() => expect(host.of("project.update").at(-1)?.input).toEqual({ projectId: "prj_a", status: "archived" }));
    // Escape and a click elsewhere dismiss a menu.
    fireEvent.contextMenu(screen.getByTestId("context-open-prj_b"), { clientX: 40, clientY: 100 });
    expect(screen.getByTestId("sidebar-menu")).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId("sidebar-menu"), { key: "Escape" });
    expect(screen.queryByTestId("sidebar-menu")).toBeNull();
    fireEvent.contextMenu(screen.getByTestId("context-open-prj_b"), { clientX: 40, clientY: 100 });
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId("sidebar-menu")).toBeNull();
  });

  it("offers to open a thing behind the page and to take a material out of its project, and keeps the rows' text as they were named", async () => {
    const host = start({ items: [{ type: "comic", id: "wc", title: "合成漫画", contextId: "prj_a" }], overrides: { "project.removeMaterial": () => ({}) } });
    fireEvent.click(await screen.findByTestId("nav-comic"));
    await waitFor(() => expect(screen.getByTestId("context-toggle-prj_a")).toBeTruthy());
    fireEvent.click(screen.getByTestId("context-toggle-prj_a"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wc")).toBeTruthy());
    // A medium lists covers by default (A-105): the name, then how far the person got.
    expect([...screen.getByTestId("sidebar").querySelectorAll("[data-opens] .sidebar-cover-title")].map((node) => node.textContent)).toEqual(["合成漫画"]);
    expect(screen.getByTestId("sidebar-covers-prj_a")).toBeTruthy();
    expect(screen.getByTestId("sidebar-item-work-wc").getAttribute("aria-label")).toBe("合成漫画，没看过");
    fireEvent.contextMenu(screen.getByTestId("sidebar-item-work-wc"), { clientX: 40, clientY: 200 });
    expect(within(screen.getByTestId("sidebar-menu")).getAllByRole("menuitem").map((node) => (node.textContent ?? "").trim())).toEqual(["打开", "在后台打开", "从这个项目移除"]);
    fireEvent.click(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "从这个项目移除" }));
    await waitFor(() => expect(host.of("project.removeMaterial").at(-1)?.input).toEqual({ projectId: "prj_a", materialId: "mat_wc" }));
  });
});

describe("AT-123 AT-124 AT-126 the lists after A-103 and A-105", () => {
  it("lists eight things of the home's one list, the rest behind 更多 with its number, and folds them back with 收起", async () => {
    const items: HostItem[] = Array.from({ length: 10 }, (_, index) => ({ type: "comic", id: `c${index}`, title: `漫画 ${index}`, contextId: null, updatedAt: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z` }));
    const host = start({ items });
    await waitFor(() => expect(screen.getByTestId("sidebar-more-recent")).toBeTruthy());
    // Two free conversations and ten comics: twelve top-level items in one list, eight shown.
    expect(screen.getByTestId("guide-recent").querySelectorAll("[data-opens]")).toHaveLength(8);
    expect(screen.getByTestId("sidebar-more-recent").textContent).toBe("更多（4）");
    fireEvent.click(screen.getByTestId("sidebar-more-recent"));
    await waitFor(() => expect(screen.getByTestId("guide-recent").querySelectorAll("[data-opens]")).toHaveLength(12));
    // The page was asked for the whole list, without a kind.
    expect(host.of("workspace.items").at(-1)?.input).not.toHaveProperty("type");
    expect(screen.queryByTestId("sidebar-more-recent")).toBeNull();
    fireEvent.click(screen.getByTestId("sidebar-less-recent"));
    await waitFor(() => expect(screen.getByTestId("guide-recent").querySelectorAll("[data-opens]")).toHaveLength(8));
    expect(screen.getByTestId("sidebar-more-recent")).toBeTruthy();
  });

  it("lists a medium as covers with how far the person got, switches to rows and keeps the choice for the next start", async () => {
    const host = start({ items: [
      { type: "video", id: "wv", title: "合成动画", contextId: null, coverId: null, progress: { percent: 30, episode: "第 3 集" } },
      { type: "video", id: "wv2", title: "另一部动画", contextId: null, progress: { percent: 42, episode: null } },
    ] });
    fireEvent.click(await screen.findByTestId("nav-video"));
    await waitFor(() => expect(screen.getByTestId("sidebar-covers-recent")).toBeTruthy());
    expect(screen.getByTestId("sidebar-item-work-wv").getAttribute("aria-label")).toBe("合成动画，看到第 3 集");
    expect(screen.getByTestId("sidebar-item-work-wv2").getAttribute("aria-label")).toBe("另一部动画，看到 42%");
    expect(screen.getByTestId("sidebar-display").getAttribute("aria-label")).toBe("以列表列出");
    fireEvent.click(screen.getByTestId("sidebar-display"));
    await waitFor(() => expect(screen.queryByTestId("sidebar-covers-recent")).toBeNull());
    expect(screen.getByTestId("sidebar-item-work-wv").textContent).toBe("合成动画看到第 3 集");
    await waitFor(() => expect(host.state.rail.display.video).toBe("list"));
    cleanup();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("sidebar-item-work-wv")).toBeTruthy());
    expect(screen.queryByTestId("sidebar-covers-recent")).toBeNull();
    expect(screen.getByTestId("sidebar-display").getAttribute("data-display")).toBe("list");
  });

  it("marks the row of the tab in front of the main area (A-107)", async () => {
    start();
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());
    expect(screen.getByTestId("session-open-ses_old").getAttribute("aria-current")).toBeNull();
    fireEvent.click(screen.getByTestId("session-open-ses_old"));
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old").getAttribute("aria-current")).toBe("true"));
    expect(screen.getByTestId("session-open-ses_shared").getAttribute("aria-current")).toBeNull();
  });
});

describe("AT-199 the home opens a conversation at its place (A-148), while Note and Conversation views open work assets cleanly (A-156, A-157)", () => {
  const dock = () => within(screen.getByTestId("shell-dock"));
  const NOTE = {
    kind: "note" as const, id: "note_w", title: "作品的笔记", preview: "一段合成文字", text: "一段合成文字", at: "2026-11-28T08:00:00.000Z",
    workId: "wv", workTitle: "合成动画", mediaKind: "video", resourceId: null, resourceLabel: null, unitKind: null, unitType: null, unitNumber: null, unitLabel: null,
    tags: [], stage: null, audioState: null, durationMs: null, positionMs: null, pageId: null, pageLabel: null, subtitleText: null, width: null, height: null,
    hasSource: false, quote: null, revision: 1,
  };

  it("opens a project's conversation directly in the main panel from Home (A-159), keeps a free one in the main area, and lists work conversations only in Conversation view", async () => {
    const host = installHost({ facets: FACETS, projects: [{ id: "prj_a", name: "合集解说" }] });
    seed(host);
    host.sessions.push(
      row("ses_w_new", "作品的新话题", "work", null, { targetId: "wv", detail: "合成动画", runCount: 1, place: { kind: "work", id: "wv", mediaKind: "video" }, updatedAt: "2026-01-03T00:00:00.000Z" }),
      row("ses_w_old", "作品的旧话题", "work", null, { targetId: "wv", detail: "合成动画", runCount: 1, place: { kind: "work", id: "wv", mediaKind: "video" }, updatedAt: "2026-01-01T00:00:00.000Z" }),
    );
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());

    // Clean Home (A-157): work conversations do NOT appear in Home "最近".
    expect(screen.queryByTestId("session-open-ses_w_old")).toBeNull();
    expect(screen.queryByTestId("session-open-ses_w_new")).toBeNull();

    // A project's conversation in Home opens directly in the main panel (A-159), and hides duplicate Chat in the right dock.
    fireEvent.click(screen.getByTestId("context-toggle-prj_a"));
    fireEvent.click(await screen.findByTestId("session-open-ses_proj"));
    await waitFor(() => expect(screen.getByTestId("context-prj_a").getAttribute("data-current")).toBe("true"));
    await waitFor(() => expect(focusedTitle()).toBe("合集的一段对话"));
    await waitFor(() => expect(dock().getByTestId("dock-panel").getAttribute("data-chat-hidden")).toBe("true"));
    expect(dock().queryByTestId("dock-tab-chat")).toBeNull();
    expect(dock().getByTestId("dock-tab-all")).toBeTruthy();

    // A free conversation in Home has no place: it opens in the main area.
    if (screen.getByTestId("context-toggle-recent").getAttribute("aria-expanded") !== "true") {
      fireEvent.click(screen.getByTestId("context-toggle-recent"));
    }
    fireEvent.click(await screen.findByTestId("session-open-ses_old"));
    await waitFor(() => expect(focusedTitle()).toBe("旧的一般对话"));

    // Conversation view lists work conversations flat with ownership tag; clicking opens in main area.
    fireEvent.click(screen.getByTestId("nav-conversation"));
    fireEvent.click(await screen.findByTestId("sidebar-filter-conversation-work"));
    const workConvRow = await screen.findByTestId("session-open-ses_w_old");
    expect(within(workConvRow).getByTestId("sidebar-owner-tag").textContent).toBe("合成动画");
    fireEvent.click(workConvRow);
    await waitFor(() => expect(focusedTitle()).toBe("作品的旧话题"));
    await waitFor(() => expect(workConvRow.getAttribute("aria-current")).toBe("true"));
  });

  it("hides all notes in Home, groups them by work + 随手记 in Note view, keeps current context when opening, and preserves the shared-work banner in NotesPage and DockNotesTab", async () => {
    const host = installHost({
      facets: FACETS,
      projects: [{ id: "prj_a", name: "合集解说" }],
      items: [
        { type: "video", id: "wv", title: "合成动画", contextId: "prj_a", updatedAt: "2026-01-05T00:00:00.000Z" },
        { type: "note", id: "note_w", title: "作品的笔记", contextId: null, workId: "wv", workTitle: "合成动画", mediaKind: "video", updatedAt: "2026-01-05T00:00:00.000Z", place: { kind: "work", id: "wv", mediaKind: "video" } },
        { type: "note", id: "note_c", title: "漫画的笔记", contextId: null, workId: "wc", workTitle: "合成漫画", mediaKind: "comic", updatedAt: "2026-01-04T12:00:00.000Z", place: { kind: "work", id: "wc", mediaKind: "comic" } },
        { type: "note", id: "note_loose", title: "随手记内容", contextId: null, updatedAt: "2026-01-04T00:00:00.000Z" },
      ],
      overrides: {
        "notes.get": (input) => {
          const oid = String(input.objectId ?? "");
          if (oid === "note_w") return { objectId: oid, revision: 1, title: "作品的笔记", tags: [], blocks: [{ id: "b1", type: "paragraph", text: "一段合成文字" }], workId: "wv", workTitle: "合成动画" };
          if (oid === "note_c") return { objectId: oid, revision: 1, title: "漫画的笔记", tags: [], blocks: [{ id: "b1", type: "paragraph", text: "漫画笔记" }], workId: "wc", workTitle: "合成漫画" };
          return { objectId: oid, revision: 1, title: "随手记内容", tags: [], blocks: [{ id: "b1", type: "paragraph", text: "自由笔记" }], workId: null, workTitle: null };
        },
        "scope.records": (input) => {
          const scope = input.scope as { kind: string; id?: string };
          const items = (scope.kind === "work" && scope.id === "wv") || (scope.kind === "project" && scope.id === "prj_a")
            ? [NOTE]
            : scope.kind === "work" && scope.id === "wc"
              ? [{ ...NOTE, id: "note_c", title: "漫画的笔记", workId: "wc", workTitle: "合成漫画", mediaKind: "comic" }]
              : [];
          return { scope, items, total: items.length, counts: { all: items.length, note: items.length, recording: 0, screenshot: 0 } };
        },
      },
    });
    seed(host);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());

    // Clean Home: zero notes appear in Home.
    expect(screen.queryByTestId("sidebar-item-note-note_w")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-note-note_c")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-note-note_loose")).toBeNull();

    // Enter project prj_a first, then open Note view: clicking a note opens it in the current project context without switching away!
    fireEvent.click(screen.getByTestId("context-open-prj_a"));
    await waitFor(() => expect(screen.getByTestId("context-prj_a").getAttribute("data-current")).toBe("true"));
    fireEvent.click(screen.getByTestId("nav-note"));
    await waitFor(() => expect(screen.getByTestId("sidebar-item-note-note_w")).toBeTruthy());

    fireEvent.click(screen.getByTestId("sidebar-item-note-note_w"));
    await waitFor(() => expect(focusedTitle()).toBe("作品的笔记"));
    expect(screen.getByTestId("sidebar-item-note-note_w").getAttribute("aria-current")).toBe("true");
    // Shared-work warning banner renders in NotesPage.
    const pageBanner = await screen.findByTestId("note-shared-work-banner");
    expect(pageBanner.textContent).toBe("这条笔记属于《合成动画》，其他地方也会看到这次修改");

    // Scratchpad note opens with NO shared-work banner on its focused panel.
    fireEvent.click(screen.getByTestId("sidebar-item-note-note_loose"));
    await waitFor(() => expect(focusedTitle()).toBe("随手记内容"));
    const focusedPanel = () => document.querySelector<HTMLElement>('[data-testid="context-host"][data-active="true"] [data-testid="tab-panel"][data-focused="true"]')!;
    await waitFor(() => expect(within(focusedPanel()).getByTestId("note-title")).toBeTruthy());
    expect(within(focusedPanel()).queryByTestId("note-shared-work-banner")).toBeNull();
    const front = focusedTab();

    // 在后台打开 from Note view opens behind the active tab.
    fireEvent.contextMenu(screen.getByTestId("sidebar-item-note-note_c"), { clientX: 40, clientY: 200 });
    fireEvent.click(await screen.findByText("在后台打开"));
    await waitFor(() => expect(tabTitles()).toContain("漫画的笔记"));
    expect(focusedTab()).toBe(front);

    // Opening the work page via work group right-click and editing the note in right dock still shows the shared-work banner in DockNotesTab!
    fireEvent.contextMenu(screen.getByTestId("note-group-toggle-wv"), { clientX: 40, clientY: 120 });
    fireEvent.click(await screen.findByText("打开作品主页"));
    await waitFor(() => expect(focusedTitle()).toBe("合成动画"));
    fireEvent.click(await dock().findByTestId("dock-tab-note"));
    fireEvent.click(await dock().findByTestId("dock-note-edit-note_w"));
    const dockHint = await dock().findByTestId("dock-note-shared-hint-note_w");
    expect(dockHint.textContent).toBe("这条笔记属于《合成动画》，其他地方也会看到这次修改");
  });

  it("opens a project conversation in the main panel from Home even when the dock is hidden, and leaves Ctrl + click in background (A-159)", async () => {
    const host = installHost({
      facets: FACETS,
      projects: [{ id: "prj_a", name: "合集解说" }],
      dock: { visible: false },
    });
    seed(host);
    // Even if a legacy item carries a project place, Home opens project conversations in the main area.
    (host.sessions.find((item) => item.sessionId === "ses_proj")!).place = { kind: "project", id: "prj_a" };
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("context-toggle-prj_a")).toBeTruthy());
    fireEvent.click(screen.getByTestId("context-toggle-prj_a"));
    await waitFor(() => expect(screen.getByTestId("session-open-ses_proj")).toBeTruthy());
    expect(screen.queryByTestId("shell-dock")?.getAttribute("data-shell-state") ?? null).not.toBe("overlay");

    // Ctrl + click opens it in the main area without forcing the dock open.
    fireEvent.click(screen.getByTestId("session-open-ses_proj"), { ctrlKey: true });
    await waitFor(() => expect(tabTitles()).toContain("合集的一段对话"));
    expect(host.of("conversation.resume").some((call) => call.input.sessionId === "ses_proj")).toBe(false);

    // A plain click on the project conversation in Home switches to the project and focuses its main-panel tab without opening a dock overlay.
    fireEvent.click(screen.getByTestId("session-open-ses_proj"));
    await waitFor(() => expect(screen.getByTestId("context-prj_a").getAttribute("data-current")).toBe("true"));
    await waitFor(() => expect(focusedTitle()).toBe("合集的一段对话"));
    expect(screen.queryByTestId("shell-dock")?.getAttribute("data-shell-state") ?? null).not.toBe("overlay");
  });

  it("opens an outside-library work's home with outside guidance from Note view and Conversation view while showing its notes and conversations in the right dock (A-156)", async () => {
    const outsideNote = { ...NOTE, id: "note_out", title: "库外作品的笔记", workId: "wv_out", workTitle: "库外动画" };
    const host = installHost({
      facets: FACETS,
      items: [
        { type: "note", id: "note_out", title: "库外作品的笔记", contextId: null, workId: "wv_out", workTitle: "库外动画", mediaKind: "video", updatedAt: "2026-01-05T00:00:00.000Z", place: { kind: "work", id: "wv_out", mediaKind: "video" } },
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
      row("ses_out", "库外作品的对话", "work", null, { targetId: "wv_out", detail: "库外动画", runCount: 1, place: { kind: "work", id: "wv_out", mediaKind: "video" }, updatedAt: "2026-01-04T00:00:00.000Z" }),
    );
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());
    // Neither outside-library work note nor work conversation appears in Home.
    expect(screen.queryByTestId("sidebar-item-note-note_out")).toBeNull();
    expect(screen.queryByTestId("session-open-ses_out")).toBeNull();

    // Note view groups the outside-library work's notes and lets the user open the work home with outside guidance.
    fireEvent.click(screen.getByTestId("nav-note"));
    await waitFor(() => expect(screen.getByTestId("note-group-wv_out")).toBeTruthy());
    fireEvent.contextMenu(screen.getByTestId("note-group-toggle-wv_out"), { clientX: 40, clientY: 120 });
    fireEvent.click(await screen.findByText("打开作品主页"));
    await waitFor(() => expect(focusedTitle()).toBe("库外动画"));
    await waitFor(() => expect(screen.getByTestId("work-outside").textContent).toContain("这部作品的文件不在资源库位置里"));
    expect(screen.getByTestId("work-outside-add").textContent).toContain("把文件夹加为资源库位置");
    fireEvent.click(await dock().findByTestId("dock-tab-note"));
    await waitFor(() => expect(dock().getByTestId("dock-note-card-note_out")).toBeTruthy());

    // Conversation view lists the outside-library work conversation and offers 打开作品主页 & 转为新项目 in its context menu.
    fireEvent.click(screen.getByTestId("nav-conversation"));
    const outConv = await screen.findByTestId("session-open-ses_out");
    expect(within(outConv).getByTestId("sidebar-owner-tag").textContent).toBe("库外动画");
    fireEvent.contextMenu(outConv, { clientX: 40, clientY: 160 });
    expect(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "打开作品主页" })).toBeTruthy();
    expect(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "转为新项目" })).toBeTruthy();
  });
});

describe("AT-128 the keys on a tab (LOOP-24 3)", () => {
  it("does not close a tab on Delete or Backspace, and leaves the other keys and the text boxes alone", async () => {
    start();
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());
    fireEvent.click(screen.getByTestId("session-open-ses_old"));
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
    // The other keys still reach the tab strip: Enter is dockview's to handle.
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    strip.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    // A text box in a tab keeps its Backspace.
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

    // Project reader tab highlights only the matching resource row, never the work row or another episode.
    expect(tabShows(readerEp1, projectEp1, "prj_a")).toBe(true);
    expect(tabShows(readerEp1, projectWork, "prj_a")).toBe(false);
    expect(tabShows(readerEp1, projectEp2, "prj_a")).toBe(false);
    // Project Work Home tab highlights only the work row, never the resource row.
    expect(tabShows(workHome, projectWork, "prj_a")).toBe(true);
    expect(tabShows(workHome, projectEp1, "prj_a")).toBe(false);
    // 最近 merged-work row matches any episode of the work while 最近 (null) is active.
    expect(tabShows(readerEp1, recentMergedWork, null)).toBe(true);
    expect(tabShows(readerEp2, recentMergedWork, null)).toBe(true);
    // Cross-context checks reject items from inactive contexts.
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
        "workspace.sidebar": (input) => ({
          view: String(input.view),
          groups: [
            { contextId: "prj_a", kind: "project", name: "合集解说", sections: [{ type: "all", total: projectItems.length, items: projectItems, loaded: true, nextCursor: null }] },
            { contextId: null, kind: "recent", name: "最近", sections: [{ type: "all", total: 0, items: [], loaded: true, nextCursor: null }] },
          ],
          downloads: null,
        }),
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
    fireEvent.click(await screen.findByTestId("context-toggle-prj_a"));
    const groupA = await screen.findByTestId("context-prj_a");
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-resource-res_v1")).toBeTruthy());

    // Opening the video resource highlights ONLY the resource row (not the work row).
    fireEvent.click(within(groupA).getByTestId("sidebar-item-resource-res_v1"));
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBe("true"));
    expect(within(groupA).getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    // Opening Work Home highlights ONLY the work row (not the resource row).
    fireEvent.click(within(groupA).getByTestId("sidebar-item-work-wv"));
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBe("true"));
    expect(within(groupA).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    // Same 1-to-1 highlight for comic and novel resources inside the project.
    fireEvent.click(within(groupA).getByTestId("sidebar-item-resource-res_c1"));
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-resource-res_c1").getAttribute("aria-current")).toBe("true"));
    expect(within(groupA).getByTestId("sidebar-item-work-wc").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    fireEvent.click(within(groupA).getByTestId("sidebar-item-resource-res_n1"));
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-resource-res_n1").getAttribute("aria-current")).toBe("true"));
    expect(within(groupA).getByTestId("sidebar-item-work-wn").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);
  });

  it("highlights only the active context's row when 最近 and multiple projects are expanded with shared items", async () => {
    const recentItems: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "合成动画", contextId: null, contextName: null, open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
    ];
    const itemsA: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "合成动画", contextId: "prj_a", contextName: "合集解说", materialId: "mat_wa", open: { kind: "work", id: "wv", mediaKind: "video" } }),
      mkItem({ key: "resource:res_v1", type: "video", title: "开场", contextId: "prj_a", contextName: "合集解说", materialId: "mat_ra", open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
      mkItem({ key: "note:n1", type: "note", title: "共享笔记", contextId: "prj_a", contextName: "合集解说", materialId: "mat_na", open: { kind: "note", id: "n1" } }),
    ];
    const itemsB: SidebarItem[] = [
      mkItem({ key: "resource:res_v1", type: "video", title: "开场", contextId: "prj_b", contextName: "第二个项目", materialId: "mat_rb", open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
      mkItem({ key: "note:n1", type: "note", title: "共享笔记", contextId: "prj_b", contextName: "第二个项目", materialId: "mat_nb", open: { kind: "note", id: "n1" } }),
    ];
    start({
      overrides: {
        "workspace.sidebar": (input) => ({
          view: String(input.view),
          groups: [
            { contextId: "prj_a", kind: "project", name: "合集解说", sections: [{ type: "all", total: itemsA.length, items: itemsA, loaded: true, nextCursor: null }] },
            { contextId: "prj_b", kind: "project", name: "第二个项目", sections: [{ type: "all", total: itemsB.length, items: itemsB, loaded: true, nextCursor: null }] },
            { contextId: null, kind: "recent", name: "最近", sections: [{ type: "all", total: recentItems.length, items: recentItems, loaded: true, nextCursor: null }] },
          ],
          downloads: null,
        }),
        "notes.get": () => ({ objectId: "n1", revision: 1, title: "共享笔记", tags: [], blocks: [] }),
      },
    });

    const sidebar = await screen.findByTestId("sidebar");
    // Expand both projects alongside 最近.
    fireEvent.click(await screen.findByTestId("context-toggle-prj_a"));
    fireEvent.click(await screen.findByTestId("context-toggle-prj_b"));
    const groupA = await screen.findByTestId("context-prj_a");
    const groupB = await screen.findByTestId("context-prj_b");
    const groupRecent = await screen.findByTestId("context-recent");
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-resource-res_v1")).toBeTruthy());
    await waitFor(() => expect(within(groupB).getByTestId("sidebar-item-resource-res_v1")).toBeTruthy());

    // Open the video inside prj_a: only prj_a's resource row is highlighted (not prj_a's work row, not prj_b, not 最近).
    fireEvent.click(within(groupA).getByTestId("sidebar-item-resource-res_v1"));
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBe("true"));
    expect(within(groupA).getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBeNull();
    expect(within(groupB).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBeNull();
    expect(within(groupRecent).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    // Open the shared note inside prj_a, then inside prj_b: only the active project's note row is highlighted.
    fireEvent.click(within(groupA).getByTestId("sidebar-item-note-n1"));
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-note-n1").getAttribute("aria-current")).toBe("true"));
    expect(within(groupB).getByTestId("sidebar-item-note-n1").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    fireEvent.click(within(groupB).getByTestId("sidebar-item-note-n1"));
    await waitFor(() => expect(within(groupB).getByTestId("sidebar-item-note-n1").getAttribute("aria-current")).toBe("true"));
    expect(within(groupA).getByTestId("sidebar-item-note-n1").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);
  });

  it("keeps the merged 最近 work row highlighted when switching episodes while 最近 is active", async () => {
    const recentItems: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "合成动画", contextId: null, contextName: null, open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
    ];
    const itemsA: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "合成动画", contextId: "prj_a", contextName: "合集解说", materialId: "mat_wa", open: { kind: "work", id: "wv", mediaKind: "video" } }),
      mkItem({ key: "resource:res_v1", type: "video", title: "开场", contextId: "prj_a", contextName: "合集解说", materialId: "mat_ra", open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
    ];
    start({
      overrides: {
        "workspace.sidebar": (input) => ({
          view: String(input.view),
          groups: [
            { contextId: "prj_a", kind: "project", name: "合集解说", sections: [{ type: "all", total: itemsA.length, items: itemsA, loaded: true, nextCursor: null }] },
            { contextId: null, kind: "recent", name: "最近", sections: [{ type: "all", total: recentItems.length, items: recentItems, loaded: true, nextCursor: null }] },
          ],
          downloads: null,
        }),
      },
    });

    const sidebar = await screen.findByTestId("sidebar");
    fireEvent.click(await screen.findByTestId("context-toggle-prj_a"));
    const groupRecent = await screen.findByTestId("context-recent");
    const groupA = await screen.findByTestId("context-prj_a");
    await waitFor(() => expect(within(groupRecent).getByTestId("sidebar-item-resource-res_v1")).toBeTruthy());

    // Open episode 1 in 最近: only 最近's merged work row highlights.
    fireEvent.click(within(groupRecent).getByTestId("sidebar-item-resource-res_v1"));
    await waitFor(() => expect(screen.getByTestId("video-reader")).toBeTruthy());
    await waitFor(() => expect(within(groupRecent).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBe("true"));
    expect(within(groupA).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBeNull();
    expect(within(groupA).getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    // Switch to episode 2 inside 最近: the same merged 最近 work row remains highlighted.
    fireEvent.click(screen.getByTestId("video-episodes"));
    fireEvent.click(screen.getByTestId("video-episodes-res_v2"));
    await waitFor(() => expect(focusedTitle()).toContain("第 2 话"));
    expect(within(groupRecent).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBe("true");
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
    // Fold the docked sidebar, then open it as a hover card (overlay).
    fireEvent.click(screen.getByTestId("shell-sidebar-toggle"));
    await waitFor(() => expect(screen.queryByTestId("shell-sidebar")).toBeNull());
    fireEvent.mouseEnter(screen.getByTestId("shell-sidebar-toggle"));
    await waitFor(() => expect(screen.getByTestId("shell-sidebar").getAttribute("data-shell-state")).toBe("overlay"));
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());

    // Open context menu -> Delete conversation -> portaled confirmation modal opens.
    fireEvent.contextMenu(screen.getByTestId("session-open-ses_old"));
    fireEvent.click(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "删除对话…" }));
    await waitFor(() => expect(screen.getByTestId("sidebar-delete-confirm")).toBeTruthy());

    // Moving the mouse off the hover card toward the centered dialog must not close the card after the 180 ms timer.
    fireEvent.mouseLeave(screen.getByTestId("shell-sidebar"));
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(screen.getByTestId("sidebar-delete-confirm")).toBeTruthy();

    // Cancelling the modal allows the unpinned hover card to close cleanly instead of staying trapped open.
    fireEvent.click(screen.getByTestId("sidebar-delete-cancel"));
    await waitFor(() => expect(screen.queryByTestId("sidebar-delete-confirm")).toBeNull());
    await waitFor(() => expect(screen.queryByTestId("shell-sidebar")).toBeNull());
    expect(deleted).toEqual([]);

    // Re-open hover card, trigger delete modal again, leave past 180 ms, confirm deletion, and verify the hover card closes afterward.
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
        "workspace.sidebar": (input) => ({
          view: String(input.view),
          groups: [
            { contextId: "prj_a", kind: "project", name: "合集解说", sections: [{ type: "all", total: projectItems.length, items: projectItems, loaded: true, nextCursor: null }] },
            { contextId: null, kind: "recent", name: "最近", sections: [{ type: "all", total: recentItems.length, items: recentItems, loaded: true, nextCursor: null }] },
          ],
          downloads: null,
        }),
      },
    });

    fireEvent.click(await screen.findByTestId("context-toggle-prj_a"));
    const groupA = await screen.findByTestId("context-prj_a");
    const groupRecent = await screen.findByTestId("context-recent");
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-work-wv")).toBeTruthy());

    expect(within(within(groupA).getByTestId("sidebar-item-work-wv")).getByTestId("sidebar-pill").textContent).toBe("动漫");
    expect(within(within(groupA).getByTestId("sidebar-item-resource-res_v1")).getByTestId("sidebar-pill").textContent).toBe("剧集");
    expect(within(within(groupA).getByTestId("sidebar-item-work-wc")).getByTestId("sidebar-pill").textContent).toBe("漫画");
    expect(within(within(groupA).getByTestId("sidebar-item-resource-res_c1")).getByTestId("sidebar-pill").textContent).toBe("单话");
    expect(within(within(groupA).getByTestId("sidebar-item-work-wn")).getByTestId("sidebar-pill").textContent).toBe("小说");
    expect(within(within(groupA).getByTestId("sidebar-item-resource-res_n1")).getByTestId("sidebar-pill").textContent).toBe("分卷");
    // Merged work in 最近 keeps 动漫, while ungrouped solo file in 最近 shows 剧集.
    expect(within(within(groupRecent).getByTestId("sidebar-item-resource-res_v1")).getByTestId("sidebar-pill").textContent).toBe("动漫");
    expect(within(within(groupRecent).getByTestId("sidebar-item-resource-res_solo")).getByTestId("sidebar-pill").textContent).toBe("剧集");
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

    // prj_a holds ONLY the collapsed work row (no explicit resource:res_v1); prj_b holds BOTH work:wv and explicit resource:res_v1; 最近 has merged work:wv.
    const itemsA: SidebarItem[] = [projectWork];
    const itemsB: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "合成动画", contextId: "prj_b", contextName: "第二个项目", materialId: "mat_wb", open: { kind: "work", id: "wv", mediaKind: "video" } }),
      mkItem({ key: "resource:res_v1", type: "video", title: "合成动画 · 第 1 话", contextId: "prj_b", contextName: "第二个项目", materialId: "mat_rb1", open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
    ];
    const recentItems: SidebarItem[] = [
      mkItem({ key: "work:wv", type: "video", title: "合成动画", contextId: null, contextName: null, open: { kind: "resource", id: "res_v1", workId: "wv", mediaKind: "video" } }),
    ];
    start({
      overrides: {
        "workspace.sidebar": (input) => ({
          view: String(input.view),
          groups: [
            { contextId: "prj_a", kind: "project", name: "合集解说", sections: [{ type: "all", total: itemsA.length, items: itemsA, loaded: true, nextCursor: null }] },
            { contextId: "prj_b", kind: "project", name: "第二个项目", sections: [{ type: "all", total: itemsB.length, items: itemsB, loaded: true, nextCursor: null }] },
            { contextId: null, kind: "recent", name: "最近", sections: [{ type: "all", total: recentItems.length, items: recentItems, loaded: true, nextCursor: null }] },
          ],
          downloads: null,
        }),
      },
    });

    const sidebar = await screen.findByTestId("sidebar");
    fireEvent.click(await screen.findByTestId("context-toggle-prj_a"));
    fireEvent.click(await screen.findByTestId("context-toggle-prj_b"));
    const groupA = await screen.findByTestId("context-prj_a");
    const groupB = await screen.findByTestId("context-prj_b");
    const groupRecent = await screen.findByTestId("context-recent");
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-work-wv")).toBeTruthy());

    // Open Work Home in prj_a, then launch episode 1 inside prj_a: collapsed work row stays highlighted alone (count === 1).
    fireEvent.click(within(groupA).getByTestId("sidebar-item-work-wv"));
    await waitFor(() => expect(screen.getByTestId("work-read")).toBeTruthy());
    fireEvent.click(screen.getByTestId("work-read"));
    await waitFor(() => expect(screen.getByTestId("video-reader")).toBeTruthy());
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBe("true"));
    expect(within(groupB).getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBeNull();
    expect(within(groupB).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBeNull();
    expect(within(groupRecent).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    // Switch to prj_b where explicit resource:res_v1 IS present: only resource:res_v1 highlights (never work:wv too).
    fireEvent.click(within(groupB).getByTestId("sidebar-item-resource-res_v1"));
    await waitFor(() => expect(within(groupB).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBe("true"));
    expect(within(groupB).getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBeNull();
    expect(within(groupA).getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);

    // Switch to episode 2 inside prj_b (no explicit resource:res_v2 row): highlight falls back cleanly to prj_b's work:wv row alone (count === 1).
    const visibleTestId = (id: string) => screen.queryAllByTestId(id).find((node) => !node.closest('[data-hidden-layer="true"]'));
    await waitFor(() => expect(visibleTestId("video-episodes")).toBeTruthy());
    fireEvent.click(visibleTestId("video-episodes")!);
    fireEvent.click(visibleTestId("video-episodes-res_v2")!);
    await waitFor(() => expect(focusedTitle()).toContain("第 2 话"));
    await waitFor(() => expect(within(groupB).getByTestId("sidebar-item-work-wv").getAttribute("aria-current")).toBe("true"));
    expect(within(groupB).getByTestId("sidebar-item-resource-res_v1").getAttribute("aria-current")).toBeNull();
    expect(markedIn(sidebar)).toHaveLength(1);
  });
});

describe("A-155 opening works/episodes in projects vs 最近 and removing the 自动 badge", () => {
  const makeItem = (item: Pick<SidebarItem, "key" | "type" | "title" | "open"> & Partial<SidebarItem>): SidebarItem => ({
    detail: null, contextId: null, contextName: null, updatedAt: "2026-01-05T00:00:00.000Z", running: false, materialId: null, coverId: null, progress: null,
    ...item,
  });

  it("never renders the 自动 badge in home list, media cover/list views, or hover cards even if legacy items carry autoAdded", async () => {
    const projectItems: SidebarItem[] = [
      makeItem({ key: "work:wc_auto", type: "comic", title: "作品甲", contextId: "prj_a", contextName: "合集解说", materialId: "mat_auto", autoAdded: true, open: { kind: "work", id: "wc_auto", mediaKind: "comic" } }),
      makeItem({ key: "work:wc_manual", type: "comic", title: "作品乙", contextId: "prj_a", contextName: "合集解说", materialId: "mat_manual", open: { kind: "work", id: "wc_manual", mediaKind: "comic" } }),
    ];
    const recentItems: SidebarItem[] = [
      makeItem({ key: "work:wc_auto", type: "comic", title: "作品甲", contextId: null, contextName: null, open: { kind: "resource", id: "res_c1", workId: "wc_auto", mediaKind: "comic" } }),
    ];
    start({
      overrides: {
        "workspace.sidebar": (input) => {
          const view = String(input.view);
          const sectionType = view === "home" ? "all" : view;
          return {
            view,
            groups: [
              { contextId: "prj_a", kind: "project", name: "合集解说", sections: [{ type: sectionType, total: projectItems.length, items: projectItems, loaded: true, nextCursor: null }] },
              { contextId: null, kind: "recent", name: "最近", sections: [{ type: sectionType, total: recentItems.length, items: recentItems, loaded: true, nextCursor: null }] },
            ],
            downloads: null,
          };
        },
      },
    });

    fireEvent.click(await screen.findByTestId("context-toggle-prj_a"));
    const groupA = await screen.findByTestId("context-prj_a");
    const groupRecent = await screen.findByTestId("context-recent");
    await waitFor(() => expect(within(groupA).getByTestId("sidebar-item-work-wc_auto")).toBeTruthy());

    // Home list view: keeps kind pill only; never renders any 自动 badge.
    const autoRow = within(groupA).getByTestId("sidebar-item-work-wc_auto");
    const manualRow = within(groupA).getByTestId("sidebar-item-work-wc_manual");
    const recentRow = within(groupRecent).getByTestId("sidebar-item-resource-res_c1");
    expect(within(autoRow).queryByTestId("sidebar-auto-badge")).toBeNull();
    expect(autoRow.textContent).not.toContain("自动");
    expect(within(autoRow).getByTestId("sidebar-pill").textContent).toBe("漫画");
    expect(within(manualRow).queryByTestId("sidebar-auto-badge")).toBeNull();
    expect(within(manualRow).getByTestId("sidebar-pill").textContent).toBe("漫画");
    expect(within(recentRow).queryByTestId("sidebar-auto-badge")).toBeNull();

    // Media cover grid and list mode: no 自动 badge anywhere.
    fireEvent.click(screen.getByTestId("nav-comic"));
    const comicGroupA = await screen.findByTestId("context-prj_a");
    if (screen.getByTestId("context-toggle-prj_a").getAttribute("aria-expanded") !== "true") {
      fireEvent.click(screen.getByTestId("context-toggle-prj_a"));
    }
    await waitFor(() => expect(within(comicGroupA).getByTestId("sidebar-covers-prj_a")).toBeTruthy());
    const coverBtn = within(comicGroupA).getByTestId("sidebar-item-work-wc_auto");
    expect(within(coverBtn).queryByTestId("sidebar-auto-badge")).toBeNull();
    expect(coverBtn.getAttribute("aria-label") ?? "").not.toContain("自动");
    expect(within(within(comicGroupA).getByTestId("sidebar-item-work-wc_manual")).queryByTestId("sidebar-auto-badge")).toBeNull();

    fireEvent.click(screen.getByTestId("sidebar-display"));
    await waitFor(() => expect(within(comicGroupA).queryByTestId("sidebar-covers-prj_a")).toBeNull());
    expect(within(within(comicGroupA).getByTestId("sidebar-item-work-wc_auto")).queryByTestId("sidebar-auto-badge")).toBeNull();
  });

  it("adds an opened work to the selected project without an 自动 badge, supports undo, and re-adds it when explicitly reopened in that project", async () => {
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
          const sectionType = view === "home" ? "all" : view;
          const items: SidebarItem[] = materials.map((entry) => makeItem({
            key: `work:${entry.targetId}`, type: "comic", title: entry.label, contextId: "prj_a", contextName: "合集解说",
            materialId: entry.id,
            open: { kind: "work", id: entry.targetId, mediaKind: "comic" },
          }));
          return {
            view,
            groups: [
              { contextId: "prj_a", kind: "project", name: "合集解说", sections: [{ type: sectionType, total: items.length, items, loaded: true, nextCursor: null }] },
              { contextId: null, kind: "recent", name: "最近", sections: [{ type: sectionType, total: 0, items: [], loaded: true, nextCursor: null }] },
            ],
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
          if (origin === "manual") excluded.delete(`${kind}:${targetId}`);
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

    // Switch to project prj_a, then open Library and click the new work card.
    fireEvent.click(await screen.findByTestId("context-open-prj_a"));
    await waitFor(() => expect(screen.getByTestId("context-prj_a").getAttribute("data-current")).toBe("true"));
    fireEvent.click(screen.getByTestId("sidebar-entry-library"));
    await waitFor(() => expect(screen.getByTestId("open-res_cnew")).toBeTruthy());
    fireEvent.click(screen.getByTestId("open-res_cnew"));

    // Toast announces project addition (without "自动") + "撤销", and sidebar shows the work without any "自动" badge.
    await waitFor(() => expect(screen.getByTestId("toast-notice").textContent).toContain("已将《新打开漫画》加入当前项目"));
    expect(screen.getByTestId("toast-notice").textContent).not.toContain("自动");
    const undoBtn = screen.getByTestId("toast-notice-action");
    expect(undoBtn.textContent).toBe("撤销");
    await waitFor(() => {
      const groupA = screen.getByTestId("context-prj_a");
      const row = within(groupA).getByTestId("sidebar-item-work-wc_new");
      expect(within(row).queryByTestId("sidebar-auto-badge")).toBeNull();
      expect(row.textContent).not.toContain("自动");
    });

    // Clicking "撤销" calls project.removeMaterial and removes the work from prj_a.
    fireEvent.click(undoBtn);
    await waitFor(() => expect(host.of("project.removeMaterial")).toHaveLength(1));
    await waitFor(() => expect(within(screen.getByTestId("context-prj_a")).queryByTestId("sidebar-item-work-wc_new")).toBeNull());

    // Explicitly reopening the previously removed work while prj_a is selected adds it right back under prj_a!
    fireEvent.click(screen.getByTestId("work-back"));
    await waitFor(() => expect(screen.getByTestId("open-res_cnew")).toBeTruthy());
    fireEvent.click(screen.getByTestId("open-res_cnew"));
    await waitFor(() => expect(screen.getByTestId("detail-title").textContent).toBe("新打开漫画"));
    await waitFor(() => expect(within(screen.getByTestId("context-prj_a")).getByTestId("sidebar-item-work-wc_new")).toBeTruthy());
    expect(within(within(screen.getByTestId("context-prj_a")).getByTestId("sidebar-item-work-wc_new")).queryByTestId("sidebar-auto-badge")).toBeNull();

    // Opening an already-present work does not re-toast.
    fireEvent.click(screen.getByTestId("work-back"));
    await waitFor(() => expect(screen.getByTestId("open-res_ckept")).toBeTruthy());
    // Dismiss current toast before opening wc_kept so we assert no new toast appears.
    const closeToast = screen.queryByTestId("toast-notice-close");
    if (closeToast) fireEvent.click(closeToast);
    fireEvent.click(screen.getByTestId("open-res_ckept"));
    await waitFor(() => expect(screen.getByTestId("detail-title").textContent).toBe("已有漫画"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(screen.queryByTestId("toast-notice")).toBeNull();
  });

  it("adds the parent anime work when opening an anime or episode inside a selected project, and does not add to any project when opened under 最近", async () => {
    let materials: Array<{ id: string; kind: string; targetId: string; label: string; origin: "manual" | "auto" }> = [];
    const excluded = new Set<string>(["work:wv_cat"]);
    const animeWork = {
      id: "wv_cat", title: "尼古喵喵", mediaKind: "video", author: null, shelf: "none", coverId: null,
      lastResource: { id: "res_cat_ep3", title: "第 3 集 [LoliHouse] 尼古喵喵 - 03 [WebRip 1080p HEVC-10bit AAC]" },
      progress: 0, finishedCount: 0, resourceCount: 3, versionCount: 1, outsideCount: 0, missingCount: 0, linked: false,
      createdAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: null,
    };

    const host = start({
      overrides: {
        "workspace.sidebar": (input) => {
          const view = String(input.view);
          const sectionType = view === "home" ? "all" : view;
          const items: SidebarItem[] = materials.map((entry) => makeItem({
            key: `work:${entry.targetId}`, type: "video", title: entry.label, contextId: "prj_a", contextName: "合集解说",
            materialId: entry.id,
            open: { kind: "work", id: entry.targetId, mediaKind: "video" },
          }));
          return {
            view,
            groups: [
              { contextId: "prj_a", kind: "project", name: "合集解说", sections: [{ type: sectionType, total: items.length, items, loaded: true, nextCursor: null }] },
              { contextId: null, kind: "recent", name: "最近", sections: [{ type: sectionType, total: 0, items: [], loaded: true, nextCursor: null }] },
            ],
            downloads: null,
          };
        },
        "works.list": (input) => {
          const items = input.kind === "video" || !input.kind ? [animeWork] : [];
          return { items, total: items.length, nextCursor: null };
        },
        "works.get": () => ({
          ...animeWork,
          originalTitle: animeWork.title, fields: {}, override: { fields: {}, locked: [], cleared: [] }, links: [], snapshots: [],
          coverState: "auto", coverCount: 0,
          resources: [{ id: "res_cat_ep3", title: animeWork.lastResource.title, kind: "video", ordinalLabel: "第 3 集", revisionId: "rev_cat_3", available: true, outside: false, total: 1440_000, progress: { percent: 0, completion: "new", locator: null, lastInteractionAt: null } }],
        }),
        "works.open": () => ({ workId: "wv_cat", resourceId: "res_cat_ep3", shelf: "reading", promoted: false }),
        "library.openable": () => ({ state: "open" }),
        "video.probe": () => ({ resourceId: "res_cat_ep3", revisionId: "rev_cat_3", available: true, probe: { durationMs: 1440_000 } }),
        "video.audioTracks": () => ({ audio: [] }),
        "video.subtitles": () => ({ tracks: [] }),
        "video.frameMap": () => ({ status: "idle" }),
        "danmaku.list": () => ({ comments: [], matched: false }),
        "project.addMaterial": (input) => {
          const kind = String(input.kind);
          const targetId = String(input.targetId);
          const origin = (input.origin === "auto" ? "auto" : "manual") as "auto" | "manual";
          const existing = materials.find((entry) => entry.kind === kind && entry.targetId === targetId);
          if (existing) return { ...existing, state: "ok", addedAt: "2026-01-01T00:00:00.000Z", created: false };
          if (origin === "auto" && excluded.has(`${kind}:${targetId}`)) return { skipped: "excluded" };
          if (origin === "manual") excluded.delete(`${kind}:${targetId}`);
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

    const activeHost = () => document.querySelector<HTMLElement>('[data-testid="context-host"][data-active="true"]')!;
    // 1. In "最近" (`contextId === null`): opening the anime and its episode does NOT add it to any project.
    await waitFor(() => expect(screen.getByTestId("context-recent").getAttribute("data-current")).toBe("true"));
    await waitFor(() => expect(within(activeHost()).getByTestId("open-res_cat_ep3")).toBeTruthy());
    fireEvent.click(within(activeHost()).getByTestId("open-res_cat_ep3"));
    await waitFor(() => expect(within(activeHost()).getByTestId("detail-title").textContent).toBe("尼古喵喵"));
    fireEvent.click(within(activeHost()).getByTestId("work-read"));
    await waitFor(() => expect(host.of("video.probe")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(host.of("project.addMaterial")).toHaveLength(0);

    // 2. Switch to project prj_a (where wv_cat was previously excluded) and open the anime:
    // the parent anime WORK (`kind: "work"`) is added to prj_a and immediately appears under prj_a without any "自动" badge.
    fireEvent.click(screen.getByTestId("context-open-prj_a"));
    await waitFor(() => expect(screen.getByTestId("context-prj_a").getAttribute("data-current")).toBe("true"));
    fireEvent.click(screen.getByTestId("sidebar-entry-library"));
    await waitFor(() => expect(within(activeHost()).getByTestId("open-res_cat_ep3")).toBeTruthy());
    fireEvent.click(within(activeHost()).getByTestId("open-res_cat_ep3"));
    await waitFor(() => expect(within(screen.getByTestId("context-prj_a")).getByTestId("sidebar-item-work-wv_cat")).toBeTruthy());
    const addedCalls = host.of("project.addMaterial");
    expect(addedCalls.some((c) => c.input.projectId === "prj_a" && c.input.kind === "work" && c.input.targetId === "wv_cat" && c.input.origin === "manual")).toBe(true);

    // Now remove wv_cat from prj_a while WorkHome stays open, then click Episode 3 inside WorkHome:
    // opening the episode directly adds the parent anime WORK (`kind: "work"`) back to prj_a (not a flat `resource` row).
    materials = [];
    excluded.add("work:wv_cat");
    fireEvent.click(within(activeHost()).getByTestId("work-read"));
    await waitFor(() => expect(host.of("video.probe")).toHaveLength(2));
    await waitFor(() => expect(host.of("project.addMaterial").at(-1)?.input).toMatchObject({
      projectId: "prj_a", kind: "work", targetId: "wv_cat", label: "尼古喵喵", origin: "manual",
    }));
    await waitFor(() => expect(within(screen.getByTestId("context-prj_a")).getByTestId("sidebar-item-work-wv_cat")).toBeTruthy());
    expect(within(within(screen.getByTestId("context-prj_a")).getByTestId("sidebar-item-work-wv_cat")).queryByTestId("sidebar-auto-badge")).toBeNull();
  });

  it("handles passive vs explicit autoAddMaterial, truncates labels over 200 chars, and stays silent when already present, skipped, or in 最近", async () => {
    const host = start({
      overrides: {
        "project.addMaterial": (input) => {
          if (input.targetId === "res_new") return { id: "mat_r1", kind: "resource", targetId: "res_new", label: String(input.label ?? "独立资源"), state: "ok", addedAt: "2026-01-01T00:00:00.000Z", origin: input.origin ?? "manual", created: true };
          if (input.targetId === "res_existing") return { id: "mat_r2", kind: "resource", targetId: "res_existing", label: "已有资源", state: "ok", addedAt: "2026-01-01T00:00:00.000Z", origin: "auto", created: false };
          if (input.targetId === "res_excluded" && input.origin === "manual") return { id: "mat_r3", kind: "resource", targetId: "res_excluded", label: "已排除资源", state: "ok", addedAt: "2026-01-01T00:00:00.000Z", origin: "manual", created: true };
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

    // Long (>200 chars) label is safely truncated to <=200 chars so project.addMaterial validation never fails.
    const longTitle = "超长番剧名称".repeat(50);
    await autoAddMaterial("prj_a", "resource", "res_new", longTitle, { ...feedback, explicit: true });
    expect(String(host.of("project.addMaterial").at(-1)?.input.label ?? "").length).toBe(200);
    expect(host.of("project.addMaterial").at(-1)?.input.origin).toBe("manual");
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).not.toContain("自动");
    expect(notices[0]!.action?.label).toBe("撤销");
    notices[0]!.action!.onClick();
    await waitFor(() => expect(host.of("project.removeMaterial").at(-1)?.input).toEqual({ projectId: "prj_a", materialId: "mat_r1" }));

    // Existing (`created: false`), passive restore of excluded (`origin: "auto"`), and "最近" (`contextId: null`) do not toast.
    await autoAddMaterial("prj_a", "resource", "res_existing", "已有资源", feedback);
    await autoAddMaterial("prj_a", "resource", "res_excluded", "已排除资源", feedback);
    await autoAddMaterial(null, "work", "wc_new", "最近作品", { ...feedback, explicit: true });
    expect(notices).toHaveLength(1);

    // Explicit reopen (`explicit: true`) sends `origin: "manual"` and lifts prior exclusion.
    await autoAddMaterial("prj_a", "resource", "res_excluded", "已排除资源", { ...feedback, explicit: true });
    expect(host.of("project.addMaterial").at(-1)?.input.origin).toBe("manual");
    expect(notices).toHaveLength(2);
  });

  it("does not leak explicitPending into a subsequent passive open after a failed explicit video open", async () => {
    const host = installHost({
      facets: FACETS,
      projects: [{ id: "prj_a", name: "合集解说" }],
      overrides: {
        "video.probe": (input) => {
          if (input.resourceId === "res_broken") throw new Error("probe failed");
          return { resourceId: String(input.resourceId), revisionId: "rev_ok", available: true, probe: { durationMs: 60_000 } };
        },
        "video.audioTracks": () => ({ audio: [] }),
        "works.open": () => ({ workId: "wv_passive", resourceId: "res_ok", shelf: "reading", promoted: false }),
        "works.get": () => ({ id: "wv_passive", title: "被动恢复番剧", resources: [{ id: "res_ok", title: "第 1 集", kind: "video", ordinalLabel: "第 1 集", available: true }] }),
        "project.addMaterial": () => ({ skipped: "excluded" }),
      },
    });
    const { useVideo } = await import("../../apps/desktop/src/renderer/hooks/use-video.ts");
    const { createTranslator } = await import("@manga/i18n");
    const i18n = createTranslator("zh-CN");
    let handle!: ReturnType<typeof useVideo>;
    function Harness() {
      handle = useVideo({
        i18n,
        setError: () => {},
        setNotice: () => {},
        contextId: "prj_a",
        tabId: "tab_v1",
        openNote: () => {},
        refresh: async () => {},
      });
      return null;
    }
    render(<Harness />);

    // First: explicit open fails at video.probe (must clear explicitPending).
    await act(async () => { await handle.open("res_broken", { explicit: true }); });
    // Second: passive open (no explicit flag) must send `origin: "auto"`, NOT leak `origin: "manual"`.
    await act(async () => { await handle.open("res_ok"); });
    await waitFor(() => expect(host.of("project.addMaterial")).toHaveLength(1));
    expect(host.of("project.addMaterial")[0]!.input).toMatchObject({
      projectId: "prj_a",
      kind: "work",
      targetId: "wv_passive",
      origin: "auto",
    });
  });
});

describe("A-157 full active projects tree, clean home, work-grouped notes, flat conversations, and object views from 最近", () => {
  it("renders all active projects + 最近 cleanly in Home without notes or work conversations, and lists all active projects in whiteboard view while in 最近", async () => {
    const host = installHost({
      facets: FACETS,
      projects: [{ id: "prj_a", name: "合集解说" }, { id: "prj_b", name: "年度盘点" }],
      items: [
        { type: "whiteboard", id: "wb_a", title: "解说白板", contextId: "prj_a", updatedAt: "2026-01-05T00:00:00.000Z" },
        { type: "whiteboard", id: "wb_b", title: "盘点白板", contextId: "prj_b", updatedAt: "2026-01-04T00:00:00.000Z" },
        { type: "note", id: "n_work", title: "分镜笔记", contextId: null, workId: "wv", workTitle: "合成动画", mediaKind: "video", updatedAt: "2026-01-06T00:00:00.000Z" },
        { type: "note", id: "n_free", title: "灵感碎片", contextId: null, updatedAt: "2026-01-05T12:00:00.000Z" },
      ],
    });
    seed(host);
    host.sessions.push(
      row("ses_work_sub", "讨论结局伏笔", "work", null, { targetId: "wv", runCount: 1, detail: "合成动画", place: { kind: "work", id: "wv", mediaKind: "video" }, updatedAt: "2026-01-06T00:00:00.000Z" }),
    );
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());

    // All active projects and "最近" are simultaneously visible; removed chrome is completely absent.
    expect(screen.getByTestId("context-prj_a")).toBeTruthy();
    expect(screen.getByTestId("context-prj_b")).toBeTruthy();
    expect(screen.getByTestId("context-recent").getAttribute("data-current")).toBe("true");
    expect(screen.queryByTestId("workspace-switcher")).toBeNull();
    expect(screen.queryByTestId("sidebar-heading-workspace")).toBeNull();
    expect(screen.queryByTestId("sidebar-heading-works")).toBeNull();
    expect(screen.queryByTestId("sidebar-divider")).toBeNull();
    expect(screen.queryByTestId("sidebar-hidden-footer")).toBeNull();
    expect(document.querySelector('[data-testid^="work-expand-"]')).toBeNull();

    // Clean Home (A-157): zero notes and zero work/resource conversations appear in Home.
    expect(screen.queryByTestId("session-open-ses_work_sub")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-note-n_work")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-note-n_free")).toBeNull();
    expect(screen.getByTestId("sidebar").querySelector('[data-type="note"]')).toBeNull();

    // While current context is "最近", object views (whiteboard) still show all active projects and open items into their project.
    fireEvent.click(screen.getByTestId("nav-whiteboard"));
    await waitFor(() => expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("whiteboard"));
    expect(screen.getByTestId("context-prj_a")).toBeTruthy();
    expect(screen.getByTestId("context-prj_b")).toBeTruthy();
    expect(screen.queryByTestId("context-recent")).toBeNull();
    fireEvent.click(screen.getByTestId("context-toggle-prj_b"));
    const wbRow = await screen.findByTestId("sidebar-item-whiteboard-wb_b");
    fireEvent.click(wbRow);
    await waitFor(() => expect(screen.getByTestId("context-prj_b").getAttribute("data-current")).toBe("true"));
    await waitFor(() => expect(focusedTitle()).toBe("盘点白板"));
  });

  it("renders Note view grouped by work + bottom 随手记 with 全部 / 当前项目 filter, group toggle, and pagination (A-157 / #210)", async () => {
    const items: HostItem[] = [
      { type: "video", id: "wv", title: "合成动画", contextId: "prj_a", updatedAt: "2026-01-05T00:00:00.000Z" },
      { type: "note", id: "n_wv_1", title: "动画分析", contextId: null, workId: "wv", workTitle: "合成动画", mediaKind: "video", updatedAt: "2026-01-08T00:00:00.000Z" },
      { type: "note", id: "n_wc_1", title: "漫画分镜", contextId: null, workId: "wc", workTitle: "合成漫画", mediaKind: "comic", updatedAt: "2026-01-07T00:00:00.000Z" },
      ...Array.from({ length: 7 }, (_, i) => ({
        type: "note" as const, id: `n_sp_${i + 1}`, title: `随手笔记 ${i + 1}`, contextId: null, updatedAt: `2026-01-0${i + 1}T00:00:00.000Z`,
      })),
    ];
    const host = installHost({ facets: FACETS, projects: [{ id: "prj_a", name: "合集解说" }], items });
    seed(host);
    render(<App />);
    fireEvent.click(await screen.findByTestId("nav-note"));
    await waitFor(() => expect(screen.getByTestId("sidebar").getAttribute("data-view")).toBe("note"));

    // In "最近", 当前项目 filter pill is disabled; all work groups + bottom 随手记 are shown.
    expect((screen.getByTestId("sidebar-filter-note-project") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("sidebar-filter-note-all").getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(screen.getByTestId("note-group-wv")).toBeTruthy());
    expect(screen.getByTestId("note-group-wc")).toBeTruthy();
    expect(screen.getByTestId("note-group-scratchpad")).toBeTruthy();

    // Scratchpad shows 5 notes and "更多（2）"; clicking loads the remaining 2.
    expect(screen.getByTestId("sidebar-more-scratchpad").textContent).toBe("更多（2）");
    fireEvent.click(screen.getByTestId("sidebar-more-scratchpad"));
    await waitFor(() => expect(within(screen.getByTestId("note-group-scratchpad")).getAllByTestId(/^sidebar-item-note-/)).toHaveLength(7));

    // Collapsing a work group hides its notes without affecting other groups.
    fireEvent.click(screen.getByTestId("note-group-toggle-wv"));
    expect(screen.queryByTestId("sidebar-item-note-n_wv_1")).toBeNull();
    fireEvent.click(screen.getByTestId("note-group-toggle-wv"));
    expect(screen.getByTestId("sidebar-item-note-n_wv_1")).toBeTruthy();

    // Switch to project prj_a (via Home), return to Note view, and click 当前项目: keeps only wv, hides wc and 随手记.
    fireEvent.click(screen.getByTestId("nav-home"));
    fireEvent.click(await screen.findByTestId("context-open-prj_a"));
    await waitFor(() => expect(screen.getByTestId("context-prj_a").getAttribute("data-current")).toBe("true"));
    fireEvent.click(screen.getByTestId("nav-note"));
    await waitFor(() => expect((screen.getByTestId("sidebar-filter-note-project") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("sidebar-filter-note-project"));
    await waitFor(() => expect(screen.queryByTestId("note-group-wc")).toBeNull());
    expect(screen.queryByTestId("note-group-scratchpad")).toBeNull();
    expect(screen.getByTestId("note-group-wv")).toBeTruthy();
    expect(screen.getByTestId("sidebar-item-note-n_wv_1")).toBeTruthy();
  });

  it("renders Conversation view as a flat timeline with 全部 / 项目 / 作品 / 自由 filter pills, ownership badges, and move-to-project menu (A-157 / #210)", async () => {
    const host = installHost({
      facets: FACETS,
      projects: [{ id: "prj_a", name: "合集解说" }, { id: "prj_b", name: "年度盘点" }],
      overrides: { "conversation.move": () => ({}) },
    });
    seed(host);
    host.sessions.push(
      row("ses_work_1", "讨论伏笔", "work", null, { targetId: "wv", detail: "合成动画", runCount: 1, place: { kind: "work", id: "wv", mediaKind: "video" }, updatedAt: "2026-01-05T00:00:00.000Z" }),
    );
    render(<App />);
    fireEvent.click(await screen.findByTestId("nav-conversation"));
    await waitFor(() => expect(screen.getByTestId("sidebar-conversations")).toBeTruthy());
    expect(screen.queryByTestId("sidebar-projects")).toBeNull();
    expect(screen.queryByTestId("sidebar-recent")).toBeNull();

    // Ownership badges render for project & work conversations, and are omitted for free conversations.
    const projRow = await screen.findByTestId("session-open-ses_proj");
    const workRow = screen.getByTestId("session-open-ses_work_1");
    const freeRow = screen.getByTestId("session-open-ses_old");
    expect(within(projRow).getByTestId("sidebar-owner-tag").textContent).toBe("合集解说");
    expect(within(projRow).getByTestId("sidebar-owner-tag").getAttribute("data-owner-kind")).toBe("project");
    expect(within(workRow).getByTestId("sidebar-owner-tag").textContent).toBe("合成动画");
    expect(within(workRow).getByTestId("sidebar-owner-tag").getAttribute("data-owner-kind")).toBe("work");
    expect(within(freeRow).queryByTestId("sidebar-owner-tag")).toBeNull();

    // Right-clicking a free conversation in flat Conversation view still offers 移到“项目名” sourced from data.projects.
    fireEvent.contextMenu(freeRow, { clientX: 40, clientY: 160 });
    fireEvent.click(within(screen.getByTestId("sidebar-menu")).getByRole("menuitem", { name: "移到“年度盘点”" }));
    await waitFor(() => expect(host.of("conversation.move").at(-1)?.input).toEqual({ sessionId: "ses_old", contextId: "prj_b" }));

    // Filter pills narrow accurately.
    fireEvent.click(screen.getByTestId("sidebar-filter-conversation-project"));
    await waitFor(() => expect(screen.queryByTestId("session-open-ses_work_1")).toBeNull());
    expect(screen.getByTestId("session-open-ses_proj")).toBeTruthy();
    expect(screen.queryByTestId("session-open-ses_old")).toBeNull();

    fireEvent.click(screen.getByTestId("sidebar-filter-conversation-work"));
    await waitFor(() => expect(screen.getByTestId("session-open-ses_work_1")).toBeTruthy());
    expect(screen.queryByTestId("session-open-ses_proj")).toBeNull();
    expect(screen.queryByTestId("session-open-ses_old")).toBeNull();

    fireEvent.click(screen.getByTestId("sidebar-filter-conversation-free"));
    await waitFor(() => expect(screen.getByTestId("session-open-ses_old")).toBeTruthy());
    expect(screen.queryByTestId("session-open-ses_proj")).toBeNull();
    expect(screen.queryByTestId("session-open-ses_work_1")).toBeNull();
  });
});
