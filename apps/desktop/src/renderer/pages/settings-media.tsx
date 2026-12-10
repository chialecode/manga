import { useCallback, useEffect, useRef, useState } from "react";
import { KEY_ACTIONS, recordingCodeToChord, type KeyTable } from "@manga/contracts/keys";
import { FONT_PRESETS, type ReadingStylePatch, type ShellPreference } from "@manga/contracts/reading";
import type { MessageKey, Translator } from "@manga/i18n";
import { NumberField } from "../components/number-field.tsx";
import { useAsyncGuard } from "../hooks/use-async-guard.ts";
import { asArray, attempt } from "../lib/api.ts";
import { FONT_PRESET_LABEL, isPreset, useInstalledFonts } from "../reader/fonts.ts";
import type { ComicSettings } from "../readers/comic-reader.tsx";
import type { VideoSettings } from "../readers/video-player.tsx";
import { CustomRate, RateList } from "./settings-rates.tsx";
import { listMicrophones } from "../voice/mic.ts";
import type { RecordingPatch, RecordingSettings } from "../voice/use-recorder.ts";

type T = Translator["t"];

type ModuleRow = { featureId: string; moduleId: string; displayName: string; wanted: boolean; state: string; core: boolean; needs?: string[]; requiredBy?: string[] };
type ProviderRow = { id: string; displayName: string; kind: "online" | "local"; namespace: string; enabled: boolean; credentialConfigured: boolean };

const MODULE_STATES = new Set(["starting", "degraded", "failed", "stopping", "disabled", "stopped"]);

function moduleStateLabel(t: T, row: ModuleRow, switching: boolean): string {
  if (switching) return t("msettings.moduleSwitching");
  if (!row.wanted) return t("msettings.moduleOff");
  if (row.state === "active") return t("msettings.moduleOn");
  return MODULE_STATES.has(row.state) ? t(`msettings.moduleState.${row.state}` as MessageKey) : t("msettings.moduleState.unknown");
}

/** The key as a person reads it: the physical key's name without the layout words. */
export function keyLabel(code: string, t?: T): string {
  return code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Arrow/, "").replace(/^Numpad/, t ? `${t("msettings.keyNumpad")} ` : "Num ");
}

/** A key choice: click it, then press the key to use; Escape leaves it as it was. */
function KeyField(props: { t: T; label: string; value: string; testId: string; onPick: (code: string) => void }) {
  const [waiting, setWaiting] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!waiting) return;
    const onKey = (event: KeyboardEvent) => {
      // While choosing, the key belongs to the choice: nothing else in the window reacts to it.
      event.preventDefault();
      event.stopPropagation();
      setWaiting(false);
      if (event.code === "Escape") return;
      if (["ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"].includes(event.code)) return;
      props.onPick(event.code);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [waiting, props]);
  return (
    <label className="msettings-field">
      <span>{props.label}</span>
      <button
        ref={button}
        type="button"
        className="secondary-button msettings-key"
        data-testid={props.testId}
        aria-pressed={waiting}
        title={props.t("msettings.keyHint")}
        onClick={() => setWaiting(true)}
        onBlur={() => setWaiting(false)}
      >{waiting ? props.t("msettings.keyPress") : keyLabel(props.value, props.t)}</button>
    </label>
  );
}

const moduleName = (t: T, row: ModuleRow): string => {
  const key = `msettings.module.${row.featureId}` as MessageKey;
  const name = t(key);
  return name === key ? row.displayName : name;
};

