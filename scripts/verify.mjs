import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { findUncommentedSmokeSleeps } from './stage/lib.mjs';
import { sanitizeTerminalJson } from './terminal-sanitize.mjs';

// One offline entry point shared by developers, the optional hook and CI.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = false;
// --skip-tests: everything but the Vitest run, for `node scripts/stage.mjs gate`, whose next step runs every test (with the large files on) on the
// same tree. Developers, the pre-push hook and CI run verify whole.
const skipTests = process.argv.includes('--skip-tests');
// --skip-gate-cases: optional flag for local pre-push when neither tests/ nor gate.json changed (CI always runs check-gate-cases).
const skipGateCases = process.argv.includes('--skip-gate-cases');
// --docs-only: lightweight pure-Node check set for documentation-only PRs inside ci.yml's repository-quality job (no node_modules needed).
const docsOnly = process.argv.includes('--docs-only');

function runSync(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    console.error(`FAILED ${path.basename(command)} ${args.join(' ')}${result.error ? `: ${result.error.message}` : ''}`);
    failed = true;
  }
}

function runAsync(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    let settled = false;
    const done = (code, error) => {
      if (settled) return;
      settled = true;
      resolve({
        command,
        args,
        ok: !error && code === 0,
        error,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      });
    };
    child.on('error', (error) => done(1, error));
    child.on('close', (code) => done(code ?? 1, null));
  });
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let next = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await worker(items[idx]);
    }
  }));
  return results;
}

if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error('Node.js 24 or newer is required. CI uses .node-version.');
  process.exit(1);
}

function collectScriptMjs(dir, prefix = 'scripts') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === 'node_modules') continue;
    const rel = `${prefix}/${entry.name}`;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectScriptMjs(full, rel));
    else if (entry.name.endsWith('.mjs')) out.push(rel);
  }
  return out;
}

for (const name of [
  '.github/rulesets/main.json',
  '.github/repository-settings.json',
  '.github/actions-policy.json',
]) {
  try { JSON.parse(fs.readFileSync(path.join(root, name), 'utf8')); }
  catch (error) { console.error(`FAILED ${name}: ${error.message}`); failed = true; }
}

const uncommentedSleeps = findUncommentedSmokeSleeps();
if (uncommentedSleeps.length > 0) {
  console.error(`FAILED smoke sleep check: ${uncommentedSleeps.length} uncommented sleep( calls in apps/desktop/src/main/smoke:\n  ${uncommentedSleeps.join('\n  ')}`);
  failed = true;
}

const mjsFiles = collectScriptMjs(path.join(root, 'scripts'));
const scriptTests = docsOnly
  ? [
      'scripts/check-publication.test.mjs',
      'scripts/check-docs.test.mjs',
      'scripts/ci-scope.test.mjs',
      'scripts/pre-push.test.mjs',
      'scripts/terminal-sanitize.test.mjs',
    ]
  : [
      'scripts/check-publication.test.mjs',
      'scripts/check-docs.test.mjs',
      'scripts/ci-scope.test.mjs',
      'scripts/stage-report.test.mjs',
      'scripts/pre-push.test.mjs',
      'scripts/terminal-sanitize.test.mjs',
      'scripts/deps.test.mjs',
      'scripts/stage/breakaway-fallback.test.mjs',
    ];

const hasWorkspace = fs.existsSync(path.join(root, 'pnpm-workspace.yaml'));
const tscJs = path.join(root, 'node_modules/typescript/bin/tsc');
const knipJs = path.join(root, 'node_modules/knip/bin/knip.js');
const vitestJs = path.join(root, 'node_modules/vitest/vitest.mjs');
let workspaceToolsReady = false;

