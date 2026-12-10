import type { Translator } from "@manga/i18n";
import { Providers } from "../settings-media.tsx";
import { SettingsPage } from "./rows.tsx";

type T = Translator["t"];

export function ProvidersPage(props: { t: T; onError: (message: string) => void; onNotice: (message: string) => void }) {
  return (
    <SettingsPage id="sources" title={props.t("settings.page.sources")}>
      <Providers t={props.t} onError={props.onError} onNotice={props.onNotice} />
    </SettingsPage>
  );
}
