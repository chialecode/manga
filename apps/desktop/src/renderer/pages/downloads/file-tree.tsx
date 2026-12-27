import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen, FolderSearch, Play, Search } from "lucide-react";
import type { MessageKey, Translator } from "@manga/i18n";
import {
  buildFileTree, bytesLabel, filterEntriesByQuery, presetExcludeExtrasAndFonts, presetVideoAndSubtitles,
  type DownloadEntry, type DownloadJob, type FileTreeFolderNode, type FileTreeNode,
} from "../../lib/download-model.ts";
import type { WorkMediaKind } from "../../lib/works.ts";

type T = Translator["t"];

function FolderCheckbox(props: {
  checked: boolean;
  indeterminate: boolean;
  ariaLabel: string;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = props.indeterminate;
  }, [props.indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className="dl-checkbox"
      aria-label={props.ariaLabel}
      checked={props.checked}
      onChange={props.onChange}
    />
  );
}

/**
 * Hierarchical folder-tree view for torrent files:
 * - In `editable` mode (`choosing` card or explicit edit mode in Task Detail Drawer): provides folder/file checkboxes,
 *   filename search filter, smart presets (`仅视频与字幕`, `排除特典与字体`, `全选`, `全不选`), and live selected totals.
 * - In read-only mode (Task Detail Drawer): shows per-file progress bars, import/publish status badges, and quick Open / Reveal actions.
 */