const staticChecks = [
  { command: process.execPath, args: ['scripts/check-docs.mjs'] },
  { command: process.execPath, args: ['scripts/check-publication.mjs'] },
  { command: process.execPath, args: ['scripts/check-workflows.mjs'] },
  // The pinned tool downloads must stay downloadable: a month-end FFmpeg build and commit-hash pins (offline; the release
  // workflow also sends HEAD requests).
  { command: process.execPath, args: ['scripts/tools/check-tool-links.mjs', '--pins'] },
  { command: 'git', args: ['diff', '--check'] },
  { command: 'git', args: ['diff', '--cached', '--check'] },
];

if (hasWorkspace && !docsOnly) {
  staticChecks.push({ command: process.execPath, args: ['scripts/check-deps.mjs'] });
  staticChecks.push({ command: process.execPath, args: ['scripts/deps.mjs', '--check-notices'] });
  if (!fs.existsSync(path.join(root, 'node_modules'))) {
    console.error('FAILED application typecheck: node_modules missing; run pnpm install');
    failed = true;
  } else if (fs.existsSync(tscJs)) {
    workspaceToolsReady = true;
    staticChecks.push({ command: process.execPath, args: ['scripts/generate-icons.mjs', '--check'] });
    scriptTests.push('scripts/generate-icons.test.mjs');
    staticChecks.push({ command: process.execPath, args: [tscJs, '--noEmit', '-p', 'tsconfig.json'] });
    if (fs.existsSync(path.join(root, 'apps/desktop/tsconfig.json'))) {
      staticChecks.push({ command: process.execPath, args: [tscJs, '--noEmit', '-p', 'apps/desktop/tsconfig.json'] });
    }
    // Files, exports and dependencies nothing uses (knip.json names the entry points it cannot find on its own).
    if (!fs.existsSync(knipJs)) {
      console.error('FAILED unused code: knip is not installed');
      failed = true;
    } else {
      staticChecks.push({ command: process.execPath, args: [knipJs, '--no-progress'] });
    }
    scriptTests.push('scripts/check-gate-cases.test.mjs');
    if (!skipGateCases) {
      staticChecks.push({ command: process.execPath, args: ['scripts/check-gate-cases.mjs'] });
    }
  } else {
    console.error('FAILED application typecheck: tsc is not installed');
    failed = true;
  }
}

// Run independent static checks, batched script unit tests, and syntax checks concurrently.
const syntaxConcurrency = Math.min(8, Math.max(2, Math.floor(os.cpus().length / 2)));
const syntaxChecks = docsOnly
  ? Promise.resolve([])
  : runPool(mjsFiles, syntaxConcurrency, (rel) => runAsync(process.execPath, ['--check', rel]));
const [syntaxResults, scriptTestResult, staticResults] = await Promise.all([
  syntaxChecks,
  runAsync(process.execPath, ['--test', ...scriptTests]),
  Promise.all(staticChecks.map((check) => runAsync(check.command, check.args))),
]);

for (const result of [...syntaxResults, scriptTestResult, ...staticResults]) {
  if (result.stdout.length > 0) process.stdout.write(result.stdout);
  if (result.stderr.length > 0) process.stderr.write(result.stderr);
  if (!result.ok) {
    console.error(`FAILED ${path.basename(result.command)} ${result.args.join(' ')}${result.error ? `: ${result.error.message}` : ''}`);
    failed = true;
  }
}

if (hasWorkspace && !docsOnly && workspaceToolsReady) {
  if (skipTests) {
    console.log('tests skipped (--skip-tests): node scripts/stage.mjs test runs them');
  } else if (!fs.existsSync(vitestJs)) {
    console.error('FAILED tests: vitest is not installed');
    failed = true;
  } else {
    runSync(process.execPath, [vitestJs, 'run', '--config', 'vitest.config.ts']);
  }
}

console.log(sanitizeTerminalJson({
  status: failed ? 'failed' : 'passed',
  check: 'repository-quality',
  ...(docsOnly ? { mode: 'docs-only' } : {}),
  node: process.versions.node,
}));
process.exitCode = failed ? 1 : 0;
