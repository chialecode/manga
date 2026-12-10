import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AtSign, Camera, Check, Film, MessageSquare, Mic, Network, Square, StickyNote } from "lucide-react";
import type { ConversationScope, SessionRefInput, SessionRefKind } from "@manga/contracts";
import { chordLabel } from "@manga/contracts/keys";
import type { Translator } from "@manga/i18n";
import type { DockScope } from "../agent-surface.ts";
import type { MindmapInsertItem } from "../components/add-to-mindmap.tsx";
import type { QuickCaptureHandle } from "../hooks/use-quick-capture.ts";
import { asArray, attempt } from "../lib/api.ts";
import { useFocusedScreenshot } from "../lib/capture-bridge.ts";
import { useKeyTable } from "../lib/key-table.tsx";
import { formatClock } from "../readers/video-model.ts";
import { useServices } from "../workspace/services.tsx";
import type { BatchRecordRef, DockBatchSelection } from "./dock-batch-bar.tsx";
import { creativeRecordFromScopeItem, type DockCreativeInsert } from "./dock-creative-insert.ts";
import { QuickNoteComposer } from "./dock-notes-tab.tsx";
import { CreativeInsertButton, conversationsInFilter, recordsFilter } from "./dock-shared.tsx";
import { useScopeRecords, type DockRecordFilterMode, type ScopeRecordItemView } from "./use-scope-records.ts";

type T = Translator["t"];

export type DockConversationItem = { sessionId: string; title: string; excerpt: string; runCount: number; updatedAt: string };

/** The conversations of a dock scope (`conversation.history`), refreshed when any conversation changes. */
export function useScopeConversations(
  scope: ConversationScope,
  contextId: string | null,
  options: { enabled: boolean; version: number },
): { items: DockConversationItem[]; status: "idle" | "loading" | "ready" | "error" } {
  const scopeId = scope.kind === "global" ? "" : scope.id;
  const sig = `${contextId ?? ""}|${scope.kind}|${scopeId}`;
  // The list is kept with the scope it was read for, so a switch of scope never shows the previous scope's conversations.
  const [state, setState] = useState<{ sig: string; items: DockConversationItem[]; status: "idle" | "loading" | "ready" | "error" }>(
    { sig: "", items: [], status: "idle" },
  );
  const request = useRef(0);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  useEffect(() => {
    const mine = ++request.current;
    if (!options.enabled) { setState({ sig, items: [], status: "idle" }); return; }
    setState((prev) => (prev.sig === sig ? prev : { sig, items: [], status: "loading" }));
    const input = { scope: scopeRef.current, contextId };
    // `conversation.history` lists the scope's other conversations; the current one is read (never created) beside it.
    void Promise.all([
      attempt<{ conversation: (Omit<DockConversationItem, "excerpt"> & { excerpt?: string }) | null }>("conversation.current", input),
      attempt<{ items?: DockConversationItem[] }>("conversation.history", { ...input, limit: 100 }),
    ]).then(([current, history]) => {
      if (mine !== request.current) return;
      if (!history.ok) { setState({ sig, items: [], status: "error" }); return; }
      const others = asArray<DockConversationItem>(history.value.items);
      const head = current.ok ? current.value.conversation : null;
      const items = head && !others.some((item) => item.sessionId === head.sessionId)
        ? [{ ...head, excerpt: head.excerpt ?? "", runCount: head.runCount ?? 0 }, ...others]
        : others;
      setState({ sig, items, status: "ready" });
    });
  }, [options.enabled, sig, contextId, options.version]);

  return state.sig === sig ? { items: state.items, status: state.status } : { items: [], status: options.enabled ? "loading" : "idle" };
}

type AllRow =
  | { kind: "conversation"; id: string; title: string; at: string; detail: string; current: boolean }
  | { kind: "note" | "recording" | "screenshot" | "clip"; id: string; title: string; at: string; detail: string; item: ScopeRecordItemView };

const RECORD_DOCK_KIND = { note: "note", recording: "voice", screenshot: "screenshot", clip: "clip" } as const;

function RowIcon(props: { kind: AllRow["kind"] }) {
  switch (props.kind) {
    case "conversation": return <MessageSquare size={14} aria-hidden="true" />;
    case "note": return <StickyNote size={14} aria-hidden="true" />;
    case "recording": return <Mic size={14} aria-hidden="true" />;
    case "screenshot": return <Camera size={14} aria-hidden="true" />;
    case "clip": return <Film size={14} aria-hidden="true" />;
  }
}

