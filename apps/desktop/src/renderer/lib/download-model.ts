import type { AcquisitionStatusFilter } from "@manga/contracts";
import type { MessageKey, Translator } from "@manga/i18n";
import type { CommandError } from "./api.ts";
import { bytesLabel } from "./plugin-model.ts";

export { bytesLabel };

export type DownloadState =
  | "metadata"
  | "choosing"
  | "queued"
  | "downloading"
  | "verifying"
  | "publishing"
  | "importing"
  | "done"
  | "paused"
  | "failed"
  | "cancelled";

export type DownloadStage = "transfer" | "publish" | "import";
export type DownloadBudget = { maxBytes?: number; downKbps?: number; upKbps?: number };

export type DownloadEntry = {
  index: number;
  path: string;
  length: number;
  downloadedBytes: number;
  selected: boolean;
  verified: boolean;
  publishState: "none" | "verified" | "published" | "conflict";
  targetPath: string | null;
  importState: "pending" | "imported" | "skipped" | "failed";
  resourceId: string | null;
  mediaKind?: string | null;
  note: string | null;
};

export type DownloadJob = {
  id: string;
  name: string;
  state: DownloadState;
  pausedReason: "user" | "engine" | null;
  stage: DownloadStage | null;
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
  budget: DownloadBudget;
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
  entries?: DownloadEntry[];
};

export type DownloadPeer = {
  address: string;
  client?: string | null;
  connKind?: "tcp" | "utp" | "socks" | "unknown" | string | null;
  state: string;
  downloadedBytes: number;
  uploadedBytes: number;
  errors?: number;
  checkedPieces?: number;
};

export function normalizePeerConnKind(raw: string | null | undefined): "tcp" | "utp" | "socks" | "unknown" {
  const lower = (raw ?? "").trim().toLowerCase();
  if (lower === "tcp" || lower === "utp" || lower === "socks") return lower;
  return "unknown";
}

export type DownloadPeerCounts = {
  queued: number;
  connecting: number;
  live: number;
  seen: number;
  dead: number;
  seeders: number;
};

export type DownloadInspectView = {
  jobId: string;
  infoHash: string | null;
  state: DownloadState;
  dht: { enabled: boolean; nodes: number; port: number | null };
  peers: DownloadPeer[];
  peerCounts: DownloadPeerCounts;
  trackers: string[];
  stalled: boolean;
  stallHint: "no-peers" | "dht-bootstrapping" | "paused" | "queued" | null;
  engineVersion: string | null;
  enginePid: number | null;
  fileProgress: Record<number, number>;
};

export type DownloadEngine = { available: boolean; running: boolean; engineId: string; state: string; reason: "no-engine" | null };
export type DownloadList = { engine: DownloadEngine; jobs: DownloadJob[] };
export type LibraryPathOption = { id: string; path: string; mediaKind: string; reachable: boolean };

const ERROR_CODES = ["PATH_ESCAPE", "INVALID_SOURCE", "METADATA_TIMEOUT", "PIECE_VERIFY", "QUOTA_EXCEEDED", "DISK_FULL", "WRITE_DENIED", "LOCATION_UNAVAILABLE", "RESUME_INCOMPATIBLE", "STAGED_MISSING", "STAGED_CHANGED", "PUBLISH_CONFLICT", "COPY_MISMATCH", "PUBLISH_FAILED", "SCAN_FAILED", "IMPORT_FAILED", "ENGINE", "ENGINE_UNAVAILABLE"];
const REASONS = ["source", "duplicate", "subdir", "state", "index", "seed-impossible", "no-engine", "not-running", "path-unreachable", "bt-v2"];

/** The sentence for why a job stopped; the engine's own message is shown only where the sentence has a place for it. */
export function errorKey(code: string): MessageKey {
  return (ERROR_CODES.includes(code) ? `downloads.error.${code}` : "downloads.error.other") as MessageKey;
}

/** The sentence for why a command about a download was refused, from the reason the host gave or, failing that, the error's code. */
export function reasonKey(error: CommandError): MessageKey | null {
  const reason = (error.details as { reason?: string } | undefined)?.reason;
  if (reason && REASONS.includes(reason)) return `downloads.reason.${reason}` as MessageKey;
  if (error.code === "QUOTA_EXCEEDED" || error.code === "DISK_FULL") return `downloads.reason.${error.code}` as MessageKey;
  return null;
}

