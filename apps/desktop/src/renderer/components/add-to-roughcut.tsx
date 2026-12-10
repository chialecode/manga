import { useEffect, useRef, useState, type ReactNode } from "react";
import { Scissors } from "lucide-react";
import type { Translator } from "@manga/i18n";
import { asArray, attempt } from "../lib/api.ts";
import { PopoutWindow } from "../lib/popout.tsx";
import { readRange } from "../pages/projects/roughcut/roughcut-model.ts";
import { formatClockMs, parseClock } from "../readers/video-model.ts";

type T = Translator["t"];
type Named = { id: string; name: string };
type Sequence = { id: string; title: string };

const NEW = "__new__";
/** With no marks, a clip starts where the video is and runs this far. */
const DEFAULT_LENGTH_MS = 5000;

/**
 * "加入粗剪": puts the marked stretch of a video (or, without marks, a few seconds from where it is) into a sequence of a project,
 * picked or made right here. Only the times and a pointer to this revision of the video are kept; the video is not copied or changed.
 * It is offered where writing happens (A-147): the bar over a marked stretch, beside the stretch's tag in the dock, and the right-edge
 * handle when the dock is folded or the reader is full screen. It opens in a tool window of its own (A-149), over the picture in either
 * full screen, movable anywhere, where it was left the last time.
 */
