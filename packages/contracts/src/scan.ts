export type ScanKind = "novel" | "comic" | "video";

export type ScanSchedule = { onStartup: boolean; intervalMinutes: 0 | 30 | 60 | 360 | 1440 };

export type ScanStage = "queued" | "discover" | "compare" | "fingerprint" | "import" | "covers" | "finish";
export type ScanStatus = "queued" | "running" | "done" | "cancelled" | "failed" | "interrupted";
export type ScanTrigger = "manual" | "startup" | "schedule" | "add";

export type ScanJob = {
  id: string;
  pathId: string;
  path: string;
  mediaKind: ScanKind;
  trigger: ScanTrigger;
  status: ScanStatus;
  stage: ScanStage;
  processed: number;
  total: number;
  current: string | null;
  added: number;
  changed: number;
  moved: number;
  unavailable: number;
  failed: number;
  skipped: number;
  /** Folders the scan could not open (no permission, removed while it ran). */
  unreadable: number;
  truncated: boolean;
  error: { code: string; message: string } | null;
  startedAt: string | null;
  finishedAt: string | null;
};

export type LibraryPath = {
  id: string;
  path: string;
  mediaKind: ScanKind;
  autoScan: boolean;
  createdAt: string;
  lastScanAt: string | null;
  lastScan: Pick<ScanJob, "status" | "added" | "changed" | "moved" | "unavailable" | "failed" | "skipped" | "unreadable" | "truncated" | "error"> | null;
  files: { present: number; unavailable: number; failed: number };
  reachable: boolean;
};
