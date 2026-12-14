import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Download, PackagePlus, Puzzle, ShieldAlert } from "lucide-react";
import type { MessageKey, Translator } from "@manga/i18n";
import { useAsyncGuard } from "../../hooks/use-async-guard.ts";
import { attempt, type CommandError } from "../../lib/api.ts";
import {
  bytesLabel, canEnable, pluginReasonKey,
  type BundledPluginView, type PluginInspectionView, type PluginLeftoverView, type PluginListView, type PluginPermission, type PluginStateView, type PluginTrustView, type PluginView, type TrustedKeyView,
} from "../../lib/plugin-model.ts";
import { AddKeyDialog, DeleteDataDialog, InstallDialog, LabeledCodeText, PermissionName, RemoveKeyDialog, UninstallDialog } from "./plugin-dialogs.tsx";
import { SettingsEmpty, SettingsPage, SettingsRow, SettingsSection } from "./rows.tsx";
import "../../styles-settings-data.css";

type T = Translator["t"];
type Source = { pathHandle: string } | { bundledId: string };
type Install = { source: Source; inspection: PluginInspectionView };

function stateChipClass(state: PluginStateView): string {
  if (state === "running" || state === "enabled") return "chip chip-success";
  if (state === "starting") return "chip chip-accent";
  if (state === "failed" || state === "untrusted" || state === "incompatible") return "chip chip-danger";
  return "chip chip-neutral";
}

function trustChipClass(trust: PluginTrustView): string {
  if (trust === "first-party") return "chip chip-accent";
  if (trust === "unknown") return "chip chip-danger";
  return "chip chip-neutral";
}

/**
 * The plugin page (PLUG-04): what is installed with who made it, which version, what it may do and whether it is running; installing from a file
 * or from what the application carries, after the signature is checked and the permissions are confirmed; upgrading, going back, turning off and
 * uninstalling; what an uninstalled plugin left; and the publishers whose signatures are trusted.
 */
