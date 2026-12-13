import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Gen-2 zero-dependency documentation governance and mechanical freshness gate.
// Replaces the retired manual document-registry.json and GitBook glue with directory/naming
// invariants, full relative link & anchor verification, requirement/AT/POC traceability,
// stage-label hygiene, and 4 code-to-docs freshness guards.
const ignoredDirectories = new Set([
  '.git', 'node_modules', 'vendor', 'dist', 'build', 'target', '.cache',
]);

export const REQUIRED_ROOT_FILES = [
  'README.md',
  'README.en.md',
  'CHANGELOG.md',
  'AGENTS.md',
  'CLAUDE.md',
  'CONTRIBUTING.md',
  'DESIGN.md',
  'LESSONS.md',
  'REVIEW.md',
  'SECURITY.md',
];

export const ALLOWED_ROOT_MD_FILES = new Set(REQUIRED_ROOT_FILES);

export const REQUIRED_DOCS_FILES = [
  'docs/README.md',
  'docs/governance/documentation-policy.md',
  'docs/product/requirements.md',
  'docs/delivery/roadmap-and-acceptance.md',
  'docs/delivery/status.md',
  'docs/decisions/confirmed-decisions.md',
  'docs/design/architecture.md',
  'docs/design/interaction-and-workflows.md',
];

export const ALLOWED_DOCS_SUBDIRS = new Set([
  'assets',
  'decisions',
  'delivery',
  'design',
  'design-rules',
  'dev-rules',
  'evidence',
  'governance',
  'guides',
  'modules',
  'product',
  'product-rules',
  'reference',
  'research',
  'templates',
]);

export const ALLOWED_NESTED_DOCS_DIRS = new Set([
  'design/ui',
  'evidence/gate',
  'evidence/gate/screenshots',
]);

export const RETIRED_GOVERNANCE_FILES = [
  'docs/governance/document-registry.json',
  '.gitbook.yaml',
  'docs/SUMMARY.md',
];

const KEBAB_MD_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const ALLOWED_GITHUB_MD_RE = /^\.github\/(?:PULL_REQUEST_TEMPLATE\.md|ISSUE_TEMPLATE\/[a-z0-9]+(?:-[a-z0-9]+)*\.md)$/;
const IMAGE_ASSET_RE = /\.(?:png|jpe?g|webp|svg|gif)$/i;
const EMOJI_RE = /\p{Extended_Pictographic}/u;

// Stage names are "M" plus a sequence number (M1, M2, …; no M0, no letter suffixes, unrelated to PR numbers).
export function parseStage(name) {
  const match = typeof name === 'string' ? /^[Mm]([1-9]\d*)$/.exec(name) : null;
  return match ? Number(match[1]) : null;
}

export function compareStages(a, b) {
  const [left, right] = [parseStage(a), parseStage(b)];
  return left === null || right === null ? NaN : left - right;
}

// Stage labels (documentation policy 8.3): documents and code say what is implemented and what is next, not which stage it came from.
// The optional letter still catches retired names such as m1b; the lookarounds keep file formats (m4a, m4v), m3u8 and the like out of the match.
const stageLabel = /(?<![A-Za-z0-9])[Mm](\d+)([a-z]?)(?![A-Za-z0-9])/g;
// A GitHub advisory id (GHSA-xxxx-xxxx-xxxx) can hold a group like m249 that only looks like a stage label.
const advisoryId = /GHSA(?:-[0-9a-z]{4}){3}/gi;
const formatNames = new Set(['m4a', 'm4b', 'm4p', 'm4r', 'm4v']);
// Fixed archive links (documentation policy 8.2) point at paths of files that only exist in history, so their paths may carry labels.
const archiveLink = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:tree|blob)\/[0-9a-f]{7,40}\/[^\s)>\]]*/g;

/** Labels of stages other than an optional currentStage, with their line numbers. */
export function stageLabels(text, currentStage = null) {
  const found = [];
  const current = currentStage ? String(currentStage).toLowerCase() : null;
  text.split(/\r?\n/).forEach((line, index) => {
    // SVG path data (d="M13 5H9...") starts with an M command that only looks like a stage label.
    for (const match of line.replace(archiveLink, '').replace(advisoryId, '').replace(/(?<![A-Za-z0-9])d="[^"]*"/g, '').matchAll(stageLabel)) {
      const label = match[0].toLowerCase();
      if ((current && label === current) || formatNames.has(label)) continue;
      found.push({ label: match[0], line: index + 1 });
    }
  });
  return found;
}

export function stageLabelMarkdownErrors(markdown, currentStage = null) {
  const errors = [];
  for (const [relative, content] of markdown) {
    for (const { label, line } of stageLabels(content, currentStage)) {
      errors.push(`${relative}:${line}: stage label ${label} (documentation policy 8.3)`);
    }
  }
  return errors;
}