/** The switches for the optional modules. A switch that cannot turn (another module needs it, or its start failed) says why and stays as it was. */
export function Modules(props: { t: T; onChanged: () => Promise<void> | void }) {
  const { t } = props;
  const [rows, setRows] = useState<ModuleRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string>();
  const guard = useAsyncGuard();
  const load = useCallback(async () => {
    const token = guard.next();
    const result = await attempt<{ modules: ModuleRow[] }>("settings.getModules");
    if (!guard.isCurrent(token)) return;
    if (result.ok) setRows(asArray<ModuleRow>(result.value.modules));
    else setProblem(result.error.message);
  }, [guard]);
  useEffect(() => { void load(); }, [load]);

  async function toggle(row: ModuleRow) {
    if (busy !== null) return;
    setBusy(row.featureId);
    setProblem(undefined);
    const result = await attempt<{ modules: ModuleRow[] }>("settings.setModule", { featureId: row.featureId, enabled: !row.wanted });
    if (!guard.isAlive()) return;
    if (result.ok) setRows(asArray<ModuleRow>(result.value.modules));
    else { setProblem(result.error.message); await load(); }
    if (!guard.isAlive()) return;
    setBusy(null);
    await props.onChanged();
  }

  return (
    <section className="msettings-section" data-testid="msettings-modules" aria-labelledby="msettings-modules-title">
      <h3 id="msettings-modules-title">{t("msettings.modules")}</h3>
      <p className="detail-muted">{t("msettings.modulesHint")}</p>
      {rows === null && !problem ? <p role="status" className="detail-muted">{t("msettings.loading")}</p> : null}
      <ul className="msettings-list">
        {(rows ?? []).filter((row) => !row.core).map((row) => (
          <li key={row.featureId} className="msettings-row">
            <label>
              <input type="checkbox" role="switch" data-testid={`module-${row.featureId}`} checked={row.wanted} disabled={busy !== null} aria-busy={busy === row.featureId} onChange={() => void toggle(row)} />
              <span>{moduleName(t, row)}</span>
            </label>
            <span className="detail-muted" data-testid={`module-state-${row.featureId}`}>{moduleStateLabel(t, row, busy === row.featureId)}</span>
          </li>
        ))}
      </ul>
      {problem ? <p role="alert" className="review-error" data-testid="msettings-module-error">{t("msettings.moduleFailed", { message: problem })}</p> : null}
    </section>
  );
}

export function Recording(props: { t: T; settings: RecordingSettings; save: (patch: RecordingPatch) => Promise<boolean>; onNotice: (message: string) => void; keyTable?: KeyTable }) {
  const { t, settings } = props;
  const [devices, setDevices] = useState<Array<{ id: string; label: string }>>([]);
  const [clash, setClash] = useState(false);
  const guard = useAsyncGuard();
  const refresh = useCallback(() => {
    const token = guard.next();
    void listMicrophones().then((found) => {
      if (guard.isCurrent(token)) setDevices(found);
    });
  }, [guard]);
  useEffect(() => { refresh(); }, [refresh]);
  const missing = settings.deviceId !== null && !devices.some((device) => device.id === settings.deviceId);

  function pickKey(field: "holdKey" | "toggleKey", code: string) {
    const other = field === "holdKey" ? settings.toggleKey : settings.holdKey;
    if (code === other) { setClash(true); return; }
    if (props.keyTable) {
      const chord = recordingCodeToChord(code);
      if (chord && KEY_ACTIONS.some((action) => (props.keyTable![action.id] ?? []).includes(chord))) {
        setClash(true);
        return;
      }
    }
    setClash(false);
    void props.save({ [field]: code });
  }

  return (
    <section className="msettings-section" data-testid="msettings-recording" aria-labelledby="msettings-recording-title">
      <h3 id="msettings-recording-title">{t("msettings.recording")}</h3>
      <label className="msettings-field">
        <span>{t("msettings.device")}</span>
        <select data-testid="msettings-device" value={settings.deviceId ?? ""} onChange={(event) => void props.save({ deviceId: event.target.value || null })} onFocus={refresh}>
          <option value="">{t("msettings.deviceDefault")}</option>
          {missing ? <option value={settings.deviceId ?? ""}>{t("msettings.deviceUnavailable")}</option> : null}
          {devices.map((device) => <option key={device.id} value={device.id}>{device.label}</option>)}
        </select>
      </label>
      <KeyField t={t} label={t("msettings.holdKey")} value={settings.holdKey} testId="msettings-hold-key" onPick={(code) => pickKey("holdKey", code)} />
      <KeyField t={t} label={t("msettings.toggleKey")} value={settings.toggleKey} testId="msettings-toggle-key" onPick={(code) => pickKey("toggleKey", code)} />
      <p className="detail-muted">{t("msettings.keyScope")}</p>
      {clash ? <p role="alert" className="review-error" data-testid="msettings-key-clash">{t("msettings.keyClash")}</p> : null}
      <label className="msettings-field">
        <span>{t("msettings.retention")}</span>
        <select data-testid="msettings-retention" value={settings.retention} onChange={(event) => void props.save({ retention: event.target.value as "keep" | "discard" })}>
          <option value="keep">{t("msettings.retentionKeep")}</option>
          <option value="discard">{t("msettings.retentionDiscard")}</option>
        </select>
      </label>
      <label className="msettings-field">
        <span>{t("msettings.duck")}</span>
        <select data-testid="msettings-duck" value={settings.duckPlayback} onChange={(event) => void props.save({ duckPlayback: event.target.value as RecordingSettings["duckPlayback"] })}>
          <option value="none">{t("msettings.duckNone")}</option>
          <option value="lower">{t("msettings.duckLower")}</option>
          <option value="pause">{t("msettings.duckPause")}</option>
        </select>
      </label>
      <label className="msettings-field">
        <span>{t("msettings.margin")}</span>
        <NumberField min={0} max={2000} step={50} integer testId="msettings-margin" value={settings.boundaryMarginMs} onCommit={(boundaryMarginMs) => { void props.save({ boundaryMarginMs }); }} />
      </label>
      <div>
        <button type="button" className="secondary-button" data-testid="msettings-overlay-reset" onClick={() => { void props.save({ overlay: { x: null, y: null } }).then((ok) => { if (ok) props.onNotice(t("msettings.overlayDone")); }); }}>{t("msettings.overlayReset")}</button>
      </div>
    </section>
  );
}

