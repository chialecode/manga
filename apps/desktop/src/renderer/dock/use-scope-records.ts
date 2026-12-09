import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConversationScope, ScopeRecordsFilter, SourceLocator } from "@manga/contracts";
import { asArray, attempt } from "../lib/api.ts";
import { onListsChanged } from "../lib/lists-changed.ts";

export type ScopeRecordVoiceSourceView = {
  startMs: number;
  locator: SourceLocator | null;
  resourceId: string | null;
};

export type ScopeRecordItemView = {
  kind: "note" | "recording" | "screenshot" | "clip";
  id: string;
  title: string;
  preview: string;
  at: string;
  workId: string | null;
  workTitle: string | null;
  mediaKind: string | null;
  resourceId: string | null;
  resourceLabel: string | null;
  unitKind: "ordinal" | "sole" | null;
  unitType: string | null;
  unitNumber: number | null;
  unitLabel: string | null;
  tags: string[];
  stage: string | null;
  audioState: string | null;
  durationMs: number | null;
  positionMs: number | null;
  inMs?: number | null;
  outMs?: number | null;
  pageId: string | null;
  pageLabel: string | null;
  subtitleText: string | null;
  width: number | null;
  height: number | null;
  hasSource: boolean;
  text?: string | null;
  quote?: string | null;
  revision?: number | null;
  anchorId?: string | null;
  resourceRevisionId?: string | null;
  locator?: SourceLocator | null;
  pageNumber?: number | null;
  playable?: boolean;
  segments?: { total: number; done: number; failed: number; pending: number } | null;
  sources?: ScopeRecordVoiceSourceView[];
};

export type ScopeRecordCounts = {
  all: number;
  note: number;
  recording: number;
  screenshot: number;
  clip?: number;
};

export type ScopeRecordTagCount = {
  tag: string;
  count: number;
};

export type DockRecordFilterMode = "all" | "work" | "unit";

const RECORD_NOTICE_TOPICS = new Set([
  "screenshot.saved",
  "screenshot.tagged",
  "screenshot.deleted",
  "clip.changed",
  "note.tagged",
  "records.tagsChanged",
  "capture.changed",
  "capture.progress",
  "capture.draft",
  "work.updated",
  "proposal.changed",
]);

const EMPTY_COUNTS: ScopeRecordCounts = { all: 0, note: 0, recording: 0, screenshot: 0, clip: 0 };

function scopeSignature(scope: ConversationScope | null | undefined): string {
  if (!scope) return "";
  return scope.kind === "global" ? "global" : `${scope.kind}:${scope.id}`;
}

/**
 * Queries `scope.records` for the active right-dock scope and filter, automatically refreshing
 * when notes, recordings, screenshots, materials, or conversations change.
 */
export function useScopeRecords(
  scope: ConversationScope | null | undefined,
  filter: ScopeRecordsFilter,
  options: { version?: number; conversationVersion?: number; enabled?: boolean } = {},
) {
  const enabled = options.enabled !== false && Boolean(scope);
  const [items, setItems] = useState<ScopeRecordItemView[]>([]);
  const [counts, setCounts] = useState<ScopeRecordCounts>(EMPTY_COUNTS);
  const [availableTags, setAvailableTags] = useState<ScopeRecordTagCount[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">(enabled ? "loading" : "idle");
  const [error, setError] = useState<string | undefined>();
  const request = useRef(0);
  const scopeSig = scopeSignature(scope);
  const filterKey = JSON.stringify(filter);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const filterRef = useRef(filter);
  filterRef.current = filter;

  const reload = useCallback(async () => {
    const activeScope = scopeRef.current;
    if (!enabled || !activeScope) return;
    const mine = ++request.current;
    const result = await attempt<{
      items?: ScopeRecordItemView[];
      total?: number;
      counts?: ScopeRecordCounts;
      availableTags?: ScopeRecordTagCount[];
    }>("scope.records", {
      scope: activeScope,
      filter: filterRef.current,
    });
    if (mine !== request.current) return;
    if (!result.ok) {
      setStatus("error");
      setError(result.error.message);
      return;
    }
    const list = asArray<ScopeRecordItemView>(result.value.items);
    setItems(list);
    setTotal(typeof result.value.total === "number" ? result.value.total : list.length);
    setCounts(result.value.counts ?? {
      all: list.length,
      note: list.filter((i) => i.kind === "note").length,
      recording: list.filter((i) => i.kind === "recording").length,
      screenshot: list.filter((i) => i.kind === "screenshot").length,
      clip: list.filter((i) => i.kind === "clip").length,
    });
    setAvailableTags(asArray<ScopeRecordTagCount>(result.value.availableTags));
    setError(undefined);
    setStatus("ready");
  }, [enabled, scopeSig, filterKey]);

  useEffect(() => {
    if (!enabled) {
      setItems([]);
      setCounts(EMPTY_COUNTS);
      setAvailableTags([]);
      setTotal(0);
      setStatus("idle");
      return;
    }
    setStatus((prev) => (prev === "idle" ? "loading" : prev));
    void reload();
  }, [enabled, reload, options.version, options.conversationVersion]);

  useEffect(() => {
    if (!enabled) return;
    const offLists = onListsChanged(() => { void reload(); }, 120);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const offNotice = window.manga?.onNotice?.((notice) => {
      if (!RECORD_NOTICE_TOPICS.has(notice.topic)) return;
      clearTimeout(timer);
      timer = setTimeout(() => { void reload(); }, 120);
    });
    return () => {
      offLists();
      clearTimeout(timer);
      offNotice?.();
    };
  }, [enabled, reload]);

  return { items, counts, availableTags, total, status, error, reload };
}

/** Record counts and available tags for the right dock's kind & tag bars under the shared scope filter (only metadata is needed, so one row is asked for). */
export function useScopeRecordCounts(
  scope: ConversationScope | null | undefined,
  filter: ScopeRecordsFilter,
  options: { version?: number; conversationVersion?: number; enabled?: boolean } = {},
): { counts: ScopeRecordCounts; availableTags: ScopeRecordTagCount[] } {
  const countsFilter = useMemo(() => ({ ...filter, type: "all" as const, limit: 1 }), [filter]);
  const { counts, availableTags } = useScopeRecords(scope, countsFilter, options);
  return { counts, availableTags };
}
