import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileText, Layers, Network, Plus, Tag, X } from "lucide-react";
import type { Translator } from "@manga/i18n";
import type { MindmapInsertItem } from "../components/add-to-mindmap.tsx";
import { asArray, attempt } from "../lib/api.ts";
import { isImeEvent } from "../lib/ime.ts";
import { isNodeLike } from "../lib/popout.tsx";
import type { CreativeInsertRecord, DockCreativeInsert } from "./dock-creative-insert.ts";

type T = Translator["t"];

const TAG_CHAR_MAX = 64;

export type BatchRecordRef = {
  kind: "note" | "recording" | "screenshot" | "clip";
  id: string;
  title: string;
  tags: readonly string[];
  /** Optional rich record metadata carried for contextual creative insertion (e.g. Draft Markdown citations). */
  record?: CreativeInsertRecord;
};

export type DockBatchSelection = {
  active: boolean;
  selectedKeys: ReadonlySet<string>;
  onToggle: (item: BatchRecordRef) => void;
  onVisibleChange?: (items: readonly BatchRecordRef[]) => void;
};

type BatchTagResultItem = { kind: "note" | "recording" | "screenshot" | "clip"; id: string; tags: string[] };

function parseDraftTags(raw: string): string[] {
  return [...new Set(
    raw
      .split(/[,，]/u)
      .map((part) => part.trim().slice(0, TAG_CHAR_MAX))
      .filter(Boolean),
  )];
}

/**
 * Bottom batch action bar shown while the right dock is in multi-select mode (A-154, #194):
 * select-all/clear, batch add tag (recent MRU + IME-safe input), batch remove tag, and send to mind map node.
 */
