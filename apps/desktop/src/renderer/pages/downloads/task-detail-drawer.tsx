import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, AlertTriangle, Check, Edit3, Film, FolderTree, Network, Pause, Play, RefreshCw, Share2, Square, X } from "lucide-react";
import type { MessageKey, Translator } from "@manga/i18n";
import { attempt, type CommandError } from "../../lib/api.ts";
import {
  bytesLabel, canEditFiles, errorKey, etaLabel, normalizePeerConnKind, progressOf, speedLabel,
  type DownloadInspectView, type DownloadJob,
} from "../../lib/download-model.ts";
import type { WorkMediaKind } from "../../lib/works.ts";
import { Modal } from "../../components/modal.tsx";
import { DownloadFileTree } from "./file-tree.tsx";

type T = Translator["t"];
type DetailTab = "files" | "peers" | "diagnostics";

export function TaskDetailDrawer(props: {
  t: T;
  job: DownloadJob;
  engineRunning: boolean;
  busy: boolean;
  failure: (error: CommandError) => string;
  onRun: (commandId: string, input: Record<string, unknown>) => Promise<{ ok: boolean }>;
  onJobUpdated: (job: DownloadJob) => void;
  onCancel: () => void;
  onOpenResource?: (input: { resourceId: string; mediaKind?: WorkMediaKind | null; workId?: string | null }) => void;
  onOpenWork?: (workId: string, options?: { title?: string }) => void;
  onRevealEntry: (entryIndex?: number) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  onClose: () => void;
}) {
  const { t, job } = props;
  const [tab, setTab] = useState<DetailTab>("files");
  const [inspected, setInspected] = useState<DownloadInspectView | null>(null);
  const [editingFiles, setEditingFiles] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(() => new Set((job.entries ?? []).filter((entry) => entry.selected).map((entry) => entry.index)));
  const [savingFiles, setSavingFiles] = useState(false);
  const [seedRatio, setSeedRatio] = useState(String(job.seeding.ratio || 1));
  const [seedUp, setSeedUp] = useState(String(job.seeding.upKbps || 0));
  const alive = useRef(true);
  const onJobUpdatedRef = useRef(props.onJobUpdated);
  onJobUpdatedRef.current = props.onJobUpdated;
  useEffect(() => () => { alive.current = false; }, []);

  const currentJob = job;
  const entries = (job.entries ?? []).map((entry) => {
    const liveBytes = inspected?.fileProgress?.[entry.index];
    return typeof liveBytes === "number" ? { ...entry, downloadedBytes: Math.max(entry.downloadedBytes, liveBytes) } : entry;
  });
  const diagnostics = inspected;

  const refreshInspect = useCallback(async () => {
    const [diagRes, jobRes] = await Promise.all([
      attempt<DownloadInspectView>("acquisition.inspect", { jobId: job.id }),
      attempt<{ job: DownloadJob }>("acquisition.get", { jobId: job.id }),
    ]);
    if (!alive.current) return;
    if (diagRes.ok) setInspected(diagRes.value);
    if (jobRes.ok && jobRes.value?.job) onJobUpdatedRef.current(jobRes.value.job);
  }, [job.id]);

  useEffect(() => {
    void refreshInspect();
  }, [refreshInspect, job.state]);

  useEffect(() => {
    const active = currentJob.state === "metadata"
      || currentJob.state === "downloading"
      || currentJob.state === "verifying"
      || (currentJob.state === "done" && currentJob.seeding.active);
    if (!active) return;
    const timer = window.setInterval(() => { void refreshInspect(); }, 2000);
    return () => window.clearInterval(timer);
  }, [currentJob.state, currentJob.seeding.active, refreshInspect]);

  useEffect(() => {
    setEditingFiles(false);
    setSeedRatio(String(job.seeding.ratio || 1));
    setSeedUp(String(job.seeding.upKbps || 0));
  }, [job.id]);

  const enterEditFiles = () => {
    const currentSelected = entries.filter((entry) => entry.selected).map((entry) => entry.index);
    setPicked(new Set(currentSelected.length ? currentSelected : entries.map((entry) => entry.index)));
    setEditingFiles(true);
  };

  const saveFiles = async () => {
    if (picked.size === 0) return;
    setSavingFiles(true);
    const indexes = [...picked].sort((a, b) => a - b);
    const result = await attempt<{ job: DownloadJob }>("acquisition.updateFiles", { jobId: job.id, indexes });
    if (!alive.current) return;
    setSavingFiles(false);
    if (!result.ok) {
      props.onError(props.failure(result.error));
      return;
    }
    setEditingFiles(false);
    props.onJobUpdated(result.value.job);
    props.onNotice(t("downloads.detail.filesUpdated"));
    void refreshInspect();
  };

  const progress = progressOf(currentJob);
  const pct = progress !== null ? Math.round(progress * 100) : null;
  const eta = etaLabel(t, currentJob.etaSeconds);
  const chosenBytes = entries.filter((entry) => picked.has(entry.index)).reduce((sum, entry) => sum + entry.length, 0);
  const numberOf = (value: string) => { const parsed = Number(value); return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0; };

  return (
    <Modal
      variant="drawer"
      testId="download-detail-drawer"
      className="dl-detail-drawer"
      title={currentJob.name || t("downloads.waitingName")}
      closeLabel={t("common.close")}
      onClose={props.onClose}
    >
      <div className="dl-detail-summary">
        <div className="dl-detail-meta-row">
          <span className={`dl-state-badge dl-state-${currentJob.state}`}>
            {t(`downloads.state.${currentJob.state}` as MessageKey)}
          </span>
          {currentJob.workId && currentJob.workTitle ? (
            <button
              type="button"
              className="dl-work-chip"
              data-testid="detail-work-link"
              onClick={() => { props.onClose(); props.onOpenWork?.(currentJob.workId!, { title: currentJob.workTitle ?? undefined }); }}
            >
              <Film size={12} aria-hidden="true" />
              <span className="truncate">{currentJob.workTitle}</span>
            </button>
          ) : null}
          {pct !== null ? <span className="dl-detail-pct">{pct}%</span> : null}
          {eta ? <span className="detail-muted">{eta}</span> : null}
        </div>

        <div className="dl-detail-actions">
          {(currentJob.state === "downloading" || currentJob.state === "metadata" || currentJob.state === "choosing" || currentJob.state === "queued") ? (
            <button type="button" className="secondary-button btn-sm" disabled={props.busy} onClick={() => void props.onRun("acquisition.pause", {})}>
              <Pause size={14} aria-hidden="true" /> {t("downloads.action.pause")}
            </button>
          ) : null}
          {(currentJob.state === "paused" || (currentJob.state === "failed" && currentJob.stage === "transfer" && currentJob.error?.code !== "RESUME_INCOMPATIBLE")) ? (
            <button type="button" className="secondary-button btn-sm" disabled={props.busy || !props.engineRunning} onClick={() => void props.onRun("acquisition.resume", {})}>
              <Play size={14} aria-hidden="true" /> {t("downloads.action.resume")}
            </button>
          ) : null}
          {currentJob.state !== "done" && currentJob.state !== "cancelled" && currentJob.state !== "publishing" && currentJob.state !== "importing" ? (
            <button type="button" className="secondary-button btn-sm" disabled={props.busy} onClick={props.onCancel}>
              <Square size={13} aria-hidden="true" /> {t("downloads.action.cancel")}
            </button>
          ) : null}
        </div>
      </div>

      <div className="dl-detail-tabs" role="tablist" aria-label={t("downloads.detail.title")}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "files"}
          className="dl-detail-tab"
          data-testid="detail-tab-files"
          onClick={() => setTab("files")}
        >
          <FolderTree size={14} aria-hidden="true" />
          <span>{t("downloads.detail.tab.files")}</span>
          {entries.length > 0 ? <span className="dl-tab-badge">{entries.length}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "peers"}
          className="dl-detail-tab"
          data-testid="detail-tab-peers"
          onClick={() => setTab("peers")}
        >
          <Network size={14} aria-hidden="true" />
          <span>{t("downloads.detail.tab.peers")}</span>
          <span className="dl-tab-badge">{diagnostics?.peerCounts.live ?? currentJob.speeds.peers}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "diagnostics"}
          className="dl-detail-tab"
          data-testid="detail-tab-diagnostics"
          onClick={() => setTab("diagnostics")}
        >
          <Activity size={14} aria-hidden="true" />
          <span>{t("downloads.detail.tab.diagnostics")}</span>
        </button>
      </div>

      {tab === "files" ? (
        <div className="dl-detail-pane" data-testid="detail-pane-files">
          {canEditFiles(currentJob) && entries.length > 0 ? (
            <div className="dl-detail-edit-bar">
              {editingFiles ? (
                <>
                  <span className="detail-muted">
                    {t("downloads.choose.summary", { count: picked.size, total: entries.length, size: bytesLabel(chosenBytes) })}
                  </span>
                  <div className="dl-detail-edit-btns">
                    <button
                      type="button"
                      className="secondary-button btn-sm"
                      data-testid="detail-cancel-edit"
                      disabled={savingFiles}
                      onClick={() => setEditingFiles(false)}
                    >
                      <X size={13} aria-hidden="true" /> {t("downloads.detail.cancelEdit")}
                    </button>
                    <button
                      type="button"
                      className="primary-button btn-sm"
                      data-testid="detail-save-files"
                      disabled={savingFiles || picked.size === 0}
                      onClick={() => void saveFiles()}
                    >
                      <Check size={13} aria-hidden="true" /> {t("downloads.detail.saveFiles")}
                    </button>
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  className="secondary-button btn-sm"
                  data-testid="detail-edit-files"
                  onClick={enterEditFiles}
                >
                  <Edit3 size={13} aria-hidden="true" /> {t("downloads.detail.editFiles")}
                </button>
              )}
            </div>
          ) : null}

          <DownloadFileTree
            t={t}
            job={currentJob}
            entries={entries}
            prefix={`detail-${currentJob.id}`}
            editable={editingFiles}
            chosen={editingFiles ? picked : new Set(entries.filter((entry) => entry.selected).map((entry) => entry.index))}
            onPick={editingFiles ? setPicked : undefined}
            onOpenResource={props.onOpenResource}
            onRevealEntry={(entryIndex) => props.onRevealEntry(entryIndex)}
            showSearch={entries.length > 0}
          />
        </div>
      ) : null}

      {tab === "peers" ? (
        <div className="dl-detail-pane" data-testid="detail-pane-peers">
          <p className="detail-muted dl-peer-summary" data-testid="detail-peers-summary">
            {t("downloads.detail.peers.summary", {
              live: diagnostics?.peerCounts.live ?? 0,
              seeders: diagnostics?.peerCounts.seeders ?? 0,
              connecting: diagnostics?.peerCounts.connecting ?? 0,
              dead: diagnostics?.peerCounts.dead ?? 0,
            })}
          </p>
          {!diagnostics || diagnostics.peers.length === 0 ? (
            <p className="detail-muted dl-empty-pane" data-testid="detail-peers-empty">{t("downloads.detail.peers.empty")}</p>
          ) : (
            <div className="dl-peer-table-wrap">
              <table className="dl-peer-table" data-testid="detail-peers-table">
                <thead>
                  <tr>
                    <th>{t("downloads.detail.peers.colAddr")}</th>
                    <th>{t("downloads.detail.peers.colProto")}</th>
                    <th>{t("downloads.detail.peers.colDown")}</th>
                    <th>{t("downloads.detail.peers.colUp")}</th>
                    <th>{t("downloads.detail.peers.colPieces")}</th>
                    <th>{t("downloads.detail.peers.colErrors")}</th>
                  </tr>
                </thead>
                <tbody>
                  {diagnostics.peers.map((peer) => {
                    const proto = normalizePeerConnKind(peer.connKind);
                    return (
                      <tr key={peer.address}>
                        <td className="dl-mono" title={peer.client ?? undefined}>
                          <div>{peer.address}</div>
                          {peer.client ? <span className="detail-muted dl-peer-client">{peer.client}</span> : null}
                        </td>
                        <td>
                          <span className={`dl-proto-badge dl-proto-${proto}`}>
                            {t(`downloads.detail.proto.${proto}` as MessageKey)}
                          </span>
                        </td>
                        <td className="dl-num">{bytesLabel(peer.downloadedBytes)}</td>
                        <td className="dl-num">{bytesLabel(peer.uploadedBytes)}</td>
                        <td className="dl-num">{peer.checkedPieces ?? 0}</td>
                        <td className="dl-num">{peer.errors ?? 0}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {tab === "diagnostics" ? (
        <div className="dl-detail-pane dl-diag-pane" data-testid="detail-pane-diagnostics">
          {diagnostics?.stallHint ? (
            <div className="dl-diag-callout" role="status" data-testid="detail-stall-hint">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{t(`downloads.detail.diag.stall.${diagnostics.stallHint}` as MessageKey)}</span>
            </div>
          ) : null}

          {currentJob.state === "failed" && currentJob.error ? (
            <div className="dl-diag-error" role="alert">
              <p>
                {currentJob.stage ? `${t(`downloads.stage.${currentJob.stage}` as MessageKey)}：` : ""}
                {t(errorKey(currentJob.error.code), { message: currentJob.error.message })}
              </p>
              <div className="dl-diag-retry-row">
                {currentJob.stage === "publish" ? (
                  <button type="button" className="secondary-button btn-sm" disabled={props.busy} onClick={() => void props.onRun("acquisition.retryPublish", {})}>
                    <RefreshCw size={13} aria-hidden="true" /> {t("downloads.action.retryPublish")}
                  </button>
                ) : null}
                {currentJob.stage === "import" ? (
                  <button type="button" className="secondary-button btn-sm" disabled={props.busy} onClick={() => void props.onRun("acquisition.retryImport", {})}>
                    <RefreshCw size={13} aria-hidden="true" /> {t("downloads.action.retryImport")}
                  </button>
                ) : null}
                {currentJob.stage === "transfer" ? (
                  <button type="button" className="secondary-button btn-sm" disabled={props.busy || !props.engineRunning} onClick={() => void props.onRun("acquisition.restart", {})}>
                    <RefreshCw size={13} aria-hidden="true" /> {t("downloads.action.restart")}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <dl className="dl-diag-grid">
            <div className="dl-diag-card">
              <dt>{t("downloads.detail.diag.infoHash")}</dt>
              <dd className="dl-mono" data-testid="detail-diag-hash">{diagnostics?.infoHash ?? currentJob.infoHash ?? "—"}</dd>
            </div>
            <div className="dl-diag-card">
              <dt>{t("downloads.detail.diag.dhtNodes")}</dt>
              <dd data-testid="detail-diag-dht">
                {diagnostics?.dht?.enabled
                  ? String(diagnostics.dht.nodes)
                  : t("downloads.detail.diag.dhtOff")}
              </dd>
            </div>
          </dl>

          <section className="dl-diag-section">
            <h4>{t("downloads.detail.diag.peers")}</h4>
            <div className="dl-diag-stats">
              <span>{t("downloads.detail.diag.peerLive")}：<strong>{diagnostics?.peerCounts.live ?? 0}</strong></span>
              <span>{t("downloads.detail.diag.peerSeeders")}：<strong>{diagnostics?.peerCounts.seeders ?? 0}</strong></span>
              <span>{t("downloads.detail.diag.peerConnecting")}：<strong>{diagnostics?.peerCounts.connecting ?? 0}</strong></span>
              <span>{t("downloads.detail.diag.peerDead")}：<strong>{diagnostics?.peerCounts.dead ?? 0}</strong></span>
            </div>
          </section>

          <section className="dl-diag-section">
            <h4>{t("downloads.detail.diag.trackers")}</h4>
            {!diagnostics || diagnostics.trackers.length === 0 ? (
              <p className="detail-muted">{t("downloads.detail.diag.trackersEmpty")}</p>
            ) : (
              <ul className="dl-tracker-list" data-testid="detail-diag-trackers">
                {diagnostics.trackers.map((tracker) => (
                  <li key={tracker} className="dl-mono">{tracker}</li>
                ))}
              </ul>
            )}
          </section>

          {currentJob.state === "done" ? (
            <section className="dl-diag-section dl-share-box" data-testid={`download-${currentJob.id}-share`}>
              <h4><Share2 size={14} aria-hidden="true" /> {t("downloads.share.title")}</h4>
              {currentJob.seeding.enabled ? (
                <div className="dl-share-active-row">
                  <p className="detail-muted" data-testid={`download-${currentJob.id}-share-state`}>
                    {currentJob.seeding.active
                      ? t("downloads.share.active", { uploaded: bytesLabel(currentJob.uploadedBytes) })
                      : t("downloads.share.enabledIdle")}
                  </p>
                  <button
                    type="button"
                    className="secondary-button btn-sm"
                    data-testid={`download-${currentJob.id}-share-stop`}
                    disabled={props.busy}
                    onClick={() => void props.onRun("acquisition.setSeeding", { enabled: false })}
                  >
                    {t("downloads.share.stop")}
                  </button>
                </div>
              ) : currentJob.seeding.possible ? (
                <div className="dl-share-form">
                  <p className="detail-muted">{t("downloads.share.off")}</p>
                  <div className="dl-add-grid">
                    <label className="dl-field">
                      <span className="dl-field-label">{t("downloads.share.ratio")}</span>
                      <input data-testid={`download-${currentJob.id}-share-ratio`} inputMode="decimal" value={seedRatio} onChange={(event) => setSeedRatio(event.target.value)} />
                    </label>
                    <label className="dl-field">
                      <span className="dl-field-label">{t("downloads.share.upKbps")}</span>
                      <input data-testid={`download-${currentJob.id}-share-up`} inputMode="numeric" value={seedUp} onChange={(event) => setSeedUp(event.target.value)} />
                    </label>
                  </div>
                  <button
                    type="button"
                    className="secondary-button btn-sm"
                    data-testid={`download-${currentJob.id}-share-start`}
                    disabled={props.busy}
                    onClick={() => void props.onRun("acquisition.setSeeding", { enabled: true, ratio: numberOf(seedRatio), upKbps: Math.round(numberOf(seedUp)) })}
                  >
                    {t("downloads.share.start")}
                  </button>
                </div>
              ) : (
                <p className="detail-muted" data-testid={`download-${currentJob.id}-share-impossible`}>{t("downloads.share.impossible")}</p>
              )}
            </section>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
