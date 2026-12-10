import { useState } from "react";
import { AlertTriangle, FolderInput, FolderPlus, Play, Square, Trash2 } from "lucide-react";
import type { Translator } from "@manga/i18n";
import { attempt } from "../../lib/api.ts";
import type { LibraryPath, ScanJob, ScanSchedule, ScanState } from "../../hooks/use-scan.ts";
import { CopyPathButton } from "./location-groups.tsx";
import { OutsideSection } from "./outside-section.tsx";
import { SettingsPage, SettingsRow, SettingsSection } from "./rows.tsx";
import "../../styles-settings-data.css";

type T = Translator["t"];
type Kind = "novel" | "comic" | "video";
const KINDS: Kind[] = ["novel", "comic", "video"];
const INTERVALS: ScanSchedule["intervalMinutes"][] = [0, 30, 60, 360, 1440];

/** The scan job's progress line: the stage, how far it is, and what it is looking at. */
export function scanProgressText(t: T, job: ScanJob): string {
  const parts = [t(`scan.stage.${job.stage}`)];
  if (job.total > 0) parts.push(`${job.processed}/${job.total}`);
  else if (job.processed > 0) parts.push(String(job.processed));
  return parts.join(" · ");
}

function lastScanText(t: T, path: LibraryPath, formatDate: (value: string) => string): string {
  if (!path.lastScanAt || !path.lastScan) return t("library.path.neverScanned");
  const last = path.lastScan;
  const counts = t("library.path.lastCounts", { added: last.added, changed: last.changed, unavailable: last.unavailable, failed: last.failed });
  const status = last.status === "done" ? "" : ` · ${t(`scan.status.${last.status}`)}`;
  return `${t("library.path.lastScan", { time: formatDate(path.lastScanAt) })} · ${counts}${status}`;
}

