import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { asArray, attempt, messageOf } from "./api.ts";
import type { RelatedWorks, WorkDetail } from "./works.ts";

export type CoverSummary = { id: string; workId: string; source: "file" | "bangumi" | "user"; providerId: string | null; width: number | null; height: number | null; selected: boolean; createdAt: string };
export type CoverList = { workId: string; state: "auto" | "user" | "locked"; coverId: string | null; covers: CoverSummary[] };
export type NoteRow = { objectId: string; title: string; preview: string; resourceId: string | null; updatedAt: string };
export type CaptureRow = {
  id: string; stage: string; audioState: string; playable: boolean; durationMs: number; createdAt: string; resourceId: string | null;
  segments: { total: number; done: number; failed: number; pending: number; noSpeech: number };
};

export type DetailState = {
  detail: WorkDetail | null;
  status: "loading" | "ready" | "error";
  error?: string;
  covers: CoverList | null;
  related: RelatedWorks | null;
  relatedStatus: "idle" | "loading" | "ready" | "off" | "error";
  notes: NoteRow[];
  captures: CaptureRow[];
  reload: () => Promise<WorkDetail | null>;
};

type Loaded = Omit<DetailState, "reload">;

const UNLOADED: Loaded = { detail: null, status: "loading", covers: null, related: null, relatedStatus: "idle", notes: [], captures: [] };

/**
 * Everything the work detail shows, loaded in the background after the core record: related works,
 * notes and recordings are separate commands, so a slow or disabled one never holds the rest back.
 * What was loaded is kept with the work and modules it was loaded for, so another work never shows it, not even for one render.
 */
export function useWorkDetail(workId: string, options: { metadata: boolean; voice: boolean }): DetailState {
  const key = `${workId}\n${options.metadata}\n${options.voice}`;
  const [loaded, setLoaded] = useState<{ key: string; data: Loaded }>(() => ({ key, data: UNLOADED }));
  const token = useRef(0);
  const latest = useRef<{ workId: string; key: string; reload: () => Promise<WorkDetail | null> } | null>(null);

  const reload = useCallback(async (): Promise<WorkDetail | null> => {
    // A reload kept from an earlier render (a page action that finished after the work or its modules changed) must not take
    // the current load's turn: for the same work it hands over to the current reload, for another work it does nothing.
    const current = latest.current;
    if (current && current.key !== key) return current.workId === workId ? current.reload() : null;
    const mine = ++token.current;
    const patch = (next: Partial<Loaded>) => {
      if (mine === token.current) setLoaded((prev) => ({ key, data: { ...(prev.key === key ? prev.data : UNLOADED), ...next } }));
    };
    try {
      const core = await attempt<WorkDetail>("works.get", { workId });
      if (mine !== token.current) return null;
      if (!core.ok) { patch({ status: "error", error: core.error.message }); return null; }
      patch({ detail: core.value, status: "ready", error: undefined });
      const resources = core.value.resources ?? [];

      void attempt<CoverList>("covers.list", { workId }).then((result) => { if (result.ok) patch({ covers: result.value }); });

      if (options.metadata) {
        patch({ relatedStatus: "loading" });
        void attempt<Partial<RelatedWorks>>("metadata.related", { workId }).then((result) => {
          if (!result.ok) { patch({ relatedStatus: result.error.code === "CAPABILITY_UNAVAILABLE" ? "off" : "error" }); return; }
          const raw = result.value ?? {};
          patch({
            related: { workId: typeof raw.workId === "string" ? raw.workId : workId, source: raw.source ?? null, relations: asArray(raw.relations), similar: asArray(raw.similar) },
            relatedStatus: "ready",
          });
        });
      } else patch({ relatedStatus: "off" });

      void Promise.all(resources.slice(0, 8).map((resource) => attempt("notes.list", { resourceId: resource.id, limit: 20 }))).then((rows) => {
        const seen = new Set<string>();
        const merged: NoteRow[] = [];
        for (const row of rows) {
          if (!row.ok) continue;
          for (const note of asArray<NoteRow>(row.value)) {
            if (seen.has(note.objectId)) continue;
            seen.add(note.objectId);
            merged.push(note);
          }
        }
        patch({ notes: merged });
      });

      if (options.voice) {
        void attempt("capture.list", { workId, limit: 20 }).then((result) => {
          patch({ captures: result.ok ? (result.value as { sessions?: CaptureRow[] }).sessions ?? asArray<CaptureRow>(result.value) : [] });
        });
      }
      return core.value;
    } catch (failure) {
      patch({ status: "error", error: messageOf(failure) });
      return null;
    }
  }, [key, workId, options.metadata, options.voice]);

  useLayoutEffect(() => { latest.current = { workId, key, reload }; }, [workId, key, reload]);

  useEffect(() => {
    void reload();
    return () => { token.current += 1; };
  }, [reload]);

  useEffect(() => {
    const off = window.manga.onNotice?.((notice) => {
      if (notice.topic === "scan.finished" || notice.topic === "library.pathRemoved") {
        void reload();
        return;
      }
      if (notice.topic === "work.updated") {
        const ids = asArray<string>(notice.payload.workIds);
        if (notice.payload.workId === workId || ids.includes(workId) || notice.payload.reason === "outside-removed") void reload();
      }
    });
    return () => off?.();
  }, [workId, reload]);

  return { ...(loaded.key === key ? loaded.data : UNLOADED), reload };
}
