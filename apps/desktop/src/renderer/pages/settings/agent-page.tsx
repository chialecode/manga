import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, BookOpen, ChevronDown, Database, FileText, Layers, ShieldAlert, Sparkles } from "lucide-react";
import {
  AGENT_TOOL_GROUPS,
  DEFAULT_AGENT_LIMITS,
  DEFAULT_AGENT_MEDIA_SETTINGS,
  DEFAULT_AGENT_TRACE_SETTINGS,
  type AgentLimits,
  type AgentMediaSettings,
  type AgentToolCatalogItem,
  type AgentToolGroup,
  type AgentTraceSettings,
} from "@manga/contracts/models";
import type { MessageKey, Translator } from "@manga/i18n";
import "../../styles-settings-agent.css";
import { useAsyncGuard } from "../../hooks/use-async-guard.ts";
import { attempt } from "../../lib/api.ts";
import { isImeEvent } from "../../lib/ime.ts";
import type { SettingsPageId } from "../../lib/shell-model.ts";
import { sizeLabel } from "../../lib/trace-model.ts";
import { SettingsPage, SettingsRow, SettingsSection } from "./rows.tsx";

type T = Translator["t"];
type Loaded = {
  limits: AgentLimits;
  trace: AgentTraceSettings;
  media: AgentMediaSettings;
  disabledTools?: string[];
  tools?: AgentToolCatalogItem[];
};
type AgentPatch = {
  limits?: Partial<AgentLimits>;
  trace?: Partial<AgentTraceSettings>;
  media?: Partial<AgentMediaSettings>;
  disabledTools?: string[];
};
type ToolFilter = "all" | "disabled" | "optIn" | "approval";

const toolI18nKey = (id: string) => id.replace(/\./g, "_");

function GroupIcon(props: { group: AgentToolGroup }) {
  switch (props.group) {
    case "reading": return <BookOpen size={14} aria-hidden="true" />;
    case "notes": return <FileText size={14} aria-hidden="true" />;
    case "creative": return <Layers size={14} aria-hidden="true" />;
    case "proposals": return <ShieldAlert size={14} aria-hidden="true" />;
    case "optIn": return <Sparkles size={14} aria-hidden="true" />;
  }
}

/** A whole number the person types; it is kept when the field is left, and a value outside the range is put back with the reason. */
function AgentNumberField(props: { id: string; label: string; unit: string; value: number; min: number; max: number; disabled?: boolean; onSave: (value: number) => Promise<string | null> }) {
  const [draft, setDraft] = useState(String(props.value));
  const [problem, setProblem] = useState("");
  const composingRef = useRef(false);
  const focusedRef = useRef(false);
  useEffect(() => { if (!focusedRef.current) setDraft(String(props.value)); }, [props.value]);
  const commit = async () => {
    const trimmed = draft.trim();
    const next = Number(trimmed);
    if (!trimmed || !Number.isInteger(next) || next < props.min || next > props.max) { setProblem(`${props.min} – ${props.max}`); setDraft(String(props.value)); return; }
    setProblem("");
    if (next !== props.value) {
      const refused = await props.onSave(next);
      if (refused) { setProblem(refused); setDraft(String(props.value)); }
    }
  };
  return (
    <span className="settings-number">
      <span className="settings-unit-input">
        <input
          id={props.id}
          type="number"
          inputMode="numeric"
          data-testid={props.id}
          aria-label={props.label}
          min={props.min}
          max={props.max}
          disabled={props.disabled}
          value={draft}
          aria-invalid={problem ? true : undefined}
          onFocus={() => { focusedRef.current = true; }}
          onChange={(event) => setDraft(event.target.value)}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={() => { composingRef.current = false; }}
          onBlur={() => { focusedRef.current = false; void commit(); }}
          onKeyDown={(event) => {
            if (isImeEvent(event, composingRef.current)) return;
            if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
            else if (event.key === "Escape") { event.preventDefault(); setProblem(""); setDraft(String(props.value)); event.currentTarget.blur(); }
          }}
        />
        <span className="settings-unit-suffix">{props.unit}</span>
      </span>
      {problem ? <span className="review-error" role="alert" data-testid={`${props.id}-error`}>{problem}</span> : null}
    </span>
  );
}

/**
 * The agent: compact limits, media retention & trace settings at the top, followed by the searchable, collapsible tool catalog.
 * Tool switches apply monotonically (narrowing only) to subsequent model requests and host command authorization.
 */
