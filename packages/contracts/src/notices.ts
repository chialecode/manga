import type { AcquisitionJobView, AcquisitionSettings } from "./acquisition.ts";
import { AGENT_STREAM_NOTICE_TOPIC, type AgentStreamEvent } from "./agent.ts";
import type { DictationSessionSnapshot, DictionarySuggestionStatus, LocalAsrModelState } from "./dictation.ts";
import type { DraftChangedNotice, WhiteboardChangedNotice } from "./inputs-canvas.ts";
import type { ClipChangedNotice } from "./inputs-clips.ts";
import type { DraftSuggestionStatus } from "./inputs-copy.ts";
import type { AgentChatSettings } from "./inputs-models.ts";
import type { ProposalStatus } from "./inputs-proposals.ts";
import type { RoughcutChangedNotice, RoughcutExportView } from "./roughcut.ts";
import type { ScanJob } from "./scan.ts";
import type { UpdateStatus } from "./update.ts";

export type CreativeObjectNoticeKind = "whiteboard" | "mindmap" | "draft" | "roughcut";

export type ObjectChangedNotice =
  | { kind: CreativeObjectNoticeKind; id: string; projectId: string | null; action: "renamed"; title: string }
  | { kind: CreativeObjectNoticeKind; id: string; projectId: string | null; action: "deleted" };

export type MindmapChangedNotice = {
  mapId: string;
  projectId?: string | null;
};

export type DraftSuggestionNotice = {
  draftId: string;
  suggestionId: string;
  status: DraftSuggestionStatus;
};

export type ProposalChangedNotice = {
  sessionId: string;
  runId?: string;
  projectId?: string;
  proposalId?: string;
  status?: ProposalStatus;
};

export type ConversationRenamedNotice = {
  sessionId: string;
  title: string;
};

export type ConversationChoiceChangedNotice = {
  sessionId: string;
  choice: AgentChatSettings;
};

export type ConversationDeletedNotice = {
  sessionIds: string[];
};

export type SettingsChangedNotice = {
  scope?: string;
  featureId?: string;
  enabled?: boolean;
};

export type ScanNotice = {
  job: ScanJob;
};

export type WorkUpdatedNotice = {
  workId?: string;
  workIds?: string[];
  resourceId?: string;
  pathId?: string;
  reason?: string;
};

export type WorkDeletedNotice = {
  workId: string;
};

export type LibraryPathRemovedNotice = {
  pathId: string;
  resourceIds: string[];
};

export type RecordsTagsChangedNotice = {
  updated: number;
  kinds: Array<"note" | "recording" | "screenshot" | "clip">;
};

export type InspectProgressNotice =
  | { requestId: string; stage: "start" | "done" }
  | { requestId: string; stage: "folders"; folders: number; items: number };

export type ImportProgressNotice = {
  requestId: string;
  done: number;
  total: number;
  label: string;
};

export type JobChangedNotice = {
  jobId: string;
  kind: string;
  key: string | null;
  state: "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number;
  error: { code: string; message: string } | null;
};

export type NoteTaggedNotice = {
  objectId: string;
  tags: string[];
};

export type ScreenshotSavedNotice = {
  screenshotId: string;
  resourceId: string;
  workId: string | null;
};

export type ScreenshotTaggedNotice = {
  screenshotId: string;
  resourceId: string;
  workId: string | null;
  tags: string[];
};

export type ScreenshotDeletedNotice = {
  screenshotId: string;
};

export type CaptureChangedNotice = {
  sessionId: string;
  stage?: string;
  reason?: string;
  tags?: string[];
  deleted?: boolean;
  audioState?: "retained" | "cleaned";
};

export type CaptureProgressNotice =
  | { sessionId: string; stage: "filtering"; fraction: number }
  | { sessionId: string; stage: "transcribing"; done: number; total: number };

export type CaptureDraftNotice = {
  sessionId: string;
  draftId: string;
  state: string;
};

export type DictationChangedNotice =
  | DictationSessionSnapshot
  | { historyDeleted: string }
  | { historyCleared: true }
  | { historyRetranscribed: string };

export type AsrModelChangedNotice = {
  modelId: string;
  state: LocalAsrModelState;
  downloadedBytes?: number;
  totalBytes?: number;
  sourceId?: string;
  errorMessage?: string | null;
  deleted?: boolean;
};

export type DictionaryChangedNotice = {
  workId?: string | null;
  termId?: string;
  scope?: "global" | "work";
  added?: number;
  suggestionId?: string;
  status?: DictionarySuggestionStatus;
};

export type DictionaryImportProgressNotice = {
  workId: string;
  done: number;
  completed: number;
  total: number;
  requestsSent: number;
  cachedHits: number;
};

export type MetadataFindMissingNotice = {
  workId: string;
  candidates: number;
  done: number;
  total: number;
};

export type PluginChangedNotice = {
  pluginId?: string;
  change: "install" | "upgrade" | "enabled" | "disabled" | "rollback" | "uninstalled" | "data-deleted" | "trust" | "restored";
};

export type SemanticProgressNotice = {
  versionId: number;
  status: string;
  kind: "build" | "update";
  done?: number;
  total?: number;
  error?: { code: string; message: string };
};

