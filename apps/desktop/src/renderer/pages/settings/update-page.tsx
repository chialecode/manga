import { useState } from "react";
import { AlertTriangle, Check, Copy, Wrench } from "lucide-react";
import type { Translator } from "@manga/i18n";
import type { HostState } from "../../lib/api.ts";
import type { UpdateHandle } from "../../hooks/use-update.ts";
import "../../styles-settings-media.css";
import { SettingsPage, SettingsRow, SettingsSection } from "./rows.tsx";

export function UpdatePage(props: {
  i18n: Translator;
  host: HostState;
  update: UpdateHandle;
}) {
  const { i18n, host, update } = props;
  const { t } = i18n;
  const status = update.status;
  const channel = status?.channel ?? host.buildInfo?.channel ?? host.layout.channel;
  const isRelease = channel === "release";
  const channelLabel = channel === "release"
    ? t("app.channel.release")
    : channel === "test"
      ? t("app.channel.test")
      : t("app.channel.development");

  const versionText = status?.version ?? host.buildInfo?.version ?? host.appVersion ?? "0.1.0";
  const commitText = status?.commit ?? host.buildInfo?.commit ?? "—";
  const builtAtRaw = status?.builtAt ?? host.buildInfo?.builtAt ?? "";
  const builtAtText = builtAtRaw ? i18n.formatDate(builtAtRaw) : "—";
  const lastCheckedText = status?.lastCheckedAt ? i18n.formatDate(status.lastCheckedAt) : t("update.neverChecked");

  const stateLabel = (() => {
    if (!isRelease) return t("update.state.unavailable");
    if (update.checking || status?.state === "checking") return t("update.state.checking");
    if (status?.state === "error") return status.error ?? t("status.error");
    if (status?.state === "ready") return t("update.state.ready", { version: status.availableVersion ?? "" });
    if (status?.state === "downloading") return t("update.state.downloading", { version: status.availableVersion ?? "" });
    if (status?.availableVersion) return t("update.state.available", { version: status.availableVersion });
    return t("update.state.idle");
  })();

  const stateTone: "neutral" | "accent" | "success" | "danger" = (() => {
    if (!isRelease) return "neutral";
    if (status?.state === "error") return "danger";
    if (status?.state === "ready") return "success";
    if (update.checking || status?.state === "checking" || status?.state === "downloading" || status?.availableVersion) return "accent";
    return "neutral";
  })();

  // What the about box used to give (A-136): the facts above and the license, as text to paste into a report. No local path is in it.
  const [copied, setCopied] = useState(false);
  const copySummary = async () => {
    const summary = [`MANGA ${versionText}`, `${t("about.channel")}: ${channelLabel}`, `${t("about.commit")}: ${commitText}`, `${t("about.builtAt")}: ${builtAtRaw || "-"}`, `${t("about.license")}: MIT`].join("\n");
    try { await navigator.clipboard?.writeText?.(summary); setCopied(true); } catch { setCopied(false); }
  };

  const autoCheck = status?.settings.autoCheck ?? true;
  const autoDownload = status?.settings.autoDownload ?? true;
  const hasSecondaryPrimaryCta = Boolean(
    (status?.state === "idle" && status.availableVersion) || status?.state === "ready",
  );

  return (
    <SettingsPage id="update" title={t("settings.page.update")} hint={t("update.hint")}>
      <SettingsSection title={t("update.section.version")} testId="update-version-section">
        <div className="supdate-hero">
          <div className="supdate-identity">
            <div className="supdate-mark" aria-hidden="true">M</div>
            <div className="supdate-identity-main">
              <div className="supdate-title-line">
                <span className="supdate-brand">MANGA</span>
                <span
                  className="supdate-version"
                  data-testid="update-current-version"
                  aria-label={t("update.currentVersion")}
                >
                  {versionText}
                </span>
              </div>
              <div className="supdate-badges">
                <span
                  className={`chip ${isRelease ? "chip-accent" : "chip-neutral"}`}
                  data-testid="update-current-channel"
                  aria-label={t("update.currentChannel")}
                >
                  {channelLabel}
                </span>
                <span className="chip chip-neutral" title={t("about.license")} data-testid="update-license">
                  MIT
                </span>
              </div>
            </div>
          </div>
          <div className="supdate-copy-wrap">
            <button
              type="button"
              className="secondary-button btn-sm"
              data-testid="update-copy"
              onClick={() => void copySummary()}
            >
              {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              <span>{t("about.copy")}</span>
            </button>
            {copied ? (
              <span className="detail-muted" role="status" data-testid="update-copied">
                {t("about.copied")}
              </span>
            ) : null}
          </div>
        </div>

        <dl className="supdate-meta-grid">
          <div className="supdate-meta-cell">
            <dt>{t("update.currentCommit")}</dt>
            <dd><code className="supdate-mono" data-testid="update-current-commit">{commitText}</code></dd>
          </div>
          <div className="supdate-meta-cell">
            <dt>{t("update.builtAt")}</dt>
            <dd><span className="supdate-tabular" data-testid="update-built-at">{builtAtText}</span></dd>
          </div>
          <div className="supdate-meta-cell">
            <dt>{t("update.lastChecked")}</dt>
            <dd><span className="supdate-tabular" data-testid="update-last-checked">{lastCheckedText}</span></dd>
          </div>
          <div className="supdate-meta-cell">
            <dt>{t("update.state")}</dt>
            <dd>
              <span className="supdate-state" data-tone={stateTone}>
                <span className="supdate-dot" aria-hidden="true" />
                <span
                  data-testid="update-state-label"
                  role="status"
                  className={status?.state === "error" ? "review-error" : undefined}
                >
                  {stateLabel}
                </span>
              </span>
            </dd>
          </div>
        </dl>
      </SettingsSection>

      <SettingsSection title={t("update.section.policy")} testId="update-policy-section">
        {!isRelease ? (
          <div className="settings-card-note supdate-dev-note">
            <Wrench size={14} aria-hidden="true" />
            <span data-testid="update-dev-mode">{t("update.devMode")}</span>
          </div>
        ) : (
          <>
            <SettingsRow label={t("update.autoCheck")} hint={t("update.autoCheckHint")} htmlFor="update-auto-check">
              <input
                id="update-auto-check"
                type="checkbox"
                role="switch"
                data-testid="update-auto-check"
                checked={autoCheck}
                onChange={(event) => void update.setSettings({ autoCheck: event.target.checked })}
              />
            </SettingsRow>
            <SettingsRow label={t("update.autoDownload")} hint={t("update.autoDownloadHint")} htmlFor="update-auto-download">
              <input
                id="update-auto-download"
                type="checkbox"
                role="switch"
                data-testid="update-auto-download"
                checked={autoDownload}
                onChange={(event) => void update.setSettings({ autoDownload: event.target.checked })}
              />
            </SettingsRow>
            {status?.skippedVersion ? (
              <div className="supdate-skipped">
                <div className="supdate-skipped-text">
                  <span className="supdate-skipped-title">{t("update.skipped", { version: status.skippedVersion })}</span>
                  <span className="settings-row-hint detail-muted">{t("update.skippedHint")}</span>
                </div>
                <button type="button" className="secondary-button btn-sm" data-testid="update-unskip" onClick={() => void update.unskip()}>
                  {t("update.unskip")}
                </button>
              </div>
            ) : null}
            <div className="settings-card-footer">
              <div className="msettings-actions">
                <button
                  type="button"
                  className={hasSecondaryPrimaryCta ? "secondary-button btn-sm" : "primary-button btn-sm"}
                  data-testid="update-check-now"
                  disabled={update.checking || status?.state === "checking" || status?.state === "downloading"}
                  onClick={() => void update.check()}
                >
                  {update.checking || status?.state === "checking" ? t("update.checkingNow") : t("update.checkNow")}
                </button>
                {status?.state === "idle" && status.availableVersion ? (
                  <button
                    type="button"
                    className="primary-button btn-sm"
                    data-testid="update-download-now"
                    disabled={update.checking}
                    onClick={() => void update.check({ download: true })}
                  >
                    {t("update.downloadNow")}
                  </button>
                ) : null}
                {status?.state === "ready" ? (
                  <button
                    type="button"
                    className="primary-button btn-sm"
                    data-testid="update-page-restart"
                    onClick={() => void update.requestRestart()}
                  >
                    {t("update.restart")}
                  </button>
                ) : null}
              </div>
            </div>
            {status?.state === "ready" ? (
              <div className="settings-card-body" data-testid="update-page-notes">
                <h4 className="supdate-notes-head">{t("update.notes")}</h4>
                {status.willUpgradeSchema ? (
                  <div className="settings-callout settings-callout-warn">
                    <AlertTriangle size={15} aria-hidden="true" />
                    <p className="supdate-schema-text" data-testid="update-schema-notice">
                      {t("update.schemaNotice")}
                    </p>
                  </div>
                ) : null}
                <p className="supdate-notes-box">
                  {status.releaseNotes || t("update.notesEmpty")}
                </p>
              </div>
            ) : null}
          </>
        )}
      </SettingsSection>
    </SettingsPage>
  );
}