function rowKindLabel(t: T, kind: AllRow["kind"]): string {
  switch (kind) {
    case "conversation": return t("dock.tab.chat");
    case "note": return t("dock.tab.note");
    case "recording": return t("dock.tab.voice");
    case "screenshot": return t("dock.tab.screenshot");
    case "clip": return t("dock.tab.clip");
  }
}

function clipRangeText(item: ScopeRecordItemView): string {
  if (typeof item.inMs === "number" && typeof item.outMs === "number") {
    return `${formatClock(item.inMs)}–${formatClock(item.outMs)}`;
  }
  return "";
}

function recordTitle(t: T, item: ScopeRecordItemView): string {
  if (item.title) return item.title;
  if (item.kind === "clip") {
    const range = clipRangeText(item);
    if (range) return range;
  }
  if (item.preview) return item.preview;
  if (item.kind === "recording") return `${t("dock.tab.voice")} ${formatClock(item.durationMs ?? 0)}`;
  return rowKindLabel(t, item.kind);
}

/**
 * The unified `全部` peer tab of the right dock: one reverse-chronological timeline of the scope's conversations,
 * notes, recordings, screenshots, and saved video clips, each ending in a right-aligned kind pill (A-103).
 * Clicking a conversation row jumps to the `对话` peer tab (or switches the full-screen conversation beside it);
 * clicking any record row opens its peer tab and highlights its card.
 */
