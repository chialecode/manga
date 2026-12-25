import { useCallback, useEffect, useRef, useState } from "react";
import { Globe, KeyRound } from "lucide-react";
import type { Translator } from "@manga/i18n";
import { useAsyncGuard } from "../../hooks/use-async-guard.ts";
import { asArray, attempt } from "../../lib/api.ts";
import { SettingsEmpty, SettingsPage, SettingsRow, SettingsSection } from "./rows.tsx";
import "../../styles-settings-data.css";

type T = Translator["t"];
type ProviderRow = { id: string; displayName: string; kind: "online" | "local"; namespace: string; enabled: boolean; credentialConfigured: boolean };

/**
 * Metadata sources: built-in local file metadata plus online providers (e.g., Bangumi) with an optional access token
 * kept in OS credential protection and never displayed back.
 */
export function ProvidersPage(props: { t: T; onError: (message: string) => void; onNotice: (message: string) => void }) {
  const { t } = props;
  const [rows, setRows] = useState<ProviderRow[] | null>(null);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const guard = useAsyncGuard();
  const callbacksRef = useRef({ onError: props.onError, onNotice: props.onNotice });
  callbacksRef.current = { onError: props.onError, onNotice: props.onNotice };

  const load = useCallback(async () => {
    const token = guard.next();
    const result = await attempt<{ providers: ProviderRow[] }>("metadata.providers");
    if (!guard.isCurrent(token)) return;
    if (result.ok) setRows(asArray<ProviderRow>(result.value.providers));
    else callbacksRef.current.onError(result.error.message);
  }, [guard]);
  useEffect(() => { void load(); }, [load]);

  async function save(row: ProviderRow, patch: { enabled?: boolean; token?: string; clear?: boolean }) {
    if (busyId !== null) return;
    setBusyId(row.id);
    try {
      let credentialHandle: string | undefined;
      if (patch.token) {
        const handle = await window.manga.stashSecret(patch.token);
        if (!guard.isAlive()) return;
        if (!handle) { callbacksRef.current.onError(t("msettings.failed", { message: t("msettings.credentialFailed") })); return; }
        credentialHandle = handle;
      }
      const result = await attempt("metadata.setProvider", {
        providerId: row.id,
        enabled: patch.enabled ?? row.enabled,
        ...(credentialHandle ? { credentialHandle } : {}),
        ...(patch.clear ? { clearCredential: true } : {}),
      });
      if (!guard.isAlive()) return;
      if (!result.ok) { callbacksRef.current.onError(result.error.message); return; }
      setTokens((current) => ({ ...current, [row.id]: "" }));
      callbacksRef.current.onNotice(t("msettings.saved"));
      await load();
    } finally {
      if (guard.isAlive()) setBusyId(null);
    }
  }

  const online = (rows ?? []).filter((row) => row.kind === "online");

  return (
    <SettingsPage id="sources" title={t("settings.page.sources")}>
      <div className="sd-modules-wrap" data-testid="msettings-metadata">
        <SettingsSection title={t("sources.section.local")}>
          <SettingsRow label={t("sources.localName")} hint={t("sources.localDesc")}>
            <span className="chip chip-success">{t("sources.localBuiltin")}</span>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection title={t("sources.section.online")} bare>
          {rows === null ? <SettingsEmpty text={t("msettings.loading")} /> : !online.length ? <SettingsEmpty text={t("sources.install")} /> : online.map((row) => {
            const draft = tokens[row.id] ?? "";
            const hasDraft = draft.length > 0;
            const switchId = `provider-enabled-${row.id}`;
            const tokenId = `provider-token-${row.id}`;
            return (
              <article key={row.id} className="sd-provider-card" data-testid={`provider-${row.id}`}>
                <div className="sd-provider-head">
                  <div className="sd-provider-title-group">
                    <span className="sd-provider-icon"><Globe size={16} aria-hidden="true" /></span>
                    <div className="sd-provider-info">
                      <div className="sd-provider-name-row">
                        <label htmlFor={switchId} className="sd-provider-name">{row.displayName}</label>
                        <span className={`chip ${row.enabled ? "chip-success" : "chip-neutral"}`}>
                          {t(row.enabled ? "sources.status.on" : "sources.status.off")}
                        </span>
                        {row.credentialConfigured ? (
                          <span className="chip chip-accent" data-testid={`provider-token-set-${row.id}`}>
                            <KeyRound size={11} aria-hidden="true" />
                            <span>{t("msettings.providerTokenSet")}</span>
                          </span>
                        ) : null}
                      </div>
                      <span className="settings-row-hint detail-muted">{t("msettings.providerOnline")}</span>
                    </div>
                  </div>
                  <input
                    id={switchId}
                    type="checkbox"
                    role="switch"
                    aria-label={`${row.displayName} · ${t("msettings.providerEnabled")}`}
                    data-testid={`provider-enabled-${row.id}`}
                    disabled={busyId !== null}
                    checked={row.enabled}
                    onChange={(event) => void save(row, { enabled: event.target.checked })}
                  />
                </div>

                <div className="sd-provider-token-row" data-inactive={!row.enabled ? "true" : undefined}>
                  <div className="settings-row-text">
                    <label htmlFor={tokenId} className="settings-row-name">{t("msettings.providerToken")}</label>
                    <span className="settings-row-hint detail-muted">{t("msettings.providerTokenHint")}</span>
                  </div>
                  <div className="sd-provider-token-controls">
                    <input
                      id={tokenId}
                      type="password"
                      autoComplete="off"
                      placeholder={t("sources.tokenPlaceholder")}
                      data-testid={`provider-token-${row.id}`}
                      disabled={busyId !== null}
                      value={draft}
                      onChange={(event) => setTokens((current) => ({ ...current, [row.id]: event.target.value }))}
                    />
                    <button
                      type="button"
                      className={`${hasDraft ? "primary-button" : "secondary-button"} btn-sm`}
                      data-testid={`provider-token-save-${row.id}`}
                      disabled={busyId !== null || !hasDraft}
                      onClick={() => void save(row, { token: draft })}
                    >
                      {t("msettings.providerTokenSave")}
                    </button>
                    {row.credentialConfigured ? (
                      <button
                        type="button"
                        className="danger-outline-button btn-sm"
                        data-testid={`provider-token-clear-${row.id}`}
                        disabled={busyId !== null}
                        onClick={() => void save(row, { clear: true })}
                      >
                        {t("msettings.providerTokenClear")}
                      </button>
                    ) : null}
                  </div>
                </div>
              </article>
            );
          })}
        </SettingsSection>
      </div>
    </SettingsPage>
  );
}
