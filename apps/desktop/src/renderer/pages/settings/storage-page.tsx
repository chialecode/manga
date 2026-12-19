import { useState } from "react";
import { AlertTriangle, FolderSymlink } from "lucide-react";
import type { MessageKey, Translator } from "@manga/i18n";
import type { PackageFlow, PackageStrategy } from "../../hooks/use-package.ts";
import type { HostState } from "../../lib/api.ts";
import { formatBytes } from "../../lib/format.ts";
import type { SettingsPageId } from "../../lib/shell-model.ts";
import { InventoryPane } from "../inventory-pane.tsx";
import type { MigrationPlan } from "./general-page.tsx";
import { CopyPathButton, LocationGroups } from "./location-groups.tsx";
import { SettingsPage, SettingsRow, SettingsSection } from "./rows.tsx";
import "../../styles-settings-data.css";

type T = Translator["t"];

const KNOWN_PARTITIONS = new Set(["data", "backups", "logs", "cache", "runtime", "works", "projects", "attachments", "resources", "exports", "downloads"]);
const KNOWN_CHANNELS = new Set(["release", "development", "test"]);
const CONFLICT_KINDS = new Set(["work", "resource", "object", "anchor", "ref", "capture", "screenshot", "progress", "resource_revision", "bookmark", "project"]);

const partitionLabel = (t: T, partition: string) => (
  KNOWN_PARTITIONS.has(partition) ? t(`general.partition.${partition}` as MessageKey) : t("general.partition.other")
);
const channelLabel = (t: T, channel: string) => (
  KNOWN_CHANNELS.has(channel) ? t(`app.channel.${channel}` as MessageKey) : channel
);
const channelChipClass = (channel: string) => (
  channel === "release" ? "chip chip-accent" : channel === "development" ? "chip chip-warn" : "chip chip-neutral"
);
const conflictKindLabel = (t: T, kind: string) => (
  CONFLICT_KINDS.has(kind) ? t(`package.conflict.kind.${kind}` as MessageKey) : t("package.conflict.kind.other")
);

function PackagePreviewPanel(props: { t: T; pkg: PackageFlow }) {
  const { t, pkg } = props;
  const preview = pkg.preview;
  if (!preview) return null;
  return (
    <section className="sd-pkg-panel" data-testid="package-preview-panel" data-empty={preview.empty ? "true" : "false"}>
      <div className="sd-pkg-head">
        <h4>{t("settings.packagePreview")}</h4>
        <p className="sd-pkg-summary" data-testid="package-summary">
          {t("settings.packageSummary", { works: preview.counts.works ?? 0, notes: preview.counts.notes ?? 0, recordings: preview.counts.recordings ?? 0, screenshots: preview.counts.screenshots ?? 0, attachments: preview.counts.attachments ?? 0 })}
        </p>
      </div>
      <div className={`settings-callout ${preview.empty ? "settings-callout-success" : "settings-callout-warn"}`}>
        <span>{preview.empty ? t("settings.packageEmpty") : t("settings.packageConflicts", { count: preview.conflicts.length })}</span>
      </div>
      {preview.counts.matchingResources ? (
        <p className="settings-callout settings-callout-warn">{t("settings.packageMatchingResources", { count: preview.counts.matchingResources })}</p>
      ) : null}
      {preview.conflicts.length ? (
        <ul className="sd-pkg-conflicts" data-testid="package-conflicts">
          {preview.conflicts.map((conflict) => (
            <li key={`${conflict.kind}-${conflict.id}`} className="sd-pkg-conflict-row">
              <span className="sd-pkg-conflict-info">
                <span className="chip chip-neutral">{conflictKindLabel(t, conflict.kind)}</span>
                <span>{conflict.label}</span>
                <span className="detail-muted">{t("package.conflict.reason.exists")}</span>
              </span>
              <select
                aria-label={`${conflict.label} · ${t("package.decisions")}`}
                data-testid={`package-decision-${conflict.kind}-${conflict.id}`}
                value={pkg.decisions[`${conflict.kind}:${conflict.id}`] ?? ""}
                onChange={(event) => pkg.decide(conflict.kind, conflict.id, (event.target.value || null) as PackageStrategy | null)}
              >
                <option value="">{t("package.rowDefault")}</option>
                <option value="skip">{t("settings.strategySkip")}</option>
                <option value="replace">{t("settings.strategyReplace")}</option>
                <option value="duplicate">{t("settings.strategyDuplicate")}</option>
              </select>
            </li>
          ))}
        </ul>
      ) : null}
      {preview.counts.unavailableScreenshots ? (
        <p className="settings-callout settings-callout-warn">{t("settings.packageUnavailableScreenshots", { count: preview.counts.unavailableScreenshots })}</p>
      ) : null}
      {preview.missingAttachments.length ? (
        <div className="settings-callout settings-callout-warn" data-testid="package-missing">
          <span>{t("settings.packageMissing", { count: preview.missingAttachments.length })}</span>
        </div>
      ) : null}
      <label className="sd-pkg-strategy-row">
        <span className="sd-pkg-strategy-label">{t("settings.packageStrategy")}</span>
        <select data-testid="package-strategy" value={pkg.strategy} onChange={(event) => pkg.setStrategy(event.target.value as PackageStrategy)}>
          <option value="skip">{t("settings.strategySkip")}</option>
          <option value="replace">{t("settings.strategyReplace")}</option>
          <option value="duplicate">{t("settings.strategyDuplicate")}</option>
        </select>
      </label>
      <div className="sd-pkg-footer">
        <button type="button" className="secondary-button" data-testid="package-cancel" onClick={pkg.cancel}>{t("settings.migrationCancel")}</button>
        <button type="button" className="primary-button" data-testid="package-apply" onClick={() => void pkg.applyImport()}>{t("settings.packageApply")}</button>
      </div>
    </section>
  );
}

