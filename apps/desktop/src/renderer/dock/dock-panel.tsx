import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { BookOpen, Camera, FileText, FolderKanban, FolderPlus, Globe, MessageSquare, Mic, StickyNote } from "lucide-react";
import type { DockTab, SessionRefInput, SessionRefView } from "@manga/contracts";
import type { Translator } from "@manga/i18n";
import type { DockScope } from "../agent-surface.ts";
import type { QuickCaptureHandle } from "../hooks/use-quick-capture.ts";
import { asArray, attempt } from "../lib/api.ts";
import { useServices } from "../workspace/services.tsx";
import { DockNotesTab } from "./dock-notes-tab.tsx";
import { DockScreenshotsTab } from "./dock-screenshots-tab.tsx";
import { DockVoiceTab } from "./dock-voice-tab.tsx";
import { useScopeRecordCounts } from "./use-scope-records.ts";

type T = Translator["t"];

type ProjectOption = { id: string; name: string };

function scopeHeadingText(t: T, dockScope: DockScope): string {
  switch (dockScope.scope.kind) {
    case "project": return dockScope.label ? t("dock.scope.project", { name: dockScope.label }) : t("dock.scope.projectDefault");
    case "work": return dockScope.label ? t("dock.scope.work", { name: dockScope.label }) : t("dock.scope.workDefault");
    case "resource": return dockScope.label ? t("dock.scope.resource", { name: dockScope.label }) : t("dock.scope.resourceDefault");
    case "global": return dockScope.chatHidden ? t("dock.scope.globalAssets") : t("dock.scope.global");
  }
}

function ScopeIcon(props: { kind: DockScope["scope"]["kind"] }) {
  switch (props.kind) {
    case "project": return <FolderKanban size={13} aria-hidden="true" />;
    case "work": return <BookOpen size={13} aria-hidden="true" />;
    case "resource": return <FileText size={13} aria-hidden="true" />;
    case "global": return <Globe size={13} aria-hidden="true" />;
  }
}

/**
 * Unified 4-tab right dock shell (`对话` / `笔记` / `录音` / `截图`):
 * - Scope header showing the active project / work / file / global space + one-click "加入项目" for implicit work/file scopes.
 * - Top 4 sibling tabs (`role="tablist"`) with live counts and pulsing recording dot, engineered to fit cleanly at 320px–360px.
 * - When a full-screen `conversation` tab is focused (`dockScope.chatHidden`), hides the duplicate `对话` tab and automatically
 *   shows asset tabs (`笔记` / `录音` / `截图`) so the user can browse and cite assets into the full-screen chat.
 */
