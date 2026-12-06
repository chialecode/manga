import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, Tag, X } from "lucide-react";
import { NOTE_TAG_MAX } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import { asArray, attempt } from "../lib/api.ts";
import { isImeEvent } from "../lib/ime.ts";

type T = Translator["t"];

const TAG_CHAR_MAX = 64;

function normalizeDraftTags(raw: string): string[] {
  return raw
    .split(/[,，]/u)
    .map((part) => part.trim().slice(0, TAG_CHAR_MAX))
    .filter(Boolean);
}

/**
 * Compact inline tag strip + one-click recent-tag picker popover (A-154).
 * Works across notes, screenshots, recordings, quick-note composers, and detached popout windows.
 */
export function TagStrip(props: {
  t: T;
  tags?: readonly string[];
  onChange: (nextTags: string[]) => Promise<boolean> | boolean | void;
  onSelectTag?: (tag: string) => void;
  onOpenChange?: (open: boolean) => void;
  testIdPrefix: string;
  placement?: "below" | "above";
  disabled?: boolean;
}) {
  const { t, testIdPrefix, disabled, onOpenChange } = props;
  const tags = useMemo(() => (Array.isArray(props.tags) ? props.tags : []), [props.tags]);
  const [open, setOpen] = useState(false);
  const setPopoverOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setOpen((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      if (value !== prev) onOpenChange?.(value);
      return value;
    });
  }, [onOpenChange]);
  const [recent, setRecent] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [composing, setComposing] = useState(false);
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
    if (!open) return;
    void loadRecent();
    inputRef.current?.focus();
    // Use the element's ownerDocument so outside-click works both in the main window and inside PopoutWindow portals.
    const doc = rootRef.current?.ownerDocument ?? document;
    const onDown = (event: MouseEvent) => {
      if (rootRef.current && event.target instanceof Node && !rootRef.current.contains(event.target)) {
        setPopoverOpen(false);
        setDraft("");
      }
    };
    doc.addEventListener("mousedown", onDown);
    return () => { doc.removeEventListener("mousedown", onDown); };
  }, [open, loadRecent, setPopoverOpen]);

  const commit = useCallback(async (nextTags: string[]) => {
    if (busy || disabled) return;
    const deduped = [...new Set(nextTags.map((tag) => tag.trim().slice(0, TAG_CHAR_MAX)).filter(Boolean))].slice(0, NOTE_TAG_MAX);
    setBusy(true);
    try {
      const ok = await props.onChange(deduped);
      if (mounted.current && ok !== false && open) {
        void loadRecent();
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [busy, disabled, props.onChange, open, loadRecent]);

  const toggleTag = useCallback((tag: string) => {
    const exists = tags.includes(tag);
    const next = exists ? tags.filter((item) => item !== tag) : [...tags, tag];
    void commit(next);
  }, [tags, commit]);

  const submitDraft = useCallback(() => {
    const parsed = normalizeDraftTags(draft);
    if (parsed.length === 0) return;
    const next = [...tags, ...parsed.filter((item) => !tags.includes(item))];
    setDraft("");
    void commit(next);
  }, [draft, tags, commit]);

  const trimmedDraft = draft.trim().slice(0, TAG_CHAR_MAX);
  const filteredRecent = useMemo(() => {
    if (!trimmedDraft) return recent;
    const needle = trimmedDraft.toLowerCase();
    return recent.filter((tag) => tag.toLowerCase().includes(needle));
  }, [recent, trimmedDraft]);
  const showCreate = Boolean(trimmedDraft) && !recent.includes(trimmedDraft) && !tags.includes(trimmedDraft);
  const atMax = tags.length >= NOTE_TAG_MAX;

  return (
    <div className="dock-tag-strip" data-testid={`${testIdPrefix}-strip`} ref={rootRef}>
      {tags.map((tag) => (
        <span key={tag} className="dock-tag-pill" data-testid={`${testIdPrefix}-pill-${tag}`}>
          {props.onSelectTag ? (
            <button
              type="button"
              className="dock-tag-pill-label"
              onClick={() => props.onSelectTag!(tag)}
            >
              <Tag size={10} aria-hidden="true" />
              <span>{tag}</span>
            </button>
          ) : (
            <span className="dock-tag-pill-label">
              <Tag size={10} aria-hidden="true" />
              <span>{tag}</span>
            </span>
          )}
          <button
            type="button"
            className="dock-tag-pill-remove"
            data-testid={`${testIdPrefix}-remove-${tag}`}
            aria-label={t("notes.tagRemove", { tag })}
            disabled={busy || disabled}
            onClick={() => void commit(tags.filter((item) => item !== tag))}
          >
            <X size={10} aria-hidden="true" />
          </button>
        </span>
      ))}
      <div className="dock-tag-add-wrap">
        <button
          type="button"
          className="dock-tag-add-btn"
          data-testid={`${testIdPrefix}-add`}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={t("notes.tagAdd")}
          disabled={disabled}
          onClick={() => {
            setPopoverOpen((prev) => {
              if (prev) setDraft("");
              return !prev;
            });
          }}
        >
          <Plus size={11} aria-hidden="true" />
          <span>{t("dock.tags.add")}</span>
        </button>
        {open ? (
          <div
            className={`dock-tag-popover ${props.placement === "above" ? "is-above" : ""}`}
            role="dialog"
            aria-label={t("notes.tagAdd")}
            data-testid={`${testIdPrefix}-popover`}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !isImeEvent(event, composing)) {
                event.preventDefault();
                event.stopPropagation();
                setPopoverOpen(false);
                setDraft("");
              }
            }}
          >
            <input
              ref={inputRef}
              type="text"
              className="dock-tag-input"
              data-testid={`${testIdPrefix}-input`}
              aria-label={t("notes.tagAdd")}
              placeholder={t("dock.tags.placeholder")}
              maxLength={TAG_CHAR_MAX}
              disabled={busy || disabled || atMax}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onKeyDown={(event) => {
                if (isImeEvent(event, composing)) return;
                if (event.key === "Enter" || event.key === "," || event.key === "，") {
                  event.preventDefault();
                  event.stopPropagation();
                  submitDraft();
                }
              }}
            />
            {showCreate && !atMax ? (
              <button
                type="button"
                className="dock-tag-create-btn"
                data-testid={`${testIdPrefix}-create`}
                disabled={busy || disabled}
                onClick={submitDraft}
              >
                <Plus size={12} aria-hidden="true" />
                <span>{t("dock.tags.create", { tag: trimmedDraft })}</span>
              </button>
            ) : null}
            <div className="dock-tag-recent-section">
              <span className="dock-tag-recent-label">{t("dock.tags.recent")}</span>
              {filteredRecent.length > 0 ? (
                <div className="dock-tag-recent-chips">
                  {filteredRecent.map((tag) => {
                    const active = tags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={`dock-tag-pick-chip ${active ? "is-active" : ""}`}
                        data-testid={`${testIdPrefix}-pick-${tag}`}
                        aria-pressed={active}
                        disabled={busy || disabled || (!active && atMax)}
                        onClick={() => toggleTag(tag)}
                      >
                        {active ? <Check size={10} aria-hidden="true" /> : null}
                        <span>{tag}</span>
                      </button>
                    );
                  })}
                </div>
              ) : !showCreate ? (
                <p className="dock-tag-empty detail-muted">{t("dock.tags.empty")}</p>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
