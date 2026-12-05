import type { Translator } from "@manga/i18n";
import { attempt } from "./api.ts";

export type AutoAddFeedback = {
  t: Translator["t"];
  setNotice: (message?: string, action?: { label: string; onClick: () => void }) => void;
  setError?: (message?: string) => void;
  onUndone?: () => void;
  isActive?: () => boolean;
};

type AutoAddOutcome =
  | { id?: string; label?: string; origin?: "manual" | "auto"; created?: boolean }
  | { skipped: "excluded" | "limit" | "covered" };

/**
 * Inside a project, what is opened or made there becomes one of the project's materials (Q-33, A-155): a work or resource opened in the project,
 * or a note, screenshot, or recording. The mark is "auto" so the person can tell it from what they added, and what they removed is not put back.
 * When a work or resource is newly auto-added (`created === true`), a toast with an "撤销" action removes it from the project (recording exclusion
 * so reopening does not add it back). In "最近" nothing is added.
 */
export async function autoAddMaterial(
  contextId: string | null,
  kind: "work" | "resource" | "note" | "screenshot" | "recording",
  targetId: string,
  label?: string,
  feedback?: AutoAddFeedback,
): Promise<void> {
  if (!contextId || !targetId) return;
  const result = await attempt<AutoAddOutcome>("project.addMaterial", {
    projectId: contextId,
    kind,
    targetId,
    origin: "auto",
    ...(label ? { label } : {}),
  });
  if (!result.ok || !feedback || (kind !== "work" && kind !== "resource")) return;
  if (feedback.isActive && !feedback.isActive()) return;
  const value = result.value;
  if (!value || "skipped" in value || value.created !== true || !value.id) return;
  const materialId = value.id;
  const title = (label?.trim() || value.label?.trim() || "").trim();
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
