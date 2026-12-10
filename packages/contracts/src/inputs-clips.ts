import { z } from "zod";
import { NOTE_TAG_MAX } from "./reading.ts";

const id = z.string().min(1).max(256);
export const CLIP_MAX_DURATION_MS = 48 * 60 * 60 * 1000;
export const CLIP_TITLE_MAX = 200;
export const CLIP_NOTE_MAX = 2000;

const ms = z.number().int().min(0).max(CLIP_MAX_DURATION_MS);
const tagList = z.array(z.string().min(1).max(64)).max(NOTE_TAG_MAX);

/** A standalone saved A-B video clip (Schema v21, work/resource-scoped like screenshots and recordings). */
export const VideoClipSchema = z.object({
  id: z.string().min(1),
  workId: z.string().min(1).nullable(),
  workTitle: z.string().nullable(),
  resourceId: z.string().min(1),
  resourceRevisionId: z.string().min(1),
  resourceLabel: z.string(),
  inMs: z.number().int().nonnegative(),
  outMs: z.number().int().positive(),
  durationMs: z.number().int().positive(),
  title: z.string(),
  note: z.string(),
  tags: z.array(z.string()),
  unitKind: z.enum(["ordinal", "sole"]).nullable(),
  unitType: z.string().nullable(),
  unitNumber: z.number().nullable(),
  unitLabel: z.string().nullable(),
  sourceDurationMs: z.number().int().nonnegative().nullable(),
  available: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict();
export type VideoClipView = z.infer<typeof VideoClipSchema>;

/** What an Agent task may read about a saved video clip (no host file paths; spoiler-guarded on `outMs`). */
export type VideoClipTaskView = {
  id: string;
  workId: string | null;
  resourceId: string;
  resourceRevisionId: string;
  inMs: number;
  outMs: number;
  durationMs: number;
  title: string;
  note: string;
  tags: string[];
  unitLabel: string | null;
  sourceDurationMs: number | null;
  createdAt: string;
};

export type ClipCreateResult = { clip: VideoClipView };
export type ClipUpdateResult = { clip: VideoClipView };
export type ClipGetResult = { clip: VideoClipView };
export type ClipDeleteResult = { deleted: boolean; clipId: string };
export type ClipListResult = {
  items: VideoClipView[];
  total: number;
  /** Number of unseen clips withheld by the spoiler guard (set on Agent task calls). */
  withheld?: number;
};

/** Real-time notification emitted when a standalone video clip is created, updated, tagged, or deleted. */
export type ClipChangedNotice = {
  clipId: string;
  resourceId: string;
  workId: string | null;
  action: "created" | "updated" | "tagged" | "deleted";
};

/**
 * Input schemas for standalone video clip commands (`manga.video`).
 * `clip.create` / `clip.update` / `clip.delete` / `clip.tags` are owner-only;
 * `clip.list` / `clip.get` are also Agent-eligible read-only tools gated by `grants.canRead` and anti-spoiler.
 */
export const ClipCommandInputs = {
  "clip.create": z.object({
    resourceId: id,
    resourceRevisionId: id.optional(),
    inMs: ms,
    outMs: ms,
    title: z.string().max(CLIP_TITLE_MAX).optional(),
    note: z.string().max(CLIP_NOTE_MAX).optional(),
    tags: tagList.optional(),
  }).strict().refine((value) => value.outMs > value.inMs, {
    message: "outMs must be greater than inMs",
  }),
  "clip.update": z.object({
    clipId: id,
    inMs: ms.optional(),
    outMs: ms.optional(),
    title: z.string().max(CLIP_TITLE_MAX).optional(),
    note: z.string().max(CLIP_NOTE_MAX).optional(),
    tags: tagList.optional(),
  }).strict().refine((value) => value.inMs === undefined || value.outMs === undefined || value.outMs > value.inMs, {
    message: "outMs must be greater than inMs",
  }).refine(
    (value) => value.inMs !== undefined || value.outMs !== undefined || value.title !== undefined || value.note !== undefined || value.tags !== undefined,
    { message: "provide at least one field to update" },
  ),
  "clip.delete": z.object({ clipId: id }).strict(),
  "clip.tags": z.object({ clipId: id, tags: tagList }).strict(),
  "clip.list": z.object({
    resourceId: id.optional(),
    workId: id.optional(),
    projectId: id.optional(),
    matchLogicalUnit: z.boolean().optional(),
    tag: z.string().trim().min(1).max(64).optional(),
    q: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }).strict(),
  "clip.get": z.object({ clipId: id }).strict(),
};
