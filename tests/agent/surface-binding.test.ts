import { describe, expect, it } from "vitest";
import type { WorkspaceTab } from "@manga/contracts";
import { contextSurface, dockScopeOfTab, sameSurface, scopeOfTab, sessionSurface, surfaceOfTab } from "../../apps/desktop/src/renderer/agent-surface.ts";
import { makeTab } from "../../apps/desktop/src/renderer/workspace/model.ts";

const tab = (kind: string, target: Record<string, unknown>, title = "标签", id = "t1"): WorkspaceTab => makeTab({ kind, target, title }, id);
const bookA = { resourceId: "book-a", revisionId: "rev-a", title: "甲" };
const bookB = { resourceId: "book-b", revisionId: "rev-b", title: "乙" };

describe("agent surface binding", () => {
  it("shares the draft across tabs of one target in one context, and not across another target or another context", () => {
    const first = surfaceOfTab(tab("reader", { resourceId: "book-a", mediaKind: "novel" }, "甲", "t1"), null, { reading: bookA })!;
    const second = surfaceOfTab(tab("reader", { resourceId: "book-a", mediaKind: "novel" }, "甲", "t2"), null, { reading: bookA })!;
    expect(first.draftKey).toBe(second.draftKey);
    expect(sameSurface(first, second)).toBe(true);
    const other = surfaceOfTab(tab("reader", { resourceId: "book-b", mediaKind: "novel" }, "乙"), null, { reading: bookA })!;
    expect(other.draftKey).not.toBe(first.draftKey);
    expect(sameSurface(first, other)).toBe(false);
    // Under A-159, the same standalone resource opened inside a project shares its resource-scoped dock & draft across contexts while carrying `contextId` for target dialogs.
    const inProject = surfaceOfTab(tab("reader", { resourceId: "book-a", mediaKind: "novel" }, "甲"), "prj_1", { reading: bookA })!;
    expect(inProject.contextId).toBe("prj_1");
    expect(inProject.scope).toEqual({ kind: "resource", id: "book-a" });
    expect(inProject.draftKey).toBe(first.draftKey);
    expect(sameSurface(first, inProject)).toBe(false);
  });

  it("keeps the book left in memory off a reader of another book: only the reader's own resource is frozen", () => {
    const surface = surfaceOfTab(tab("reader", { resourceId: "book-b", mediaKind: "novel" }, "乙"), null, { reading: bookA })!;
    expect(surface.scope).toEqual({ kind: "resource", id: "book-b" });
    expect(surface.resourceId).toBe("book-b");
    expect(surface.resourceRevisionId).toBeUndefined();
    expect(surface.resourceTitle).toBe("乙");
    expect(surface.noteObjectId).toBeUndefined();
    const own = surfaceOfTab(tab("reader", { resourceId: "book-a", mediaKind: "novel" }, "甲"), null, { reading: bookA })!;
    expect(own.resourceRevisionId).toBe("rev-a");
    expect(own.resourceTitle).toBe("甲");
  });

  it("includes the note of a note tab and the book the note belongs to, and not a different book that is still open", () => {
    const surface = surfaceOfTab(tab("note", { objectId: "note-a", resourceId: "book-a" }, "笔记甲"), null, { reading: bookB })!;
    expect(surface.scope).toEqual({ kind: "resource", id: "book-a" });
    expect(surface.noteObjectId).toBe("note-a");
    expect(surface.resourceId).toBe("book-a");
    expect(surface.resourceRevisionId).toBeUndefined();
    expect(surface.page).toBe("notes");
    expect(surface.label).toBe("笔记甲");
  });

  it("follows the named conversation on a conversation tab, which has no dock", () => {
    expect(surfaceOfTab(tab("conversation", { sessionId: "ses-b" }, "对话"), null, { reading: bookA })).toBeNull();
    const surface = sessionSurface("ses-b", null, "对话 乙");
    expect(surface.sessionId).toBe("ses-b");
    expect(surface.scope).toEqual({ kind: "global" });
    expect(surface.resourceId).toBeUndefined();
    expect(surface.page).toBe("agent");
    expect(surface.label).toBe("对话 乙");
    expect(surface.draftKey).not.toBe(sessionSurface("ses-a", null).draftKey);
    expect(surfaceOfTab(undefined, null)).toBeNull();
  });

  it("binds the dock to the resource open in a comic or video reader, and to the context's own conversation on a page with no resource", () => {
    for (const mediaKind of ["comic", "video"]) {
      const surface = surfaceOfTab(tab("reader", { resourceId: "book-a", mediaKind }, "甲"), null, { reading: bookA })!;
      expect(surface.scope).toEqual({ kind: "resource", id: "book-a" });
      expect(surface.page).toBe(mediaKind);
      expect(surface.resourceId).toBe("book-a");
      expect(surface.resourceRevisionId).toBe("rev-a");
      expect(surface.sessionId).toBeUndefined();
    }
    // Switching episodes of the same work in "最近" shares one work scope seamlessly.
    const ep1 = surfaceOfTab(tab("reader", { resourceId: "ep-1", workId: "wv", mediaKind: "video" }, "第1集"), null)!;
    const ep2 = surfaceOfTab(tab("reader", { resourceId: "ep-2", workId: "wv", mediaKind: "video" }, "第2集"), null)!;
    expect(ep1.scope).toEqual({ kind: "work", id: "wv" });
    expect(ep2.scope).toEqual({ kind: "work", id: "wv" });
    expect(sameSurface(ep1, ep2)).toBe(true);
    // Under A-159, opening a work episode inside a project binds the dock directly to the shared work scope.
    expect(scopeOfTab(tab("reader", { resourceId: "ep-1", workId: "wv", mediaKind: "video" }, "第1集"), "prj_1")).toEqual({ kind: "work", id: "wv" });
    // The shelf pages have no open resource, so nothing is frozen from a book left in memory.
    const library = surfaceOfTab(tab("library", { page: "overview" }, "资源库"), null, { reading: bookA })!;
    expect(library.resourceId).toBeUndefined();
    expect(library.scope).toEqual({ kind: "global" });
    expect(library).toEqual(contextSurface(null));
    expect(surfaceOfTab(tab("settings", {}, "设置"), "prj_1")).toEqual(contextSurface("prj_1"));
  });

  it("opens a work's own conversation from the work's page, and a project's from any tab of the project", () => {
    const work = surfaceOfTab(tab("library", { page: "work", workId: "wv", author: "合成作者" }, "合成动画"), null)!;
    expect(work.scope).toEqual({ kind: "work", id: "wv" });
    expect(work.page).toBe("work");
    expect(work.author).toBe("合成作者");
    for (const kind of ["project", "whiteboard", "mindmap", "draft", "roughcut"]) {
      const surface = surfaceOfTab(tab(kind, { projectId: "prj_1", objectId: "o1" }, "对象"), null, { projectName: "合集解说" })!;
      // A project's conversation belongs to the project itself, whichever context its tab was opened from.
      expect(surface.contextId, kind).toBe("prj_1");
      expect(surface.scope, kind).toEqual({ kind: "project", id: "prj_1" });
      expect(surface.label, kind).toBe(kind === "roughcut" ? "对象" : "合集解说");
    }
    const rcDock = dockScopeOfTab(tab("roughcut", { projectId: "prj_1", objectId: "rc_1" }, "混剪初稿"), "prj_1", { projectName: "合集解说" })!;
    expect(rcDock.dockMode).toBe("roughcut");
    expect(rcDock.activeObjectId).toBe("rc_1");
    expect(rcDock.activeObjectTitle).toBe("混剪初稿");
    expect(rcDock.label).toBe("混剪初稿");

    for (const [kind, objectId, title] of [
      ["whiteboard", "wb_1", "分镜白板"],
      ["mindmap", "mm_1", "角色关系图"],
      ["draft", "dr_1", "解说文案初稿"],
    ] as const) {
      const creativeDock = dockScopeOfTab(tab(kind, { projectId: "prj_1", objectId }, title), "prj_1", { projectName: "合集解说" })!;
      expect(creativeDock.dockMode, kind).toBe(kind);
      expect(creativeDock.scope, kind).toEqual({ kind: "project", id: "prj_1" });
      expect(creativeDock.contextId, kind).toBe("prj_1");
      // Keep the project name in `label` so `dock-scope-header` preserves the project scope invariant.
      expect(creativeDock.label, kind).toBe("合集解说");
      expect(creativeDock.activeObjectId, kind).toBe(objectId);
      expect(creativeDock.activeObjectTitle, kind).toBe(title);
      expect(creativeDock.chatHidden, kind).toBe(false);
    }

    const projectDock = dockScopeOfTab(tab("project", { projectId: "prj_1" }, "合集解说"), "prj_1", { projectName: "合集解说" })!;
    expect(projectDock.dockMode).toBe("project");
    expect(projectDock.activeObjectId).toBeNull();
    expect(projectDock.activeObjectTitle).toBeNull();

    const animeDock = dockScopeOfTab(tab("reader", { resourceId: "ep-1", workId: "wv", mediaKind: "video" }, "第1集"), "prj_1", { projectName: "合集解说" })!;
    expect(animeDock.dockMode).toBe("work");
    expect(animeDock.scope).toEqual({ kind: "work", id: "wv" });
    expect(animeDock.contextId).toBe("prj_1");
    expect(animeDock.mediaKind).toBe("video");
    expect(animeDock.activeObjectTitle).toBeNull();
    const convDock = dockScopeOfTab(tab("conversation", { sessionId: "ses-1" }, "项目对话"), "prj_1", { projectName: "合集解说" })!;
    expect(convDock.dockMode).toBe("standard");
    expect(convDock.chatHidden).toBe(true);
    expect(convDock.activeConversationSessionId).toBe("ses-1");
    expect(convDock.activeObjectTitle).toBeNull();

    // Downloads tabs render full-width with no right dock.
    expect(dockScopeOfTab(tab("downloads", {}, "下载"), "prj_1", { projectName: "合集解说" })).toBeNull();
    expect(dockScopeOfTab(tab("downloads", { filter: "active" }, "下载"), null)).toBeNull();
  });

  it("keeps the conversations of two contexts apart: no session or draft key is shared between 最近 and a project", () => {
    const recent = contextSurface(null);
    const project = contextSurface("prj_1");
    expect(recent.draftKey).not.toBe(project.draftKey);
    expect(sameSurface(recent, project)).toBe(false);
    expect(sameSurface(recent, contextSurface(null))).toBe(true);
    expect(sameSurface(null, recent)).toBe(false);
    expect(sameSurface(null, null)).toBe(true);
    expect(sessionSurface("ses-a", null).draftKey).not.toBe(sessionSurface("ses-a", "prj_1").draftKey);
  });
});
