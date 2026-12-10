import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { Translator } from "@manga/i18n";
import type { HostState } from "../../lib/api.ts";
import { SettingsRow } from "./rows.tsx";
import "../../styles-settings-data.css";

type T = Translator["t"];

/** The three places data lives (A-118, 计划 4.9): what the application keeps for itself, what the person makes, and downloads. */
export const LOCATION_GROUPS = [
  { id: "app", partitions: ["data", "backups", "logs", "cache", "runtime"] },
  { id: "files", partitions: ["works", "projects", "attachments", "resources", "exports"] },
  { id: "downloads", partitions: ["downloads"] },
] as const;

export function CopyPathButton(props: { t: T; value: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);

  const copy = () => {
    try {
      void navigator.clipboard?.writeText(props.value);
    } catch {
      /* clipboard unavailable */
    }
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <button
      type="button"
      className="sd-copy-btn"
      data-copied={copied ? "true" : undefined}
      data-testid={props.testId}
      aria-label={copied ? props.t("general.copiedPath") : props.t("general.copyPath")}
      title={copied ? props.t("general.copiedPath") : props.t("general.copyPath")}
      onClick={copy}
    >
      {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
    </button>
  );
}

/**
 * Every partition's actual folder, grouped. A partition that stayed where an older version kept it (or that the person moved) says so: it is named
 * by the pointer, not under the group's own root.
 */
export function LocationGroups(props: { t: T; layout: HostState["layout"] }) {
  const { t, layout } = props;
  const overrides = layout.overrides ?? {};
  return (
    <>
      {LOCATION_GROUPS.map((group) => (
        <div key={group.id} className="settings-location-group sd-loc-group" role="group" aria-labelledby={`location-group-${group.id}`} data-testid={`location-group-${group.id}`}>
          <h4 id={`location-group-${group.id}`} className="sd-loc-group-head">{t(`general.group.${group.id}`)}</h4>
          {group.partitions.map((name) => {
            const folder = layout.partitions[name];
            const overridden = Boolean(overrides[name]);
            return (
              <SettingsRow key={name} label={t(`general.partition.${name}`)} hint={overridden ? t("general.partitionElsewhere") : undefined}>
                <span className="sd-path-wrap">
                  {overridden ? <span className="chip chip-warn">{t("general.overrideBadge")}</span> : null}
                  <span className="settings-path sd-path-code" title={folder} data-testid={`location-path-${name}`} data-override={overridden ? "true" : undefined}>{folder}</span>
                  <CopyPathButton t={t} value={folder} testId={`location-copy-${name}`} />
                </span>
              </SettingsRow>
            );
          })}
        </div>
      ))}
    </>
  );
}
