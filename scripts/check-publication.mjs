import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Diagnostics contain locations and categories only, never matched private values.
const rules = [
  ['machine-path', /(?<![\w])(?:[a-z]:[\\/][^\s"'<>`]+|\/(?:Users|home|tmp|private\/var)\/[^\s"'<>`]+)/i],
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['provider-token', /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ['credential-url', /https?:\/\/[^\s/@:]+:[^\s/@]+@/i],
  ['credential-value', /["']?(?:api[_-]?key|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["'][A-Za-z0-9_+\/-]{20,}["']/i],
];

export function inspectPublication(file, bytes) {
  const findings = [];
  const normalized = file.replaceAll('\\', '/');
  if (/(?:^|\/)(?:\.env(?:\.[^/]+)?|[^/]+\.(?:pem|key|p12|pfx|sqlite(?:-[^/]+)?|db(?:-[^/]+)?))$/i.test(normalized)
      && !/(?:^|\/)\.env(?:\.[^/]+)?\.example$/i.test(normalized)) {
    findings.push({ file, line: 0, category: 'private-file' });
  }
  const binary = bytes.includes(0);
  if (!binary) {
    for (const [index, line] of bytes.toString('utf8').split(/\r?\n/).entries()) {
      for (const [category, pattern] of rules) {
        if (pattern.test(line)) findings.push({ file, line: index + 1, category });
      }
    }
  }
  return { findings, binary };
}

const GIT_HOOK_ENV_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
  'GIT_SUPER_PREFIX',
];

function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of GIT_HOOK_ENV_VARS) delete env[key];
  return env;
}

/**
 * Read every staged index entry's raw blob bytes in a single `git cat-file --batch` invocation
 * instead of spawning `git show :<file>` once per tracked file (avoids ~1,300 process spawns on Windows).
 */
function readIndexSnapshots(root, env) {
  const lsOut = execFileSync('git', ['ls-files', '--stage', '-z'], {
    cwd: root,
    env,
    maxBuffer: 64 * 1024 * 1024,
  }).toString('utf8');
  const entries = [];
  for (const record of lsOut.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const meta = record.slice(0, tab).split(' ');
    const oid = meta[1];
    const file = record.slice(tab + 1);
    if (oid && file) entries.push({ file, oid });
  }
  if (entries.length === 0) return [];
  const uniqueOids = [...new Set(entries.map(entry => entry.oid))];
  const batch = spawnSync('git', ['cat-file', '--batch'], {
    cwd: root,
    env,
    input: `${uniqueOids.join('\n')}\n`,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (batch.error || batch.status !== 0 || !Buffer.isBuffer(batch.stdout)) {
    throw new Error(`git cat-file --batch failed${batch.error ? `: ${batch.error.message}` : ` (exit ${batch.status})`}`);
  }
  const buf = batch.stdout;
  const blobs = new Map();
  let offset = 0;
  for (const oid of uniqueOids) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl < 0) throw new Error(`unexpected EOF reading cat-file header for ${oid}`);
    const header = buf.subarray(offset, nl).toString('ascii');
    const parts = header.split(' ');
    if (parts.length < 3 || parts[1] !== 'blob') {
      throw new Error(`unexpected cat-file header for ${oid}: ${header}`);
    }
    const size = Number.parseInt(parts[2], 10);
    if (!Number.isInteger(size) || size < 0) {
      throw new Error(`invalid blob size for ${oid}: ${header}`);
    }
    const bodyStart = nl + 1;
    const bodyEnd = bodyStart + size;
    if (bodyEnd > buf.length) throw new Error(`truncated blob body for ${oid}`);
    blobs.set(oid, buf.subarray(bodyStart, bodyEnd));
    offset = bodyEnd + (buf[bodyEnd] === 0x0a ? 1 : 0);
  }
  return entries.map(({ file, oid }) => ({ file, bytes: blobs.get(oid) }));
}

export function checkPublication(root) {
  const env = cleanGitEnv();
  const git = args => execFileSync('git', args, { cwd: root, env, maxBuffer: 64 * 1024 * 1024 });
  const names = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
    .toString('utf8').split('\0').filter(Boolean);
  const indexByFile = new Map();
  for (const { file, bytes } of readIndexSnapshots(root, env)) {
    const list = indexByFile.get(file);
    if (list) list.push(bytes);
    else indexByFile.set(file, [bytes]);
  }
  const findings = [];
  let binarySnapshots = 0;
  let snapshots = 0;
  const uniqueNames = [...new Set(names)];
  for (const file of uniqueNames) {
    const record = (result, source) => {
      snapshots++;
      binarySnapshots += Number(result.binary);
      findings.push(...result.findings.map(finding => ({ ...finding, source })));
    };
    let worktreeBytes = null;
    let worktreeResult = null;
    const absolute = path.join(root, file);
    if (fs.existsSync(absolute) && fs.lstatSync(absolute).isFile()) {
      worktreeBytes = fs.readFileSync(absolute);
      worktreeResult = inspectPublication(file, worktreeBytes);
      record(worktreeResult, 'worktree');
    }
    // A cleaned working copy must not hide a private value still staged for commit.
    for (const indexBytes of indexByFile.get(file) ?? []) {
      const indexResult = worktreeBytes && worktreeResult && indexBytes.equals(worktreeBytes)
        ? worktreeResult
        : inspectPublication(file, indexBytes);
      record(indexResult, 'index');
    }
  }
  return { files: uniqueNames.length, snapshots, binarySnapshots, findings };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = checkPublication(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
    for (const finding of result.findings) console.error(JSON.stringify(finding));
    console.log(JSON.stringify({ check: 'publication', status: result.findings.length ? 'failed' : 'passed',
      files: result.files, snapshots: result.snapshots, binarySnapshots: result.binarySnapshots }));
    process.exitCode = result.findings.length ? 1 : 0;
  } catch {
    console.error('Publication check could not read all candidate files or index entries.');
    process.exitCode = 1;
  }
}
