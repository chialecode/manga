import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, planPrePushTests, pruneLogs, runLogged } from './pre-push.mjs';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'manga-hook-'));

test('the log keeps the complete output of a failing run, not just its tail', async () => {
  const tmp = dir();
  try {
    const logFile = path.join(tmp, 'logs/pre-push-a.log');
    const script = "for (let i = 0; i < 200; i++) console.log('line ' + i); console.error('boom'); process.exit(3);";
    const code = await runLogged(process.execPath, ['-e', script], { cwd: tmp, logFile, mirror: false });
    assert.equal(code, 3);
    const text = fs.readFileSync(logFile, 'utf8');
    assert.ok(text.includes('line 0\n') && text.includes('line 199\n'));
    assert.ok(text.includes('boom'));
    assert.match(text, /exit 3 at /);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('a command that cannot start is a failure with a reason in the log', async () => {
  const tmp = dir();
  try {
    const logFile = path.join(tmp, 'pre-push-b.log');
    const code = await runLogged(path.join(tmp, 'missing-binary'), [], { cwd: tmp, logFile, mirror: false });
    assert.equal(code, 1);
    assert.match(fs.readFileSync(logFile, 'utf8'), /could not start/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('only the newest logs are kept, and other files are left alone', () => {
  const tmp = dir();
  try {
    for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(tmp, `pre-push-2026-01-${String(i + 10).padStart(2, '0')}.log`), 'x');
    fs.writeFileSync(path.join(tmp, 'other.log'), 'x');
    pruneLogs(tmp, 10);
    const left = fs.readdirSync(tmp).sort();
    assert.equal(left.length, 11);
    assert.ok(left.includes('other.log'));
    assert.ok(!left.includes('pre-push-2026-01-10.log') && left.includes('pre-push-2026-01-12.log'));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('planPrePushTests chooses skip, related, or full and skipGateCases based on changed paths', () => {
  assert.deepEqual(planPrePushTests(['docs/dev-rules/quality-gates.md', 'README.md']), { mode: 'skip', files: [], skipGateCases: true });
  assert.deepEqual(planPrePushTests({ existing: [], deleted: ['docs/old-note.md'] }), { mode: 'skip', files: [], skipGateCases: true });
  assert.deepEqual(planPrePushTests(['apps/desktop/src/main/smoke/danmaku-walk.ts', 'README.md']), {
    mode: 'related',
    files: ['apps/desktop/src/main/smoke/danmaku-walk.ts'],
    skipGateCases: true,
  });
  assert.deepEqual(planPrePushTests({ existing: ['apps/desktop/src/main/index.ts'], deleted: ['docs/old-note.md'] }), {
    mode: 'related',
    files: ['apps/desktop/src/main/index.ts'],
    skipGateCases: true,
  });
  // Test/gate edits keep check-gate-cases active while still using `vitest related` for non-core helpers.
  assert.deepEqual(planPrePushTests(['tests/helpers/legacy-v11.ts']), {
    mode: 'related',
    files: ['tests/helpers/legacy-v11.ts'],
    skipGateCases: false,
  });
  assert.deepEqual(planPrePushTests(['scripts/stage/gate.json']), {
    mode: 'skip',
    files: [],
    skipGateCases: false,
  });
  assert.deepEqual(planPrePushTests(['scripts/pre-push.test.mjs']), {
    mode: 'related',
    files: ['scripts/pre-push.test.mjs'],
    skipGateCases: false,
  });
  // Workspace package.json alone does not force a full run (root package.json and pnpm-lock.yaml still do).
  assert.deepEqual(planPrePushTests(['packages/app-core/package.json']), {
    mode: 'skip',
    files: [],
    skipGateCases: true,
  });
  assert.equal(planPrePushTests(['package.json']).mode, 'full');
  assert.equal(planPrePushTests(['pnpm-lock.yaml']).mode, 'full');
  assert.equal(planPrePushTests({ existing: [], deleted: ['packages/app-core/src/removed.ts'] }).mode, 'full');
  assert.equal(planPrePushTests({ existing: [], deleted: ['tests/helpers/old-helper.ts'] }).mode, 'full');
  assert.equal(planPrePushTests(['vitest.config.ts', 'packages/app-core/src/index.ts']).mode, 'full');
  assert.equal(planPrePushTests(['tests/helpers/app.ts']).mode, 'full');
  assert.equal(planPrePushTests(['tests/helpers/setup-dom.ts']).mode, 'full');
  assert.equal(planPrePushTests(['tests/helpers/global-temp.ts']).mode, 'full');
  assert.equal(planPrePushTests(['tests/helpers/app-host.ts']).mode, 'full');
  assert.equal(planPrePushTests(['tests/fixtures/voice-correction.json']).mode, 'full');
  assert.equal(planPrePushTests(['apps/desktop/tsconfig.json']).mode, 'full');
  assert.deepEqual(planPrePushTests(['apps/desktop/src/main/index.ts'], { forceFull: true }), { mode: 'full', files: [], skipGateCases: false });
  assert.deepEqual(planPrePushTests(null), { mode: 'full', files: [], skipGateCases: false });
});

test('cleanGitEnv and runLogged scrub Git hook repo-context variables for child processes', async () => {
  const cleaned = cleanGitEnv({
    PATH: '/usr/bin',
    GIT_DIR: '/repo/.git/worktrees/wt',
    GIT_WORK_TREE: '/repo',
    GIT_INDEX_FILE: '/repo/.git/index',
    GIT_COMMON_DIR: '/repo/.git',
    GIT_PREFIX: 'sub/',
  });
  assert.equal(cleaned.PATH, '/usr/bin');
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) {
    assert.equal(key in cleaned, false, `expected ${key} to be scrubbed`);
  }

  const tmp = dir();
  const prevGitDir = process.env.GIT_DIR;
  try {
    process.env.GIT_DIR = '/should/not/leak';
    const logFile = path.join(tmp, 'pre-push-env.log');
    const code = await runLogged(
      process.execPath,
      ['-e', 'console.log("GIT_DIR=" + String(process.env.GIT_DIR ?? ""))'],
      { cwd: tmp, logFile, mirror: false },
    );
    assert.equal(code, 0);
    assert.ok(fs.readFileSync(logFile, 'utf8').includes('GIT_DIR=\n'));
  } finally {
    if (prevGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prevGitDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
