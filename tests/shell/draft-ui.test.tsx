/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { undo } from "@tiptap/pm/history";
import { DraftTab, DraftView } from "../../apps/desktop/src/renderer/pages/projects/copy/draft-tab.tsx";
import { selectedRange, textOf } from "../../apps/desktop/src/renderer/pages/projects/copy/draft-editor.tsx";
import { contentOf, wordDiff } from "../../apps/desktop/src/renderer/pages/projects/copy/draft-model.ts";
import { getDraftBridge, resetCreativeTabBridge } from "../../apps/desktop/src/renderer/lib/creative-tab-bridge.ts";
import type { LlmPort } from "../../packages/app-core/src/voice/ports.ts";
import { startApp } from "../helpers/app.ts";
import { bridgeToApp, tabContext } from "../helpers/ui-host.ts";

Element.prototype.scrollIntoView = () => {};
// jsdom has no layout; ProseMirror asks ranges for their rectangles when it scrolls the caret into view.
const noRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects = noRects;
Range.prototype.getBoundingClientRect = () => new DOMRect();

type App = Awaited<ReturnType<typeof startApp>>;
let counter = 0;
const apps: App[] = [];
const disposers: Array<() => void> = [];
afterEach(() => { cleanup(); resetCreativeTabBridge(); while (disposers.length) disposers.pop()!(); while (apps.length) apps.pop()!.app.close(); });

function controlledLlm() {
  const state: { reply: (user: string, signal: AbortSignal) => string | Promise<string>; asked: string[] } = { reply: () => "生成的内容", asked: [] };
  const port: LlmPort = {
    resolve: () => ({ id: "conn-a", model: "test-model" }),
    complete: async (_connection, request) => { state.asked.push(request.user); return state.reply(request.user, request.signal); },
  };
  return { port, state };
}

async function boot() {
  const llm = controlledLlm();
  const ctx = await startApp({ options: { llm: llm.port } });
  apps.push(ctx);
  const bridge = bridgeToApp(ctx);
  disposers.push(bridge.dispose);
  const run = async (commandId: string, input: Record<string, unknown>) => {
    counter += 1;
    const result = await ctx.app.call(ctx.actor, { commandId, idempotencyKey: `dui-${counter}`, input }, ctx.grant.handle);
    expect(result.status, JSON.stringify(result)).toBe("ok");
    return result.value as Record<string, any>;
  };
  const project = await run("project.create", { name: "文案项目" });
  const draft = (await run("draft.create", { projectId: project.id, title: "稿子", text: "第一段。\n第二段。" })).draft as { id: string };
  return { ctx, run, llm, bridge, projectId: project.id as string, draftId: draft.id };
}

const editorOf = () => (screen.getByTestId("draft-surface") as HTMLElement & { editor: Editor }).editor;
const draftText = (c: App, id: string) => (c.app.store.sqlite.prepare("SELECT text FROM drafts WHERE id = ?").get(id) as { text: string }).text;
const mountView = (projectId: string, draftId: string, extra?: Parameters<typeof tabContext>[1]) => {
  const tab = tabContext(projectId, extra);
  const view = render(<DraftView ctx={tab.ctx} draftId={draftId} />);
  return { ...tab, view };
};

