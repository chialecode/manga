import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Folder, FolderPlus } from "lucide-react";
import type { Translator } from "@manga/i18n";
import { attempt } from "../../lib/api.ts";
import { addLibraryFolder } from "../../lib/relink.ts";
import type { WorkMediaKind } from "../../lib/works.ts";
import { SettingsSection } from "./rows.tsx";
import "../../styles-settings-data.css";

type T = Translator["t"];
type Item = { resourceId: string; title: string; kind: string; workTitle: string | null };
type Group = { folder: string | null; items: Item[] };
type Preview = { resources: number; remove: Record<string, number>; keep: Record<string, number> };

const REMOVE_KEYS = ["files", "assets", "playCopies", "danmakuMatches"] as const;
const KEEP_KEYS = ["notes", "bookmarks", "recordings", "screenshots", "conversations", "progress"] as const;
const asKind = (kind: string): WorkMediaKind => (kind === "comic" || kind === "video" ? kind : "novel");

/**
 * The resources whose file is under no library path (A-113, Q-35 13): they are in no list of the library, so they are here, by the folder they were
 * in. A folder can be added as a library path (the resources come back to their works); each one opens the view of what was made on it; and the
 * records of all of them can be removed, after a confirmation that says what goes and what stays. Hidden while there are none.
 */
export function OutsideSection(props: {
  t: T;
  refreshKey: number;
  onViewRecords: (resourceId: string, kind: WorkMediaKind) => void;
  onChanged: () => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const { t } = props;
  const [state, setState] = useState<{ total: number; groups: Group[] } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const result = await attempt<{ total: number; groups: Group[] }>("library.outside", {});
    if (result.ok) setState(result.value);
  }, []);
  useEffect(() => { void load(); }, [load, props.refreshKey]);

  async function addFolder(group: Group) {
    setBusy(true);
    const added = await addLibraryFolder(group.folder!, asKind(group.items[0]?.kind ?? "novel"));
    setBusy(false);
    if (added.kind === "failed") { props.onError(added.message); return; }
    if (added.kind === "added") { props.onNotice(t("content.folderAdded")); props.onChanged(); await load(); }
  }

  async function ask() {
    const result = await attempt<Preview>("library.outsidePreview", {});
    if (!result.ok) { props.onError(result.error.message); return; }
    setPreview(result.value);
  }

  async function remove() {
    if (!preview) return;
    setBusy(true);
    const result = await attempt<{ removed: number }>("library.removeOutside", { expectedCount: preview.resources });
    setBusy(false);
    setPreview(null);
    if (!result.ok) { props.onError(result.error.message); await load(); return; }
    props.onNotice(t("outside.removed", { count: result.value.removed }));
    props.onChanged();
    await load();
  }

  if (!state?.groups?.length) return null;
  return (
    <SettingsSection
      title={t("outside.title", { count: state.total })}
      hint={t("outside.hint")}
      testId="library-outside"
      bare
      actions={
        <button type="button" className="danger-outline-button btn-sm" data-testid="library-outside-remove" disabled={busy} onClick={() => void ask()}>
          {t("outside.remove")}
        </button>
      }
    >
      {preview ? (
        <div className="sd-outside-confirm" role="alertdialog" aria-labelledby="outside-confirm-title" data-testid="library-outside-confirm">
          <p id="outside-confirm-title" className="sd-outside-confirm-title">{t("outside.confirm.title", { count: preview.resources })}</p>
          <div className="sd-outside-grid">
            <div className="sd-outside-col sd-outside-col-remove">
              <p>{t("outside.confirm.remove")}</p>
              <ul>{REMOVE_KEYS.map((key) => <li key={key}>{t(`outside.remove.${key}` as "outside.remove.files", { count: preview.remove[key] ?? 0 })}</li>)}</ul>
            </div>
            <div className="sd-outside-col sd-outside-col-keep">
              <p>{t("outside.confirm.keep")}</p>
              <ul>{KEEP_KEYS.map((key) => <li key={key}>{t(`outside.keep.${key}` as "outside.keep.notes", { count: preview.keep[key] ?? 0 })}</li>)}</ul>
            </div>
          </div>
          <div className="sd-outside-confirm-foot">
            <p>{t("outside.confirm.final")}</p>
            <div className="outside-confirm-actions">
              <button type="button" className="secondary-button btn-sm" data-testid="library-outside-cancel" onClick={() => setPreview(null)}>{t("common.cancel")}</button>
              <button type="button" className="danger-button btn-sm" data-testid="library-outside-confirm-remove" disabled={busy} onClick={() => void remove()}>
                {t("outside.confirm.do", { count: preview.resources })}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <ul className="sd-outside-groups">
        {state.groups.map((group) => {
          const folderKey = group.folder ?? "__unknown__";
          const isCollapsed = Boolean(collapsed[folderKey]);
          return (
            <li key={folderKey} className="sd-outside-group" data-testid="library-outside-group">
              <div className="sd-outside-folder">
                <button
                  type="button"
                  className="sd-outside-toggle"
                  aria-expanded={!isCollapsed}
                  onClick={() => setCollapsed((prev) => ({ ...prev, [folderKey]: !prev[folderKey] }))}
                >
                  {isCollapsed ? <ChevronRight size={14} className="sd-inline-icon" aria-hidden="true" /> : <ChevronDown size={14} className="sd-inline-icon" aria-hidden="true" />}
                  <Folder size={14} className="sd-inline-icon" aria-hidden="true" />
                  <span className="sd-outside-folder-path" title={group.folder ?? undefined}>{group.folder ?? t("outside.unknownFolder")}</span>
                  <span className="chip chip-neutral">{t("library.count", { count: group.items.length })}</span>
                </button>
                {group.folder ? (
                  <button type="button" className="secondary-button btn-sm" disabled={busy} data-testid="library-outside-add" onClick={() => void addFolder(group)}>
                    <FolderPlus size={13} aria-hidden="true" />
                    <span>{t("outside.addFolder")}</span>
                  </button>
                ) : null}
              </div>
              {!isCollapsed ? (
                <ul className="sd-outside-items">
                  {group.items.map((item) => (
                    <li key={item.resourceId} className="outside-item" data-testid={`library-outside-${item.resourceId}`}>
                      <span className="sd-outside-item-main">
                        {item.workTitle ? <span className="chip chip-neutral">{item.workTitle}</span> : null}
                        <span className="outside-title" title={item.title}>{item.title}</span>
                      </span>
                      <button type="button" className="ghost-button btn-sm" data-testid={`library-outside-view-${item.resourceId}`} onClick={() => props.onViewRecords(item.resourceId, asKind(item.kind))}>
                        {t("outside.view")}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </SettingsSection>
  );
}
