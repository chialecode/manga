import type { DrizzleStore } from "@manga/storage-drizzle";
import {
  AcquisitionSettingsPatchSchema,
  DEFAULT_ACQUISITION_SETTINGS,
  isValidSocksProxyUrl,
  isValidTrackerUrl,
  type AcquisitionSettings,
  type AcquisitionSettingsPatch,
} from "@manga/contracts";

type SqliteDb = DrizzleStore["sqlite"];

export const ACQUISITION_SETTINGS_META_KEY = "acquisition.settings";

/** Settings whose change requires restarting a running `rqbit` process to take effect. */
export const STARTUP_ONLY_SETTING_KEYS: ReadonlyArray<keyof AcquisitionSettings> = [
  "natUpnp",
  "enableUtp",
  "socksProxyUrl",
  "listenPort",
  "maxPeersPerTorrent",
];

function intInRange(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.trunc(value);
  return rounded >= min && rounded <= max ? rounded : fallback;
}

function numInRange(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return value >= min && value <= max ? value : fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Tolerant settings reader (LESSONS.md:35): ignores unknown fields left by newer/older builds and falls back per-field
 * to `DEFAULT_ACQUISITION_SETTINGS` if stored JSON is corrupt or partially invalid.
 */
export function parseAcquisitionSettingsTolerant(raw: unknown): AcquisitionSettings {
  let value: unknown = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return { ...DEFAULT_ACQUISITION_SETTINGS, customTrackers: [] };
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...DEFAULT_ACQUISITION_SETTINGS, customTrackers: [] };
  }
  const obj = value as Record<string, unknown>;
  const rawLibrary = obj.defaultLibraryPathId;
  const defaultLibraryPathId = typeof rawLibrary === "string" && rawLibrary.trim().length > 0 && rawLibrary.trim().length <= 256
    ? rawLibrary.trim()
    : null;
  const rawTrackers = Array.isArray(obj.customTrackers) ? obj.customTrackers : [];
  const seen = new Set<string>();
  const customTrackers: string[] = [];
  for (const item of rawTrackers) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed) || !isValidTrackerUrl(trimmed)) continue;
    seen.add(trimmed);
    customTrackers.push(trimmed);
    if (customTrackers.length >= 200) break;
  }
  const rawSocks = obj.socksProxyUrl;
  const socksProxyUrl = typeof rawSocks === "string" && rawSocks.trim() && isValidSocksProxyUrl(rawSocks.trim())
    ? rawSocks.trim()
    : null;
  const rawPort = obj.listenPort;
  const listenPort = typeof rawPort === "number" && Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535
    ? rawPort
    : null;

  return {
    downKbps: intInRange(obj.downKbps, 0, 10_000_000, DEFAULT_ACQUISITION_SETTINGS.downKbps),
    upKbps: intInRange(obj.upKbps, 0, 10_000_000, DEFAULT_ACQUISITION_SETTINGS.upKbps),
    defaultLibraryPathId,
    maxActiveDownloads: intInRange(obj.maxActiveDownloads, 1, 20, DEFAULT_ACQUISITION_SETTINGS.maxActiveDownloads),
    autoStartSingleFile: boolOr(obj.autoStartSingleFile, DEFAULT_ACQUISITION_SETTINGS.autoStartSingleFile),
    defaultSeedingEnabled: boolOr(obj.defaultSeedingEnabled, DEFAULT_ACQUISITION_SETTINGS.defaultSeedingEnabled),
    defaultSeedRatio: numInRange(obj.defaultSeedRatio, 0, 100, DEFAULT_ACQUISITION_SETTINGS.defaultSeedRatio),
    useDefaultTrackers: boolOr(obj.useDefaultTrackers, DEFAULT_ACQUISITION_SETTINGS.useDefaultTrackers),
    customTrackers,
    socksProxyUrl,
    natUpnp: boolOr(obj.natUpnp, DEFAULT_ACQUISITION_SETTINGS.natUpnp),
    enableUtp: boolOr(obj.enableUtp, DEFAULT_ACQUISITION_SETTINGS.enableUtp),
    listenPort,
    maxPeersPerTorrent: intInRange(obj.maxPeersPerTorrent, 10, 500, DEFAULT_ACQUISITION_SETTINGS.maxPeersPerTorrent),
  };
}

export function readAcquisitionSettings(sqlite: SqliteDb): AcquisitionSettings {
  const row = sqlite.prepare("SELECT value FROM schema_meta WHERE key = ?").get(ACQUISITION_SETTINGS_META_KEY) as { value?: string } | undefined;
  if (!row?.value) return { ...DEFAULT_ACQUISITION_SETTINGS, customTrackers: [] };
  try {
    return parseAcquisitionSettingsTolerant(JSON.parse(row.value));
  } catch {
    return { ...DEFAULT_ACQUISITION_SETTINGS, customTrackers: [] };
  }
}

export function writeAcquisitionSettings(
  sqlite: SqliteDb,
  current: AcquisitionSettings,
  patch: AcquisitionSettingsPatch,
): { next: AcquisitionSettings; startupChanged: boolean } {
  const parsed = AcquisitionSettingsPatchSchema.parse(patch);
  const next: AcquisitionSettings = {
    ...current,
    ...parsed,
    customTrackers: parsed.customTrackers !== undefined
      ? [...new Set(parsed.customTrackers.map((item) => item.trim()).filter(Boolean))]
      : [...current.customTrackers],
  };
  const startupChanged = STARTUP_ONLY_SETTING_KEYS.some((key) => current[key] !== next[key]);
  sqlite.prepare("INSERT OR REPLACE INTO schema_meta(key, value) VALUES (?, ?)").run(
    ACQUISITION_SETTINGS_META_KEY,
    JSON.stringify(next),
  );
  return { next, startupChanged };
}