describe("the draft tab (CRE-05, AT-29)", () => {
  it("opens a standalone draft full-bleed with no sidebar, reports title, and saves what is typed without being asked", async () => {
    const { ctx, projectId, draftId } = await boot();
    const onTitle = vi.fn();
    mountView(projectId, draftId, { onTitle });
    const surface = await screen.findByTestId("draft-surface");
    expect(document.querySelector(".wb-boards")).toBeNull();
    expect(onTitle).toHaveBeenCalledWith("稿子");
    expect(surface.textContent).toBe("第一段。第二段。");
    expect(textOf(editorOf().state.doc)).toBe("第一段。\n第二段。");

    editorOf().chain().focus("end").insertContent("新写的。").run();
    await waitFor(() => expect(screen.getByTestId("draft-view").getAttribute("data-save-state")).toBe("saving"));
    await waitFor(() => expect(draftText(ctx, draftId)).toBe("第一段。\n第二段。新写的。"), { timeout: 4000 });
    await waitFor(() => expect(screen.getByTestId("draft-state").textContent).toBe("已保存"));
  });

  it("updates title live on rename without clobbering dirty text, skips unmount flush after deletion, and shows missing fallback on NOT_FOUND", async () => {
    const { run, bridge, projectId, draftId } = await boot();
    const onTitle = vi.fn();
    const { view } = mountView(projectId, draftId, { onTitle });
    await screen.findByTestId("draft-surface");

    // Dirty unsaved edit in editor: renaming the draft must update heading & tab title without resetting text.
    editorOf().chain().focus("end").insertContent("未保存尾句").run();
    await waitFor(() => expect(screen.getByTestId("draft-view").getAttribute("data-save-state")).toBe("saving"));
    await run("draft.rename", { draftId, title: "重命名稿" });
    await waitFor(() => expect(screen.getByRole("heading", { name: "重命名稿" })).toBeTruthy());
    expect(onTitle).toHaveBeenLastCalledWith("重命名稿");
    expect(textOf(editorOf().state.doc)).toBe("第一段。\n第二段。未保存尾句");

    // Deleting the draft while dirty must prevent unmount from firing a doomed draft.save.
    const savesBefore = bridge.calls.filter((call) => call.commandId === "draft.save").length;
    await run("draft.delete", { draftId });
    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(bridge.calls.filter((call) => call.commandId === "draft.save")).toHaveLength(savesBefore);

    // Opening a deleted draft id renders draft-missing cleanly without error toast.
    const onOpenProject = vi.fn();
    const onCloseTab = vi.fn();
    const missingTab = mountView(projectId, draftId, { onOpenProject, onCloseTab });
    await screen.findByTestId("draft-missing");
    expect(missingTab.errors).toEqual([]);
    fireEvent.click(screen.getByTestId("draft-open-project"));
    expect(onOpenProject).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("draft-close-tab"));
    expect(onCloseTab).toHaveBeenCalledTimes(1);
  });

  it("lists drafts in ProjectHome, creates a draft and opens its standalone tab, and supports row open/rename/delete", async () => {
    const { projectId, draftId } = await boot();
    const onOpenObject = vi.fn();
    const tab = tabContext(projectId, { onOpenObject });
    render(<DraftTab ctx={tab.ctx} />);
    await screen.findByTestId(`draft-draft-${draftId}`);
    expect(document.querySelector(".wb-boards")).toBeNull();
    expect(screen.queryByTestId("draft-view")).toBeNull();

    fireEvent.click(screen.getByTestId("draft-new"));
    await screen.findByText("文稿 2");
    expect(onOpenObject).toHaveBeenCalledWith("draft", expect.any(String), "文稿 2");

    fireEvent.click(screen.getByTestId(`draft-rename-${draftId}`));
    const input = screen.getByTestId("draft-rename-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "定稿" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByTestId(`draft-draft-${draftId}`).textContent).toContain("定稿"));

    fireEvent.click(screen.getByTestId(`draft-delete-${draftId}`));
    await screen.findByTestId("draft-delete-dialog");
    fireEvent.click(screen.getByTestId("draft-delete-confirm"));
    await waitFor(() => expect(screen.queryByTestId(`draft-draft-${draftId}`)).toBeNull());
  });

  it("asks for a suggestion, shows it apart from the draft with the difference, and changes the draft only when it is adopted and again when undone", async () => {
    const { ctx, llm, projectId, draftId } = await boot();
    llm.state.reply = () => "【润色后的第一段。】";
    mountView(projectId, draftId);
    await screen.findByTestId("suggest-form");
    fireEvent.change(screen.getByTestId("suggest-kind"), { target: { value: "polish" } });
    fireEvent.change(screen.getByTestId("suggest-instruction"), { target: { value: "更正式" } });
    fireEvent.click(screen.getByTestId("suggest-go"));

    // The suggestion opens, finishes by itself (the app tells the page), and the draft has not moved.
    const generated = await screen.findByTestId("generated-text", undefined, { timeout: 4000 });
    expect(generated.textContent).toBe("【润色后的第一段。】");
    expect(within(screen.getByTestId("suggestion-generated")).getByText("生成内容")).toBeTruthy();
    expect(llm.state.asked.at(-1)).toContain("要求：更正式");
    expect(draftText(ctx, draftId)).toBe("第一段。\n第二段。");
    const diff = screen.getByTestId("suggestion-diff-text");
    expect(diff.querySelector("ins")?.textContent).toContain("润色后");
    expect(diff.querySelector("del")).toBeTruthy();

    fireEvent.click(screen.getByTestId("suggestion-adopt"));
    await waitFor(() => expect(draftText(ctx, draftId)).toBe("【润色后的第一段。】"));
    await waitFor(() => expect(screen.getByTestId("draft-surface").textContent).toBe("【润色后的第一段。】"));
    await screen.findByTestId("suggestion-adopted");

    fireEvent.click(screen.getByTestId("suggestion-undo"));
    await waitFor(() => expect(draftText(ctx, draftId)).toBe("第一段。\n第二段。"));
    await waitFor(() => expect(screen.getByTestId("draft-surface").textContent).toBe("第一段。第二段。"));
    // Typing after a text was put back is saved against the right version, not refused.
    editorOf().chain().focus("end").insertContent("续。").run();
    await waitFor(() => expect(draftText(ctx, draftId)).toBe("第一段。\n第二段。续。"), { timeout: 4000 });
  });

  it("works on the selected text only when asked to", async () => {
    const { ctx, llm, projectId, draftId } = await boot();
    llm.state.reply = () => "改";
    mountView(projectId, draftId);
    await screen.findByTestId("suggest-form");
    fireEvent.change(screen.getByTestId("suggest-kind"), { target: { value: "polish" } });
    expect((screen.getByTestId("suggest-selection") as HTMLInputElement).disabled).toBe(true);
    // Select "第二段" (offsets 4..7 of the paragraph text, after "第一段。" and a line break).
    editorOf().commands.focus();
    editorOf().commands.setTextSelection({ from: 7, to: 10 });
    await waitFor(() => expect((screen.getByTestId("suggest-selection") as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("suggest-selection"));
    fireEvent.click(screen.getByTestId("suggest-go"));
    await screen.findByTestId("generated-text", undefined, { timeout: 4000 });
    expect(llm.state.asked.at(-1)).toContain("待处理的文字：\n第二段");
    fireEvent.click(screen.getByTestId("suggestion-adopt"));
    await waitFor(() => expect(draftText(ctx, draftId)).toBe("第一段。\n改。"));
  });

  it("quotes the chosen material apart from what was generated, and shows old against new when the material changed", async () => {
    const { ctx, run, llm, projectId, draftId } = await boot();
    const noteId = (await run("notes.create", { title: "资料", text: "旧的说法" })).objectId as string;
    await run("project.addMaterial", { projectId, kind: "note", targetId: noteId });
    llm.state.reply = () => "写成的话 [1]";
    mountView(projectId, draftId);
    await screen.findByTestId("suggest-form");
    fireEvent.change(screen.getByTestId("suggest-kind"), { target: { value: "cite" } });
    fireEvent.click(await screen.findByTestId(`suggest-source-${noteId}`));
    fireEvent.click(screen.getByTestId("suggest-go"));
    await screen.findByTestId("generated-text", undefined, { timeout: 4000 });
    expect(screen.getByTestId(`quote-${noteId}`).textContent).toBe("旧的说法");
    // The quote is original text and carries its own tag; the generated block is tagged as generated.
    expect(within(screen.getByTestId("suggestion-quoted")).getByText("引用原文")).toBeTruthy();
    expect(screen.queryByTestId("suggestion-stale")).toBeNull();

    // The material changes; opening the suggestion again says its basis changed and offers the comparison.
    const got = await run("notes.get", { objectId: noteId });
    await run("notes.replace", { objectId: noteId, expectedRevision: got.revision, blocks: [{ id: "b1", type: "paragraph", text: "新的说法" }] });
    fireEvent.click(screen.getByTestId("suggestion-back"));
    await waitFor(() => expect(screen.getByTestId(`suggestion-status-${(ctx.app.store.sqlite.prepare("SELECT id FROM draft_suggestions WHERE draft_id = ?").get(draftId) as { id: string }).id}`)).toBeTruthy());
    const row = (ctx.app.store.sqlite.prepare("SELECT id FROM draft_suggestions WHERE draft_id = ?").get(draftId) as { id: string }).id;
    await waitFor(() => expect(screen.getByTestId(`suggestion-stale-${row}`).textContent).toBe("依据已变化"), { timeout: 4000 });
    fireEvent.click(screen.getByTestId(`suggestion-${row}`));
    await screen.findByTestId("suggestion-stale");
    expect(screen.getByTestId(`source-state-${noteId}`).textContent).toBe("已变化");
    fireEvent.click(screen.getByTestId("stale-compare"));
    const compare = await screen.findByTestId(`compare-${noteId}`);
    expect(compare.textContent).toContain("旧的说法");
    expect(compare.textContent).toContain("新的说法");

    // Keeping the suggestion takes the new material as its basis; the banner goes.
    fireEvent.click(screen.getByTestId("stale-keep"));
    await waitFor(() => expect(screen.queryByTestId("suggestion-stale")).toBeNull());
  });

  it("shows a suggestion an agent wrote as the agent's own, waiting beside the draft; no model was asked, and adopting it is the person's step (AT-85)", async () => {
    const { ctx, run, llm, projectId, draftId } = await boot();
    const session = await run("session.open", { kind: "project", targetId: projectId, contextId: projectId });
    const grant = ctx.app.issueAgentGrant(ctx.grant, { kind: "agent", id: "agent:ui-85" }, { sessionId: session.id as string, runId: "run-ui-85", readResourceIds: [], projectId });
    const made = await ctx.app.call({ kind: "agent", id: "agent:ui-85" }, { commandId: "draft.suggest", idempotencyKey: "ui85-suggest", input: { draftId, kind: "polish", range: { start: 0, end: 4 }, text: "首段。" } }, grant.handle);
    expect(made.status, JSON.stringify(made)).toBe("ok");
    mountView(projectId, draftId);
    const id = (made.value as { suggestion: { id: string } }).suggestion.id;
    fireEvent.click(await screen.findByTestId(`suggestion-${id}`));
    await screen.findByTestId("suggestion-detail");
    expect(screen.getByTestId("suggestion-by-agent").textContent).toContain("Agent");
    expect(screen.getByTestId("suggestion-detail").getAttribute("data-status")).toBe("pending");
    expect(llm.state.asked).toEqual([]);
    expect(draftText(ctx, draftId)).toBe("第一段。\n第二段。");
    fireEvent.click(screen.getByTestId("suggestion-adopt"));
    await waitFor(() => expect(draftText(ctx, draftId)).toBe("首段。\n第二段。"));
  });

  it("makes a suggestion again from the new material", async () => {
    const { ctx, run, llm, projectId, draftId } = await boot();
    const noteId = (await run("notes.create", { title: "资料", text: "甲" })).objectId as string;
    await run("project.addMaterial", { projectId, kind: "note", targetId: noteId });
    llm.state.reply = (user) => (user.includes("乙") ? "依据乙" : "依据甲");
    mountView(projectId, draftId);
    await screen.findByTestId("suggest-form");
    fireEvent.change(screen.getByTestId("suggest-kind"), { target: { value: "cite" } });
    fireEvent.click(await screen.findByTestId(`suggest-source-${noteId}`));
    fireEvent.click(screen.getByTestId("suggest-go"));
    await waitFor(() => expect(screen.getByTestId("generated-text").textContent).toBe("依据甲"), { timeout: 4000 });
    const got = await run("notes.get", { objectId: noteId });
    await run("notes.replace", { objectId: noteId, expectedRevision: got.revision, blocks: [{ id: "b1", type: "paragraph", text: "乙" }] });
    fireEvent.click(screen.getByTestId("suggestion-back"));
    const first = (ctx.app.store.sqlite.prepare("SELECT id FROM draft_suggestions WHERE draft_id = ?").get(draftId) as { id: string }).id;
    fireEvent.click(await screen.findByTestId(`suggestion-${first}`));
    fireEvent.click(await screen.findByTestId("stale-redo"));
    await waitFor(() => expect(screen.getByTestId("generated-text").textContent).toBe("依据乙"), { timeout: 4000 });
    expect(screen.queryByTestId("suggestion-stale")).toBeNull();
  });

  it("tells a failed suggestion and a missing model in words, not codes", async () => {
    const { llm, projectId, draftId } = await boot();
    llm.state.reply = () => { throw Object.assign(new Error("service down"), { code: "PROVIDER_UNAVAILABLE" }); };
    const tab = mountView(projectId, draftId);
    await screen.findByTestId("suggest-form");
    fireEvent.click(screen.getByTestId("suggest-go"));
    await screen.findByTestId("suggestion-error", undefined, { timeout: 4000 });
    expect(screen.getByTestId("suggestion-error").textContent).toContain("service down");
    // The kind that needs material says what is missing before anything is sent.
    fireEvent.click(screen.getByTestId("suggestion-back"));
    fireEvent.change(screen.getByTestId("suggest-kind"), { target: { value: "cite" } });
    fireEvent.click(screen.getByTestId("suggest-go"));
    await waitFor(() => expect(tab.errors.at(-1)).toBe("引用材料生成需要至少选一份材料。"));
  });

  it("names versions, shows an older one against the text now, and goes back to it without losing the text it leaves", async () => {
    const { ctx, run, projectId, draftId } = await boot();
    mountView(projectId, draftId);
    await screen.findByTestId("suggest-form");
    fireEvent.click(screen.getByTestId("draft-panel-versions"));
    fireEvent.change(await screen.findByTestId("version-label"), { target: { value: "初稿" } });
    fireEvent.click(screen.getByTestId("version-checkpoint"));
    await screen.findByText("初稿");
    editorOf().chain().focus("end").insertContent("后来加的。").run();
    await waitFor(() => expect(draftText(ctx, draftId)).toBe("第一段。\n第二段。后来加的。"), { timeout: 4000 });
    fireEvent.click(await screen.findByTestId("version-1"));
    const open = await screen.findByTestId("version-open-1");
    // The older text is compared with the text now: what was added since shows as added, and going back would take it out.
    await waitFor(() => expect(open.querySelector("ins")?.textContent).toContain("后来加的"));
    fireEvent.click(screen.getByTestId("version-restore-1"));
    await waitFor(() => expect(draftText(ctx, draftId)).toBe("第一段。\n第二段。"));
    await waitFor(() => expect(screen.getByTestId("draft-surface").textContent).toBe("第一段。第二段。"));
    const versions = (await run("draft.get", { draftId })).versions as Array<{ label: string }>;
    expect(versions.map((item) => item.label)).toEqual(expect.arrayContaining(["回到 v1 之前"]));
  });

  it("does not save over a draft that was changed elsewhere, and offers to read the newest", async () => {
    const { ctx, run, projectId, draftId } = await boot();
    mountView(projectId, draftId);
    await screen.findByTestId("draft-surface");
    // Another window saved in the meantime.
    await run("draft.save", { draftId, expectedVersion: 1, text: "别处写的" });
    editorOf().chain().focus("end").insertContent("这里写的。").run();
    await waitFor(() => expect(screen.getByTestId("draft-view").getAttribute("data-save-state")).toBe("conflict"), { timeout: 4000 });
    expect(draftText(ctx, draftId)).toBe("别处写的");
    expect(screen.getByTestId("draft-state").textContent).toContain("别处已经改动");
    fireEvent.click(screen.getByTestId("draft-reload"));
    await waitFor(() => expect(screen.getByTestId("draft-surface").textContent).toBe("别处写的"));
    expect(screen.getByTestId("draft-view").getAttribute("data-save-state")).toBe("saved");
  });

  it("registers DraftTabBridge, appends with blank-line separation when unfocused, inserts at tracked cursor across blur, preserves one-step Ctrl+Z across autosave, and unregisters on unmount", async () => {
    const { ctx, projectId, draftId } = await boot();
    const { view } = mountView(projectId, draftId);
    await screen.findByTestId("draft-surface");
    await waitFor(() => expect(getDraftBridge(draftId)?.ready).toBe(true));

    const bridge = getDraftBridge(draftId)!;
    expect(bridge.title).toBe("稿子");

    // 1. Editor never focused: appends multi-paragraph Markdown at end with blank-line separation.
    let appendRes!: Awaited<ReturnType<typeof bridge.insertText>>;
    act(() => {
      appendRes = bridge.insertText("## 参考笔记\n补充第一行\n补充第二行");
    });
    expect(appendRes).toEqual({ ok: true, placement: "end" });
    expect(textOf(editorOf().state.doc)).toBe("第一段。\n第二段。\n\n## 参考笔记\n补充第一行\n补充第二行");

    // Autosaves cleanly with ZERO REVISION_CONFLICT and keeps TipTap undo history alive!
    await waitFor(() => expect(draftText(ctx, draftId)).toBe("第一段。\n第二段。\n\n## 参考笔记\n补充第一行\n补充第二行"), { timeout: 4000 });
    await waitFor(() => expect(screen.getByTestId("draft-view").getAttribute("data-save-state")).toBe("saved"));

    // One-step undo reverts the entire multi-paragraph insertion even after autosave completed.
    act(() => {
      const editor = editorOf();
      expect(undo(editor.state, editor.view.dispatch)).toBe(true);
    });
    expect(textOf(editorOf().state.doc)).toBe("第一段。\n第二段。");
    await waitFor(() => expect(draftText(ctx, draftId)).toBe("第一段。\n第二段。"), { timeout: 4000 });
    await waitFor(() => expect(screen.getByTestId("draft-view").getAttribute("data-save-state")).toBe("saved"));

    // 2. Focus, place caret inside "第一段。" (after "第一", pos 3), blur to simulate clicking right dock, then insert multi-paragraph content.
    act(() => {
      editorOf().commands.focus();
      editorOf().commands.setTextSelection({ from: 3, to: 3 });
    });
    fireEvent.blur(screen.getByTestId("draft-surface"));

    let cursorRes!: Awaited<ReturnType<typeof bridge.insertText>>;
    act(() => {
      cursorRes = getDraftBridge(draftId)!.insertText("【插入甲】\n【插入乙】");
    });
    expect(cursorRes).toEqual({ ok: true, placement: "cursor" });
    expect(textOf(editorOf().state.doc)).toBe("第一【插入甲】\n【插入乙】段。\n第二段。");

    // One-step undo restores the exact pre-insertion text cleanly.
    act(() => {
      const editor = editorOf();
      expect(undo(editor.state, editor.view.dispatch)).toBe(true);
    });
    expect(textOf(editorOf().state.doc)).toBe("第一段。\n第二段。");

    view.unmount();
    expect(getDraftBridge(draftId)).toBeNull();
  });

  it("reloads external draft.changed notices cleanly when not dirty, and keeps unsaved typing intact when dirty", async () => {
    const { run, projectId, draftId } = await boot();
    mountView(projectId, draftId);
    await screen.findByTestId("draft-surface");

    // Not dirty: external draft.save emits draft.changed and updates the open editor cleanly.
    await run("draft.save", { draftId, expectedVersion: 1, text: "外部写入的新正文。" });
    await waitFor(() => expect(textOf(editorOf().state.doc)).toBe("外部写入的新正文。"), { timeout: 3000 });
    expect(screen.getByTestId("draft-view").getAttribute("data-save-state")).toBe("saved");

    // Dirty local edit: another external draft.save must NOT overwrite unsaved typing.
    act(() => {
      editorOf().chain().focus("end").insertContent("本地未保存。").run();
    });
    await waitFor(() => expect(screen.getByTestId("draft-view").getAttribute("data-save-state")).toBe("saving"));
    await run("draft.save", { draftId, expectedVersion: 2, text: "外部第三次覆盖。" });
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(textOf(editorOf().state.doc)).toBe("外部写入的新正文。本地未保存。");
  });

  it("keeps .draft-side open by default and toggles it cleanly with draft-side-toggle", async () => {
    const { projectId, draftId } = await boot();
    mountView(projectId, draftId);
    await screen.findByTestId("draft-surface");

    const toggle = screen.getByTestId("draft-side-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("收起建议与版本栏");
    expect(toggle.textContent).toContain("建议与版本");
    expect(document.querySelector(".draft-side")).not.toBeNull();
    expect(document.querySelector(".draft-grid")?.classList.contains("is-side-hidden")).toBe(false);

    // Clicking collapses .draft-side cleanly.
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe("展开建议与版本栏");
    expect(document.querySelector(".draft-side")).toBeNull();
    expect(document.querySelector(".draft-grid")?.classList.contains("is-side-hidden")).toBe(true);

    // Clicking again restores .draft-side.
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("收起建议与版本栏");
    expect(document.querySelector(".draft-side")).not.toBeNull();
    expect(document.querySelector(".draft-grid")?.classList.contains("is-side-hidden")).toBe(false);
  });
});

describe("the text model of a draft", () => {
  it("turns text into one paragraph per line and back, and finds the selection as offsets in the text", () => {
    expect(contentOf("甲\n\n乙").content.map((block) => block.content.length)).toEqual([1, 0, 1]);
    const doc = { forEach: (fn: (node: { textContent: string; content: { size: number } }, pos: number) => void) => { fn({ textContent: "甲甲", content: { size: 2 } }, 0); fn({ textContent: "乙乙乙", content: { size: 3 } }, 4); } };
    expect(textOf(doc)).toBe("甲甲\n乙乙乙");
    // Inside the first paragraph, across the break into the second, and select-all.
    expect(selectedRange(doc, { from: 1, to: 2, empty: false })).toEqual({ start: 0, end: 1 });
    expect(selectedRange(doc, { from: 2, to: 6, empty: false })).toEqual({ start: 1, end: 4 });
    expect(selectedRange(doc, { from: 0, to: 9, empty: false })).toEqual({ start: 0, end: 6 });
    expect(selectedRange(doc, { from: 2, to: 2, empty: true })).toBeNull();
  });

  it("compares by words and gives up on texts too long to compare", () => {
    expect(wordDiff("a b", "a b")).toEqual([{ kind: "same", text: "a b" }]);
    const parts = wordDiff("今天天气很好", "今天天气不错")!;
    expect(parts.some((part) => part.kind === "add")).toBe(true);
    expect(parts.some((part) => part.kind === "del")).toBe(true);
    expect(wordDiff("a".repeat(40_000), "b".repeat(40_000))).toBeNull();
  });
});