function PathRow(props: {
  t: T;
  path: LibraryPath;
  scan: ScanState;
  busy: boolean;
  formatDate: (value: string) => string;
  onRemove: (path: LibraryPath) => void;
  onMove: (path: LibraryPath) => void;
  onChange: (path: LibraryPath, patch: { mediaKind?: Kind; autoScan?: boolean }) => void;
}) {
  const { t, path, scan } = props;
  const [confirming, setConfirming] = useState(false);
  const scanning = scan.running?.pathId === path.id || scan.queued.some((job) => job.pathId === path.id);
  const note = !path.reachable ? t("library.path.unreachable") : lastScanText(t, path, props.formatDate);
  const hasFileWarn = path.files.unavailable > 0;
  const hasScanWarn = Boolean(!path.reachable || (path.lastScan && (path.lastScan.failed > 0 || path.lastScan.unavailable > 0)));

  return (
    <li className="sd-lib-item" data-testid={`library-path-${path.id}`} data-reachable={path.reachable ? "true" : "false"}>
      <div className="sd-lib-item-top">
        <div className="sd-lib-path-head">
          <span className="chip chip-accent">{t(`shelf.kind.${path.mediaKind}`)}</span>
          <span className="sd-lib-path-text" title={path.path} data-testid={`library-path-text-${path.id}`}>{path.path}</span>
          <CopyPathButton t={t} value={path.path} testId={`library-path-copy-${path.id}`} />
          {!path.reachable ? <span className="chip chip-danger">{t("library.path.unreachableBadge")}</span> : null}
        </div>
        <div className="sd-lib-actions">
          <select aria-label={t("library.path.kind")} data-testid={`library-path-kind-${path.id}`} value={path.mediaKind} disabled={props.busy} onChange={(event) => props.onChange(path, { mediaKind: event.target.value as Kind })}>
            {KINDS.map((kind) => <option key={kind} value={kind}>{t(`shelf.kind.${kind}`)}</option>)}
          </select>
          <button type="button" className="secondary-button btn-sm" data-testid={`library-path-scan-${path.id}`} disabled={scanning} onClick={() => void scan.start(path.id)}>
            <Play size={13} aria-hidden="true" />
            <span>{scanning ? t("library.scanning") : t("library.scanNow")}</span>
          </button>
          <button type="button" className="secondary-button btn-sm" data-testid={`library-path-move-${path.id}`} disabled={props.busy || scanning} title={t("library.path.changeHint")} onClick={() => props.onMove(path)}>
            <FolderInput size={13} aria-hidden="true" />
            <span>{t("library.path.change")}</span>
          </button>
          {!confirming ? (
            <button type="button" className="danger-outline-button btn-sm" data-testid={`library-path-remove-${path.id}`} onClick={() => setConfirming(true)}>
              <Trash2 size={13} aria-hidden="true" />
              <span>{t("library.path.remove")}</span>
            </button>
          ) : null}
        </div>
      </div>

      <div className="sd-lib-item-meta">
        <div className="sd-lib-stats">
          <span className={hasFileWarn ? "sd-lib-warn-text" : undefined} data-testid={`library-path-files-${path.id}`}>
            {t("library.path.files", { present: path.files.present, unavailable: path.files.unavailable })}
          </span>
          <span className={hasScanWarn ? "sd-lib-warn-text" : undefined} data-testid={`library-path-last-${path.id}`}>
            {note}
          </span>
        </div>
        <label className="sd-lib-auto-toggle">
          <span>{t("library.path.auto")}</span>
          <input type="checkbox" role="switch" data-testid={`library-path-auto-${path.id}`} checked={path.autoScan} onChange={(event) => props.onChange(path, { autoScan: event.target.checked })} />
        </label>
      </div>

      {confirming ? (
        <div className="settings-inline-confirm" role="group" aria-label={t("library.path.removeConfirm")}>
          <span>{t("library.path.removeHint")}</span>
          <div className="settings-inline-confirm-actions">
            <button type="button" className="secondary-button btn-sm" onClick={() => setConfirming(false)}>{t("common.cancel")}</button>
            <button type="button" className="danger-button btn-sm" data-testid={`library-path-remove-confirm-${path.id}`} onClick={() => { setConfirming(false); props.onRemove(path); }}>
              {t("library.path.remove")}
            </button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/**
 * Library paths and the background scan (A-50): the paths with their medium and last result, the schedule, the running scan with
 * its progress and a way to stop it. The library is what these paths hold: there is no one-off import, and removing a path only stops
 * scanning it (A-69).
 */
export function LibraryPage(props: {
  t: T;
  scan: ScanState;
  formatDate: (value: string) => string;
  refreshKey?: number;
  /** Opens what was made on a resource outside the library (the view of a resource that cannot be opened). */
  onViewRecords?: (resourceId: string, kind: "novel" | "comic" | "video") => void;
  onChanged: () => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const { t, scan } = props;
  const [kind, setKind] = useState<Kind>("novel");
  const [busy, setBusy] = useState(false);

  async function addPath() {
    const handle = await window.manga.chooseDirectory();
    if (!handle) return;
    setBusy(true);
    const result = await attempt("library.paths.add", { pathHandle: handle, mediaKind: kind, autoScan: true });
    setBusy(false);
    if (!result.ok) { props.onError(result.error.message); return; }
    props.onNotice(t("library.path.added"));
    await scan.reload();
    props.onChanged();
  }

  async function change(path: LibraryPath, patch: { mediaKind?: Kind; autoScan?: boolean }) {
    setBusy(true);
    const result = await attempt("library.paths.update", { pathId: path.id, ...patch });
    setBusy(false);
    if (!result.ok) { props.onError(result.error.message); return; }
    await scan.reload();
  }

  /** The same files at another folder (the drive letter changed, the folder was moved): only the library path moves, and what rests on it stays. */
  async function move(path: LibraryPath) {
    const picked = window.manga.pick
      ? await window.manga.pick({ mode: "directory", defaultPath: path.path })
      : await window.manga.chooseDirectory().then((pathHandle) => (pathHandle ? { pathHandle } : null));
    if (!picked) return;
    setBusy(true);
    const result = await attempt<{ checked: number }>("library.paths.update", { pathId: path.id, pathHandle: picked.pathHandle });
    setBusy(false);
    if (!result.ok) {
      const details = result.error.details as { reason?: string; checked?: number; matched?: number } | undefined;
      props.onError(details?.reason === "fingerprint-mismatch" ? t("library.path.moveMismatch", { checked: details.checked ?? 0, matched: details.matched ?? 0 })
        : details?.reason === "overlap" ? t("library.path.moveOverlap") : result.error.message);
      return;
    }
    props.onNotice(t("library.path.moved", { count: result.value.checked }));
    await scan.reload();
    props.onChanged();
  }

  async function remove(path: LibraryPath) {
    const result = await attempt("library.paths.remove", { pathId: path.id });
    if (!result.ok) { props.onError(result.error.message); return; }
    props.onNotice(t("library.path.removed"));
    await scan.reload();
    props.onChanged();
  }

  const running = scan.running;
  return (
    <SettingsPage id="library" title={t("settings.page.library")} hint={t("library.hint")}>
      {running ? (
        <div className="sd-scan-banner" role="status" data-testid="scan-progress" data-stage={running.stage}>
          <div className="sd-scan-banner-top">
            <div className="sd-scan-banner-head">
              <span className="sd-scan-banner-stage">{scanProgressText(t, running)}</span>
              {running.current ? <span className="sd-scan-banner-current" data-testid="scan-current" title={running.current}>{running.current}</span> : null}
            </div>
            <button type="button" className="secondary-button btn-sm" data-testid="scan-cancel" onClick={() => void scan.cancel(running.id)}>
              <Square size={13} aria-hidden="true" />
              <span>{t("library.cancelScan")}</span>
            </button>
          </div>
          <progress max={running.total || undefined} value={running.total ? running.processed : undefined} aria-label={t("library.scanning")} />
          <div className="sd-scan-banner-meta">
            <span>{t("library.scan.found", { added: running.added, changed: running.changed, unavailable: running.unavailable })}</span>
            {scan.queued.length ? <span data-testid="scan-queued">{t("library.scan.queued", { count: scan.queued.length })}</span> : null}
          </div>
        </div>
      ) : scan.queued.length ? (
        <div className="settings-callout settings-callout-info" role="status" data-testid="scan-queued">
          <span>{t("library.scan.queued", { count: scan.queued.length })}</span>
        </div>
      ) : null}

      {scan.error ? (
        <div className="settings-callout settings-callout-danger" role="alert" data-testid="scan-error">
          <AlertTriangle size={15} className="sd-inline-icon" aria-hidden="true" />
          <span>{scan.error}</span>
        </div>
      ) : null}

      <SettingsSection title={t("library.schedule")} testId="library-schedule">
        <SettingsRow label={t("library.onStartup")} hint={t("library.onStartupHint")} htmlFor="library-on-startup">
          <input id="library-on-startup" type="checkbox" role="switch" data-testid="library-on-startup" checked={scan.schedule.onStartup} onChange={(event) => void scan.setSchedule({ ...scan.schedule, onStartup: event.target.checked })} />
        </SettingsRow>
        <SettingsRow label={t("library.interval")} hint={t("library.intervalHint")} htmlFor="library-interval">
          <select id="library-interval" data-testid="library-interval" value={String(scan.schedule.intervalMinutes)} onChange={(event) => void scan.setSchedule({ ...scan.schedule, intervalMinutes: Number(event.target.value) as ScanSchedule["intervalMinutes"] })}>
            {INTERVALS.map((minutes) => <option key={minutes} value={String(minutes)}>{t(`library.interval.${minutes}` as "library.interval.0")}</option>)}
          </select>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title={t("library.paths")}
        hint={t("library.pathsHint")}
        testId="library-paths"
        bare
        actions={
          <>
            <select aria-label={t("library.path.kind")} data-testid="library-path-new-kind" value={kind} onChange={(event) => setKind(event.target.value as Kind)}>
              {KINDS.map((item) => <option key={item} value={item}>{t(`shelf.kind.${item}`)}</option>)}
            </select>
            <button type="button" className="primary-button btn-sm" data-testid="library-path-add" disabled={busy} onClick={() => void addPath()}>
              <FolderPlus size={14} aria-hidden="true" />
              <span>{t("library.path.add")}</span>
            </button>
            <button type="button" className="secondary-button btn-sm" data-testid="library-scan-all" disabled={!scan.paths.length || Boolean(running)} onClick={() => void scan.start()}>
              <Play size={13} aria-hidden="true" />
              <span>{t("library.scanAll")}</span>
            </button>
          </>
        }
      >
        {scan.pathsLoaded && scan.paths.length === 0 ? (
          <p className="sd-lib-empty-card" data-testid="library-paths-empty">{t("library.paths.empty")}</p>
        ) : scan.paths.length > 0 ? (
          <ul className="sd-lib-list">
            {scan.paths.map((path) => (
              <PathRow
                key={path.id}
                t={t}
                path={path}
                scan={scan}
                busy={busy}
                formatDate={props.formatDate}
                onRemove={(item) => void remove(item)}
                onMove={(item) => void move(item)}
                onChange={(item, patch) => void change(item, patch)}
              />
            ))}
          </ul>
        ) : null}
      </SettingsSection>

      <OutsideSection
        t={t}
        refreshKey={(props.refreshKey ?? 0) + scan.paths.length * 1000 + (running ? 1 : 0)}
        onViewRecords={(resourceId, mediaKind) => props.onViewRecords?.(resourceId, mediaKind)}
        onChanged={() => { void scan.reload(); props.onChanged(); }}
        onError={props.onError}
        onNotice={props.onNotice}
      />
    </SettingsPage>
  );
}
