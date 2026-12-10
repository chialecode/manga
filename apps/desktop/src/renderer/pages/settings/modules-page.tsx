import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle, BookOpen, Bot, Blocks, Download, FilePenLine, FileText, Film, FolderKanban,
  Globe, HardDrive, Layers, LayoutDashboard, MessageSquareText, Mic, Network, Puzzle, Scissors, Search, Sparkles,
} from "lucide-react";
import type { MessageKey, Translator } from "@manga/i18n";
import { useAsyncGuard } from "../../hooks/use-async-guard.ts";
import { asArray, attempt } from "../../lib/api.ts";
import { SettingsEmpty, SettingsPage, SettingsSection } from "./rows.tsx";
import "../../styles-settings-data.css";

type T = Translator["t"];
type ModuleRow = { featureId: string; moduleId: string; displayName: string; wanted: boolean; state: string; core: boolean; needs?: string[]; requiredBy?: string[] };
type ModuleFilter = "all" | "on" | "off";
type DomainId = "media" | "organize" | "creative" | "intelligence" | "other";

const MODULE_STATES = new Set(["starting", "degraded", "failed", "stopping", "disabled", "stopped"]);
const KNOWN_DESCS = new Set([
  "comic", "video", "danmaku", "metadata", "voice", "notes", "inventory", "semantic",
  "projects", "whiteboard", "mindmap", "copywriting", "roughcut", "research", "embeds",
  "agent", "plugins", "acquisition",
]);

const DOMAINS: ReadonlyArray<{ id: Exclude<DomainId, "other">; features: readonly string[] }> = [
  { id: "media", features: ["comic", "video", "danmaku", "metadata", "voice"] },
  { id: "organize", features: ["notes", "inventory", "semantic"] },
  { id: "creative", features: ["projects", "whiteboard", "mindmap", "copywriting", "roughcut", "research", "embeds"] },
  { id: "intelligence", features: ["agent", "plugins", "acquisition"] },
];

const FEATURE_TO_DOMAIN = new Map<string, Exclude<DomainId, "other">>(
  DOMAINS.flatMap((domain) => domain.features.map((featureId) => [featureId, domain.id] as const)),
);

function moduleName(t: T, featureId: string, fallback?: string): string {
  const key = `msettings.module.${featureId}` as MessageKey;
  const label = t(key);
  return label === key ? (fallback ?? featureId) : label;
}

function moduleDesc(t: T, featureId: string): string {
  return KNOWN_DESCS.has(featureId) ? t(`modules.desc.${featureId}` as MessageKey) : t("modules.desc.other");
}

function moduleStateLabel(t: T, row: ModuleRow, switching: boolean): string {
  if (switching) return t("msettings.moduleSwitching");
  if (!row.wanted) return t("msettings.moduleOff");
  if (row.state === "active") return t("msettings.moduleOn");
  return MODULE_STATES.has(row.state) ? t(`msettings.moduleState.${row.state}` as MessageKey) : t("msettings.moduleState.unknown");
}

function moduleStateChipClass(row: ModuleRow, switching: boolean): string {
  if (switching || row.state === "starting" || row.state === "stopping") return "chip chip-accent";
  if (!row.wanted) return "chip chip-neutral";
  if (row.state === "active") return "chip chip-success";
  if (row.state === "degraded") return "chip chip-warn";
  if (row.state === "failed") return "chip chip-danger";
  return "chip chip-neutral";
}

function moduleIcon(featureId: string) {
  switch (featureId) {
    case "comic": return <BookOpen size={15} aria-hidden="true" />;
    case "video": return <Film size={15} aria-hidden="true" />;
    case "danmaku": return <MessageSquareText size={15} aria-hidden="true" />;
    case "metadata": return <Globe size={15} aria-hidden="true" />;
    case "voice": return <Mic size={15} aria-hidden="true" />;
    case "notes": return <FileText size={15} aria-hidden="true" />;
    case "inventory": return <HardDrive size={15} aria-hidden="true" />;
    case "semantic": return <Sparkles size={15} aria-hidden="true" />;
    case "projects": return <FolderKanban size={15} aria-hidden="true" />;
    case "whiteboard": return <LayoutDashboard size={15} aria-hidden="true" />;
    case "mindmap": return <Network size={15} aria-hidden="true" />;
    case "copywriting": return <FilePenLine size={15} aria-hidden="true" />;
    case "roughcut": return <Scissors size={15} aria-hidden="true" />;
    case "research": return <Search size={15} aria-hidden="true" />;
    case "embeds": return <Layers size={15} aria-hidden="true" />;
    case "agent": return <Bot size={15} aria-hidden="true" />;
    case "plugins": return <Puzzle size={15} aria-hidden="true" />;
    case "acquisition": return <Download size={15} aria-hidden="true" />;
    default: return <Blocks size={15} aria-hidden="true" />;
  }
}

