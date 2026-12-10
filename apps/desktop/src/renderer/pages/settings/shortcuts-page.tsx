import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ArrowRight, Plus, RotateCcw } from "lucide-react";
import { KEY_ACTIONS, MAX_CHORDS, chordLabel, chordOf, conflictsWith, keyAction, type KeyGroup, type RecordingKeyPair } from "@manga/contracts/keys";
import type { MessageKey, Translator } from "@manga/i18n";
import type { useKeyBindings } from "../../hooks/use-key-bindings.ts";
import { isContextDebugEnabled } from "../../lib/api.ts";
import { isImeEvent } from "../../lib/ime.ts";
import { keyLabel } from "../settings-media.tsx";
import "../../styles-settings-media.css";
import { SettingsPage, SettingsRow, SettingsSection } from "./rows.tsx";

type T = Translator["t"];
type KeyBindings = ReturnType<typeof useKeyBindings>;
type GroupFilter = "all" | KeyGroup;

const GROUPS: readonly KeyGroup[] = ["global", "video", "comic", "novel"];
const nameOf = (t: T, id: string) => (
  id === "recording.holdKey" ? t("msettings.holdKey")
    : id === "recording.toggleKey" ? t("msettings.toggleKey")
      : id === "recording.dictationHoldKey" ? t("voice.dictation.shortcut")
        : t(`keys.${id}` as MessageKey)
);