export function PluginsPage(props: {
  t: T;
  formatDate: (value: string) => string;
  /** Called when what is installed or enabled changed, so the parts of the interface a plugin turns on follow. */
  onModulesChanged: () => Promise<void> | void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const { t } = props;
  const [list, setList] = useState<PluginListView | null>(null);
  const [bundled, setBundled] = useState<BundledPluginView[]>([]);
  const [keys, setKeys] = useState<TrustedKeyView[]>([]);
  const [busy, setBusy] = useState(false);
  const [install, setInstall] = useState<Install | null>(null);
  const [uninstall, setUninstall] = useState<PluginView | null>(null);
  const [dropData, setDropData] = useState<PluginLeftoverView | null>(null);
  const [addKey, setAddKey] = useState(false);
  const [removeKey, setRemoveKey] = useState<TrustedKeyView | null>(null);
  const guard = useAsyncGuard();
  const callbacksRef = useRef({ onModulesChanged: props.onModulesChanged, onError: props.onError, onNotice: props.onNotice });
  callbacksRef.current = { onModulesChanged: props.onModulesChanged, onError: props.onError, onNotice: props.onNotice };

  const load = useCallback(async () => {
    const mine = guard.next();
    const [plugins, offered, trusted] = await Promise.all([
      attempt<PluginListView>("plugin.list", {}),
      attempt<{ bundled: BundledPluginView[] }>("plugin.bundled", {}),
      attempt<{ keys: TrustedKeyView[] }>("plugin.trust.list", {}),
    ]);
    if (!guard.isCurrent(mine)) return;
    if (!plugins.ok) { callbacksRef.current.onError(plugins.error.message); return; }
    setList(plugins.value);
    if (offered.ok) setBundled(offered.value.bundled);
    if (trusted.ok) setKeys(trusted.value.keys);
  }, [guard]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const off = window.manga.onNotice?.((notice) => {
      if (notice.topic !== "plugin.changed") return;
      void load();
      void callbacksRef.current.onModulesChanged();
    });
    return () => { off?.(); };
  }, [load]);

  const failure = (error: CommandError): string => {
    const key = pluginReasonKey(error);
    return key ? t(key) : error.message;
  };

  async function run<R>(commandId: string, input: Record<string, unknown>): Promise<{ ok: true; value: R } | { ok: false }> {
    if (busy) return { ok: false };
    setBusy(true);
    const result = await attempt<R>(commandId, input);
    if (!guard.isAlive()) return { ok: false };
    setBusy(false);
    if (!result.ok) { callbacksRef.current.onError(failure(result.error)); await load(); return { ok: false }; }
    await load();
    await callbacksRef.current.onModulesChanged();
    return { ok: true, value: result.value };
  }

  async function chooseFile() {
    if (busy) return;
    if (!window.manga.pick) { callbacksRef.current.onError(t("plugins.unavailable")); return; }
    const picked = await window.manga.pick({ mode: "file", filter: "plugin" });
    if (!picked || !guard.isAlive()) return;
    await inspect({ pathHandle: picked.pathHandle });
  }

  async function inspect(source: Source) {
    if (busy) return;
    setBusy(true);
    const result = await attempt<PluginInspectionView>("plugin.inspect", source);
    if (!guard.isAlive()) return;
    setBusy(false);
    if (!result.ok) { callbacksRef.current.onError(failure(result.error)); return; }
    setInstall({ source, inspection: result.value });
  }

  async function doInstall(grant: PluginPermission[], enable: boolean) {
    if (!install) return;
    const upgrade = install.inspection.action === "upgrade";
    const name = install.inspection.manifest.name;
    const result = await run<{ enabled: boolean; error: string | null; rolledBack: boolean }>("plugin.install", { ...install.source, grant, enable });
    if (!result.ok) { setInstall(null); return; }
    setInstall(null);
    const value = result.value;
    if (value.rolledBack) props.onNotice(t("plugins.notice.rolledBack"));
    else if (value.error) props.onNotice(t("plugins.notice.installedFailed", { message: value.error }));
    else props.onNotice(t(upgrade ? "plugins.notice.upgraded" : value.enabled ? "plugins.notice.installedRunning" : "plugins.notice.installed", { name }));
  }

  async function toggle(plugin: PluginView) {
    const result = await run(plugin.enabled ? "plugin.disable" : "plugin.enable", { pluginId: plugin.id });
    if (result.ok) props.onNotice(t(plugin.enabled ? "plugins.notice.disabled" : "plugins.notice.enabled", { name: plugin.name }));
  }

  async function rollback(plugin: PluginView) {
    const result = await run("plugin.rollback", { pluginId: plugin.id });
    if (result.ok) props.onNotice(t("plugins.notice.rollback", { name: plugin.name, version: plugin.previousVersion ?? "" }));
  }

  async function doUninstall(plugin: PluginView, deleteData: boolean) {
    const result = await run<{ keptData: boolean }>("plugin.uninstall", { pluginId: plugin.id, deleteData });
    setUninstall(null);
    if (result.ok) props.onNotice(t(result.value.keptData ? "plugins.notice.uninstalledKept" : "plugins.notice.uninstalled", { name: plugin.name }));
  }

  async function exportData(pluginId: string) {
    if (!window.manga.pick) { props.onError(t("plugins.unavailable")); return; }
    const folder = await window.manga.pick({ mode: "directory" });
    if (!folder) return;
    const result = await run<{ fileName: string }>("plugin.exportData", { pluginId, pathHandle: folder.pathHandle });
    if (result.ok) props.onNotice(t("plugins.notice.exported", { file: result.value.fileName }));
  }

  async function doDeleteData(item: PluginLeftoverView) {
    const result = await run("plugin.deleteData", { pluginId: item.pluginId });
    setDropData(null);
    if (result.ok) props.onNotice(t("plugins.notice.dataDeleted"));
  }

  async function doAddKey(publicKey: string, label: string) {
    const result = await run("plugin.trust.add", { publicKey, label });
    if (result.ok) { setAddKey(false); props.onNotice(t("plugins.notice.keyAdded", { label })); }
  }

  async function doRemoveKey(key: TrustedKeyView) {
    const result = await run("plugin.trust.remove", { keyId: key.keyId });
    setRemoveKey(null);
    if (result.ok) props.onNotice(t("plugins.notice.keyRemoved", { label: key.label }));
  }

  const plugins = list?.plugins ?? [];
  const leftovers = list?.leftovers ?? [];
  const title = t("plugins.title");
  if (!list) return <SettingsPage id="plugins" title={title} hint={t("plugins.hint")}><SettingsEmpty text={t("status.loading")} testId="plugins-loading" /></SettingsPage>;

  return (
    <SettingsPage id="plugins" title={title} hint={t("plugins.hint")}>
      <div className="settings-callout settings-callout-info sd-plugins-note" data-testid="plugins-trust-note">
        <ShieldAlert size={16} className="sd-inline-icon" aria-hidden="true" />
        <span>{t("plugins.trustNote")}</span>
      </div>

      <SettingsSection
        title={t("plugins.section.installed")}
        testId="plugins-installed"
        bare
        actions={
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid="plugins-from-file"
            title={t("plugins.fromFileHint")}
            disabled={busy}
            onClick={() => void chooseFile()}
          >
            <PackagePlus size={14} aria-hidden="true" />
            <span>{t("plugins.fromFile")}</span>
          </button>
        }
      >
        {plugins.length === 0 ? (
          <p className="sd-lib-empty-card" role="status" data-testid="plugins-none">{t("plugins.none")}</p>
        ) : (
          <div className="sd-plugin-stack">
            {plugins.map((plugin) => (
              <PluginRow
                key={plugin.id}
                t={t}
                plugin={plugin}
                busy={busy}
                onToggle={() => void toggle(plugin)}
                onUpgrade={() => void chooseFile()}
                onRollback={() => void rollback(plugin)}
                onUninstall={() => setUninstall(plugin)}
              />
            ))}
          </div>
        )}
      </SettingsSection>

      <SettingsSection title={t("plugins.section.bundled")} hint={t("plugins.section.bundledHint")} testId="plugins-bundled">
        {bundled.length === 0 ? (
          <p className="sd-recovery-empty" role="status" data-testid="plugins-bundled-none">{t("plugins.bundledNone")}</p>
        ) : bundled.map((item) => {
          const isCurrent = item.installed && item.installedVersion === item.version;
          return (
            <SettingsRow key={item.id} label={item.name} hint={item.description} testId={`plugin-bundled-${item.id}`}>
              <span className="sd-bundled-meta">{t("plugins.meta", { version: item.version, publisher: item.publisher.name })}</span>
              {isCurrent ? <span className="chip chip-success" data-testid={`plugin-bundled-${item.id}-installed`}>{t("plugins.installedChip")}</span> : null}
              <button type="button" className="secondary-button btn-sm" data-testid={`plugin-bundled-${item.id}-install`} disabled={busy || isCurrent} onClick={() => void inspect({ bundledId: item.id })}>
                <Download size={13} aria-hidden="true" />
                <span>{t("plugins.install")}</span>
              </button>
            </SettingsRow>
          );
        })}
      </SettingsSection>

      {leftovers.length ? (
        <SettingsSection title={t("plugins.section.leftovers")} hint={t("plugins.section.leftoversHint")} testId="plugins-leftovers">
          {leftovers.map((item) => (
            <SettingsRow key={item.pluginId} label={item.name} hint={`${bytesLabel(item.bytes)} · ${props.formatDate(item.uninstalledAt)}`} testId={`plugin-left-${item.pluginId}`}>
              <button type="button" className="secondary-button btn-sm" data-testid={`plugin-left-${item.pluginId}-export`} disabled={busy || item.bytes === 0} onClick={() => void exportData(item.pluginId)}>{t("plugins.export")}</button>
              <button type="button" className="danger-outline-button btn-sm" data-testid={`plugin-left-${item.pluginId}-delete`} disabled={busy} onClick={() => setDropData(item)}>{t("plugins.deleteData")}</button>
            </SettingsRow>
          ))}
        </SettingsSection>
      ) : null}

      <SettingsSection
        title={t("plugins.section.keys")}
        hint={t("plugins.section.keysHint")}
        testId="plugins-keys"
        actions={<button type="button" className="secondary-button btn-sm" data-testid="plugins-key-add" disabled={busy} onClick={() => setAddKey(true)}>{t("plugins.keys.add")}</button>}
      >
        {keys.map((key) => (
          <div key={key.keyId} className="settings-row" data-testid={`plugin-key-${key.keyId}`}>
            <div className="settings-row-text">
              <div className="sd-badge-row">
                <span className="settings-row-name">{key.label}</span>
                <span className={key.trust === "user" ? "chip chip-neutral" : "chip chip-accent"}>{t(key.trust === "user" ? "plugins.keys.user" : "plugins.keys.firstParty")}</span>
              </div>
              <span className="sd-key-meta">
                <LabeledCodeText
                  text={t("plugins.keys.fingerprint", { fingerprint: key.fingerprint })}
                  code={key.fingerprint}
                  codeClassName="sd-key-fingerprint"
                />
                {key.addedAt ? ` · ${t("plugins.keys.addedAt", { date: props.formatDate(key.addedAt) })}` : ""}
              </span>
            </div>
            {key.trust === "user" ? (
              <div className="settings-row-control">
                <button type="button" className="danger-outline-button btn-sm" data-testid={`plugin-key-${key.keyId}-remove`} disabled={busy} onClick={() => setRemoveKey(key)}>{t("plugins.keys.remove")}</button>
              </div>
            ) : null}
          </div>
        ))}
      </SettingsSection>

      {install ? <InstallDialog t={t} inspection={install.inspection} busy={busy} onCancel={() => { if (!busy) setInstall(null); }} onInstall={(grant, enable) => void doInstall(grant, enable)} /> : null}
      {uninstall ? <UninstallDialog t={t} plugin={uninstall} busy={busy} hasData={uninstall.dataBytes > 0} onCancel={() => { if (!busy) setUninstall(null); }} onUninstall={(drop) => void doUninstall(uninstall, drop)} /> : null}
      {dropData ? <DeleteDataDialog t={t} name={dropData.name} busy={busy} onCancel={() => { if (!busy) setDropData(null); }} onDelete={() => void doDeleteData(dropData)} /> : null}
      {addKey ? <AddKeyDialog t={t} busy={busy} onCancel={() => { if (!busy) setAddKey(false); }} onAdd={(publicKey, label) => void doAddKey(publicKey, label)} /> : null}
      {removeKey ? <RemoveKeyDialog t={t} trusted={removeKey} busy={busy} onCancel={() => { if (!busy) setRemoveKey(null); }} onRemove={() => void doRemoveKey(removeKey)} /> : null}
    </SettingsPage>
  );
}