/**
 * Optional feature modules grouped into 4 domains with dependency visibility, 1-line Chinese descriptions,
 * right-aligned pill switches, and clear Chinese error guidance when disabling a module others depend on.
 */
export function ModulesPage(props: { t: T; onChanged: () => Promise<void> | void }) {
  const { t } = props;
  const [rows, setRows] = useState<ModuleRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string>();
  const [filter, setFilter] = useState<ModuleFilter>("all");
  const [query, setQuery] = useState("");
  const guard = useAsyncGuard();

  const load = useCallback(async () => {
    const token = guard.next();
    const result = await attempt<{ modules: ModuleRow[] }>("settings.getModules");
    if (!guard.isCurrent(token)) return;
    if (result.ok) setRows(asArray<ModuleRow>(result.value.modules));
    else setProblem(t("msettings.moduleFailed", { message: result.error.message }));
  }, [guard, t]);
  useEffect(() => { void load(); }, [load]);

  const optional = useMemo(() => (rows ?? []).filter((row) => !row.core), [rows]);
  const byFeature = useMemo(() => new Map(optional.map((row) => [row.featureId, row])), [optional]);

  const counts = useMemo(() => {
    let on = 0;
    for (const row of optional) if (row.wanted) on += 1;
    return { all: optional.length, on, off: optional.length - on };
  }, [optional]);

  async function toggle(row: ModuleRow) {
    if (busy !== null) return;
    setBusy(row.featureId);
    setProblem(undefined);
    const enabling = !row.wanted;
    const result = await attempt<{ modules: ModuleRow[] }>("settings.setModule", { featureId: row.featureId, enabled: enabling });
    if (!guard.isAlive()) return;
    if (result.ok) {
      setRows(asArray<ModuleRow>(result.value.modules));
    } else {
      const dependents = !enabling
        ? (row.requiredBy ?? []).filter((id) => byFeature.get(id)?.wanted !== false)
        : [];
      if (!enabling && dependents.length > 0) {
        const names = dependents.map((id) => moduleName(t, id, byFeature.get(id)?.displayName)).join("、");
        setProblem(t("modules.error.depDisable", {
          name: moduleName(t, row.featureId, row.displayName),
          dependents: names,
          detail: result.error.message,
        }));
      } else {
        setProblem(t("msettings.moduleFailed", { message: result.error.message }));
      }
      await load();
    }
    if (!guard.isAlive()) return;
    setBusy(null);
    await props.onChanged();
  }

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matching = optional.filter((row) => {
      if (filter === "on" && !row.wanted) return false;
      if (filter === "off" && row.wanted) return false;
      if (!q) return true;
      const name = moduleName(t, row.featureId, row.displayName).toLowerCase();
      const desc = moduleDesc(t, row.featureId).toLowerCase();
      return name.includes(q) || desc.includes(q) || row.featureId.toLowerCase().includes(q);
    });

    const buckets = new Map<DomainId, ModuleRow[]>();
    for (const row of matching) {
      const domain: DomainId = FEATURE_TO_DOMAIN.get(row.featureId) ?? "other";
      const list = buckets.get(domain) ?? [];
      list.push(row);
      buckets.set(domain, list);
    }

    const order: DomainId[] = ["media", "organize", "creative", "intelligence", "other"];
    return order
      .map((id) => {
        const list = buckets.get(id) ?? [];
        const featureOrder = DOMAINS.find((d) => d.id === id)?.features;
        if (featureOrder) {
          list.sort((a, b) => featureOrder.indexOf(a.featureId) - featureOrder.indexOf(b.featureId));
        }
        return { id, rows: list };
      })
      .filter((group) => group.rows.length > 0);
  }, [optional, filter, query, t]);

  return (
    <SettingsPage id="modules" title={t("settings.page.modules")} hint={t("msettings.modulesHint")}>
      <div className="sd-modules-wrap" data-testid="msettings-modules">
        <div className="settings-toolbar">
          <div className="sd-inv-search-wrap">
            <Search size={14} className="sd-inv-search-icon" aria-hidden="true" />
            <input
              type="search"
              data-testid="modules-search"
              aria-label={t("modules.searchPlaceholder")}
              placeholder={t("modules.searchPlaceholder")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="settings-toolbar-pills" role="group" aria-label={t("settings.page.modules")}>
            {(["all", "on", "off"] as const).map((id) => (
              <button
                key={id}
                type="button"
                className="settings-pill"
                data-testid={`modules-filter-${id}`}
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
              >
                <span>{t(`modules.filter.${id}`)}</span>
                <span className="sd-inv-pill-count">{counts[id]}</span>
              </button>
            ))}
          </div>
        </div>

        {problem ? (
          <div className="settings-callout settings-callout-danger" role="alert" data-testid="msettings-module-error">
            <AlertCircle size={15} className="sd-inline-icon" aria-hidden="true" />
            <span>{problem}</span>
          </div>
        ) : null}

        {rows === null && !problem ? (
          <SettingsEmpty text={t("msettings.loading")} />
        ) : grouped.length === 0 ? (
          <p className="sd-modules-empty" role="status">{t("modules.empty")}</p>
        ) : grouped.map((group) => (
          <SettingsSection key={group.id} title={t(`modules.group.${group.id}`)} testId={`modules-group-${group.id}`}>
            {group.rows.map((row) => {
              const name = moduleName(t, row.featureId, row.displayName);
              const switchId = `module-switch-${row.featureId}`;
              const needs = (row.needs ?? []).map((id) => moduleName(t, id, byFeature.get(id)?.displayName));
              const requiredBy = (row.requiredBy ?? []).map((id) => moduleName(t, id, byFeature.get(id)?.displayName));
              return (
                <div key={row.featureId} className="sd-module-row" data-enabled={row.wanted ? "true" : "false"}>
                  <div className="sd-module-main">
                    <span className="sd-module-icon">{moduleIcon(row.featureId)}</span>
                    <div className="sd-module-info">
                      <div className="sd-module-head">
                        <label htmlFor={switchId} className="sd-module-name">{name}</label>
                        {needs.length > 0 ? (
                          <span className="chip chip-neutral" data-testid={`module-needs-${row.featureId}`}>
                            {t("modules.dep.needs", { names: needs.join("、") })}
                          </span>
                        ) : null}
                        {requiredBy.length === 1 ? (
                          <span className="chip chip-neutral" data-testid={`module-required-by-${row.featureId}`}>
                            {t("modules.dep.requiredByOne", { name: requiredBy[0]! })}
                          </span>
                        ) : requiredBy.length > 1 ? (
                          <span className="chip chip-neutral" title={requiredBy.join("、")} data-testid={`module-required-by-${row.featureId}`}>
                            {t("modules.dep.requiredByMany", { name: requiredBy[0]!, count: requiredBy.length })}
                          </span>
                        ) : null}
                      </div>
                      <span className="sd-module-desc">{moduleDesc(t, row.featureId)}</span>
                    </div>
                  </div>
                  <div className="sd-module-control">
                    <span className={moduleStateChipClass(row, busy === row.featureId)} data-testid={`module-state-${row.featureId}`}>
                      {moduleStateLabel(t, row, busy === row.featureId)}
                    </span>
                    <input
                      id={switchId}
                      type="checkbox"
                      role="switch"
                      data-testid={`module-${row.featureId}`}
                      checked={row.wanted}
                      disabled={busy !== null}
                      aria-busy={busy === row.featureId}
                      onChange={() => void toggle(row)}
                    />
                  </div>
                </div>
              );
            })}
          </SettingsSection>
        ))}
      </div>
    </SettingsPage>
  );
}