// The same rule for comments, test names, configuration and scripts. The checker and its counterexamples have to spell labels out.
const codeRoots = ['apps', 'packages', 'plugins', 'tests', 'scripts', '.github', '.githooks'];
const codeFiles = /\.(?:ts|tsx|mjs|cjs|js|css|yml|yaml|json|py|sh)$/i;
const codeIgnored = new Set(['node_modules', 'dist', 'out', '.vite', 'coverage']);
const labelCheckers = new Set(['scripts/check-docs.mjs', 'scripts/check-docs.test.mjs']);

export function stageLabelCodeErrors(root, currentStage = null) {
  const errors = [];
  const visit = (relative) => {
    const file = path.join(root, relative);
    if (!fs.existsSync(file)) return;
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) if (!codeIgnored.has(name)) visit(`${relative}/${name}`);
    } else if (codeFiles.test(relative) && !labelCheckers.has(relative) && stat.size < 2_000_000) {
      for (const { label, line } of stageLabels(fs.readFileSync(file, 'utf8'), currentStage)) {
        errors.push(`${relative}:${line}: stage label ${label} (documentation policy 8.3)`);
      }
    }
  };
  for (const entry of codeRoots) visit(entry);
  for (const name of fs.readdirSync(root)) if (codeFiles.test(name) && fs.statSync(path.join(root, name)).isFile()) visit(name);
  return errors;
}