/** The novel reader's defaults: what a book opens with until the reader's own settings change it. */
function NovelPrefs(props: { t: T; reading: ShellPreference["reading"]; onReading: (patch: ReadingStylePatch) => void }) {
  const { t, reading } = props;
  const fonts = useInstalledFonts();
  const family = reading.fontFamily ?? "sans";
  const known = isPreset(family) || fonts.families.includes(family);
  return (
    <section className="msettings-section" data-testid="msettings-novel" aria-labelledby="msettings-novel-title">
      <h3 id="msettings-novel-title">{t("msettings.novel")}</h3>
      <label className="msettings-field">
        <span>{t("reading.fontFamily")}</span>
        <select data-testid="msettings-novel-font" value={family} onFocus={fonts.load} onMouseDown={fonts.load} onChange={(event) => props.onReading({ fontFamily: event.target.value })}>
          <optgroup label={t("reader.fontPresets")}>
            {FONT_PRESETS.map((preset) => <option key={preset} value={preset}>{t(FONT_PRESET_LABEL[preset])}</option>)}
          </optgroup>
          {!known ? <option value={family}>{family}</option> : null}
          {fonts.families.length ? (
            <optgroup label={t("reader.fontInstalled")}>
              {fonts.families.map((name) => <option key={name} value={name}>{name}</option>)}
            </optgroup>
          ) : null}
        </select>
      </label>
      <label className="msettings-field">
        <span>{t("reading.fontSize")}</span>
        <NumberField min={14} max={32} integer testId="msettings-novel-size" value={reading.fontSizePx} onCommit={(fontSizePx) => props.onReading({ fontSizePx })} />
      </label>
      <label className="msettings-field">
        <span>{t("reading.lineHeight")}</span>
        <NumberField min={1.2} max={2.4} step={0.1} testId="msettings-novel-line" value={reading.lineHeight} onCommit={(value) => props.onReading({ lineHeight: Math.round(value * 10) / 10 })} />
      </label>
      <label className="msettings-field">
        <span>{t("reader.flow")}</span>
        <select data-testid="msettings-novel-flow" value={reading.flow ?? "paged"} onChange={(event) => props.onReading({ flow: event.target.value as "paged" | "scroll" })}>
          <option value="paged">{t("reader.flowPaged")}</option>
          <option value="scroll">{t("reader.flowScroll")}</option>
        </select>
      </label>
      <label className="msettings-field">
        <span>{t("reader.pageMode")}</span>
        <select data-testid="msettings-novel-page" value={reading.pageMode ?? "single"} disabled={(reading.flow ?? "paged") !== "paged"} onChange={(event) => props.onReading({ pageMode: event.target.value as "single" | "double" })}>
          <option value="single">{t("reader.single")}</option>
          <option value="double">{t("reader.double")}</option>
        </select>
      </label>
    </section>
  );
}

