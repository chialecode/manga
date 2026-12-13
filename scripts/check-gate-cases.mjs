import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STAGE_SELF_TESTS } from "./stage/test.mjs";

function canonicalizePath(targetPath) {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    const parent = path.dirname(resolved);
    if (parent === resolved) return resolved;
    return path.join(canonicalizePath(parent), path.basename(resolved));
  }
}

const defaultRoot = canonicalizePath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));

/**
 * Compute a Vitest test's full name the exact way Vitest's JSON reporter does
 * (`[...ancestorTitles, test.name].join(" ")`), which `scripts/stage/test.mjs` matches against `gate.json`.
 */
export function fullNameLikeJsonReporter(testCase) {
  const ancestors = [];
  let cur = testCase?.parent;
  while (cur && cur.type === "suite") {
    ancestors.push(cur.name);
    cur = cur.parent;
  }
  ancestors.reverse();
  return testCase?.name ? [...ancestors, testCase.name].join(" ") : ancestors.join(" ");
}

/**
 * True when Vitest's static AST parser cannot be trusted verbatim for this module:
 * - `.each` / `.for` / dynamic tasks need runtime expansion;
 * - template literals (`${...}`) and escape sequences (`\"`, `\\`, etc.) are sliced raw by Vitest's static parser.
 */
function hasDynamicOrEscapedTask(node) {
  if (node.task?.dynamic || node.task?.each) return true;
  if (typeof node.name === "string" && (node.name.includes("${") || node.name.includes("\\"))) return true;
  if (node.children) {
    for (const child of node.children) {
      if (hasDynamicOrEscapedTask(child)) return true;
    }
  }
  return false;
}

/**
 * True when static parsing emitted a task whose source span falls inside another test's span
 * (e.g. a helper call like `testLocale.t("...")` inside an `it(...)` body).
 */
function hasNestedTestSpan(tests) {
  const spans = tests
    .map((tc) => [tc.task?.start, tc.task?.end])
    .filter(([start, end]) => typeof start === "number" && typeof end === "number")
    .sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let maxEnd = -1;
  for (const [start, end] of spans) {
    if (start < maxEnd) return true;
    if (end > maxEnd) maxEnd = end;
  }
  return false;
}

export function normalizeRel(root, filePath) {
  const canonicalRoot = canonicalizePath(root);
  const absFile = path.isAbsolute(filePath) ? filePath : path.resolve(canonicalRoot, filePath);
  return path.relative(canonicalRoot, canonicalizePath(absFile)).replaceAll("\\", "/");
}

function formatError(err) {
  if (err && typeof err === "object") {
    if (typeof err.message === "string" && err.message) return err.message;
    if (typeof err.stack === "string" && err.stack) return err.stack;
    try { return JSON.stringify(err); } catch { return Object.prototype.toString.call(err); }
  }
  return String(err);
}

/**
 * Validate every required case regex in `gate.json` and every key in `optionalSampleTests`
 * against the collected test full names (including skipped tests and stage self-tests).
 */
