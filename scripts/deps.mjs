import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sanitizeTerminalJson, sanitizeTerminalText } from "./terminal-sanitize.mjs";

/**
 * node scripts/deps.mjs [--json]         dependency inventory, run when a stage starts and again before the stage gate
 * node scripts/deps.mjs --audit          known vulnerabilities only; the stage gate runs this and fails on it
 * node scripts/deps.mjs --check-notices  offline verification of pnpm-lock.yaml / workspace package.json <-> THIRD-PARTY-NOTICES.txt parity & license policy
 *
 * The inventory lists every direct dependency with a newer stable version that is at least minimumReleaseAge old
 * (pnpm-workspace.yaml; currently 0, so every newer stable version is due), split into same-major updates and major updates.
 * It only reports; what to upgrade is decided in the stage plan (development workflow, dependency inventory).
 *
 * The audit fails (exit 1) on any advisory that is not listed in scripts/deps-exceptions.json, and on an exception
 * whose reviewBy date has passed. Exit 2 means the check could not run (no network, registry error): record it as
 * not run, never as passed.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const DAY = 24 * 60 * 60 * 1000;

/**
 * Runtime packages whose upstream SPDX expression contains a documented disjunctive/stubbed exception
 * (jassub elects FTL over GPL-2.0-or-later and its GPL-3.0 rvfc-polyfill transitive dep is replaced at build time
 * with an empty stub documented in THIRD-PARTY-NOTICES.txt).
 */
const DOCUMENTED_LICENSE_EXCEPTIONS = new Set(["jassub"]);
const FORBIDDEN_LICENSE_RE = /\b(?:A?GPL(?:-\d(?:\.\d)?(?:-only|-or-later)?)?|SSPL|BUSL|CPAL|EUPL)\b/i;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Collect every direct external runtime dependency declared in root, apps/*, and packages/* package.json manifests. */
export function collectWorkspaceRuntimeDeps(baseDir = root) {
  const manifests = [path.join(baseDir, "package.json")];
  for (const group of ["apps", "packages"]) {
    const dir = path.join(baseDir, group);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const pkgPath = path.join(dir, entry.name, "package.json");
      if (fs.existsSync(pkgPath)) manifests.push(pkgPath);
    }
  }
  const deps = new Map();
  for (const pkgPath of manifests) {
    if (!fs.existsSync(pkgPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    const rel = path.relative(baseDir, pkgPath).replaceAll("\\", "/");
    for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
      if (name.startsWith("@manga/") || String(spec).startsWith("workspace:")) continue;
      const version = String(spec).trim().replace(/^[~^=]/, "");
      const existing = deps.get(name);
      if (existing) {
        existing.declaredIn.push(rel);
        existing.specs.add(version);
      } else {
        deps.set(name, { name, version, specs: new Set([version]), declaredIn: [rel] });
      }
    }
  }
  return [...deps.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Parse resolved package versions from pnpm-lock.yaml (`packages:` section entries of the form `  name@version:` or `  'name@version':`).
 * Returns a Map from package name to Set of locked versions.
 */
export function parsePnpmLockVersions(lockText) {
  const versions = new Map();
  const packagesStart = lockText.indexOf("\npackages:\n");
  const slice = packagesStart >= 0 ? lockText.slice(packagesStart + 1) : lockText;
  const lines = slice.split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^[A-Za-z]/.test(line)) break; // Next top-level YAML key (e.g. snapshots:)
    const match = /^  ['"]?(@?[^@:'"\s]+)@([^:'"(\s]+)/.exec(line);
    if (!match) continue;
    const [, name, version] = match;
    if (!versions.has(name)) versions.set(name, new Set());
    versions.get(name).add(version);
  }
  return versions;
}

/**
 * Offline P0-5 compliance check: verifies workspace `package.json` runtime dependencies + `pnpm-lock.yaml` +
 * `scripts/tools/rqbit.lock.json` stay in 100% coverage & version parity with `THIRD-PARTY-NOTICES.txt`,
 * and rejects forbidden strong-copyleft licenses (GPL/AGPL/SSPL) on installed runtime dependencies.
 */