function outside(root, target) {
  const relative = path.relative(root, target);
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

export function withoutCode(markdown) {
  let fence = null;
  return markdown.split(/\r?\n/).map((line) => {
    const opening = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (!fence && opening) {
      fence = opening[1];
      return '';
    }
    if (fence) {
      const closing = line.trim();
      if (closing[0] === fence[0] && closing.length >= fence.length
          && [...closing].every((char) => char === fence[0])) fence = null;
      return '';
    }
    return line;
  }).join('\n');
}

export function anchors(markdown) {
  const result = new Set();
  const occurrences = new Map();
  const content = withoutCode(markdown);
  for (const match of content.matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const slug = match[1]
      .replace(/<[^>]*>/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, '')
      .replace(/\s/g, '-');
    const count = occurrences.get(slug) ?? 0;
    occurrences.set(slug, count + 1);
    result.add(count ? `${slug}-${count}` : slug);
  }
  for (const match of content.matchAll(/<(?:a|h[1-6])\b[^>]*\bid=["']([^"']+)["'][^>]*>/gi)) {
    result.add(match[1]);
  }
  return result;
}

function tableIds(markdown, pattern) {
  return [...markdown.matchAll(new RegExp(`^\\|\\s*(${pattern})\\s*\\|`, 'gm'))]
    .map((match) => match[1]);
}

function section(markdown, start, end, errors, label) {
  const from = markdown.indexOf(start);
  const to = from < 0 ? -1 : markdown.indexOf(end, from + start.length);
  if (from < 0 || to < 0) {
    errors.push(`${label}: missing required section boundaries`);
    return '';
  }
  return markdown.slice(from, to);
}

/** Gen-2 structural governance: required files, retired legacy files, allowed docs subdirs, and naming rules. */
export function validateDocsLayout(root, markdown, {
  requiredRootFiles = REQUIRED_ROOT_FILES,
  allowedRootMdFiles = ALLOWED_ROOT_MD_FILES,
  requiredDocsFiles = REQUIRED_DOCS_FILES,
  allowedDocsSubdirs = ALLOWED_DOCS_SUBDIRS,
  allowedNestedDocsDirs = ALLOWED_NESTED_DOCS_DIRS,
  retiredFiles = RETIRED_GOVERNANCE_FILES,
} = {}) {
  const errors = [];
  for (const retired of retiredFiles) {
    if (markdown.has(retired) || fs.existsSync(path.join(root, retired))) {
      errors.push(`${retired}: retired Gen-1 / GitBook governance artifact must not exist`);
    }
  }
  for (const required of [...requiredRootFiles, ...requiredDocsFiles]) {
    if (!markdown.has(required)) {
      errors.push(`Missing required documentation file: ${required}`);
    }
  }

  const docsDir = path.join(root, 'docs');
  if (fs.existsSync(docsDir) && fs.statSync(docsDir).isDirectory()) {
    for (const entry of fs.readdirSync(docsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!allowedDocsSubdirs.has(entry.name)) {
        errors.push(`docs/${entry.name}: directory is not in ALLOWED_DOCS_SUBDIRS`);
        continue;
      }
      const subPath = path.join(docsDir, entry.name);
      for (const child of fs.readdirSync(subPath, { withFileTypes: true })) {
        if (!child.isDirectory()) continue;
        const nestedRel = `${entry.name}/${child.name}`;
        if (!allowedNestedDocsDirs.has(nestedRel)) {
          errors.push(`docs/${nestedRel}: nested directory is not in ALLOWED_NESTED_DOCS_DIRS`);
        }
      }
    }
  }

  for (const relative of markdown.keys()) {
    if (!relative.includes('/')) {
      if (!allowedRootMdFiles.has(relative)) {
        errors.push(`${relative}: unexpected root Markdown file (allowed: ${[...allowedRootMdFiles].sort().join(', ')})`);
      }
      continue;
    }
    if (relative.startsWith('.github/')) {
      if (!ALLOWED_GITHUB_MD_RE.test(relative)) {
        errors.push(`${relative}: unsupported Markdown path under .github/`);
      }
      continue;
    }
    if (relative.startsWith('docs/')) {
      if (relative === 'docs/README.md') continue;
      const insideDocs = relative.slice('docs/'.length);
      const parts = insideDocs.split('/');
      if (parts.length < 2) {
        errors.push(`${relative}: only docs/README.md is allowed directly inside docs/`);
        continue;
      }
      const topSubdir = parts[0];
      const fileName = parts[parts.length - 1];
      const relDir = parts.slice(0, -1).join('/');
      if (!allowedDocsSubdirs.has(topSubdir)) {
        errors.push(`${relative}: docs/${topSubdir} is not in ALLOWED_DOCS_SUBDIRS`);
      } else if (parts.length > 2 && !allowedNestedDocsDirs.has(relDir)) {
        errors.push(`${relative}: docs/${relDir} is not in ALLOWED_NESTED_DOCS_DIRS`);
      }
      const isAllowedSpecial = fileName === 'README.md'
        || (relative === 'docs/design-rules/DESIGN.md');
      if (!isAllowedSpecial && !KEBAB_MD_RE.test(fileName)) {
        errors.push(`${relative}: docs Markdown filenames must be lowercase kebab-case (or README.md)`);
      }
      continue;
    }
    errors.push(`${relative}: unexpected Markdown location outside root, .github/, or docs/`);
  }

  return errors;
}

function parseSemver(raw) {
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(raw ?? ''));
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: match[3] !== undefined ? Number(match[3]) : null,
    raw: match[0],
  };
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function verifyToolMentions(file, text, toolName, regex, locked, { requireMinor = false } = {}) {
  const errors = [];
  const matches = [...text.matchAll(regex)];
  if (matches.length === 0) {
    errors.push(`${file}: missing ${toolName} version mention (expected locked ${locked.raw})`);
    return errors;
  }
  for (const match of matches) {
    const major = Number(match[1]);
    const minor = match[2] !== undefined ? Number(match[2]) : null;
    const patch = match[3] !== undefined ? Number(match[3]) : null;
    if (major !== locked.major) {
      errors.push(`${file}: ${toolName} version ${match[0]} does not match locked ${locked.raw}`);
      continue;
    }
    if (requireMinor && minor === null) {
      errors.push(`${file}: ${toolName} version ${match[0]} must specify locked major.minor (${locked.major}.${locked.minor})`);
      continue;
    }
    if (minor !== null && minor !== locked.minor) {
      errors.push(`${file}: ${toolName} version ${match[0]} does not match locked ${locked.raw}`);
      continue;
    }
    if (patch !== null && locked.patch !== null && patch !== locked.patch) {
      errors.push(`${file}: ${toolName} version ${match[0]} does not match locked ${locked.raw}`);
    }
  }
  return errors;
}

/**
 * Guard 1 — Toolchain Lockfile Parity:
 * Reads `.node-version`, root `package.json` (`packageManager` pnpm), and `apps/desktop/package.json`
 * (`electron` / `react`), and verifies `README.md` and `README.en.md` match the locked major/minor versions.
 */
