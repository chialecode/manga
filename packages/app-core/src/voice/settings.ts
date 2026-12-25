import {
  MangaError,
  PROMPT_LIMIT_MAX,
  PROMPT_LIMIT_MIN,
  type PolishPrompts,
} from "@manga/contracts";
import {
  DEFAULT_RECORDING_SETTINGS,
  type RecordingOverlay,
  type RecordingSettings,
  type RecordingSettingsPatch,
} from "@manga/contracts/recording";
import { checkOverrides, findConflicts, resolveKeys, type KeyOverrides } from "@manga/contracts/keys";
import type { DrizzleStore } from "@manga/storage-drizzle";

export type Overlay = RecordingOverlay;
export { DEFAULT_RECORDING_SETTINGS, type RecordingSettings };

export type MediaSettings = {
  /** The keys of the readers and the window the person changed (the others keep the defaults of `@manga/contracts/keys`). */
  keys: KeyOverrides;
  comic: {
    direction: "ltr" | "rtl";
    layout: "single" | "double" | "strip";
    coverAlone: boolean;
    fit: "width" | "height" | "page" | "original";
    zoom: number;
    /** 0 is off; the reader turns it on with 5. */
    autoFlipSeconds: number;
    animation: "none" | "slide" | "fade";
  };
  video: {
    rate: number;
    /** The rates the bottom bar and the context menu offer; 1× is always in it. */
    rates: number[];
    /** The rate the R key switches to from 1× (and back from). */
    customRate: number;
    /** Rate while the right button is held. */
    holdRate: number;
    volume: number;
    muted: boolean;
    seekStepSeconds: number;
    /** Start the next episode when one ends. Off unless the user turns it on. */
    autoNext: boolean;
    /** Text subtitles by the standard (A-59): below a widescreen picture when the black bar is tall enough, or always on the picture. */
    subtitlePlacement: "auto" | "inside";
    /** Type height as a share of the picture height, in percent; the standard asks for 5. */
    subtitleSizePct: number;
    subtitleFont: "sans" | "serif" | "kai";
    subtitleOutline: boolean;
    /** An ASS file keeps its own styles, or is restyled by the standard (font, size, outline and place only). */
    assStyle: "keep" | "standard";
    /** A screenshot has the subtitles that are on screen drawn into it (A-92); the text is kept in its record either way. */
    shotSubtitles: boolean;
    /** Opening quick note pauses a playing video and resumes it when closed; off by default so watching continues while typing. */
    pauseOnQuickNote: boolean;
  };
};

export const DEFAULT_MEDIA_SETTINGS: MediaSettings = {
  keys: {},
  comic: { direction: "rtl", layout: "single", coverAlone: true, fit: "page", zoom: 1, autoFlipSeconds: 0, animation: "fade" },
  video: { rate: 1, rates: [0.5, 0.75, 1, 1.25, 1.5, 2, 3], customRate: 1.5, holdRate: 2, volume: 1, muted: false, seekStepSeconds: 5, autoNext: false, subtitlePlacement: "auto", subtitleSizePct: 5, subtitleFont: "sans", subtitleOutline: true, assStyle: "keep", shotSubtitles: true, pauseOnQuickNote: false },
};

/** The least and the most a playback rate may be. */
const RATE_MIN = 0.25;
const RATE_MAX = 4;

const RECORDING_KEY = "settings.recording";
const MEDIA_KEY = "settings.media";
const KEY_NAME = /^[A-Za-z0-9_+-]{1,32}$/;

function read<T extends object>(store: DrizzleStore, key: string, fallback: T): T {
  const raw = store.getMeta(key);
  if (!raw) return structuredClone(fallback);
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const merged: Record<string, unknown> = structuredClone(fallback) as Record<string, unknown>;
    for (const [name, item] of Object.entries(value)) {
      const base = merged[name];
      merged[name] = base && typeof base === "object" && !Array.isArray(base) && item && typeof item === "object" ? { ...base, ...item } : item;
    }
    return merged as T;
  } catch {
    return structuredClone(fallback);
  }
}

