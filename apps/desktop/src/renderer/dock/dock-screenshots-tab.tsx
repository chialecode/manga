import { useEffect, useMemo, useRef, useState } from "react";
import { AtSign, Camera, Check, FileText, FolderOpen, LayoutGrid, Layers, List, Network, Scissors, Trash2 } from "lucide-react";
import type { SessionRefInput } from "@manga/contracts";
import { chordLabel } from "@manga/contracts/keys";
import type { DockScope } from "../agent-surface.ts";
import type { MindmapInsertItem } from "../components/add-to-mindmap.tsx";
import { ScreenshotTargetDialog, type ShotRef } from "../components/screenshot-targets.tsx";
import type { QuickCaptureHandle } from "../hooks/use-quick-capture.ts";
import { attempt } from "../lib/api.ts";
import { useFocusedScreenshot } from "../lib/capture-bridge.ts";
import { useKeyTable } from "../lib/key-table.tsx";
import { formatClock } from "../readers/video-model.ts";
import { useServices } from "../workspace/services.tsx";
import type { BatchRecordRef, DockBatchSelection } from "./dock-batch-bar.tsx";
import { creativeRecordFromScopeItem, type DockCreativeInsert } from "./dock-creative-insert.ts";
import { CreativeInsertButton, recordsFilter, useCardFocus, type DockCardFocus, type DockRoughcutTarget } from "./dock-shared.tsx";
import { TagStrip } from "./tag-picker.tsx";
import { useScopeRecords, type DockRecordFilterMode, type ScopeRecordItemView } from "./use-scope-records.ts";

/** Bounded LRU thumbnail URL cache for screenshots so re-renders never flicker and expired handles self-heal. */
const MAX_THUMB_CACHE = 120;
const thumbCache = new Map<string, string>();

function setThumbCache(id: string, url: string) {
  if (thumbCache.has(id)) thumbCache.delete(id);
  thumbCache.set(id, url);
  while (thumbCache.size > MAX_THUMB_CACHE) {
    const oldest = thumbCache.keys().next().value;
    if (oldest !== undefined) thumbCache.delete(oldest);
    else break;
  }
}

function ScreenshotThumb(props: { screenshotId: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(() => thumbCache.get(props.screenshotId) ?? null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    setRetryCount(0);
  }, [props.screenshotId]);

  useEffect(() => {
    const cached = thumbCache.get(props.screenshotId);
    if (cached) { setUrl(cached); return; }
    let live = true;
    void attempt<{ url: string }>("screenshot.image", { screenshotId: props.screenshotId }).then((res) => {
      if (!live) return;
      if (!res.ok || !res.value.url) { setUrl(null); return; }
      setThumbCache(props.screenshotId, res.value.url);
      setUrl(res.value.url);
    });
    return () => { live = false; };
  }, [props.screenshotId, retryCount]);

  if (!url) {
    return (
      <div className="dock-shot-placeholder" aria-hidden="true">
        <Camera size={18} />
      </div>
    );
  }
  return (
    <img
      className="dock-shot-img"
      src={url}
      alt={props.alt}
      loading="lazy"
      onError={() => {
        thumbCache.delete(props.screenshotId);
        if (retryCount === 0) {
          setUrl(null);
          setRetryCount(1);
        } else {
          setUrl(null);
        }
      }}
    />
  );
}

/**
 * The `截图` kind of the dock's `全部` tab (scope filter shared by the tab, passed in as `filterMode`): grid/list view toggle,
 * thumbnail cards with jump / insert into note / add to whiteboard / open folder / delete / `引用到对话`,
 * and a dedicated bottom one-click screenshot bar (`S` shortcut).
 */
