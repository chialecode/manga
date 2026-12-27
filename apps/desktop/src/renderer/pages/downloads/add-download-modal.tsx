import { folderNames } from "./folder-names.ts";
import { useEffect, useRef, useState } from "react";
import { ClipboardPaste, Download, FileUp, X } from "lucide-react";
import type { AcquisitionSearchItem, DownloadPreview } from "@manga/contracts";
import { attempt, type CommandError } from "../../lib/api.ts";
import { bytesLabel, parseMagnetInput, type DownloadJob } from "../../lib/download-model.ts";
import { Modal } from "../../components/modal.tsx";
import { DestinationFields, initialDestination, type DestinationProps } from "./destination.tsx";
import { DownloadFileTree } from "./file-tree.tsx";

type Source = { pathHandle: string } | { magnet: string };
type Selection = DownloadPreview & { chosen: Set<number> };

export function AddDownloadModal(props: DestinationProps & {
  initialFile?: { pathHandle: string; name: string } | null;
  initialWorkId?: string | null;
  search?: { item: AcquisitionSearchItem; workTitle?: string; mediaKind?: string };
  enabled: boolean;
  failure: (error: CommandError) => string;
  onAdded: (jobs: DownloadJob[], failedCount?: number) => void;
}) {
  const { t, search } = props;
  const [magnet, setMagnet] = useState("");
  const [file, setFile] = useState(props.initialFile ?? null);
  const [clipboardMagnet, setClipboardMagnet] = useState<string | null>(null);
  const [target, setTarget] = useState(() => ({
    ...initialDestination(props, search?.mediaKind), workId: props.initialWorkId ?? undefined, subdir: "",
  }));
  const [sources, setSources] = useState<Source[]>(() => search ? [{ magnet: search.item.magnet }] : file ? [{ pathHandle: file.pathHandle }] : []);
  const [plans, setPlans] = useState<Selection[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const alive = useRef(true);
  const magnetLines = file ? [] : parseMagnetInput(magnet);
  const isBatch = magnetLines.length > 1;
  const previewing = sources.length > 0;
  const selected = plans.flatMap(plan => plan.entries.filter(entry => plan.chosen.has(entry.index)));
  const single = plans.length === 1 && !search?.item.facets.isBatch
    && plans[0]!.entries.filter(file => /\.(mkv|mp4|avi|ts|webm)$/i.test(file.path)).length <= 1;
  const suggestions = single ? folderNames(search?.item.title ?? plans[0]!.name, search?.workTitle) : [];
  const bytes = selected.reduce((sum, entry) => sum + entry.length, 0);

  useEffect(() => {
    alive.current = true;
    if (!search && !props.initialFile && document.hasFocus()) {
      void navigator.clipboard?.readText().then(raw => {
        if (alive.current && /^magnet:\?/i.test(raw.trim())) setClipboardMagnet(raw.trim());
      }).catch(() => undefined);
    }
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    setPlans([]);
    setErrors([]);
    if (!sources.length) { setLoading(false); return; }
    let cancelled = false;
    const ids: string[] = [];
    setLoading(true);
    async function load() {
      for (const source of sources) {
        const id = crypto.randomUUID();
        ids.push(id);
        const result = await attempt<DownloadPreview>("acquisition.preview", { id, ...source });
        if (cancelled) return;
        if (result.ok) {
          const chosen = new Set(result.value.entries.map(entry => entry.index));
          setPlans(current => [...current, { ...result.value, chosen }]);
        } else {
          setErrors(current => [...current, props.failure(result.error)]);
        }
      }
      setLoading(false);
    }
    void load();
    return () => {
      cancelled = true;
      for (const id of ids) void attempt("acquisition.discard", { id });
    };
  }, [sources, props.failure]);

  async function chooseFile() {
    const result = await window.manga.pick?.({ mode: "file", filter: "torrent" });
    if (result && alive.current) setFile({ pathHandle: result.pathHandle, name: result.name });
  }

  async function submit() {
    if (busy || loading) return;
    if (!previewing) {
      if (!file && !magnetLines.length) return setErrors([t("downloads.add.needSource")]);
      if (magnetLines.length > 50) return setErrors([t("downloads.add.tooMany")]);
      setSources(file ? [{ pathHandle: file.pathHandle }] : magnetLines.map(line => ({ magnet: line })));
      return;
    }
    if (!selected.length || !target.pathId) return;
    setBusy(true);
    const added: DownloadJob[] = [];
    const failed: string[] = [];
    for (const plan of plans) {
      if (!plan.chosen.size) continue;
      const result = await attempt<{ job: DownloadJob }>("acquisition.confirm", {
        ...target, id: plan.id, indexes: [...plan.chosen], sourceId: search?.item.sourceRef,
        externalRef: search?.item.id, externalUrl: search?.item.detailUrl ?? undefined,
      });
      if (!alive.current) return;
      if (result.ok) added.push(result.value.job);
      else failed.push(props.failure(result.error));
    }
    setBusy(false);
    if (!added.length) return setErrors(failed);
    props.onAdded(added, failed.length + sources.length - plans.length);
    props.onClose();
  }

  return (
    <Modal testId="downloads-add-modal" title={t(previewing ? "downloads.add.confirm" : "downloads.add.title")}
      className="dl-add-modal" closeLabel={t("common.close")} onClose={() => { if (!busy) props.onClose(); }}
      footer={(
        <>
          {previewing && !search && <button type="button" className="link-button" disabled={busy} onClick={() => setSources([])}>{t("downloads.add.back")}</button>}
          <button type="button" className="secondary-button" disabled={busy} onClick={props.onClose}>{t("common.cancel")}</button>
          <button type="submit" form="downloads-add-form" className="primary-button" data-testid="downloads-add-submit"
            disabled={busy || loading || !props.enabled || (previewing && (!target.pathId || !selected.length))}>
            <Download size={15} aria-hidden="true" />{t(previewing ? "downloads.add.confirm" : "downloads.add.submit")}
          </button>
        </>
      )}>
      <form id="downloads-add-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <fieldset disabled={busy} className="dl-add-form">
          {!previewing ? <>
            {clipboardMagnet && !magnet && !file ? (
              <div className="dl-clipboard-hint" data-testid="downloads-clipboard-hint">
                <ClipboardPaste size={14} aria-hidden="true" />
                <span className="truncate">{t("downloads.add.clipboardHint")}</span>
                <button
                  type="button"
                  className="secondary-button btn-sm"
                  data-testid="downloads-clipboard-use"
                  onClick={() => { setMagnet(clipboardMagnet); setClipboardMagnet(null); }}
                >
                  {t("downloads.add.clipboardUse")}
                </button>
              </div>
            ) : null}
            <label className="dl-field dl-field-stack">
              <span className="dl-field-label">{t("downloads.add.magnet")}</span>
              <textarea
                data-testid="downloads-add-magnet"
                className="dl-textarea"
                rows={3}
                spellCheck={false}
                placeholder={t("downloads.add.magnetHint")}
                value={magnet}
                disabled={Boolean(file)}
                onChange={(event) => setMagnet(event.target.value)}
              />
            </label>
            {isBatch ? (
              <p className="dl-batch-badge" data-testid="downloads-add-batch-hint">
                {t("downloads.add.batchHint", { count: magnetLines.length })}
              </p>
            ) : null}
            <div className="dl-add-file-row">
              <span className="detail-muted">{t("downloads.add.orFile")}</span>
              <button type="button" className="secondary-button btn-sm" data-testid="downloads-add-pick" onClick={() => void chooseFile()}>
                <FileUp size={14} aria-hidden="true" /> {t("downloads.add.pickFile")}
              </button>
              {file ? (
                <span className="dl-picked-file">
                  <span className="truncate" data-testid="downloads-add-file">{t("downloads.add.fileChosen", { name: file.name })}</span>
                  <button type="button" className="icon-button" aria-label={t("downloads.add.clearFile")} title={t("downloads.add.clearFile")} data-testid="downloads-add-clear" onClick={() => setFile(null)}>
                    <X size={14} />
                  </button>
                </span>
              ) : null}
            </div>
          </> : (
            <>
              {search && <strong className="ds-wrap">{search.item.title}</strong>}
              {plans.map((plan, index) => (
                <div key={plan.id}>
                  <strong className="ds-wrap">{plan.name}</strong>
                  <DownloadFileTree t={t} job={{ state: "choosing", workId: target.workId ?? null }} entries={plan.entries}
                    prefix={"preview-" + index} editable chosen={plan.chosen}
                    onPick={chosen => setPlans(current => current.map(item => item.id === plan.id ? { ...item, chosen } : item))} />
                </div>
              ))}
              {loading && <span role="status">{t("downloads.add.loading")}</span>}
              {plans.length > 0 && <>
                <strong>{t("downloads.choose.summary", { count: selected.length, total: plans.reduce((sum, plan) => sum + plan.entries.length, 0), size: bytesLabel(bytes) })}</strong>
                <DestinationFields {...props} value={target} suggestions={suggestions} bytes={bytes} onChange={patch => setTarget(current => ({ ...current, ...patch }))} />
              </>}
            </>
          )}
          {errors.length > 0 && <div role="alert" className="ds-error-card">
            {[...new Set(errors)].join(" · ")}
            {previewing && !loading && <button type="button" className="secondary-button" onClick={() => setSources([...sources])}>{t("downloads.search.retry")}</button>}
          </div>}
        </fieldset>
      </form>
    </Modal>
  );
}
