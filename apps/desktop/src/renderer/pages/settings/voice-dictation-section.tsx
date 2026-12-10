import { useEffect, useState } from "react";
import { ArrowRight, ChevronDown, ChevronRight, Play, Square } from "lucide-react";
import {
  CHINESE_VARIANTS,
  DICTATION_INSERT_MODES,
  POLISH_MODES,
  type ChineseVariant,
  type DictationInsertMode,
  type PolishMode,
} from "@manga/contracts";
import type { MessageKey, Translator } from "@manga/i18n";
import { readAloud, readAloudProblem, useReadAloud } from "../../voice/read-aloud.ts";
import type { RecordingPatch, RecordingSettings } from "../../voice/use-recorder.ts";
import { SettingsRow, SettingsSection } from "./rows.tsx";

type T = Translator["t"];

export type VoiceConnection = {
  id: string;
  label: string;
  modelId?: string;
  purpose: string;
  adapterId?: string;
  account?: unknown;
  profile?: { transcriptionInterface?: string };
};

function insertModeLabel(t: T, mode: DictationInsertMode): string {
  return t(`voice.dictation.insertMode.${mode}` as MessageKey);
}

export function polishModeLabel(t: T, mode: PolishMode): string {
  return t(`voice.dictation.polishMode.${mode}` as MessageKey);
}

function chineseVariantLabel(t: T, variant: ChineseVariant): string {
  return t(`voice.dictation.chineseVariant.${variant}` as MessageKey);
}

