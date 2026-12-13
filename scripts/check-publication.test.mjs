import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import {
  buildSiblingRepoRules,
  checkPublication,
  discoverSiblingRepos,
  inspectPublication,
} from './check-publication.mjs';

function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX', 'GIT_SUPER_PREFIX']) {
    delete env[key];
  }
  return env;
}

test('rejects private values without echoing them in diagnostics', () => {
  const secret = 'sk-' + 'x'.repeat(32);
  const localPath = ['Z:', 'Users', 'synthetic-user', 'work'].join('\\');
  const credentialUrl = ['https://', 'user:password', '@example.invalid'].join('');
  const text = `${secret}\n${localPath}\n${credentialUrl}`;
  const result = inspectPublication('report.json', Buffer.from(text));
  assert.deepEqual(result.findings.map(f => f.category), ['provider-token', 'machine-path', 'credential-url']);
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.ok(!JSON.stringify(result).includes(localPath));
  assert.equal(inspectPublication('data.sqlite', Buffer.from([0, 1])).findings[0].category, 'private-file');
  assert.equal(inspectPublication('.env.local', Buffer.from('')).findings[0].category, 'private-file');
});

test('allows portable configuration and official API examples', () => {
  const text = 'https://example.invalid/v1/audio/transcriptions\n%DOCUMENTS%/manga\n${MANGA_PROFILE_DIR}\nAPI_KEY=\n';
  assert.deepEqual(inspectPublication('.env.example', Buffer.from(text)).findings, []);
  assert.deepEqual(inspectPublication('docs/example.md', Buffer.from(text)).findings, []);
});

test('checks untracked files and the index even after worktree cleanup', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-publication-test-'));
  const git = args => execFileSync('git', args, { cwd: root, env: cleanGitEnv(), stdio: 'pipe' });
  try {
    git(['init', '-q']);
    fs.writeFileSync(path.join(root, 'report.txt'), 'ghp_' + 'x'.repeat(32));
    git(['add', 'report.txt']);
    fs.writeFileSync(path.join(root, 'report.txt'), 'redacted');
    fs.writeFileSync(path.join(root, 'new-report.txt'), ['/', 'home/', 'synthetic-user/', 'project'].join(''));
    fs.writeFileSync(path.join(root, '.gitignore'), '.env\n');
    fs.writeFileSync(path.join(root, '.env'), 'sk-' + 'x'.repeat(32));
    const result = checkPublication(root);
    assert.ok(result.findings.some(f => f.file === 'report.txt' && f.source === 'index'));
    assert.ok(result.findings.some(f => f.file === 'new-report.txt' && f.source === 'worktree'));
    assert.ok(!result.findings.some(f => f.file === '.env'));
    assert.ok(!result.findings.some(f => f.file === 'report.txt' && f.source === 'worktree'));
  } finally {
    // Only remove the directory created by this test, using the same filesystem API.
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('manga-publication-test-'));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('batch index reading handles binary blobs, duplicate content, and deleted worktree files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-publication-batch-'));
  const git = args => execFileSync('git', args, { cwd: root, env: cleanGitEnv(), stdio: 'pipe' });
  try {
    git(['init', '-q']);
    const bin = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a, 0x0d, 0x0a, 0x1a, 0x00]);
    fs.writeFileSync(path.join(root, 'a.bin'), bin);
    fs.writeFileSync(path.join(root, 'b.bin'), bin);
    fs.writeFileSync(path.join(root, 'deleted-secret.txt'), 'sk-' + 'y'.repeat(32));
    fs.writeFileSync(path.join(root, 'clean.txt'), 'safe content\n');
    git(['add', 'a.bin', 'b.bin', 'deleted-secret.txt', 'clean.txt']);
    fs.rmSync(path.join(root, 'deleted-secret.txt'));
    const result = checkPublication(root);
    assert.equal(result.files, 4);
    assert.equal(result.binarySnapshots, 4);
    assert.ok(result.findings.some(f => f.file === 'deleted-secret.txt' && f.source === 'index' && f.category === 'provider-token'));
    assert.ok(!result.findings.some(f => f.file === 'a.bin' || f.file === 'b.bin' || f.file === 'clean.txt'));
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('manga-publication-batch-'));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('sibling-repo context rules catch project leaks without false positives on ordinary identifiers', () => {
  const siblingRules = buildSiblingRepoRules(['quartz', 'cobalt-tool'], { owner: 'example-owner' });
  const leaked = [
    'See ../quartz for the reference implementation.',
    'Adopted from example-owner/quartz in this branch.',
    '参考项目 quartz 的目录结构。',
    '《quartz》的实现思路如下。',
    'Adapted from sibling repo quartz.',
    'Compare cobalt-tool settings.',
  ].join('\n');
  const leakResult = inspectPublication('docs/notes.md', Buffer.from(leaked), { siblingRules });
  assert.deepEqual(
    leakResult.findings.map(f => [f.line, f.category]),
    [
      [1, 'sibling-repo'],
      [2, 'sibling-repo'],
      [3, 'sibling-repo'],
      [4, 'sibling-repo'],
      [5, 'sibling-repo'],
      [6, 'sibling-repo'],
    ],
  );
  // Diagnostics never echo matched sibling names.
  assert.ok(!JSON.stringify(leakResult).includes('quartz'));
  assert.ok(!JSON.stringify(leakResult).includes('cobalt-tool'));

  const benign = [
    'const quartzClockMs = 16;',
    'The quartz crystal oscillator keeps stable timing.',
    'Upstream dependency: https://github.com/third-party-org/quartz',
  ].join('\n');
  assert.deepEqual(inspectPublication('src/clock.ts', Buffer.from(benign), { siblingRules }).findings, []);
});