export function DockPanel(props: {
  dockScope: DockScope;
  activeTab: DockTab;
  onSelectTab: (tab: DockTab) => void;
  chatPane: ReactNode;
  activeRefs: readonly SessionRefView[];
  quickCapture: QuickCaptureHandle;
  onCiteToChat: (input: SessionRefInput, label: string) => void;
  recordsVersion: number;
  expandedNoteDraft?: { text: string; nonce: number } | null;
  onConsumeExpandedNoteDraft?: () => void;
}) {
  const s = useServices();
  const { t } = s;
  const { dockScope, activeTab, onSelectTab } = props;
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectOption[] | null>(null);
  const addProjectRef = useRef<HTMLDivElement>(null);

  const counts = useScopeRecordCounts(dockScope.scope, {
    version: s.shelfKey + props.recordsVersion + s.listsVersion,
    conversationVersion: s.conversationVersion,
  });

  const canAddToProject = s.facets.has("projects") && (dockScope.scope.kind === "work" || dockScope.scope.kind === "resource");
  useEffect(() => {
    if (!addProjectOpen) return;
    let live = true;
    void attempt<{ projects?: ProjectOption[] }>("project.list", { status: "active" }).then((res) => {
      if (!live) return;
      setProjects(res.ok ? asArray<ProjectOption>(res.value.projects) : []);
    });
    const onDown = (event: MouseEvent) => {
      if (addProjectRef.current && event.target instanceof Node && !addProjectRef.current.contains(event.target)) {
        setAddProjectOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => { live = false; window.removeEventListener("mousedown", onDown); };
  }, [addProjectOpen]);

  const citedKeys = useMemo(
    () => new Set(props.activeRefs.map((ref) => `${ref.kind}:${ref.targetId}`)),
    [props.activeRefs],
  );

  const visibleTabs = useMemo<DockTab[]>(
    () => (dockScope.chatHidden ? ["note", "voice", "screenshot"] : ["chat", "note", "voice", "screenshot"]),
    [dockScope.chatHidden],
  );
  const shownTab: DockTab = visibleTabs.includes(activeTab) ? activeTab : visibleTabs[0]!;
  const isRecording = s.voiceOn && s.recorder.state.phase !== "idle";

  const onTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = visibleTabs.indexOf(shownTab);
    if (idx < 0) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      onSelectTab(visibleTabs[(idx + 1) % visibleTabs.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      onSelectTab(visibleTabs[(idx - 1 + visibleTabs.length) % visibleTabs.length]!);
    } else if (event.key === "Home") {
      event.preventDefault();
      onSelectTab(visibleTabs[0]!);
    } else if (event.key === "End") {
      event.preventDefault();
      onSelectTab(visibleTabs[visibleTabs.length - 1]!);
    }
  };

  async function addCurrentScopeToProject(project: ProjectOption) {
    const kind = dockScope.scope.kind === "work" ? "work" : "resource";
    const targetId = dockScope.scope.kind === "work" || dockScope.scope.kind === "resource" ? dockScope.scope.id : "";
    if (!targetId) return;
    const res = await attempt("project.addMaterial", {
      projectId: project.id,
      kind,
      targetId,
      origin: "manual",
    });
    setAddProjectOpen(false);
    if (!res.ok) { s.setError(res.error.message); return; }
    s.changedProjects();
    s.setNotice(t("dock.scope.addedToProject", { name: project.name }));
  }

  const heading = scopeHeadingText(t, dockScope);

  return (
    <div className="dock-panel" data-testid="dock-panel" data-active-tab={shownTab} data-chat-hidden={dockScope.chatHidden ? "true" : "false"}>
      <header className="dock-scope-header" data-testid="dock-scope-header">
        <span className="dock-scope-badge" title={heading}>
          <ScopeIcon kind={dockScope.scope.kind} />
          <span className="dock-scope-name truncate">{heading}</span>
        </span>
        {canAddToProject ? (
          <div className="dock-add-project-wrap" ref={addProjectRef}>
            <button
              type="button"
              className="dock-add-project-btn"
              data-testid="dock-add-to-project"
              aria-expanded={addProjectOpen}
              aria-haspopup="menu"
              onClick={() => setAddProjectOpen((open) => !open)}
            >
              <FolderPlus size={12} aria-hidden="true" />
              <span>{t("dock.scope.addToProject")}</span>
            </button>
            {addProjectOpen ? (
              <div className="dock-project-popover" role="menu" data-testid="dock-project-popover">
                {projects === null ? (
                  <p className="detail-muted dock-popover-empty">{t("status.loading")}</p>
                ) : projects.length === 0 ? (
                  <p className="detail-muted dock-popover-empty">{t("dock.scope.noProjects")}</p>
                ) : (
                  projects.map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      role="menuitem"
                      className="dock-project-option"
                      data-testid={`dock-add-project-${project.id}`}
                      onClick={() => void addCurrentScopeToProject(project)}
                    >
                      <FolderKanban size={13} aria-hidden="true" />
                      <span className="truncate">{project.name}</span>
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </header>

      <div
        className="dock-tabs"
        role="tablist"
        aria-label={t("dock.tabs.label")}
        data-testid="dock-tabs"
        onKeyDown={onTabListKeyDown}
      >
        {!dockScope.chatHidden ? (
          <button
            type="button"
            role="tab"
            id="dock-tab-chat"
            aria-selected={shownTab === "chat"}
            aria-controls="dock-tabpanel-chat"
            className={`dock-tab ${shownTab === "chat" ? "is-active" : ""}`}
            data-testid="dock-tab-chat"
            onClick={() => onSelectTab("chat")}
          >
            <MessageSquare size={13} aria-hidden="true" />
            <span className="dock-tab-label">{t("dock.tab.chat")}</span>
          </button>
        ) : null}
        <button
          type="button"
          role="tab"
          id="dock-tab-note"
          aria-selected={shownTab === "note"}
          aria-controls="dock-tabpanel-note"
          className={`dock-tab ${shownTab === "note" ? "is-active" : ""}`}
          data-testid="dock-tab-note"
          onClick={() => onSelectTab("note")}
        >
          <StickyNote size={13} aria-hidden="true" />
          <span className="dock-tab-label">{t("dock.tab.note")}</span>
          {counts.note > 0 ? <span className="dock-tab-count" data-testid="dock-tab-note-count">{counts.note}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          id="dock-tab-voice"
          aria-selected={shownTab === "voice"}
          aria-controls="dock-tabpanel-voice"
          className={`dock-tab ${shownTab === "voice" ? "is-active" : ""}`}
          data-testid="dock-tab-voice"
          data-recording={isRecording ? "true" : "false"}
          onClick={() => onSelectTab("voice")}
        >
          <Mic size={13} aria-hidden="true" />
          <span className="dock-tab-label">{t("dock.tab.voice")}</span>
          {isRecording ? <span className="dock-live-dot" data-testid="dock-voice-live-dot" aria-hidden="true" /> : null}
          {counts.recording > 0 ? <span className="dock-tab-count" data-testid="dock-tab-voice-count">{counts.recording}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          id="dock-tab-screenshot"
          aria-selected={shownTab === "screenshot"}
          aria-controls="dock-tabpanel-screenshot"
          className={`dock-tab ${shownTab === "screenshot" ? "is-active" : ""}`}
          data-testid="dock-tab-screenshot"
          onClick={() => onSelectTab("screenshot")}
        >
          <Camera size={13} aria-hidden="true" />
          <span className="dock-tab-label">{t("dock.tab.screenshot")}</span>
          {counts.screenshot > 0 ? <span className="dock-tab-count" data-testid="dock-tab-screenshot-count">{counts.screenshot}</span> : null}
        </button>
      </div>

      <div
        id={`dock-tabpanel-${shownTab}`}
        role="tabpanel"
        aria-labelledby={`dock-tab-${shownTab}`}
        className="dock-tabpanel"
        data-testid={`dock-tabpanel-${shownTab}`}
      >
        {shownTab === "chat" && !dockScope.chatHidden ? props.chatPane : null}
        {shownTab === "note" ? (
          <DockNotesTab
            dockScope={dockScope}
            quickCapture={props.quickCapture}
            citedKeys={citedKeys}
            onCiteToChat={props.onCiteToChat}
            recordsVersion={props.recordsVersion}
            expandedDraft={props.expandedNoteDraft}
            onConsumeExpandedDraft={props.onConsumeExpandedNoteDraft}
          />
        ) : null}
        {shownTab === "voice" ? (
          <DockVoiceTab
            dockScope={dockScope}
            quickCapture={props.quickCapture}
            citedKeys={citedKeys}
            onCiteToChat={props.onCiteToChat}
            recordsVersion={props.recordsVersion}
          />
        ) : null}
        {shownTab === "screenshot" ? (
          <DockScreenshotsTab
            dockScope={dockScope}
            quickCapture={props.quickCapture}
            citedKeys={citedKeys}
            onCiteToChat={props.onCiteToChat}
            recordsVersion={props.recordsVersion}
          />
        ) : null}
      </div>
    </div>
  );
}
