import type { Translator } from "@manga/i18n";
import { attempt } from "./api.ts";

export type AutoAddFeedback = {
  t: Translator["t"];
  setNotice: (message?: string, action?: { label: string; onClick: () => void }) => void;
  setError?: (message?: string) => void;
  onUndone?: () => void;
  isActive?: () => boolean;
  /** True when the user explicitly opened the work/resource in this project (lifts prior removal exclusions). */
  explicit?: boolean;
};

type AutoAddOutcome =
  | { id?: string; label?: string; origin?: "manual" | "auto"; created?: boolean }
  | { skipped: "excluded" | "limit" | "covered" };

const MAX_MATERIAL_LABEL = 200;

/**
 * Inside a project, what is opened or made there becomes one of the project's materials (Q-33, A-155): a work or resource opened in the project,
 * or a note, screenshot, or recording. An explicit user open (`explicit: true`) always adds the item under the selected project (even if it was
 * previously removed), while passive tab restores (`explicit` omitted/false) use `origin: "auto"` so a removed work does not resurrect on restart.
 * When a work or resource is newly added (`created === true`), a toast with an "撤销" action removes it from the project. In "最近" nothing is added.
 */
export async function autoAddMaterial(
  contextId: string | null,
  kind: "work" | "resource" | "note" | "screenshot" | "recording",
  targetId: string,
  label?: string,
  feedback?: AutoAddFeedback,
): Promise<void> {
  if (!contextId || !targetId) return;
  const safeLabel = label?.trim().slice(0, MAX_MATERIAL_LABEL);
  const result = await attempt<AutoAddOutcome>("project.addMaterial", {
    projectId: contextId,
    kind,
    targetId,
    origin: feedback?.explicit ? "manual" : "auto",
    ...(safeLabel ? { label: safeLabel } : {}),
  });
  if (!result.ok || !feedback || (kind !== "work" && kind !== "resource")) return;
  if (feedback.isActive && !feedback.isActive()) return;
  const value = result.value;
  if (!value || "skipped" in value || value.created !== true || !value.id) return;
  const materialId = value.id;
  const title = (safeLabel || value.label?.trim() || "").trim();
  const { t, setNotice, setError, onUndone } = feedback;
  setNotice(
    title ? t("sidebar.autoAddedToast", { title }) : t("sidebar.autoAddedToastUnnamed"),
    {
      label: t("menu.undo"),
      onClick: () => {
        void attempt("project.removeMaterial", { projectId: contextId, materialId }).then((removed) => {
          if (!removed.ok) { setError?.(removed.error.message); return; }
          onUndone?.();
        });
      },
    },
  );
}