test('dynamically discovers sibling .git repos (including via worktree --git-common-dir) and blocks worktree + index leaks', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-publication-siblings-'));
  const workspace = path.join(sandbox, 'workspace');
  const repoDir = path.join(workspace, 'target-app');
  const siblingPlain = path.join(workspace, 'quartz');
  const siblingHyphen = path.join(workspace, 'cobalt-tool');
  const nonGitSibling = path.join(workspace, 'notes-backup');
  const hiddenSibling = path.join(workspace, '.hidden-repo');
  const wtContainer = path.join(sandbox, 'isolated-wt');
  const wtDir = path.join(wtContainer, 'target-app-wt');
  const git = (cwd, args) => execFileSync('git', args, { cwd, env: cleanGitEnv(), stdio: 'pipe' });
  try {
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(path.join(siblingPlain, '.git'), { recursive: true });
    fs.mkdirSync(path.join(siblingHyphen, '.git'), { recursive: true });
    fs.mkdirSync(nonGitSibling, { recursive: true });
    fs.mkdirSync(path.join(hiddenSibling, '.git'), { recursive: true });
    fs.mkdirSync(wtContainer, { recursive: true });

    git(repoDir, ['init', '-q']);
    git(repoDir, ['config', 'user.email', 'test@example.invalid']);
    git(repoDir, ['config', 'user.name', 'Test User']);
    git(repoDir, ['remote', 'add', 'origin', 'https://github.com/example-owner/target-app.git']);
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# target-app\n');
    git(repoDir, ['add', 'README.md']);
    git(repoDir, ['commit', '-q', '-m', 'init']);

    assert.deepEqual(discoverSiblingRepos(repoDir), ['cobalt-tool', 'quartz']);

    // Create a linked git worktree in an unrelated parent directory: discovery must still resolve via --git-common-dir.
    git(repoDir, ['worktree', 'add', '-q', '-b', 'wt-check', wtDir]);
    assert.deepEqual(discoverSiblingRepos(wtDir), ['cobalt-tool', 'quartz']);

    // Stage a sibling leak in the index, then clean the working tree copy; also add a worktree-only leak.
    fs.writeFileSync(path.join(wtDir, 'staged-leak.md'), 'See example-owner/quartz for details.\n');
    git(wtDir, ['add', 'staged-leak.md']);
    fs.writeFileSync(path.join(wtDir, 'staged-leak.md'), 'Cleaned working copy.\n');
    fs.writeFileSync(path.join(wtDir, 'worktree-leak.md'), 'Mentioning cobalt-tool in working tree.\n');
    fs.writeFileSync(path.join(wtDir, 'safe.ts'), 'export const quartz = 1;\n');

    const result = checkPublication(wtDir);
    assert.equal(result.siblingRepos, 2);
    assert.ok(result.findings.some(f => f.file === 'staged-leak.md' && f.source === 'index' && f.category === 'sibling-repo'));
    assert.ok(!result.findings.some(f => f.file === 'staged-leak.md' && f.source === 'worktree'));
    assert.ok(result.findings.some(f => f.file === 'worktree-leak.md' && f.source === 'worktree' && f.category === 'sibling-repo'));
    assert.ok(!result.findings.some(f => f.file === 'safe.ts'));
    assert.ok(!JSON.stringify(result).includes('quartz'));
    assert.ok(!JSON.stringify(result).includes('cobalt-tool'));
  } finally {
    assert.equal(path.dirname(path.resolve(sandbox)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(sandbox).startsWith('manga-publication-siblings-'));
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
