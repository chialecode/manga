import { useEffect, useMemo, useRef, useState } from "react";
import { ClipboardPaste, Download, FileUp, Settings, X } from "lucide-react";
import type { Translator } from "@manga/i18n";
import { asArray, attempt, type CommandError } from "../../lib/api.ts";
import { folderName, parseMagnetInput, type DownloadJob, type LibraryPathOption } from "../../lib/download-model.ts";
import type { SettingsPageId } from "../../lib/shell-model.ts";
import { Modal } from "../../components/modal.tsx";

type T = Translator["t"];
type WorkOption = { id: string; title: string };

export function AddDownloadModal(props: {
  t: T;
  paths: LibraryPathOption[];
  defaultLibraryPathId: string | null;
  initialFile?: { pathHandle: string; name: string } | null;
  initialWorkId?: string | null;
  enabled: boolean;
  failure: (error: CommandError) => string;
  onEnsureDefault: (mediaKind: string) => Promise<string | null>;
  onOpenSettings: (page: SettingsPageId) => void;
  onError: (message: string) => void;
  onAdded: (jobs: DownloadJob[], failedCount?: number) => void;
  onClose: () => void;
}) {
  const { t } = props;
  const [magnet, setMagnet] = useState("");
  const [file, setFile] = useState<{ pathHandle: string; name: string } | null>(props.initialFile ?? null);
  const [pathId, setPathId] = useState(props.defaultLibraryPathId ?? "");
  const [defaultKind, setDefaultKind] = useState("video");
  const [subdir, setSubdir] = useState("");
  const [workId, setWorkId] = useState(props.initialWorkId ?? "");
  const [works, setWorks] = useState<WorkOption[]>([]);
  const [clipboardMagnet, setClipboardMagnet] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  useEffect(() => {
    void attempt<{ items?: WorkOption[] }>("works.list", { limit: 200 }).then((res) => {
      if (alive.current && res.ok) setWorks(asArray<WorkOption>(res.value.items));
    });
  }, []);

  useEffect(() => {
    if (props.initialFile) return;
    if (typeof navigator === "undefined" || !navigator.clipboard?.readText) return;
    if (typeof document !== "undefined" && !document.hasFocus()) return;
    void navigator.clipboard.readText().then((raw) => {
      if (!alive.current) return;
      const trimmed = raw.trim();
      if (/^magnet:\?/i.test(trimmed)) setClipboardMagnet(trimmed);
    }).catch(() => undefined);
  }, [props.initialFile]);

  const chosenPath = useMemo(() => {
    const picked = props.paths.find((item) => item.id === pathId && item.reachable);
    if (picked) return picked.id;
    const def = props.defaultLibraryPathId
      ? props.paths.find((item) => item.id === props.defaultLibraryPathId && item.reachable)
      : undefined;
    if (def) return def.id;
    return props.paths.find((item) => item.reachable)?.id ?? "";
  }, [pathId, props.defaultLibraryPathId, props.paths]);

  const magnetLines = useMemo(() => (file ? [] : parseMagnetInput(magnet)), [file, magnet]);
  const isBatch = !file && magnetLines.length > 1;

  async function chooseFile() {
    if (!window.manga.pick) return;
    const result = await window.manga.pick({ mode: "file", filter: "torrent" });
    if (result && alive.current) setFile({ pathHandle: result.pathHandle, name: result.name });
  }

  async function useDefaultFolder() {
    const id = await props.onEnsureDefault(defaultKind);
    if (id && alive.current) setPathId(id);
  }

  async function submit() {
    if (!file && magnetLines.length === 0) {
      props.onError(t("downloads.add.needSource"));
      return;
    }
    setBusy(true);
    const trimmedSubdir = subdir.trim();
    if (isBatch) {
      const result = await attempt<{ added: DownloadJob[]; errors: Array<{ index: number; code: string; message: string }> }>(
        "acquisition.addBatch",
        {
          magnets: magnetLines,
          pathId: chosenPath,
          ...(trimmedSubdir ? { subdir: trimmedSubdir } : {}),
          ...(workId ? { workId } : {}),
        },
      );
      if (!alive.current) return;
      setBusy(false);
      if (!result.ok) {
        props.onError(props.failure(result.error));
        return;
      }
      const failedList = result.value.errors ?? [];
      if (result.value.added.length === 0 && failedList.length > 0) {
        props.onError(failedList[0]!.message);
        return;
      }
      props.onAdded(result.value.added, failedList.length);
      props.onClose();
      return;
    }

    const result = await attempt<{ job: DownloadJob }>("acquisition.add", {
      ...(file ? { pathHandle: file.pathHandle } : { magnet: magnetLines[0] }),
      pathId: chosenPath,
      ...(trimmedSubdir ? { subdir: trimmedSubdir } : {}),
      ...(workId ? { workId } : {}),
    });
    if (!alive.current) return;
    setBusy(false);
    if (!result.ok) {
      props.onError(props.failure(result.error));
      return;
    }
    props.onAdded([result.value.job], 0);
    props.onClose();
  }

  return (
    <Modal
      testId="downloads-add-modal"
      title={t("downloads.add.title")}
      closeLabel={t("common.close")}
      className="dl-add-modal"
      onClose={props.onClose}
      footer={(
        <>
          <button
            type="button"
            className="secondary-button"
            onClick={props.onClose}
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            form="downloads-add-form"
            className="primary-button"
            data-testid="downloads-add-submit"
            disabled={busy || !props.enabled || !chosenPath}
          >
            <Download size={15} aria-hidden="true" />
            {isBatch ? t("downloads.add.submitBatch", { count: magnetLines.length }) : t("downloads.add.submit")}
          </button>
        </>
      )}
    >
      <form
        id="downloads-add-form"
        className="dl-add-form"
        onSubmit={(event) => { event.preventDefault(); void submit(); }}
      >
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

        {props.paths.length === 0 ? (
          <div className="dl-setup-callout" data-testid="downloads-add-no-path">
            <p className="detail-muted">{t("downloads.add.pathNone")}</p>
            <div className="dl-setup-actions">
              <span className="detail-muted">{t("downloads.add.defaultHint")}</span>
              <select aria-label={t("library.path.kind")} data-testid="downloads-default-kind" value={defaultKind} onChange={(event) => setDefaultKind(event.target.value)}>
                {(["video", "comic", "novel"] as const).map((kind) => <option key={kind} value={kind}>{t(`shelf.kind.${kind}`)}</option>)}
              </select>
              <button type="button" className="secondary-button btn-sm" data-testid="downloads-default-use" onClick={() => void useDefaultFolder()}>
                {t("downloads.add.defaultUse")}
              </button>
              <button type="button" className="secondary-button btn-sm" data-testid="downloads-open-library" onClick={() => { props.onClose(); props.onOpenSettings("library"); }}>
                {t("downloads.openLibrary")}
              </button>
            </div>
          </div>
        ) : (
          <label className="dl-field">
            <span className="dl-field-label">{t("downloads.add.path")}</span>
            <select data-testid="downloads-add-path" value={chosenPath} onChange={(event) => setPathId(event.target.value)}>
              {props.paths.map((item) => (
                <option key={item.id} value={item.id} disabled={!item.reachable}>
                  {folderName(item.path)} · {t(`shelf.kind.${item.mediaKind}` as "shelf.kind.novel")}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="dl-add-grid">
          <label className="dl-field">
            <span className="dl-field-label">{t("downloads.add.subdir")}</span>
            <input
              data-testid="downloads-add-subdir"
              maxLength={200}
              placeholder={t("downloads.add.subdirHint")}
              value={subdir}
              onChange={(event) => setSubdir(event.target.value)}
            />
          </label>

          <label className="dl-field">
            <span className="dl-field-label">{t("downloads.add.work")}</span>
            <select data-testid="downloads-add-work" value={workId} onChange={(event) => setWorkId(event.target.value)}>
              <option value="">{t("downloads.add.workNone")}</option>
              {works.map((work) => (
                <option key={work.id} value={work.id}>{work.title}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="dl-add-speed-note">
          <Settings size={13} aria-hidden="true" />
          <span>{t("downloads.add.speedLink")}</span>
          <button
            type="button"
            className="dl-link-btn"
            data-testid="downloads-add-open-settings"
            onClick={() => { props.onClose(); props.onOpenSettings("downloads"); }}
          >
            {t("downloads.openSettings")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
