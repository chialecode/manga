import { Filter } from "lucide-react";
import type { AcquisitionResolution, AcquisitionSubtitleTag, LocalFacetState } from "@manga/contracts";
import type { MessageKey, Translator } from "@manga/i18n";

const SUBTITLE_OPTIONS: readonly AcquisitionSubtitleTag[] = ["chs", "cht", "bilingual", "softsub", "hardsub", "raw"];
const RESOLUTION_OPTIONS: readonly AcquisitionResolution[] = ["2160P", "1080P", "720P"];
const CONTAINER_OPTIONS = ["MKV", "MP4"] as const;

export function FacetFields({ t, localFacets, setLocalFacets, fansubChoices }: {
  t: Translator["t"];
  localFacets: LocalFacetState;
  setLocalFacets: (update: (state: LocalFacetState) => LocalFacetState) => void;
  fansubChoices?: string[];
}) {
  return (
    <div className="ds-filter-row">
      <span className="ds-facets-label"><Filter size={13} aria-hidden="true" /> {t("downloads.search.facetsTitle")}</span>
      {fansubChoices ? <select
        aria-label={t("downloads.search.facetFansub")}
        data-testid="download-search-facet-fansub"
        value={localFacets.fansub}
        onChange={(event) => setLocalFacets((cur) => ({ ...cur, fansub: event.target.value }))}
      >
        <option value="">{t("downloads.search.facetFansub")}</option>
        {fansubChoices.map((name) => <option key={name} value={name}>{name}</option>)}
      </select> : <input aria-label={t("downloads.search.facetFansub")} placeholder={t("downloads.search.facetFansub")}
        value={localFacets.fansub} onChange={event => setLocalFacets(cur => ({ ...cur, fansub: event.target.value }))} />}
      <select
        aria-label={t("downloads.search.facetResolution")}
        data-testid="download-search-facet-resolution"
        value={localFacets.resolution}
        onChange={(event) => setLocalFacets((cur) => ({ ...cur, resolution: event.target.value as LocalFacetState["resolution"] }))}
      >
        <option value="">{t("downloads.search.facetResolution")}</option>
        {RESOLUTION_OPTIONS.map((resOpt) => <option key={resOpt} value={resOpt}>{resOpt}</option>)}
      </select>
      <select
        aria-label={t("downloads.search.facetSubtitle")}
        data-testid="download-search-facet-subtitle"
        value={localFacets.subtitle}
        onChange={(event) => setLocalFacets((cur) => ({ ...cur, subtitle: event.target.value as LocalFacetState["subtitle"] }))}
      >
        <option value="">{t("downloads.search.facetSubtitle")}</option>
        {SUBTITLE_OPTIONS.map((sub) => (
          <option key={sub} value={sub}>{t(`downloads.search.sub.${sub}` as MessageKey)}</option>
        ))}
      </select>
      <select
        aria-label={t("downloads.search.facetContainer")}
        data-testid="download-search-facet-container"
        value={localFacets.container}
        onChange={(event) => setLocalFacets((cur) => ({ ...cur, container: event.target.value as LocalFacetState["container"] }))}
      >
        <option value="">{t("downloads.search.facetContainer")}</option>
        {CONTAINER_OPTIONS.map((container) => <option key={container} value={container}>{container}</option>)}
      </select>
      <select
        aria-label={t("downloads.search.facetRelease")}
        data-testid="download-search-facet-release"
        value={localFacets.release}
        onChange={(event) => setLocalFacets((cur) => ({ ...cur, release: event.target.value as LocalFacetState["release"] }))}
      >
        <option value="">{t("downloads.search.facetRelease")}</option>
        <option value="batch">{t("downloads.search.releaseBatch")}</option>
        <option value="single">{t("downloads.search.releaseSingle")}</option>
      </select>
      <button
        type="button"
        className={`ds-chip-btn${localFacets.onlySeeded ? " is-active" : ""}`}
        data-testid="download-search-facet-seeded"
        aria-pressed={localFacets.onlySeeded}
        onClick={() => setLocalFacets((cur) => ({ ...cur, onlySeeded: !cur.onlySeeded }))}
      >
        {t("downloads.search.onlySeeded")}
      </button>
    </div>
  );
}
