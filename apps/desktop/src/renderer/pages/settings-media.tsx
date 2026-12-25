import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { KEY_ACTIONS, recordingCodeToChord, type KeyTable } from "@manga/contracts/keys";
import { FONT_PRESETS, type ReadingStylePatch, type ShellPreference } from "@manga/contracts/reading";
import type { Translator } from "@manga/i18n";
import { NumberField } from "../components/number-field.tsx";
import { useAsyncGuard } from "../hooks/use-async-guard.ts";
import { FONT_PRESET_LABEL, isPreset, useInstalledFonts } from "../reader/fonts.ts";
import type { ComicSettings } from "../readers/comic-reader.tsx";
import { SUBTITLE_FONT_STACKS } from "../readers/subtitle-model.ts";
import type { VideoSettings } from "../readers/video-player.tsx";
import { SettingsRow, SettingsSection } from "./settings/rows.tsx";
import { CustomRate, RateList } from "./settings-rates.tsx";
import { listMicrophones } from "../voice/mic.ts";
import type { RecordingPatch, RecordingSettings } from "../voice/use-recorder.ts";
import "../styles-settings-media.css";

type T = Translator["t"];

export function keyLabel(code: string, t?: T): string {
  return code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Arrow/, "").replace(/^Numpad/, t ? `${t("msettings.keyNumpad")} ` : "Num ");
}

/** A key choice: click it, then press the key to use; Escape leaves it as it was. */
function KeyField(props: { t: T; label: string; hint?: string; value: string; testId: string; onPick: (code: string) => void }) {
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
    <SettingsRow label={props.label} hint={props.hint}>
      <button
        ref={button}
        type="button"
        className="smedia-key-capture"
        data-testid={props.testId}
        aria-pressed={waiting}
        title={props.t("msettings.keyHint")}
        onClick={() => setWaiting(true)}
        onBlur={() => setWaiting(false)}
      >
        {waiting ? props.t("msettings.keyPress") : <kbd>{keyLabel(props.value, props.t)}</kbd>}
      </button>
    </SettingsRow>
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
    <div className="smedia-recording-group" data-testid="msettings-recording" role="group" aria-labelledby="msettings-recording-title">
      <div className="smedia-subhead" id="msettings-recording-title">{t("msettings.recording")}</div>
      <SettingsRow label={t("msettings.device")} htmlFor="msettings-device">
        <select id="msettings-device" data-testid="msettings-device" value={settings.deviceId ?? ""} onChange={(event) => void props.save({ deviceId: event.target.value || null })} onFocus={refresh}>
          <option value="">{t("msettings.deviceDefault")}</option>
          {missing ? <option value={settings.deviceId ?? ""}>{t("msettings.deviceUnavailable")}</option> : null}
          {devices.map((device) => <option key={device.id} value={device.id}>{device.label}</option>)}
        </select>
      </SettingsRow>
      <KeyField t={t} label={t("msettings.holdKey")} value={settings.holdKey} testId="msettings-hold-key" onPick={(code) => pickKey("holdKey", code)} />
      <KeyField t={t} label={t("msettings.toggleKey")} hint={t("msettings.keyScope")} value={settings.toggleKey} testId="msettings-toggle-key" onPick={(code) => pickKey("toggleKey", code)} />
      {clash ? (
        <div className="settings-card-body">
          <div className="settings-callout settings-callout-danger" role="alert" data-testid="msettings-key-clash">{t("msettings.keyClash")}</div>
        </div>
      ) : null}
      <SettingsRow label={t("msettings.retention")} htmlFor="msettings-retention">
        <select id="msettings-retention" data-testid="msettings-retention" value={settings.retention} onChange={(event) => void props.save({ retention: event.target.value as "keep" | "discard" })}>
          <option value="keep">{t("msettings.retentionKeep")}</option>
          <option value="discard">{t("msettings.retentionDiscard")}</option>
        </select>
      </SettingsRow>
      <SettingsRow label={t("msettings.duck")} htmlFor="msettings-duck">
        <select id="msettings-duck" data-testid="msettings-duck" value={settings.duckPlayback} onChange={(event) => void props.save({ duckPlayback: event.target.value as RecordingSettings["duckPlayback"] })}>
          <option value="none">{t("msettings.duckNone")}</option>
          <option value="lower">{t("msettings.duckLower")}</option>
          <option value="pause">{t("msettings.duckPause")}</option>
        </select>
      </SettingsRow>
      <SettingsRow label={t("msettings.margin")} htmlFor="msettings-margin">
        <div className="settings-unit-input">
          <NumberField id="msettings-margin" min={0} max={2000} step={50} integer testId="msettings-margin" value={settings.boundaryMarginMs} onCommit={(boundaryMarginMs) => { void props.save({ boundaryMarginMs }); }} />
          <span className="settings-unit-suffix" aria-hidden="true">ms</span>
        </div>
      </SettingsRow>
      <SettingsRow label={t("msettings.overlayPosition")}>
        <button
          type="button"
          className="secondary-button btn-sm"
          data-testid="msettings-overlay-reset"
          onClick={() => { void props.save({ overlay: { x: null, y: null } }).then((ok) => { if (ok) props.onNotice(t("msettings.overlayDone")); }); }}
        >
          {t("msettings.overlayReset")}
        </button>
      </SettingsRow>
    </div>
  );
}

