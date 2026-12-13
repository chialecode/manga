import { z } from "zod";

/**
 * Acquisition (ACQ-01—03): a plan to fetch something from a source, through the built-in BitTorrent engine, into a folder the person already
 * authorized as a library path; and what the job goes through on the way. The states are the ones the person sees.
 */

/** What a job is doing. `choosing` waits for the person to pick files once the torrent's file list is known; `queued` waits for an active download slot. */
export const ACQUISITION_STATES = [
  "metadata",
  "choosing",
  "queued",
  "downloading",
  "verifying",
  "publishing",
  "importing",
  "done",
  "paused",
  "failed",
  "cancelled",
] as const;
export type AcquisitionState = (typeof ACQUISITION_STATES)[number];

/** The states a job ends in; nothing happens to a job in one of them until the person acts. */
export const ACQUISITION_TERMINAL: readonly AcquisitionState[] = ["done", "failed", "cancelled"];

/** Why a paused job is paused: the person paused it, or the engine went away (the download module was turned off or the engine ended). */
export const ACQUISITION_PAUSE_REASONS = ["user", "engine"] as const;
export type AcquisitionPauseReason = (typeof ACQUISITION_PAUSE_REASONS)[number];

/** Where a failed job stopped, so the right retry is offered: the transfer, the publishing of its files, or the import. */
export const ACQUISITION_STAGES = ["transfer", "publish", "import"] as const;
export type AcquisitionStage = (typeof ACQUISITION_STAGES)[number];

export const ACQUISITION_PUBLISH_STATES = ["none", "verified", "published", "conflict"] as const;
export type AcquisitionPublishState = (typeof ACQUISITION_PUBLISH_STATES)[number];
export const ACQUISITION_IMPORT_STATES = ["pending", "imported", "skipped", "failed"] as const;
export type AcquisitionImportState = (typeof ACQUISITION_IMPORT_STATES)[number];

/** Sidebar status filters for the Downloads workspace. */
export const ACQUISITION_STATUS_FILTERS = ["all", "active", "queued", "paused", "seeding", "done", "problem"] as const;
export type AcquisitionStatusFilter = (typeof ACQUISITION_STATUS_FILTERS)[number];

/** What the person set aside for a job: the most it may take in, the speeds it may use. 0 or absent means no limit. */
export type AcquisitionBudget = { maxBytes?: number; downKbps?: number; upKbps?: number };

const TRACKER_URL_RE = /^(?:https?|udp):\/\/[^\s"'<>]+$/i;
const SOCKS5_URL_RE = /^socks5h?:\/\/[^\s"'<>]+$/i;

export function isValidTrackerUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512 || !TRACKER_URL_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "udp:") && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function isValidSocksProxyUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512 || trimmed.includes("@") || !SOCKS5_URL_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return false;
    return (parsed.protocol === "socks5:" || parsed.protocol === "socks5h:") && Boolean(parsed.hostname) && Boolean(parsed.port);
  } catch {
    return false;
  }
}

