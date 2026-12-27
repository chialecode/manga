import { useEffect, useState } from "react";
import { attempt } from "./api.ts";

export type MetadataSource = { id: string; namespace: string; displayName: string; kind: string; enabled: boolean };

/** Only providers currently authorised for new lookups appear in interactive controls. */
export function useMetadataSources(enabled: boolean) {
  const [sources, setSources] = useState<MetadataSource[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let generation = 0;
    async function refresh() {
      const mine = ++generation;
      const response = await attempt<{ providers: MetadataSource[] }>("metadata.providers");
      if (generation !== mine) return;
      setSources(response.ok ? response.value.providers.filter(row => row.enabled && row.kind === "online") : []);
    }
    void refresh();
    const off = window.manga.onNotice?.(notice => {
      if (notice.topic === "plugin.changed" || (notice.topic === "settings.changed" && notice.payload.featureId === "plugins") || notice.topic === "metadata.sourcesChanged") void refresh();
    });
    return () => { generation++; off?.(); };
  }, [enabled]);
  return enabled ? sources : [];
}