export function AddToRoughcut(props: {
  t: T;
  resourceId: string;
  revisionId?: string | null;
  title: string;
  durationMs: number | null;
  currentMs: number;
  /** The exact clock at the moment the dialog opens, when the caller's `currentMs` is only updated now and then. */
  readCurrentMs?: () => number | null;
  interval: { startMs: number; endMs: number } | null;
  /** Current workspace project contextId: selects this project by default when active. */
  contextId?: string | null;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  onAdded?: (cutId: string) => void;
  /** Draws the button that opens the dialog; by default a labelled secondary button. `null` draws none (see `openRequest`). */
  trigger?: ((open: () => void) => ReactNode) | null;
  /**
   * Opens the dialog each time the number changes, for a button that lives elsewhere (the right-edge handle): the dialog then stays out of
   * that button's tree, whose focus and pointer handling would otherwise take the dialog's events as its own. The number it mounts with opens nothing.
   */
  openRequest?: number;
}) {
  const { t } = props;
  const handledRequest = useRef(props.openRequest);
  useEffect(() => {
    if (props.openRequest === undefined || props.openRequest === handledRequest.current) return;
    handledRequest.current = props.openRequest;
    void show();
  }, [props.openRequest]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [projects, setProjects] = useState<Named[]>([]);
  const [projectId, setProjectId] = useState(NEW);
  const [projectName, setProjectName] = useState("");
  const [cuts, setCuts] = useState<Sequence[]>([]);
  const [cutId, setCutId] = useState(NEW);
  const [cutName, setCutName] = useState("");
  const [inText, setInText] = useState("");
  const [outText, setOutText] = useState("");
  const [fromMarks, setFromMarks] = useState(false);
  const [problem, setProblem] = useState<"time" | "range" | null>(null);
  const cutsSeq = useRef(0);

  async function loadCuts(id: string) {
    const mine = ++cutsSeq.current;
    if (id === NEW) { setCuts([]); setCutId(NEW); return; }
    const result = await attempt<{ cuts: Sequence[] }>("roughcut.list", { projectId: id });
    if (mine !== cutsSeq.current) return;
    const list = result.ok ? asArray<Sequence>(result.value.cuts) : [];
    setCuts(list);
    setCutId(list[0]?.id ?? NEW);
  }

  async function show() {
    const result = await attempt<{ projects: Named[] }>("project.list", { status: "active" });
    if (!result.ok) { props.onError(result.error.message); return; }
    const list = asArray<Named>(result.value.projects);
    setProjects(list);
    const first = props.contextId && list.some((item) => item.id === props.contextId)
      ? props.contextId
      : (list[0]?.id ?? NEW);
    setProjectId(first);
    setProjectName("");
    setCutName("");
    setProblem(null);
    const start = props.interval?.startMs ?? props.readCurrentMs?.() ?? props.currentMs;
    const end = props.interval?.endMs ?? (props.durationMs !== null ? Math.min(props.durationMs, start + DEFAULT_LENGTH_MS) : start + DEFAULT_LENGTH_MS);
    setInText(formatClockMs(start));
    setOutText(formatClockMs(end));
    setFromMarks(props.interval !== null);
    await loadCuts(first);
    setOpen(true);
  }

  async function add() {
    if (busy) return;
    const range = readRange(inText, outText, parseClock, props.durationMs);
    if (typeof range === "string") { setProblem(range); return; }
    setProblem(null);
    setBusy(true);
    try {
      let project = projectId;
      if (project === NEW) {
        const made = await attempt<{ id: string }>("project.create", { name: projectName.trim() || props.title });
        if (!made.ok) { props.onError(made.error.message); return; }
        project = made.value.id;
      }
      let cut = cutId;
      let name = cuts.find((item) => item.id === cut)?.title ?? "";
      if (cut === NEW) {
        name = cutName.trim() || t("roughcut.defaultTitle", { n: cuts.length + 1 });
        const made = await attempt<{ cut: Sequence }>("roughcut.create", { projectId: project, title: name });
        if (!made.ok) { props.onError(made.error.message); return; }
        cut = made.value.cut.id;
      }
      const added = await attempt("roughcut.edit", {
        cutId: cut,
        label: t("roughcut.op.add"),
        actions: [{
          type: "add",
          resourceId: props.resourceId,
          ...(props.revisionId ? { resourceRevisionId: props.revisionId } : {}),
          inMs: range.inMs,
          outMs: range.outMs,
        }],
      });
      if (!added.ok) {
        const reason = (added.error.details as { reason?: string } | undefined)?.reason;
        props.onError(reason === "range" ? t("roughcut.rangeInvalid") : reason === "busy" ? t("roughcut.busy") : added.error.message);
        return;
      }
      setOpen(false);
      props.onNotice(t("roughcut.add.done", { name }));
      props.onAdded?.(cut);
    } finally { setBusy(false); }
  }

  return (
    <>
      {props.trigger === null ? null : props.trigger
        ? props.trigger(() => void show())
        : <button type="button" className="secondary-button" data-testid="add-to-roughcut" title={t("roughcut.add.hint")} onClick={() => void show()}><Scissors size={15} aria-hidden="true" /> {t("roughcut.add")}</button>}
      {open ? (
        <PopoutWindow kind="roughcut" testId="add-to-roughcut-dialog" title={t("roughcut.add")} closeLabel={t("common.close")} onClose={() => setOpen(false)}
          footer={<>
            <button type="button" className="secondary-button" data-testid="add-to-roughcut-cancel" onClick={() => setOpen(false)}>{t("common.cancel")}</button>
            <button type="button" className="primary-button" data-testid="add-to-roughcut-do" disabled={busy} onClick={() => void add()}>{t("roughcut.add.do")}</button>
          </>}>
          <form className="rc-add popout-pad" onSubmit={(event) => { event.preventDefault(); void add(); }}>
            <p className="detail-muted">{t("roughcut.add.hint")}</p>
            <p className="detail-muted" data-testid="add-to-roughcut-source">{props.title} · {t(fromMarks ? "roughcut.add.fromMarks" : "roughcut.add.fromPosition")}</p>
            <div className="rc-add-row">
              <label className="rc-field">{t("roughcut.add.in")}
                <input type="text" inputMode="decimal" spellCheck={false} data-testid="add-to-roughcut-in" value={inText} aria-invalid={problem ? true : undefined} onChange={(event) => setInText(event.target.value)} />
              </label>
              <label className="rc-field">{t("roughcut.add.out")}
                <input type="text" inputMode="decimal" spellCheck={false} data-testid="add-to-roughcut-out" value={outText} aria-invalid={problem ? true : undefined} onChange={(event) => setOutText(event.target.value)} />
              </label>
            </div>
            {problem ? <small className="rc-clip-warn" role="alert" data-testid="add-to-roughcut-error">{t(problem === "time" ? "roughcut.timeInvalid" : "roughcut.rangeInvalid")}</small> : null}
            <div className="rc-add-row">
              <label className="rc-field">{t("roughcut.add.project")}
                <select data-testid="add-to-roughcut-project" value={projectId} onChange={(event) => { setProjectId(event.target.value); void loadCuts(event.target.value); }}>
                  {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  <option value={NEW}>{t("roughcut.add.newProject")}</option>
                </select>
              </label>
              {projectId === NEW ? (
                <label className="rc-field rc-field-wide">{t("roughcut.add.projectName")}
                  <input type="text" maxLength={120} data-testid="add-to-roughcut-project-name" value={projectName} placeholder={props.title} onChange={(event) => setProjectName(event.target.value)} />
                </label>
              ) : null}
            </div>
            {projects.length === 0 ? <small className="detail-muted">{t("roughcut.add.noProjects")}</small> : null}
            <div className="rc-add-row">
              <label className="rc-field">{t("roughcut.add.sequence")}
                <select data-testid="add-to-roughcut-sequence" value={cutId} onChange={(event) => setCutId(event.target.value)}>
                  {cuts.map((cut) => <option key={cut.id} value={cut.id}>{cut.title}</option>)}
                  <option value={NEW}>{t("roughcut.add.newSequence")}</option>
                </select>
              </label>
              {cutId === NEW ? (
                <label className="rc-field rc-field-wide">{t("roughcut.add.sequenceName")}
                  <input type="text" maxLength={120} data-testid="add-to-roughcut-sequence-name" value={cutName} placeholder={t("roughcut.defaultTitle", { n: cuts.length + 1 })} onChange={(event) => setCutName(event.target.value)} />
                </label>
              ) : null}
            </div>
          </form>
        </PopoutWindow>
      ) : null}
    </>
  );
}
