import { useEffect, useId, useState } from "react";
import type { DownloadDestination } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import { asArray, attempt } from "../../lib/api.ts";
import { bytesLabel, type LibraryPathOption } from "../../lib/download-model.ts";
import type { SettingsPageId } from "../../lib/shell-model.ts";

export type DestinationProps = {
  t: Translator["t"];
  paths: LibraryPathOption[];
  defaultLibraryPathId?: string | null;
  onEnsureDefault: (mediaKind: string) => Promise<string | null>;
  onOpenSettings: (page: SettingsPageId) => void;
  onClose: () => void;
};

export function initialDestination(props: DestinationProps, mediaKind?: string): DownloadDestination {
  const paths = props.paths.filter(item => item.reachable);
  const path = paths.find(item => item.id === props.defaultLibraryPathId) ?? paths.find(item => item.mediaKind === mediaKind) ?? paths[0];
  return { pathId: path?.id ?? "", subdir: "" };
}

type Work = { id: string; title: string };
type Space = { folders: string[]; free: number | null; staging: number | null; reserve: number };

export function DestinationFields(props: DestinationProps & {
  value: DownloadDestination;
  onChange: (patch: Partial<DownloadDestination>) => void;
  bytes?: number;
  suggestions?: string[];
}) {
  const { t, paths, value, onChange } = props;
  const foldersId = useId();
  const [kind, setKind] = useState("video");
  const [works, setWorks] = useState<Work[]>([]);
  const [space, setSpace] = useState<Space | null>(null);
  useEffect(() => {
    void attempt<{ items: Work[] }>("works.list", { limit: 200 }).then(result => {
      if (result.ok) setWorks(asArray<Work>(result.value.items));
    });
  }, []);
  useEffect(() => {
    let live = true;
    setSpace(null);
    if (value.pathId) void attempt<Space>("acquisition.space", { pathId: value.pathId }).then(result => {
      if (live && result.ok) setSpace(result.value);
    });
    return () => { live = false; };
  }, [value.pathId]);
  const names = props.suggestions ?? [];
  const folders = space?.folders ?? [];
  const existing = folders.find(folder => names.some(name => folder.localeCompare(name, undefined, { sensitivity: "base" }) === 0));
  const short = space && props.bytes && Math.min(space.free ?? Infinity, space.staging ?? Infinity) < props.bytes + space.reserve;
  return (
    <div className="dl-destination">
      {paths.some(item => item.reachable) ? (
        <div className="dl-add-grid">
          <label className="dl-field">{t("downloads.add.path")}
            <select data-testid="downloads-add-path" value={value.pathId} required onChange={event => onChange({ pathId: event.target.value })}>
              <option value="" disabled>{t("downloads.add.path")}</option>
              {paths.map(item => <option key={item.id} value={item.id} disabled={!item.reachable}>{item.path}</option>)}
            </select>
          </label>
          <label className="dl-field">{t("downloads.add.subdir")}
            <input list={foldersId} data-testid="downloads-add-subdir" maxLength={200} placeholder={t("downloads.add.subdirHint")}
              value={value.subdir} onChange={event => onChange({ subdir: event.target.value })} />
          </label>
          <datalist id={foldersId}>
            {folders.map(folder => <option key={folder} value={folder} />)}
          </datalist>
          {(names.length > 0 || value.subdir) && <div className="dl-folder-options">
            {[...new Set([existing, ...names])].map(name => name && <button type="button" className="ds-chip-btn truncate" title={name}
              key={name} onClick={() => onChange({ subdir: name })}>{name === existing ? t("downloads.add.existing") + " · " : ""}{name}</button>)}
            {value.subdir && <button type="button" className="link-button" onClick={() => onChange({ subdir: "" })}>{t("downloads.add.clearFolder")}</button>}
          </div>}
        </div>
      ) : (
        <div className="dl-setup-callout" data-testid="downloads-add-no-path">
          <p className="detail-muted">{t("downloads.add.pathNone")}</p>
          <div className="dl-setup-actions">
            <select aria-label={t("library.path.kind")} data-testid="downloads-default-kind" value={kind} onChange={event => setKind(event.target.value)}>
              {(["video", "comic", "novel"] as const).map(key => <option key={key} value={key}>{t("shelf.kind." + key as "shelf.kind.video")}</option>)}
            </select>
            <button type="button" className="secondary-button" data-testid="downloads-default-use" onClick={async () => {
              const pathId = await props.onEnsureDefault(kind);
              if (pathId) onChange({ pathId });
            }}>{t("downloads.add.defaultUse")}</button>
            <button type="button" className="secondary-button" onClick={() => { props.onClose(); props.onOpenSettings("library"); }}>{t("downloads.openLibrary")}</button>
          </div>
        </div>
      )}
      {space?.free != null && <span className="detail-muted">{t("downloads.add.available", { size: bytesLabel(space.free) })}</span>}
      {short ? <span role="alert">{t("downloads.add.insufficient")}</span> : null}
      <label className="dl-field">{t("downloads.add.work")}
        <select data-testid="downloads-add-work" value={value.workId ?? ""} onChange={event => onChange({ workId: event.target.value || undefined })}>
          <option value="">{t("downloads.add.workNone")}</option>
          {value.workId && !works.some(work => work.id === value.workId) && <option value={value.workId}>{value.workId}</option>}
          {works.map(work => <option key={work.id} value={work.id}>{work.title}</option>)}
        </select>
      </label>
    </div>
  );
}
