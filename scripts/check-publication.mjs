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

const PLAIN_ALPHA_NAME_RE = /^[A-Za-z]+$/;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildExternalUrlStripRe(owner) {
  if (owner) {
    return new RegExp(`https?://(?!(?:www\\.)?github\\.com/${escapeRegExp(owner)}/)[^\\s"'<>` + '`' + `)]+`, 'gi');
  }
  return /https?:\/\/(?!(?:www\.)?github\.com\/)[^\s"'<>`)]+/gi;
}

function buildStrictSiblingPattern(name) {
  const esc = escapeRegExp(name);
  return new RegExp(`(?<![A-Za-z0-9_.-])${esc}(?![A-Za-z0-9_(-]|\\.[A-Za-z0-9])`, 'i');
}

/**
 * Context-aware pattern for plain alphabetic sibling repository names: avoids false positives
 * on ordinary English/programming words while catching repo slugs, relative paths, and
 * Chinese/English project references in linear time.
 */
function buildContextSiblingPattern(name, owner) {
  const esc = escapeRegExp(name);
  const trailing = '(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])';
  const openZh = '(?:\\*\\*|[《「『"\'`（(\\u201c\\u2018])';
  const closeZh = '(?:\\*\\*|[》」』"\'`）)\\u201d\\u2019])';
  const openEn = '(?:\\*\\*|[`"\'(\\u201c\\u2018])';
  const closeEn = '(?:\\*\\*|[`"\'\\u201d\\u2019])';
  const ownerSlug = owner ? `${escapeRegExp(owner)}/${esc}(?:\\.git)?|` : '';
  const branches = [
    `(?<![A-Za-z0-9_.-])(?:(?:github|gitlab|gitee)\\.com|bitbucket\\.org|codeberg\\.org)[/:][A-Za-z0-9_.-]+/${esc}(?:\\.git)?${trailing}`,
    `(?<![A-Za-z0-9_.-])(?:${ownerSlug}(?:[A-Za-z0-9_.-]+/)?${esc}\\.git)${trailing}`,
    `(?<![A-Za-z0-9_.-])(?:\\.\\.?[\\\\/]|(?:projects?|repos?|workspace)[\\\\/])${esc}(?:\\.git)?${trailing}`,
    `(?:参考(?:项目|仓库|软件|应用|工具|实现|了)?|同级(?:项目|仓库|目录)?|本机(?:项目|仓库)?|隔壁(?:项目|仓库)?|借鉴了?|仿照了?|抄自|来自|类似|对标|(?:桌面|本地)应用|软件|项目|仓库)[ \\t]*(?:[:：][ \\t]*)?(?:${openZh}[ \\t]*)?${esc}${trailing}`,
    `(?<![A-Za-z0-9_.-])${esc}(?:${closeZh})?[ \\t]*(?:[（(][ \\t]*)?(?:(?:的[ \\t]*)?(?:(?:同级|参考|本机|隔壁)[ \\t]*)?(?:项目|仓库|软件|应用(?!到|于|至|在|了)|客户端|桌面端|服务端|代码库|源码|工程)|同级|参考)`,
    `[《「『][ \\t]*${esc}[ \\t]*[》」』]`,
    `\\b(?:sibling[ \\t]+(?:repo(?:sitory)?|project|app|codebase)|reference[ \\t]+(?:repo(?:sitory)?|project|app|codebase)|(?:repo(?:sitory)?|project|app|software|codebase)[ \\t]+(?:named|called)|from[ \\t]+(?:repo(?:sitory)?|project|app|codebase))(?::[ \\t]*|[ \\t]+)(?:${openEn})?${esc}${trailing}`,
    `(?<![A-Za-z0-9_.-])${esc}(?:${closeEn})?(?:['\\u2019]s)?(?:[ \\t]+(?:[（(][ \\t]*)?|（[ \\t]*)(?:(?:sibling|reference)[ \\t]+)?(?:repo(?:sitory)?|project|codebase|app|software|client)\\b`,
  ];
  return new RegExp(branches.join('|'), 'i');
}

export function buildSiblingRepoRules(names, { owner = '' } = {}) {
  const stripExternalUrls = buildExternalUrlStripRe(owner);
  const seen = new Set();
  const compiled = [];
  for (const raw of names ?? []) {
    const cleaned = String(raw ?? '').trim();
    const key = cleaned.toLowerCase();
    if (!cleaned || seen.has(key)) continue;
    seen.add(key);
    const pattern = PLAIN_ALPHA_NAME_RE.test(cleaned)
      ? buildContextSiblingPattern(cleaned, owner)
      : buildStrictSiblingPattern(cleaned);
    compiled.push({ category: 'sibling-repo', pattern, stripExternalUrls });
  }
  return compiled;
}

export function inspectPublication(file, bytes, { siblingRules = [] } = {}) {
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
      if (siblingRules.length > 0) {
        let strippedLine = null;
        for (const rule of siblingRules) {
          if (strippedLine === null) strippedLine = line.replace(rule.stripExternalUrls, ' ');
          if (rule.pattern.test(strippedLine)) {
            findings.push({ file, line: index + 1, category: rule.category });
            break;
          }
        }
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

function detectRepoOwner(root, env) {
  try {
    const remote = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString('utf8').trim();
    const match = /(?:github\.com|gitlab\.com|gitee\.com|bitbucket\.org|codeberg\.org)[/:]([A-Za-z0-9_.-]+)\/[A-Za-z0-9_.-]+(?:\.git)?$/i.exec(remote);
    if (match?.[1]) return match[1];
  } catch {
    // Non-git or no origin remote; fall through.
  }
  return '';
}

/**
 * Dynamically discover sibling repository directory names (entries containing `.git`) in the
 * repository's parent directory. When running inside a linked git worktree, resolves the parent
 * of `git rev-parse --git-common-dir` first and falls back to `path.dirname(root)`.
 */
export function discoverSiblingRepos(root, env = cleanGitEnv()) {
  const resolvedRoot = path.resolve(root);
  let canonicalRoot = resolvedRoot;
  try {
    const commonRaw = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: resolvedRoot,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString('utf8').trim();
    if (commonRaw) {
      const commonDir = path.resolve(resolvedRoot, commonRaw);
      if (path.basename(commonDir).toLowerCase() === '.git') {
        canonicalRoot = path.dirname(commonDir);
      }
    }
  } catch {
    // Fall back to path.dirname(root) when git metadata is unavailable.
  }
  const parentDir = path.dirname(canonicalRoot);
  if (!parentDir || parentDir === canonicalRoot || !fs.existsSync(parentDir)) return [];
  const selfNames = new Set([
    path.basename(resolvedRoot).toLowerCase(),
    path.basename(canonicalRoot).toLowerCase(),
  ]);
  const siblings = [];
  try {
    for (const entry of fs.readdirSync(parentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (selfNames.has(entry.name.toLowerCase())) continue;
      if (fs.existsSync(path.join(parentDir, entry.name, '.git'))) {
        siblings.push(entry.name);
      }
    }
  } catch {
    return [];
  }
  return siblings;
}

export function checkPublication(root, options = {}) {
  const env = cleanGitEnv();
  const git = args => execFileSync('git', args, { cwd: root, env, maxBuffer: 64 * 1024 * 1024 });
  const names = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
    .toString('utf8').split('\0').filter(Boolean);
  const siblingNames = options.siblingNames ?? discoverSiblingRepos(root, env);
  const owner = options.owner ?? detectRepoOwner(root, env);
  const siblingRules = buildSiblingRepoRules(siblingNames, { owner });
  const inspectOptions = { siblingRules };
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
      worktreeResult = inspectPublication(file, worktreeBytes, inspectOptions);
      record(worktreeResult, 'worktree');
    }
    // A cleaned working copy must not hide a private value still staged for commit.
    for (const indexBytes of indexByFile.get(file) ?? []) {
      const indexResult = worktreeBytes && worktreeResult && indexBytes.equals(worktreeBytes)
        ? worktreeResult
        : inspectPublication(file, indexBytes, inspectOptions);
      record(indexResult, 'index');
    }
  }
  return { files: uniqueNames.length, snapshots, binarySnapshots, siblingRepos: siblingNames.length, findings };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = checkPublication(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
    for (const finding of result.findings) console.error(JSON.stringify(finding));
    console.log(JSON.stringify({ check: 'publication', status: result.findings.length ? 'failed' : 'passed',
      files: result.files, snapshots: result.snapshots, binarySnapshots: result.binarySnapshots,
      siblingRepos: result.siblingRepos }));
    process.exitCode = result.findings.length ? 1 : 0;
  } catch {
    console.error('Publication check could not read all candidate files or index entries.');
    process.exitCode = 1;
  }
}
