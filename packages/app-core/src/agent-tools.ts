/**
 * Structured catalog and validation for Agent-eligible tools (`AGENT_COMMANDS`, `AGENT_PROJECT_COMMANDS`, `AGENT_OPT_IN_COMMANDS`).
 *
 * Security invariant: user toggles in `disabledTools` are strictly monotonic (narrowing only). They can remove an Agent-eligible tool
 * from model tool-schema exposure and host authorization, and can NEVER enable `OWNER_COMMANDS`, bypass disabled modules, widen project
 * scope, auto-grant per-task opt-in tools, or bypass `proposal.*` user confirmation.
 */
import { MangaError } from "@manga/contracts";
import type { AgentToolCatalogItem, AgentToolGroup, AgentToolScope } from "@manga/contracts/models";
import type { MangaRuntime } from "@manga/kernel";
import { AGENT_COMMANDS, AGENT_OPT_IN_COMMANDS } from "./commands/access.ts";
import { AGENT_PROJECT_COMMANDS, AGENT_PROJECT_PROPOSALS } from "./creative/agent-access.ts";

export type AgentToolDefinition = {
  id: string;
  group: AgentToolGroup;
  scope: AgentToolScope;
  requiresApproval: boolean;
  moduleId: string;
};

const def = (
  id: string,
  group: AgentToolGroup,
  scope: AgentToolScope,
  moduleId: string,
  requiresApproval = false,
): AgentToolDefinition => ({ id, group, scope, requiresApproval, moduleId });

/** Canonical ordered catalog of every Agent-eligible tool across global, project, and per-task opt-in pools. */
export const AGENT_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  // ---- reading (阅读与素材) ----
  def("library.find", "reading", "global", "manga.library"),
  def("library.list", "reading", "global", "manga.library"),
  def("library.getResource", "reading", "global", "manga.library"),
  def("library.read", "reading", "global", "manga.library"),
  def("library.contextSnapshot", "reading", "global", "manga.library"),
  def("source.card", "reading", "global", "manga.library"),
  def("works.list", "reading", "global", "manga.library"),
  def("works.get", "reading", "global", "manga.library"),
  def("progress.get", "reading", "global", "manga.library"),
  def("comic.pages", "reading", "global", "manga.comic"),
  def("material.subtitleWindow", "reading", "global", "manga.video"),
  def("screenshot.list", "reading", "global", "manga.library"),
  def("screenshot.get", "reading", "global", "manga.library"),
  def("clip.list", "reading", "global", "manga.video"),
  def("clip.get", "reading", "global", "manga.video"),
  def("danmaku.around", "reading", "global", "manga.danmaku"),
  def("inventory.overview", "reading", "global", "manga.inventory"),
  def("library.scan.status", "reading", "global", "manga.library"),

  // ---- notes (笔记与记录) ----
  def("notes.list", "notes", "global", "manga.notes"),
  def("notes.get", "notes", "global", "manga.notes"),
  def("notes.create", "notes", "global", "manga.notes"),
  def("notes.update", "notes", "global", "manga.notes"),
  def("notes.undo", "notes", "global", "manga.notes"),
  def("log.query", "notes", "global", "manga.settings"),

  // ---- creative (项目与创作) ----
  def("project.list", "creative", "project", "manga.projects"),
  def("project.get", "creative", "project", "manga.projects"),
  def("project.objects", "creative", "project", "manga.projects"),
  def("project.terms", "creative", "project", "manga.projects"),
  def("project.addMaterial", "creative", "project", "manga.projects"),
  def("project.addTerm", "creative", "project", "manga.projects"),
  def("whiteboard.list", "creative", "project", "manga.whiteboard"),
  def("whiteboard.get", "creative", "project", "manga.whiteboard"),
  def("whiteboard.edit", "creative", "project", "manga.whiteboard"),
  def("mindmap.list", "creative", "project", "manga.mindmap"),
  def("mindmap.get", "creative", "project", "manga.mindmap"),
  def("mindmap.edit", "creative", "project", "manga.mindmap"),
  def("draft.list", "creative", "project", "manga.copywriting"),
  def("draft.get", "creative", "project", "manga.copywriting"),
  def("draft.version", "creative", "project", "manga.copywriting"),
  def("draft.suggest", "creative", "project", "manga.copywriting"),
  def("roughcut.list", "creative", "project", "manga.roughcut"),
  def("roughcut.get", "creative", "project", "manga.roughcut"),
  def("research.search", "creative", "project", "manga.research"),
  def("excerpt.list", "creative", "project", "manga.research"),
  def("excerpt.get", "creative", "project", "manga.research"),
  def("webpage.list", "creative", "project", "manga.research"),
  def("webpage.get", "creative", "project", "manga.research"),

  // ---- proposals (待审操作) ----
  def("proposal.delete", "proposals", "project", "manga.projects", true),
  def("proposal.rename", "proposals", "project", "manga.projects", true),
  def("proposal.exportProject", "proposals", "project", "manga.projects", true),
  def("proposal.editRoughcut", "proposals", "project", "manga.projects", true),
  def("proposal.exportRoughcut", "proposals", "project", "manga.projects", true),

  // ---- optIn (按次勾选扩展工具) ----
  def("metadata.search", "optIn", "opt_in", "manga.metadata"),
  def("semantic.search", "optIn", "opt_in", "manga.semantic"),
  def("webpage.fetch", "optIn", "opt_in", "manga.research"),
  def("web.search", "optIn", "opt_in", "manga.research"),
];

