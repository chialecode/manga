import { BUILTIN_QUICK_TASKS, MangaError, QUICK_PAGES, QUICK_PLACEHOLDERS, createId, unknownPlaceholders, type QuickPage, type QuickTask, type QuickTaskDraft } from "@manga/contracts";
import type { DrizzleStore } from "@manga/storage-drizzle";

type Row = {
  id: string; builtin_key: string | null; name: string; template: string; pages_json: string; include_frame: number; include_library: number;
  send_mode: "send" | "fill"; sort_order: number; enabled: number; builtin: number;
};

const SEEDED = "quickTasks.seeded";
const BUILTIN_SYNC = "quickTasks.builtinRevision";
const CURRENT_BUILTIN_REVISION = "2";
const MAX_TASKS = 100;

type BuiltinQuickTaskSpec = {
  builtinKey: string;
  name: string;
  template: string;
  pages: readonly QuickPage[];
  includeFrame: boolean;
  includeLibrary: boolean;
  sendMode: "send" | "fill";
};

/** Legacy built-in quick tasks previously seeded into existing profiles; untouched rows are cleanly replaced once on load. */
const LEGACY_BUILTIN_QUICK_TASKS: ReadonlyMap<string, BuiltinQuickTaskSpec> = new Map([
  ["summarize-page", { builtinKey: "summarize-page", name: "总结这一页", template: "请总结当前这一页的内容。", pages: ["comic"], includeFrame: false, includeLibrary: false, sendMode: "send" }],
  ["read-text", { builtinKey: "read-text", name: "识别这一页的文字", template: "请识别并逐字抄录当前页面上的文字，认不准的地方请标出来。", pages: ["comic"], includeFrame: true, includeLibrary: false, sendMode: "send" }],
  ["recap", { builtinKey: "recap", name: "总结到现在的剧情", template: "请根据已提供的字幕，总结到当前位置为止发生的剧情，不要透露之后的内容。", pages: ["video"], includeFrame: false, includeLibrary: false, sendMode: "send" }],
  ["explain-line", { builtinKey: "explain-line", name: "解释最近的台词", template: "请解释最近一两句台词的含义和语境，只依据已提供的字幕。", pages: ["video"], includeFrame: false, includeLibrary: false, sendMode: "send" }],
  ["describe-frame", { builtinKey: "describe-frame", name: "描述当前画面", template: "请描述当前画面里能看到的内容，看不清的地方直说。", pages: ["video"], includeFrame: true, includeLibrary: false, sendMode: "send" }],
  ["interval", { builtinKey: "interval", name: "这一段在讲什么", template: "请概述我选定的这个区间里发生了什么，只依据已提供的字幕。", pages: ["video"], includeFrame: false, includeLibrary: false, sendMode: "send" }],
  ["read-so-far", { builtinKey: "read-so-far", name: "总结我读过的部分", template: "请只根据我已经读过的范围，总结这部作品到目前为止的内容。", pages: ["novel"], includeFrame: false, includeLibrary: false, sendMode: "send" }],
  ["library", { builtinKey: "library", name: "我最近在看什么", template: "请根据已提供的作品摘要，说说我最近在看什么、各自看到哪里了。", pages: ["library", "chat"], includeFrame: false, includeLibrary: true, sendMode: "send" }],
]);