/** The novel reader's defaults: what a book opens with until the reader's own settings change it. */
function NovelPrefs(props: { t: T; reading: ShellPreference["reading"]; onReading: (patch: ReadingStylePatch) => void }) {
  const { t, reading } = props;
  const fonts = useInstalledFonts();
  const family = reading.fontFamily ?? "sans";
  const known = isPreset(family) || fonts.families.includes(family);
  const pageModeDisabled = (reading.flow ?? "paged") !== "paged";
  return (
    <SettingsSection title={t("msettings.novel")} testId="msettings-novel">
      <SettingsRow label={t("reading.fontFamily")} htmlFor="msettings-novel-font">
        <select id="msettings-novel-font" data-testid="msettings-novel-font" value={family} onFocus={fonts.load} onMouseDown={fonts.load} onChange={(event) => props.onReading({ fontFamily: event.target.value })}>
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
      </SettingsRow>
      <SettingsRow label={t("reading.fontSize")} htmlFor="msettings-novel-size">
        <div className="settings-unit-input">
          <NumberField id="msettings-novel-size" min={14} max={32} integer testId="msettings-novel-size" value={reading.fontSizePx} onCommit={(fontSizePx) => props.onReading({ fontSizePx })} />
          <span className="settings-unit-suffix" aria-hidden="true">px</span>
        </div>
      </SettingsRow>
      <SettingsRow label={t("reading.lineHeight")} htmlFor="msettings-novel-line">
        <div className="settings-unit-input">
          <NumberField id="msettings-novel-line" min={1.2} max={2.4} step={0.1} testId="msettings-novel-line" value={reading.lineHeight} onCommit={(value) => props.onReading({ lineHeight: Math.round(value * 10) / 10 })} />
          <span className="settings-unit-suffix" aria-hidden="true">{t("msettings.unitTimes")}</span>
        </div>
      </SettingsRow>
      <SettingsRow label={t("reader.flow")} htmlFor="msettings-novel-flow">
        <select id="msettings-novel-flow" data-testid="msettings-novel-flow" value={reading.flow ?? "paged"} onChange={(event) => props.onReading({ flow: event.target.value as "paged" | "scroll" })}>
          <option value="paged">{t("reader.flowPaged")}</option>
          <option value="scroll">{t("reader.flowScroll")}</option>
        </select>
      </SettingsRow>
      <SettingsRow label={t("reader.pageMode")} hint={pageModeDisabled ? t("msettings.novelPageModeHint") : undefined} htmlFor="msettings-novel-page">
        <select id="msettings-novel-page" data-testid="msettings-novel-page" value={reading.pageMode ?? "single"} disabled={pageModeDisabled} onChange={(event) => props.onReading({ pageMode: event.target.value as "single" | "double" })}>
          <option value="single">{t("reader.single")}</option>
          <option value="double">{t("reader.double")}</option>
        </select>
      </SettingsRow>
    </SettingsSection>
  );
}

