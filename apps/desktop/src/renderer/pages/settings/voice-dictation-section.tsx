import { useEffect, useState } from "react";
import { ArrowRight, ChevronDown, ChevronRight } from "lucide-react";
import {
  CHINESE_VARIANTS,
  DICTATION_INSERT_MODES,
  POLISH_MODES,
  type ChineseVariant,
  type DictationInsertMode,
  type PolishMode,
} from "@manga/contracts";
import type { MessageKey, Translator } from "@manga/i18n";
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