/** Waits for the next key and hands its chord over; Esc gives up. While it waits, the key belongs to it and nothing else in the window reacts. */
function useKeyCapture(waiting: boolean, onChord: (chord: string) => void, onCancel: () => void) {
  useEffect(() => {
    if (!waiting) return;
    const onKey = (event: KeyboardEvent) => {
      const chord = chordOf(event);
      // Tab moves the focus on and is never a reader's key.
      if (chord === "Tab") { onCancel(); return; }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat || chord === null) return;
      if (chord === "Esc") { onCancel(); return; }
      onChord(chord);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [waiting, onChord, onCancel]);
}

function ActionRow(props: {
  t: T;
  id: string;
  keys: KeyBindings;
  recording: RecordingKeyPair;
  adding: string | null;
  conflictId: string | null;
  setAdding: (id: string | null) => void;
  report: (text: string, conflictTarget?: string | null) => void;
}) {
  const { t, id, keys } = props;
  const entry = keyAction(id)!;
  const chords = keys.table[id] ?? [];
  const changed = !entry.fixed && keys.overrides[id] !== undefined;
  const waiting = props.adding === id;

  const set = async (next: string[] | null) => {
    const refused = await keys.save({ [id]: next });
    props.report(refused ? t("shortcuts.refused", { reason: refused }) : "", null);
  };
  const onChord = (chord: string) => {
    props.setAdding(null);
    if (chords.includes(chord)) return;
    const other = conflictsWith(keys.table, id, chord, props.recording)[0];
    if (other) {
      props.report(t("shortcuts.conflict", { key: chordLabel(chord), action: nameOf(t, other) }), other);
      return;
    }
    void set([...chords, chord]);
  };
  useKeyCapture(waiting, onChord, () => props.setAdding(null));

  const reset = () => {
    const withDefaults = { ...keys.table, [id]: [...entry.defaults] };
    for (const chord of entry.defaults) {
      const other = conflictsWith(withDefaults, id, chord, props.recording)[0];
      if (other) {
        props.report(t("shortcuts.resetConflict", { key: chordLabel(chord), action: nameOf(t, other) }), other);
        return;
      }
    }
    void set(null);
  };

  return (
    <div
      className="skeys-row"
      data-changed={changed ? "true" : undefined}
      data-conflict={props.conflictId === id ? "true" : undefined}
    >
      <SettingsRow label={nameOf(t, id)} testId={`key-row-${id}`}>
        <div className="key-chips">
          {chords.length === 0 ? <span className="detail-muted" data-testid={`key-none-${id}`}>{t("shortcuts.none")}</span> : null}
          {chords.map((chord, index) => (
            <span key={chord} className="skeys-chip">
              <kbd data-testid={`key-chord-${id}-${index}`}>{chordLabel(chord)}</kbd>
              {entry.fixed ? null : (
                <button
                  type="button"
                  className="skeys-chip-remove"
                  data-testid={`key-remove-${id}-${index}`}
                  aria-label={t("shortcuts.remove", { key: chordLabel(chord) })}
                  title={t("shortcuts.remove", { key: chordLabel(chord) })}
                  onClick={() => void set(chords.filter((other) => other !== chord))}
                >
                  ×
                </button>
              )}
            </span>
          ))}
          {entry.fixed ? <span className="chip chip-neutral">{t("shortcuts.fixed")}</span> : (
            <>
              <button
                type="button"
                className="skeys-add-btn key-add"
                data-testid={`key-add-${id}`}
                aria-pressed={waiting}
                disabled={!waiting && chords.length >= MAX_CHORDS}
                title={chords.length >= MAX_CHORDS ? t("shortcuts.max", { count: MAX_CHORDS }) : undefined}
                onClick={() => props.setAdding(waiting ? null : id)}
                onBlur={() => { if (waiting) props.setAdding(null); }}
              >
                {waiting ? (
                  <span>{t("shortcuts.pressKey")}</span>
                ) : (
                  <>
                    <Plus size={12} aria-hidden="true" />
                    <span>{t("shortcuts.add")}</span>
                  </>
                )}
              </button>
              {changed ? (
                <button
                  type="button"
                  className="ghost-button btn-sm"
                  data-testid={`key-reset-${id}`}
                  onClick={reset}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>{t("shortcuts.reset")}</span>
                </button>
              ) : null}
            </>
          )}
        </div>
      </SettingsRow>
    </div>
  );
}

/**
 * Settings › Shortcuts (A-78, Q-26): every key of the readers and the window, with a sticky search & group filter toolbar,
 * pinned conflict feedback, tactile keycaps, and page-level reset-all.
 */
export function ShortcutsPage(props: { t: T; keys: KeyBindings; recording: RecordingKeyPair; showDebug?: boolean; onGoto: () => void }) {
  const { t, keys } = props;
  const showDebug = props.showDebug ?? isContextDebugEnabled();
  const [adding, setAdding] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [conflictId, setConflictId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState<GroupFilter>("all");
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const composingRef = useRef(false);
  const conflictTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (conflictTimerRef.current !== null) window.clearTimeout(conflictTimerRef.current);
  }, []);

  const report = (text: string, conflictTarget?: string | null) => {
    setMessage(text);
    if (conflictTimerRef.current !== null) {
      window.clearTimeout(conflictTimerRef.current);
      conflictTimerRef.current = null;
    }
    const target = conflictTarget ?? null;
    setConflictId(target);
    if (target) {
      conflictTimerRef.current = window.setTimeout(() => {
        setConflictId(null);
        conflictTimerRef.current = null;
      }, 2400);
    }
  };

  const visibleOverrideIds = Object.keys(keys.overrides).filter((id) => showDebug || id !== "global.debug");
  const changed = visibleOverrideIds.length;

  const resetAll = () => {
    const withDefaults = { ...keys.table };
    for (const id of visibleOverrideIds) {
      const entry = keyAction(id);
      if (entry) withDefaults[id] = [...entry.defaults];
    }
    for (const id of visibleOverrideIds) {
      const entry = keyAction(id);
      if (!entry) continue;
      for (const chord of entry.defaults) {
        const other = conflictsWith(withDefaults, id, chord, props.recording)[0];
        if (other) {
          report(t("shortcuts.resetConflict", { key: chordLabel(chord), action: nameOf(t, other) }), other);
          return;
        }
      }
    }
    void keys.save(Object.fromEntries(visibleOverrideIds.map((id) => [id, null]))).then((refused) => report(refused ? t("shortcuts.refused", { reason: refused }) : "", null));
  };

  const needle = query.trim().toLowerCase();
  const filteredGroups = useMemo(() => {
    return GROUPS
      .filter((group) => groupFilter === "all" || groupFilter === group)
      .map((group) => {
        const items = KEY_ACTIONS.filter((entry) => {
          if (entry.group !== group) return false;
          if (!showDebug && entry.id === "global.debug") return false;
          if (modifiedOnly && (entry.fixed || keys.overrides[entry.id] === undefined)) return false;
          if (!needle) return true;
          const label = nameOf(t, entry.id).toLowerCase();
          const chordsText = (keys.table[entry.id] ?? []).map((chord) => `${chord} ${chordLabel(chord)}`).join(" ").toLowerCase();
          return label.includes(needle) || entry.id.toLowerCase().includes(needle) || chordsText.includes(needle);
        });
        return { group, items };
      })
      .filter((section) => section.items.length > 0);
  }, [groupFilter, showDebug, modifiedOnly, needle, keys.overrides, keys.table, t]);

  const holdLabel = keyLabel(props.recording.holdKey ?? "", t);
  const toggleLabel = keyLabel(props.recording.toggleKey ?? "", t);
  const showRecording = groupFilter === "all" && !modifiedOnly && (
    !needle || `${t("shortcuts.recording")} ${t("msettings.holdKey")} ${t("msettings.toggleKey")} ${holdLabel} ${toggleLabel}`.toLowerCase().includes(needle)
  );
  const hasAnyMatches = filteredGroups.length > 0 || showRecording;

  return (
    <SettingsPage id="shortcuts" title={t("settings.page.shortcuts")} hint={t("shortcuts.hint")}>
      <div className="skeys-sticky-wrap">
        <div className="settings-toolbar" data-testid="shortcuts-toolbar">
          <input
            type="search"
            className="settings-toolbar-search"
            data-testid="shortcuts-search"
            aria-label={t("shortcuts.searchPlaceholder")}
            placeholder={t("shortcuts.searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onKeyDown={(event) => {
              if (isImeEvent(event, composingRef.current)) return;
              if (event.key === "Escape" && query) {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
          <div className="settings-toolbar-pills" role="group" aria-label={t("settings.page.shortcuts")}>
            {(["all", ...GROUPS] as const).map((group) => (
              <button
                key={group}
                type="button"
                className="settings-pill"
                data-testid={`shortcuts-filter-${group}`}
                aria-pressed={groupFilter === group}
                onClick={() => setGroupFilter(group)}
              >
                {t(`shortcuts.group.${group}` as MessageKey)}
              </button>
            ))}
            <button
              type="button"
              className="settings-pill"
              data-testid="shortcuts-filter-modified"
              aria-pressed={modifiedOnly}
              onClick={() => setModifiedOnly((only) => !only)}
            >
              {changed > 0 ? `${t("shortcuts.modifiedOnly")} (${changed})` : t("shortcuts.modifiedOnly")}
            </button>
          </div>
          <div className="settings-toolbar-actions">
            <button
              type="button"
              className="secondary-button btn-sm"
              data-testid="keys-reset-all"
              disabled={changed === 0}
              onClick={resetAll}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>{changed > 0 ? `${t("shortcuts.resetAll")} (${changed})` : t("shortcuts.resetAll")}</span>
            </button>
          </div>
        </div>

        {message ? (
          <p className="key-message skeys-alert" role="alert" data-testid="key-message">
            <AlertCircle size={14} aria-hidden="true" />
            <span>{message}</span>
          </p>
        ) : null}
      </div>

      {showRecording ? (
        <SettingsSection
          title={t("shortcuts.recording")}
          testId="shortcuts-recording"
          actions={(
            <button
              type="button"
              className="ghost-button btn-sm"
              data-testid="shortcuts-goto-recording"
              onClick={props.onGoto}
            >
              <span>{t("shortcuts.recordingChange")}</span>
              <ArrowRight size={13} aria-hidden="true" />
            </button>
          )}
        >
          <SettingsRow label={t("msettings.holdKey")}><kbd data-testid="shortcut-hold">{holdLabel}</kbd></SettingsRow>
          <SettingsRow label={t("msettings.toggleKey")}><kbd data-testid="shortcut-toggle">{toggleLabel}</kbd></SettingsRow>
        </SettingsSection>
      ) : null}

      {filteredGroups.map(({ group, items }) => (
        <SettingsSection
          key={group}
          title={t(`shortcuts.group.${group}`)}
          testId={`shortcuts-${group}`}
        >
          {items.map((entry) => (
            <ActionRow
              key={entry.id}
              t={t}
              id={entry.id}
              keys={keys}
              recording={props.recording}
              adding={adding}
              conflictId={conflictId}
              setAdding={setAdding}
              report={report}
            />
          ))}
        </SettingsSection>
      ))}

      {!hasAnyMatches ? (
        <div className="svoice-filter-empty" role="status" data-testid="shortcuts-empty">
          <span>{t("shortcuts.empty")}</span>
          <button
            type="button"
            className="ghost-button btn-sm"
            data-testid="shortcuts-clear-filter"
            onClick={() => { setQuery(""); setGroupFilter("all"); setModifiedOnly(false); }}
          >
            {t("shortcuts.clearFilter")}
          </button>
        </div>
      ) : null}
    </SettingsPage>
  );
}