export const AcquisitionSettingsSchema = z.object({
  /** Unified global download speed limit in KB/s (0 = unlimited). */
  downKbps: z.number().int().min(0).max(10_000_000),
  /** Unified global upload speed limit in KB/s (0 = unlimited). */
  upKbps: z.number().int().min(0).max(10_000_000),
  /** Default library path id pre-selected when adding downloads (`null` = first reachable path). */
  defaultLibraryPathId: z.string().min(1).max(256).nullable(),
  /** Maximum concurrent active downloads before additional jobs enter `queued`. */
  maxActiveDownloads: z.number().int().min(1).max(20),
  /** Auto-start single-file torrents without pausing in `choosing`. */
  autoStartSingleFile: z.boolean(),
  /** Default seeding state for newly completed downloads (opt-in: false by default). */
  defaultSeedingEnabled: z.boolean(),
  /** Default seeding ratio when seeding is enabled (0 = unlimited). */
  defaultSeedRatio: z.number().min(0).max(100),
  /** Append built-in curated public + ACG fallback trackers for non-private public torrents. */
  useDefaultTrackers: z.boolean(),
  /** Additional user-configured fallback tracker URLs (`udp://`, `http://`, `https://`). */
  customTrackers: z.array(z.string().trim().refine(isValidTrackerUrl, { message: "tracker must be an http://, https://, or udp:// URL" })).max(200),
  /** Optional SOCKS5 proxy URL (`socks5://` or `socks5h://`, with host and port) for BitTorrent traffic. */
  socksProxyUrl: z.union([
    z.null(),
    z.literal(""),
    z.string().trim().refine(isValidSocksProxyUrl, { message: "proxy must be a socks5:// or socks5h:// URL with host and port" }),
  ]).transform((val) => (val && val.trim() ? val.trim() : null)),
  /** Enable router UPnP port forwarding when public networking is active. */
  natUpnp: z.boolean(),
  /** Enable experimental uTP listener & transport in `rqbit`. */
  enableUtp: z.boolean(),
  /** Optional fixed TCP listen port (`1024..65535`), or `null` for automatic port selection. */
  listenPort: z.number().int().min(1024).max(65535).nullable(),
  /** Maximum connected peers per torrent. */
  maxPeersPerTorrent: z.number().int().min(10).max(500),
}).strict();

export type AcquisitionSettings = z.infer<typeof AcquisitionSettingsSchema>;

export const AcquisitionSettingsPatchSchema = AcquisitionSettingsSchema.partial().strict();
export type AcquisitionSettingsPatch = z.infer<typeof AcquisitionSettingsPatchSchema>;

export const DEFAULT_ACQUISITION_SETTINGS: AcquisitionSettings = {
  downKbps: 0,
  upKbps: 0,
  defaultLibraryPathId: null,
  maxActiveDownloads: 3,
  autoStartSingleFile: true,
  defaultSeedingEnabled: false,
  defaultSeedRatio: 1,
  useDefaultTrackers: true,
  customTrackers: [],
  socksProxyUrl: null,
  natUpnp: true,
  enableUtp: false,
  listenPort: null,
  maxPeersPerTorrent: 128,
};

/** What an import leaves for each file: which resource it became, so a retry finds it again instead of adding another. */
export type ImportReceipt = {
  idempotencyKey: string;
  jobId: string;
  entryId: number;
  fingerprint: string;
  resourceId: string;
  resourceRevisionId: string;
};

export type AcquisitionEntryView = {
  index: number;
  path: string;
  length: number;
  downloadedBytes: number;
  selected: boolean;
  verified: boolean;
  publishState: AcquisitionPublishState;
  /** Where the file is in the library, relative to the library path; null until it is published. */
  targetPath: string | null;
  importState: AcquisitionImportState;
  resourceId: string | null;
  mediaKind?: string | null;
  note: string | null;
};

export type AcquisitionJobView = {
  id: string;
  name: string;
  state: AcquisitionState;
  pausedReason: AcquisitionPauseReason | null;
  stage: AcquisitionStage | null;
  error: { code: string; message: string } | null;
  infoHash: string | null;
  pathId: string;
  subdir: string;
  workId: string | null;
  workTitle: string | null;
  sourceId: string | null;
  externalRef: string | null;
  externalUrl: string | null;
  queuePosition: number | null;
  budget: AcquisitionBudget;
  totalBytes: number;
  selectedBytes: number;
  downloadedBytes: number;
  uploadedBytes: number;
  etaSeconds: number | null;
  speeds: { down: number; up: number; peers: number };
  counts: { files: number; selected: number; published: number; imported: number; skipped: number; failed: number };
  seeding: { enabled: boolean; active: boolean; ratio: number; upKbps: number; possible: boolean };
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  entries?: AcquisitionEntryView[];
};