/** One installed plugin: who made it, which version, what it may do, and what state it is in; and what can be done to it. */
function PluginRow(props: { t: T; plugin: PluginView; busy: boolean; onToggle: () => void; onUpgrade: () => void; onRollback: () => void; onUninstall: () => void }) {
  const { t, plugin } = props;
  const enableable = !plugin.enabled && canEnable(plugin);
  return (
    <article className="sd-plugin-card" data-testid={`plugin-${plugin.id}`} data-state={plugin.state} data-trust={plugin.trust}>
      <header className="sd-plugin-head">
        <span className="sd-plugin-icon"><Puzzle size={15} aria-hidden="true" /></span>
        <h4 data-testid={`plugin-${plugin.id}-name`}>{plugin.name}</h4>
        <span className={stateChipClass(plugin.state)} data-testid={`plugin-${plugin.id}-state`}>{t(`plugins.state.${plugin.state}` as MessageKey)}</span>
        <span className={trustChipClass(plugin.trust)} data-testid={`plugin-${plugin.id}-trust`}>{t(`plugins.trust.${plugin.trust}` as MessageKey)}</span>
      </header>
      <p className="sd-plugin-meta" data-testid={`plugin-${plugin.id}-meta`}>{t("plugins.meta", { version: plugin.version, publisher: plugin.publisher.name })}</p>
      {plugin.description ? <p className="sd-plugin-desc">{plugin.description}</p> : null}
      <div className="sd-plugin-perms" data-testid={`plugin-${plugin.id}-permissions`}>
        <span>{t("plugins.permissions")}：</span>
        {plugin.permissions.length ? plugin.permissions.map((permission) => (
          <span key={permission} className="chip chip-neutral" data-granted={plugin.granted.includes(permission) ? "yes" : "no"}>
            <PermissionName t={t} permission={permission} />
          </span>
        )) : <span>{t("plugins.noPermissions")}</span>}
        <span className="chip chip-neutral">{t(plugin.executable ? "plugins.runs" : "plugins.declaresOnly")}</span>
        {plugin.dataBytes > 0 ? <span className="chip chip-neutral">{t("plugins.dataSize", { size: bytesLabel(plugin.dataBytes) })}</span> : null}
      </div>
      {plugin.error ? (
        <div className="settings-callout settings-callout-danger" role="alert" data-testid={`plugin-${plugin.id}-error`}>
          <AlertCircle size={15} className="sd-inline-icon" aria-hidden="true" />
          <span>{t("plugins.error", { message: plugin.error })}</span>
        </div>
      ) : null}
      <div className="sd-plugin-actions">
        <button type="button" className={`${enableable ? "primary-button" : "secondary-button"} btn-sm`} data-testid={`plugin-${plugin.id}-toggle`} disabled={props.busy || (!plugin.enabled && !canEnable(plugin))} onClick={props.onToggle}>
          {t(plugin.enabled ? "plugins.disable" : "plugins.enable")}
        </button>
        <button type="button" className="secondary-button btn-sm" data-testid={`plugin-${plugin.id}-upgrade`} disabled={props.busy} onClick={props.onUpgrade}>{t("plugins.upgrade")}</button>
        {plugin.previousVersion ? (
          <button type="button" className="secondary-button btn-sm" data-testid={`plugin-${plugin.id}-rollback`} disabled={props.busy} onClick={props.onRollback}>{t("plugins.rollback", { version: plugin.previousVersion })}</button>
        ) : null}
        <button type="button" className="danger-outline-button btn-sm sd-plugin-uninstall" data-testid={`plugin-${plugin.id}-uninstall`} disabled={props.busy} onClick={props.onUninstall}>{t("plugins.uninstall")}</button>
      </div>
    </article>
  );
}
