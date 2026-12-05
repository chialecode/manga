import { useEffect, useRef, useState, type ReactNode } from "react";
import type { NoteBlock } from "@manga/contracts/reading";
import type { Translator } from "@manga/i18n";
import { ArrowLeft, History, Plus, Tag, X } from "lucide-react";
import { Modal } from "../components/modal.tsx";
import { useNoteEmbeds } from "../embed/use-note-embeds.ts";
import type { EmbedItem } from "../embed/embed-types.ts";
import { attempt } from "../lib/api.ts";
import { isImeEvent } from "../lib/ime.ts";
import type { NoteDoc, NoteRevision } from "../lib/types.ts";
import { NoteEditor } from "../note-editor.tsx";

type I18n = Translator;

export type NotesPageProps = {
  i18n: I18n;
  /** Leaves the note; a note that is a tab of its own has the tab to close and asks for none. */
  onBack?: () => void;
  onOpenSource: (objectId: string, blockId?: string) => void;
  doc: NoteDoc | null;
  renaming: boolean;
  onRenaming: (value: boolean) => void;
  onRename: (title: string, tags: string[]) => void;
  history: NoteRevision[];
  showHistory: boolean;
  onHistory: () => void;
  onCloseHistory?: () => void;
  onRestore: (revision: number) => void;
  epoch: number;
  focusBlock: string | null;
  onSave: (blocks: NoteBlock[], expectedRevision: number, title: string, tags: string[]) => Promise<number | void>;
  /** Buttons beside the title that belong to other modules ("加入项目"). */
  actions?: ReactNode;
  /** Set when the embeds module is on: the note can hold whiteboards, mind maps and other notes. */
  embeds?: { formatDate: (iso: string) => string; onOpen: (item: EmbedItem) => void; onEnable: (item: EmbedItem) => void; onError: (message: string) => void };
  /** Set when screenshots can be put into the note and opened again at their source. */
  screenshots?: { onOpen: (screenshotId: string) => void };
};

/**
 * One note with its centered document header (inline editable H1 title, inline tag chips, compact actions),
 * revision drawer, stale-source banner and redesigned block editor.
 */
