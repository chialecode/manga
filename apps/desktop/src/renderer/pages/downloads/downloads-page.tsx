import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  AlertCircle, CheckCircle2, Download, FileUp, Film, FolderOpen, Gauge, Info, Pause, Play, Plus, RefreshCw, Share2, Square, Trash2, X,
} from "lucide-react";
import { DEFAULT_ACQUISITION_SETTINGS, type AcquisitionSettings, type AcquisitionStatusFilter } from "@manga/contracts";
import type { MessageKey, Translator } from "@manga/i18n";
import { asArray, attempt, type CommandError } from "../../lib/api.ts";
import {
  bytesLabel, errorKey, etaLabel, formatSpeedLimits, matchesDownloadFilter, mergeJob, progressOf, reasonKey, speedLabel,
  type DownloadJob, type DownloadList, type LibraryPathOption,
} from "../../lib/download-model.ts";
import type { SettingsPageId } from "../../lib/shell-model.ts";
import type { WorkMediaKind } from "../../lib/works.ts";
import { Modal } from "../../components/modal.tsx";
import { AddDownloadModal } from "./add-download-modal.tsx";
import { DownloadFileTree } from "./file-tree.tsx";
import { TaskDetailDrawer } from "./task-detail-drawer.tsx";
import type { DownloadsLaunchOptions } from "../../workspace/services.tsx";
import { DownloadSearchView } from "./search-view.tsx";

type T = Translator["t"];

/**
 * The downloads page (ACQ-01—03): lifecycle-separated download manager powered by the built-in BitTorrent engine.
 * - `choosing`: inline folder-tree file selector with smart presets and filename search.
 * - active / queued / paused: compact download-manager row with themed progress bar, speeds, ETA, and peers.
 * - `done`: completed row with 1-click Open, Show in Folder, Seeding, Detail Drawer, and Remove.
 * - Clicking any task or `详情` opens the 3-tab Task Detail Drawer (Files / Peers / Trackers & Diagnostics).
 * - Dragging a `.torrent` anywhere onto the page opens the Add-Task Modal pre-filled with that file.
 */
