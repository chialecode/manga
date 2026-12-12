import { z } from "zod";
import { SourceLocatorSchema } from "./location.ts";
import { AgentMediaContextSchema, MediaCommandInputs } from "./inputs-media.ts";
import { WorkspaceCommandInputs } from "./inputs-workspace.ts";
import { CanvasCommandInputs } from "./inputs-canvas.ts";
import { CopyCommandInputs } from "./inputs-copy.ts";
import { ResearchCommandInputs } from "./inputs-research.ts";
import { SemanticCommandInputs } from "./inputs-semantic.ts";
import { CreativeCommandInputs } from "./inputs-creative.ts";
import { PluginCommandInputs } from "./inputs-plugins.ts";
import { AcquisitionCommandInputs } from "./inputs-acquisition.ts";
import { AcquisitionSourceCommandInputs } from "./acquisition-source.ts";
import { RoughcutCommandInputs } from "./inputs-roughcut.ts";
import { ClipCommandInputs } from "./inputs-clips.ts";
import { ProposalCommandInputs } from "./inputs-proposals.ts";
import { WorkFileCommandInputs } from "./inputs-works.ts";
import { DanmakuCommandInputs } from "./inputs-danmaku.ts";
import { DictationCommandInputs } from "./inputs-dictation.ts";
import { ModelInputs, ModelProfilePatchSchema } from "./inputs-models.ts";
import { UpdateCommandInputs } from "./update.ts";
import { OrdinalSchema } from "./media.ts";
import { PACKAGE_ROW_KINDS } from "./library-package.ts";
import { LOCATION_PARTITIONS } from "./paths.ts";
import { DockPanelSchema, NoteBlockSchema, NOTE_TAG_MAX, PopoutPlacesSchema, QuickNotePositionSchema, ReadingStylePatchSchema, ShellPanelSchema, WindowPreferenceSchema } from "./reading.ts";
import { RailPatchSchema } from "./sidebar.ts";
import { ContextIdSchema } from "./workspace-state.ts";