export function checkToolchainParity(root, markdown) {
  const errors = [];
  const nodeVersionPath = path.join(root, '.node-version');
  const rootPkg = readJsonSafe(path.join(root, 'package.json'));
  const desktopPkg = readJsonSafe(path.join(root, 'apps/desktop/package.json'));

  const nodeLocked = fs.existsSync(nodeVersionPath)
    ? parseSemver(fs.readFileSync(nodeVersionPath, 'utf8').trim())
    : null;
  const pnpmMatch = /^pnpm@(\d+\.\d+\.\d+)/.exec(String(rootPkg?.packageManager ?? ''));
  const pnpmLocked = pnpmMatch ? parseSemver(pnpmMatch[1]) : null;
  const electronLocked = parseSemver(desktopPkg?.devDependencies?.electron ?? desktopPkg?.dependencies?.electron);
  const reactLocked = parseSemver(desktopPkg?.dependencies?.react ?? rootPkg?.devDependencies?.react);

  if (!nodeLocked) errors.push('Toolchain guard: cannot parse .node-version');
  if (!pnpmLocked) errors.push('Toolchain guard: cannot parse packageManager pnpm version from package.json');
  if (!electronLocked) errors.push('Toolchain guard: cannot parse electron version from apps/desktop/package.json');
  if (!reactLocked) errors.push('Toolchain guard: cannot parse react version from apps/desktop/package.json');
  if (errors.length > 0) return errors;

  const readmeFiles = ['README.md', 'README.en.md'].filter((name) => markdown.has(name));
  for (const file of readmeFiles) {
    const text = markdown.get(file);
    errors.push(
      ...verifyToolMentions(file, text, 'Node.js', /(?<![A-Za-z0-9])Node(?:\.js)?[_\s]+(\d+)\.(\d+)(?:\.(\d+))?(?![0-9])/g, nodeLocked, { requireMinor: true }),
      ...verifyToolMentions(file, text, 'pnpm', /(?<![A-Za-z0-9])pnpm(?:[_\s]+|@)(\d+)\.(\d+)(?:\.(\d+))?(?![0-9])/g, pnpmLocked, { requireMinor: true }),
      ...verifyToolMentions(file, text, 'Electron', /(?<![A-Za-z0-9])Electron[_\s]+(\d+)(?:\.(\d+)(?:\.(\d+))?)?(?![0-9])/g, electronLocked),
      ...verifyToolMentions(file, text, 'React', /(?<![A-Za-z0-9])React[_\s]+(\d+)(?:\.(\d+)(?:\.(\d+))?)?(?![0-9])/g, reactLocked),
    );
  }
  return errors;
}

/**
 * Guard 2 — DB Schema Version Guard:
 * Parses `PRODUCT_SCHEMA_VERSION` from `packages/storage-drizzle/src/sql.ts` and asserts:
 * - Technical status docs (`docs/delivery/status.md`, `docs/README.md`) declare `Schema vN` / `SQLite vN` matching the live constant.
 * - User-facing `README.md` / `README.en.md` are NOT forced to carry raw internal schema jargon,
 *   but fail closed if they ever mention a stale or mismatched `Schema vN` / `SQLite vN`.
 */
export function checkSchemaVersionParity(root, markdown) {
  const errors = [];
  const sqlPath = path.join(root, 'packages/storage-drizzle/src/sql.ts');
  if (!fs.existsSync(sqlPath)) {
    return ['Schema guard: missing packages/storage-drizzle/src/sql.ts'];
  }
  const sqlSource = fs.readFileSync(sqlPath, 'utf8');
  const constMatch = /export\s+const\s+PRODUCT_SCHEMA_VERSION\s*=\s*(\d+)\s*;/.exec(sqlSource);
  if (!constMatch) {
    return ['Schema guard: cannot parse PRODUCT_SCHEMA_VERSION from packages/storage-drizzle/src/sql.ts'];
  }
  const liveVersion = Number(constMatch[1]);
  const schemaRe = /(?<![A-Za-z0-9])(?:Schema|SQLite)[_\s]+v(\d+)\b/gi;

  // Positive presence + exact match required in technical status docs (when present in repo/fixture).
  const requiredDocs = ['docs/delivery/status.md', 'docs/README.md'].filter((name) => markdown.has(name));
  for (const file of requiredDocs) {
    const text = markdown.get(file);
    const mentions = [...text.matchAll(schemaRe)];
    if (mentions.length === 0) {
      errors.push(`${file}: missing Schema v${liveVersion} / SQLite v${liveVersion} mention`);
      continue;
    }
    for (const match of mentions) {
      const mentioned = Number(match[1]);
      if (mentioned !== liveVersion) {
        errors.push(`${file}: "${match[0]}" does not match live PRODUCT_SCHEMA_VERSION=${liveVersion} in packages/storage-drizzle/src/sql.ts`);
      }
    }
  }

  // User-facing READMEs: fail closed on any wrong/stale Schema vN / SQLite vN mention.
  const readmeFiles = ['README.md', 'README.en.md'].filter((name) => markdown.has(name));
  for (const file of readmeFiles) {
    const text = markdown.get(file);
    for (const match of text.matchAll(schemaRe)) {
      const mentioned = Number(match[1]);
      if (mentioned !== liveVersion) {
        errors.push(`${file}: "${match[0]}" does not match live PRODUCT_SCHEMA_VERSION=${liveVersion} in packages/storage-drizzle/src/sql.ts`);
      }
    }
  }
  return errors;
}

