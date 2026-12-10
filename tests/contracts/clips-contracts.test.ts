import { describe, expect, it } from "vitest";
import {
  CLIP_MAX_DURATION_MS,
  CLIP_NOTE_MAX,
  CLIP_TITLE_MAX,
  ClipCommandInputs,
  LibraryPackageManifestSchema,
  PACKAGE_ROW_KINDS,
  PROJECT_MATERIAL_KINDS,
  PackagePreviewSchema,
  ROUGHCUT_CANDIDATE_SOURCES,
  SESSION_REF_KINDS,
  ScopeRecordsFilterSchema,
  VideoClipSchema,
  validateCommandInput,
} from "@manga/contracts";
import { createTranslator } from "@manga/i18n";

describe("video clip and roughcut candidate contracts (Schema v21)", () => {
  const VALID_CLIPS: Record<keyof typeof ClipCommandInputs, Record<string, unknown>> = {
    "clip.create": {
      resourceId: "res_ep1",
      resourceRevisionId: "rev_1",
      inMs: 12_000,
      outMs: 38_500,
      title: "变身长镜头",
      note: "分镜流畅",
      tags: ["作画", "名场面"],
    },
    "clip.update": {
      clipId: "vclip_1",
      inMs: 10_000,
      outMs: 35_000,
      title: "修订标题",
      note: "更新备注",
      tags: ["作画"],
    },
    "clip.delete": { clipId: "vclip_1" },
    "clip.tags": { clipId: "vclip_1", tags: ["作画", "转场"] },
    "clip.list": { workId: "w_1", projectId: "prj_1", tag: "作画", q: "变身", limit: 50 },
    "clip.get": { clipId: "vclip_1" },
  };

  it.each(Object.entries(VALID_CLIPS))("accepts valid %s and rejects unknown keys", (commandId, input) => {
    expect(() => validateCommandInput(commandId, input)).not.toThrow();
    expect(() => validateCommandInput(commandId, { ...input, unexpected: true })).toThrow();
  });

  it("enforces time range, length limits, and non-empty update on clip commands", () => {
    expect(() => validateCommandInput("clip.create", { resourceId: "r1", inMs: 5000, outMs: 5000 })).toThrow();
    expect(() => validateCommandInput("clip.create", { resourceId: "r1", inMs: 6000, outMs: 5000 })).toThrow();
    expect(() => validateCommandInput("clip.create", { resourceId: "r1", inMs: -1, outMs: 5000 })).toThrow();
    expect(() => validateCommandInput("clip.create", { resourceId: "r1", inMs: 0, outMs: CLIP_MAX_DURATION_MS + 1 })).toThrow();
    expect(() => validateCommandInput("clip.create", { resourceId: "r1", inMs: 0, outMs: 1000, title: "x".repeat(CLIP_TITLE_MAX + 1) })).toThrow();
    expect(() => validateCommandInput("clip.create", { resourceId: "r1", inMs: 0, outMs: 1000, note: "x".repeat(CLIP_NOTE_MAX + 1) })).toThrow();

    expect(() => validateCommandInput("clip.update", { clipId: "vclip_1" })).toThrow();
    expect(() => validateCommandInput("clip.update", { clipId: "vclip_1", inMs: 5000, outMs: 5000 })).toThrow();
    expect(() => validateCommandInput("clip.update", { clipId: "vclip_1", title: "只改标题" })).not.toThrow();
    expect(() => validateCommandInput("clip.list", { limit: 0 })).toThrow();
    expect(() => validateCommandInput("clip.list", { limit: 201 })).toThrow();
  });

  it("validates roughcut.candidates across all 7 sources", () => {
    expect(ROUGHCUT_CANDIDATE_SOURCES).toEqual([
      "clip",
      "note_range",
      "voice_segment",
      "sibling_cut",
      "note_point",
      "screenshot",
      "episode",
    ]);
    expect(() => validateCommandInput("roughcut.candidates", { cutId: "cut_1" })).not.toThrow();
    for (const source of ["all", ...ROUGHCUT_CANDIDATE_SOURCES] as const) {
      expect(() => validateCommandInput("roughcut.candidates", { cutId: "cut_1", source, tag: "作画", q: "第一话", limit: 100 })).not.toThrow();
    }
    expect(() => validateCommandInput("roughcut.candidates", { cutId: "cut_1", source: "unknown" })).toThrow();
    expect(() => validateCommandInput("roughcut.candidates", { cutId: "" })).toThrow();
    expect(() => validateCommandInput("roughcut.candidates", { cutId: "cut_1", limit: 201 })).toThrow();
    expect(() => validateCommandInput("roughcut.candidates", { cutId: "cut_1", extra: 1 })).toThrow();
  });

  it("integrates clip into scope refs, scope filter, project materials, batchTags, and VideoClipSchema", () => {
    expect(SESSION_REF_KINDS).toContain("clip");
    expect(PROJECT_MATERIAL_KINDS).toContain("clip");
    expect(PACKAGE_ROW_KINDS).toContain("clip");
    expect(ScopeRecordsFilterSchema.parse({ type: "clip" }).type).toBe("clip");
    expect(() => validateCommandInput("records.batchTags", {
      items: [{ kind: "clip", id: "vclip_1" }, { kind: "note", id: "n1" }],
      add: ["作画"],
    })).not.toThrow();
    expect(() => validateCommandInput("project.addMaterial", {
      projectId: "prj_1",
      kind: "clip",
      targetId: "vclip_1",
    })).not.toThrow();

    const now = new Date().toISOString();
    expect(VideoClipSchema.parse({
      id: "vclip_1",
      workId: "w_1",
      workTitle: "测试动画",
      resourceId: "res_1",
      resourceRevisionId: "rev_1",
      resourceLabel: "第 1 话",
      inMs: 1000,
      outMs: 9000,
      durationMs: 8000,
      title: "片头过场",
      note: "",
      tags: ["作画"],
      unitKind: "ordinal",
      unitType: "episode",
      unitNumber: 1,
      unitLabel: "第 1 话",
      sourceDurationMs: 1_440_000,
      available: true,
      createdAt: now,
      updatedAt: now,
    }).id).toBe("vclip_1");
  });

  it("keeps LibraryPackageManifestSchema backward-compatible without videoClips and validates videoClips when present", () => {
    const now = new Date().toISOString();
    const baseManifest = {
      format: "manga-library-package-v1" as const,
      createdAt: now,
      works: [],
      resources: [],
      revisions: [],
      objects: [],
      objectRevisions: [],
      anchors: [],
      refs: [],
      progress: [],
      captures: [],
      metadataSnapshots: [],
      metadataOverrides: [],
      metadataCandidates: [],
      workLinks: [],
      attachments: [],
    };
    expect(LibraryPackageManifestSchema.parse(baseManifest).videoClips).toBeUndefined();
    const withClip = LibraryPackageManifestSchema.parse({
      ...baseManifest,
      videoClips: [{
        id: "vclip_1",
        work_id: "w_1",
        resource_id: "res_1",
        resource_revision_id: "rev_1",
        in_ms: 1000,
        out_ms: 5000,
        title: "片段",
        note: "备注",
        tags_json: "[\"作画\"]",
        unit_kind: "ordinal",
        unit_type: "episode",
        unit_number: 1,
        unit_label: "第 1 话",
        source_duration_ms: 60_000,
        created_at: now,
        updated_at: now,
      }],
    });
    expect(withClip.videoClips).toHaveLength(1);
    expect(LibraryPackageManifestSchema.safeParse({
      ...baseManifest,
      videoClips: [{
        id: "vclip_bad",
        work_id: null,
        resource_id: "res_1",
        resource_revision_id: "rev_1",
        in_ms: 5000,
        out_ms: 5000,
        title: "",
        note: "",
        created_at: now,
        updated_at: now,
      }],
    }).success).toBe(false);

    expect(PackagePreviewSchema.parse({
      format: "manga-library-package-v1",
      createdAt: now,
      counts: { works: 0, resources: 0, revisions: 0, objects: 0, anchors: 0, refs: 0, progress: 0, attachments: 0, videoClips: 2 },
      empty: true,
      conflicts: [],
      missingAttachments: [],
      orphanRefs: 0,
      defaultStrategy: "replace",
    }).counts.videoClips).toBe(2);
  });

  it("exposes localized labels for clip dock tabs, roughcut clip bin, and Agent clip tools", () => {
    const zh = createTranslator("zh-CN");
    expect(zh.t("dock.tab.clip")).toBe("片段");
    expect(zh.t("dock.refKind.clip")).toBe("片段");
    expect(zh.t("capture.saveClip")).toBe("存为片段");
    expect(zh.t("roughcut.bin.add")).toBe("加入粗剪");
    expect(zh.t("agent.tool.clip_list.name")).toBe("列出视频片段");
    expect(zh.t("agent.tool.clip_get.name")).toBe("查看视频片段元数据");
    expect(zh.t("chat.tool.name.clip_list")).toBe("列出视频片段");
    expect(zh.t("chat.tool.name.clip_get")).toBe("查看视频片段");
    expect(zh.t("log.category.clips")).toBe("视频片段");
    expect(zh.t("log.clip.create")).toBe("保存了视频片段");
  });
});
