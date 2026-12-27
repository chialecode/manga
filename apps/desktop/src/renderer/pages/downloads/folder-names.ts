/** Keep season and release tags while removing just the episode marker. */
export function folderNames(title: string, workTitle?: string) {
  const release = title.trim()
    .replace(/\.(?:mkv|mp4|webm|avi|ts|ass|srt)$/i, "")
    .replace(/^(?:\[[^\]]+\])(?=\[[^\]]+\]\[)/, "")
    .replace(/(S\d{1,2})E\d{1,4}\b/i, "$1")
    .replace(/(?:\s+-\s*|\bEP?\.?\s*)\d{1,4}(?:\.\d+)?(?:v\d+)?(?=\s|\[|$)|[\[【](?:EP?)?\d{1,3}(?:v\d+)?[\]】]|第\s*\d+\s*[集话話]/gi, "")
    .replace(/\s+/g, " ").trim();
  const clean = (value: string) => value.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").trim().slice(0, 180).replace(/[. ]+$/, "");
  const plain = release.replace(/\[[^\]]+\]|【[^】]+】/g, " ").trim() || release.match(/^\[([^\]]+)\]/)?.[1] || "";
  return [...new Set([workTitle, plain, release].map(name => clean(name ?? "")).filter(Boolean))];
}
