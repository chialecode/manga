import { useEffect, useRef, useState, type RefObject } from "react";
import { Check, Plus } from "lucide-react";
import type { ScopeRecordsFilter } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import type { DockScope } from "../agent-surface.ts";
import { creativeRefKey } from "../lib/creative-tab-bridge.ts";
import type { CreativeInsertRecord, DockCreativeInsert } from "./dock-creative-insert.ts";
import type { DockRecordFilterMode } from "./use-scope-records.ts";

type T = Translator["t"];

/** A request to bring one card of a peer tab into sight (a row of the `全部` list or a toast action was clicked). */
export type DockCardFocus = { id: string; nonce: number };

/** A video moment or interval sent from a dock card (note, screenshot, or clip) to the `AddToRoughcut` dialog. */
export type DockRoughcutTarget = {
  resourceId: string;
  revisionId?: string | null;
  title: string;
  durationMs: number | null;
  currentMs: number;
  interval: { startMs: number; endMs: number } | null;
};

/** Whether the scope filter dropdown offers more than one distinct level in this dock scope. */
export function shouldShowScopeFilter(dockScope: DockScope): boolean {
  if (dockScope.scope.kind === "resource") return false;
  if (dockScope.scope.kind === "work") return Boolean(dockScope.resourceId);
  return Boolean(dockScope.workId || dockScope.resourceId);
}

/** The filter mode that can actually apply in this scope: `当前集` needs an open resource, `当前作品` a work. */
export function effectiveFilterMode(mode: DockRecordFilterMode, dockScope: DockScope): DockRecordFilterMode {
  if (dockScope.scope.kind === "resource") return "all";
  const canWork = Boolean(dockScope.workId);
  const canUnit = Boolean(dockScope.resourceId);
  if (dockScope.scope.kind === "work") {
    return mode === "unit" && canUnit ? "unit" : "all";
  }
  if (mode === "unit" && !canUnit) return canWork ? "work" : "all";
  if (mode === "work" && !canWork) return "all";
  return mode;
}

/**
 * Whether the scope's conversations fall inside the shared filter. A conversation belongs to its whole scope, never to one
 * episode, and a project's conversations to no single work: a file scope keeps them under every filter, a work scope under
 * `当前作品`, and anything narrower than the scope leaves them out.
 */
export function conversationsInFilter(mode: DockRecordFilterMode, dockScope: DockScope, selectedTag?: string | null): boolean {
  if (selectedTag) return false;
  const effective = effectiveFilterMode(mode, dockScope);
  if (effective === "all") return true;
  if (dockScope.scope.kind === "resource") return true;
  return dockScope.scope.kind === "work" && effective === "work";
}

/** The `scope.records` filter of one kind view (or of the mixed `全部` list) under the shared scope filter. */
export function recordsFilter(
  mode: DockRecordFilterMode,
  dockScope: DockScope,
  type: NonNullable<ScopeRecordsFilter["type"]>,
  extra: Partial<Pick<ScopeRecordsFilter, "q" | "state" | "tag">> = {},
): ScopeRecordsFilter {
  return {
    mode,
    ...(mode === "work" && dockScope.workId ? { workId: dockScope.workId } : {}),
    ...(mode === "unit" && dockScope.resourceId ? {
      resourceId: dockScope.resourceId,
      ...(dockScope.workId ? { workId: dockScope.workId } : {}),
    } : {}),
    type,
    ...(extra.q ? { q: extra.q } : {}),
    ...(extra.state ? { state: extra.state } : {}),
    ...(extra.tag ? { tag: extra.tag } : {}),
    limit: 100,
  };
}

/**
 * The scope filter shared across the dock's asset tabs.
 * Hidden on standalone files (`resource`) and Work Home (`work` without an active episode) where only one level exists;
 * on an episode reader (`work` with an active resource), offers `当前作品` (`all`) vs `当前集` (`unit`).
 */