export type AcquisitionChangedNotice =
  | { jobId: string; removed: true }
  | { jobId: string; job: AcquisitionJobView };

export type AcquisitionDoneNotice = {
  jobId: string;
  name: string;
};

export type AcquisitionSeedStoppedNotice = {
  jobId: string;
  name: string;
  reason: string;
};

export type AcquisitionEngineErrorNotice = {
  engineId: string;
};

export type AcquisitionSettingsChangedNotice = {
  settings: AcquisitionSettings;
};

export type AcquisitionSourcesChangedNotice = {
  sourceRef?: string;
};

/**
 * Topic-to-payload map for main-process notices pushed over `manga:notice`.
 * Declared as an interface so feature branches (such as upcoming `acquisition.*` payloads) can extend or specialize entries cleanly.
 */
export interface NoticePayloadMap {
  "roughcut.export": RoughcutExportView;
  "update.changed": UpdateStatus;
  "dictation.changed": DictationChangedNotice;
  "asrModel.changed": AsrModelChangedNotice;
  [AGENT_STREAM_NOTICE_TOPIC]: AgentStreamEvent;
  "whiteboard.changed": WhiteboardChangedNotice;
  "draft.changed": DraftChangedNotice;
  "draft.suggestion": DraftSuggestionNotice;
  "mindmap.changed": MindmapChangedNotice;
  "roughcut.changed": RoughcutChangedNotice;
  "clip.changed": ClipChangedNotice;
  "object.changed": ObjectChangedNotice;
  "proposal.changed": ProposalChangedNotice;
  "conversation.renamed": ConversationRenamedNotice;
  "conversation.choiceChanged": ConversationChoiceChangedNotice;
  "conversation.deleted": ConversationDeletedNotice;
  "settings.changed": SettingsChangedNotice;
  "scan.progress": ScanNotice;
  "scan.finished": ScanNotice;
  "work.updated": WorkUpdatedNotice;
  "work.deleted": WorkDeletedNotice;
  "library.pathRemoved": LibraryPathRemovedNotice;
  "records.tagsChanged": RecordsTagsChangedNotice;
  "inspect.progress": InspectProgressNotice;
  "import.progress": ImportProgressNotice;
  "job.changed": JobChangedNotice;
  "note.tagged": NoteTaggedNotice;
  "screenshot.saved": ScreenshotSavedNotice;
  "screenshot.tagged": ScreenshotTaggedNotice;
  "screenshot.deleted": ScreenshotDeletedNotice;
  "capture.changed": CaptureChangedNotice;
  "capture.progress": CaptureProgressNotice;
  "capture.draft": CaptureDraftNotice;
  "dictionary.changed": DictionaryChangedNotice;
  "dictionary.importProgress": DictionaryImportProgressNotice;
  "metadata.findMissing": MetadataFindMissingNotice;
  "metadata.sourcesChanged": { providerId: string };
  "plugin.changed": PluginChangedNotice;
  "semantic.progress": SemanticProgressNotice;
  "acquisition.changed": AcquisitionChangedNotice;
  "acquisition.done": AcquisitionDoneNotice;
  "acquisition.seedStopped": AcquisitionSeedStoppedNotice;
  "acquisition.engineError": AcquisitionEngineErrorNotice;
  "acquisition.settingsChanged": AcquisitionSettingsChangedNotice;
  "acquisition.trackersChanged": Record<string, never>;
  "acquisition.subscriptionsChanged": Record<string, never>;
  "acquisition.sourcesChanged": AcquisitionSourcesChangedNotice;
}

export type KnownNoticeTopic = keyof NoticePayloadMap;
export type NoticeTopic = KnownNoticeTopic | (string & {});

export type NoticePayload<T extends string = NoticeTopic> =
  T extends KnownNoticeTopic ? NoticePayloadMap[T] : Record<string, unknown>;

export type KnownAppNotice = {
  [K in KnownNoticeTopic]: { topic: K; payload: NoticePayloadMap[K] };
}[KnownNoticeTopic];

export type UntypedAppNotice = {
  topic: string;
  payload: Record<string, unknown>;
};

/** Discriminated union of registered notices so `if (notice.topic === ...)` narrows `notice.payload` automatically. */
export type AppNotice = KnownAppNotice;

export type NoticeListener = (notice: AppNotice) => void;

export type NoticeEmitter<Allowed extends NoticeTopic = NoticeTopic> = <T extends Allowed>(
  topic: T,
  payload: NoticePayload<T>,
) => void;

/** Wraps a `(topic, payload)` pair emitted via `NoticeEmitter` into an `AppNotice` envelope for subscribers. */
export function createAppNotice<T extends NoticeTopic>(topic: T, payload: NoticePayload<T>): AppNotice {
  return { topic, payload } as AppNotice;
}

/** Matches a notice by topic (registered or unregistered) and returns its typed payload, or `null` on mismatch. */
export function matchNotice<T extends NoticeTopic>(
  notice: AppNotice | UntypedAppNotice,
  topic: T,
): NoticePayload<T> | null {
  return notice.topic === topic ? (notice.payload as NoticePayload<T>) : null;
}
