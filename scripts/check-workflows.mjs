import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function stripYamlComments(text) {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
}

function extractOnBlock(yamlText) {
  const lines = yamlText.replace(/\r\n/g, "\n").split("\n");
  const onIdx = lines.findIndex((line) => /^on:\s*$/.test(line));
  if (onIdx < 0) return "";
  const out = [];
  for (let i = onIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\S/.test(line) && !line.startsWith("#")) break;
    out.push(line);
  }
  return out.join("\n");
}

function hasIndentedBlockAfter(text, keyName) {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => line.trim() === `${keyName}:`);
  if (at < 0) return false;
  const indent = lines[at].length - lines[at].trimStart().length;
  for (const line of lines.slice(at + 1)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    return line.length - line.trimStart().length > indent;
  }
  return false;
}

function matchActionPattern(actionRef, pattern) {
  const [refRepo] = actionRef.split("@");
  const [patRepo, patVer] = pattern.split("@");
  if (!refRepo || !patRepo || refRepo !== patRepo) return false;
  return patVer === "*" || actionRef === pattern;
}

function extractJobsBlocks(yamlText) {
  const lines = yamlText.replace(/\r\n/g, "\n").split("\n");
  const jobsIdx = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsIdx < 0) return {};

  const jobs = {};
  let currentJob = null;
  let currentLines = [];

  for (let i = jobsIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\S/.test(line) && !line.startsWith("#")) {
      break;
    }
    const jobMatch = /^  ([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (jobMatch) {
      if (currentJob) {
        jobs[currentJob] = currentLines.join("\n");
      }
      currentJob = jobMatch[1];
      currentLines = [line];
    } else if (currentJob) {
      currentLines.push(line);
    }
  }
  if (currentJob) {
    jobs[currentJob] = currentLines.join("\n");
  }
  return jobs;
}

function extractStepsFromJobBlock(jobBlock) {
  const lines = jobBlock.replace(/\r\n/g, "\n").split("\n");
  const stepsIdx = lines.findIndex((line) => /^    steps:\s*$/.test(line));
  if (stepsIdx < 0) return [];

  const steps = [];
  let current = [];
  for (let i = stepsIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^    [A-Za-z0-9_-]+:/.test(line)) break;
    if (/^      - /.test(line)) {
      if (current.length > 0) steps.push(current.join("\n"));
      current = [line];
    } else if (current.length > 0) {
      current.push(line);
    }
  }
  if (current.length > 0) steps.push(current.join("\n"));
  return steps;
}

function extractJobPermissions(jobBlock) {
  const lines = jobBlock.replace(/\r\n/g, "\n").split("\n");
  const permIdx = lines.findIndex((line) => /^    permissions:\s*$/.test(line));
  if (permIdx < 0) return null;
  const perms = {};
  for (let i = permIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (!/^      /.test(line)) break;
    const match = /^      ([A-Za-z0-9_-]+):\s*([A-Za-z0-9_-]+)\s*$/.exec(line);
    if (match) perms[match[1]] = match[2];
  }
  return perms;
}

function hasExactPermissions(perms, expected) {
  if (!perms) return false;
  const keys = Object.keys(perms).sort();
  const expectedKeys = Object.keys(expected).sort();
  if (keys.length !== expectedKeys.length) return false;
  return keys.every((k, idx) => k === expectedKeys[idx] && perms[k] === expected[k]);
}

/**
 * Validate `.github/workflows/ci.yml` and `.github/workflows/release.yml` against `.github/actions-policy.json`
 * and the weekly Release Build Check workflow's security boundaries (A-126, A-142, AT-163).
 */