const bytes = z.array(z.number().int().min(0).max(255)).min(1).max(16 * 1024 * 1024);
const text = z.string().max(2 * 1024 * 1024);
const id = z.string().min(1).max(256);
const textEncoding = z.enum(["auto", "utf-8", "utf-16le", "utf-16be", "gb18030", "gbk"]);
export const CommandInputs = {
  "workspace.get": z.object({}).strict(),
  "library.importText": z.object({ title: id, bytes, encoding: textEncoding.optional() }).strict(),
  "library.importEpub": z.object({ title: id, bytes }).strict(),
  "library.importDocument": z.object({
    title: id,
    format: z.enum(["txt", "epub", "mobi", "pdf", "cbz", "auto"]).optional(),
    bytes: bytes.optional(),
    pathHandle: id.optional(),
    encoding: textEncoding.optional(),
    hosted: z.boolean().optional(),
    /** User's choice of media kind; the import result suggests one from the content when this is absent. */
    kind: z.enum(["novel", "comic", "video"]).optional(),
    /** Add the file to an existing work as one more volume or chapter instead of creating a work. */
    workId: id.optional(),
    ordinal: OrdinalSchema.optional(),
  }).strict().refine((value) => Boolean(value.bytes?.length) !== Boolean(value.pathHandle), {
    message: "provide either file bytes or a path handle",
  }),
  /** `contextId`: the context the position and read ranges are restored for; left out, it is "最近". */
  "library.read": z.object({ resourceId: id, revisionId: id.optional(), contextId: ContextIdSchema.optional() }).strict(),
  "library.readOriginal": z.object({ resourceId: id, revisionId: id.optional() }).strict(),
  "library.readSlice": z.object({
    resourceId: id,
    revisionId: id.optional(),
    partId: id,
    start: z.number().int().nonnegative().optional(),
    /** A paged chapter is laid out in windows of about 60 000 characters (A-115); the cap leaves room for a window and its look-ahead. */
    limit: z.number().int().positive().max(120_000).optional(),
  }).strict(),
  "library.rebuildIndex": z.object({}).strict(),
  "library.repairSource": z.object({ resourceId: id, pathHandle: id, encoding: textEncoding.optional() }).strict(),
  "library.search": z.object({
    text: z.string().max(512),
    readAllowlist: z.array(id).max(10000).optional(),
    resourceId: id.optional(),
    withinProgress: z.boolean().optional(),
  }).strict(),
  "notes.create": z.object({ title: id, text, resourceId: id.optional(), workId: id.optional(), resourceRevisionId: id.optional(), locator: SourceLocatorSchema.optional(), quoteText: z.string().max(2000).optional(), tags: z.array(z.string().min(1).max(64)).max(NOTE_TAG_MAX).optional() }).strict(),
  "notes.update": z.object({ objectId: id, expectedRevision: z.number().int().positive(), blockId: id.optional(), text }).strict(),
  "notes.list": z.object({
    text: z.string().max(512).optional(),
    tag: z.string().min(1).max(64).optional(),
    resourceId: id.optional(),
    limit: z.number().int().positive().max(500).optional(),
  }).strict(),
  "notes.history": z.object({ objectId: id, limit: z.number().int().positive().max(100).optional() }).strict(),
  "notes.restore": z.object({ objectId: id, expectedRevision: z.number().int().positive(), revision: z.number().int().positive() }).strict(),
  "notes.tags": z.object({ objectId: id, expectedRevision: z.number().int().positive(), tags: z.array(z.string().min(1).max(64)).max(NOTE_TAG_MAX) }).strict(),
  "notes.insert": z.object({
    objectId: id,
    expectedRevision: z.number().int().positive(),
    atIndex: z.number().int().nonnegative(),
    blockType: z.enum(["paragraph", "heading", "list", "quote", "code", "plaintext"]),
    text: text.optional(),
    level: z.number().int().min(1).max(3).optional(),
    ordered: z.boolean().optional(),
  }).strict(),
  "notes.remove": z.object({ objectId: id, expectedRevision: z.number().int().positive(), blockId: id }).strict(),
  "notes.setType": z.object({
    objectId: id,
    expectedRevision: z.number().int().positive(),
    blockId: id,
    blockType: z.enum(["paragraph", "heading", "list", "quote", "code", "plaintext"]),
    level: z.number().int().min(1).max(3).nullable().optional(),
    ordered: z.boolean().nullable().optional(),
  }).strict(),
  "notes.rename": z.object({ objectId: id, expectedRevision: z.number().int().positive(), title: z.string().max(512), tags: z.array(z.string().min(1).max(64)).max(NOTE_TAG_MAX).optional() }).strict(),
  /** Associates (or detaches) a note with a work (`workId = null` returns it to scratchpad; owner only, A-152). */
  "notes.setWork": z.object({ objectId: id, workId: id.nullable() }).strict(),
  "notes.asset": z.object({ resourceRevisionId: id, assetId: id }).strict(),
  "progress.set": z.object({
    contextId: ContextIdSchema,
    resourceId: id,
    resourceRevisionId: id,
    locator: SourceLocatorSchema,
    consumed: z.boolean().optional(),
  }).strict(),
  "library.getResource": z.object({ resourceId: id }).strict(),
  "library.list": z.object({
    limit: z.number().int().positive().max(200).optional(),
    cursor: z.string().max(512).optional(),
    query: z.string().max(256).optional(),
  }).strict(),
  "library.contextSnapshot": z.object({
    resourceId: id,
    resourceRevisionId: id,
    partId: id.optional(),
    start: z.number().int().nonnegative().optional(),
    end: z.number().int().nonnegative().optional(),
  }).strict(),
  "library.exportPackage": z.object({ pathHandle: id.optional(), targetDir: z.string().min(1).optional(), includeCovers: z.boolean().optional() }).strict(),
  "library.cancelExport": z.object({}).strict(),
  "library.importPackage": z.object({ pathHandle: id.optional(), sourceDir: z.string().min(1).optional() }).strict(),
  "notes.get": z.object({ objectId: id }).strict(),
  "notes.split": z.object({ objectId: id, expectedRevision: z.number().int().positive(), blockId: id, offset: z.number().int().nonnegative() }).strict(),
  "notes.merge": z.object({ objectId: id, expectedRevision: z.number().int().positive(), blockId: id }).strict(),
  "notes.move": z.object({ objectId: id, expectedRevision: z.number().int().positive(), blockId: id, toIndex: z.number().int().nonnegative() }).strict(),
  "notes.copy": z.object({ objectId: id, expectedRevision: z.number().int().positive(), blockId: id }).strict(),
  "notes.replace": z.object({
    objectId: id,
    expectedRevision: z.number().int().positive(),
    title: id.optional(),
    tags: z.array(z.string().min(1).max(64)).max(NOTE_TAG_MAX).optional(),
    blocks: z.array(NoteBlockSchema).min(1).max(500),
  }).strict(),
  "notes.openSource": z.object({ objectId: id, blockId: id.optional() }).strict(),
  "reading.bookmarks": z.object({ resourceId: id.optional() }).strict(),
  "reading.setBookmark": z.object({
    resourceId: id,
    resourceRevisionId: id,
    label: z.string().max(160).optional(),
    locator: SourceLocatorSchema,
    bookmarkId: id.optional(),
  }).strict(),
  "reading.removeBookmark": z.object({ bookmarkId: id }).strict(),
  "source.card": z.object({ resourceId: id, resourceRevisionId: id.optional(), partId: id.optional(), start: z.number().int().nonnegative().optional(), end: z.number().int().nonnegative().optional(), anchorId: id.optional() }).strict(),
  "package.preview": z.object({ pathHandle: id.optional(), sourceDir: z.string().min(1).optional() }).strict(),
  "package.importResolved": z.object({
    pathHandle: id.optional(),
    sourceDir: z.string().min(1).optional(),
    strategy: z.enum(["skip", "replace", "duplicate"]),
    decisions: z.array(z.object({ kind: z.enum(PACKAGE_ROW_KINDS), id: id, action: z.enum(["skip", "replace", "duplicate"]) }).strict()).max(5000).optional(),
  }).strict(),
  /** The conversations of one context, most recent first (the sidebar lists them under their project or under "最近"). */
  "workspace.sessions": z.object({ contextId: ContextIdSchema }).strict(),
  /** Opens the conversation of a resource, project, note or work in a context, or takes the one that is there; `sessionId` brings back a conversation from the history. */
  "session.open": z.object({ kind: z.enum(["resource", "project", "note", "work"]), targetId: id, contextId: ContextIdSchema, sessionId: id.optional() }).strict(),
  "notes.embed": z.object({ objectId: id, expectedRevision: z.number().int().positive(), fromBlockId: id, targetId: id, targetKind: z.enum(["object", "anchor"]) }).strict(),
  "reader.ui.present": z.object({}).strict(),
  "reader.resolveAnchor": z.object({ resourceRevisionId: id, locator: SourceLocatorSchema }).strict(),
  "library.find": z.object({
    text: z.string().max(512),
    readAllowlist: z.array(id).max(10000).optional(),
    resourceId: id.optional(),
    withinProgress: z.boolean().optional(),
    /** The search box's medium (计划 4.8): only the hits of resources of this medium (by the work's medium, else the resource's own kind); no note hits. */
    mediaKind: z.enum(["novel", "comic", "video"]).optional(),
  }).strict(),
  "notes.undo": z.object({ objectId: id, expectedRevision: z.number().int().positive() }).strict(),
  "inventory.overview": z.object({}).strict(),
  "inventory.scan": z.object({}).strict(),
  "inventory.cancelScan": z.object({ scanId: id.optional() }).strict(),
  "inventory.reveal": z.object({ id: id }).strict(),
  "inventory.repair": z.object({ id: id, pathHandle: id.optional() }).strict(),
  "settings.get": z.object({}).strict(),
  "settings.skipAi": z.object({}).strict(),
  "settings.cleanLegacyLocation": z.object({}).strict(),
  "settings.proposeLocations": z.object({
    pathHandle: id.optional(),
    partitions: z.partialRecord(z.enum(LOCATION_PARTITIONS), id).optional(),
    indexedOnly: z.array(z.enum(LOCATION_PARTITIONS)).max(LOCATION_PARTITIONS.length).optional(),
  }).strict().refine((value) => Boolean(value.pathHandle || (value.partitions && Object.keys(value.partitions).length)), {
    message: "a root or partition path handle is required",
  }),
  "settings.applyLocations": z.object({
    checkpointId: id,
    pathHandle: id.optional(),
  }).strict(),
  "settings.recoverJobs": z.object({ action: z.enum(["recover", "rollback"]) }).strict(),
  "settings.setRuntime": z.object({ runtime: z.enum(["native", "pi"]) }).strict(),
  "settings.setLayout": z.object({
    pointerPathHandle: id.optional(),
    partitions: z.partialRecord(z.enum(LOCATION_PARTITIONS), id).optional(),
  }).strict(),
  "settings.getShell": z.object({}).strict(),
  "settings.setShell": z.object({
    spoilerGuard: z.boolean().optional(),
    sidebar: ShellPanelSchema.partial().optional(),
    dock: DockPanelSchema.partial().optional(),
    /** What is named is replaced; a view named in `open` takes the list it is given. */
    rail: RailPatchSchema.optional(),
    window: WindowPreferenceSchema.partial().optional(),
    quickNote: QuickNotePositionSchema.nullable().optional(),
    /** A popout named here takes the place given; the others keep theirs (A-149). */
    popouts: PopoutPlacesSchema.optional(),
    reading: ReadingStylePatchSchema.optional(),
  }).strict(),
  "connections.list": z.object({}).strict(),
  "connections.upsert": z.object({
    id: id.optional(),
    label: id,
    protocol: z.enum(["openai-responses", "openai-chat-completions"]),
    runtime: z.enum(["native", "pi"]).optional(),
    baseUrl: z.string().min(1).max(2048),
    modelId: id,
    timeoutMs: z.number().int().positive().max(300_000).optional(),
    purpose: z.enum(["text", "transcription", "embedding", "vision"]),
    credentialHandle: id.optional(),
    /** The numbers and switches of the model; what is left out keeps its value (or the default for a new connection). */
    profile: ModelProfilePatchSchema.optional(),
  }).strict(),
  "connections.test": z.object({
    connectionId: id,
    capability: z.enum(["text", "tools", "streaming", "transcription", "embedding", "vision", "speech", "search", "fetch", "ocr"]),
  }).strict(),
  /** Searches the web with the configured search service (计划 4.5); for the Agent only when the person ticked "联网搜索" for the task. */
  "web.search": z.object({
    query: z.string().min(1).max(2000),
    count: z.number().int().min(1).max(50).optional(),
    needContent: z.boolean().optional(),
    connectionId: id.optional(),
  }).strict(),
  "connections.delete": z.object({ connectionId: id }).strict(),
  /** Brings an audio file into the folder of a work (A-79) and transcribes the copy; the original is left where it is. */
  "library.transcribeAudio": z.object({
    pathHandle: id,
    workId: id,
    connectionId: id.optional(),
  }).strict(),
  "library.indexExternal": z.object({
    pathHandle: id,
    kind: z.enum(["novel", "comic", "video", "audio", "file"]).optional(),
  }).strict(),
  "agent.createSession": z.object({ title: id.optional(), kind: z.enum(["shared", "resource", "project", "work"]).optional(), targetId: id.optional(), /** The context the conversation belongs to; left out, it is "最近". */ contextId: ContextIdSchema.optional() }).strict(),
  "agent.send": z.object({
    sessionId: id,
    text: z.string().max(32 * 1024),
    contextSnapshotId: id.optional(),
    readResourceIds: z.array(id).max(10000).optional(),
    noteObjectIds: z.array(id).max(20).optional(),
    selection: z.object({
      resourceId: id,
      resourceRevisionId: id,
      partId: id.optional(),
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
    }).strict().optional(),
    mediaContext: AgentMediaContextSchema.optional(),
    /** Recordings whose transcripts are text material, with the time and source each sentence was said at. */
    captureSessionIds: z.array(id).max(3).optional(),
    /** Stills prepared with `material.region` / `material.frame`; at most four. */
    imageMaterialIds: z.array(id).max(4).optional(),
    /** Saved screenshot ids attached to this turn; shares the 4-image cap with `imageMaterialIds` and degrades to text metadata when the model lacks vision. */
    screenshotIds: z.array(id).max(4).optional(),
    /** Optional ad-hoc file attachments picked, pasted, or dropped in the composer (uploaded via provider Files API when supported). */
    fileAttachments: z.array(z.object({
      pathHandle: id,
      name: z.string().min(1).max(256),
      mimeType: z.string().min(1).max(128).optional(),
      purpose: z.enum(["user_data", "text_recognition", "rich_layout_recognition"]).optional(),
    }).strict()).max(10).optional(),
    /** Opt-in commands enabled for this run only (`metadata.search`, `semantic.search`, `webpage.fetch`, `web.search`: "联网搜索", 计划 4.4). */
    allowCommands: z.array(z.enum(["metadata.search", "semantic.search", "webpage.fetch", "web.search"])).max(4).optional(),
    /** Set when the message was made by a quick task: the chat shows the task as a tag and the debug panel names it. The task changes nothing about what the run may use. */
    quickTask: z.object({ id: id.nullable(), name: z.string().min(1).max(80) }).strict().optional(),
  }).strict(),
  "agent.cancel": z.object({ runId: id }).strict(),
  "agent.retry": z.object({ runId: id }).strict(),
  /** Continues a cancelled or `max_tokens` assistant reply using trailing assistant continuation. */
  "agent.continueRun": z.object({ runId: id }).strict(),
  /** Regenerates a completed, failed, or cancelled assistant reply as a fresh run. */
  "agent.regenerateRun": z.object({
    runId: id,
    allowCommands: z.array(z.enum(["metadata.search", "semantic.search", "webpage.fetch", "web.search"])).max(4).optional(),
  }).strict(),
  /** Edits an earlier user prompt and triggers a fresh run in the same session. */
  "agent.editAndResend": z.object({
    runId: id,
    text: z.string().trim().min(1).max(32 * 1024),
    allowCommands: z.array(z.enum(["metadata.search", "semantic.search", "webpage.fetch", "web.search"])).max(4).optional(),
  }).strict(),
  "agent.getRun": z.object({ runId: id }).strict(),
  ...MediaCommandInputs,
  ...WorkspaceCommandInputs,
  ...CreativeCommandInputs,
  ...CanvasCommandInputs,
  ...CopyCommandInputs,
  ...ResearchCommandInputs,
  ...SemanticCommandInputs,
  ...PluginCommandInputs,
  ...AcquisitionCommandInputs,
  ...AcquisitionSourceCommandInputs,
  ...RoughcutCommandInputs,
  ...ClipCommandInputs,
  ...ProposalCommandInputs,
  ...WorkFileCommandInputs,
  ...DanmakuCommandInputs,
  ...DictationCommandInputs,
  ...ModelInputs,
  ...UpdateCommandInputs,
};

export function validateCommandInput(commandId: string, input: unknown): unknown {
  const schema = CommandInputs[commandId as keyof typeof CommandInputs];
  if (!schema) throw new Error(`unknown command ${commandId}`);
  return schema.parse(input);
}

/** JSON Schema (draft 2020-12) for a command input, for provider tool definitions. */
export function commandInputJsonSchema(commandId: string): Record<string, unknown> | undefined {
  const schema = CommandInputs[commandId as keyof typeof CommandInputs];
  if (!schema) return undefined;
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete json["$schema"];
  return json;
}