export function ScopeFilterSelect(props: {
  t: T;
  dockScope: DockScope;
  mode: DockRecordFilterMode;
  onChange: (mode: DockRecordFilterMode) => void;
}) {
  const { t, dockScope } = props;
  if (!shouldShowScopeFilter(dockScope)) return null;
  const isWorkScope = dockScope.scope.kind === "work";
  const canWork = Boolean(dockScope.workId);
  const canUnit = Boolean(dockScope.resourceId);
  return (
    <select
      className="dock-state-select dock-scope-filter"
      data-testid="dock-filter-scope"
      aria-label={t("dock.filter.label")}
      title={t("dock.filter.label")}
      value={effectiveFilterMode(props.mode, dockScope)}
      onChange={(event) => props.onChange(event.target.value as DockRecordFilterMode)}
    >
      {isWorkScope ? (
        <>
          <option value="all">{t("dock.filter.work")}</option>
          <option value="unit">{t("dock.filter.unit")}</option>
        </>
      ) : (
        <>
          <option value="all">{t("dock.filter.all")}</option>
          {canWork ? <option value="work">{t("dock.filter.work")}</option> : null}
          {canUnit ? <option value="unit">{t("dock.filter.unit")}</option> : null}
        </>
      )}
    </select>
  );
}

const FLASH_MS = 1600;

/**
 * Brings the card a `全部` row (or the home, A-148) asked for into sight once its list has it, and marks it for a short moment
 * (`data-focused`), so the person sees which card the row stood for. Scrolls without animation. The request is used up
 * once it is shown (`onConsumed`): coming back to the kind later does not bring the old card back. The card is looked for
 * each time the list is read again (`items`), so a list of another scope with as many cards still brings it into sight.
 */
export function useCardFocus(
  listRef: RefObject<HTMLElement | null>,
  testIdPrefix: string,
  focus: DockCardFocus | null | undefined,
  items: readonly unknown[],
  onConsumed?: (nonce: number) => void,
): string | null {
  const [flashId, setFlashId] = useState<string | null>(null);
  const handled = useRef<number | null>(null);

  useEffect(() => {
    if (!focus || handled.current === focus.nonce) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-testid="${testIdPrefix}${focus.id}"]`);
    if (!node) return;
    handled.current = focus.nonce;
    node.scrollIntoView({ block: "nearest" });
    setFlashId(focus.id);
    onConsumed?.(focus.nonce);
  }, [focus, items, listRef, testIdPrefix, onConsumed]);

  useEffect(() => {
    if (!flashId) return;
    const timer = setTimeout(() => setFlashId(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flashId]);

  return flashId;
}

/** One-click contextual insert button rendered on dock cards and unified rows when a Whiteboard, Mind Map, or Draft tab is focused. */
export function CreativeInsertButton(props: {
  t: T;
  creative: DockCreativeInsert;
  record: CreativeInsertRecord;
  testId: string;
  compact?: boolean;
  disabled?: boolean;
}) {
  const { t, creative, record } = props;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const inserted = creative.mode !== "draft" && creative.presentKeys.has(creativeRefKey(record.kind, record.id));
  const label = creative.mode === "whiteboard"
    ? (inserted ? t("dock.creative.inWhiteboard") : t("dock.creative.addToWhiteboard"))
    : creative.mode === "mindmap"
      ? (inserted ? t("dock.creative.inMindmap") : t("dock.creative.addToMindmap"))
      : t("dock.creative.insertDraft");

  const run = async () => {
    if (busyRef.current || inserted || props.disabled) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await creative.insertOne(record);
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`dock-creative-action-btn${props.compact ? " is-compact" : ""}${inserted ? " is-inserted" : ""}`}
      data-testid={props.testId}
      data-creative-mode={creative.mode}
      data-inserted={inserted ? "true" : "false"}
      disabled={Boolean(props.disabled) || inserted || busy}
      title={label}
      onClick={() => { void run(); }}
    >
      {inserted ? <Check size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
      <span>{label}</span>
    </button>
  );
}