export function DockScreenshotsTab(props: {
  dockScope: DockScope;
  quickCapture: QuickCaptureHandle;
  citedKeys: ReadonlySet<string>;
  onCiteToChat: (input: SessionRefInput, label: string) => void;
  recordsVersion: number;
  filterMode: DockRecordFilterMode;
  selectedTag?: string | null;
  onSelectTag?: (tag: string) => void;
  focus?: DockCardFocus | null;
  onFocusConsumed?: (nonce: number) => void;
  batch?: DockBatchSelection;
  onAddToMindmap?: (items: readonly MindmapInsertItem[]) => void;
  onAddToRoughcut?: (target: DockRoughcutTarget) => void;
  creativeInsert?: DockCreativeInsert;
}) {
  const s = useServices();
  const { t, i18n } = s;
  const { dockScope, quickCapture } = props;
  const listRef = useRef<HTMLDivElement>(null);
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [targetDialog, setTargetDialog] = useState<{ shot: ShotRef; target: "note" | "board" } | null>(null);
  const focusedShot = useFocusedScreenshot();
  const keyTable = useKeyTable();

  const filter = useMemo(
    () => recordsFilter(props.filterMode, dockScope, "screenshot", { tag: props.selectedTag ?? undefined }),
    [props.filterMode, dockScope.workId, dockScope.resourceId, props.selectedTag],
  );

  const { items, status, reload } = useScopeRecords(dockScope.scope, filter, {
    version: s.shelfKey + props.recordsVersion + s.listsVersion,
    conversationVersion: s.conversationVersion,
  });
  const flashId = useCardFocus(listRef, "dock-screenshot-card-", props.focus, items, props.onFocusConsumed);
  const batchActive = Boolean(props.batch?.active);
  const onVisibleChange = props.batch?.onVisibleChange;
  const selectableItems = useMemo<BatchRecordRef[]>(() => items.map((item) => ({
    kind: "screenshot",
    id: item.id,
    title: item.title || t("dock.tab.screenshot"),
    tags: Array.isArray(item.tags) ? item.tags : [],
    record: creativeRecordFromScopeItem(t, item),
  })), [items, t]);
  useEffect(() => {
    if (!batchActive || !onVisibleChange || status !== "ready") return;
    onVisibleChange(selectableItems);
  }, [batchActive, onVisibleChange, status, selectableItems]);

  const activeShot = focusedShot && dockScope.resourceId === focusedShot.resourceId ? focusedShot : null;
  const shotKey = activeShot
    ? (keyTable[activeShot.kind === "comic" ? "comic.screenshot" : "video.screenshot"]?.[0]
      ? chordLabel(keyTable[activeShot.kind === "comic" ? "comic.screenshot" : "video.screenshot"]![0]!)
      : undefined)
    : (keyTable["video.screenshot"]?.[0] ? chordLabel(keyTable["video.screenshot"]![0]!) : undefined);

  const badgeOf = (item: ScopeRecordItemView): string | null => {
    if (typeof item.positionMs === "number") return formatClock(item.positionMs);
    if (item.pageLabel) return item.pageLabel;
    return null;
  };

  return (
    <div className="dock-tab-pane" data-testid="dock-screenshots-pane">
      <div className="dock-toolbar" data-testid="dock-screenshots-filters">
        <div className="dock-view-toggle" role="group" aria-label={t("dock.screenshot.viewMode")}>
          <button
            type="button"
            className={`icon-button dock-view-btn ${viewMode === "grid" ? "is-active" : ""}`}
            data-testid="dock-screenshots-view-grid"
            aria-pressed={viewMode === "grid"}
            aria-label={t("dock.screenshot.viewGrid")}
            title={t("dock.screenshot.viewGrid")}
            onClick={() => setViewMode("grid")}
          >
            <LayoutGrid size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`icon-button dock-view-btn ${viewMode === "list" ? "is-active" : ""}`}
            data-testid="dock-screenshots-view-list"
            aria-pressed={viewMode === "list"}
            aria-label={t("dock.screenshot.viewList")}
            title={t("dock.screenshot.viewList")}
            onClick={() => setViewMode("list")}
          >
            <List size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className={`dock-scroll-list dock-shots-container is-${viewMode}`} data-testid="dock-screenshots-list" data-view={viewMode} ref={listRef}>
        {status === "loading" && items.length === 0 ? (
          <p className="dock-empty detail-muted">{t("status.loading")}</p>
        ) : items.length === 0 ? (
          <p className="dock-empty detail-muted" data-testid="dock-screenshots-empty">
            {props.selectedTag ? t("dock.tags.filteredEmpty") : t("dock.screenshot.empty")}
          </p>
        ) : (
          items.map((item) => {
            const cited = props.citedKeys.has(`screenshot:${item.id}`);
            const badge = badgeOf(item);
            const origin = [item.workTitle, item.resourceLabel].filter(Boolean).join(" · ");
            const selected = batchActive && Boolean(props.batch?.selectedKeys.has(`screenshot:${item.id}`));
            const toggleSelect = () => props.batch?.onToggle({
              kind: "screenshot",
              id: item.id,
              title: item.title || t("dock.tab.screenshot"),
              tags: Array.isArray(item.tags) ? item.tags : [],
              record: creativeRecordFromScopeItem(t, item),
            });
            return (
              <article key={item.id} className={`dock-card dock-shot-card${selected ? " is-selected" : ""}`} data-testid={`dock-screenshot-card-${item.id}`} data-focused={flashId === item.id ? "true" : undefined}>
                <button
                  type="button"
                  className="dock-shot-thumb-btn"
                  data-testid={`dock-screenshot-jump-${item.id}`}
                  title={t("chat.source.jump")}
                  onClick={() => {
                    if (batchActive) { toggleSelect(); return; }
                    void s.open.screenshot(item.id);
                  }}
                >
                  <ScreenshotThumb screenshotId={item.id} alt={item.title || t("screenshot.thumb")} />
                  {badge ? <span className="dock-shot-badge">{badge}</span> : null}
                </button>
                <div className="dock-shot-info">
                  <div className="dock-card-head">
                    {batchActive ? (
                      <input
                        type="checkbox"
                        className="dock-batch-check"
                        data-testid={`dock-batch-check-screenshot-${item.id}`}
                        checked={selected}
                        aria-label={t("dock.batch.selectItem", { title: item.title || t("dock.tab.screenshot") })}
                        onChange={toggleSelect}
                      />
                    ) : null}
                    <strong className="dock-card-title truncate" title={item.title}>{item.title}</strong>
                    <time className="dock-card-time" dateTime={item.at}>{i18n.formatDate(item.at)}</time>
                  </div>
                  {origin ? <span className="dock-card-origin truncate" title={origin}>{origin}</span> : null}
                  {item.subtitleText ? <p className="dock-shot-subtitle" title={item.subtitleText}>{item.subtitleText}</p> : null}
                  <TagStrip
                    t={t}
                    tags={item.tags}
                    testIdPrefix={`dock-screenshot-tag-${item.id}`}
                    onSelectTag={props.onSelectTag}
                    onChange={async (next) => {
                      const ok = await quickCapture.tagScreenshot(item.id, next);
                      if (ok) void reload();
                      return ok;
                    }}
                  />
                  {confirmDeleteId === item.id ? (
                    <div className="dock-shot-confirm" role="alertdialog" aria-label={t("dock.screenshot.deleteAsk")}>
                      <span>{t("dock.screenshot.deleteAsk")}</span>
                      <button
                        type="button"
                        className="danger-button dock-mini-btn"
                        data-testid={`dock-screenshot-delete-confirm-${item.id}`}
                        onClick={() => {
                          setConfirmDeleteId(null);
                          void quickCapture.deleteScreenshot(item.id).then((ok) => {
                            if (ok) {
                              thumbCache.delete(item.id);
                              void reload();
                            }
                          });
                        }}
                      >
                        {t("dock.screenshot.deleteConfirm")}
                      </button>
                      <button type="button" className="secondary-button dock-mini-btn" onClick={() => setConfirmDeleteId(null)}>{t("chat.cancel")}</button>
                    </div>
                  ) : (
                    <div className="dock-card-actions">
                      {props.creativeInsert ? (
                        <CreativeInsertButton
                          t={t}
                          creative={props.creativeInsert}
                          record={creativeRecordFromScopeItem(t, item)}
                          testId={`dock-screenshot-creative-${item.id}`}
                        />
                      ) : null}
                      <button
                        type="button"
                        className={`dock-card-btn ${cited ? "is-cited" : ""}`}
                        title={cited ? t("dock.uncite") : undefined}
                        data-testid={`dock-screenshot-cite-${item.id}`}
                        onClick={() => props.onCiteToChat(
                          { kind: "screenshot", targetId: item.id, ...(item.workId ? { workId: item.workId } : {}) },
                          item.title,
                        )}
                      >
                        {cited ? <Check size={12} aria-hidden="true" /> : <AtSign size={12} aria-hidden="true" />}
                        <span>{cited ? t("dock.cited") : t("dock.citeToChat")}</span>
                      </button>
                      <span className="flex-1" />
                      <button
                        type="button"
                        className="icon-button dock-card-icon"
                        data-testid={`dock-screenshot-note-${item.id}`}
                        aria-label={t("screenshot.insertNote")}
                        title={t("screenshot.insertNote")}
                        onClick={() => setTargetDialog({ shot: { id: item.id, title: item.title }, target: "note" })}
                      >
                        <FileText size={13} aria-hidden="true" />
                      </button>
                      {props.creativeInsert?.mode !== "whiteboard" ? (
                        <button
                          type="button"
                          className="icon-button dock-card-icon"
                          data-testid={`dock-screenshot-board-${item.id}`}
                          aria-label={t("screenshot.addBoard")}
                          title={t("screenshot.addBoard")}
                          onClick={() => setTargetDialog({ shot: { id: item.id, title: item.title }, target: "board" })}
                        >
                          <Layers size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                      {props.onAddToRoughcut && item.resourceId && item.mediaKind === "video" && typeof item.positionMs === "number" ? (
                        <button
                          type="button"
                          className="icon-button dock-card-icon"
                          data-testid={`dock-screenshot-roughcut-${item.id}`}
                          aria-label={t("roughcut.add")}
                          title={t("roughcut.add")}
                          onClick={() => {
                            const posMs = Math.max(0, Math.round(item.positionMs!));
                            props.onAddToRoughcut!({
                              resourceId: item.resourceId!,
                              revisionId: item.resourceRevisionId ?? null,
                              title: item.title || item.resourceLabel || t("dock.tab.screenshot"),
                              durationMs: null,
                              currentMs: posMs,
                              interval: { startMs: Math.max(0, posMs - 3000), endMs: posMs + 7000 },
                            });
                          }}
                        >
                          <Scissors size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                      {props.onAddToMindmap ? (
                        <button
                          type="button"
                          className="icon-button dock-card-icon"
                          data-testid={`dock-screenshot-mindmap-${item.id}`}
                          aria-label={t("mindmap.insert.action")}
                          title={t("mindmap.insert.action")}
                          onClick={() => props.onAddToMindmap!([{ kind: "screenshot", id: item.id, title: item.title || t("dock.tab.screenshot") }])}
                        >
                          <Network size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="icon-button dock-card-icon"
                        data-testid={`dock-screenshot-folder-${item.id}`}
                        aria-label={t("screenshot.openFolder")}
                        title={t("screenshot.openFolder")}
                        onClick={() => {
                          void window.manga?.reveal?.(`screenshot:${item.id}`).then((result) => {
                            if (result?.status === "error") s.setError(result.error?.message);
                          });
                        }}
                      >
                        <FolderOpen size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-button dock-card-icon dock-danger-icon"
                        data-testid={`dock-screenshot-delete-${item.id}`}
                        aria-label={t("dock.screenshot.delete")}
                        title={t("dock.screenshot.delete")}
                        onClick={() => setConfirmDeleteId(item.id)}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })
        )}
      </div>

      {!batchActive ? (
        <div className="dock-bottom-bar dock-screenshot-bar" data-testid="dock-screenshot-bar">
          <button
            type="button"
            className="primary-button dock-screenshot-take-btn"
            data-testid="dock-screenshot-take"
            disabled={!activeShot || activeShot.disabled}
            onClick={() => { if (activeShot) void activeShot.take(); }}
          >
            <Camera size={15} aria-hidden="true" />
            <span>
              {activeShot
                ? (shotKey ? t("edge.screenshotKey", { label: activeShot.label, key: shotKey }) : activeShot.label)
                : (shotKey ? t("dock.screenshot.takeKey", { key: shotKey }) : t("dock.screenshot.take"))}
            </span>
          </button>
          <p className="dock-screenshot-hint detail-muted">
            {activeShot
              ? (activeShot.kind === "video" ? t("dock.screenshot.subtitleHint") : t("dock.screenshot.comicHint"))
              : t("dock.screenshot.noReader")}
          </p>
        </div>
      ) : null}

      {targetDialog ? (
        <ScreenshotTargetDialog
          t={t}
          shot={targetDialog.shot}
          target={targetDialog.target}
          contextId={dockScope.contextId}
          onClose={() => setTargetDialog(null)}
          onError={(message) => { setTargetDialog(null); s.setError(message); }}
          onDone={(message) => { setTargetDialog(null); s.setNotice(message); }}
        />
      ) : null}
    </div>
  );
}
