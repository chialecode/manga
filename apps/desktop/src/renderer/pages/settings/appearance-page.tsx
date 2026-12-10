import { ArrowRight } from "lucide-react";
import type { Translator } from "@manga/i18n";
import type { SettingsPageId } from "../../lib/shell-model.ts";
import "../../styles-settings-media.css";
import { SettingsPage, SettingsRow, SettingsSection } from "./rows.tsx";

type T = Translator["t"];

function ThemeSchematic(props: { variant: "light" | "dark" }) {
  return (
    <div className="sappearance-preview" data-variant={props.variant} aria-hidden="true">
      <div className="sappearance-preview-chrome">
        <span className="sappearance-preview-dot sappearance-preview-dot-accent" />
        <span className="sappearance-preview-dot" />
        <span className="sappearance-preview-dot" />
      </div>
      <div className="sappearance-preview-sidebar">
        <span className="sappearance-preview-bar sappearance-preview-bar-accent" />
        <span className="sappearance-preview-bar" />
        <span className="sappearance-preview-bar sappearance-preview-bar-short" />
      </div>
      <div className="sappearance-preview-main">
        <span className="sappearance-preview-pill" />
        <span className="sappearance-preview-bar" />
        <span className="sappearance-preview-bar sappearance-preview-bar-short" />
      </div>
    </div>
  );
}

/** Settings › Appearance: respects Q-08 (light shell active, dark preview disabled) and links to reading paper settings. */
export function AppearancePage(props: { t: T; onGoto?: (page: SettingsPageId) => void }) {
  const { t } = props;
  return (
    <SettingsPage id="appearance" title={t("settings.page.appearance")} hint={t("appearance.themeHint")}>
      <SettingsSection testId="appearance-rows">
        <div className="settings-card-body">
          <div className="sappearance-grid" role="list" aria-label={t("appearance.theme")}>
            <div className="sappearance-card" role="listitem" data-active="true" data-testid="appearance-card-light">
              <ThemeSchematic variant="light" />
              <div className="sappearance-card-meta">
                <span className="sappearance-card-title">{t("appearance.themeLightTitle")}</span>
                <span className="chip chip-accent">{t("appearance.current")}</span>
              </div>
              <p className="sappearance-card-desc">{t("appearance.themeLightDesc")}</p>
            </div>
            <div className="sappearance-card" role="listitem" data-disabled="true" aria-disabled="true" data-testid="appearance-card-dark">
              <ThemeSchematic variant="dark" />
              <div className="sappearance-card-meta">
                <span className="sappearance-card-title">{t("appearance.themeDarkTitle")}</span>
                <span className="chip chip-neutral">{t("appearance.comingSoon")}</span>
              </div>
              <p className="sappearance-card-desc">{t("appearance.themeDarkDesc")}</p>
            </div>
          </div>
        </div>
        <SettingsRow label={t("appearance.theme")} htmlFor="appearance-theme">
          <select id="appearance-theme" data-testid="appearance-theme" value="light" disabled>
            <option value="light">{t("appearance.themeLight")}</option>
          </select>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t("appearance.readingSection")} testId="appearance-reading-link">
        <SettingsRow label={t("appearance.readingPaper")} hint={t("appearance.readingPaperHint")}>
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid="appearance-goto-reading"
            disabled={!props.onGoto}
            onClick={() => props.onGoto?.("reading")}
          >
            <span>{t("appearance.gotoReading")}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </SettingsRow>
      </SettingsSection>
    </SettingsPage>
  );
}
