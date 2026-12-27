import { useSyncExternalStore as useExternalStore } from "react";
import { useEffect, useState } from "react";
import { ArrowRight, Bug, CheckCircle2 } from "lucide-react";
import type { MessageKey, Translator } from "@manga/i18n";
import { attempt, isContextDebugEnabled, setDeveloperMode, watchDeveloperMode, type HostState } from "../../lib/api.ts";
import type { SettingsPageId } from "../../lib/shell-model.ts";
import { SettingsPage, SettingsRow, SettingsSection } from "./rows.tsx";
import "../../styles-settings-data.css";

type Job = { id: string; kind: string; stage: string; status: string };
export type MigrationPlan = { handle: string; checkpointId: string; copies: Array<{ partition: string; bytes: number; target: string }> };

const RECOVERY_KINDS = new Set(["location-migrate", "package-import"]);
const RECOVERY_STAGES = new Set(["planned", "copy", "verify", "switch", "done"]);
const RECOVERY_STATUSES = new Set(["planned", "running", "interrupted", "failed", "needs-review", "succeeded", "rolled-back"]);

const recoveryKindLabel = (t: Translator["t"], kind: string) => (
  RECOVERY_KINDS.has(kind) ? t(`general.recovery.kind.${kind}` as MessageKey) : t("general.recovery.kind.other")
);
const recoveryStageLabel = (t: Translator["t"], stage: string) => (
  RECOVERY_STAGES.has(stage) ? t(`general.recovery.stage.${stage}` as MessageKey) : t("general.recovery.stage.other")
);
const recoveryStatusLabel = (t: Translator["t"], status: string) => (
  RECOVERY_STATUSES.has(status) ? t(`general.recovery.status.${status}` as MessageKey) : t("general.recovery.status.other")
);

function recoveryStatusChip(status: string): string {
  if (status === "failed" || status === "interrupted") return "chip chip-danger";
  if (status === "needs-review") return "chip chip-warn";
  if (status === "succeeded") return "chip chip-success";
  if (status === "running") return "chip chip-accent";
  return "chip chip-neutral";
}

/** What the window's close button does (A-136), where the window has a tray icon: into the tray (the default), or out of MANGA. */
function CloseButtonRow(props: { t: Translator["t"] }) {
  const { t } = props;
  const [toTray, setToTray] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void attempt<{ window?: { closeToTray?: boolean } }>("settings.getShell").then((result) => {
      if (live) setToTray(result.ok ? result.value.window?.closeToTray ?? true : true);
    });
    return () => { live = false; };
  }, []);
  const choose = async (next: boolean) => {
    const before = toTray;
    setToTray(next);
    const result = await attempt("settings.setShell", { window: { closeToTray: next } });
    if (!result.ok) setToTray(before);
  };
  return (
    <SettingsRow label={t("general.closeButton")} hint={t("general.closeButtonHint")} htmlFor="general-close-button">
      <select id="general-close-button" data-testid="general-close-button" value={toTray === false ? "quit" : "tray"} disabled={toTray === null} onChange={(event) => void choose(event.target.value === "tray")}>
        <option value="tray">{t("general.closeToTray")}</option>
        <option value="quit">{t("general.closeQuits")}</option>
      </select>
    </SettingsRow>
  );
}

/**
 * General: window behavior (close-to-tray), startup and language, a shortcut to Data Locations & Migration under Storage,
 * and background crash recovery jobs.
 */
export function GeneralPage(props: {
  i18n: Translator;
  host: HostState;
  settings: Record<string, unknown> | null;
  onRollbackRecovery: () => void;
  onRecoverJobs: () => void;
  onGoto: (page: SettingsPageId) => void;
}) {
  const { i18n, host } = props;
  const t = i18n.t;
  const developer = useExternalStore(watchDeveloperMode, () => isContextDebugEnabled(host));
  const jobs = (props.settings?.recoveryJobs as Job[] | undefined) ?? [];

  return (
    <SettingsPage id="general" title={t("settings.page.general")}>
      {host.tray ? (
        <SettingsSection title={t("general.window")} testId="general-window">
          <CloseButtonRow t={t} />
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("general.startup")} testId="general-startup">
        <SettingsRow label={t("general.startupScan")} hint={t("general.startupScanHint")}>
          <button type="button" className="secondary-button btn-sm sd-shortcut-btn" data-testid="general-goto-library" onClick={() => props.onGoto("library")}>
            <span>{t("general.gotoLibrary")}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </SettingsRow>
        <SettingsRow label={t("general.language")} hint={t("general.languageHint")} htmlFor="general-language">
          <span className="chip chip-neutral">{t("general.languageCurrentOnly")}</span>
          <select id="general-language" data-testid="general-language" value={i18n.locale} disabled>
            <option value="zh-CN">{t("general.languageZh")}</option>
            <option value="qps-ploc">{t("general.languagePseudo")}</option>
          </select>
        </SettingsRow>
        <SettingsRow label={t("general.locationShortcut")} hint={t("general.locationShortcutHint")}>
          <button type="button" className="secondary-button btn-sm sd-shortcut-btn" data-testid="general-goto-storage" onClick={() => props.onGoto("storage")}>
            <span>{t("general.gotoStorage")}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t("debug.developer")}>
        <SettingsRow label={t("debug.open")} hint={t("debug.developerHint")} htmlFor="developer-mode">
          <Bug size={17} aria-hidden="true" />
          <input id="developer-mode" type="checkbox" role="switch" checked={developer} onChange={event => setDeveloperMode(event.target.checked)} />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("settings.recoveryJobs")} testId="general-recovery">
        {jobs.length === 0 ? (
          <p className="sd-recovery-empty" role="status">
            <CheckCircle2 size={15} className="sd-inline-icon" aria-hidden="true" />
            <span>{t("settings.recoveryNone")}</span>
          </p>
        ) : (
          <>
            <ul className="sd-recovery-list">
              {jobs.map((job) => (
                <li key={job.id} className="sd-recovery-item">
                  <span className="sd-recovery-item-main">
                    <span>{recoveryKindLabel(t, job.kind)}</span>
                    <span className="detail-muted">{recoveryStageLabel(t, job.stage)}</span>
                  </span>
                  <span className={recoveryStatusChip(job.status)}>{recoveryStatusLabel(t, job.status)}</span>
                </li>
              ))}
            </ul>
            <div className="settings-card-footer">
              <button type="button" className="primary-button btn-sm" onClick={props.onRecoverJobs}>{t("settings.recoveryResume")}</button>
              <button type="button" className="danger-outline-button btn-sm" onClick={props.onRollbackRecovery}>{t("settings.recoveryRollback")}</button>
            </div>
          </>
        )}
      </SettingsSection>
    </SettingsPage>
  );
}
