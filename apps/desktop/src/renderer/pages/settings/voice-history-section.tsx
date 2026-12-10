import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Trash2 } from "lucide-react";
import type { DictationHistoryItem } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import { useAsyncGuard } from "../../hooks/use-async-guard.ts";
import { attempt } from "../../lib/api.ts";
import { isImeEvent } from "../../lib/ime.ts";
import type { RecordingPatch, RecordingSettings } from "../../voice/use-recorder.ts";
import { SettingsEmpty, SettingsRow, SettingsSection } from "./rows.tsx";
import { polishModeLabel } from "./voice-dictation-section.tsx";
import { decodeEngine } from "./voice-engines-section.tsx";

type T = Translator["t"];

function historyFallbackLabel(t: T, fallback: string | null): string | null {
  if (!fallback) return null;
  const lower = fallback.toLowerCase();
  if (lower.includes("timeout")) return t("dictation.fallback.timeout");
  if (lower.includes("length")) return t("dictation.fallback.length");
  if (lower.includes("entity") || lower.includes("proper")) return t("dictation.fallback.entity");
  if (lower.includes("unconfigured") || lower.includes("no_connection")) return t("dictation.fallback.unconfigured");
  return t("dictation.fallback.error");
}

/** Section 6 of Settings › Voice: dictation history retention, search/audio filter, copy, re-transcribe, delete, and 2-step clear. */
export function VoiceHistorySection(props: {
  t: T;
  settings: RecordingSettings;
  history: DictationHistoryItem[];
  engineOptions: Array<{ value: string; label: string }>;
  formatDate?: (value: string) => string;
  save: (patch: RecordingPatch) => Promise<boolean>;
  reloadHistory: () => Promise<void>;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const { t, settings, history, engineOptions } = props;
  const [retranscribeEngine, setRetranscribeEngine] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [audioOnly, setAudioOnly] = useState(false);
  const composingRef = useRef(false);
  const guard = useAsyncGuard();

  useEffect(() => {
    if (history.length === 0) setConfirmClear(false);
  }, [history.length]);

  const filtered = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    return history.filter((item) => {
      if (audioOnly && !item.audioAvailable) return false;
      if (!needle) return true;
      return `${item.finalText} ${item.rawText} ${item.modelId}`.toLowerCase().includes(needle);
    });
  }, [history, searchQuery, audioOnly]);

  async function copyHistoryText(text: string) {
    try {
      await navigator.clipboard?.writeText?.(text);
      props.onNotice(t("dictation.notice.copied"));
    } catch {
      // Clipboard may be unavailable in headless tests
    }
  }

  async function retranscribeItem(item: DictationHistoryItem) {
    if (busyId !== null) return;
    const chosen = retranscribeEngine[item.id] ?? engineOptions[0]?.value ?? "";
    const engine = decodeEngine(chosen);
    if (!engine) return;
    setBusyId(item.id);
    try {
      const result = await attempt("dictation.history.retranscribe", { historyId: item.id, engine });
      if (!guard.isAlive()) return;
      if (!result.ok) {
        props.onError(result.error.message);
        return;
      }
      props.onNotice(t("voice.history.retranscribed"));
      await props.reloadHistory();
    } finally {
      if (guard.isAlive()) setBusyId(null);
    }
  }

  async function deleteItem(historyId: string) {
    if (busyId !== null) return;
    setBusyId(historyId);
    try {
      const result = await attempt("dictation.history.delete", { historyId });
      if (!guard.isAlive()) return;
      if (!result.ok) {
        props.onError(result.error.message);
        return;
      }
      await props.reloadHistory();
    } finally {
      if (guard.isAlive()) setBusyId(null);
    }
  }

  async function clearAll() {
    if (busyId !== null) return;
    setConfirmClear(false);
    setBusyId("__clear__");
    try {
      const result = await attempt("dictation.history.clear", {});
      if (!guard.isAlive()) return;
      if (!result.ok) {
        props.onError(result.error.message);
        return;
      }
      props.onNotice(t("voice.history.cleared"));
      await props.reloadHistory();
    } finally {
      if (guard.isAlive()) setBusyId(null);
    }
  }

  const filterActive = searchQuery.trim() !== "" || audioOnly;

  return (
    <SettingsSection
      title={t("voice.section.history")}
      hint={t("voice.section.historyHint")}
      testId="voice-history-section"
      actions={history.length > 0 && !confirmClear ? (
        <button
          type="button"
          className="danger-outline-button btn-sm"
          data-testid="voice-history-clear"
          disabled={busyId !== null}
          onClick={() => setConfirmClear(true)}
        >
          {t("voice.history.clear")}
        </button>
      ) : undefined}
    >
      {confirmClear ? (
        <div className="settings-card-body">
          <div className="settings-inline-confirm" role="alertdialog" data-testid="voice-history-clear-confirm-bar">
            <span>{t("voice.history.clearConfirm", { count: history.length })}</span>
            <div className="settings-inline-confirm-actions">
              <button
                type="button"
                className="secondary-button btn-sm"
                data-testid="voice-history-clear-cancel"
                disabled={busyId !== null}
                onClick={() => setConfirmClear(false)}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="danger-button btn-sm"
                data-testid="voice-history-clear-confirm"
                disabled={busyId !== null}
                onClick={() => void clearAll()}
              >
                {t("voice.history.clearConfirmDo")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <SettingsRow label={t("voice.history.retain24h")} htmlFor="voice-retain-audio-24h">
        <input
          id="voice-retain-audio-24h"
          type="checkbox"
          role="switch"
          data-testid="voice-retain-audio-24h"
          checked={settings.retainDictationAudio24h}
          onChange={(event) => void props.save({ retainDictationAudio24h: event.target.checked })}
        />
      </SettingsRow>

      {history.length === 0 ? (
        <div className="settings-card-body">
          <SettingsEmpty text={t("voice.history.empty")} testId="voice-history-empty" />
        </div>
      ) : (
        <>
          <div className="svoice-history-toolbar-wrap">
            <div className="settings-toolbar" data-testid="voice-history-toolbar">
              <input
                type="search"
                className="settings-toolbar-search"
                data-testid="voice-history-search"
                aria-label={t("voice.history.search")}
                placeholder={t("voice.history.search")}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={() => { composingRef.current = false; }}
                onKeyDown={(event) => {
                  if (isImeEvent(event, composingRef.current)) return;
                  if (event.key === "Escape" && searchQuery) {
                    event.preventDefault();
                    event.stopPropagation();
                    setSearchQuery("");
                  }
                }}
              />
              <button
                type="button"
                className="settings-pill"
                data-testid="voice-history-audio-only"
                aria-pressed={audioOnly}
                onClick={() => setAudioOnly((only) => !only)}
              >
                {t("voice.history.audioOnly")}
              </button>
              <span className="settings-toolbar-count" data-testid="voice-history-count">
                {filterActive
                  ? t("voice.dictionary.filteredCount", { shown: filtered.length, total: history.length })
                  : t("voice.dictionary.count", { count: history.length })}
              </span>
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="settings-card-body">
              <div className="svoice-filter-empty" role="status" data-testid="voice-history-filter-empty">
                <span>{t("voice.history.filterEmpty")}</span>
                <button
                  type="button"
                  className="ghost-button btn-sm"
                  onClick={() => { setSearchQuery(""); setAudioOnly(false); }}
                >
                  {t("voice.dictionary.clearFilter")}
                </button>
              </div>
            </div>
          ) : (
            <ul className="svoice-history-list" data-testid="voice-history-list">
              {filtered.map((item) => {
                const polishText = polishModeLabel(t, item.polishMode);
                const fallbackText = historyFallbackLabel(t, item.fallbackReason);
                const timeText = props.formatDate ? props.formatDate(item.createdAt) : item.createdAt;
                const differs = item.rawText !== item.finalText;
                return (
                  <li key={item.id} className="svoice-history-row" data-testid={`voice-history-${item.id}`}>
                    <div className="svoice-history-top">
                      <span
                        className="svoice-history-text"
                        aria-label={t("voice.history.finalLabel")}
                        data-testid={`voice-history-final-${item.id}`}
                      >
                        {item.finalText}
                      </span>
                      <div className="svoice-history-actions">
                        <button
                          type="button"
                          className="ghost-button btn-sm"
                          data-testid={`voice-history-copy-final-${item.id}`}
                          onClick={() => void copyHistoryText(item.finalText)}
                        >
                          <Copy size={12} aria-hidden="true" />
                          <span>{t("voice.history.copyFinal")}</span>
                        </button>
                        {differs ? (
                          <button
                            type="button"
                            className="ghost-button btn-sm"
                            data-testid={`voice-history-copy-raw-${item.id}`}
                            onClick={() => void copyHistoryText(item.rawText)}
                          >
                            {t("voice.history.copyRaw")}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="icon-button svoice-danger-icon"
                          aria-label={t("voice.history.delete")}
                          title={t("voice.history.delete")}
                          data-testid={`voice-history-delete-${item.id}`}
                          disabled={busyId !== null}
                          onClick={() => void deleteItem(item.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    {differs ? (
                      <div className="svoice-history-raw">
                        <span>{`${t("voice.history.rawLabel")}: `}</span>
                        <span data-testid={`voice-history-raw-${item.id}`}>{item.rawText}</span>
                      </div>
                    ) : null}

                    <div className="svoice-history-meta">
                      <span className="svoice-history-meta-left">
                        <span>{`${timeText} · ${item.modelId} · ${polishText}`}</span>
                        {fallbackText ? <span className="chip chip-warn">{fallbackText}</span> : null}
                      </span>
                      {item.audioAvailable && engineOptions.length > 0 ? (
                        <div className="svoice-history-retranscribe">
                          <select
                            className="svoice-select-sm"
                            aria-label={t("voice.history.retranscribe")}
                            data-testid={`voice-history-engine-${item.id}`}
                            disabled={busyId !== null}
                            value={retranscribeEngine[item.id] ?? engineOptions[0]!.value}
                            onChange={(event) => setRetranscribeEngine((current) => ({ ...current, [item.id]: event.target.value }))}
                          >
                            {engineOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                          </select>
                          <button
                            type="button"
                            className="secondary-button btn-sm"
                            data-testid={`voice-history-retranscribe-${item.id}`}
                            disabled={busyId !== null}
                            onClick={() => void retranscribeItem(item)}
                          >
                            {t("voice.history.retranscribe")}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </SettingsSection>
  );
}