/** Pure CSS 16:9 cinema preview banner reflecting subtitle size, font, outline, and widescreen placement in real time. */
function SubtitlePreviewBanner(props: { t: T; video: VideoSettings }) {
  const { t, video } = props;
  const previewFontPx = Math.max(10, Math.min(24, Math.round(video.subtitleSizePct * 2.6 + 2)));
  const fontLabel = video.subtitleFont === "serif"
    ? t("msettings.subtitleFontSerif")
    : video.subtitleFont === "kai"
      ? t("msettings.subtitleFontKai")
      : t("msettings.subtitleFontSans");
  return (
    <div className="smedia-sub-preview-wrap" data-testid="msettings-subtitle-preview" aria-label={t("msettings.subtitlePreviewLabel")}>
      <div className="smedia-sub-stage">
        <span className="smedia-sub-badge">{`${video.subtitleSizePct}% · ${fontLabel}`}</span>
        <div className="smedia-sub-picture" aria-hidden="true" />
        <div
          className="smedia-sub-cue"
          data-placement={video.subtitlePlacement}
          data-outline={video.subtitleOutline ? "on" : "off"}
          style={{
            fontFamily: SUBTITLE_FONT_STACKS[video.subtitleFont],
            fontSize: `${previewFontPx}px`,
          }}
        >
          <span>{t("msettings.subtitlePreviewSample")}</span>
        </div>
      </div>
    </div>
  );
}