export function MediaPrefs(props: { t: T; facets: Set<string>; reading: ShellPreference["reading"]; onReading: (patch: ReadingStylePatch) => void; comic: ComicSettings; onComic: (patch: Partial<ComicSettings>) => void; video: VideoSettings; onVideo: (patch: Partial<VideoSettings>) => void }) {
  const { t } = props;
  return (
    <>
      <NovelPrefs t={t} reading={props.reading} onReading={props.onReading} />
      {props.facets.has("comic") ? (
        <section className="msettings-section" data-testid="msettings-comic" aria-labelledby="msettings-comic-title">
          <h3 id="msettings-comic-title">{t("msettings.comic")}</h3>
          <label className="msettings-field">
            <span>{t("msettings.comicDirection")}</span>
            <select data-testid="msettings-comic-direction" value={props.comic.direction} onChange={(event) => props.onComic({ direction: event.target.value as ComicSettings["direction"] })}>
              <option value="rtl">{t("msettings.comicRtl")}</option>
              <option value="ltr">{t("msettings.comicLtr")}</option>
            </select>
          </label>
          <label className="msettings-field">
            <span>{t("msettings.comicLayout")}</span>
            <select data-testid="msettings-comic-layout" value={props.comic.layout} onChange={(event) => props.onComic({ layout: event.target.value as ComicSettings["layout"] })}>
              <option value="single">{t("msettings.comicSingle")}</option>
              <option value="double">{t("msettings.comicDouble")}</option>
              <option value="strip">{t("msettings.comicStrip")}</option>
            </select>
          </label>
          <label className="msettings-check"><input type="checkbox" data-testid="msettings-comic-cover" checked={props.comic.coverAlone} onChange={(event) => props.onComic({ coverAlone: event.target.checked })} />{t("msettings.comicCover")}</label>
        </section>
      ) : null}
      {props.facets.has("video") ? (
        <section className="msettings-section" data-testid="msettings-video" aria-labelledby="msettings-video-title">
          <h3 id="msettings-video-title">{t("msettings.video")}</h3>
          <label className="msettings-field">
            <span>{t("msettings.videoStep")}</span>
            <NumberField min={1} max={120} integer testId="msettings-video-step" value={props.video.seekStepSeconds} onCommit={(seekStepSeconds) => props.onVideo({ seekStepSeconds })} />
          </label>
          <label className="msettings-field">
            <span>{t("msettings.videoHold")}</span>
            <select data-testid="msettings-video-hold" value={String(props.video.holdRate)} onChange={(event) => props.onVideo({ holdRate: Number(event.target.value) })}>
              {[1.5, 2, 3, 4].map((rate) => <option key={rate} value={String(rate)}>{rate}×</option>)}
            </select>
          </label>
          <div className="msettings-subgroup" role="group" aria-labelledby="msettings-rates-title">
            <h4 id="msettings-rates-title">{t("msettings.videoRates")}</h4>
            <p className="detail-muted">{t("msettings.videoRatesHint")}</p>
            <RateList t={t} rates={props.video.rates} onChange={(rates) => props.onVideo({ rates })} />
            <div className="msettings-field">
              <span>{t("msettings.videoCustomRate")}</span>
              <CustomRate t={t} value={props.video.customRate} onChange={(customRate) => props.onVideo({ customRate })} />
            </div>
            <p className="detail-muted">{t("msettings.videoCustomRateHint")}</p>
          </div>
          <label className="msettings-check"><input type="checkbox" data-testid="msettings-video-autonext" checked={props.video.autoNext} onChange={(event) => props.onVideo({ autoNext: event.target.checked })} />{t("msettings.videoAutoNext")}</label>
          <label className="msettings-check"><input type="checkbox" data-testid="msettings-video-pause-quicknote" checked={Boolean(props.video.pauseOnQuickNote)} onChange={(event) => props.onVideo({ pauseOnQuickNote: event.target.checked })} />{t("msettings.videoPauseOnQuickNote")}</label>
          <p className="detail-muted">{t("msettings.videoPauseOnQuickNoteHint")}</p>
          <div className="msettings-subgroup" role="group" aria-labelledby="msettings-subtitle-title" data-testid="msettings-subtitle">
            <h4 id="msettings-subtitle-title">{t("msettings.subtitle")}</h4>
            <p className="detail-muted">{t("msettings.subtitleHint")}</p>
            <label className="msettings-field">
              <span>{t("msettings.subtitleSize")}</span>
              <NumberField min={3} max={8} step={0.5} testId="msettings-subtitle-size" value={props.video.subtitleSizePct} onCommit={(value) => props.onVideo({ subtitleSizePct: Math.round(value * 10) / 10 })} />
            </label>
            <label className="msettings-field">
              <span>{t("msettings.subtitleFont")}</span>
              <select data-testid="msettings-subtitle-font" value={props.video.subtitleFont} onChange={(event) => props.onVideo({ subtitleFont: event.target.value as VideoSettings["subtitleFont"] })}>
                <option value="sans">{t("msettings.subtitleFontSans")}</option>
                <option value="serif">{t("msettings.subtitleFontSerif")}</option>
                <option value="kai">{t("msettings.subtitleFontKai")}</option>
              </select>
            </label>
            <label className="msettings-field">
              <span>{t("msettings.subtitlePlacement")}</span>
              <select data-testid="msettings-subtitle-placement" value={props.video.subtitlePlacement} onChange={(event) => props.onVideo({ subtitlePlacement: event.target.value as VideoSettings["subtitlePlacement"] })}>
                <option value="auto">{t("msettings.subtitlePlaceAuto")}</option>
                <option value="inside">{t("msettings.subtitlePlaceInside")}</option>
              </select>
            </label>
            <label className="msettings-check"><input type="checkbox" data-testid="msettings-subtitle-outline" checked={props.video.subtitleOutline} onChange={(event) => props.onVideo({ subtitleOutline: event.target.checked })} />{t("msettings.subtitleOutline")}</label>
            <label className="msettings-field">
              <span>{t("msettings.assStyle")}</span>
              <select data-testid="msettings-ass-style" value={props.video.assStyle} onChange={(event) => props.onVideo({ assStyle: event.target.value as VideoSettings["assStyle"] })}>
                <option value="keep">{t("msettings.assKeep")}</option>
                <option value="standard">{t("msettings.assStandard")}</option>
              </select>
            </label>
            <label className="msettings-check"><input type="checkbox" data-testid="msettings-shot-subtitles" checked={props.video.shotSubtitles} onChange={(event) => props.onVideo({ shotSubtitles: event.target.checked })} />{t("msettings.shotSubtitles")}</label>
            <p className="detail-muted">{t("msettings.shotSubtitlesHint")}</p>
            <button type="button" className="secondary-button" data-testid="msettings-subtitle-reset" onClick={() => props.onVideo({ subtitlePlacement: "auto", subtitleSizePct: 5, subtitleFont: "sans", subtitleOutline: true, assStyle: "keep" })}>{t("msettings.subtitleReset")}</button>
          </div>
        </section>
      ) : null}
    </>
  );
}