/** Collect all workspace package names and declared dependency names across root, apps/*, packages/*, plugins/*. */
export function collectWorkspacePackages(root) {
  const declared = new Set();
  const manifestPaths = [path.join(root, 'package.json')];
  for (const group of ['apps', 'packages', 'plugins']) {
    const dir = path.join(root, group);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = path.join(dir, entry.name, 'package.json');
      if (fs.existsSync(pkgPath)) manifestPaths.push(pkgPath);
    }
  }
  for (const pkgPath of manifestPaths) {
    const pkg = readJsonSafe(pkgPath);
    if (!pkg) continue;
    if (typeof pkg.name === 'string' && pkg.name.trim()) declared.add(pkg.name.trim());
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const dep of Object.keys(pkg[field] ?? {})) declared.add(dep);
    }
  }
  return declared;
}

// Active stack tokens and common ghost/retired package aliases verified against workspace package.json manifests.
const STACK_ALIAS_RULES = [
  { label: 'Electron', pkg: 'electron', re: /\bElectron\b/ },
  { label: 'React', pkg: 'react', re: /\bReact\b/ },
  { label: 'TypeScript', pkg: 'typescript', re: /\bTypeScript\b/ },
  { label: 'Vitest', pkg: 'vitest', re: /\bVitest\b/ },
  { label: 'knip', pkg: 'knip', re: /`knip`/ },
  { label: 'Tiptap', pkg: '@tiptap/core', re: /\bTiptap\b/ },
  { label: 'CodeMirror', pkg: '@codemirror/view', re: /\bCodeMirror\b/ },
  { label: 'PDF.js', pkg: 'pdfjs-dist', re: /\bPDF\.js\b/ },
  { label: 'JASSUB', pkg: 'jassub', re: /\bJASSUB\b/ },
  { label: 'KaTeX', pkg: 'katex', re: /\bKaTeX\b/ },
  { label: 'Mermaid', pkg: 'mermaid', re: /\bMermaid\b/ },
  { label: 'PrismJS', pkg: 'prismjs', re: /\bPrismJS\b/ },
  { label: 'danmaku', pkg: 'danmaku', re: /`danmaku`/ },
  { label: 'dockview-react', pkg: 'dockview-react', re: /\bdockview-react\b/ },
  { label: 'd3-hierarchy', pkg: 'd3-hierarchy', re: /\bd3-hierarchy\b/ },
  { label: 'sqlite-vec', pkg: 'sqlite-vec', re: /\bsqlite-vec\b/ },
  { label: 'sherpa-onnx', pkg: 'sherpa-onnx-node', re: /\bsherpa-onnx(?:-node)?\b/ },
  { label: 'better-sqlite3', pkg: 'better-sqlite3', re: /\bbetter-sqlite3\b/ },
  { label: 'drizzle-orm', pkg: 'drizzle-orm', re: /\bdrizzle-orm\b/ },
  { label: 'electron-updater', pkg: 'electron-updater', re: /\belectron-updater\b/ },
  { label: 'electron-builder', pkg: 'electron-builder', re: /\belectron-builder\b/ },
  { label: 'webtorrent', pkg: 'webtorrent', re: /\bwebtorrent\b/i },
  // Retired / ghost stack sentinels (must not appear in active README sections unless actually installed):
  { label: 'epubjs', pkg: 'epubjs', re: /\bepub\.?js\b/i },
  { label: 'foliate-js', pkg: 'foliate-js', re: /\bfoliate-js\b/i },
  { label: 'monaco-editor', pkg: 'monaco-editor', re: /\bmonaco-editor\b/i },
  { label: 'ctranslate2', pkg: 'ctranslate2', re: /\bctranslate2\b/i },
  { label: 'typeorm', pkg: 'typeorm', re: /\btypeorm\b/i },
  { label: 'sequelize', pkg: 'sequelize', re: /\bsequelize\b/i },
  { label: 'prisma', pkg: 'prisma', re: /\bprisma\b/i },
  { label: 'redux', pkg: 'redux', re: /\bredux\b/i },
  { label: 'zustand', pkg: 'zustand', re: /\bzustand\b/i },
  { label: 'mobx', pkg: 'mobx', re: /\bmobx\b/i },
];

const PLANNED_LINE_RE = /规划中|\bPlanned\b/i;
const SCOPED_PKG_RE = /(?<![A-Za-z0-9_.-])(@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*)/g;

/**
 * Guard 3 — Anti-Ghost-Dep Guard:
 * Verifies every scoped npm package and active stack library mentioned in `README.md` / `README.en.md`
 * (outside explicit Planned rows) exists in workspace `package.json` manifests.
 */