const LEGACY_OVERLAY_TARGET_WIDTH = 116;

function normalizeOverlay(raw: unknown): Overlay {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const box = raw as { x?: unknown; y?: unknown; width?: unknown };
  if (typeof box.x !== "number" || !Number.isFinite(box.x) || typeof box.y !== "number" || !Number.isFinite(box.y)) return {};
  const x = typeof box.width === "number" && Number.isFinite(box.width) && box.width !== LEGACY_OVERLAY_TARGET_WIDTH
    ? Math.round(box.x + box.width - LEGACY_OVERLAY_TARGET_WIDTH)
    : Math.round(box.x);
  return { x, y: Math.round(box.y) };
}

type StoredRecordingSettings = RecordingSettings & { duckPlaybackExplicit?: boolean };

function hasExplicitDuckPlayback(store: DrizzleStore): boolean {
  const raw = store.getMeta(RECORDING_KEY);
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as { duckPlaybackExplicit?: unknown };
    return parsed?.duckPlaybackExplicit === true;
  } catch {
    return false;
  }
}

export function readRecordingSettings(store: DrizzleStore): RecordingSettings {
  const { duckPlaybackExplicit, speechVoice, speechConnectionId, novelCostHint, ...settings } = read<StoredRecordingSettings & {
    speechVoice?: unknown; speechConnectionId?: unknown; novelCostHint?: unknown;
  }>(store, RECORDING_KEY, DEFAULT_RECORDING_SETTINGS);
  // Existing profiles wrote the previous default `"lower"` whenever any recording setting was saved; treat unconfirmed `"lower"` as `"none"` (A-141).
  const duckPlayback = settings.duckPlayback === "lower" && duckPlaybackExplicit !== true ? "none" : settings.duckPlayback;
  return { ...settings, duckPlayback, overlay: normalizeOverlay(settings.overlay) };
}

export function writeRecordingSettings(
  store: DrizzleStore,
  patch: RecordingSettingsPatch,
): RecordingSettings {
  const current = readRecordingSettings(store);
  const explicitDuck = hasExplicitDuckPlayback(store) || patch.duckPlayback !== undefined;
  const byConnection = { ...current.promptCharsByConnection };
  for (const [connectionId, value] of Object.entries(patch.promptCharsByConnection ?? {})) {
    if (value === null) delete byConnection[connectionId];
    else byConnection[connectionId] = value;
  }
  const polishPrompts: PolishPrompts = { ...current.polishPrompts };
  if (patch.polishPrompts) {
    for (const key of ["light", "formal"] as const) {
      if (key in patch.polishPrompts) {
        const val = patch.polishPrompts[key];
        if (val === null || val === undefined) delete polishPrompts[key];
        else polishPrompts[key] = val;
      }
    }
  }
  let overlay: Overlay = { ...current.overlay };
  if (patch.overlay) {
    if (patch.overlay.x === null || patch.overlay.y === null) {
      overlay = {};
    } else {
      if (typeof patch.overlay.x === "number" && Number.isFinite(patch.overlay.x)) overlay.x = Math.round(patch.overlay.x);
      if (typeof patch.overlay.y === "number" && Number.isFinite(patch.overlay.y)) overlay.y = Math.round(patch.overlay.y);
      if (overlay.x === undefined || overlay.y === undefined) overlay = {};
    }
  }
  const next: RecordingSettings = { ...current, ...patch, promptCharsByConnection: byConnection, polishPrompts, overlay };
  if (next.deviceId === undefined) next.deviceId = null;
  if (next.duckPlayback === undefined) next.duckPlayback = current.duckPlayback;
  delete (next as StoredRecordingSettings).duckPlaybackExplicit;
  for (const key of [next.holdKey, next.toggleKey, next.dictationHoldKey]) {
    if (!KEY_NAME.test(key)) throw new MangaError("VALIDATION_ERROR", "a recording key must be a key name such as F9");
  }
  // Two commands on one key would make one of them unreachable, and the user would not learn which until recording.
  if (next.holdKey === next.toggleKey) throw new MangaError("VALIDATION_ERROR", "hold and toggle recording need different keys");
  if (next.dictationHoldKey === next.holdKey || next.dictationHoldKey === next.toggleKey) {
    throw new MangaError("VALIDATION_ERROR", "dictation hold key cannot match recording hold or toggle key");
  }
  const media = readMediaSettings(store);
  const conflict = findConflicts(resolveKeys(media.keys), { holdKey: next.holdKey, toggleKey: next.toggleKey, dictationHoldKey: next.dictationHoldKey })[0];
  if (conflict) throw new MangaError("VALIDATION_ERROR", `${conflict.chord} is used by ${conflict.actions.join(" and ")}`);
  const limit = (value: number) => Number.isInteger(value) && value >= PROMPT_LIMIT_MIN && value <= PROMPT_LIMIT_MAX;
  if (!limit(next.promptChars) || Object.values(next.promptCharsByConnection).some((value) => !limit(value))) throw new MangaError("VALIDATION_ERROR", `the hint length must be between ${PROMPT_LIMIT_MIN} and ${PROMPT_LIMIT_MAX} characters`);
  if (!Number.isInteger(next.localIdleMinutes) || next.localIdleMinutes < 1 || next.localIdleMinutes > 120) {
    throw new MangaError("VALIDATION_ERROR", "localIdleMinutes must be an integer between 1 and 120");
  }
  const stored: StoredRecordingSettings = explicitDuck ? { ...next, duckPlaybackExplicit: true } : next;
  store.setMeta(RECORDING_KEY, JSON.stringify(stored));
  return next;
}

