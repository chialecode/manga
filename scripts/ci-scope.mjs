import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Conservative allowlist for PRs that can safely run the lightweight documentation-only
 * path inside `ci.yml`'s `repository-quality` job without installing `node_modules` or running
 * `tsc`/`knip`/`vitest`. Everything outside this set (including `LICENSE`, `THIRD-PARTY-NOTICES.txt`,
 * `.github/workflows/*`, `.github/actions-policy.json`, `package.json`, `pnpm-lock.yaml`, `scripts/`,
 * `packages/`, `apps/`, `plugins/`, `tests/`) falls through to the full check.
 */
export function isDocsOnlyPath(file) {
  const normalized = String(file ?? "").replaceAll("\\", "/").replace(/^\.\//, "").trim();
  if (!normalized || normalized.includes("..")) return false;
  return (
    normalized.startsWith("docs/")
    || /^[^/]+\.md$/i.test(normalized)
    || normalized.startsWith(".github/ISSUE_TEMPLATE/")
    || normalized === ".github/PULL_REQUEST_TEMPLATE.md"
  );
}

/**
 * Decide whether a CI run qualifies for the in-job docs-only fast path.
 * Always fails OPEN (`docsOnly: false`) on `workflow_dispatch`, git diff failure, or empty file lists.
 */
export function classifyCiScope({ eventName = "", files = null, diffOk = true } = {}) {
  const event = String(eventName ?? "").trim();
  if (event === "workflow_dispatch") {
    return { docsOnly: false, reason: "workflow_dispatch runs full repository quality check", files: [] };
  }
  if (!diffOk || !Array.isArray(files)) {
    return { docsOnly: false, reason: "failed open: changed file list unavailable", files: [] };
  }
  const normalized = [...new Set(files.map((item) => String(item ?? "").replaceAll("\\", "/").trim()).filter(Boolean))];
  if (normalized.length === 0) {
    return { docsOnly: false, reason: "failed open: no changed files detected", files: [] };
  }
  const nonDoc = normalized.find((file) => !isDocsOnlyPath(file));
  if (nonDoc) {
    return { docsOnly: false, reason: `non-documentation file changed: ${nonDoc}`, files: normalized };
  }
  return { docsOnly: true, reason: `all ${normalized.length} changed file(s) are documentation-only`, files: normalized };
}

export function collectPullRequestFiles({ cwd = defaultRoot, baseSha = "", headSha = "" } = {}) {
  const base = String(baseSha ?? "").trim();
  const head = String(headSha ?? "").trim();
  if (!/^[0-9a-f]{7,40}$/i.test(base) || !/^[0-9a-f]{7,40}$/i.test(head)) {
    return { ok: false, files: [] };
  }
  const res = spawnSync("git", ["diff", "--name-only", `${base}...${head}`], { cwd, encoding: "utf8", windowsHide: true });
  if (res.status !== 0) return { ok: false, files: [] };
  const files = (res.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return { ok: true, files };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const eventName = process.env.GITHUB_EVENT_NAME ?? "";
  let decision;
  if (eventName === "workflow_dispatch") {
    decision = classifyCiScope({ eventName });
  } else {
    const diff = collectPullRequestFiles({
      cwd: defaultRoot,
      baseSha: process.env.BASE_SHA ?? "",
      headSha: process.env.HEAD_SHA ?? "",
    });
    decision = classifyCiScope({ eventName, files: diff.files, diffOk: diff.ok });
  }

  if (process.env.GITHUB_OUTPUT) {
    const safeReason = decision.reason.replace(/[\r\n]+/g, " ");
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `docs_only=${decision.docsOnly ? "true" : "false"}\nscope_reason=${safeReason}\n`,
      "utf8",
    );
  }
  console.log(JSON.stringify({ check: "ci-scope", docsOnly: decision.docsOnly, reason: decision.reason, count: decision.files.length }));
}