export function MediaPrefs(props: { t: T; facets: Set<string>; reading: ShellPreference["reading"]; onReading: (patch: ReadingStylePatch) => void; comic: ComicSettings; onComic: (patch: Partial<ComicSettings>) => void; video: VideoSettings; onVideo: (patch: Partial<VideoSettings>) => void }) {
  const { t } = props;
  const comicCoverInactive = props.comic.layout !== "double";
  return (
    <>
      <NovelPrefs t={t} reading={props.reading} onReading={props.onReading} />
      {props.facets.has("comic") ? (
        <SettingsSection title={t("msettings.comic")} testId="msettings-comic">
          <SettingsRow label={t("msettings.comicDirection")} htmlFor="msettings-comic-direction">
            <select id="msettings-comic-direction" data-testid="msettings-comic-direction" value={props.comic.direction} onChange={(event) => props.onComic({ direction: event.target.value as ComicSettings["direction"] })}>
              <option value="rtl">{t("msettings.comicRtl")}</option>
              <option value="ltr">{t("msettings.comicLtr")}</option>
            </select>
          </SettingsRow>
          <SettingsRow label={t("msettings.comicLayout")} htmlFor="msettings-comic-layout">
            <select id="msettings-comic-layout" data-testid="msettings-comic-layout" value={props.comic.layout} onChange={(event) => props.onComic({ layout: event.target.value as ComicSettings["layout"] })}>
              <option value="single">{t("msettings.comicSingle")}</option>
              <option value="double">{t("msettings.comicDouble")}</option>
              <option value="strip">{t("msettings.comicStrip")}</option>
            </select>
          </SettingsRow>
          <SettingsRow label={t("msettings.comicCover")} hint={comicCoverInactive ? t("msettings.comicCoverHint") : undefined} htmlFor="msettings-comic-cover">
            <input id="msettings-comic-cover" type="checkbox" role="switch" data-testid="msettings-comic-cover" checked={props.comic.coverAlone} onChange={(event) => props.onComic({ coverAlone: event.target.checked })} />
          </SettingsRow>
        </SettingsSection>
      ) : null}
      {props.facets.has("video") ? (
        <>
          <SettingsSection title={t("msettings.video")} testId="msettings-video">
            <SettingsRow label={t("msettings.videoStep")} htmlFor="msettings-video-step">
              <div className="settings-unit-input">
                <NumberField id="msettings-video-step" min={1} max={120} integer testId="msettings-video-step" value={props.video.seekStepSeconds} onCommit={(seekStepSeconds) => props.onVideo({ seekStepSeconds })} />
                <span className="settings-unit-suffix" aria-hidden="true">{t("msettings.unitSeconds")}</span>
              </div>
            </SettingsRow>
            <SettingsRow label={t("msettings.videoHold")} htmlFor="msettings-video-hold">
              <select id="msettings-video-hold" data-testid="msettings-video-hold" value={String(props.video.holdRate)} onChange={(event) => props.onVideo({ holdRate: Number(event.target.value) })}>
                {[1.5, 2, 3, 4].map((rate) => <option key={rate} value={String(rate)}>{rate}×</option>)}
              </select>
            </SettingsRow>
            <SettingsRow label={t("msettings.videoRates")} hint={t("msettings.videoRatesHint")} stacked>
              <RateList t={t} rates={props.video.rates} onChange={(rates) => props.onVideo({ rates })} />
            </SettingsRow>
            <SettingsRow label={t("msettings.videoCustomRate")} hint={t("msettings.videoCustomRateHint")} htmlFor="msettings-video-custom">
              <CustomRate t={t} value={props.video.customRate} onChange={(customRate) => props.onVideo({ customRate })} />
            </SettingsRow>
            <SettingsRow label={t("msettings.videoAutoNext")} htmlFor="msettings-video-autonext">
              <input id="msettings-video-autonext" type="checkbox" role="switch" data-testid="msettings-video-autonext" checked={props.video.autoNext} onChange={(event) => props.onVideo({ autoNext: event.target.checked })} />
            </SettingsRow>
            <SettingsRow label={t("msettings.videoPauseOnQuickNote")} hint={t("msettings.videoPauseOnQuickNoteHint")} htmlFor="msettings-video-pause-quicknote">
              <input id="msettings-video-pause-quicknote" type="checkbox" role="switch" data-testid="msettings-video-pause-quicknote" checked={Boolean(props.video.pauseOnQuickNote)} onChange={(event) => props.onVideo({ pauseOnQuickNote: event.target.checked })} />
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            title={t("msettings.subtitle")}
            hint={t("msettings.subtitleHint")}
            testId="msettings-subtitle"
            actions={(
              <button
                type="button"
                className="ghost-button btn-sm"
                data-testid="msettings-subtitle-reset"
                onClick={() => props.onVideo({ subtitlePlacement: "auto", subtitleSizePct: 5, subtitleFont: "sans", subtitleOutline: true, assStyle: "keep" })}
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>{t("msettings.subtitleReset")}</span>
              </button>
            )}
          >
            <SubtitlePreviewBanner t={t} video={props.video} />
            <SettingsRow label={t("msettings.subtitleSize")} hint={t("msettings.subtitleSizeHint")} htmlFor="msettings-subtitle-size">
              <div className="settings-unit-input">
                <NumberField id="msettings-subtitle-size" min={3} max={8} step={0.5} testId="msettings-subtitle-size" value={props.video.subtitleSizePct} onCommit={(value) => props.onVideo({ subtitleSizePct: Math.round(value * 10) / 10 })} />
                <span className="settings-unit-suffix" aria-hidden="true">%</span>
              </div>
            </SettingsRow>
            <SettingsRow label={t("msettings.subtitleFont")} htmlFor="msettings-subtitle-font">
              <select id="msettings-subtitle-font" data-testid="msettings-subtitle-font" value={props.video.subtitleFont} onChange={(event) => props.onVideo({ subtitleFont: event.target.value as VideoSettings["subtitleFont"] })}>
                <option value="sans">{t("msettings.subtitleFontSans")}</option>
                <option value="serif">{t("msettings.subtitleFontSerif")}</option>
                <option value="kai">{t("msettings.subtitleFontKai")}</option>
              </select>
            </SettingsRow>
            <SettingsRow label={t("msettings.subtitlePlacement")} htmlFor="msettings-subtitle-placement">
              <select id="msettings-subtitle-placement" data-testid="msettings-subtitle-placement" value={props.video.subtitlePlacement} onChange={(event) => props.onVideo({ subtitlePlacement: event.target.value as VideoSettings["subtitlePlacement"] })}>
                <option value="auto">{t("msettings.subtitlePlaceAuto")}</option>
                <option value="inside">{t("msettings.subtitlePlaceInside")}</option>
              </select>
            </SettingsRow>
            <SettingsRow label={t("msettings.subtitleOutline")} htmlFor="msettings-subtitle-outline">
              <input id="msettings-subtitle-outline" type="checkbox" role="switch" data-testid="msettings-subtitle-outline" checked={props.video.subtitleOutline} onChange={(event) => props.onVideo({ subtitleOutline: event.target.checked })} />
            </SettingsRow>
            <SettingsRow label={t("msettings.assStyle")} htmlFor="msettings-ass-style">
              <select id="msettings-ass-style" data-testid="msettings-ass-style" value={props.video.assStyle} onChange={(event) => props.onVideo({ assStyle: event.target.value as VideoSettings["assStyle"] })}>
                <option value="keep">{t("msettings.assKeep")}</option>
                <option value="standard">{t("msettings.assStandard")}</option>
              </select>
            </SettingsRow>
            <SettingsRow label={t("msettings.shotSubtitles")} hint={t("msettings.shotSubtitlesHint")} htmlFor="msettings-shot-subtitles">
              <input id="msettings-shot-subtitles" type="checkbox" role="switch" data-testid="msettings-shot-subtitles" checked={props.video.shotSubtitles} onChange={(event) => props.onVideo({ shotSubtitles: event.target.checked })} />
            </SettingsRow>
          </SettingsSection>
        </>
      ) : null}
    </>
  );
}
