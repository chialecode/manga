import { useCallback, useEffect, useRef, useState } from "react";
import { ACQUISITION_STATUS_FILTERS, type AcquisitionStatusFilter } from "@manga/contracts";
import { DownloadsPage } from "../../pages/downloads/downloads-page.tsx";
import { isKnownKind } from "../model.ts";
import { useServices, type DownloadsLaunchOptions } from "../services.tsx";
import { useTabEnv } from "../tab-env.tsx";
import { LibraryTab } from "./library-tab.tsx";
import { NoteTab } from "./note-tab.tsx";
import { ProjectObjectTab, ProjectTab } from "./project-tabs.tsx";
import { ReaderTab } from "./reader-tabs.tsx";
import { ObjectsTab } from "./objects-tab.tsx";
import { RecordsTab } from "./records-tab.tsx";
import { ConversationTab } from "./talk-tabs.tsx";

function DownloadsTab() {
  const s = useServices();
  const env = useTabEnv();
  const target = env.model?.target ?? {};
  const filter: AcquisitionStatusFilter = typeof target.filter === "string" && (ACQUISITION_STATUS_FILTERS as readonly string[]).includes(target.filter)
    ? (target.filter as AcquisitionStatusFilter)
    : "all";
  const workId = typeof target.workId === "string" && target.workId ? target.workId : null;
  const tab = target.tab === "search" || target.tab === "subscriptions" ? target.tab : "tasks";
  const focusJobId = typeof target.jobId === "string" && target.jobId ? target.jobId : null;
  const [launch, setLaunch] = useState<(DownloadsLaunchOptions & { n: number }) | null>(null);
  const consumeLaunch = useCallback((n: number) => {
    setLaunch((current) => (current && current.n === n ? null : current));
  }, []);
  const envRef = useRef(env);
  envRef.current = env;
  useEffect(() => {
    const incoming = envRef.current.takeLaunch();
    if (incoming) setLaunch(incoming as DownloadsLaunchOptions & { n: number });
  }, [env.launchN]);
  return (
    <div className="page-host" data-testid="page-downloads-host">
      <DownloadsPage
        t={s.t}
        filter={filter}
        workId={workId}
        tab={tab}
        focusJobId={focusJobId}
        launch={launch}
        onConsumeLaunch={consumeLaunch}
        onFilterChange={(next) => s.open.downloads(next)}
        onOpenSettings={(page) => s.open.settings(page)}
        onOpenResource={(input) => void s.open.resource(input)}
        onOpenWork={(id, options) => s.open.work(id, options)}
        onError={(message) => s.setError(message)}
        onNotice={s.setNotice}
        onLibraryChanged={s.bump}
      />
    </div>
  );
}

/** A tab of a kind this version does not know, kept as it was saved so a newer version can open it; nothing in it is lost or changed. */
function UnavailableTab(props: { kind: string }) {
  const s = useServices();
  const env = useTabEnv();
  return (
    <section className="page-pad tab-unavailable" role="status" data-testid="tab-unavailable" data-kind={props.kind}>
      <p>{s.t("tab.unavailable")}</p>
      <button type="button" className="secondary-button" data-testid="tab-unavailable-close" onClick={() => env.controller.closeTab(env.tabId)}>{s.t("tab.close")}</button>
    </section>
  );
}

function Body() {
  const env = useTabEnv();
  const kind = env.model?.kind;
  if (!env.model || !kind) return null;
  if (!isKnownKind(kind)) return <UnavailableTab kind={kind} />;
  switch (kind) {
    case "library": return <LibraryTab />;
    case "reader": return <ReaderTab />;
    case "note": return <NoteTab />;
    case "project": return <ProjectTab />;
    case "whiteboard": case "mindmap": case "draft": case "roughcut": return <ProjectObjectTab />;
    case "conversation": return <ConversationTab />;
    case "records": return <RecordsTab />;
    case "objects": return <ObjectsTab />;
    case "downloads": return <DownloadsTab />;
    default: return <UnavailableTab kind={kind} />;
  }
}

/**
 * What a tab shows. The content of a tab is made when the tab is first in view, not when the layout is restored: twenty tabs restored from the
 * last session cost the one that is on screen. Readers have their own, stricter rule about being loaded (see `ReaderTab`).
 */
export function TabView() {
  const env = useTabEnv();
  const [seen, setSeen] = useState(env.visible);
  useEffect(() => { if (env.visible) setSeen(true); }, [env.visible]);
  if (!seen) return null;
  return <Body />;
}