export function DockAllList(props: {
  dockScope: DockScope;
  filterMode: DockRecordFilterMode;
  selectedTag?: string | null;
  quickCapture: QuickCaptureHandle;
  citedKeys: ReadonlySet<string>;
  onCiteToChat: (input: SessionRefInput, label: string) => void;
  recordsVersion: number;
  conversations: readonly DockConversationItem[];
  conversationsStatus: "idle" | "loading" | "ready" | "error";
  currentSessionId: string | null;
  onOpenConversation: (sessionId: string, title: string) => void;
  onOpenRecord: (kind: "note" | "voice" | "screenshot" | "clip", id: string) => void;
  batch?: DockBatchSelection;
  onAddToMindmap?: (items: readonly MindmapInsertItem[]) => void;
  creativeInsert?: DockCreativeInsert;
}) {
  const s = useServices();
  const { t, i18n } = s;
  const { dockScope, selectedTag } = props;
  const keyTable = useKeyTable();
  const focusedShot = useFocusedScreenshot();
  const notesOn = s.facets.has("notes");
  const videoOn = s.facets.has("video");
  const isNovelWork = dockScope.dockMode === "work" && dockScope.mediaKind === "novel";
  const isNonVideoWork = dockScope.dockMode === "work" && (dockScope.mediaKind === "comic" || dockScope.mediaKind === "novel");

  const filter = useMemo(
    () => recordsFilter(props.filterMode, dockScope, "all", { tag: selectedTag ?? undefined }),
    [props.filterMode, dockScope.workId, dockScope.resourceId, selectedTag],
  );
  const records = useScopeRecords(dockScope.scope, filter, {
    version: s.shelfKey + props.recordsVersion + s.listsVersion,
    conversationVersion: s.conversationVersion,
    enabled: true,
  });

  const showConversations = conversationsInFilter(props.filterMode, dockScope, selectedTag);
  const rows = useMemo<AllRow[]>(() => {
    const list: AllRow[] = [];
    if (showConversations) {
      for (const conv of props.conversations) {
        list.push({
          kind: "conversation",
          id: conv.sessionId,
          title: conv.title || t("conversation.current"),
          at: conv.updatedAt,
          detail: conv.excerpt,
          current: conv.sessionId === props.currentSessionId,
        });
      }
    }
    for (const item of records.items) {
      if (item.kind === "note" && !notesOn) continue;
      if (item.kind === "recording" && !s.voiceOn) continue;
      if (item.kind === "screenshot" && isNovelWork) continue;
      if (item.kind === "clip" && (!videoOn || isNonVideoWork)) continue;
      const range = item.kind === "clip" ? clipRangeText(item) : "";
      list.push({
        kind: item.kind,
        id: item.id,
        title: recordTitle(t, item),
        at: item.at,
        detail: [item.workTitle, item.resourceLabel, range].filter(Boolean).join(" · "),
        item,
      });
    }
    return list.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }, [showConversations, props.conversations, props.currentSessionId, records.items, notesOn, s.voiceOn, videoOn, isNovelWork, isNonVideoWork, t]);

  const batchActive = Boolean(props.batch?.active);
  const onVisibleChange = props.batch?.onVisibleChange;
  const selectableItems = useMemo<BatchRecordRef[]>(() => {
    const out: BatchRecordRef[] = [];
    for (const row of rows) {
      if (row.kind === "conversation") continue;
      out.push({
        kind: row.kind,
        id: row.id,
        title: row.title,
        tags: Array.isArray(row.item.tags) ? row.item.tags : [],
        record: creativeRecordFromScopeItem(t, row.item),
      });
    }
    return out;
  }, [rows, t]);

  useEffect(() => {
    if (!batchActive || !onVisibleChange || records.status !== "ready") return;
    onVisibleChange(selectableItems);
  }, [batchActive, onVisibleChange, records.status, selectableItems]);

  const loading = (records.status === "loading" && records.items.length === 0)
    || (showConversations && props.conversationsStatus === "loading" && props.conversations.length === 0);

  const cite = useCallback((row: Extract<AllRow, { item: ScopeRecordItemView }>) => {
    const refKind: SessionRefKind = row.kind;
    props.onCiteToChat({ kind: refKind, targetId: row.id, ...(row.item.workId ? { workId: row.item.workId } : {}) }, row.title);
  }, [props.onCiteToChat]);

  const activeShot = focusedShot && dockScope.resourceId === focusedShot.resourceId ? focusedShot : null;
  const shotChord = keyTable[activeShot?.kind === "comic" ? "comic.screenshot" : "video.screenshot"]?.[0];
  const shotLabel = activeShot
    ? (shotChord ? t("edge.screenshotKey", { label: activeShot.label, key: chordLabel(shotChord) }) : activeShot.label)
    : t("dock.screenshot.noReader");
  const recState = s.recorder.state;
  const recording = recState.phase !== "idle";
  const recordLabel = recording
    ? t("dock.voice.stopNow", { time: formatClock(recState.elapsedMs) })
    : t("record.startKey", { key: s.recorder.settings.toggleKey });

  return (
    <div className="dock-tab-pane" data-testid="dock-all-pane">
      <ul className="dock-scroll-list dock-all-list" data-testid="dock-all-list" aria-label={t("dock.tab.all")}>
        {loading ? (
          <li className="dock-empty detail-muted">{t("status.loading")}</li>
        ) : rows.length === 0 ? (
          <li className="dock-empty detail-muted" data-testid="dock-all-empty">
            {selectedTag
              ? t("dock.tags.filteredEmpty")
              : videoOn && !isNonVideoWork
                ? t("dock.all.emptyWithClips")
                : t("dock.all.empty")}
          </li>
        ) : rows.map((row) => {
          const cited = row.kind !== "conversation" && props.citedKeys.has(`${row.kind}:${row.id}`);
          const time = i18n.formatDate(row.at);
          const rowTags = row.kind !== "conversation" && Array.isArray(row.item.tags) ? row.item.tags : [];
          const rowKey = `${row.kind}:${row.id}`;
          const selectable = batchActive && row.kind !== "conversation";
          const selected = selectable && Boolean(props.batch?.selectedKeys.has(rowKey));
          const toggleSelection = () => {
            if (!selectable || !props.batch) return;
            props.batch.onToggle({
              kind: row.kind,
              id: row.id,
              title: row.title,
              tags: rowTags,
              record: creativeRecordFromScopeItem(t, row.item),
            });
          };
          const hasCreativeRow = !batchActive && row.kind !== "conversation" && Boolean(props.creativeInsert);
          return (
            <li key={rowKey} className={`dock-all-item${selected ? " is-selected" : ""}${batchActive && row.kind === "conversation" ? " is-unselectable" : ""}${hasCreativeRow ? " has-creative" : ""}`} data-kind={row.kind}>
              {selectable ? (
                <input
                  type="checkbox"
                  className="dock-batch-check"
                  data-testid={`dock-batch-check-${row.kind}-${row.id}`}
                  checked={selected}
                  aria-label={t("dock.batch.selectItem", { title: row.title })}
                  onChange={toggleSelection}
                />
              ) : null}
              <button
                type="button"
                className={`dock-all-row ${row.kind === "conversation" && row.current ? "is-current" : ""}`}
                data-testid={`dock-all-open-${row.kind}-${row.id}`}
                aria-current={row.kind === "conversation" && row.current ? "true" : undefined}
                title={row.detail ? `${row.title}\n${row.detail}` : row.title}
                onClick={() => {
                  if (selectable) { toggleSelection(); return; }
                  if (row.kind === "conversation") props.onOpenConversation(row.id, row.title);
                  else props.onOpenRecord(RECORD_DOCK_KIND[row.kind], row.id);
                }}
              >
                <span className="dock-all-icon"><RowIcon kind={row.kind} /></span>
                <span className="dock-all-main">
                  <span className="dock-all-title truncate">{row.title}</span>
                  <span className="dock-all-meta truncate">
                    {row.detail ? `${row.detail} · ${time}` : time}
                  </span>
                  {rowTags.length > 0 ? (
                    <span className="dock-all-tags" data-testid={`dock-all-tags-${row.id}`}>
                      {rowTags.slice(0, 4).map((tag) => (
                        <span key={tag} className="dock-all-tag">#{tag}</span>
                      ))}
                    </span>
                  ) : null}
                </span>
                <span className="sidebar-pill" data-testid="dock-all-pill">{rowKindLabel(t, row.kind)}</span>
              </button>
              {!batchActive && row.kind !== "conversation" ? (
                props.creativeInsert ? (
                  <span className="dock-all-creative-actions">
                    <CreativeInsertButton
                      t={t}
                      creative={props.creativeInsert}
                      record={creativeRecordFromScopeItem(t, row.item)}
                      testId={`dock-all-creative-${row.kind}-${row.id}`}
                      compact
                    />
                    <button
                      type="button"
                      className={`icon-button dock-card-icon dock-all-cite ${cited ? "is-cited" : ""}`}
                      data-testid={`dock-all-cite-${row.kind}-${row.id}`}
                      aria-pressed={cited}
                      aria-label={t("dock.citeToChat")}
                      title={cited ? t("dock.uncite") : t("dock.citeToChat")}
                      onClick={() => cite(row)}
                    >
                      {cited ? <Check size={13} aria-hidden="true" /> : <AtSign size={13} aria-hidden="true" />}
                    </button>
                  </span>
                ) : (
                  <>
                    {props.onAddToMindmap && row.kind !== "clip" ? (
                      <button
                        type="button"
                        className="icon-button dock-card-icon dock-all-cite"
                        data-testid={`dock-all-mindmap-${row.kind}-${row.id}`}
                        aria-label={t("mindmap.insert.action")}
                        title={t("mindmap.insert.action")}
                        onClick={() => props.onAddToMindmap!([{ kind: row.kind as MindmapInsertItem["kind"], id: row.id, title: row.title }])}
                      >
                        <Network size={13} aria-hidden="true" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={`icon-button dock-card-icon dock-all-cite ${cited ? "is-cited" : ""}`}
                      data-testid={`dock-all-cite-${row.kind}-${row.id}`}
                      aria-pressed={cited}
                      aria-label={t("dock.citeToChat")}
                      title={cited ? t("dock.uncite") : t("dock.citeToChat")}
                      onClick={() => cite(row)}
                    >
                      {cited ? <Check size={13} aria-hidden="true" /> : <AtSign size={13} aria-hidden="true" />}
                    </button>
                  </>
                )
              ) : !batchActive ? <span className="dock-all-cite-gap" aria-hidden="true" /> : null}
            </li>
          );
        })}
      </ul>

      {!batchActive && notesOn ? (
        <QuickNoteComposer
          dockScope={dockScope}
          quickCapture={props.quickCapture}
          dictation={false}
          onSaved={() => { void records.reload(); }}
          extraActions={(
            <>
              {s.voiceOn ? (
                <button
                  type="button"
                  className={`icon-button dock-bar-icon ${recording ? "is-recording" : ""}`}
                  data-testid="dock-all-record"
                  data-phase={recState.phase}
                  aria-pressed={recording}
                  aria-label={recordLabel}
                  title={recordLabel}
                  onClick={() => {
                    if (recState.phase === "idle") s.recorder.toggle();
                    else if (recState.phase === "recording") void s.recorder.stop("user");
                  }}
                >
                  {recording ? <Square size={14} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
                </button>
              ) : null}
              {!isNovelWork ? (
                <button
                  type="button"
                  className="icon-button dock-bar-icon"
                  data-testid="dock-all-screenshot"
                  aria-label={shotLabel}
                  title={shotLabel}
                  disabled={!activeShot || activeShot.disabled}
                  onClick={() => { if (activeShot) void activeShot.take(); }}
                >
                  <Camera size={16} aria-hidden="true" />
                </button>
              ) : null}
            </>
          )}
        />
      ) : null}
    </div>
  );
}