export function DownloadFileTree(props: {
  t: T;
  job: Pick<DownloadJob, "state" | "workId">;
  entries: readonly DownloadEntry[];
  prefix: string;
  editable: boolean;
  chosen: ReadonlySet<number>;
  onPick?: (next: Set<number>) => void;
  onOpenResource?: (input: { resourceId: string; mediaKind?: WorkMediaKind | null; workId?: string | null }) => void;
  onRevealEntry?: (entryIndex: number) => void;
  showSearch?: boolean;
}) {
  const { t, job, entries, prefix, editable, chosen, onPick } = props;
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const visibleEntries = useMemo(() => filterEntriesByQuery(entries, query), [entries, query]);
  const tree = useMemo(() => buildFileTree(visibleEntries), [visibleEntries]);

  const toggleIndex = (index: number) => {
    if (!onPick) return;
    const next = new Set(chosen);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    onPick(next);
  };

  const toggleFolderSelection = (folder: FileTreeFolderNode) => {
    if (!onPick) return;
    const allSelected = folder.leafIndexes.every((idx) => chosen.has(idx));
    const next = new Set(chosen);
    for (const idx of folder.leafIndexes) {
      if (allSelected) next.delete(idx);
      else next.add(idx);
    }
    onPick(next);
  };

  const toggleCollapse = (key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderStatus = (entry: DownloadEntry) => {
    const status = entry.selected
      ? (entry.importState === "pending"
        ? (entry.publishState === "published" ? "published" : "unpublished")
        : entry.importState)
      : "notSelected";
    const tone = status === "imported" || status === "published"
      ? "ok"
      : status === "failed"
        ? "danger"
        : "muted";
    return (
      <span className={`dl-status-pill dl-status-${tone}`} data-testid={`${prefix}-file-${entry.index}-status`}>
        {t(`downloads.entry.${status}` as MessageKey)}
      </span>
    );
  };

  const renderNode = (node: FileTreeNode, depth: number) => {
    if (node.kind === "folder") {
      const isCollapsed = collapsed[node.key] === true;
      const selectedCount = node.leafIndexes.filter((idx) => chosen.has(idx)).length;
      const allSelected = selectedCount === node.leafIndexes.length && node.leafIndexes.length > 0;
      const someSelected = selectedCount > 0 && selectedCount < node.leafIndexes.length;
      const pct = node.totalBytes > 0 ? Math.min(100, Math.round((node.downloadedBytes / node.totalBytes) * 100)) : 0;
      return (
        <li key={`dir:${node.key}`} className="dl-tree-folder">
          <div className="dl-tree-row dl-tree-folder-row" style={{ paddingLeft: `${depth * 16 + 6}px` }}>
            <button
              type="button"
              className="dl-tree-chevron"
              aria-expanded={!isCollapsed}
              onClick={() => toggleCollapse(node.key)}
            >
              {isCollapsed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            </button>
            {editable ? (
              <FolderCheckbox
                checked={allSelected}
                indeterminate={someSelected}
                ariaLabel={node.name}
                onChange={() => toggleFolderSelection(node)}
              />
            ) : null}
            {isCollapsed ? <Folder size={14} className="dl-tree-icon" aria-hidden="true" /> : <FolderOpen size={14} className="dl-tree-icon" aria-hidden="true" />}
            <span className="dl-tree-name truncate" title={node.key}>{node.name}</span>
            <span className="dl-tree-meta">{bytesLabel(node.totalBytes)}</span>
            {!editable && job.state !== "choosing" && node.totalBytes > 0 ? (
              <span className="dl-tree-pct">{pct}%</span>
            ) : null}
          </div>
          {!isCollapsed ? (
            <ul className="dl-tree-list">
              {node.children.map((child) => renderNode(child, depth + 1))}
            </ul>
          ) : null}
        </li>
      );
    }

    const { entry } = node;
    const isSelected = editable ? chosen.has(entry.index) : entry.selected;
    const filePct = entry.length > 0
      ? (job.state === "done" && entry.selected ? 100 : Math.min(100, Math.round((entry.downloadedBytes / entry.length) * 100)))
      : 0;
    const canOpen = !editable && job.state === "done" && Boolean(entry.resourceId) && Boolean(props.onOpenResource);
    const canReveal = !editable && job.state === "done" && entry.publishState === "published" && Boolean(props.onRevealEntry);

    return (
      <li
        key={`file:${entry.index}`}
        className="dl-tree-file"
        data-testid={`${prefix}-file-row-${entry.index}`}
        data-import={entry.importState}
      >
        <div className={`dl-tree-row${!isSelected && !editable ? " dl-tree-row-muted" : ""}`} style={{ paddingLeft: `${depth * 16 + 24}px` }}>
          {editable ? (
            <label className="dl-tree-file-label">
              <input
                type="checkbox"
                className="dl-checkbox"
                data-testid={`${prefix}-file-${entry.index}`}
                checked={chosen.has(entry.index)}
                onChange={() => toggleIndex(entry.index)}
              />
              <FileText size={14} className="dl-tree-icon" aria-hidden="true" />
              <span className="dl-tree-name" title={entry.path}>{node.name}</span>
            </label>
          ) : (
            <div className="dl-tree-file-label">
              <FileText size={14} className="dl-tree-icon" aria-hidden="true" />
              <span className="dl-tree-name" title={entry.path}>{node.name}</span>
            </div>
          )}
          <span className="dl-tree-meta">{bytesLabel(entry.length)}</span>
          {!editable && entry.selected && job.state !== "choosing" ? (
            <span className="dl-file-progress" aria-label={`${filePct}%`}>
              <span className="dl-file-bar-track">
                <span className="dl-file-bar-fill" style={{ width: `${filePct}%` }} />
              </span>
              <span className="dl-tree-pct">{filePct}%</span>
            </span>
          ) : null}
          {!editable ? renderStatus(entry) : null}
          {canOpen ? (
            <button
              type="button"
              className="dl-mini-btn"
              data-testid={`${prefix}-file-${entry.index}-open`}
              title={t("downloads.action.open")}
              onClick={() => props.onOpenResource?.({
                resourceId: entry.resourceId!,
                mediaKind: (entry.mediaKind as WorkMediaKind | null | undefined) ?? undefined,
                workId: job.workId,
              })}
            >
              <Play size={12} aria-hidden="true" />
            </button>
          ) : null}
          {canReveal ? (
            <button
              type="button"
              className="dl-mini-btn"
              data-testid={`${prefix}-file-${entry.index}-reveal`}
              title={t("downloads.action.reveal")}
              onClick={() => props.onRevealEntry?.(entry.index)}
            >
              <FolderSearch size={12} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <div className="dl-tree-wrap">
      {editable || props.showSearch ? (
        <div className="dl-tree-toolbar">
          {editable && onPick ? (
            <div className="dl-tree-presets" role="group">
              <button
                type="button"
                className="dl-preset-btn"
                data-testid={`${prefix}-preset-media`}
                onClick={() => onPick(presetVideoAndSubtitles(entries))}
              >
                {t("downloads.choose.presetMedia")}
              </button>
              <button
                type="button"
                className="dl-preset-btn"
                data-testid={`${prefix}-preset-no-extras`}
                onClick={() => onPick(presetExcludeExtrasAndFonts(entries))}
              >
                {t("downloads.choose.presetNoExtras")}
              </button>
              <button
                type="button"
                className="dl-preset-btn"
                data-testid={`${prefix}-all`}
                onClick={() => onPick(new Set(entries.map((entry) => entry.index)))}
              >
                {t("downloads.choose.all")}
              </button>
              <button
                type="button"
                className="dl-preset-btn"
                data-testid={`${prefix}-none`}
                onClick={() => onPick(new Set())}
              >
                {t("downloads.choose.none")}
              </button>
              <button type="button" className="dl-preset-btn" data-testid={prefix + "-invert"}
                onClick={() => onPick(new Set(entries.filter(file => !chosen.has(file.index)).map(file => file.index)))}>
                {t("downloads.choose.invert")}
              </button>
            </div>
          ) : null}
          {(props.showSearch ?? entries.length > 4) ? (
            <label className="dl-tree-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                data-testid={`${prefix}-file-search`}
                placeholder={t("downloads.choose.searchPlaceholder")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          ) : null}
        </div>
      ) : null}

      {tree.length === 0 ? (
        <p className="detail-muted dl-tree-empty">{t("downloads.choose.noMatch")}</p>
      ) : (
        <ul className="dl-tree-list dl-tree-root" data-testid={`${prefix}-files`}>
          {tree.map((node) => renderNode(node, 0))}
        </ul>
      )}
    </div>
  );
}