/** Complete set of Agent-eligible command IDs (exact union of global, project, and opt-in Agent pools). */
export const AGENT_ELIGIBLE_TOOL_IDS: ReadonlySet<string> = new Set([
  ...AGENT_COMMANDS,
  ...AGENT_PROJECT_COMMANDS,
  ...AGENT_OPT_IN_COMMANDS,
]);

const CATALOG_ORDER = new Map(AGENT_TOOL_DEFINITIONS.map((item, index) => [item.id, index]));
const PROPOSAL_SET = new Set<string>(AGENT_PROJECT_PROPOSALS);

/**
 * Validates and deduplicates a `disabledTools` list against known Agent-eligible tool IDs.
 * - `strict: true` (settings writes): rejects unknown or owner-only command IDs with `VALIDATION_ERROR`.
 * - `strict: false` (persisted settings reads): drops unknown entries gracefully for backward/forward compatibility.
 */
export function normalizeDisabledTools(raw: readonly unknown[], options: { strict?: boolean } = {}): string[] {
  const unique = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string") {
      if (options.strict) throw new MangaError("VALIDATION_ERROR", "disabledTools entries must be strings", { details: { field: "disabledTools" } });
      continue;
    }
    if (!AGENT_ELIGIBLE_TOOL_IDS.has(entry)) {
      if (options.strict) {
        throw new MangaError("VALIDATION_ERROR", `工具 ${entry} 不在智能体可配置工具列表中`, { details: { field: "disabledTools", toolId: entry } });
      }
      continue;
    }
    unique.add(entry);
  }
  return [...unique].sort((a, b) => (CATALOG_ORDER.get(a) ?? Number.MAX_SAFE_INTEGER) - (CATALOG_ORDER.get(b) ?? Number.MAX_SAFE_INTEGER));
}

/** Builds the live catalog returned by `settings.getAgent` / `settings.setAgent`, reflecting each backing module's runtime state. */
export function buildAgentToolCatalog(runtime: Pick<MangaRuntime, "snapshot">, disabledTools: readonly string[]): AgentToolCatalogItem[] {
  const snapshot = runtime.snapshot();
  const disabled = new Set(disabledTools);
  return AGENT_TOOL_DEFINITIONS.map((item) => ({
    id: item.id,
    group: item.group,
    scope: item.scope,
    requiresApproval: item.requiresApproval || PROPOSAL_SET.has(item.id),
    moduleId: item.moduleId,
    moduleEnabled: snapshot.modules[item.moduleId]?.state === "active",
    enabled: !disabled.has(item.id),
  }));
}

/** Standardized error thrown when an Agent attempts to invoke or opt into a tool disabled in Settings. */
export function toolDisabledError(commandId: string): MangaError {
  return new MangaError("TOOL_DISABLED", `工具 ${commandId} 已在「设置 › 智能体」中停用`, {
    details: { commandId, reason: "tool_disabled" },
  });
}