function parsePages(pagesJson: string): QuickPage[] {
  try {
    const parsed = JSON.parse(pagesJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((page): page is QuickPage => typeof page === "string" && (QUICK_PAGES as readonly string[]).includes(page));
  } catch {
    return [];
  }
}

function samePages(pagesJson: string, expected: readonly QuickPage[]): boolean {
  const actual = parsePages(pagesJson);
  if (actual.length !== expected.length) return false;
  const set = new Set(actual);
  return set.size === expected.length && expected.every((page) => set.has(page));
}

function matchesBuiltinSpec(row: Row, spec: BuiltinQuickTaskSpec): boolean {
  return row.name === spec.name
    && row.template === spec.template
    && samePages(row.pages_json, spec.pages)
    && (row.include_frame === 1) === spec.includeFrame
    && (row.include_library === 1) === spec.includeLibrary
    && row.send_mode === spec.sendMode;
}

const taskOf = (row: Row): QuickTask => ({
  id: row.id, builtinKey: row.builtin_key, name: row.name, template: row.template,
  pages: parsePages(row.pages_json),
  includeFrame: row.include_frame === 1, includeLibrary: row.include_library === 1, sendMode: row.send_mode, enabled: row.enabled === 1, builtin: row.builtin === 1, order: row.sort_order,
});

/**
 * The user's quick tasks (A-52). The built-in ones are ordinary rows the user may change or delete; "restore defaults" brings
 * back what is missing and puts the built-in ones back as shipped. A task is only a prompt template: it cannot change what a task
 * is allowed to use, which stays with the grant the send creates.
 */
export class QuickTaskService {
  private readonly store: DrizzleStore;

  constructor(store: DrizzleStore) {
    this.store = store;
  }

  /**
   * Built-in tasks are written once, the first time the list is read, so a task the user deleted stays deleted until they restore it.
   * For existing profiles seeded with the retired legacy defaults, untouched legacy rows are cleanly replaced once by the current
   * built-in default while preserving any user-created or user-edited tasks (zero schema migration, idempotent).
   */
  private seed(): void {
    const seeded = this.store.getMeta(SEEDED) === "1";
    const synced = this.store.getMeta(BUILTIN_SYNC) === CURRENT_BUILTIN_REVISION;
    if (seeded && synced) return;
    const now = new Date().toISOString();
    const insert = this.store.sqlite.prepare("INSERT INTO quick_tasks(id, builtin_key, name, template, pages_json, include_frame, include_library, send_mode, sort_order, enabled, builtin, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,1,?,?)");
    if (!seeded) {
      this.store.sqlite.transaction(() => {
        BUILTIN_QUICK_TASKS.forEach((task, index) => insert.run(createId("qt"), task.builtinKey, task.name, task.template, JSON.stringify(task.pages), task.includeFrame ? 1 : 0, task.includeLibrary ? 1 : 0, task.sendMode, index, now, now));
        this.store.setMeta(SEEDED, "1");
        this.store.setMeta(BUILTIN_SYNC, CURRENT_BUILTIN_REVISION);
      })();
      return;
    }
    this.store.sqlite.transaction(() => {
      const rows = this.store.sqlite.prepare("SELECT * FROM quick_tasks ORDER BY sort_order, created_at, id").all() as Row[];
      const del = this.store.sqlite.prepare("DELETE FROM quick_tasks WHERE id = ?");
      const detach = this.store.sqlite.prepare("UPDATE quick_tasks SET builtin = 0, builtin_key = NULL WHERE id = ?");
      let deletedLegacy = 0;
      let insertOrder: number | null = null;
      for (const row of rows) {
        if (row.builtin !== 1 || !row.builtin_key) continue;
        const legacy = LEGACY_BUILTIN_QUICK_TASKS.get(row.builtin_key);
        if (!legacy) continue;
        if (matchesBuiltinSpec(row, legacy)) {
          del.run(row.id);
          deletedLegacy += 1;
          insertOrder = insertOrder === null ? row.sort_order : Math.min(insertOrder, row.sort_order);
        } else {
          detach.run(row.id);
        }
      }
      if (deletedLegacy > 0) {
        const baseOrder = insertOrder ?? 0;
        const findByKey = this.store.sqlite.prepare("SELECT id FROM quick_tasks WHERE builtin_key = ?");
        BUILTIN_QUICK_TASKS.forEach((task, index) => {
          if (!findByKey.get(task.builtinKey)) {
            insert.run(createId("qt"), task.builtinKey, task.name, task.template, JSON.stringify(task.pages), task.includeFrame ? 1 : 0, task.includeLibrary ? 1 : 0, task.sendMode, baseOrder + index, now, now);
          }
        });
      }
      this.store.setMeta(BUILTIN_SYNC, CURRENT_BUILTIN_REVISION);
    })();
  }

  list(filter: { page?: QuickPage; includeDisabled?: boolean } = {}): { tasks: QuickTask[]; placeholders: readonly string[] } {
    this.seed();
    const rows = this.store.sqlite.prepare("SELECT * FROM quick_tasks ORDER BY sort_order, created_at, id").all() as Row[];
    const tasks = rows.map(taskOf).filter((task) => (filter.includeDisabled || task.enabled) && (!filter.page || task.pages.includes(filter.page)));
    return { tasks, placeholders: QUICK_PLACEHOLDERS };
  }

  private validate(draft: QuickTaskDraft): void {
    const unknown = unknownPlaceholders(draft.template);
    if (unknown.length) throw new MangaError("VALIDATION_ERROR", `the template uses placeholders that do not exist: ${unknown.join("、")}`, { details: { reason: "unknown-placeholder", unknown } });
    if (draft.includeFrame && !draft.pages.some((page) => page === "comic" || page === "video")) throw new MangaError("VALIDATION_ERROR", "only a comic or video page has a picture to attach", { details: { reason: "frame-without-page" } });
  }

  save(draft: QuickTaskDraft): QuickTask {
    this.seed();
    this.validate(draft);
    const now = new Date().toISOString();
    if (draft.id) {
      const existing = this.store.sqlite.prepare("SELECT * FROM quick_tasks WHERE id = ?").get(draft.id) as Row | undefined;
      if (!existing) throw new MangaError("NOT_FOUND", "that quick task does not exist");
      this.store.sqlite.prepare("UPDATE quick_tasks SET name = ?, template = ?, pages_json = ?, include_frame = ?, include_library = ?, send_mode = ?, enabled = ?, updated_at = ? WHERE id = ?")
        .run(draft.name, draft.template, JSON.stringify(draft.pages), draft.includeFrame ? 1 : 0, draft.includeLibrary ? 1 : 0, draft.sendMode, (draft.enabled ?? existing.enabled === 1) ? 1 : 0, now, draft.id);
      return taskOf(this.store.sqlite.prepare("SELECT * FROM quick_tasks WHERE id = ?").get(draft.id) as Row);
    }
    const count = (this.store.sqlite.prepare("SELECT COUNT(*) AS n FROM quick_tasks").get() as { n: number }).n;
    if (count >= MAX_TASKS) throw new MangaError("VALIDATION_ERROR", "there are already too many quick tasks; delete some first", { details: { reason: "limit" } });
    const id = createId("qt");
    const next = ((this.store.sqlite.prepare("SELECT COALESCE(MAX(sort_order), -1) AS n FROM quick_tasks").get() as { n: number }).n) + 1;
    this.store.sqlite.prepare("INSERT INTO quick_tasks(id, builtin_key, name, template, pages_json, include_frame, include_library, send_mode, sort_order, enabled, builtin, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,0,?,?)")
      .run(id, null, draft.name, draft.template, JSON.stringify(draft.pages), draft.includeFrame ? 1 : 0, draft.includeLibrary ? 1 : 0, draft.sendMode, next, draft.enabled === false ? 0 : 1, now, now);
    return taskOf(this.store.sqlite.prepare("SELECT * FROM quick_tasks WHERE id = ?").get(id) as Row);
  }

  delete(id: string): { id: string } {
    this.seed();
    if (!this.store.sqlite.prepare("DELETE FROM quick_tasks WHERE id = ?").run(id).changes) throw new MangaError("NOT_FOUND", "that quick task does not exist");
    return { id };
  }

  /** Put the tasks in the order of `ids`; tasks not named keep their relative order after them. */
  reorder(ids: string[]): { tasks: QuickTask[] } {
    this.seed();
    const all = (this.store.sqlite.prepare("SELECT id FROM quick_tasks ORDER BY sort_order, created_at, id").all() as Array<{ id: string }>).map((row) => row.id);
    const known = new Set(all);
    const first = ids.filter((id, at) => known.has(id) && ids.indexOf(id) === at);
    const order = [...first, ...all.filter((id) => !first.includes(id))];
    const update = this.store.sqlite.prepare("UPDATE quick_tasks SET sort_order = ? WHERE id = ?");
    this.store.sqlite.transaction(() => order.forEach((id, at) => update.run(at, id)))();
    return { tasks: this.list({ includeDisabled: true }).tasks };
  }

  /** Bring back built-in tasks (all of them, or one by key): a missing one is added, a changed one is put back as shipped. */
  restore(builtinKey?: string): { tasks: QuickTask[]; restored: string[] } {
    this.seed();
    const defaults = BUILTIN_QUICK_TASKS.filter((task) => !builtinKey || task.builtinKey === builtinKey);
    if (builtinKey && !defaults.length) throw new MangaError("NOT_FOUND", "that is not a built-in quick task");
    const now = new Date().toISOString();
    const restored: string[] = [];
    this.store.sqlite.transaction(() => {
      for (const task of defaults) {
        const index = BUILTIN_QUICK_TASKS.findIndex((item) => item.builtinKey === task.builtinKey);
        const row = this.store.sqlite.prepare("SELECT * FROM quick_tasks WHERE builtin_key = ?").get(task.builtinKey) as Row | undefined;
        if (!row) {
          this.store.sqlite.prepare("INSERT INTO quick_tasks(id, builtin_key, name, template, pages_json, include_frame, include_library, send_mode, sort_order, enabled, builtin, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,1,?,?)")
            .run(createId("qt"), task.builtinKey, task.name, task.template, JSON.stringify(task.pages), task.includeFrame ? 1 : 0, task.includeLibrary ? 1 : 0, task.sendMode, 1000 + index, now, now);
          restored.push(task.builtinKey);
        } else if (row.name !== task.name || row.template !== task.template || row.pages_json !== JSON.stringify(task.pages) || (row.include_frame === 1) !== task.includeFrame || (row.include_library === 1) !== task.includeLibrary || row.send_mode !== task.sendMode || row.enabled !== 1) {
          this.store.sqlite.prepare("UPDATE quick_tasks SET name = ?, template = ?, pages_json = ?, include_frame = ?, include_library = ?, send_mode = ?, enabled = 1, updated_at = ? WHERE id = ?")
            .run(task.name, task.template, JSON.stringify(task.pages), task.includeFrame ? 1 : 0, task.includeLibrary ? 1 : 0, task.sendMode, now, row.id);
          restored.push(task.builtinKey);
        }
      }
    })();
    return { tasks: this.list({ includeDisabled: true }).tasks, restored };
  }
}
