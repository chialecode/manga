import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { BookOpen, Camera, FileText, Film, FolderKanban, Layers, MessageSquare, Mic, Scissors, StickyNote } from "lucide-react";
import type { ConversationScope, SessionRefInput, SessionRefKind } from "@manga/contracts";
import type { MessageKey, Translator } from "@manga/i18n";
import { asArray, attempt } from "../lib/api.ts";
import { isImeEvent } from "../lib/ime.ts";
import { isElementLike, isNodeLike, windowOf } from "../lib/popout.tsx";

type T = Translator["t"];

export type MentionCandidateView = {
  kind: SessionRefKind;
  targetId: string;
  label: string;
  detail: string;
  inScope: boolean;
  workId: string | null;
  unitKind: "ordinal" | "sole" | null;
  ordinalType: string | null;
  ordinalNumber: number | null;
  ordinalLabel: string | null;
};

export function candidateToRefInput(candidate: MentionCandidateView): SessionRefInput {
  return {
    kind: candidate.kind,
    targetId: candidate.targetId,
    ...(candidate.workId ? { workId: candidate.workId } : {}),
    ...(candidate.unitKind ? { unitKind: candidate.unitKind } : {}),
    ...(candidate.ordinalType ? { ordinalType: candidate.ordinalType } : {}),
    ...(candidate.ordinalNumber !== null ? { ordinalNumber: candidate.ordinalNumber } : {}),
    ...(candidate.ordinalLabel ? { ordinalLabel: candidate.ordinalLabel } : {}),
  };
}

export function RefKindIcon(props: { kind: SessionRefKind; size?: number }) {
  const size = props.size ?? 13;
  switch (props.kind) {
    case "work": return <BookOpen size={size} aria-hidden="true" />;
    case "unit":
    case "resource": return <Film size={size} aria-hidden="true" />;
    case "note": return <StickyNote size={size} aria-hidden="true" />;
    case "recording": return <Mic size={size} aria-hidden="true" />;
    case "screenshot": return <Camera size={size} aria-hidden="true" />;
    case "clip": return <Scissors size={size} aria-hidden="true" />;
    case "conversation": return <MessageSquare size={size} aria-hidden="true" />;
    case "whiteboard":
    case "mindmap": return <Layers size={size} aria-hidden="true" />;
    case "draft":
    case "roughcut":
    case "excerpt": return <FolderKanban size={size} aria-hidden="true" />;
    default: return <FileText size={size} aria-hidden="true" />;
  }
}

export function refKindLabel(t: T, kind: SessionRefKind): string {
  return t(`dock.refKind.${kind}` as MessageKey);
}

/**
 * Fetches `@` mentionable assets for a conversation scope and query (`scope.mentionCandidates`).
 */