/**
 * Storage and backup: (1) where the data lives and moving it (with legacy cleanup and migration plan),
 * (2) data package backup export/import, and (3) the resource overview with counts, disk sizes and checks.
 */
export function StoragePage(props: {
  i18n: Translator;
  host?: HostState;
  settings?: Record<string, unknown> | null;
  migration?: MigrationPlan | null;
  inventory: Record<string, unknown> | null;
  pkg: PackageFlow;
  onScan: () => void;
  onCancelScan: () => void;
  onReveal: (id: string) => void;
  onRepair: (id: string) => void;
  onOpenCategory: (category: "comic" | "video") => void;
  onChooseLocation?: () => void;
  onPointerLocation?: () => void;
  onIndexedRoot?: () => void;
  onApplyMigration?: () => void;
  onCancelMigration?: () => void;
  /** Deletes the application data an upgrade left at the old place; resolves to an error message, or null. */
  onCleanLegacy?: () => Promise<string | null>;
  onGoto?: (page: SettingsPageId) => void;
}) {
  const { i18n, host, migration, pkg } = props;
  const t = i18n.t;
  const legacy = props.settings?.legacyLocation as { root: string; bytes: number; cleaned: boolean } | null | undefined;
  const [confirming, setConfirming] = useState(false);
  const [cleanError, setCleanError] = useState("");
  const migrationTotalBytes = migration ? migration.copies.reduce((sum, copy) => sum + copy.bytes, 0) : 0;

  return (
    <SettingsPage id="storage" title={t("settings.page.storage")} hint={t("storage.hint")} wide>
      {host ? (
        <SettingsSection title={t("general.location")} hint={t("general.locationHint")} testId="general-location">
          <SettingsRow label={t("setup.channel")}>
            <span className={channelChipClass(host.layout.channel)} data-testid="general-channel">{channelLabel(t, host.layout.channel)}</span>
          </SettingsRow>
          <SettingsRow label={t("setup.pointer")}>
            <span className="sd-path-wrap">
              <span className="settings-path sd-path-code" title={host.layout.pointerPath} data-testid="general-pointer">{host.layout.pointerPath}</span>
              <CopyPathButton t={t} value={host.layout.pointerPath} testId="general-pointer-copy" />
            </span>
          </SettingsRow>
          <LocationGroups t={t} layout={host.layout} />
          {legacy && !legacy.cleaned ? (
            <div className="sd-legacy-block" data-testid="general-legacy">
              <div className="sd-legacy-top">
                <div className="sd-legacy-info">
                  <AlertTriangle size={16} className="sd-legacy-icon" aria-hidden="true" />
                  <div className="sd-legacy-text">
                    <span className="sd-legacy-title">{t("general.legacy")}</span>
                    <span className="sd-legacy-hint">{t("general.legacyHint", { root: legacy.root, size: i18n.formatNumber(Math.round(legacy.bytes / 1024 / 1024)) })}</span>
                  </div>
                </div>
                {!confirming ? (
                  <button type="button" className="danger-outline-button btn-sm" data-testid="general-legacy-clean" onClick={() => setConfirming(true)}>
                    {t("general.legacyClean")}
                  </button>
                ) : null}
              </div>
              {confirming ? (
                <div className="settings-inline-confirm" role="alertdialog" aria-label={t("general.legacyAsk")} data-testid="general-legacy-confirm">
                  <span>{t("general.legacyAsk")}</span>
                  <div className="settings-inline-confirm-actions">
                    <button type="button" className="secondary-button btn-sm" onClick={() => setConfirming(false)}>{t("chat.cancel")}</button>
                    <button
                      type="button"
                      className="danger-button btn-sm"
                      data-testid="general-legacy-clean-confirm"
                      onClick={() => {
                        setConfirming(false);
                        void props.onCleanLegacy?.().then((error) => setCleanError(error ?? ""));
                      }}
                    >
                      {t("general.legacyConfirm")}
                    </button>
                  </div>
                </div>
              ) : null}
              {cleanError ? (
                <div className="settings-callout settings-callout-danger" role="alert">
                  <span>{cleanError}</span>
                </div>
              ) : null}
            </div>
          ) : null}
          {props.onChooseLocation ? (
            <SettingsRow label={t("general.move")} hint={t("general.moveHint")}>
              <button type="button" className="secondary-button btn-sm" data-testid="general-move" onClick={props.onChooseLocation}>
                <FolderSymlink size={14} aria-hidden="true" />
                <span>{t("settings.chooseDirectory")}</span>
              </button>
            </SettingsRow>
          ) : null}
          {props.onPointerLocation ? (
            <SettingsRow label={t("general.pointerChange")} hint={t("general.pointerHint")}>
              <button type="button" className="secondary-button btn-sm" onClick={props.onPointerLocation}>{t("settings.choosePointer")}</button>
            </SettingsRow>
          ) : null}
          {props.onIndexedRoot ? (
            <SettingsRow label={t("general.indexed")} hint={t("general.indexedHint")}>
              <button type="button" className="secondary-button btn-sm" onClick={props.onIndexedRoot}>{t("settings.chooseIndexed")}</button>
            </SettingsRow>
          ) : null}
          {migration ? (
            <div className="sd-migration-wrap">
              <section role="region" aria-label={t("settings.migrationPlan")} className="sd-migration-card" data-testid="migration-plan">
                <h4>{t("settings.migrationPlan")}</h4>
                <p className="sd-migration-summary">{t("settings.migrationSummary", { count: migration.copies.length, bytes: formatBytes(migrationTotalBytes) })}</p>
                <ul className="sd-migration-list">
                  {migration.copies.map((copy) => (
                    <li key={copy.partition} className="sd-migration-item">
                      <span>{partitionLabel(t, copy.partition)}</span>
                      <span className="sd-migration-target" title={copy.target}>{copy.target}</span>
                      <span className="sd-migration-size">{formatBytes(copy.bytes)}</span>
                    </li>
                  ))}
                </ul>
                <div className="sd-migration-actions">
                  <button type="button" className="primary-button btn-sm" onClick={props.onApplyMigration}>{t("settings.migrationApply")}</button>
                  <button type="button" className="secondary-button btn-sm" onClick={props.onCancelMigration}>{t("settings.migrationCancel")}</button>
                </div>
              </section>
            </div>
          ) : null}
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("storage.backup")} hint={t("storage.backupHint")} testId="storage-backup">
        <SettingsRow label={t("storage.includeCovers")} hint={t("storage.includeCoversHint")} htmlFor="package-covers">
          <input id="package-covers" type="checkbox" role="switch" data-testid="package-covers" checked={pkg.includeCovers} disabled={pkg.exporting} onChange={(event) => pkg.setIncludeCovers(event.target.checked)} />
        </SettingsRow>
        <SettingsRow label={t("storage.export")} hint={t("storage.exportHint")}>
          {pkg.exporting ? (
            <>
              <span role="status" className="chip chip-accent" data-testid="package-exporting">{t("storage.exporting")}</span>
              <button type="button" className="secondary-button btn-sm" data-testid="package-export-cancel" onClick={() => void pkg.cancelExport()}>{t("storage.exportCancel")}</button>
            </>
          ) : (
            <button type="button" className="secondary-button btn-sm" data-testid="package-export" onClick={() => void pkg.exportPackage()}>{t("settings.packageExport")}</button>
          )}
        </SettingsRow>
        <SettingsRow label={t("storage.import")} hint={t("storage.importHint")}>
          <button type="button" className="secondary-button btn-sm" data-testid="package-preview" onClick={() => void pkg.previewPackage()}>{t("settings.packagePreview")}</button>
        </SettingsRow>
        <PackagePreviewPanel t={t} pkg={pkg} />
      </SettingsSection>

      <SettingsSection title={t("storage.overview")} testId="storage-overview" bare>
        <InventoryPane
          i18n={props.i18n}
          inventory={props.inventory}
          onScan={props.onScan}
          onCancel={props.onCancelScan}
          onReveal={props.onReveal}
          onRepair={props.onRepair}
          onOpenCategory={props.onOpenCategory}
        />
      </SettingsSection>
    </SettingsPage>
  );
}
