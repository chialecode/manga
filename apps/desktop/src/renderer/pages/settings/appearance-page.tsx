import type { Translator } from "@manga/i18n";
import type { SettingsPageId } from "../../lib/shell-model.ts";
import { SettingsPage, SettingsRow, SettingsSection } from "./rows.tsx";

type T = Translator["t"];

export function AppearancePage(props: { t: T; onGoto?: (page: SettingsPageId) => void }) {
  const { t } = props;
  return (
    <SettingsPage id="appearance" title={t("settings.page.appearance")}>
      <SettingsSection testId="appearance-rows">
        <SettingsRow label={t("appearance.theme")} hint={t("appearance.themeHint")} htmlFor="appearance-theme">
          <select id="appearance-theme" data-testid="appearance-theme" value="light" disabled>
            <option value="light">{t("appearance.themeLight")}</option>
          </select>
        </SettingsRow>
      </SettingsSection>
    </SettingsPage>
  );
}
