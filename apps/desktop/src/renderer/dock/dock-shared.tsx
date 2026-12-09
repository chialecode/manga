import { useEffect, useRef, useState, type RefObject } from "react";
import type { ScopeRecordsFilter } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import type { DockScope } from "../agent-surface.ts";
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

/** The filter mode that can actually apply in this scope: `当前集` needs an open resource, `当前作品` a work. */
export function effectiveFilterMode(mode: DockRecordFilterMode, dockScope: DockScope): DockRecordFilterMode {
  const canWork = Boolean(dockScope.workId);
  const canUnit = Boolean(dockScope.resourceId);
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
 * The one scope filter of the dock's `全部` tab (`整个空间` / `当前作品` / `当前集`), shared by every kind chip so it is
 * chosen once. Hidden when only `整个空间` applies (no work and no resource on screen).
 */
export function ScopeFilterSelect(props: {
  t: T;
  dockScope: DockScope;
  mode: DockRecordFilterMode;
  onChange: (mode: DockRecordFilterMode) => void;
}) {
  const { t, dockScope } = props;
  const canWork = Boolean(dockScope.workId);
  const canUnit = Boolean(dockScope.resourceId);
  if (!canWork && !canUnit) return null;
  return (
    <select
      className="dock-state-select dock-scope-filter"
      data-testid="dock-filter-scope"
      aria-label={t("dock.filter.label")}
      title={t("dock.filter.label")}
      value={effectiveFilterMode(props.mode, dockScope)}
      onChange={(event) => props.onChange(event.target.value as DockRecordFilterMode)}
    >
      <option value="all">{t("dock.filter.all")}</option>
      {canWork ? <option value="work">{t("dock.filter.work")}</option> : null}
      {canUnit ? <option value="unit">{t("dock.filter.unit")}</option> : null}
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