export function AgentPage(props: { t: T; onGoto?: (page: SettingsPageId) => void; onError: (message: string) => void; onNotice: (message: string) => void; children?: ReactNode }) {
  const { t } = props;
  const [settings, setSettings] = useState<Loaded>({
    limits: DEFAULT_AGENT_LIMITS,
    trace: DEFAULT_AGENT_TRACE_SETTINGS,
    media: DEFAULT_AGENT_MEDIA_SETTINGS,
    disabledTools: [],
    tools: [],
  });
  const [loaded, setLoaded] = useState(false);
  const [savingTools, setSavingTools] = useState(false);
  const [stats, setStats] = useState<{ count: number; bytes: number } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [toolQuery, setToolQuery] = useState("");
  const [toolFilter, setToolFilter] = useState<ToolFilter>("all");
  // All tool groups default to expanded so all rows are immediately mounted and accessible.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<AgentToolGroup>>(() => new Set());
  const guard = useAsyncGuard();
  const statsGuard = useAsyncGuard();
  const callbacksRef = useRef({ onError: props.onError, onNotice: props.onNotice });
  callbacksRef.current = { onError: props.onError, onNotice: props.onNotice };

  const applyLoaded = useCallback((value: Loaded) => {
    setSettings({
      ...value,
      media: value.media ?? DEFAULT_AGENT_MEDIA_SETTINGS,
      disabledTools: Array.isArray(value.disabledTools) ? value.disabledTools : [],
      tools: Array.isArray(value.tools) ? value.tools : [],
    });
  }, []);

  const loadSettings = useCallback(async () => {
    const token = guard.next();
    const result = await attempt<Loaded>("settings.getAgent");
    if (!guard.isCurrent(token)) return;
    if (result.ok) applyLoaded(result.value);
    else callbacksRef.current.onError(result.error.message);
    setLoaded(true);
  }, [applyLoaded, guard]);

  const loadStats = useCallback(async () => {
    const token = statsGuard.next();
    const result = await attempt<{ count: number; bytes: number }>("agent.trace.stats");
    if (!statsGuard.isCurrent(token)) return;
    if (result.ok) setStats(result.value);
  }, [statsGuard]);

  useEffect(() => {
    void loadSettings();
    void loadStats();
    const off = window.manga?.onNotice?.((notice) => {
      if (notice.topic === "settings.changed" && notice.payload.featureId !== undefined) {
        void loadSettings();
      }
    });
    return () => { off?.(); };
  }, [loadSettings, loadStats]);

  const save = useCallback(async (patch: AgentPatch, notice?: string): Promise<string | null> => {
    const result = await attempt<Loaded>("settings.setAgent", patch);
    if (!guard.isAlive()) return null;
    if (!result.ok) return result.error.message;
    applyLoaded(result.value);
    callbacksRef.current.onNotice(notice ?? t("agent.saved"));
    // A shorter time or a smaller size cleans what is kept at once.
    if (patch.trace) void loadStats();
    return null;
  }, [applyLoaded, guard, t, loadStats]);

  const tools = settings.tools ?? [];
  const disabledTools = useMemo(() => new Set(settings.disabledTools ?? []), [settings.disabledTools]);
  const enabledCount = useMemo(() => tools.filter((tool) => tool.enabled).length, [tools]);
  const disabledCount = tools.length - enabledCount;
  const queryNorm = toolQuery.trim().toLowerCase();
  const isFiltering = Boolean(queryNorm) || toolFilter !== "all";

  const groupedTools = useMemo(() => {
    const byGroup = new Map<AgentToolGroup, { all: AgentToolCatalogItem[]; shown: AgentToolCatalogItem[] }>();
    for (const group of AGENT_TOOL_GROUPS) byGroup.set(group, { all: [], shown: [] });
    for (const tool of tools) {
      const bucket = byGroup.get(tool.group);
      if (!bucket) continue;
      bucket.all.push(tool);
      if (toolFilter === "disabled" && tool.enabled) continue;
      if (toolFilter === "optIn" && tool.scope !== "opt_in") continue;
      if (toolFilter === "approval" && !tool.requiresApproval) continue;
      if (queryNorm) {
        const key = toolI18nKey(tool.id);
        const name = t(`agent.tool.${key}.name` as MessageKey).toLowerCase();
        const desc = t(`agent.tool.${key}.desc` as MessageKey).toLowerCase();
        if (!tool.id.toLowerCase().includes(queryNorm) && !name.includes(queryNorm) && !desc.includes(queryNorm)) continue;
      }
      bucket.shown.push(tool);
    }
    return AGENT_TOOL_GROUPS
      .map((group) => ({ group, ...byGroup.get(group)! }))
      .filter((entry) => entry.shown.length > 0);
  }, [tools, toolFilter, queryNorm, t]);

  const allGroups = useMemo(() => AGENT_TOOL_GROUPS.filter((group) => tools.some((tool) => tool.group === group)), [tools]);
  const allCollapsed = allGroups.length > 0 && allGroups.every((group) => collapsedGroups.has(group));

  const toggleGroup = (group: AgentToolGroup) => {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  };
  const toggleCollapseAll = () => {
    setCollapsedGroups(allCollapsed ? new Set() : new Set(allGroups));
  };

  const toggleTool = useCallback(async (toolId: string, enable: boolean) => {
    if (savingTools) return;
    setSavingTools(true);
    const next = new Set(settings.disabledTools ?? []);
    if (enable) next.delete(toolId);
    else next.add(toolId);
    const refused = await save({ disabledTools: [...next] });
    if (!guard.isAlive()) return;
    setSavingTools(false);
    if (refused) callbacksRef.current.onError(refused);
  }, [guard, save, savingTools, settings.disabledTools]);

  const resetTools = useCallback(async () => {
    if (savingTools) return;
    setSavingTools(true);
    const refused = await save({ disabledTools: [] }, t("agent.tools.resetDone"));
    if (!guard.isAlive()) return;
    setSavingTools(false);
    if (refused) callbacksRef.current.onError(refused);
  }, [guard, save, savingTools, t]);

  const clear = useCallback(async () => {
    if (clearing) return;
    setConfirming(false);
    setClearing(true);
    const result = await attempt<{ removed: number }>("agent.trace.clear");
    if (!guard.isAlive()) return;
    setClearing(false);
    if (!result.ok) { callbacksRef.current.onError(result.error.message); return; }
    callbacksRef.current.onNotice(t("agent.traceCleared", { count: result.value.removed }));
    void loadStats();
  }, [clearing, guard, t, loadStats]);

  return (
    <SettingsPage id="agent" title={t("agent.title")} hint={t("agent.lead")}>
      <SettingsSection title={t("agent.limits")} testId="agent-limits">
        <SettingsRow label={t("agent.steps")} hint={t("agent.stepsHint")} htmlFor="agent-steps">
          <AgentNumberField id="agent-steps" label={t("agent.steps")} unit={t("agent.unit.steps")} min={1} max={64} disabled={!loaded} value={settings.limits.maxSteps} onSave={(value) => save({ limits: { maxSteps: value } })} />
        </SettingsRow>
        <SettingsRow label={t("agent.minutes")} hint={t("agent.minutesHint")} htmlFor="agent-minutes">
          <AgentNumberField id="agent-minutes" label={t("agent.minutes")} unit={t("agent.unit.minutes")} min={1} max={30} disabled={!loaded} value={Math.round(settings.limits.maxDurationMs / 60_000)} onSave={(value) => save({ limits: { maxDurationMs: value * 60_000 } })} />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t("agent.media")} hint={t("agent.mediaLead")} testId="agent-media">
        <SettingsRow label={t("agent.mediaForever")} htmlFor="agent-media-forever">
          <input
            id="agent-media-forever"
            type="checkbox"
            role="switch"
            data-testid="agent-media-forever"
            disabled={!loaded}
            checked={settings.media.retentionDays === null}
            onChange={(event) => { void save({ media: { retentionDays: event.target.checked ? null : DEFAULT_AGENT_MEDIA_SETTINGS.retentionDays } }).then((refused) => { if (refused) callbacksRef.current.onError(refused); }); }}
          />
        </SettingsRow>
        {settings.media.retentionDays !== null ? (
          <SettingsRow label={t("agent.mediaDays")} hint={t("agent.mediaDaysHint")} htmlFor="agent-media-days">
            <AgentNumberField id="agent-media-days" label={t("agent.mediaDays")} unit={t("agent.unit.days")} min={1} max={365} disabled={!loaded} value={settings.media.retentionDays} onSave={(value) => save({ media: { retentionDays: value } })} />
          </SettingsRow>
        ) : null}
      </SettingsSection>

      <SettingsSection
        title={t("agent.trace")}
        hint={t("agent.traceLead")}
        testId="agent-trace"
        actions={props.onGoto ? (
          <button type="button" className="ghost-button btn-sm" data-testid="agent-goto-usage" onClick={() => props.onGoto!("usage")}>
            <span>{t("agent.gotoUsage")}</span>
            <ArrowRight size={13} aria-hidden="true" />
          </button>
        ) : undefined}
      >
        <SettingsRow label={t("agent.traceMode")} htmlFor="agent-trace-mode">
          <select id="agent-trace-mode" data-testid="agent-trace-mode" disabled={!loaded} value={settings.trace.mode} onChange={(event) => { void save({ trace: { mode: event.target.value as AgentTraceSettings["mode"] } }).then((refused) => { if (refused) callbacksRef.current.onError(refused); }); }}>
            <option value="full">{t("agent.traceMode.full")}</option>
            <option value="metadata">{t("agent.traceMode.metadata")}</option>
          </select>
        </SettingsRow>
        <SettingsRow label={t("agent.retention")} hint={t("agent.retentionHint")} htmlFor="agent-retention">
          <AgentNumberField id="agent-retention" label={t("agent.retention")} unit={t("agent.unit.days")} min={1} max={365} disabled={!loaded} value={settings.trace.retentionDays} onSave={(value) => save({ trace: { retentionDays: value } })} />
        </SettingsRow>
        <SettingsRow label={t("agent.maxMb")} htmlFor="agent-max-mb">
          <AgentNumberField id="agent-max-mb" label={t("agent.maxMb")} unit={t("agent.unit.mb")} min={10} max={5000} disabled={!loaded} value={settings.trace.maxMegabytes} onSave={(value) => save({ trace: { maxMegabytes: value } })} />
        </SettingsRow>
        <div className="agent-trace-stats-row" data-testid="agent-trace-stats">
          <div className="agent-trace-stats-top">
            <span className="agent-trace-usage-chip">
              <Database size={13} aria-hidden="true" />
              <span>{stats ? (stats.count ? t("agent.traceUsage", { count: stats.count, size: sizeLabel(stats.bytes) }) : t("agent.traceEmpty")) : t("trace.loading")}</span>
            </span>
            {!confirming ? (
              <button type="button" className="danger-outline-button btn-sm" disabled={!stats?.count || clearing} data-testid="agent-trace-clear" onClick={() => setConfirming(true)}>
                {t("agent.traceClear")}
              </button>
            ) : null}
          </div>
          {confirming ? (
            <div className="settings-inline-confirm" role="alertdialog" aria-label={t("agent.traceClearAsk")} data-testid="agent-trace-confirm">
              <span>{t("agent.traceClearAsk")}</span>
              <span className="settings-inline-confirm-actions">
                <button type="button" className="secondary-button btn-sm" disabled={clearing} onClick={() => setConfirming(false)}>{t("chat.cancel")}</button>
                <button type="button" className="danger-button btn-sm" data-testid="agent-trace-clear-confirm" disabled={clearing} onClick={() => void clear()}>{t("agent.traceClearConfirm")}</button>
              </span>
            </div>
          ) : null}
        </div>
      </SettingsSection>

      {tools.length > 0 ? (
        <SettingsSection
          title={t("agent.tools")}
          hint={t("agent.toolsLead")}
          testId="agent-tools"
          actions={(
            <>
              <span className="agent-tools-summary chip chip-neutral" data-testid="agent-tools-summary">
                {t("agent.tools.summary", { enabled: enabledCount, total: tools.length })}
              </span>
              <button type="button" className="ghost-button btn-sm" data-testid="agent-tools-collapse-all" onClick={toggleCollapseAll}>
                {allCollapsed ? t("agent.tools.expandAll") : t("agent.tools.collapseAll")}
              </button>
              {disabledTools.size > 0 ? (
                <button
                  type="button"
                  className="secondary-button btn-sm"
                  data-testid="agent-tools-reset"
                  disabled={!loaded || savingTools}
                  onClick={() => void resetTools()}
                >
                  {t("agent.tools.reset")}
                </button>
              ) : null}
            </>
          )}
        >
          <div className="settings-toolbar agent-tools-toolbar">
            <input
              type="search"
              className="settings-toolbar-search"
              aria-label={t("agent.tools.search")}
              placeholder={t("agent.tools.search")}
              data-testid="agent-tools-search"
              value={toolQuery}
              onChange={(event) => setToolQuery(event.target.value)}
            />
            <div className="settings-toolbar-pills" role="group" aria-label={t("agent.tools")}>
              <button type="button" className="settings-pill" data-testid="agent-tools-filter-all" aria-pressed={toolFilter === "all"} onClick={() => setToolFilter("all")}>
                {t("agent.tools.filter.all")}
              </button>
              <button type="button" className="settings-pill" data-testid="agent-tools-filter-disabled" aria-pressed={toolFilter === "disabled"} onClick={() => setToolFilter("disabled")}>
                {t("agent.tools.filter.disabled", { count: disabledCount })}
              </button>
              <button type="button" className="settings-pill" data-testid="agent-tools-filter-optIn" aria-pressed={toolFilter === "optIn"} onClick={() => setToolFilter("optIn")}>
                {t("agent.tools.filter.optIn")}
              </button>
              <button type="button" className="settings-pill" data-testid="agent-tools-filter-approval" aria-pressed={toolFilter === "approval"} onClick={() => setToolFilter("approval")}>
                {t("agent.tools.filter.approval")}
              </button>
            </div>
          </div>
          {groupedTools.length === 0 ? (
            <div className="agent-tools-empty detail-muted" data-testid="agent-tools-empty">
              <span>{t("agent.tools.emptyFilter")}</span>
              <button type="button" className="secondary-button btn-sm" onClick={() => { setToolQuery(""); setToolFilter("all"); }}>
                {t("agent.tools.clearFilter")}
              </button>
            </div>
          ) : (
            <div className="agent-tools-groups">
              {groupedTools.map(({ group, all, shown }) => {
                const groupEnabled = all.filter((item) => item.enabled).length;
                const expanded = isFiltering || !collapsedGroups.has(group);
                return (
                  <div key={group} className="agent-tool-group" data-testid={`agent-tools-group-${group}`}>
                    <button
                      type="button"
                      className="agent-tool-group-btn"
                      aria-expanded={expanded}
                      onClick={() => toggleGroup(group)}
                    >
                      <span className="agent-tool-group-left">
                        <ChevronDown size={14} className="agent-tool-group-chevron" aria-hidden="true" />
                        <GroupIcon group={group} />
                        <h4 className="agent-tool-group-title">{t(`agent.tools.group.${group}` as MessageKey)}</h4>
                      </span>
                      <span className="agent-tool-group-count chip chip-neutral" data-testid={`agent-tools-group-count-${group}`}>
                        {t("agent.tools.groupCount", { enabled: groupEnabled, total: all.length })}
                      </span>
                    </button>
                    {expanded ? (
                      <div className="agent-tool-list" role="list">
                        {shown.map((tool) => {
                          const key = toolI18nKey(tool.id);
                          const name = t(`agent.tool.${key}.name` as MessageKey);
                          const desc = t(`agent.tool.${key}.desc` as MessageKey);
                          return (
                            <div
                              key={tool.id}
                              role="listitem"
                              className={`agent-tool-row${!tool.enabled ? " is-disabled" : ""}${!tool.moduleEnabled ? " is-module-off" : ""}`}
                              data-testid={`agent-tool-row-${tool.id}`}
                            >
                              <div className="agent-tool-info">
                                <div className="agent-tool-head">
                                  <span className="agent-tool-name">{name}</span>
                                  {tool.scope === "project" ? (
                                    <span className="agent-tool-pill" data-testid={`agent-tool-badge-project-${tool.id}`}>{t("agent.tools.badge.project")}</span>
                                  ) : null}
                                  {tool.requiresApproval ? (
                                    <span className="agent-tool-pill agent-tool-pill-approval" data-testid={`agent-tool-badge-approval-${tool.id}`}>{t("agent.tools.badge.approval")}</span>
                                  ) : null}
                                  {tool.scope === "opt_in" ? (
                                    <span className="agent-tool-pill agent-tool-pill-optin" data-testid={`agent-tool-badge-optin-${tool.id}`}>{t("agent.tools.badge.optIn")}</span>
                                  ) : null}
                                  {!tool.moduleEnabled ? (
                                    <span className="agent-tool-pill agent-tool-pill-muted" data-testid={`agent-tool-badge-module-off-${tool.id}`}>{t("agent.tools.badge.moduleDisabled")}</span>
                                  ) : null}
                                </div>
                                <div className="agent-tool-sub">
                                  <span className="agent-tool-desc detail-muted">{desc}</span>
                                  <code className="agent-tool-id">{tool.id}</code>
                                </div>
                              </div>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={tool.enabled}
                                aria-label={t("agent.tools.switchLabel", { name, id: tool.id })}
                                className="agent-tool-switch"
                                data-testid={`agent-tool-toggle-${tool.id}`}
                                disabled={!loaded || savingTools}
                                onClick={() => void toggleTool(tool.id, !tool.enabled)}
                              >
                                <span className="agent-tool-switch-thumb" aria-hidden="true" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </SettingsSection>
      ) : null}
      {props.children}
    </SettingsPage>
  );
}