export function validateWorkflows({
  root = rootDir,
  policy,
  ciYamlText,
  releaseYamlText,
} = {}) {
  const errors = [];
  const loadedPolicy = policy ?? JSON.parse(fs.readFileSync(path.join(root, ".github/actions-policy.json"), "utf8"));
  const ciText = ciYamlText ?? fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  const releaseText = releaseYamlText ?? fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");

  const allowedPatterns = loadedPolicy?.selectedActions?.patterns_allowed ?? [];
  if (loadedPolicy?.permissions?.sha_pinning_required !== true) {
    errors.push("actions-policy.json: sha_pinning_required must be true");
  }
  for (const requiredPattern of [
    "actions/checkout@*",
    "actions/setup-node@*",
    "actions/cache@*",
    "actions/upload-artifact@*",
    "actions/download-artifact@*",
  ]) {
    if (!allowedPatterns.includes(requiredPattern)) {
      errors.push(`actions-policy.json: missing allowed pattern ${requiredPattern}`);
    }
  }

  // Validate all `uses:` across both workflows are 40-char SHA pinned and in the allowlist.
  for (const [name, text] of [["ci.yml", ciText], ["release.yml", releaseText]]) {
    const usesMatches = [...text.matchAll(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/gm)];
    if (usesMatches.length === 0) {
      errors.push(`${name}: no action uses found`);
    }
    for (const match of usesMatches) {
      const ref = match[1].trim().replace(/^['"]|['"]$/g, "");
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/.test(ref)) {
        errors.push(`${name}: action "${ref}" is not pinned to a full 40-character commit SHA`);
      }
      if (!allowedPatterns.some((pattern) => matchActionPattern(ref, pattern))) {
        errors.push(`${name}: action "${ref}" is not in actions-policy.json patterns_allowed`);
      }
    }
  }

  // Validate ci.yml invariants
  const normalizedCi = ciText.replace(/\r\n/g, "\n");
  const ciOnBlock = extractOnBlock(normalizedCi);
  if (/\bsecrets\./.test(ciText)) {
    errors.push("ci.yml: must not reference secrets");
  }
  if (/^\s*schedule:/m.test(ciText)) {
    errors.push("ci.yml: must not use schedule trigger");
  }
  if (/^\s*paths(?:-ignore)?:/m.test(ciOnBlock)) {
    errors.push("ci.yml: must not use on.pull_request paths/paths-ignore filters (required check repository-quality must always run)");
  }
  const ciJobs = extractJobsBlocks(normalizedCi);
  if (!ciJobs["repository-quality"]) {
    errors.push("ci.yml: missing required job 'repository-quality'");
  } else {
    if (!/\bELECTRON_SKIP_BINARY_DOWNLOAD:\s*["']?1["']?/.test(ciJobs["repository-quality"])) {
      errors.push("ci.yml: repository-quality must set ELECTRON_SKIP_BINARY_DOWNLOAD: \"1\"");
    }
    const ciSteps = extractStepsFromJobBlock(ciJobs["repository-quality"]);
    const dcoStepIdx = ciSteps.findIndex((s) => /Signed-off-by/.test(s) && /\brev-list\b/.test(s));
    const scopeStepIdx = ciSteps.findIndex((s) => /\bscripts\/ci-scope\.mjs\b/.test(s));
    if (dcoStepIdx < 0) {
      errors.push("ci.yml: repository-quality must verify DCO Signed-off-by trailers on PR commits");
    } else {
      if (/^\s+if:/m.test(ciSteps[dcoStepIdx])) {
        errors.push("ci.yml: repository-quality DCO check must run unconditionally (no if: gate)");
      }
      if (scopeStepIdx >= 0 && dcoStepIdx > scopeStepIdx) {
        errors.push("ci.yml: repository-quality DCO check must run before ci-scope docs-only split");
      }
    }
  }

  // Validate release.yml unified Release Build Check contract (A-142, AT-163)
  const normalizedRelease = releaseText.replace(/\r\n/g, "\n");
  const releaseActiveText = stripYamlComments(normalizedRelease);
  const onBlock = extractOnBlock(normalizedRelease);

  if (!/^name:\s*Release Build Check\s*$/m.test(normalizedRelease)) {
    errors.push("release.yml: workflow name must be 'Release Build Check'");
  }
  if (!/^\s*schedule:\s*\n\s*-\s*cron:\s*["']0 0 \* \* 1["']/m.test(onBlock)) {
    errors.push("release.yml: missing Monday 00:00 UTC schedule cron '0 0 * * 1'");
  }
  if (!/^  workflow_dispatch:\s*$/m.test(onBlock)) {
    errors.push("release.yml: missing bare workflow_dispatch trigger");
  }
  if (hasIndentedBlockAfter(onBlock, "workflow_dispatch") || /^\s+inputs:/m.test(onBlock) || /\binputs\.dry_run\b/.test(releaseActiveText)) {
    errors.push("release.yml: workflow_dispatch must be bare without inputs or dry_run");
  }
  for (const forbiddenTrigger of ["push", "pull_request", "pull_request_target", "issue_comment", "discussion", "release", "workflow_run", "workflow_call"]) {
    const triggerRe = new RegExp(`^  ${forbiddenTrigger}:`, "m");
    if (triggerRe.test(onBlock)) {
      errors.push(`release.yml: forbidden trigger "${forbiddenTrigger}" present`);
    }
  }

  // Top-level permissions & concurrency
  if (!/^permissions:\s*\{\s*\}\s*$/m.test(normalizedRelease)) {
    errors.push("release.yml: top-level permissions must be {}");
  }
  if (!/^concurrency:\s*\n\s+group:\s*release-build-check\s*\n\s+cancel-in-progress:\s*false\b/m.test(normalizedRelease)) {
    errors.push("release.yml: concurrency must be group: release-build-check with cancel-in-progress: false");
  }

  // Global no-publish / read-only security boundaries
  if (/\b(?:contents|actions):\s*write\b/.test(releaseActiveText)) {
    errors.push("release.yml: write permissions (contents: write / actions: write) are forbidden (build-check workflow must stay read-only)");
  }
  if (/actions\/download-artifact\b/.test(releaseActiveText)) {
    errors.push("release.yml: actions/download-artifact is forbidden");
  }
  if (/\bgh\s+release\b/.test(releaseActiveText)) {
    errors.push("release.yml: gh release is forbidden");
  }
  if (/release-publish-verify\.mjs\b/.test(releaseActiveText)) {
    errors.push("release.yml: release-publish-verify.mjs is forbidden in build-check workflow");
  }

  const jobs = extractJobsBlocks(normalizedRelease);
  const expectedJobs = ["decide", "check", "build"];
  for (const requiredJob of expectedJobs) {
    if (!jobs[requiredJob]) {
      errors.push(`release.yml: missing job "${requiredJob}"`);
    }
  }
  for (const jobName of Object.keys(jobs)) {
    if (!expectedJobs.includes(jobName)) {
      errors.push(`release.yml: unexpected job "${jobName}" (only decide, check, build are allowed; publish job is forbidden)`);
    }
  }

  // Every checkout step must disable credential persistence, and Windows PowerShell steps must propagate native exit codes.
  for (const [jobName, block] of Object.entries(jobs)) {
    const steps = extractStepsFromJobBlock(block);
    for (const step of steps) {
      if (/uses:\s*actions\/checkout@/.test(step) && !/^\s+persist-credentials:\s*false\s*$/m.test(step)) {
        errors.push(`release.yml: ${jobName} checkout step must set persist-credentials: false`);
      }
    }
    if (!/^    runs-on:\s*windows-/m.test(block)) continue;
    for (const step of steps) {
      const run = step.split(/^        run:\s*\|\s*$/m)[1];
      if (!run) continue;
      const lines = run.split("\n").map((line) => line.trim()).filter(Boolean);
      for (let index = 0; index < lines.length; index += 1) {
        if (/^(?:node|pnpm|corepack)\s/.test(lines[index]) && !/^if\s*\(\$LASTEXITCODE -ne 0\)\s*\{\s*exit \$LASTEXITCODE\s*\}$/.test(lines[index + 1] ?? "")) {
          errors.push(`release.yml: ${jobName} native command does not propagate failure: ${lines[index]}`);
        }
      }
    }
  }

  const mainRefGuardRe = /^\s{4}if:\s*github\.ref\s*==\s*'refs\/heads\/main'\s*$/m;
  const heavyMainGuardRe = /^\s{4}if:\s*github\.ref\s*==\s*'refs\/heads\/main'\s*&&\s*needs\.decide\.outputs\.run_heavy\s*==\s*'true'\s*$/m;

  // Job `decide` checks
  if (jobs.decide) {
    if (!/^\s{4}runs-on:\s*ubuntu-24\.04\s*$/m.test(jobs.decide)) {
      errors.push("release.yml: job decide must run on ubuntu-24.04");
    }
    if (!mainRefGuardRe.test(jobs.decide)) {
      errors.push("release.yml: job decide must enforce if: github.ref == 'refs/heads/main'");
    }
    if (!hasExactPermissions(extractJobPermissions(jobs.decide), { contents: "read", actions: "read" })) {
      errors.push("release.yml: job decide must have permissions: { contents: read, actions: read }");
    }
    if (/^\s{4}environment:/m.test(jobs.decide)) {
      errors.push("release.yml: job decide must not use an environment");
    }
    if (/\bsecrets\./.test(jobs.decide)) {
      errors.push("release.yml: job decide must not access secrets");
    }
    if (/\b(?:pnpm|npm|yarn)\s+install\b/.test(jobs.decide)) {
      errors.push("release.yml: job decide must not install dependencies");
    }
    if (!/^\s{6}run_heavy:\s*\$\{\{\s*steps\.heavy-gate\.outputs\.run_heavy\s*\}\}\s*$/m.test(jobs.decide)) {
      errors.push("release.yml: job decide must export output run_heavy from steps.heavy-gate.outputs.run_heavy");
    }
    const decideSteps = extractStepsFromJobBlock(jobs.decide);
    const decideStepIdx = decideSteps.findIndex((s) => /^\s+id:\s*decide\s*$/m.test(s));
    const toolLinksStepIdx = decideSteps.findIndex((s) => /^\s+id:\s*tool-links\s*$/m.test(s));
    const depsAuditStepIdx = decideSteps.findIndex((s) => /^\s+id:\s*deps-audit\s*$/m.test(s));
    const heavyGateStepIdx = decideSteps.findIndex((s) => /^\s+id:\s*heavy-gate\s*$/m.test(s));
    if (decideStepIdx < 0 || !/^\s+run:\s*node scripts\/stage\/release-decide\.mjs --build-check\s*$/m.test(decideSteps[decideStepIdx])) {
      errors.push("release.yml: job decide step id 'decide' must run 'node scripts/stage/release-decide.mjs --build-check'");
    }
    // The tool addresses are checked unconditionally on the cheap runner before a Windows runner is taken (A-127, A-142).
    if (toolLinksStepIdx < 0 || !/^\s+run:\s*node scripts\/tools\/check-tool-links\.mjs\s*$/m.test(decideSteps[toolLinksStepIdx])) {
      errors.push("release.yml: job decide must run node scripts/tools/check-tool-links.mjs (step id tool-links)");
    } else {
      if (/^\s+if:/m.test(decideSteps[toolLinksStepIdx])) {
        errors.push("release.yml: job decide step tool-links must run unconditionally (no if: gate)");
      }
      if (decideStepIdx >= 0 && toolLinksStepIdx < decideStepIdx) {
        errors.push("release.yml: job decide must check the tool links after the decide step");
      }
    }
    // Dependency audit also runs unconditionally on Linux (including idle weeks when Windows jobs are skipped).
    if (depsAuditStepIdx < 0 || !/\bnode scripts\/deps\.mjs --audit\b/.test(decideSteps[depsAuditStepIdx])) {
      errors.push("release.yml: job decide must run node scripts/deps.mjs --audit (step id deps-audit)");
    } else if (/^\s+if:/m.test(decideSteps[depsAuditStepIdx])) {
      errors.push("release.yml: job decide step deps-audit must run unconditionally (no if: gate)");
    }
    if (heavyGateStepIdx < 0 || !/^\s+run:\s*node scripts\/stage\/release-decide\.mjs --heavy-gate\s*$/m.test(decideSteps[heavyGateStepIdx])) {
      errors.push("release.yml: job decide must run node scripts/stage/release-decide.mjs --heavy-gate (step id heavy-gate)");
    } else if (/^\s+if:/m.test(decideSteps[heavyGateStepIdx])) {
      errors.push("release.yml: job decide step heavy-gate must run unconditionally (no if: gate)");
    }
  }

  // Job `check` checks
  if (jobs.check) {
    if (!/^\s{4}runs-on:\s*windows-2025\s*$/m.test(jobs.check)) {
      errors.push("release.yml: job check must run on windows-2025 (never windows-latest)");
    }
    if (!/^\s{4}needs:\s*\[decide\]\s*$/m.test(jobs.check)) {
      errors.push("release.yml: job check must depend on [decide]");
    }
    if (!heavyMainGuardRe.test(jobs.check)) {
      errors.push("release.yml: job check must enforce if: github.ref == 'refs/heads/main' && needs.decide.outputs.run_heavy == 'true'");
    }
    if (/\bshould_release\b/.test(jobs.check)) {
      errors.push("release.yml: job check must not use should_release skip gate");
    }
    if (!hasExactPermissions(extractJobPermissions(jobs.check), { contents: "read" })) {
      errors.push("release.yml: job check must have permissions: { contents: read }");
    }
    if (/^\s{4}environment:/m.test(jobs.check)) {
      errors.push("release.yml: job check must not use any environment");
    }
    if (/\bsecrets\./.test(jobs.check)) {
      errors.push("release.yml: job check must not reference any secrets");
    }
  }

  // Job `build` checks
  if (jobs.build) {
    if (!/^\s{4}runs-on:\s*windows-2025\s*$/m.test(jobs.build)) {
      errors.push("release.yml: job build must run on windows-2025");
    }
    if (!heavyMainGuardRe.test(jobs.build)) {
      errors.push("release.yml: job build must enforce if: github.ref == 'refs/heads/main' && needs.decide.outputs.run_heavy == 'true'");
    }
    if (/\bshould_release\b/.test(jobs.build)) {
      errors.push("release.yml: job build must not use should_release skip gate");
    }
    if (!/^\s{4}environment:\s*release\s*$/m.test(jobs.build)) {
      errors.push("release.yml: job build must declare environment: release");
    }
    if (!hasExactPermissions(extractJobPermissions(jobs.build), { contents: "read" })) {
      errors.push("release.yml: job build must have permissions: { contents: read } (no write permission)");
    }
    if (!/needs:\s*\[decide,\s*check\]/.test(jobs.build)) {
      errors.push("release.yml: job build must depend on [decide, check]");
    }
    const buildSteps = extractStepsFromJobBlock(jobs.build);
    for (const stepText of buildSteps) {
      const secretRefs = [...stepText.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
      if (secretRefs.length === 0) continue;
      const isPackageStep = /^\s+id:\s*package-release\s*$/m.test(stepText);
      const isStageReleaseStep = /^\s+id:\s*stage-release\s*$/m.test(stepText);
      if (isPackageStep) {
        if (secretRefs.length !== 1 || secretRefs[0] !== "MANGA_PLUGIN_SIGNING_KEY_PEM") {
          errors.push(`release.yml: build step package-release may only reference MANGA_PLUGIN_SIGNING_KEY_PEM (got ${secretRefs.join(", ")})`);
        }
      } else if (isStageReleaseStep) {
        if (secretRefs.length !== 1 || secretRefs[0] !== "MANGA_UPDATE_SIGNING_KEY_PEM") {
          errors.push(`release.yml: build step stage-release may only reference MANGA_UPDATE_SIGNING_KEY_PEM (got ${secretRefs.join(", ")})`);
        }
      } else {
        errors.push(`release.yml: secret ${secretRefs.join(", ")} referenced in an unauthorized step of build`);
      }
    }
    if (!jobs.build.includes("secrets.MANGA_PLUGIN_SIGNING_KEY_PEM")) {
      errors.push("release.yml: job build is missing MANGA_PLUGIN_SIGNING_KEY_PEM in package-release step");
    }
    if (!jobs.build.includes("secrets.MANGA_UPDATE_SIGNING_KEY_PEM")) {
      errors.push("release.yml: job build is missing MANGA_UPDATE_SIGNING_KEY_PEM in stage-release step");
    }
    const uploadSteps = buildSteps.filter((stepText) => /uses:\s*actions\/upload-artifact@[0-9a-f]{40}\b/.test(stepText));
    if (uploadSteps.length !== 1) {
      errors.push("release.yml: job build must retain exactly one SHA-pinned actions/upload-artifact step");
    } else {
      const uploadStep = uploadSteps[0];
      if (!/^\s+retention-days:\s*7\s*$/m.test(uploadStep)) {
        errors.push("release.yml: build upload-artifact step must set retention-days: 7");
      }
      if (!/^\s+if-no-files-found:\s*error\s*$/m.test(uploadStep)) {
        errors.push("release.yml: build upload-artifact step must set if-no-files-found: error");
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = validateWorkflows();
  if (!result.ok) {
    for (const err of result.errors) console.error(`FAILED workflow check: ${err}`);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ check: "workflows", status: "passed" }));
  }
}
