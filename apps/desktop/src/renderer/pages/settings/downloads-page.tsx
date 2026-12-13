import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_ACQUISITION_SETTINGS, isValidSocksProxyUrl, isValidTrackerUrl,
  type AcquisitionSettings, type AcquisitionSettingsPatch,
} from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import { asArray, attempt } from "../../lib/api.ts";
import { folderName, type LibraryPathOption } from "../../lib/download-model.ts";
import { SettingsEmpty, SettingsPage, SettingsRow, SettingsSection } from "./rows.tsx";

type T = Translator["t"];

const parseLines = (text: string): string[] =>
  text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);

function Switch(props: { id: string; label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <input
      id={props.id}
      type="checkbox"
      role="switch"
      data-testid={props.id}
      aria-label={props.label}
      checked={props.checked}
      disabled={props.disabled}
      onChange={(event) => props.onChange(event.target.checked)}
    />
  );
}

/**
 * Unified `设置 › 下载` page (ACQ-01—03): manages global download/upload speed limits, default library path,
 * concurrency queue limit, single-file auto-start, default seeding policy, built-in & custom trackers,
 * and network/proxy parameters for the built-in BitTorrent engine.
 */
export function SettingsDownloadsPage(props: {
  t: T;
  moduleOn: boolean;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const { t } = props;
  const [settings, setSettings] = useState<AcquisitionSettings>(DEFAULT_ACQUISITION_SETTINGS);
  const [builtInTrackers, setBuiltInTrackers] = useState(58);
  const [paths, setPaths] = useState<LibraryPathOption[]>([]);
  const [busy, setBusy] = useState(false);

  const [downDraft, setDownDraft] = useState("0");
  const [upDraft, setUpDraft] = useState("0");
  const [maxActiveDraft, setMaxActiveDraft] = useState(String(DEFAULT_ACQUISITION_SETTINGS.maxActiveDownloads));
  const [seedRatioDraft, setSeedRatioDraft] = useState(String(DEFAULT_ACQUISITION_SETTINGS.defaultSeedRatio));
  const [trackersDraft, setTrackersDraft] = useState("");
  const [trackersError, setTrackersError] = useState("");
  const [proxyDraft, setProxyDraft] = useState("");
  const [proxyError, setProxyError] = useState("");
  const [portDraft, setPortDraft] = useState("");
  const [portError, setPortError] = useState("");
  const [maxPeersDraft, setMaxPeersDraft] = useState(String(DEFAULT_ACQUISITION_SETTINGS.maxPeersPerTorrent));

  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const syncDrafts = useCallback((next: AcquisitionSettings) => {
    setSettings(next);
    setDownDraft(String(next.downKbps));
    setUpDraft(String(next.upKbps));
    setMaxActiveDraft(String(next.maxActiveDownloads));
    setSeedRatioDraft(String(next.defaultSeedRatio));
    setTrackersDraft(next.customTrackers.join("\n"));
    setProxyDraft(next.socksProxyUrl ?? "");
    setPortDraft(next.listenPort === null ? "" : String(next.listenPort));
    setMaxPeersDraft(String(next.maxPeersPerTorrent));
  }, []);

  const load = useCallback(async () => {
    if (!props.moduleOn) return;
    const [cfg, lib] = await Promise.all([
      attempt<{ settings: AcquisitionSettings; builtInTrackerCount?: number }>("acquisition.getSettings", {}),
      attempt<{ paths: LibraryPathOption[] }>("library.paths.list", {}),
    ]);
    if (!alive.current) return;
    if (cfg.ok && cfg.value?.settings) {
      syncDrafts(cfg.value.settings);
      if (typeof cfg.value.builtInTrackerCount === "number") setBuiltInTrackers(cfg.value.builtInTrackerCount);
    }
    if (lib.ok) setPaths(asArray<LibraryPathOption>(lib.value.paths));
  }, [props.moduleOn, syncDrafts]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!props.moduleOn) return;
    const off = window.manga?.onNotice?.((notice) => {
      if (notice.topic === "acquisition.settingsChanged") {
        syncDrafts(notice.payload.settings);
      }
    });
    return () => { off?.(); };
  }, [props.moduleOn, syncDrafts]);

  const savePatch = async (patch: AcquisitionSettingsPatch) => {
    setBusy(true);
    const result = await attempt<{ settings: AcquisitionSettings; restarted: boolean; restartError?: string }>("acquisition.updateSettings", patch);
    if (!alive.current) return;
    setBusy(false);
    if (!result.ok) {
      props.onError(result.error.message);
      syncDrafts(settings);
      return;
    }
    syncDrafts(result.value.settings);
    if (result.value.restartError) {
      props.onError(t("dlsettings.savedRestartFailed", { message: result.value.restartError }));
      return;
    }
    props.onNotice(t(result.value.restarted ? "dlsettings.savedRestarted" : "dlsettings.saved"));
  };

  if (!props.moduleOn) {
    return (
      <SettingsPage id="downloads" title={t("dlsettings.title")}>
        <SettingsEmpty text={t("dlsettings.off")} testId="downloads-settings-off" />
      </SettingsPage>
    );
  }

  const commitInt = (raw: string, fallback: number, min: number, max: number, key: "downKbps" | "upKbps" | "maxActiveDownloads" | "maxPeersPerTorrent") => {
    const parsed = Number(raw.trim());
    const clamped = Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback;
    if (clamped !== settings[key]) void savePatch({ [key]: clamped });
    else syncDrafts(settings);
  };

  const commitSeedRatio = () => {
    const parsed = Number(seedRatioDraft.trim());
    const clamped = Number.isFinite(parsed) && parsed >= 0 ? Math.min(100, Math.round(parsed * 100) / 100) : settings.defaultSeedRatio;
    if (clamped !== settings.defaultSeedRatio) void savePatch({ defaultSeedRatio: clamped });
    else setSeedRatioDraft(String(settings.defaultSeedRatio));
  };

  const commitTrackers = () => {
    const list = parseLines(trackersDraft);
    const badIndex = list.findIndex((line) => !isValidTrackerUrl(line));
    if (badIndex >= 0) {
      setTrackersError(t("dlsettings.customTrackersInvalid", { line: badIndex + 1, value: list[badIndex]! }));
      return;
    }
    setTrackersError("");
    const deduped = [...new Set(list)];
    if (deduped.join("\n") !== settings.customTrackers.join("\n")) {
      void savePatch({ customTrackers: deduped });
    }
  };

  const commitProxy = () => {
    const trimmed = proxyDraft.trim();
    if (trimmed !== "" && !isValidSocksProxyUrl(trimmed)) {
      setProxyError(t("dlsettings.socksProxyInvalid"));
      return;
    }
    setProxyError("");
    const next = trimmed === "" ? null : trimmed;
    if (next !== settings.socksProxyUrl) void savePatch({ socksProxyUrl: next });
  };

  const commitPort = () => {
    const trimmed = portDraft.trim();
    if (trimmed === "") {
      setPortError("");
      if (settings.listenPort !== null) void savePatch({ listenPort: null });
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      setPortError(t("dlsettings.listenPortInvalid"));
      return;
    }
    setPortError("");
    if (parsed !== settings.listenPort) void savePatch({ listenPort: parsed });
  };

  const trackerCount = parseLines(trackersDraft).length;

  return (
    <SettingsPage id="downloads" title={t("dlsettings.title")} hint={t("dlsettings.lead")}>
      <SettingsSection title={t("dlsettings.section.queue")} testId="downloads-settings-queue">
        <SettingsRow label={t("dlsettings.defaultPath")} hint={t("dlsettings.defaultPathHint")} htmlFor="dlsettings-default-path">
          <select
            id="dlsettings-default-path"
            data-testid="dlsettings-default-path"
            disabled={busy}
            value={settings.defaultLibraryPathId ?? ""}
            onChange={(event) => void savePatch({ defaultLibraryPathId: event.target.value || null })}
          >
            <option value="">{t("dlsettings.defaultPathAuto")}</option>
            {paths.map((item) => (
              <option key={item.id} value={item.id} disabled={!item.reachable}>
                {folderName(item.path)} · {t(`shelf.kind.${item.mediaKind}` as "shelf.kind.novel")}
              </option>
            ))}
          </select>
        </SettingsRow>

        <SettingsRow label={t("dlsettings.maxActive")} hint={t("dlsettings.maxActiveHint")} htmlFor="dlsettings-max-active">
          <input
            id="dlsettings-max-active"
            data-testid="dlsettings-max-active"
            className="sdl-num-input"
            type="number"
            min={1}
            max={20}
            step={1}
            disabled={busy}
            value={maxActiveDraft}
            onChange={(event) => setMaxActiveDraft(event.target.value)}
            onBlur={() => commitInt(maxActiveDraft, settings.maxActiveDownloads, 1, 20, "maxActiveDownloads")}
          />
        </SettingsRow>

        <SettingsRow label={t("dlsettings.autoStartSingle")} hint={t("dlsettings.autoStartSingleHint")} htmlFor="dlsettings-auto-start">
          <Switch
            id="dlsettings-auto-start"
            label={t("dlsettings.autoStartSingle")}
            checked={settings.autoStartSingleFile}
            disabled={busy}
            onChange={(autoStartSingleFile) => void savePatch({ autoStartSingleFile })}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t("dlsettings.section.speed")} testId="downloads-settings-speed">
        <SettingsRow label={t("dlsettings.downKbps")} hint={t("dlsettings.downKbpsHint")} htmlFor="dlsettings-down-kbps">
          <input
            id="dlsettings-down-kbps"
            data-testid="dlsettings-down-kbps"
            className="sdl-num-input"
            type="number"
            min={0}
            max={1_000_000}
            step={64}
            disabled={busy}
            value={downDraft}
            onChange={(event) => setDownDraft(event.target.value)}
            onBlur={() => commitInt(downDraft, settings.downKbps, 0, 1_000_000, "downKbps")}
          />
        </SettingsRow>

        <SettingsRow label={t("dlsettings.upKbps")} hint={t("dlsettings.upKbpsHint")} htmlFor="dlsettings-up-kbps">
          <input
            id="dlsettings-up-kbps"
            data-testid="dlsettings-up-kbps"
            className="sdl-num-input"
            type="number"
            min={0}
            max={1_000_000}
            step={64}
            disabled={busy}
            value={upDraft}
            onChange={(event) => setUpDraft(event.target.value)}
            onBlur={() => commitInt(upDraft, settings.upKbps, 0, 1_000_000, "upKbps")}
          />
        </SettingsRow>

        <SettingsRow label={t("dlsettings.defaultSeeding")} hint={t("dlsettings.defaultSeedingHint")} htmlFor="dlsettings-default-seeding">
          <Switch
            id="dlsettings-default-seeding"
            label={t("dlsettings.defaultSeeding")}
            checked={settings.defaultSeedingEnabled}
            disabled={busy}
            onChange={(defaultSeedingEnabled) => void savePatch({ defaultSeedingEnabled })}
          />
        </SettingsRow>

        <SettingsRow label={t("dlsettings.defaultSeedRatio")} hint={t("dlsettings.defaultSeedRatioHint")} htmlFor="dlsettings-seed-ratio">
          <input
            id="dlsettings-seed-ratio"
            data-testid="dlsettings-seed-ratio"
            className="sdl-num-input"
            type="number"
            min={0}
            max={100}
            step={0.5}
            disabled={busy}
            value={seedRatioDraft}
            onChange={(event) => setSeedRatioDraft(event.target.value)}
            onBlur={commitSeedRatio}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t("dlsettings.section.trackers")} testId="downloads-settings-trackers">
        <SettingsRow
          label={t("dlsettings.useDefaultTrackers")}
          hint={t("dlsettings.useDefaultTrackersHint", { count: builtInTrackers })}
          htmlFor="dlsettings-use-default-trackers"
        >
          <Switch
            id="dlsettings-use-default-trackers"
            label={t("dlsettings.useDefaultTrackers")}
            checked={settings.useDefaultTrackers}
            disabled={busy}
            onChange={(useDefaultTrackers) => void savePatch({ useDefaultTrackers })}
          />
        </SettingsRow>

        <SettingsRow label={t("dlsettings.customTrackers")} hint={t("dlsettings.customTrackersHint")} htmlFor="dlsettings-custom-trackers" stacked>
          <div className="sdl-tracker-wrap">
            <div>
              <span className="chip chip-neutral" data-testid="dlsettings-custom-trackers-count">
                {t("dlsettings.trackerCount", { count: trackerCount })}
              </span>
            </div>
            <textarea
              id="dlsettings-custom-trackers"
              data-testid="dlsettings-custom-trackers"
              className="sdl-tracker-textarea"
              rows={4}
              spellCheck={false}
              disabled={busy}
              value={trackersDraft}
              aria-invalid={trackersError ? true : undefined}
              onChange={(event) => setTrackersDraft(event.target.value)}
              onBlur={commitTrackers}
            />
            {trackersError ? (
              <div className="settings-callout settings-callout-danger" role="alert" data-testid="dlsettings-custom-trackers-error">
                {trackersError}
              </div>
            ) : null}
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t("dlsettings.section.network")} hint={t("dlsettings.networkHint")} testId="downloads-settings-network">
        <SettingsRow label={t("dlsettings.socksProxy")} hint={t("dlsettings.socksProxyHint")} htmlFor="dlsettings-socks-proxy">
          <div className="sdl-tracker-wrap">
            <input
              id="dlsettings-socks-proxy"
              data-testid="dlsettings-socks-proxy"
              className="sdl-text-input"
              type="text"
              spellCheck={false}
              disabled={busy}
              placeholder={t("dlsettings.socksProxyPlaceholder")}
              value={proxyDraft}
              aria-invalid={proxyError ? true : undefined}
              onChange={(event) => setProxyDraft(event.target.value)}
              onBlur={commitProxy}
            />
            {proxyError ? (
              <div className="settings-callout settings-callout-danger" role="alert" data-testid="dlsettings-socks-proxy-error">
                {proxyError}
              </div>
            ) : null}
          </div>
        </SettingsRow>

        <SettingsRow label={t("dlsettings.natUpnp")} hint={t("dlsettings.natUpnpHint")} htmlFor="dlsettings-nat-upnp">
          <Switch
            id="dlsettings-nat-upnp"
            label={t("dlsettings.natUpnp")}
            checked={settings.natUpnp}
            disabled={busy}
            onChange={(natUpnp) => void savePatch({ natUpnp })}
          />
        </SettingsRow>

        <SettingsRow label={t("dlsettings.enableUtp")} hint={t("dlsettings.enableUtpHint")} htmlFor="dlsettings-enable-utp">
          <Switch
            id="dlsettings-enable-utp"
            label={t("dlsettings.enableUtp")}
            checked={settings.enableUtp}
            disabled={busy}
            onChange={(enableUtp) => void savePatch({ enableUtp })}
          />
        </SettingsRow>

        <SettingsRow label={t("dlsettings.listenPort")} hint={t("dlsettings.listenPortHint")} htmlFor="dlsettings-listen-port">
          <div className="sdl-tracker-wrap">
            <input
              id="dlsettings-listen-port"
              data-testid="dlsettings-listen-port"
              className="sdl-num-input"
              type="text"
              inputMode="numeric"
              disabled={busy}
              placeholder={t("dlsettings.listenPortAuto")}
              value={portDraft}
              aria-invalid={portError ? true : undefined}
              onChange={(event) => setPortDraft(event.target.value)}
              onBlur={commitPort}
            />
            {portError ? (
              <div className="settings-callout settings-callout-danger" role="alert" data-testid="dlsettings-listen-port-error">
                {portError}
              </div>
            ) : null}
          </div>
        </SettingsRow>

        <SettingsRow label={t("dlsettings.maxPeers")} hint={t("dlsettings.maxPeersHint")} htmlFor="dlsettings-max-peers">
          <input
            id="dlsettings-max-peers"
            data-testid="dlsettings-max-peers"
            className="sdl-num-input"
            type="number"
            min={10}
            max={500}
            step={1}
            disabled={busy}
            value={maxPeersDraft}
            onChange={(event) => setMaxPeersDraft(event.target.value)}
            onBlur={() => commitInt(maxPeersDraft, settings.maxPeersPerTorrent, 10, 500, "maxPeersPerTorrent")}
          />
        </SettingsRow>
      </SettingsSection>
    </SettingsPage>
  );
}