export function NotesPage(props: NotesPageProps) {
  const { i18n, doc } = props;
  const stale = Boolean(doc?.sourceStatus && doc.sourceStatus !== "linked" && doc.sourceStatus !== "none");
  const embedded = useNoteEmbeds(doc?.objectId ?? null, Boolean(props.embeds));
  const embeds = props.embeds;

  const [titleDraft, setTitleDraft] = useState(doc?.title ?? "");
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleComposing = useRef(false);

  const [addingTag, setAddingTag] = useState(false);
  const [tagDraft, setTagDraft] = useState("");
  const tagInputRef = useRef<HTMLInputElement>(null);
  const tagComposing = useRef(false);

  useEffect(() => {
    setTitleDraft(doc?.title ?? "");
    setAddingTag(false);
    setTagDraft("");
  }, [doc?.objectId, doc?.title]);

  useEffect(() => {
    if (props.renaming) {
      setTitleDraft(doc?.title ?? "");
      queueMicrotask(() => {
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
      });
    }
  }, [props.renaming, doc?.title]);

  useEffect(() => {
    if (addingTag) {
      queueMicrotask(() => tagInputRef.current?.focus());
    }
  }, [addingTag]);

  function commitTitle() {
    if (!doc) return;
    const trimmed = titleDraft.trim();
    props.onRenaming(false);
    if (!trimmed || trimmed === doc.title) {
      setTitleDraft(doc.title);
      return;
    }
    props.onRename(trimmed, doc.tags);
  }

  function cancelTitle() {
    setTitleDraft(doc?.title ?? "");
    props.onRenaming(false);
  }

  function removeTag(tag: string) {
    if (!doc) return;
    props.onRename(doc.title, doc.tags.filter((item) => item !== tag));
  }

  function commitTag() {
    if (!doc) return;
    const added = tagDraft.split(/[,，]/).map((item) => item.trim()).filter(Boolean);
    setAddingTag(false);
    setTagDraft("");
    if (!added.length) return;
    const next = [...new Set([...doc.tags, ...added])];
    if (next.length === doc.tags.length) return;
    props.onRename(doc.title, next);
  }

  async function refreshEmbed(slot: string) {
    if (!doc) return;
    const result = await attempt("embed.refresh", { sourceKind: "note", sourceId: doc.objectId, slot });
    if (!result.ok) { embeds?.onError(result.error.message); return; }
    await embedded.reload();
  }

  return (
    <section data-testid="notes-page" className="page-pad note-page">
      {props.onBack ? (
        <div className="note-page-head">
          <button type="button" className="link-button" data-testid="note-back" onClick={props.onBack}><ArrowLeft size={15} aria-hidden="true" />{i18n.t("notes.back")}</button>
        </div>
      ) : null}
      {doc ? (
        <section data-testid="note-panel" className="note-doc-shell">
          <header className="note-doc-header">
            <div className="note-doc-title-row">
              {props.renaming ? (
                <input
                  ref={titleInputRef}
                  type="text"
                  className="note-title-input"
                  data-testid="note-title-input"
                  aria-label={i18n.t("notes.title")}
                  placeholder={i18n.t("notes.titlePlaceholder")}
                  maxLength={512}
                  value={titleDraft}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  onCompositionStart={() => { titleComposing.current = true; }}
                  onCompositionEnd={() => { titleComposing.current = false; }}
                  onBlur={commitTitle}
                  onKeyDown={(event) => {
                    if (isImeEvent(event, titleComposing.current)) return;
                    if (event.key === "Enter") { event.preventDefault(); commitTitle(); }
                    else if (event.key === "Escape") { event.preventDefault(); cancelTitle(); }
                  }}
                />
              ) : (
                <h1
                  className="note-title-display"
                  data-testid="note-title"
                  role="button"
                  tabIndex={0}
                  onClick={() => props.onRenaming(true)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); props.onRenaming(true); }
                  }}
                >
                  {doc.title || i18n.t("notes.titlePlaceholder")}
                </h1>
              )}
              <div className="note-doc-actions">
                {props.actions}
                <button
                  type="button"
                  className="note-header-icon-btn"
                  data-testid="note-history"
                  aria-label={i18n.t("notes.history")}
                  title={i18n.t("notes.history")}
                  onClick={props.onHistory}
                >
                  <History size={15} aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="note-tag-strip" aria-label={i18n.t("notes.tags")}>
              {doc.tags.length > 0 ? (
                <div className="note-tag-chips" data-testid="note-tags">
                  {doc.tags.map((tag) => (
                    <span key={tag} className="note-tag-chip">
                      <Tag size={11} aria-hidden="true" />
                      <span>{tag}</span>
                      <button
                        type="button"
                        className="note-tag-remove"
                        data-testid={`note-tag-remove-${tag}`}
                        aria-label={i18n.t("notes.tagRemove", { tag })}
                        onClick={() => removeTag(tag)}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              {addingTag ? (
                <input
                  ref={tagInputRef}
                  type="text"
                  className="note-tag-input"
                  data-testid="note-tag-input"
                  aria-label={i18n.t("notes.tagAdd")}
                  placeholder={i18n.t("notes.tagsHint")}
                  maxLength={64}
                  value={tagDraft}
                  onChange={(event) => setTagDraft(event.target.value)}
                  onCompositionStart={() => { tagComposing.current = true; }}
                  onCompositionEnd={() => { tagComposing.current = false; }}
                  onBlur={commitTag}
                  onKeyDown={(event) => {
                    if (isImeEvent(event, tagComposing.current)) return;
                    if (event.key === "Enter") { event.preventDefault(); commitTag(); }
                    else if (event.key === "Escape") { event.preventDefault(); setAddingTag(false); setTagDraft(""); }
                  }}
                />
              ) : (
                <button type="button" className="note-tag-add" data-testid="note-tag-add" onClick={() => setAddingTag(true)}>
                  <Plus size={12} aria-hidden="true" />
                  <span>{i18n.t("notes.tagAdd")}</span>
                </button>
              )}
            </div>
          </header>

          {doc.workTitle ? (
            <div role="status" className="note-banner note-banner-info" data-testid="note-shared-work-banner">
              <span>{i18n.t("notes.sharedWorkBanner", { title: doc.workTitle })}</span>
            </div>
          ) : null}

          {stale ? (
            <div role="status" className="note-banner note-banner-warn" data-testid="note-stale-banner">
              <span>{i18n.t("notes.sourceStale")}</span>
              <button type="button" className="secondary-button" data-testid="note-stale-repair" onClick={() => props.onOpenSource(doc.objectId)}>{i18n.t("reading.sourceOpen")}</button>
            </div>
          ) : null}

          {props.showHistory ? (
            <Modal
              variant="drawer"
              testId="note-history-drawer"
              title={i18n.t("notes.history")}
              closeLabel={i18n.t("common.close")}
              onClose={() => props.onCloseHistory?.()}
            >
              {props.history.length === 0 ? (
                <p className="note-history-empty">{i18n.t("notes.historyEmpty")}</p>
              ) : (
                <ul className="note-history-list" data-testid="note-history-list">
                  {props.history.map((entry) => (
                    <li key={entry.revision} className="note-history-item">
                      <div className="note-history-meta">
                        <span className="note-history-rev">r{entry.revision}</span>
                        <span>{i18n.t("notes.historyBlocks", { count: entry.blockCount })}</span>
                      </div>
                      <p className="note-history-preview">{entry.preview.slice(0, 80)}</p>
                      <button type="button" className="secondary-button" data-testid={`note-restore-${entry.revision}`} onClick={() => props.onRestore(entry.revision)}>{i18n.t("notes.restore")}</button>
                    </li>
                  ))}
                </ul>
              )}
            </Modal>
          ) : null}

          <NoteEditor
            key={`${doc.objectId}:${props.epoch}`}
            objectId={doc.objectId}
            document={{ schemaVersion: 2, blocks: doc.blocks }}
            revision={doc.revision}
            title={doc.title}
            tags={doc.tags}
            sources={doc.sources}
            focusBlockId={props.focusBlock ?? undefined}
            sourceStale={stale}
            embeds={embeds ? { t: i18n.t, formatDate: embeds.formatDate, items: embedded.items, onOpen: embeds.onOpen, onEnable: embeds.onEnable, onRefresh: (slot) => void refreshEmbed(slot) } : undefined}
            screenshots={props.screenshots ? { t: i18n.t, onOpen: props.screenshots.onOpen } : undefined}
            onOpenSource={(blockId) => props.onOpenSource(doc.objectId, blockId)}
            saveLabel={i18n.t("notes.save")}
            savingLabel={i18n.t("notes.saving")}
            savedLabel={i18n.t("notes.saved")}
            failedLabel={i18n.t("notes.failed")}
            splitLabel={i18n.t("notes.split")}
            sourceLabel={i18n.t("notes.source")}
            labels={{
              blockInsert: i18n.t("notes.blockInsert"),
              blockRemove: i18n.t("notes.blockRemove"),
              blockMoveUp: i18n.t("notes.blockMoveUp"),
              blockMoveDown: i18n.t("notes.blockMoveDown"),
              blockCopy: i18n.t("notes.blockCopy"),
              blockMerge: i18n.t("notes.merge"),
              blockType: i18n.t("notes.blockType"),
              typeParagraph: i18n.t("notes.typeParagraph"),
              typeHeading: i18n.t("notes.typeHeading"),
              typeHeading1: i18n.t("notes.typeHeading1"),
              typeHeading2: i18n.t("notes.typeHeading2"),
              typeHeading3: i18n.t("notes.typeHeading3"),
              typeList: i18n.t("notes.typeList"),
              typeBulletList: i18n.t("notes.typeBulletList"),
              typeOrderedList: i18n.t("notes.typeOrderedList"),
              typeQuote: i18n.t("notes.typeQuote"),
              typeCode: i18n.t("notes.typeCode"),
              typePlain: i18n.t("notes.typePlain"),
              moreActions: i18n.t("notes.moreActions"),
              blockActions: i18n.t("notes.blockActions"),
              slashEmpty: i18n.t("notes.slashEmpty"),
              slashHint: i18n.t("notes.slashHint"),
              bubbleMenu: i18n.t("notes.bubbleMenu"),
              sourceClose: i18n.t("notes.sourceClose"),
              sourcePage: (page) => i18n.t("notes.sourcePage", { page }),
              sourceSelection: i18n.t("notes.sourceSelection"),
              retrySave: i18n.t("notes.retrySave"),
              draftRestored: i18n.t("notes.draftRestored"),
              draftDiscard: i18n.t("notes.draftDiscard"),
              conflict: i18n.t("notes.conflict"),
              sourceStale: i18n.t("notes.sourceStale"),
              repairSource: i18n.t("notes.repairSource"),
              undo: i18n.t("notes.undo"),
              redo: i18n.t("notes.redo"),
              undoHint: i18n.t("notes.undoHint"),
              sourceEdit: i18n.t("notes.sourceEdit"),
              openSource: i18n.t("reading.sourceOpen"),
            }}
            onSourceStale={() => props.onOpenSource(doc.objectId)}
            // Saving is what registers the embeds of the blocks, so they are read again once it has gone through.
            onSave={async (blocks, expectedRevision) => {
              const saved = await props.onSave(blocks, expectedRevision, doc.title, doc.tags);
              if (embeds) void embedded.reload();
              return saved;
            }}
          />
        </section>
      ) : <p>{i18n.t("status.empty")}</p>}
    </section>
  );
}