export function validateGateCases(config, testNames) {
  const errors = [];
  const unmatchedPatterns = new Set();
  const names = Array.isArray(testNames) ? testNames.filter((name) => typeof name === "string") : [];

  if (!config || typeof config !== "object" || !Array.isArray(config.cases) || config.cases.length === 0) {
    return {
      ok: false,
      errors: ["gate.json: cases must be a non-empty array"],
      unmatchedPatterns: [],
      counts: { cases: 0, requiredPatterns: 0, optionalPatterns: 0, collectedTests: names.length },
    };
  }

  if (names.length === 0) {
    return {
      ok: false,
      errors: ["gate cases: no tests were collected"],
      unmatchedPatterns: [],
      counts: {
        cases: config.cases.length,
        requiredPatterns: 0,
        optionalPatterns: config.optionalSampleTests && typeof config.optionalSampleTests === "object" && !Array.isArray(config.optionalSampleTests)
          ? Object.keys(config.optionalSampleTests).length
          : 0,
        collectedTests: 0,
      },
    };
  }

  const compiledCache = new Map();
  const matchedCache = new Map();
  const compile = (pattern) => {
    if (compiledCache.has(pattern)) return compiledCache.get(pattern);
    let entry;
    try {
      entry = { regex: new RegExp(pattern), error: null };
    } catch (err) {
      entry = { regex: null, error: formatError(err) };
    }
    compiledCache.set(pattern, entry);
    return entry;
  };
  const matchesAny = (pattern, regex) => {
    if (matchedCache.has(pattern)) return matchedCache.get(pattern);
    const matched = names.some((name) => regex.test(name));
    matchedCache.set(pattern, matched);
    return matched;
  };

  const requiredPatternSet = new Set();
  for (const def of config.cases) {
    const caseId = typeof def?.id === "string" && def.id ? def.id : "<unknown>";
    if (!Array.isArray(def?.tests) || def.tests.length === 0) {
      errors.push(`${caseId}: required case declares no test patterns`);
      continue;
    }
    for (const pattern of def.tests) {
      if (typeof pattern !== "string" || pattern.length === 0) {
        errors.push(`${caseId}: invalid test pattern ${JSON.stringify(pattern)}`);
        continue;
      }
      requiredPatternSet.add(pattern);
      const { regex, error } = compile(pattern);
      if (error) {
        errors.push(`${caseId}: invalid regex ${pattern}: ${error}`);
        continue;
      }
      if (!matchesAny(pattern, regex)) {
        unmatchedPatterns.add(pattern);
        errors.push(`${caseId}: pattern ${pattern} matched no collected test`);
      }
    }
  }

  let optionalPatterns = 0;
  if (config.optionalSampleTests !== undefined) {
    if (config.optionalSampleTests === null || typeof config.optionalSampleTests !== "object" || Array.isArray(config.optionalSampleTests)) {
      errors.push("optionalSampleTests: must be an object mapping required test patterns to sample ids");
    } else {
      const keys = Object.keys(config.optionalSampleTests);
      optionalPatterns = keys.length;
      for (const pattern of keys) {
        if (pattern.length === 0) {
          errors.push("optionalSampleTests: empty pattern key is not allowed");
          continue;
        }
        if (!requiredPatternSet.has(pattern)) {
          errors.push(`optionalSampleTests: key ${pattern} is not listed in any required case in gate.json`);
        }
        const { regex, error } = compile(pattern);
        if (error) {
          errors.push(`optionalSampleTests: invalid regex ${pattern}: ${error}`);
          continue;
        }
        if (!matchesAny(pattern, regex)) {
          unmatchedPatterns.add(pattern);
          errors.push(`optionalSampleTests: pattern ${pattern} matched no collected test`);
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    unmatchedPatterns: [...unmatchedPatterns],
    counts: {
      cases: config.cases.length,
      requiredPatterns: requiredPatternSet.size,
      optionalPatterns,
      collectedTests: names.length,
    },
  };
}

async function collectRuntimeFiles({ createVitest, root, configPath, files }) {
  const targetSet = new Set(files);
  const vitest = await createVitest("test", {
    config: configPath,
    root,
    watch: false,
    reporters: [],
    silent: true,
  });
  const names = [];
  const errors = [];
  const seen = new Set();
  try {
    const { testModules, unhandledErrors } = await vitest.collect(files, { staticParse: false });
    for (const err of unhandledErrors) {
      errors.push(`vitest collect unhandled error: ${formatError(err)}`);
    }
    for (const mod of testModules) {
      const rel = normalizeRel(root, mod.moduleId);
      if (!targetSet.has(rel)) continue;
      seen.add(rel);
      const modErrors = mod.errors();
      if (modErrors.length > 0) {
        for (const err of modErrors) errors.push(`vitest collect failed in ${rel}: ${formatError(err)}`);
        continue;
      }
      for (const tc of mod.children.allTests()) {
        names.push(fullNameLikeJsonReporter(tc));
      }
    }
    for (const expected of targetSet) {
      if (!seen.has(expected)) {
        errors.push(`vitest collect did not load ${expected}`);
      }
    }
  } finally {
    await vitest.close();
  }
  return { names, errors };
}

/**
 * Collect Vitest test full names (including skipped tests) plus existing stage self-tests,
 * then validate `gate.json` required case patterns and `optionalSampleTests` keys.
 *
 * Uses Vitest's fast static AST parse for plain test files and runtime collection (`staticParse: false`)
 * for modules with dynamic/escaped/nested constructs, falling back to full runtime collection on any
 * unmatched pattern so the result matches `stage test` exactly while keeping the passing path fast.
 */
export async function checkGateCases({
  root = defaultRoot,
  configFile = "vitest.config.ts",
  gatePath = "scripts/stage/gate.json",
  selfTests = STAGE_SELF_TESTS,
} = {}) {
  const resolvedRoot = canonicalizePath(root);
  const resolvedGate = path.resolve(resolvedRoot, gatePath);
  const resolvedConfig = path.resolve(resolvedRoot, configFile);

  let config;
  try {
    config = JSON.parse(fs.readFileSync(resolvedGate, "utf8"));
  } catch (err) {
    return {
      ok: false,
      errors: [`cannot read ${gatePath}: ${formatError(err)}`],
      unmatchedPatterns: [],
      counts: { cases: 0, requiredPatterns: 0, optionalPatterns: 0, collectedTests: 0 },
      dynamicFiles: 0,
      usedFallback: false,
    };
  }

  const localVitest = path.join(resolvedRoot, "node_modules/vitest/vitest.mjs");
  const repoVitest = path.join(defaultRoot, "node_modules/vitest/vitest.mjs");
  if (!fs.existsSync(localVitest) && (resolvedRoot === defaultRoot || !fs.existsSync(repoVitest))) {
    return {
      ok: false,
      errors: ["vitest is not installed; run pnpm install"],
      unmatchedPatterns: [],
      counts: { cases: Array.isArray(config?.cases) ? config.cases.length : 0, requiredPatterns: 0, optionalPatterns: 0, collectedTests: 0 },
      dynamicFiles: 0,
      usedFallback: false,
    };
  }

  const { createVitest } = await import("vitest/node");
  const existingSelfTests = (selfTests ?? []).filter((file) => fs.existsSync(path.resolve(resolvedRoot, file)));

  // Collect test names without executing tests or requiring local media samples, matching CI and clean checkouts.
  const prevPrereqs = process.env.MANGA_MEDIA_PREREQUISITES;
  const prevExitCode = process.exitCode;
  process.env.MANGA_MEDIA_PREREQUISITES = "absent";

  const collectionErrors = [];
  const staticNamesByFile = new Map();
  let uniqueDynamicFiles = [];
  let dynNames = [];
  let usedFallback = false;

  try {
    const vitest = await createVitest("test", {
      config: resolvedConfig,
      root: resolvedRoot,
      watch: false,
      reporters: [],
      silent: true,
    });
    try {
      const dynamicFiles = [];
      const { testModules, unhandledErrors } = await vitest.collect(undefined, { staticParse: true });
      for (const err of unhandledErrors) {
        collectionErrors.push(`vitest static collect unhandled error: ${formatError(err)}`);
      }
      for (const mod of testModules) {
        const rel = normalizeRel(resolvedRoot, mod.moduleId);
        const tests = [...mod.children.allTests()];
        if (hasDynamicOrEscapedTask(mod) || hasNestedTestSpan(tests) || mod.errors().length > 0 || tests.length === 0) {
          dynamicFiles.push(rel);
        } else {
          staticNamesByFile.set(rel, tests.map(fullNameLikeJsonReporter));
        }
      }
      uniqueDynamicFiles = [...new Set(dynamicFiles)];
      if (uniqueDynamicFiles.length > 0) {
        const dynSet = new Set(uniqueDynamicFiles);
        const seenDyn = new Set();
        const { testModules: dynMods, unhandledErrors: dynUnhandled } = await vitest.collect(uniqueDynamicFiles, { staticParse: false });
        for (const err of dynUnhandled) {
          collectionErrors.push(`vitest runtime collect unhandled error: ${formatError(err)}`);
        }
        for (const mod of dynMods) {
          const rel = normalizeRel(resolvedRoot, mod.moduleId);
          if (!dynSet.has(rel)) continue;
          seenDyn.add(rel);
          const modErrors = mod.errors();
          if (modErrors.length > 0) {
            for (const err of modErrors) collectionErrors.push(`vitest collect failed in ${rel}: ${formatError(err)}`);
            continue;
          }
          for (const tc of mod.children.allTests()) {
            dynNames.push(fullNameLikeJsonReporter(tc));
          }
        }
        for (const expected of dynSet) {
          if (!seenDyn.has(expected)) {
            collectionErrors.push(`vitest collect did not load ${expected}`);
          }
        }
      }
    } finally {
      await vitest.close();
    }

    const fastNames = [...[...staticNamesByFile.values()].flat(), ...dynNames, ...existingSelfTests];
    let result = validateGateCases(config, fastNames);

    // If any pattern failed to match after the fast hybrid pass, runtime-collect the remaining files once
    // so tests registered dynamically via imported helpers are never falsely flagged as missing.
    if (collectionErrors.length === 0 && result.unmatchedPatterns.length > 0 && staticNamesByFile.size > 0) {
      usedFallback = true;
      const fallback = await collectRuntimeFiles({
        createVitest,
        root: resolvedRoot,
        configPath: resolvedConfig,
        files: [...staticNamesByFile.keys()],
      });
      collectionErrors.push(...fallback.errors);
      const exactNames = [...fallback.names, ...dynNames, ...existingSelfTests];
      result = validateGateCases(config, exactNames);
    }

    const errors = [...collectionErrors, ...result.errors];
    return {
      ...result,
      ok: errors.length === 0,
      errors,
      dynamicFiles: uniqueDynamicFiles.length,
      usedFallback,
    };
  } finally {
    if (prevPrereqs === undefined) delete process.env.MANGA_MEDIA_PREREQUISITES;
    else process.env.MANGA_MEDIA_PREREQUISITES = prevPrereqs;
    process.exitCode = prevExitCode;
  }
}

if (process.argv[1] && canonicalizePath(process.argv[1]) === canonicalizePath(fileURLToPath(import.meta.url))) {
  const result = await checkGateCases();
  if (!result.ok) {
    for (const err of result.errors) console.error(`FAILED gate cases: ${err}`);
    console.log(JSON.stringify({
      check: "gate-cases",
      status: "failed",
      errors: result.errors.length,
      ...result.counts,
      dynamicFiles: result.dynamicFiles,
      usedFallback: result.usedFallback,
    }));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({
      check: "gate-cases",
      status: "passed",
      ...result.counts,
      dynamicFiles: result.dynamicFiles,
      usedFallback: result.usedFallback,
    }));
  }
}