/** The hint length for a connection: its own limit when the user set one, else the general one. */
export function promptLimitFor(settings: RecordingSettings, connectionId: string | null | undefined): number {
  return (connectionId ? settings.promptCharsByConnection[connectionId] : undefined) ?? settings.promptChars;
}

export function readMediaSettings(store: DrizzleStore): MediaSettings {
  return read(store, MEDIA_KEY, DEFAULT_MEDIA_SETTINGS);
}

/** The rate list as it is kept: each between 0.25 and 4 with at most two decimals, no repeats, in order, and 1× always in it. */
export function normalizeRates(rates: readonly number[]): number[] {
  for (const rate of rates) {
    if (!Number.isFinite(rate) || rate < RATE_MIN || rate > RATE_MAX || Math.abs(rate * 100 - Math.round(rate * 100)) > 1e-6) {
      throw new MangaError("VALIDATION_ERROR", `a rate must be between ${RATE_MIN} and ${RATE_MAX} with at most two decimals`);
    }
  }
  return [...new Set([...rates.map((rate) => Math.round(rate * 100) / 100), 1])].sort((a, b) => a - b);
}

export function writeMediaSettings(
  store: DrizzleStore,
  patch: {
    comic?: Partial<MediaSettings["comic"]>;
    video?: Partial<Omit<MediaSettings["video"], "rates">> & { rates?: number[] };
    /** An action's chords, or `null` to put its default back. */
    keys?: Record<string, string[] | null>;
  },
): MediaSettings {
  const current = readMediaSettings(store);
  const rec = readRecordingSettings(store);
  const keys: KeyOverrides = { ...current.keys };
  for (const [id, chords] of Object.entries(patch.keys ?? {})) {
    if (chords === null) delete keys[id];
    else keys[id] = chords;
  }
  const problem = checkOverrides(keys, { holdKey: rec.holdKey, toggleKey: rec.toggleKey, dictationHoldKey: rec.dictationHoldKey });
  if (problem) throw new MangaError("VALIDATION_ERROR", problem);
  const video = { ...current.video, ...(patch.video ?? {}), rates: patch.video?.rates ? normalizeRates(patch.video.rates) : current.video.rates };
  const next: MediaSettings = { keys, comic: { ...current.comic, ...(patch.comic ?? {}) }, video };
  store.setMeta(MEDIA_KEY, JSON.stringify(next));
  return next;
}