export function DockBatchBar(props: {
  t: T;
  selected: readonly BatchRecordRef[];
  visibleItems: readonly BatchRecordRef[];
  onSelectAll: () => void;
  onClearSelection: () => void;
  onCancel: () => void;
  onTagged: (updatedItems: readonly BatchTagResultItem[]) => void;
  onAddToMindmap?: (items: readonly MindmapInsertItem[]) => void;
  creativeInsert?: DockCreativeInsert;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const { t, selected, visibleItems } = props;
  const [popover, setPopover] = useState<"add" | "remove" | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [composing, setComposing] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const loadRecent = useCallback(async () => {
    const res = await attempt<{ tags?: string[] }>("tags.recent", { limit: 24 });
    if (!mounted.current) return;
    setRecent(res.ok ? asArray<string>(res.value.tags) : []);
  }, []);

  useEffect(() => {
    if (!popover) return;
    if (popover === "add") {
      void loadRecent();
      inputRef.current?.focus();
    }
    const doc = rootRef.current?.ownerDocument ?? document;
    const onDown = (event: MouseEvent) => {
      if (rootRef.current && isNodeLike(event.target) && !rootRef.current.contains(event.target)) {
        setPopover(null);
        setDraft("");
      }
    };
    doc.addEventListener("mousedown", onDown);
    return () => { doc.removeEventListener("mousedown", onDown); };
  }, [popover, loadRecent]);

  useEffect(() => {
    if (selected.length === 0) setPopover(null);
  }, [selected.length]);

  const removableTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of selected) {
      for (const tag of item.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], "zh-Hans-CN"))
      .map(([tag, count]) => ({ tag, count }));
  }, [selected]);

  const mindmapSelected = useMemo<MindmapInsertItem[]>(
    () => selected
      .filter((item): item is BatchRecordRef & { kind: MindmapInsertItem["kind"] } => item.kind !== "clip")
      .map(({ kind, id, title }) => ({ kind, id, title })),
    [selected],
  );

  const allVisibleSelected = visibleItems.length > 0 && visibleItems.every((item) =>
    selected.some((picked) => picked.kind === item.kind && picked.id === item.id),
  );

  const runBatchTags = useCallback(async (mode: "add" | "remove", tags: string[]) => {
    if (busy || selected.length === 0 || tags.length === 0) return;
    setBusy(true);
    try {
      const payload = {
        items: selected.map((item) => ({ kind: item.kind, id: item.id })),
        ...(mode === "add" ? { add: tags } : { remove: tags }),
      };
      const res = await attempt<{ updated?: number; items?: BatchTagResultItem[] }>("records.batchTags", payload);
      if (!mounted.current) return;
      if (!res.ok) {
        props.onError(res.error.message);
        return;
      }
      props.onTagged(asArray<BatchTagResultItem>(res.value.items));
      const affected = typeof res.value.updated === "number" && res.value.updated > 0 ? res.value.updated : selected.length;
      const label = tags.join("、");
      props.onNotice(
        mode === "add"
          ? t("dock.batch.tagged", { count: affected, tag: label })
          : t("dock.batch.untagged", { count: affected, tag: label }),
      );
      setPopover(null);
      setDraft("");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [busy, selected, props, t]);

  const trimmedDraft = draft.trim().slice(0, TAG_CHAR_MAX);
  const filteredRecent = useMemo(() => {
    if (!trimmedDraft) return recent;
    const needle = trimmedDraft.toLowerCase();
    return recent.filter((tag) => tag.toLowerCase().includes(needle));
  }, [recent, trimmedDraft]);
  const showCreate = Boolean(trimmedDraft) && !recent.includes(trimmedDraft);

  const submitAddDraft = () => {
    const parsed = parseDraftTags(draft);
    if (parsed.length === 0) return;
    void runBatchTags("add", parsed);
  };

  const runBatchCreative = async () => {
    if (!props.creativeInsert || busy || selected.length === 0) return;
    setPopover(null);
    setBusy(true);
    try {
      const records: CreativeInsertRecord[] = selected.map((item) => item.record ?? {
        kind: item.kind,
        id: item.id,
        title: item.title,
      });
      const ok = await props.creativeInsert.insertMany(records);
      if (ok && mounted.current) props.onCancel();
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <div className="dock-bottom-bar dock-batch-bar" data-testid="dock-batch-bar" ref={rootRef}>
      <div className="dock-batch-head">
        <span className="dock-batch-count" data-testid="dock-batch-count">
          {t("dock.batch.selected", { count: selected.length })}
        </span>
        <span className="flex-1" />
        {visibleItems.length > 0 ? (
          <button
            type="button"
            className="link-button dock-batch-link"
            data-testid="dock-batch-select-all"
            disabled={busy}
            onClick={allVisibleSelected ? props.onClearSelection : props.onSelectAll}
          >
            {allVisibleSelected ? t("dock.batch.clearAll") : t("dock.batch.selectAll")}
          </button>
        ) : null}
        <button
          type="button"
          className="link-button dock-batch-link"
          data-testid="dock-batch-cancel"
          disabled={busy}
          onClick={props.onCancel}
        >
          {t("dock.batch.cancel")}
        </button>
      </div>

      <div className="dock-batch-actions">
        <div className="dock-batch-popover-anchor">
          <button
            type="button"
            className="secondary-button dock-batch-btn"
            data-testid="dock-batch-add-tag"
            aria-expanded={popover === "add"}
            aria-haspopup="dialog"
            disabled={busy || selected.length === 0}
            onClick={() => {
              setDraft("");
              setPopover((current) => (current === "add" ? null : "add"));
            }}
          >
            <Tag size={12} aria-hidden="true" />
            <span>{t("dock.batch.addTag")}</span>
          </button>
          {popover === "add" ? (
            <div
              className="dock-tag-popover is-above dock-batch-popover"
              role="dialog"
              aria-label={t("dock.batch.addTag")}
              data-testid="dock-batch-add-popover"
              onKeyDown={(event) => {
                if (event.key === "Escape" && !isImeEvent(event, composing)) {
                  event.preventDefault();
                  event.stopPropagation();
                  setPopover(null);
                  setDraft("");
                }
              }}
            >
              <input
                ref={inputRef}
                type="text"
                className="dock-tag-input"
                data-testid="dock-batch-add-input"
                aria-label={t("dock.batch.addTag")}
                placeholder={t("dock.tags.placeholder")}
                maxLength={TAG_CHAR_MAX}
                disabled={busy}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={() => setComposing(false)}
                onKeyDown={(event) => {
                  if (isImeEvent(event, composing)) return;
                  if (event.key === "Enter" || event.key === "," || event.key === "，") {
                    event.preventDefault();
                    event.stopPropagation();
                    submitAddDraft();
                  }
                }}
              />
              {showCreate ? (
                <button
                  type="button"
                  className="dock-tag-create-btn"
                  data-testid="dock-batch-add-create"
                  disabled={busy}
                  onClick={submitAddDraft}
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>{t("dock.tags.create", { tag: trimmedDraft })}</span>
                </button>
              ) : null}
              <div className="dock-tag-recent-section">
                <span className="dock-tag-recent-label">{t("dock.tags.recent")}</span>
                {filteredRecent.length > 0 ? (
                  <div className="dock-tag-recent-chips">
                    {filteredRecent.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className="dock-tag-pick-chip"
                        data-testid={`dock-batch-add-pick-${tag}`}
                        disabled={busy}
                        onClick={() => void runBatchTags("add", [tag])}
                      >
                        <span>{tag}</span>
                      </button>
                    ))}
                  </div>
                ) : !showCreate ? (
                  <p className="dock-tag-empty detail-muted">{t("dock.tags.empty")}</p>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        <div className="dock-batch-popover-anchor">
          <button
            type="button"
            className="secondary-button dock-batch-btn"
            data-testid="dock-batch-remove-tag"
            aria-expanded={popover === "remove"}
            aria-haspopup="dialog"
            disabled={busy || selected.length === 0 || removableTags.length === 0}
            onClick={() => setPopover((current) => (current === "remove" ? null : "remove"))}
          >
            <X size={12} aria-hidden="true" />
            <span>{t("dock.batch.removeTag")}</span>
          </button>
          {popover === "remove" ? (
            <div
              className="dock-tag-popover is-above dock-batch-popover"
              role="dialog"
              aria-label={t("dock.batch.removeLabel")}
              data-testid="dock-batch-remove-popover"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setPopover(null);
                }
              }}
            >
              <span className="dock-tag-recent-label">{t("dock.batch.removeLabel")}</span>
              <div className="dock-tag-recent-chips">
                {removableTags.map(({ tag, count }) => (
                  <button
                    key={tag}
                    type="button"
                    className="dock-tag-pick-chip"
                    data-testid={`dock-batch-remove-pick-${tag}`}
                    disabled={busy}
                    onClick={() => void runBatchTags("remove", [tag])}
                  >
                    <span>{tag}</span>
                    <span className="dock-tab-count">{count}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {props.creativeInsert ? (
          <button
            type="button"
            className="primary-button dock-batch-btn dock-batch-creative-btn"
            data-testid={
              props.creativeInsert.mode === "whiteboard"
                ? "dock-batch-whiteboard"
                : props.creativeInsert.mode === "mindmap"
                  ? "dock-batch-mindmap-direct"
                  : "dock-batch-draft"
            }
            disabled={busy || selected.length === 0}
            onClick={() => { void runBatchCreative(); }}
          >
            {props.creativeInsert.mode === "whiteboard" ? (
              <Layers size={12} aria-hidden="true" />
            ) : props.creativeInsert.mode === "mindmap" ? (
              <Network size={12} aria-hidden="true" />
            ) : (
              <FileText size={12} aria-hidden="true" />
            )}
            <span>
              {props.creativeInsert.mode === "whiteboard"
                ? t("dock.batch.addToWhiteboard")
                : props.creativeInsert.mode === "mindmap"
                  ? t("dock.batch.addToMindmapDirect")
                  : t("dock.batch.addToDraft")}
            </span>
          </button>
        ) : props.onAddToMindmap ? (
          <button
            type="button"
            className="secondary-button dock-batch-btn"
            data-testid="dock-batch-mindmap"
            disabled={busy || mindmapSelected.length === 0}
            onClick={() => {
              setPopover(null);
              props.onAddToMindmap!(mindmapSelected);
            }}
          >
            <Network size={12} aria-hidden="true" />
            <span>{t("dock.batch.addToMindmap")}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