export function checkThirdPartyNotices(baseDir = root, { checkLicenses = true } = {}) {
  const errors = [];
  const noticesPath = path.join(baseDir, "THIRD-PARTY-NOTICES.txt");
  const lockPath = path.join(baseDir, "pnpm-lock.yaml");

  if (!fs.existsSync(noticesPath)) {
    return { ok: false, errors: ["THIRD-PARTY-NOTICES.txt is missing"], checkedRuntimeDeps: 0 };
  }
  if (!fs.existsSync(lockPath)) {
    return { ok: false, errors: ["pnpm-lock.yaml is missing"], checkedRuntimeDeps: 0 };
  }

  const noticesText = fs.readFileSync(noticesPath, "utf8");
  const lockText = fs.readFileSync(lockPath, "utf8");
  const lockedVersions = parsePnpmLockVersions(lockText);
  const runtimeDeps = collectWorkspaceRuntimeDeps(baseDir);

  if (runtimeDeps.length === 0) {
    errors.push("No direct runtime dependencies discovered across workspace package.json manifests");
  }

  for (const dep of runtimeDeps) {
    if (dep.specs.size > 1) {
      errors.push(`${dep.name}: conflicting runtime specs across workspace manifests (${[...dep.specs].join(", ")})`);
    }
    const lockedSet = lockedVersions.get(dep.name);
    if (!lockedSet || lockedSet.size === 0) {
      errors.push(`${dep.name}@${dep.version}: missing from pnpm-lock.yaml packages section`);
    } else if (!lockedSet.has(dep.version)) {
      errors.push(`${dep.name}: package.json declares ${dep.version} but pnpm-lock.yaml resolves ${[...lockedSet].join(", ")}`);
    }

    // Require an explicit bullet entry (`- <name> <version>`) in THIRD-PARTY-NOTICES.txt so version bumps cannot drift silently.
    const bulletRe = new RegExp(`^-\\s+${escapeRegExp(dep.name)}\\s+${escapeRegExp(dep.version)}(?:\\b|\\s|\\()`, "m");
    if (!bulletRe.test(noticesText)) {
      errors.push(`THIRD-PARTY-NOTICES.txt: missing or drifted entry for direct runtime dependency "${dep.name} ${dep.version}"`);
    }

    if (checkLicenses) {
      const installedPkgPath = path.join(baseDir, "node_modules", ...dep.name.split("/"), "package.json");
      if (fs.existsSync(installedPkgPath)) {
        try {
          const pkgJson = JSON.parse(fs.readFileSync(installedPkgPath, "utf8"));
          const rawLicense = typeof pkgJson.license === "string"
            ? pkgJson.license
            : typeof pkgJson.license?.type === "string"
              ? pkgJson.license.type
              : "";
          if (rawLicense && FORBIDDEN_LICENSE_RE.test(rawLicense) && !DOCUMENTED_LICENSE_EXCEPTIONS.has(dep.name)) {
            errors.push(`${dep.name}@${dep.version}: forbidden copyleft runtime license "${rawLicense}"`);
          }
        } catch (err) {
          errors.push(`${dep.name}: could not parse installed package.json (${err instanceof Error ? err.message : String(err)})`);
        }
      }
    }
  }

  // Also verify every versioned bullet in Sections 1, 2, 4, and 6 matches pnpm-lock.yaml (or scripts/tools/rqbit.lock.json).
  const rqbitLockPath = path.join(baseDir, "scripts/tools/rqbit.lock.json");
  if (fs.existsSync(rqbitLockPath)) {
    try {
      const rqbitLock = JSON.parse(fs.readFileSync(rqbitLockPath, "utf8"));
      const rqbitVer = String(rqbitLock.version ?? "").replace(/^v/, "");
      if (rqbitVer && !new RegExp(`^-\\s+rqbit\\s+${escapeRegExp(rqbitVer)}\\b`, "m").test(noticesText)) {
        errors.push(`THIRD-PARTY-NOTICES.txt: rqbit version does not match scripts/tools/rqbit.lock.json (${rqbitVer})`);
      }
    } catch (err) {
      errors.push(`scripts/tools/rqbit.lock.json: unreadable (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  // Catch stale version drift in Section 1/2/6 entries whose package is locked in pnpm-lock.yaml.
  for (const line of noticesText.split(/\r?\n/)) {
    const match = /^-\s+(@?[a-z0-9][a-z0-9._/-]*)\s+(\d+\.\d+\.\d+)\b/.exec(line);
    if (!match) continue;
    const [, pkgName, notedVersion] = match;
    if (pkgName === "rqbit") continue;
    const lockedSet = lockedVersions.get(pkgName);
    if (lockedSet && !lockedSet.has(notedVersion)) {
      errors.push(`THIRD-PARTY-NOTICES.txt: noted ${pkgName} ${notedVersion} drifted from pnpm-lock.yaml (${[...lockedSet].join(", ")})`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    checkedRuntimeDeps: runtimeDeps.length,
  };
}

function minimumAgeDays() {
  const text = fs.readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8");
  const declared = /^minimumReleaseAge:\s*(\d+)\s*$/m.exec(text)?.[1];
  if (declared === undefined) throw new Error("pnpm-workspace.yaml declares no minimumReleaseAge");
  return Number(declared) / (24 * 60);
}

function pnpm(pnpmArgs) {
  // pnpm is a .cmd shim on Windows, so it runs through the shell; the arguments are fixed strings from this file.
  const result = spawnSync(`pnpm ${pnpmArgs.join(" ")}`, { cwd: root, encoding: "utf8", shell: true, maxBuffer: 64 * 1024 * 1024 });
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(`pnpm ${pnpmArgs.join(" ")} gave no JSON (exit ${result.status}): ${sanitizeTerminalText((result.stderr || result.stdout).trim().slice(0, 500), { preserveNewlines: false })}`);
  }
}

/** [major, minor, patch] of a stable version; null for prereleases and anything else. */
function stable(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "");
  return match ? match.slice(1).map(Number) : null;
}
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  }));
  return results;
}

async function inventory() {
  const ageDays = minimumAgeDays();
  const now = Date.now();
  const outdated = pnpm(["outdated", "-r", "--format", "json"]);
  const rows = await mapLimit(Object.entries(outdated), 6, async ([name, info]) => {
    const response = await fetch(`https://registry.npmjs.org/${name.replaceAll("/", "%2F")}`, { headers: { "user-agent": "dependency-inventory" } });
    if (!response.ok) throw new Error(`registry ${name}: HTTP ${response.status}`);
    const doc = await response.json();
    const current = stable(info.current);
    const mature = Object.entries(doc.time ?? {})
      .map(([version, at]) => ({ version, parts: stable(version), days: (now - Date.parse(at)) / DAY }))
      .filter((item) => item.parts && !doc.versions?.[item.version]?.deprecated)
      .sort((a, b) => compare(b.parts, a.parts));
    const newest = mature[0];
    const ripe = ageDays > 0 ? mature.filter((item) => item.days >= ageDays) : mature;
    const sameMajor = current && ripe.find((item) => item.parts[0] === current[0] && compare(item.parts, current) > 0);
    const major = current && ripe.find((item) => item.parts[0] > current[0]);
    return {
      name,
      current: info.current,
      type: info.dependencyType,
      usedBy: (info.dependentPackages ?? []).map((item) => item.name),
      sameMajor: sameMajor?.version ?? null,
      major: major?.version ?? null,
      newest: newest?.version ?? null,
      newestDays: newest ? Math.floor(newest.days) : null,
    };
  });
  const due = rows.filter((row) => row.sameMajor || row.major);
  const waiting = rows.filter((row) => !row.sameMajor && !row.major && row.newest && row.newest !== row.current);
  if (args.has("--json")) {
    console.log(sanitizeTerminalJson({ check: "dependency-inventory", minimumAgeDays: ageDays, due, waiting }, 2));
    return 0;
  }
  console.log(ageDays > 0 ? `[deps] newer stable versions at least ${ageDays} days old (direct dependencies):` : "[deps] newer stable versions (direct dependencies):");
  for (const row of due) {
    console.log(sanitizeTerminalText(`  ${row.name} ${row.current} -> ${row.sameMajor ?? "-"} (same major)${row.major ? `, ${row.major} (major)` : ""}  [${row.type}; ${row.usedBy.join(", ")}]`));
  }
  if (!due.length) console.log("  none");
  if (waiting.length) {
    console.log(`[deps] newer, but younger than ${ageDays} days (not due yet):`);
    for (const row of waiting) console.log(sanitizeTerminalText(`  ${row.name} ${row.current} -> ${row.newest} (${row.newestDays} days)`));
  }
  console.log(sanitizeTerminalJson({ status: "reported", check: "dependency-inventory", due: due.length, waiting: waiting.length }));
  return 0;
}

function audit() {
  const exceptionsFile = path.join(root, "scripts/deps-exceptions.json");
  const exceptions = JSON.parse(fs.readFileSync(exceptionsFile, "utf8")).exceptions ?? [];
  const report = pnpm(["audit", "--json"]);
  if (!report.advisories) throw new Error(`pnpm audit returned no advisories field: ${sanitizeTerminalText(JSON.stringify(report).slice(0, 300), { preserveNewlines: false })}`);
  const today = new Date().toISOString().slice(0, 10);
  const found = Object.values(report.advisories).map((item) => ({
    id: item.github_advisory_id ?? String(item.id),
    module: item.module_name,
    severity: item.severity,
    title: item.title,
    patched: item.patched_versions,
    versions: [...new Set(item.findings.map((finding) => finding.version))],
    dev: item.findings.every((finding) => finding.dev),
    path: item.findings[0]?.paths?.[0],
  }));
  const excepted = new Map(exceptions.map((item) => [item.advisory, item]));
  const open = found.filter((item) => !excepted.has(item.id));
  const expired = exceptions.filter((item) => !item.reviewBy || item.reviewBy < today);
  const unused = exceptions.filter((item) => !found.some((advisory) => advisory.id === item.advisory));
  for (const item of open) {
    console.error(sanitizeTerminalText(`[deps] ${item.severity} ${item.id} ${item.module}@${item.versions.join(",")}${item.dev ? " (dev)" : ""}: ${item.title}; fixed in ${item.patched ?? "no release yet"}; via ${item.path}`));
  }
  for (const item of expired) console.error(sanitizeTerminalText(`[deps] exception ${item.advisory} (${item.package}) passed its reviewBy date ${item.reviewBy}`));
  for (const item of unused) console.log(sanitizeTerminalText(`[deps] exception ${item.advisory} (${item.package}) no longer matches an advisory: remove it`));
  const ok = !open.length && !expired.length;
  console.log(sanitizeTerminalJson({ status: ok ? "passed" : "failed", check: "dependency-audit", advisories: found.length, excepted: found.length - open.length, open: open.length, expiredExceptions: expired.length }));
  return ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (args.has("--check-notices")) {
    const result = checkThirdPartyNotices(root);
    for (const error of result.errors) console.error(sanitizeTerminalText(`ERROR ${error}`));
    console.log(sanitizeTerminalJson({
      status: result.ok ? "passed" : "failed",
      check: "third-party-notices",
      runtimeDeps: result.checkedRuntimeDeps,
      errors: result.errors.length,
    }));
    process.exitCode = result.ok ? 0 : 1;
  } else {
    try {
      process.exitCode = args.has("--audit") ? audit() : await inventory();
    } catch (error) {
      console.error(sanitizeTerminalText(`[deps] not run: ${error instanceof Error ? error.message : String(error)}`));
      console.log(sanitizeTerminalJson({ status: "not-run", check: args.has("--audit") ? "dependency-audit" : "dependency-inventory" }));
      process.exitCode = 2;
    }
  }
}
