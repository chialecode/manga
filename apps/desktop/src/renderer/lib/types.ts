import type { SessionRefView } from "@manga/contracts";
import type { NoteBlock } from "@manga/contracts/reading";
import { DEFAULT_MODEL_PROFILE } from "@manga/contracts/models";
import { profileForm, type ProfileForm } from "./model-profile.ts";

export type ConnectionForm = {
  id?: string;
  label: string;
  protocol: string;
  runtime: string;
  baseUrl: string;
  modelId: string;
  purpose: string;
  timeoutMs: string;
  secret: string;
  /** The numbers and switches of the model as typed, and as they were when the form was opened (only a change is saved). */
  profile?: ProfileForm;
  profileBefore?: ProfileForm;
  /** The provider's name, for a connection added from a provider plugin: its address, model, purpose and key are not changed here (计划 4.2). */
  provider?: string;
};

export type NoteSummary = {
  objectId: string;
  revision: number;
  title: string;
  tags: string[];
  preview: string;
  resourceId: string | null;
  anchorId: string | null;
  sourceStatus?: string;
  updatedAt: string;
};

export type SourceCard = { status: string; title?: string; quote?: string; partTitle?: string; available?: boolean; resourceId?: string; resourceRevisionId?: string; partId?: string; reason?: string };

export type Bookmark = { id: string; label: string; resourceRevisionId?: string; locator: { kind?: string; partId?: string; range?: { start: number; end: number } }; createdAt?: string };

/** One agent composer per session, so switching sessions never carries another target's draft or scope. */
export type ComposerState = {
  draft: string;
  materials: string[];
  noteMaterials: string[];
  /** Pictures prepared for the next task; the main process holds the bytes, this holds a thumbnail and the facts. */
  images: AttachedImage[];
  /** Files or images picked, dropped, or pasted in the composer for upload with the next task. */
  files?: ComposerFileAttachment[];
  /** Recordings whose transcripts go with the next task. */
  recordings: string[];
  /** The user turned online metadata search on for the next task only. */
  allowOnline: boolean;
  /** The user turned semantic search on for the next task only. */
  allowSemantic: boolean;
  /** The user turned webpage fetching on for the next task only. */
  allowWebpage: boolean;
  /** The user turned "联网搜索" on for the next task only (计划 4.4). */
  allowWebSearch?: boolean;
  /** How many minutes past the spoiler limit the next task may read subtitles; 0 keeps the default limit. */
  subtitleAheadMin: number;
  /** Pending `@` references queued before a conversation session is lazily created. */
  pendingRefs?: SessionRefView[];
};

export type AttachedImage = {
  materialId: string;
  mediaType: string;
  width: number;
  height: number;
  bytes: number;
  extraction: string;
  preview: string;
  /** Set for a comic region, so the frozen context names the same region. */
  pageId?: string;
  region?: { x: number; y: number; width: number; height: number };
};

export type ComposerFileAttachment = {
  id: string;
  pathHandle: string;
  name: string;
  mimeType?: string;
  bytes?: number;
  kind: "image" | "file";
  preview?: string;
  purpose?: "user_data" | "text_recognition" | "rich_layout_recognition";
};

export const emptyComposer = (): ComposerState => ({ draft: "", materials: [], noteMaterials: [], images: [], files: [], recordings: [], allowOnline: false, allowSemantic: false, allowWebpage: false, allowWebSearch: false, subtitleAheadMin: 0, pendingRefs: [] });

export type AgentSelection = { resourceId: string; resourceRevisionId: string; partId?: string; start: number; end: number; quote: string };

export const emptyForm = (): ConnectionForm => ({
  label: "",
  protocol: "openai-chat-completions",
  runtime: "native",
  baseUrl: "",
  modelId: "",
  purpose: "text",
  timeoutMs: "60000",
  secret: "",
  profile: profileForm(DEFAULT_MODEL_PROFILE),
  profileBefore: profileForm(DEFAULT_MODEL_PROFILE),
});

export type NoteSourceMeta = {
  blockId: string | null;
  anchorId: string;
  resourceId: string;
  revisionId: string;
  locator: string;
  workId?: string | null;
  workTitle?: string | null;
  resourceTitle?: string | null;
  ordinalLabel?: string | null;
  mediaKind?: string | null;
  pageNumber?: number | null;
  createdAt?: string | null;
};

export type NoteDoc = { objectId: string; revision: number; title: string; tags: string[]; blocks: NoteBlock[]; sourceStatus?: string; resourceId?: string | null; sources?: NoteSourceMeta[] };

export type NoteRevision = { revision: number; createdAt: string; blockCount: number; preview: string };