/** Section 1 of Settings › Voice: dictation shortcut, insert/polish/variant options, and collapsible custom polish prompts. */
export function DictationSection(props: {
  t: T;
  settings: RecordingSettings;
  shortcutDisplay: string;
  textConnections: VoiceConnection[];
  save: (patch: RecordingPatch) => Promise<boolean>;
  onGoto: (page: "models" | "shortcuts") => void;
  onNotice: (message: string) => void;
}) {
  const { t, settings } = props;
  const savedLight = settings.polishPrompts?.light ?? "";
  const savedFormal = settings.polishPrompts?.formal ?? "";
  const hasCustomPrompt = Boolean(savedLight.trim() || savedFormal.trim());

  const [lightPrompt, setLightPrompt] = useState(savedLight);
  const [formalPrompt, setFormalPrompt] = useState(savedFormal);
  const [promptsOpen, setPromptsOpen] = useState(hasCustomPrompt);
  const [savingPrompt, setSavingPrompt] = useState(false);

  useEffect(() => {
    setLightPrompt(savedLight);
    setFormalPrompt(savedFormal);
    if (savedLight.trim() || savedFormal.trim()) setPromptsOpen(true);
  }, [savedLight, savedFormal]);

  async function savePrompts(next: { light: string | null; formal: string | null }) {
    if (savingPrompt) return;
    setSavingPrompt(true);
    try {
      const ok = await props.save({ polishPrompts: next });
      if (ok) props.onNotice(t("voice.dictation.promptSaved"));
    } finally {
      setSavingPrompt(false);
    }
  }

  return (
    <SettingsSection title={t("voice.section.dictation")} hint={t("voice.section.dictationHint")} testId="voice-dictation-section">
      <SettingsRow label={t("voice.dictation.shortcut")}>
        <div className="msettings-actions">
          <kbd data-testid="voice-dictation-shortcut">{props.shortcutDisplay}</kbd>
          <button
            type="button"
            className="ghost-button btn-sm"
            data-testid="voice-goto-shortcuts"
            onClick={() => props.onGoto("shortcuts")}
          >
            <span>{t("voice.dictation.gotoShortcuts")}</span>
            <ArrowRight size={13} aria-hidden="true" />
          </button>
        </div>
      </SettingsRow>
      <SettingsRow label={t("voice.dictation.insertMode")} htmlFor="voice-insert-mode">
        <select
          id="voice-insert-mode"
          data-testid="voice-insert-mode"
          value={settings.dictationInsertMode}
          onChange={(event) => void props.save({ dictationInsertMode: event.target.value as DictationInsertMode })}
        >
          {DICTATION_INSERT_MODES.map((item) => <option key={item} value={item}>{insertModeLabel(t, item)}</option>)}
        </select>
      </SettingsRow>
      <SettingsRow label={t("voice.dictation.polishMode")} htmlFor="voice-polish-mode">
        <select
          id="voice-polish-mode"
          data-testid="voice-polish-mode"
          value={settings.polishMode}
          onChange={(event) => void props.save({ polishMode: event.target.value as PolishMode })}
        >
          {POLISH_MODES.map((item) => <option key={item} value={item}>{polishModeLabel(t, item)}</option>)}
        </select>
      </SettingsRow>
      <SettingsRow label={t("voice.dictation.polishConnection")} htmlFor="voice-polish-connection">
        <select
          id="voice-polish-connection"
          data-testid="voice-polish-connection"
          value={settings.polishConnectionId ?? ""}
          onChange={(event) => void props.save({ polishConnectionId: event.target.value || null })}
        >
          <option value="">{t("voice.dictation.polishConnectionDefault")}</option>
          {props.textConnections.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </SettingsRow>
      <SettingsRow label={t("voice.dictation.chineseVariant")} htmlFor="voice-chinese-variant">
        <select
          id="voice-chinese-variant"
          data-testid="voice-chinese-variant"
          value={settings.chineseVariant}
          onChange={(event) => void props.save({ chineseVariant: event.target.value as ChineseVariant })}
        >
          {CHINESE_VARIANTS.map((item) => <option key={item} value={item}>{chineseVariantLabel(t, item)}</option>)}
        </select>
      </SettingsRow>
      <div data-testid="voice-organize">
        <button
          type="button"
          className="svoice-disclosure-btn"
          data-testid="voice-organize-toggle"
          aria-expanded={promptsOpen}
          onClick={() => setPromptsOpen((open) => !open)}
        >
          <span className="svoice-disclosure-left">
            {promptsOpen ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
            <span>{t("voice.organize")}</span>
            <span className={`chip ${hasCustomPrompt ? "chip-accent" : "chip-neutral"}`}>
              {hasCustomPrompt ? t("voice.dictation.promptCustomized") : t("voice.dictation.promptDefault")}
            </span>
          </span>
          <span className="detail-muted">
            {promptsOpen ? t("voice.dictation.promptCollapse") : t("voice.dictation.promptExpand")}
          </span>
        </button>
        {promptsOpen ? (
          <div className="svoice-disclosure-body">
            <p className="detail-muted settings-row-hint">{`${t("voice.organizeGlossary")} · ${t("voice.organizeHint")}`}</p>
            <label className="review-edit">
              <span>{t("voice.dictation.promptLight")}</span>
              <textarea
                className="voice-prompt-textarea"
                data-testid="voice-polish-prompt-light"
                disabled={savingPrompt}
                value={lightPrompt}
                onChange={(event) => setLightPrompt(event.target.value)}
              />
            </label>
            <label className="review-edit">
              <span>{t("voice.dictation.promptFormal")}</span>
              <textarea
                className="voice-prompt-textarea"
                data-testid="voice-polish-prompt-formal"
                disabled={savingPrompt}
                value={formalPrompt}
                onChange={(event) => setFormalPrompt(event.target.value)}
              />
            </label>
            <div className="msettings-actions">
              <button
                type="button"
                className="primary-button btn-sm"
                data-testid="voice-polish-prompt-save"
                disabled={savingPrompt}
                onClick={() => void savePrompts({ light: lightPrompt.trim() || null, formal: formalPrompt.trim() || null })}
              >
                {t("voice.dictation.promptSave")}
              </button>
              <button
                type="button"
                className="ghost-button btn-sm"
                data-testid="voice-polish-prompt-reset"
                disabled={savingPrompt}
                onClick={() => {
                  setLightPrompt("");
                  setFormalPrompt("");
                  void savePrompts({ light: null, formal: null });
                }}
              >
                {t("voice.dictation.promptReset")}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

/** The speech connection, the voice, and a preview read with them. Stops its own preview when unmounted. */
export function ReadAloudSection(props: {
  t: T;
  settings: RecordingSettings;
  connections: VoiceConnection[];
  save: (patch: RecordingPatch) => Promise<boolean>;
  onGoto: (page: "models" | "shortcuts") => void;
}) {
  const { t, settings } = props;
  const state = useReadAloud();
  const previewing = state.owner === "preview:voice" && state.status !== "idle" && state.status !== "error";
  const problem = state.owner === "preview:voice" && state.status === "error" ? readAloudProblem(state.error) : null;

  useEffect(() => () => {
    if (readAloud.getState().owner === "preview:voice") readAloud.stop();
  }, []);

  return (
    <SettingsSection title={t("readAloud.section")} hint={t("readAloud.sectionHint")} testId="voice-read-aloud-section">
      {props.connections.length === 0 ? (
        <SettingsRow label={t("readAloud.connection")} hint={t("readAloud.noConnection")}>
          <button type="button" className="secondary-button btn-sm" data-testid="voice-read-goto-models" onClick={() => props.onGoto("models")}>{t("voice.connectionOpen")}</button>
        </SettingsRow>
      ) : (
        <>
          <SettingsRow label={t("readAloud.connection")} htmlFor="voice-read-connection">
            <select id="voice-read-connection" data-testid="voice-read-connection" value={settings.speechConnectionId ?? ""} onChange={(event) => void props.save({ speechConnectionId: event.target.value || null })}>
              <option value="">{t("readAloud.connectionFirst")}</option>
              {props.connections.map((connection) => <option key={connection.id} value={connection.id}>{connection.label}</option>)}
            </select>
          </SettingsRow>
          <SettingsRow label={t("readAloud.voice")} htmlFor="voice-read-voice">
            <select id="voice-read-voice" data-testid="voice-read-voice" value={settings.speechVoice} onChange={(event) => void props.save({ speechVoice: event.target.value as "stella" | "tide" })}>
              <option value="stella">{t("readAloud.voice.stella")}</option>
              <option value="tide">{t("readAloud.voice.tide")}</option>
            </select>
          </SettingsRow>
          <SettingsRow label={t("readAloud.preview")} hint={problem ? undefined : t("readAloud.previewHint")}>
            {previewing ? (
              <button type="button" className="secondary-button btn-sm" data-testid="voice-read-preview-stop" onClick={() => readAloud.stop()}>
                <Square size={12} aria-hidden="true" />
                <span>{t("readAloud.stop")}</span>
              </button>
            ) : (
              <button
                type="button"
                className="secondary-button btn-sm"
                data-testid="voice-read-preview"
                onClick={() => void readAloud.play({ owner: "preview:voice", segments: [t("readAloud.previewText")], task: "test", voice: settings.speechVoice, ...(settings.speechConnectionId ? { connectionId: settings.speechConnectionId } : {}) })}
              >
                <Play size={12} aria-hidden="true" />
                <span>{t("readAloud.previewPlay")}</span>
              </button>
            )}
          </SettingsRow>
          {problem ? (
            <div className="settings-card-body">
              <div className="settings-callout settings-callout-danger" role="alert">
                {t(problem.key as MessageKey)}
              </div>
            </div>
          ) : null}
          <SettingsRow label={t("readAloud.novelHint")} htmlFor="voice-read-novel-hint">
            <input id="voice-read-novel-hint" type="checkbox" role="switch" data-testid="voice-read-novel-hint" checked={settings.novelCostHint} onChange={(event) => void props.save({ novelCostHint: event.target.checked })} />
          </SettingsRow>
        </>
      )}
    </SettingsSection>
  );
}