/** What a job is doing, for the progress bar: the share of the chosen files that has arrived, or null when that is not known yet. */
export function progressOf(job: DownloadJob): number | null {
  if (job.state === "done" || job.state === "publishing" || job.state === "importing") return 1;
  if (!job.selectedBytes) return null;
  return Math.max(0, Math.min(1, job.downloadedBytes / job.selectedBytes));
}

/** Jobs that are still going to change by themselves, newest first; the rest after them in the order the host gave. */
export function mergeJob(list: DownloadJob[], next: DownloadJob): DownloadJob[] {
  const at = list.findIndex((job) => job.id === next.id);
  if (at < 0) return [next, ...list];
  const copy = list.slice();
  copy[at] = { ...next, entries: next.entries ?? list[at]!.entries };
  return copy;
}

export const speedLabel = (bytesPerSecond: number): string => bytesLabel(Math.round(bytesPerSecond));

/** Human-readable global speed limit summary for toolbar and sidebar pills. */
export function formatSpeedLimits(t: Translator["t"], limits: { downKbps: number; upKbps: number }): string {
  const parts: string[] = [];
  if (limits.downKbps > 0) parts.push(t("downloads.speedPill.down", { speed: `${speedLabel(limits.downKbps * 1024)}/s` }));
  if (limits.upKbps > 0) parts.push(t("downloads.speedPill.up", { speed: `${speedLabel(limits.upKbps * 1024)}/s` }));
  if (parts.length === 0) return t("downloads.speedPill.unlimited");
  return t("downloads.speedPill.limited", { value: parts.join(" · ") });
}

/** Formats remaining seconds into concise Chinese ETA text. */
export function etaLabel(t: Translator["t"], seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds >= 86_400) return t("downloads.eta.long");
  const total = Math.ceil(seconds);
  if (total < 60) return t("downloads.eta.seconds", { n: total });
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return t("downloads.eta.hours", { h: hours, m: mins });
  return t("downloads.eta.minutes", { m: mins, s: secs });
}

/** The last name of a folder, for showing a library path without writing where it is on the machine. */
export const folderName = (value: string): string => value.split(/[\\/]/).filter(Boolean).pop() ?? value;

/** Whether a job can have its file selection modified (in choosing or via explicit edit mode in detail drawer). */
export const canEditFiles = (job: DownloadJob): boolean =>
  job.state === "choosing" || job.state === "queued" || job.state === "paused" || job.state === "downloading";

/** Matches a download job against the active sidebar status filter and optional workId filter. */
export function matchesDownloadFilter(
  job: DownloadJob,
  filter: AcquisitionStatusFilter,
  workId?: string | null,
): boolean {
  if (workId && job.workId !== workId) return false;
  switch (filter) {
    case "all": return true;
    case "active":
      return job.state === "metadata"
        || job.state === "choosing"
        || job.state === "downloading"
        || job.state === "verifying"
        || job.state === "publishing"
        || job.state === "importing";
    case "queued": return job.state === "queued";
    case "paused": return job.state === "paused";
    case "seeding": return job.state === "done" && (job.seeding.enabled || job.seeding.active);
    case "done": return job.state === "done";
    case "problem": return job.state === "failed" || job.state === "cancelled";
  }
}

