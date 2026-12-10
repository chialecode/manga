import type { Translator } from "@manga/i18n";
import { Modules } from "../settings-media.tsx";
import { SettingsPage } from "./rows.tsx";

type T = Translator["t"];

export function ModulesPage(props: { t: T; onChanged: () => Promise<void> | void }) {
  return (
    <SettingsPage id="modules" title={props.t("settings.page.modules")}>
      <Modules t={props.t} onChanged={props.onChanged} />
    </SettingsPage>
  );
}