export function checkActiveStackDeps(root, markdown) {
  const declared = collectWorkspacePackages(root);
  if (declared.size === 0) {
    return ['Anti-ghost-dep guard: no workspace package.json manifests found'];
  }
  const errors = [];
  const readmeFiles = ['README.md', 'README.en.md'].filter((name) => markdown.has(name));
  for (const file of readmeFiles) {
    const text = markdown.get(file);
    const activeLines = text.split(/\r?\n/).filter((line) => !PLANNED_LINE_RE.test(line));
    const activeText = activeLines.join('\n');
    const withoutUrls = activeText.replace(/https?:\/\/[^\s)"'>]+/gi, ' ');

    const seenScoped = new Set();
    for (const match of withoutUrls.matchAll(SCOPED_PKG_RE)) {
      const pkgName = match[1];
      if (seenScoped.has(pkgName)) continue;
      seenScoped.add(pkgName);
      if (!declared.has(pkgName)) {
        errors.push(`${file}: scoped package "${pkgName}" is not declared in any workspace package.json`);
      }
    }

    const proseOnly = withoutCode(activeText).replace(/https?:\/\/[^\s)"'>]+/gi, ' ');
    for (const rule of STACK_ALIAS_RULES) {
      if (rule.re.test(proseOnly) && !declared.has(rule.pkg)) {
        errors.push(`${file}: active stack reference "${rule.label}" requires package "${rule.pkg}" in workspace package.json`);
      }
    }
  }
  return errors;
}

function extractAssetRefs(markdown) {
  const assets = new Set();
  const clean = withoutCode(markdown);
  for (const match of clean.matchAll(/!\[[^\]\n]*\]\((?:\.\/)?(docs\/assets\/[^\s)"']+)\)/g)) {
    assets.add(match[1]);
  }
  for (const match of clean.matchAll(/\b(?:src|srcset)=["'](?:\.\/)?(docs\/assets\/[^"'\s]+)["']/gi)) {
    assets.add(match[1]);
  }
  return assets;
}

function collectHeadings(markdown, level) {
  const prefix = '#'.repeat(level);
  const re = new RegExp(`^ {0,3}${prefix}\\s+(.+?)\\s*#*\\s*$`, 'gm');
  return [...withoutCode(markdown).matchAll(re)].map((m) => m[1].trim());
}

/**
 * Guard 4 — Bilingual README.md <-> README.en.md Parity Guard:
 * Verifies identical H2/H3 heading counts, no decorative heading emojis, mutual switcher links,
 * identical on-disk `docs/assets/*` image set, and `(zh-CN)` markers on all Chinese-only `docs/` links in `README.en.md`.
 */
export function checkBilingualReadmeParity(root, markdown, { requireEnglish = false } = {}) {
  const errors = [];
  const zh = markdown.get('README.md');
  const en = markdown.get('README.en.md');
  if (!zh) return errors;

  // Always check README.md headings have no decorative emojis and its docs/assets refs match disk.
  for (const [file, content] of [['README.md', zh], ...(en ? [['README.en.md', en]] : [])]) {
    for (const level of [1, 2, 3]) {
      for (const heading of collectHeadings(content, level)) {
        if (EMOJI_RE.test(heading)) {
          errors.push(`${file}: decorative emoji is not allowed in heading "${heading}"`);
        }
      }
    }
  }

  if (!en) {
    if (requireEnglish) errors.push('Missing required bilingual mirror: README.en.md');
    return errors;
  }

  const zhH2 = collectHeadings(zh, 2);
  const enH2 = collectHeadings(en, 2);
  if (zhH2.length !== enH2.length) {
    errors.push(`Bilingual parity: README.md has ${zhH2.length} H2 headings but README.en.md has ${enH2.length}`);
  }
  const zhH3 = collectHeadings(zh, 3);
  const enH3 = collectHeadings(en, 3);
  if (zhH3.length !== enH3.length) {
    errors.push(`Bilingual parity: README.md has ${zhH3.length} H3 headings but README.en.md has ${enH3.length}`);
  }

  const zhNoCode = withoutCode(zh);
  const enNoCode = withoutCode(en);
  if (!/\[[^\]\n]+\]\((?:\.\/)?README\.en\.md(?:#[^)]*)?\)/.test(zhNoCode)) {
    errors.push('Bilingual parity: README.md must contain a switcher link to README.en.md');
  }
  if (!/\[[^\]\n]+\]\((?:\.\/)?README\.md(?:#[^)]*)?\)/.test(enNoCode)) {
    errors.push('Bilingual parity: README.en.md must contain a switcher link to README.md');
  }

  // On-disk docs/assets/* image set must match both README.md and README.en.md identically.
  const assetsDir = path.join(root, 'docs/assets');
  const onDiskAssets = new Set();
  if (fs.existsSync(assetsDir) && fs.statSync(assetsDir).isDirectory()) {
    for (const entry of fs.readdirSync(assetsDir, { withFileTypes: true })) {
      if (entry.isFile() && IMAGE_ASSET_RE.test(entry.name)) {
        onDiskAssets.add(`docs/assets/${entry.name}`);
      }
    }
  }
  const zhAssets = extractAssetRefs(zh);
  const enAssets = extractAssetRefs(en);
  for (const img of onDiskAssets) {
    if (!zhAssets.has(img)) errors.push(`Bilingual parity: on-disk asset ${img} is not referenced in README.md`);
    if (!enAssets.has(img)) errors.push(`Bilingual parity: on-disk asset ${img} is not referenced in README.en.md`);
  }
  for (const img of zhAssets) {
    if (!onDiskAssets.has(img)) errors.push(`Bilingual parity: README.md references missing asset ${img}`);
    if (!enAssets.has(img)) errors.push(`Bilingual parity: asset ${img} referenced in README.md is missing from README.en.md`);
  }
  for (const img of enAssets) {
    if (!onDiskAssets.has(img)) errors.push(`Bilingual parity: README.en.md references missing asset ${img}`);
    if (!zhAssets.has(img)) errors.push(`Bilingual parity: asset ${img} referenced in README.en.md is missing from README.md`);
  }

  // Every README.en.md link to a Chinese-only docs/ file must carry a (zh-CN) marker.
  const enClean = enNoCode.replace(/`[^`\n]+`/g, '');
  const linkRe = /(?<!!)\[([^\]\n]+)\]\((<[^>\n]+>|[^\s)]+)(?:\s+["'][^\n]*?["'])?\)/g;
  for (const match of enClean.matchAll(linkRe)) {
    const label = match[1];
    const rawHref = match[2].replace(/^<|>$/g, '');
    const normalized = rawHref.replace(/^\.\//, '');
    if (!normalized.startsWith('docs/')) continue;
    const targetPath = normalized.split('#')[0].split('?')[0];
    if (targetPath.startsWith('docs/assets/') || targetPath.endsWith('.en.md')) continue;
    const afterLink = enClean.slice(match.index + match[0].length, match.index + match[0].length + 20);
    if (!label.includes('(zh-CN)') && !/^\s*\(zh-CN\)/.test(afterLink)) {
      errors.push(`README.en.md: link to Chinese-only doc "${rawHref}" must include a (zh-CN) marker`);
    }
  }

  return errors;
}

export function validateRepository(directory, { requireEnglishReadme = true } = {}) {
  const root = fs.realpathSync(directory);
  const errors = [];
  const markdown = new Map();
  function scan(folder) {
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      const absolute = path.join(folder, item.name);
      if (item.isSymbolicLink()) {
        if (item.name.endsWith('.md')) errors.push(`${absolute}: symlink Markdown is not supported`);
      } else if (item.isDirectory()) {
        if (!ignoredDirectories.has(item.name)) scan(absolute);
      } else if (/\.md$/i.test(item.name)) {
        const relative = path.relative(root, absolute).split(path.sep).join('/');
        markdown.set(relative, fs.readFileSync(absolute, 'utf8'));
      }
    }
  }
  scan(root);

  errors.push(...validateDocsLayout(root, markdown));
  errors.push(...stageLabelMarkdownErrors(markdown));
  errors.push(...stageLabelCodeErrors(root));
  if ((markdown.get('CLAUDE.md') ?? '').trim() !== '@AGENTS.md') {
    errors.push('CLAUDE.md must contain only @AGENTS.md');
  }

  const anchorSets = new Map([...markdown].map(([name, value]) => [name, anchors(value)]));
  let localLinks = 0;
  for (const [relative, content] of markdown) {
    const clean = withoutCode(content).replace(/`[^`\n]+`/g, '');
    const links = [
      ...[...clean.matchAll(/!?\[[^\]\n]*\]\((<[^>\n]+>|[^\s)]+)(?:\s+["'][^\n]*?["'])?\)/g)].map((m) => m[1]),
      ...[...clean.matchAll(/^ {0,3}\[[^\]\n]+\]:\s*(<[^>\n]+>|\S+)/gm)].map((m) => m[1]),
      ...[...clean.matchAll(/<(?:img|source)\b[^>]*\b(?:src|srcset)=["']([^"'\s]+)["']/gi)].map((m) => m[1]),
    ];
    for (let href of links) {
      href = href.replace(/^<|>$/g, '');
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) continue;
      localLinks++;
      let decoded;
      try { decoded = decodeURIComponent(href); }
      catch { errors.push(`${relative}: malformed link ${href}`); continue; }
      const hash = decoded.indexOf('#');
      const file = (hash < 0 ? decoded : decoded.slice(0, hash)).split('?')[0];
      const fragment = hash < 0 ? '' : decoded.slice(hash + 1);
      if (file.startsWith('/') || file.includes('\\')) {
        errors.push(`${relative}: use repository-relative forward-slash link ${href}`);
        continue;
      }
      const destination = path.resolve(root, path.dirname(relative), file || path.basename(relative));
      if (outside(root, destination) || !fs.existsSync(destination)) {
        errors.push(`${relative}: broken or escaping local link ${href}`);
        continue;
      }
      if (outside(root, fs.realpathSync(destination))) {
        errors.push(`${relative}: link resolves outside repository ${href}`);
        continue;
      }
      const target = path.relative(root, destination).split(path.sep).join('/');
      if (/\.md$/i.test(target) && !markdown.has(target)) errors.push(`${relative}: Markdown path casing differs ${href}`);
      if (fragment && anchorSets.has(target) && !anchorSets.get(target).has(fragment)) {
        errors.push(`${relative}: missing anchor ${href}`);
      }
    }
  }

  // 4 mechanical freshness guards
  errors.push(...checkToolchainParity(root, markdown));
  errors.push(...checkSchemaVersionParity(root, markdown));
  errors.push(...checkActiveStackDeps(root, markdown));
  errors.push(...checkBilingualReadmeParity(root, markdown, { requireEnglish: requireEnglishReadme }));

  const requirements = markdown.get('docs/product/requirements.md') ?? '';
  const roadmap = markdown.get('docs/delivery/roadmap-and-acceptance.md') ?? '';
  const requirementIds = tableIds(requirements, '[A-Z]+-\\d+');
  const acceptance = section(roadmap, '## 5. 验收用例', '## 6. 需求追踪矩阵', errors, 'Acceptance definitions');
  const traceability = section(roadmap, '## 6. 需求追踪矩阵', '## 7. 质量检查', errors, 'Traceability matrix');
  const proof = section(roadmap, '## 3. 验证任务（POC）', '### 3.1 ', errors, 'POC definitions');
  const acceptanceIds = tableIds(acceptance, 'AT-\\d+');
  const proofIds = tableIds(proof, 'POC-\\d+');
  const tracedIds = tableIds(traceability, '[A-Z]+-\\d+');
  for (const [label, ids] of [
    ['requirements', requirementIds], ['AT definitions', acceptanceIds],
    ['POC definitions', proofIds], ['traceability', tracedIds],
  ]) {
    if (!ids.length) errors.push(`No ${label} found`);
    const seen = new Set();
    for (const id of ids) {
      if (seen.has(id)) errors.push(`Duplicate ${label} ID: ${id}`);
      seen.add(id);
    }
  }
  for (const id of requirementIds) if (!tracedIds.includes(id)) errors.push(`Requirement missing from traceability: ${id}`);
  for (const id of tracedIds) if (!requirementIds.includes(id)) errors.push(`Unknown requirement in traceability: ${id}`);
  for (const line of traceability.split('\n')) {
    if (!/^\|\s*[A-Z]+-\d+\s*\|/.test(line)) continue;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== 4 || !cells[1] || !cells[3] || !/AT-\d+/.test(cells[2] ?? '')) {
      errors.push(`Incomplete traceability row: ${line}`);
    }
  }
  const definitions = new Set([...acceptanceIds, ...proofIds]);
  for (const [relative, content] of markdown) {
    for (const id of new Set(withoutCode(content).match(/\b(?:AT|POC)-\d+\b/g) ?? [])) {
      if (!definitions.has(id)) errors.push(`${relative}: Unknown AT/POC reference ${id}`);
    }
  }
  const trackedProofs = tableIds(markdown.get('docs/delivery/status.md') ?? '', 'POC-\\d+');
  for (const id of proofIds) if (!trackedProofs.includes(id)) errors.push(`POC missing from execution status: ${id}`);
  for (const id of trackedProofs) if (!proofIds.includes(id)) errors.push(`Unknown POC in execution status: ${id}`);

  return {
    errors,
    stats: {
      documents: markdown.size, localLinks, requirements: requirementIds.length,
      acceptanceCases: acceptanceIds.length, proofs: proofIds.length,
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = validateRepository(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
    for (const error of result.errors) console.error(`ERROR ${error}`);
    console.log(JSON.stringify({ status: result.errors.length ? 'failed' : 'passed', ...result.stats }));
    process.exitCode = result.errors.length ? 1 : 0;
  } catch (error) {
    console.error(`ERROR ${error.message}`);
    process.exitCode = 1;
  }
}