/** Metadata sources: each can be turned off, and the online one takes an optional token that is kept in the system's credential protection and never shown again. */
export function Providers(props: { t: T; onError: (message: string) => void; onNotice: (message: string) => void }) {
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
      const result = await attempt("metadata.setProvider", { providerId: row.id, enabled: patch.enabled ?? row.enabled, ...(credentialHandle ? { credentialHandle } : {}), ...(patch.clear ? { clearCredential: true } : {}) });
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
    <section className="msettings-section" data-testid="msettings-metadata" aria-labelledby="msettings-metadata-title">
      <h3 id="msettings-metadata-title">{t("msettings.metadata")}</h3>
      <p className="detail-muted">{t("msettings.metadataLocal")}</p>
      {rows === null ? <p role="status" className="detail-muted">{t("msettings.loading")}</p> : null}
      {online.map((row) => (
        <div key={row.id} className="msettings-provider" data-testid={`provider-${row.id}`}>
          <label className="msettings-check"><input type="checkbox" role="switch" data-testid={`provider-enabled-${row.id}`} disabled={busyId !== null} checked={row.enabled} onChange={(event) => void save(row, { enabled: event.target.checked })} />{row.displayName} · {t("msettings.providerEnabled")}</label>
          <p className="detail-muted">{t("msettings.providerOnline")}</p>
          <label className="msettings-field">
            <span>{t("msettings.providerToken")}</span>
            <input type="password" autoComplete="off" data-testid={`provider-token-${row.id}`} disabled={busyId !== null} value={tokens[row.id] ?? ""} onChange={(event) => setTokens((current) => ({ ...current, [row.id]: event.target.value }))} />
          </label>
          <p className="detail-muted">{t("msettings.providerTokenHint")}</p>
          <div className="msettings-actions">
            <button type="button" className="secondary-button" data-testid={`provider-token-save-${row.id}`} disabled={busyId !== null || !tokens[row.id]} onClick={() => void save(row, { token: tokens[row.id] })}>{t("msettings.providerTokenSave")}</button>
            {row.credentialConfigured ? (
              <>
                <span className="detail-muted" data-testid={`provider-token-set-${row.id}`}>{t("msettings.providerTokenSet")}</span>
                <button type="button" className="link-button" data-testid={`provider-token-clear-${row.id}`} disabled={busyId !== null} onClick={() => void save(row, { clear: true })}>{t("msettings.providerTokenClear")}</button>
              </>
            ) : null}
          </div>
        </div>
      ))}
    </section>
  );
}