/** Splits pasted magnet input into trimmed non-empty lines; detects batch mode when 2+ magnet URIs are present. */
export function parseMagnetInput(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

// ---------------------------------------------------------------------------------------------------- Folder-Tree & Smart Presets

export type FileTreeFolderNode = {
  kind: "folder";
  key: string;
  name: string;
  children: FileTreeNode[];
  leafIndexes: number[];
  totalBytes: number;
  downloadedBytes: number;
};

export type FileTreeLeafNode = {
  kind: "file";
  key: string;
  name: string;
  entry: DownloadEntry;
};

export type FileTreeNode = FileTreeFolderNode | FileTreeLeafNode;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Builds a nested folder tree from flat slash-delimited torrent entry paths. */
export function buildFileTree(entries: readonly DownloadEntry[]): FileTreeNode[] {
  type MutableFolder = {
    key: string;
    name: string;
    folders: Map<string, MutableFolder>;
    files: FileTreeLeafNode[];
  };
  const root: MutableFolder = { key: "", name: "", folders: new Map(), files: [] };

  for (const entry of entries) {
    const parts = entry.path.split("/").filter(Boolean);
    if (parts.length === 0) continue;
    let current = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i]!;
      const key = current.key ? `${current.key}/${seg}` : seg;
      let child = current.folders.get(seg);
      if (!child) {
        child = { key, name: seg, folders: new Map(), files: [] };
        current.folders.set(seg, child);
      }
      current = child;
    }
    const fileName = parts[parts.length - 1]!;
    current.files.push({ kind: "file", key: `${entry.index}:${entry.path}`, name: fileName, entry });
  }

  const finalize = (folder: MutableFolder): FileTreeNode[] => {
    const folderNodes: FileTreeFolderNode[] = [...folder.folders.values()]
      .sort((a, b) => collator.compare(a.name, b.name))
      .map((child) => {
        const children = finalize(child);
        const leafIndexes: number[] = [];
        let totalBytes = 0;
        let downloadedBytes = 0;
        for (const node of children) {
          if (node.kind === "file") {
            leafIndexes.push(node.entry.index);
            totalBytes += node.entry.length;
            downloadedBytes += Math.min(node.entry.downloadedBytes, node.entry.length);
          } else {
            leafIndexes.push(...node.leafIndexes);
            totalBytes += node.totalBytes;
            downloadedBytes += node.downloadedBytes;
          }
        }
        return { kind: "folder", key: child.key, name: child.name, children, leafIndexes, totalBytes, downloadedBytes };
      });
    const fileNodes = folder.files.slice().sort((a, b) => collator.compare(a.name, b.name));
    return [...folderNodes, ...fileNodes];
  };

  return finalize(root);
}

/** Filters entries by a case-insensitive substring match against relative path. */
export function filterEntriesByQuery(entries: readonly DownloadEntry[], query: string): DownloadEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...entries];
  return entries.filter((entry) => entry.path.toLowerCase().includes(needle));
}

const VIDEO_OR_SUBTITLE_EXT = /\.(?:mp4|mkv|avi|mov|wmv|flv|webm|m4v|ts|m2ts|ass|ssa|srt|vtt|sub|sup|idx)$/i;
const FONT_OR_META_EXT = /\.(?:ttf|otf|ttc|woff|woff2|eot|nfo|url|sfv|md5|sha1|sha256|log|cue)$/i;
const EXTRAS_SEGMENT = /(?:^|\/)(?:sp|sps|specials?|extras?|bonus|pv|cm|menu|menus|ncop|nced|ost|cd|cds|music|scans?|booklets?|fonts?|samples?|\u7279\u5178|\u626b\u56fe|\u5b57\u4f53|\u97f3\u4e50|\u8d60\u54c1)(?:\/|$)/i;
const EXTRAS_FILENAME = /(?:^|[\s._[\]()-])(?:ncop|nced|pv\d*|cm\d*|menu\d*|creditless|sample|preview|fontpack|fonts)(?:$|[\s._[\]()-])/i;

/** Smart preset: keep only video and subtitle files. */
export function presetVideoAndSubtitles(entries: readonly DownloadEntry[]): Set<number> {
  return new Set(entries.filter((entry) => VIDEO_OR_SUBTITLE_EXT.test(entry.path)).map((entry) => entry.index));
}

/** Smart preset: keep main content while excluding extras, SP/PV/NCOP/NCED/Scans/CDs, fonts, and checksum/NFO metadata files. */
export function presetExcludeExtrasAndFonts(entries: readonly DownloadEntry[]): Set<number> {
  return new Set(
    entries
      .filter((entry) => {
        if (FONT_OR_META_EXT.test(entry.path)) return false;
        if (EXTRAS_SEGMENT.test(entry.path)) return false;
        const base = entry.path.split("/").pop() ?? entry.path;
        if (EXTRAS_FILENAME.test(base)) return false;
        return true;
      })
      .map((entry) => entry.index),
  );
}
