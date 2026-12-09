import { z } from "zod";
import { SourceLocatorSchema } from "./location.ts";
import { LogicalUnitSchema } from "./media.ts";

const id = z.string().min(1).max(256);

/** Two-layer conversation scope: explicit project workspace, implicit work/resource topic, or global. */
export const ConversationScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("project"), id }).strict(),
  z.object({ kind: z.literal("work"), id }).strict(),
  z.object({ kind: z.literal("resource"), id }).strict(),
  z.object({ kind: z.literal("global") }).strict(),
]);
export type ConversationScope = z.infer<typeof ConversationScopeSchema>;

export const SESSION_REF_KINDS = [
  "work",
  "unit",
  "resource",
  "note",
  "recording",
  "screenshot",
  "clip",
  "conversation",
  "whiteboard",
  "mindmap",
  "draft",
  "roughcut",
  "excerpt",
] as const;
export const SessionRefKindSchema = z.enum(SESSION_REF_KINDS);
export type SessionRefKind = z.infer<typeof SessionRefKindSchema>;

export const SessionRefInputSchema = z.object({
  kind: SessionRefKindSchema,
  targetId: id,
  workId: id.nullable().optional(),
  unitKind: z.enum(["ordinal", "sole"]).nullable().optional(),
  ordinalType: z.string().min(1).max(64).nullable().optional(),
  ordinalNumber: z.number().finite().nullable().optional(),
  ordinalLabel: z.string().max(128).nullable().optional(),
}).strict();
export type SessionRefInput = z.infer<typeof SessionRefInputSchema>;

export type SessionRefView = {
  id: string;
  kind: SessionRefKind;
  targetId: string;
  workId: string | null;
  unitKind: "ordinal" | "sole" | null;
  ordinalType: string | null;
  ordinalNumber: number | null;
  ordinalLabel: string | null;
  label: string;
  available: boolean;
  addedAt: string;
};

export const ScopeRecordsFilterModeSchema = z.enum(["all", "work", "unit", "resource"]);
export type ScopeRecordsFilterMode = z.infer<typeof ScopeRecordsFilterModeSchema>;

export const ScopeRecordsFilterSchema = z.object({
  mode: ScopeRecordsFilterModeSchema.default("all"),
  workId: id.optional(),
  resourceId: id.optional(),
  unitKind: z.enum(["ordinal", "sole"]).optional(),
  ordinalType: z.string().min(1).max(64).optional(),
  ordinalNumber: z.number().finite().optional(),
  ordinalLabel: z.string().max(128).optional(),
  type: z.enum(["all", "note", "recording", "screenshot", "clip"]).optional(),
  tag: z.string().trim().min(1).max(64).optional(),
  q: z.string().max(200).optional(),
  state: z.string().min(1).max(32).optional(),
  limit: z.number().int().positive().max(200).optional(),
}).strict();
export type ScopeRecordsFilter = z.infer<typeof ScopeRecordsFilterSchema>;

export const VirtualMediaTargetInputSchema = z.object({
  resourceId: id.nullable().optional(),
  resourceRevisionId: id.nullable().optional(),
  workId: id.nullable().optional(),
  unit: LogicalUnitSchema.nullable().optional(),
  locator: SourceLocatorSchema.nullable().optional(),
  sourceDurationMs: z.number().int().nonnegative().nullable().optional(),
  sourcePageIndex: z.number().int().nonnegative().nullable().optional(),
  sourcePageCount: z.number().int().nonnegative().nullable().optional(),
  sourcePageHash: z.string().min(1).max(128).nullable().optional(),
  mode: z.enum(["logical", "exact"]).optional(),
}).strict();