export function DownloadsPage(props: {
  t: T;
  filter?: AcquisitionStatusFilter;
  workId?: string | null;
  tab?: "tasks" | "search";
  focusJobId?: string | null;
  launch?: (DownloadsLaunchOptions & { n: number }) | null;
  onConsumeLaunch?: (n: number) => void;
  onFilterChange?: (next: { filter?: AcquisitionStatusFilter; workId?: string | null; tab?: "tasks" | "search" }) => void;
  onOpenSettings: (page: SettingsPageId) => void;
  onOpenResource?: (input: { resourceId: string; mediaKind?: WorkMediaKind | null; workId?: string | null }) => void;
  onOpenWork?: (workId: string, options?: { title?: string }) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  /** Called when something was added to the library, so shelves show it. */
  onLibraryChanged?: () => void;
}) {
  const { t } = props;
  const activeFilter: AcquisitionStatusFilter = props.filter ?? "all";
  const activeWorkId = props.workId ?? null;
  const [view, setView] = useState<"tasks" | "search">(props.tab === "search" || props.launch?.view === "search" ? "search" : "tasks");
  const lastLaunchN = useRef(0);
  useEffect(() => {
    if (props.tab) setView(props.tab);
  }, [props.tab]);
  useEffect(() => {
    if (!props.launch || props.launch.n === lastLaunchN.current) return;
    lastLaunchN.current = props.launch.n;
    if (props.launch.view === "search" || props.launch.query) setView("search");
    else if (props.launch.view === "tasks") {
      setView("tasks");
      props.onConsumeLaunch?.(props.launch.n);
    }
  }, [props.launch, props.onConsumeLaunch]);
  const switchView = (next: "tasks" | "search") => {
    setView(next);
    if (next === "tasks" && props.launch) props.onConsumeLaunch?.(props.launch.n);
    props.onFilterChange?.({ tab: next });
  };
  const [list, setList] = useState<DownloadList | null>(null);
  const [paths, setPaths] = useState<LibraryPathOption[]>([]);
  const [settings, setSettings] = useState<AcquisitionSettings>(DEFAULT_ACQUISITION_SETTINGS);
  const [picked, setPicked] = useState<Record<string, Set<number>>>({});
  const [detailJobId, setDetailJobId] = useState<string | null>(props.focusJobId ?? null);
  const [addOpen, setAddOpen] = useState(false);
  const [droppedFile, setDroppedFile] = useState<{ pathHandle: string; name: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [defaultKind, setDefaultKind] = useState("video");
  const [cancelling, setCancelling] = useState<DownloadJob | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const dragDepth = useRef(0);
  const alive = useRef(true);
  const known = useRef<DownloadList | null>(null);
  const detailIdRef = useRef(detailJobId);
  detailIdRef.current = detailJobId;
  const callbacksRef = useRef({ onError: props.onError, onNotice: props.onNotice, onLibraryChanged: props.onLibraryChanged, t });
  callbacksRef.current = { onError: props.onError, onNotice: props.onNotice, onLibraryChanged: props.onLibraryChanged, t };
  useEffect(() => () => { alive.current = false; }, []);

  useEffect(() => {
    if (props.focusJobId) setDetailJobId(props.focusJobId);
  }, [props.focusJobId]);

  const failure = useCallback((error: CommandError): string => {
    const key = reasonKey(error);
    return key ? t(key) : error.message;
  }, [t]);

  const put = useCallback((next: DownloadList | ((current: DownloadList | null) => DownloadList | null)) => {
    const value = typeof next === "function" ? next(known.current) : next;
    known.current = value;
    setList(value);
  }, []);

  const handleJobUpdated = useCallback((updated: DownloadJob) => {
    put((current) => (current ? { ...current, jobs: mergeJob(current.jobs, updated) } : current));
  }, [put]);

  /** A job with its files, for choosing cards, done cards (1-click open), and the detail drawer. */
  const refreshJob = useCallback(async (jobId: string) => {
    const result = await attempt<{ job: DownloadJob }>("acquisition.get", { jobId });
    if (!alive.current || !result.ok) return;
    put((current) => (current ? { ...current, jobs: mergeJob(current.jobs, result.value.job) } : current));
    const job = result.value.job;
    if (job.state === "choosing" && job.entries) {
      const before = job.entries.filter((entry) => entry.selected).map((entry) => entry.index);
      setPicked((all) => (all[jobId] ? all : { ...all, [jobId]: new Set(before.length ? before : job.entries!.map((entry) => entry.index)) }));
    }
  }, [put]);

  const loadSettings = useCallback(async () => {
    const res = await attempt<{ settings: AcquisitionSettings }>("acquisition.getSettings", {});
    if (alive.current && res.ok && res.value?.settings) setSettings(res.value.settings);
  }, []);

  const load = useCallback(async () => {
    const [downloads, library, cfg] = await Promise.all([
      attempt<DownloadList>("acquisition.list", {}),
      attempt<{ paths: LibraryPathOption[] }>("library.paths.list", {}),
      attempt<{ settings: AcquisitionSettings }>("acquisition.getSettings", {}),
    ]);
    if (!alive.current) return;
    if (!downloads.ok) { callbacksRef.current.onError(failure(downloads.error)); return; }
    const jobs = asArray<DownloadJob>(downloads.value.jobs);
    put({ engine: downloads.value.engine, jobs });
    if (library.ok) setPaths(asArray<LibraryPathOption>(library.value.paths));
    if (cfg.ok && cfg.value?.settings) setSettings(cfg.value.settings);
    for (const job of jobs) {
      if (job.state === "choosing" || job.state === "done") void refreshJob(job.id);
    }
  }, [failure, put, refreshJob]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const off = window.manga.onNotice?.((notice) => {
      const payload = notice.payload as { jobId?: string; job?: DownloadJob; removed?: boolean; name?: string; reason?: string; settings?: AcquisitionSettings };
      if (notice.topic === "plugin.changed") { void load(); return; }
      if (notice.topic === "acquisition.settingsChanged") {
        if (payload.settings) setSettings(payload.settings);
        else void loadSettings();
        return;
      }
      if (notice.topic === "acquisition.done") {
        callbacksRef.current.onNotice(callbacksRef.current.t("downloads.notice.done", { name: payload.name ?? "" }));
        callbacksRef.current.onLibraryChanged?.();
        return;
      }
      if (notice.topic === "acquisition.seedStopped") {
        callbacksRef.current.onNotice(callbacksRef.current.t(payload.reason === "error" ? "downloads.notice.seedFailed" : "downloads.notice.seedStopped", { name: payload.name ?? "" }));
        void load();
        return;
      }
      if (notice.topic !== "acquisition.changed" || !payload.jobId) return;
      if (payload.removed) {
        put((current) => (current ? { ...current, jobs: current.jobs.filter((job) => job.id !== payload.jobId) } : current));
        if (detailIdRef.current === payload.jobId) setDetailJobId(null);
        return;
      }
      const job = payload.job;
      if (!job) return;
      const before = known.current?.jobs.find((item) => item.id === job.id);
      put((current) => (current ? { ...current, jobs: mergeJob(current.jobs, job) } : current));
      const needsFiles = job.state === "choosing" || job.state === "done" || job.state === "failed" || detailIdRef.current === job.id;
      if (needsFiles && (before?.state !== job.state || !before?.entries)) void refreshJob(job.id);
    });
    return () => { off?.(); };
  }, [load, loadSettings, put, refreshJob]);

  async function ensureDefault(mediaKind: string): Promise<string | null> {
    const result = await attempt<{ path: LibraryPathOption; created: boolean }>("library.paths.ensureDownloads", { mediaKind });
    if (!alive.current) return null;
    if (!result.ok) { callbacksRef.current.onError(failure(result.error)); return null; }
    const library = await attempt<{ paths: LibraryPathOption[] }>("library.paths.list", {});
    if (alive.current && library.ok) setPaths(asArray<LibraryPathOption>(library.value.paths));
    return result.value.path.id;
  }

  async function run<R>(jobId: string, commandId: string, input: Record<string, unknown>): Promise<{ ok: true; value: R } | { ok: false }> {
    if (busy) return { ok: false };
    setBusy(jobId);
    const result = await attempt<R>(commandId, { jobId, ...input });
    if (!alive.current) return { ok: false };
    setBusy(null);
    if (!result.ok) { callbacksRef.current.onError(failure(result.error)); void refreshJob(jobId); return { ok: false }; }
    const value = result.value as { job?: DownloadJob };
    if (value.job) put((current) => (current ? { ...current, jobs: mergeJob(current.jobs, value.job!) } : current));
    return { ok: true, value: result.value };
  }

  const revealEntry = async (jobId: string, entryIndex?: number) => {
    const result = await attempt<{ revealed: boolean }>("acquisition.revealEntry", {
      jobId,
      ...(entryIndex !== undefined ? { entryIndex } : {}),
    });
    if (!alive.current) return;
    if (!result.ok) props.onError(failure(result.error));
  };

  const handleDragEnter = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };

  const handleDrop = async (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    const torrent = files.find((item) => item.name.toLowerCase().endsWith(".torrent"));
    if (!torrent) {
      props.onError(t("downloads.drop.invalid"));
      return;
    }
    if (!window.manga.stashAttachment) {
      props.onError(t("downloads.drop.invalid"));
      return;
    }
    try {
      const buffer = await torrent.arrayBuffer();
      const stashed = await window.manga.stashAttachment({
        name: torrent.name,
        mimeType: "application/x-bittorrent",
        bytes: new Uint8Array(buffer),
      });
      if (!alive.current || !stashed) {
        props.onError(t("downloads.drop.invalid"));
        return;
      }
      setDroppedFile({ pathHandle: stashed.pathHandle, name: stashed.name });
      setAddOpen(true);
    } catch {
      if (alive.current) props.onError(t("downloads.drop.invalid"));
    }
  };

  const allJobs = list?.jobs ?? [];
  const visibleJobs = useMemo(
    () => allJobs.filter((job) => matchesDownloadFilter(job, activeFilter, activeWorkId)),
    [allJobs, activeFilter, activeWorkId],
  );
  const activeWorkTitle = useMemo(() => {
    if (!activeWorkId) return null;
    return allJobs.find((job) => job.workId === activeWorkId)?.workTitle ?? activeWorkId;
  }, [allJobs, activeWorkId]);
  const detailJob = detailJobId ? allJobs.find((job) => job.id === detailJobId) ?? null : null;
  const engine = list?.engine;
  const speedText = formatSpeedLimits(t, { downKbps: settings.downKbps, upKbps: settings.upKbps });
  const headingLabel = activeFilter === "all" ? t("downloads.title") : `${t("downloads.title")} · ${t(`downloads.filter.${activeFilter}` as MessageKey)}`;

  return (
    <section
      className={`downloads-page${dragging ? " downloads-page-dragging" : ""}`}
      data-testid="page-downloads"
      aria-labelledby="downloads-title"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(event) => void handleDrop(event)}
    >
      <header className="dl-toolbar">
        <div className="dl-toolbar-left">
          <h2 id="downloads-title">{view === "search" ? t("downloads.tab.search") : headingLabel}</h2>
          <div className="downloads-view-tabs" role="tablist" aria-label={t("downloads.title")}>
            <button
              type="button"
              role="tab"
              aria-selected={view === "tasks"}
              className={`downloads-view-tab${view === "tasks" ? " is-active" : ""}`}
              data-testid="downloads-view-tasks"
              onClick={() => switchView("tasks")}
            >
              {t("downloads.tab.tasks")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "search"}
              className={`downloads-view-tab${view === "search" ? " is-active" : ""}`}
              data-testid="downloads-view-search"
              onClick={() => switchView("search")}
            >
              {t("downloads.tab.search")}
            </button>
          </div>
          <span
            className={`dl-engine-pill${engine?.running ? " dl-engine-ok" : " dl-engine-warn"}`}
            data-testid="downloads-engine"
            data-running={engine?.running ? "yes" : "no"}
          >
            <span className="dl-engine-dot" aria-hidden="true" />
            {t(engine?.running ? "downloads.engine.running" : "downloads.engine.none")}
          </span>
        </div>
        <div className="dl-toolbar-right">
          <button
            type="button"
            className="dl-speed-pill"
            data-testid="downloads-speed-pill"
            onClick={() => props.onOpenSettings("downloads")}
          >
            <Gauge size={14} aria-hidden="true" />
            <span>{speedText}</span>
          </button>
          <button
            type="button"
            className="primary-button"
            data-testid="downloads-add"
            onClick={() => { setDroppedFile(null); setAddOpen(true); }}
          >
            <Plus size={15} aria-hidden="true" />
            <span>{t("downloads.toolbar.add")}</span>
          </button>
        </div>
      </header>

      {engine && !engine.running ? (
        <div className="dl-banner dl-banner-warn" role="alert" data-testid="downloads-engine-missing">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{t("downloads.engine.missingBanner")}</span>
        </div>
      ) : null}

      {view === "search" ? (
        <DownloadSearchView
          t={t}
          paths={paths}
          defaultLibraryPathId={settings.defaultLibraryPathId}
          engineRunning={Boolean(engine?.running)}
          launch={props.launch ?? null}
          onConsumeLaunch={props.onConsumeLaunch}
          onEnsureDefault={ensureDefault}
          onOpenSettings={props.onOpenSettings}
          onAdded={(job) => { put((current) => (current ? { ...current, jobs: mergeJob(current.jobs, job) } : current)); }}
          onError={props.onError}
          onNotice={props.onNotice}
          failure={failure}
        />
      ) : (
        <>
          {list !== null && paths.length === 0 ? (
            <div className="dl-setup-callout" data-testid="downloads-add-no-path">
              <p className="detail-muted">{t("downloads.add.pathNone")}</p>
              <div className="dl-setup-actions">
                <span className="detail-muted">{t("downloads.add.defaultHint")}</span>
                <select aria-label={t("library.path.kind")} data-testid="downloads-default-kind" value={defaultKind} onChange={(event) => setDefaultKind(event.target.value)}>
                  {(["video", "comic", "novel"] as const).map((kind) => <option key={kind} value={kind}>{t(`shelf.kind.${kind}`)}</option>)}
                </select>
                <button type="button" className="secondary-button btn-sm" data-testid="downloads-default-use" onClick={() => void ensureDefault(defaultKind)}>
                  {t("downloads.add.defaultUse")}
                </button>
                <button type="button" className="secondary-button btn-sm" data-testid="downloads-open-library" onClick={() => props.onOpenSettings("library")}>
                  {t("downloads.openLibrary")}
                </button>
              </div>
            </div>
          ) : null}

          {activeWorkId ? (
            <div className="dl-work-filter-bar" data-testid="downloads-work-filter">
              <Film size={14} aria-hidden="true" />
              <span>{t("downloads.filter.workBanner", { title: activeWorkTitle ?? activeWorkId })}</span>
              <button
                type="button"
                className="dl-link-btn"
                data-testid="downloads-clear-work-filter"
                onClick={() => props.onFilterChange?.({ filter: activeFilter, workId: null })}
              >
                <X size={13} aria-hidden="true" /> {t("downloads.filter.clearWork")}
              </button>
            </div>
          ) : null}

          {list === null ? (
            <p className="detail-muted dl-empty-state" role="status">{t("status.loading")}</p>
          ) : visibleJobs.length === 0 ? (
            <div className="dl-empty-state" data-testid="downloads-empty">
              <p className="detail-muted">{allJobs.length === 0 ? t("downloads.empty") : t("downloads.emptyFiltered")}</p>
            </div>
          ) : (
            <ul className="downloads-list" data-testid="downloads-list">
              {visibleJobs.map((job) => (
                <li key={job.id}>
                  <JobCard
                    t={t}
                    job={job}
                    engineRunning={Boolean(engine?.running)}
                    busy={busy === job.id}
                    picked={picked[job.id]}
                    onPick={(next) => setPicked((all) => ({ ...all, [job.id]: next }))}
                    onRun={(commandId, input) => run(job.id, commandId, input)}
                    onOpenDetail={() => { setDetailJobId(job.id); void refreshJob(job.id); }}
                    onOpenResource={props.onOpenResource}
                    onOpenWork={props.onOpenWork}
                    onReveal={() => void revealEntry(job.id)}
                    onCancel={() => setCancelling(job)}
                    onRemoved={() => { props.onNotice(t("downloads.notice.removed")); void load(); }}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <footer className="dl-footer">
        <p className="detail-muted" data-testid="downloads-legal">{t("downloads.legal")}</p>
      </footer>

      {dragging ? (
        <div className="dl-drop-overlay" data-testid="downloads-drop-overlay" aria-live="polite">
          <FileUp size={28} aria-hidden="true" />
          <span>{t("downloads.drop.hint")}</span>
        </div>
      ) : null}

      {addOpen ? (
        <AddDownloadModal
          t={t}
          paths={paths}
          defaultLibraryPathId={settings.defaultLibraryPathId}
          initialFile={droppedFile}
          initialWorkId={activeWorkId}
          enabled={Boolean(engine?.running)}
          failure={failure}
          onEnsureDefault={ensureDefault}
          onOpenSettings={props.onOpenSettings}
          onError={props.onError}
          onAdded={(added, failedCount = 0) => {
            put((current) => {
              if (!current) return current;
              let nextJobs = current.jobs;
              for (const job of added) nextJobs = mergeJob(nextJobs, job);
              return { ...current, jobs: nextJobs };
            });
            if (added.length > 1 || failedCount > 0) {
              props.onNotice(t("downloads.notice.addedBatch", { added: added.length, failed: failedCount }));
            } else {
              props.onNotice(t("downloads.notice.added"));
            }
          }}
          onClose={() => { setAddOpen(false); setDroppedFile(null); }}
        />
      ) : null}

      {detailJob ? (
        <TaskDetailDrawer
          t={t}
          job={detailJob}
          engineRunning={Boolean(engine?.running)}
          busy={busy === detailJob.id}
          failure={failure}
          onRun={(commandId, input) => run(detailJob.id, commandId, input)}
          onJobUpdated={handleJobUpdated}
          onCancel={() => setCancelling(detailJob)}
          onOpenResource={props.onOpenResource}
          onOpenWork={props.onOpenWork}
          onRevealEntry={(entryIndex) => void revealEntry(detailJob.id, entryIndex)}
          onError={props.onError}
          onNotice={props.onNotice}
          onClose={() => setDetailJobId(null)}
        />
      ) : null}

      {cancelling ? (
        <Modal
          testId="download-cancel-confirm"
          title={t("downloads.cancel.title")}
          closeLabel={t("common.close")}
          onClose={() => setCancelling(null)}
          footer={(
            <>
              <button type="button" className="secondary-button" data-testid="download-cancel-keep" onClick={() => setCancelling(null)}>
                {t("downloads.cancel.keep")}
              </button>
              <button
                type="button"
                className="primary-button danger-button"
                data-testid="download-cancel-do"
                disabled={busy !== null}
                onClick={() => {
                  const job = cancelling;
                  setCancelling(null);
                  void run(job.id, "acquisition.cancel", {}).then((result) => {
                    if (result.ok) { props.onNotice(t("downloads.notice.cancelled")); void load(); }
                  });
                }}
              >
                {t("downloads.cancel.do")}
              </button>
            </>
          )}
        >
          <p data-testid="download-cancel-text">{t("downloads.cancel.text")}</p>
        </Modal>
      ) : null}
    </section>
  );
}

function JobCard(props: {
  t: T;
  job: DownloadJob;
  engineRunning: boolean;
  busy: boolean;
  picked: Set<number> | undefined;
  onPick: (next: Set<number>) => void;
  onRun: (commandId: string, input: Record<string, unknown>) => Promise<{ ok: boolean }>;
  onOpenDetail: () => void;
  onOpenResource?: (input: { resourceId: string; mediaKind?: WorkMediaKind | null; workId?: string | null }) => void;
  onOpenWork?: (workId: string, options?: { title?: string }) => void;
  onReveal: () => void;
  onCancel: () => void;
  onRemoved: () => void;
}) {
  const { t, job } = props;
  const entries = job.entries ?? [];

  // ---- 1. Choosing phase: dedicated Folder-Tree File Selector with smart presets ----
  if (job.state === "choosing") {
    const chosen = props.picked ?? new Set(entries.filter((entry) => entry.selected).map((entry) => entry.index));
    const chosenBytes = entries.filter((entry) => chosen.has(entry.index)).reduce((sum, entry) => sum + entry.length, 0);
    return (
      <article className="dl-card dl-card-choosing" data-testid={`download-${job.id}`} data-state={job.state}>
        <header className="dl-card-head">
          <div className="dl-card-title-group">
            <h4 className="truncate" data-testid={`download-${job.id}-name`}>{job.name || t("downloads.waitingName")}</h4>
            {job.workId && job.workTitle ? (
              <button type="button" className="dl-work-chip" onClick={() => props.onOpenWork?.(job.workId!, { title: job.workTitle ?? undefined })}>
                <Film size={12} aria-hidden="true" />
                <span className="truncate">{job.workTitle}</span>
              </button>
            ) : null}
          </div>
          <span className="dl-state-badge dl-state-choosing" data-testid={`download-${job.id}-state`}>
            {t("downloads.state.choosing")}
          </span>
        </header>
        <p className="detail-muted">{t("downloads.choose.hint")}</p>
        {entries.length > 0 ? (
          <DownloadFileTree
            t={t}
            job={job}
            entries={entries}
            prefix={`download-${job.id}`}
            editable
            chosen={chosen}
            onPick={props.onPick}
          />
        ) : (
          <p className="detail-muted">{t("downloads.files", { count: job.counts.files, size: bytesLabel(job.totalBytes) })}</p>
        )}
        <footer className="dl-choosing-foot">
          <span className="detail-muted" data-testid={`download-${job.id}-chosen-summary`}>
            {t("downloads.choose.summary", { count: chosen.size, total: entries.length || job.counts.files, size: bytesLabel(chosenBytes) })}
          </span>
          <div className="dl-row-actions">
            <button
              type="button"
              className="secondary-button btn-sm"
              data-testid={`download-${job.id}-pause`}
              disabled={props.busy}
              onClick={() => void props.onRun("acquisition.pause", {})}
            >
              <Pause size={14} aria-hidden="true" /> {t("downloads.action.pause")}
            </button>
            <button
              type="button"
              className="secondary-button btn-sm"
              data-testid={`download-${job.id}-cancel`}
              disabled={props.busy}
              onClick={props.onCancel}
            >
              <Square size={13} aria-hidden="true" /> {t("downloads.action.cancel")}
            </button>
            <button
              type="button"
              className="primary-button btn-sm"
              data-testid={`download-${job.id}-start`}
              disabled={props.busy || chosen.size === 0 || !props.engineRunning}
              onClick={() => void props.onRun("acquisition.select", { indexes: [...chosen].sort((a, b) => a - b) })}
            >
              <Download size={14} aria-hidden="true" />
              {chosen.size > 0
                ? t("downloads.choose.start", { count: chosen.size, size: bytesLabel(chosenBytes) })
                : t("downloads.choose.startNone")}
            </button>
          </div>
        </footer>
      </article>
    );
  }

  // ---- 2. Completed phase: crisp row with 1-click Open, Show in Folder, Seeding, Detail, Remove ----
  if (job.state === "done") {
    const firstImported = entries.find((entry) => entry.resourceId);
    const totalDoneSize = job.selectedBytes || job.totalBytes;
    return (
      <article className="dl-card dl-card-done" data-testid={`download-${job.id}`} data-state={job.state}>
        <div className="dl-card-head">
          <button type="button" className="dl-card-title-btn" onClick={props.onOpenDetail}>
            <CheckCircle2 size={16} className="dl-done-icon" aria-hidden="true" />
            <h4 className="truncate" data-testid={`download-${job.id}-name`}>{job.name || t("downloads.waitingName")}</h4>
          </button>
          {job.workId && job.workTitle ? (
            <button
              type="button"
              className="dl-work-chip"
              data-testid={`download-${job.id}-work`}
              onClick={() => props.onOpenWork?.(job.workId!, { title: job.workTitle ?? undefined })}
            >
              <Film size={12} aria-hidden="true" />
              <span className="truncate">{job.workTitle}</span>
            </button>
          ) : null}
          <span className="dl-state-badge dl-state-done" data-testid={`download-${job.id}-state`}>
            {t("downloads.state.done")}
          </span>
        </div>
        <div className="dl-done-meta">
          <span className="detail-muted" data-testid={`download-${job.id}-result`}>
            {totalDoneSize > 0
              ? t("downloads.result", { imported: job.counts.imported, skipped: job.counts.skipped, size: bytesLabel(totalDoneSize) })
              : t("downloads.resultCompact", { imported: job.counts.imported, skipped: job.counts.skipped })}
          </span>
          {job.seeding.enabled ? (
            <span className="dl-seed-pill" data-testid={`download-${job.id}-seed-pill`}>
              <Share2 size={12} aria-hidden="true" />
              {job.seeding.active
                ? t("downloads.share.active", { uploaded: bytesLabel(job.uploadedBytes) })
                : t("downloads.share.enabledIdle")}
            </span>
          ) : null}
        </div>
        <div className="dl-row-actions">
          {firstImported && props.onOpenResource ? (
            <button
              type="button"
              className="primary-button btn-sm"
              data-testid={`download-${job.id}-open`}
              onClick={() => props.onOpenResource?.({
                resourceId: firstImported.resourceId!,
                mediaKind: (firstImported.mediaKind as WorkMediaKind | null | undefined) ?? undefined,
                workId: job.workId,
              })}
            >
              <Play size={13} aria-hidden="true" /> {t("downloads.action.open")}
            </button>
          ) : null}
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid={`download-${job.id}-reveal`}
            onClick={props.onReveal}
          >
            <FolderOpen size={13} aria-hidden="true" /> {t("downloads.action.reveal")}
          </button>
          {job.seeding.enabled ? (
            <button
              type="button"
              className="secondary-button btn-sm"
              data-testid={`download-${job.id}-seed-stop`}
              disabled={props.busy}
              onClick={() => void props.onRun("acquisition.setSeeding", { enabled: false })}
            >
              <Share2 size={13} aria-hidden="true" /> {t("downloads.action.seedStop")}
            </button>
          ) : job.seeding.possible ? (
            <button
              type="button"
              className="secondary-button btn-sm"
              data-testid={`download-${job.id}-seed-start`}
              disabled={props.busy}
              onClick={() => void props.onRun("acquisition.setSeeding", { enabled: true })}
            >
              <Share2 size={13} aria-hidden="true" /> {t("downloads.action.seed")}
            </button>
          ) : null}
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid={`download-${job.id}-detail`}
            onClick={props.onOpenDetail}
          >
            <Info size={13} aria-hidden="true" /> {t("downloads.action.detail")}
          </button>
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid={`download-${job.id}-remove`}
            title={t("downloads.remove.hint")}
            disabled={props.busy}
            onClick={() => void props.onRun("acquisition.remove", {}).then((result) => { if (result.ok) props.onRemoved(); })}
          >
            <Trash2 size={13} aria-hidden="true" /> {t("downloads.action.remove")}
          </button>
        </div>
      </article>
    );
  }

  // ---- 3. Transfer / Queued / Paused / Failed / Cancelled: compact modern download row (NO choosing clutter!) ----
  const progress = progressOf(job);
  const pct = progress !== null ? Math.round(progress * 100) : null;
  const indeterminate = progress === null && (job.state === "metadata" || job.state === "verifying");
  const isProblem = job.state === "failed";
  const isActive = job.state === "downloading" || job.state === "metadata" || job.state === "verifying" || job.state === "publishing" || job.state === "importing";
  const eta = job.state === "downloading" ? etaLabel(t, job.etaSeconds) : null;

  return (
    <article
      className={`dl-card dl-card-transfer${isProblem ? " dl-card-failed" : ""}`}
      data-testid={`download-${job.id}`}
      data-state={job.state}
    >
      <div className="dl-card-head">
        <button type="button" className="dl-card-title-btn" onClick={props.onOpenDetail}>
          <h4 className="truncate" data-testid={`download-${job.id}-name`}>{job.name || t("downloads.waitingName")}</h4>
        </button>
        {job.workId && job.workTitle ? (
          <button
            type="button"
            className="dl-work-chip"
            onClick={() => props.onOpenWork?.(job.workId!, { title: job.workTitle ?? undefined })}
          >
            <Film size={12} aria-hidden="true" />
            <span className="truncate">{job.workTitle}</span>
          </button>
        ) : null}
        <span className={`dl-state-badge dl-state-${job.state}`} data-testid={`download-${job.id}-state`}>
          {t(`downloads.state.${job.state}` as MessageKey)}
        </span>
      </div>

      {progress !== null || indeterminate ? (
        <div
          className={`dl-progress-track${indeterminate ? " dl-progress-indeterminate" : ""}`}
          role="progressbar"
          aria-label={t(`downloads.state.${job.state}` as MessageKey)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct ?? undefined}
          data-testid={`download-${job.id}-bar`}
        >
          <div
            className={`dl-progress-fill dl-progress-${job.state}`}
            style={{ width: indeterminate ? "35%" : `${pct ?? 0}%` }}
          />
        </div>
      ) : null}

      <div className="dl-metrics-row">
        {pct !== null ? <span className="dl-pct" data-testid={`download-${job.id}-pct`}>{pct}%</span> : null}
        {job.selectedBytes > 0 ? (
          <span className="detail-muted" data-testid={`download-${job.id}-progress`}>
            {t("downloads.progress", { done: bytesLabel(Math.min(job.downloadedBytes, job.selectedBytes)), total: bytesLabel(job.selectedBytes) })}
          </span>
        ) : null}
        {job.state === "downloading" ? (
          <span className="detail-muted" data-testid={`download-${job.id}-speed`}>
            {t("downloads.speed", { down: speedLabel(job.speeds.down), up: speedLabel(job.speeds.up), peers: job.speeds.peers })}
          </span>
        ) : null}
        {eta ? <span className="detail-muted" data-testid={`download-${job.id}-eta`}>{eta}</span> : null}
        {job.state === "queued" && job.queuePosition !== null ? (
          <span className="detail-muted" data-testid={`download-${job.id}-queue-pos`}>
            {t("downloads.queue.position", { pos: job.queuePosition })}
          </span>
        ) : null}
        {job.state === "paused" ? (
          <span className="detail-muted" data-testid={`download-${job.id}-paused`}>
            {t(job.pausedReason === "engine" ? "downloads.paused.engine" : "downloads.paused.user")}
          </span>
        ) : null}
      </div>

      {isProblem && job.error ? (
        <p className="dl-error-text" role="alert" data-testid={`download-${job.id}-error`}>
          {job.stage ? `${t(`downloads.stage.${job.stage}` as MessageKey)}：` : ""}
          {t(errorKey(job.error.code), { message: job.error.message })}
        </p>
      ) : null}

      <div className="dl-row-actions">
        {(isActive && job.state !== "publishing" && job.state !== "importing") || job.state === "queued" ? (
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid={`download-${job.id}-pause`}
            disabled={props.busy}
            onClick={() => void props.onRun("acquisition.pause", {})}
          >
            <Pause size={13} aria-hidden="true" /> {t("downloads.action.pause")}
          </button>
        ) : null}
        {job.state === "paused" || (job.state === "failed" && job.stage === "transfer" && job.error?.code !== "RESUME_INCOMPATIBLE") ? (
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid={`download-${job.id}-resume`}
            disabled={props.busy || !props.engineRunning}
            onClick={() => void props.onRun("acquisition.resume", {})}
          >
            <Play size={13} aria-hidden="true" /> {t("downloads.action.resume")}
          </button>
        ) : null}
        {job.state === "failed" && job.stage === "publish" ? (
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid={`download-${job.id}-retry-publish`}
            disabled={props.busy}
            onClick={() => void props.onRun("acquisition.retryPublish", {})}
          >
            <RefreshCw size={13} aria-hidden="true" /> {t("downloads.action.retryPublish")}
          </button>
        ) : null}
        {job.state === "failed" && job.stage === "import" ? (
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid={`download-${job.id}-retry-import`}
            disabled={props.busy}
            onClick={() => void props.onRun("acquisition.retryImport", {})}
          >
            <RefreshCw size={13} aria-hidden="true" /> {t("downloads.action.retryImport")}
          </button>
        ) : null}
        {job.state === "failed" && job.stage === "transfer" ? (
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid={`download-${job.id}-restart`}
            disabled={props.busy || !props.engineRunning}
            onClick={() => void props.onRun("acquisition.restart", {})}
          >
            <RefreshCw size={13} aria-hidden="true" /> {t("downloads.action.restart")}
          </button>
        ) : null}
        <button
          type="button"
          className="secondary-button btn-sm"
          data-testid={`download-${job.id}-detail`}
          onClick={props.onOpenDetail}
        >
          <Info size={13} aria-hidden="true" /> {t("downloads.action.detail")}
        </button>
        {job.state !== "cancelled" && job.state !== "publishing" && job.state !== "importing" ? (
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid={`download-${job.id}-cancel`}
            disabled={props.busy}
            onClick={props.onCancel}
          >
            <Square size={12} aria-hidden="true" /> {t("downloads.action.cancel")}
          </button>
        ) : null}
        {job.state === "failed" || job.state === "cancelled" ? (
          <button
            type="button"
            className="secondary-button btn-sm"
            data-testid={`download-${job.id}-remove`}
            title={t("downloads.remove.hint")}
            disabled={props.busy}
            onClick={() => void props.onRun("acquisition.remove", {}).then((result) => { if (result.ok) props.onRemoved(); })}
          >
            <Trash2 size={13} aria-hidden="true" /> {t("downloads.action.remove")}
          </button>
        ) : null}
      </div>
    </article>
  );
}