export function useMentionCandidates(scope: ConversationScope, query: string, open: boolean) {
  const [items, setItems] = useState<MentionCandidateView[]>([]);
  const [loading, setLoading] = useState(false);
  const req = useRef(0);
  const scopeSig = scope.kind === "global" ? "global" : `${scope.kind}:${scope.id}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  useEffect(() => {
    if (!open) return;
    const mine = ++req.current;
    setLoading(true);
    void attempt<{ items?: MentionCandidateView[] }>("scope.mentionCandidates", {
      scope: scopeRef.current,
      ...(query.trim() ? { q: query.trim() } : {}),
      limit: 30,
    }).then((res) => {
      if (mine !== req.current) return;
      setLoading(false);
      if (res.ok) setItems(asArray<MentionCandidateView>(res.value.items));
      else setItems([]);
    });
  }, [open, scopeSig, query]);

  return { items, loading };
}

/**
 * Floating `@` mention picker anchored cleanly above the composer box.
 * Supports two modes:
 * - `mode="inline"` (triggered by typing `@` in composer textarea): keyboard navigation is driven by composer textarea.
 * - `mode="popover"` (triggered by clicking the `@` toolbar button): includes its own IME-guarded search box and keyboard navigation.
 */
export function MentionPicker(props: {
  t: T;
  open: boolean;
  mode: "inline" | "popover";
  query: string;
  onQueryChange?: (q: string) => void;
  items: readonly MentionCandidateView[];
  loading: boolean;
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  onSelect: (candidate: MentionCandidateView) => void;
  onClose: () => void;
}) {
  const { t, open, items, activeIndex } = props;
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [composing, setComposing] = useState(false);

  useEffect(() => {
    if (!open || props.mode !== "popover") return;
    searchRef.current?.focus();
  }, [open, props.mode]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = isNodeLike(event.target) ? event.target : null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      if (isElementLike(target) && target.closest('[data-testid="chat-mention-trigger"], [data-testid="agent-composer"]')) return;
      props.onClose();
    };
    // In the window the picker is shown in: the app window, or 对话's own (A-149).
    const view = windowOf(rootRef.current);
    view.addEventListener("mousedown", onDown);
    return () => view.removeEventListener("mousedown", onDown);
  }, [open, props.onClose]);

  if (!open) return null;

  const safeIndex = items.length > 0 ? Math.max(0, Math.min(activeIndex, items.length - 1)) : -1;

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeEvent(event, composing)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
      return;
    }
    if (event.key === "ArrowDown" && items.length > 0) {
      event.preventDefault();
      props.onActiveIndexChange((safeIndex + 1) % items.length);
      return;
    }
    if (event.key === "ArrowUp" && items.length > 0) {
      event.preventDefault();
      props.onActiveIndexChange((safeIndex - 1 + items.length) % items.length);
      return;
    }
    if (event.key === "Enter" && safeIndex >= 0 && items[safeIndex]) {
      event.preventDefault();
      props.onSelect(items[safeIndex]!);
    }
  };

  return (
    <div
      ref={rootRef}
      className="dock-mention-picker"
      data-testid="mention-picker"
      data-mode={props.mode}
      role="dialog"
      aria-label={t("dock.mention.title")}
    >
      {props.mode === "popover" ? (
        <div className="dock-mention-search-wrap">
          <input
            ref={searchRef}
            type="search"
            className="dock-mention-search"
            data-testid="mention-picker-search"
            value={props.query}
            placeholder={t("dock.mention.searchPlaceholder")}
            aria-label={t("dock.mention.searchPlaceholder")}
            aria-controls={listId}
            aria-activedescendant={safeIndex >= 0 ? `${listId}-opt-${safeIndex}` : undefined}
            onChange={(event) => props.onQueryChange?.(event.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={onSearchKeyDown}
          />
        </div>
      ) : (
        <div className="dock-mention-head">
          <span>{t("dock.mention.title")}</span>
          {props.query ? <span className="dock-mention-query">@{props.query}</span> : null}
        </div>
      )}
      <div id={listId} className="dock-mention-list" role="listbox" aria-label={t("dock.mention.list")}>
        {props.loading && items.length === 0 ? (
          <p className="dock-mention-empty detail-muted">{t("status.loading")}</p>
        ) : items.length === 0 ? (
          <p className="dock-mention-empty detail-muted" data-testid="mention-picker-empty">{t("dock.mention.empty")}</p>
        ) : (
          items.map((item, idx) => {
            const selected = idx === safeIndex;
            return (
              <button
                key={`${item.kind}:${item.targetId}`}
                id={`${listId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={selected}
                className={`dock-mention-item ${selected ? "is-selected" : ""}`}
                data-testid={`mention-option-${item.kind}-${item.targetId}`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => props.onActiveIndexChange(idx)}
                onClick={() => props.onSelect(item)}
              >
                <span className="dock-mention-icon"><RefKindIcon kind={item.kind} size={13} /></span>
                <span className="dock-mention-body">
                  <span className="dock-mention-label">{item.label}</span>
                  <span className="dock-mention-meta">
                    <span className="dock-mention-kind">{refKindLabel(t, item.kind)}</span>
                    {item.detail ? <span className="dock-mention-detail">{item.detail}</span> : null}
                    {!item.inScope ? <span className="dock-mention-cross">{t("dock.mention.crossScope")}</span> : null}
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
