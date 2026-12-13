import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import {
  ALLOWED_DOCS_SUBDIRS,
  REQUIRED_DOCS_FILES,
  REQUIRED_ROOT_FILES,
  checkActiveStackDeps,
  checkBilingualReadmeParity,
  checkSchemaVersionParity,
  checkToolchainParity,
  compareStages,
  parseStage,
  stageLabelCodeErrors,
  stageLabelMarkdownErrors,
  stageLabels,
  validateDocsLayout,
} from "./check-docs.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

test("stages compare by number and reject m0 or letter suffixes", () => {
  assert.ok(compareStages("m10", "m9") > 0);
  assert.ok(compareStages("m2", "m10") < 0);
  assert.equal(compareStages("m5", "m5"), 0);
  assert.equal(parseStage("m12"), 12);
  assert.equal(parseStage("M12"), 12);
  assert.equal(compareStages("M9", "m9"), 0);
  assert.equal(parseStage("m"), null);
  assert.equal(parseStage("stage3"), null);
  for (const name of ["m0", "m1a", "m1b", "m01"]) assert.equal(parseStage(name), null, name);
  assert.ok(Number.isNaN(compareStages("m2", "m1b")));
});

test("a label of an earlier stage is an error anywhere in a document", () => {
  const found = stageLabels("The M0 prototype and the m1b reader, in H-M2-01 and docs/evidence/m2/.", "m5");
  assert.deepEqual(found.map((entry) => entry.label), ["M0", "m1b", "M2", "m2"]);
  assert.equal(found[0].line, 1);
  // After stage numbering retired (currentStage = null), every stage label is rejected.
  assert.deepEqual(stageLabels("M5 and m13 are retired stage labels.", null).map((e) => e.label), ["M5", "m13"]);
});

test("the current stage's name, file formats and similar names are not labels", () => {
  assert.deepEqual(stageLabels("M5 is the current stage; m5 too. Audio is m4a or m4v, playlists m3u8, transport streams m2ts, M4A.", "m5"), []);
});

test("SVG path data is not a label, but the same letters elsewhere on the line still are", () => {
  assert.deepEqual(stageLabels('<path d="M13 5H9a5 5 0 0 0-5 5v4" stroke="x" />', "m5"), []);
  assert.deepEqual(stageLabels('<path d="M13 5H9" /> // from M2', "m5").map((entry) => entry.label), ["M2"]);
});

test("a fixed archive link may carry the label of the path it points at, but the text around it may not", () => {
  const link = "https://github.com/owner/repo/tree/0123abc/docs/evidence/m1b-summary.md";
  assert.deepEqual(stageLabels(`archived in [the old summary](${link})`, "m5"), []);
  assert.deepEqual(stageLabels(`the M1b summary at ${link}`, "m5").map((entry) => entry.label), ["M1b"]);
  assert.deepEqual(stageLabels("see https://example.com/docs/m1b-summary.md", "m5").map((entry) => entry.label), ["m1b"]);
});

test("a GitHub advisory id is not a label, but a label beside it still is", () => {
  assert.deepEqual(stageLabels('"advisory": "GHSA-g3hv-75wg-m249"', "m5"), []);
  assert.deepEqual(stageLabels("GHSA-g3hv-75wg-m249 since M2", "m5").map((entry) => entry.label), ["M2"]);
});

test("stageLabelMarkdownErrors flags stage labels across Markdown files", () => {
  const markdown = new Map([["README.md", "clean text"], ["docs/guides/quick-start.md", "intro\nsee the M1b report"]]);
  const errors = stageLabelMarkdownErrors(markdown);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^docs\/guides\/quick-start\.md:2: stage label M1b/);
});

test("stageLabelCodeErrors scans plugins/ in addition to apps/, packages/, scripts/ and tests/", () => {
  const dir = makeTempDir("manga-check-docs-plugins-");
  try {
    writeFiles(dir, {
      "plugins/provider-sample/manifest.json": JSON.stringify({ description: "introduced in M2" }),
    });
    const errors = stageLabelCodeErrors(dir);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^plugins\/provider-sample\/manifest\.json:1: stage label M2/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Gen-2 layout governance rejects retired registry/GitBook files, disallowed subdirs, and non-kebab filenames", () => {
  const dir = makeTempDir("manga-check-docs-layout-");
  try {
    const baseMarkdown = new Map([
      ...REQUIRED_ROOT_FILES.map((f) => [f, "# ok\n"]),
      ...REQUIRED_DOCS_FILES.map((f) => [f, "# ok\n"]),
      ["docs/design/ui/shell-and-workspace.md", "# ok\n"],
      ["docs/design-rules/DESIGN.md", "# ok\n"],
      [".github/PULL_REQUEST_TEMPLATE.md", "# ok\n"],
    ]);
    assert.ok(ALLOWED_DOCS_SUBDIRS.has("design"));
    assert.ok(REQUIRED_ROOT_FILES.includes("README.en.md"));
    assert.deepEqual(validateDocsLayout(dir, baseMarkdown), []);

    // Retired Gen-1 / GitBook artifacts must fail.
    writeFiles(dir, {
      "docs/governance/document-registry.json": "{}",
      ".gitbook.yaml": "root: ./\n",
      "docs/SUMMARY.md": "# Summary\n",
    });
    const retiredErrors = validateDocsLayout(dir, new Map([...baseMarkdown, ["docs/SUMMARY.md", "# Summary\n"]]));
    assert.ok(retiredErrors.some((e) => e.includes("document-registry.json")));
    assert.ok(retiredErrors.some((e) => e.includes(".gitbook.yaml")));
    assert.ok(retiredErrors.some((e) => e.includes("docs/SUMMARY.md")));

    // Clean retired files, test unknown subdir, non-kebab name, and stray root markdown.
    fs.rmSync(path.join(dir, "docs/governance/document-registry.json"));
    fs.rmSync(path.join(dir, ".gitbook.yaml"));
    fs.rmSync(path.join(dir, "docs/SUMMARY.md"));
    const badMarkdown = new Map([
      ...baseMarkdown,
      ["NOTES.md", "# stray root\n"],
      ["docs/unknown-dir/file.md", "# unknown subdir\n"],
      ["docs/guides/BadCamelCase.md", "# non-kebab\n"],
      ["docs/design/extra/deep.md", "# disallowed nested\n"],
    ]);
    const layoutErrors = validateDocsLayout(dir, badMarkdown);
    assert.ok(layoutErrors.some((e) => e.includes("NOTES.md")));
    assert.ok(layoutErrors.some((e) => e.includes("docs/unknown-dir")));
    assert.ok(layoutErrors.some((e) => e.includes("BadCamelCase.md")));
    assert.ok(layoutErrors.some((e) => e.includes("docs/design/extra")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Guard 1 (Toolchain Lockfile Parity) enforces Node, pnpm, Electron, and React versions in README.md and README.en.md", () => {
  const dir = makeTempDir("manga-guard-toolchain-");
  try {
    writeFiles(dir, {
      ".node-version": "24.19.0\n",
      "package.json": JSON.stringify({ name: "manga", packageManager: "pnpm@11.24.0" }),
      "apps/desktop/package.json": JSON.stringify({
        name: "@manga/desktop",
        dependencies: { react: "19.3.1" },
        devDependencies: { electron: "45.6.1" },
      }),
    });
    const goodZh = "Badge Electron_45 React_19\nNode.js 24.19+ and pnpm 11.24.0\n";
    const goodEn = "Badge Electron_45 React_19\nNode.js 24.19+ and pnpm 11.24.0\n";
    assert.deepEqual(checkToolchainParity(dir, new Map([["README.md", goodZh], ["README.en.md", goodEn]])), []);

    const drifted = new Map([
      ["README.md", "Electron 44 React 18 Node.js 22.10+ pnpm 10.1.0"],
      ["README.en.md", "Electron 45.2 React 19.1 Node.js 24.19+ pnpm 11.24.0"],
    ]);
    const errors = checkToolchainParity(dir, drifted);
    assert.ok(errors.some((e) => e.includes("README.md") && e.includes("Electron")));
    assert.ok(errors.some((e) => e.includes("README.md") && e.includes("React")));
    assert.ok(errors.some((e) => e.includes("README.md") && e.includes("Node.js")));
    assert.ok(errors.some((e) => e.includes("README.md") && e.includes("pnpm")));
    assert.ok(errors.some((e) => e.includes("README.en.md") && e.includes("Electron")));
    assert.ok(errors.some((e) => e.includes("README.en.md") && e.includes("React")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Guard 2 (DB Schema Version Guard) enforces Schema vN in status/docs and rejects stale mentions in READMEs", () => {
  const dir = makeTempDir("manga-guard-schema-");
  try {
    writeFiles(dir, {
      "packages/storage-drizzle/src/sql.ts": "export const PRODUCT_SCHEMA_VERSION = 22;\n",
    });
    // Clean user-facing READMEs need not expose raw Schema vN, while status/index docs must match live v22.
    assert.deepEqual(
      checkSchemaVersionParity(dir, new Map([
        ["README.md", "本地 SQLite 数据库与自动备份"],
        ["README.en.md", "Local SQLite database with automatic safety backups"],
        ["docs/delivery/status.md", "SQLite Schema v22"],
        ["docs/README.md", "内置下载（Schema v22）"],
      ])),
      [],
    );
    const errors = checkSchemaVersionParity(dir, new Map([
      ["README.md", "Schema v21 and SQLite v20"],
      ["README.en.md", "Schema v19"],
      ["docs/delivery/status.md", "No schema version at all"],
      ["docs/README.md", "Schema v21"],
    ]));
    assert.ok(errors.some((e) => e.includes("README.md") && e.includes("Schema v21")));
    assert.ok(errors.some((e) => e.includes("README.md") && e.includes("SQLite v20")));
    assert.ok(errors.some((e) => e.includes("README.en.md") && e.includes("Schema v19")));
    assert.ok(errors.some((e) => e.includes("docs/delivery/status.md") && e.includes("missing Schema v22")));
    assert.ok(errors.some((e) => e.includes("docs/README.md") && e.includes("Schema v21")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Guard 3 (Anti-Ghost-Dep Guard) catches uninstalled scoped or retired stack packages in READMEs", () => {
  const dir = makeTempDir("manga-guard-deps-");
  try {
    writeFiles(dir, {
      "package.json": JSON.stringify({ name: "manga", devDependencies: { typescript: "7.0.2", vitest: "5.1.2" } }),
      "apps/desktop/package.json": JSON.stringify({
        name: "@manga/desktop",
        dependencies: { react: "19.3.1", "@xyflow/react": "13.0.3", "dockview-react": "8.11.0" },
        devDependencies: { electron: "45.6.1" },
      }),
      "packages/app-core/package.json": JSON.stringify({
        name: "@manga/app-core",
        dependencies: { "sqlite-vec": "0.1.9" },
      }),
    });
    const clean = new Map([
      ["README.md", "Electron + React + `@xyflow/react` + `dockview-react` + `sqlite-vec` + `@manga/app-core/light`\n| 规划中 | epub.js 候选 |"],
    ]);
    assert.deepEqual(checkActiveStackDeps(dir, clean), []);

    const ghost = new Map([
      ["README.md", "Built with `@ghost/uninstalled-pkg`, `zustand`, and `JASSUB`."],
      ["README.en.md", "Uses `@tiptap/core` and `monaco-editor`."],
    ]);
    const errors = checkActiveStackDeps(dir, ghost);
    assert.ok(errors.some((e) => e.includes("@ghost/uninstalled-pkg")));
    assert.ok(errors.some((e) => e.includes("zustand")));
    assert.ok(errors.some((e) => e.includes("jassub")));
    assert.ok(errors.some((e) => e.includes("@tiptap/core")));
    assert.ok(errors.some((e) => e.includes("monaco-editor")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Guard 4 (Bilingual README Parity) enforces H2/H3 count, switchers, identical docs/assets images, (zh-CN) tags, and no heading emojis", () => {
  const dir = makeTempDir("manga-guard-bilingual-");
  try {
    writeFiles(dir, {
      "docs/assets/a.png": "png",
      "docs/assets/b.png": "png",
    });
    const goodZh = [
      "# MANGA",
      "### 副标题",
      "[English](README.en.md)",
      '<img src="docs/assets/a.png" alt="a">',
      '<img src="docs/assets/b.png" alt="b">',
      "## 章节一",
      "### 子节一",
      "## 章节二",
    ].join("\n");
    const goodEn = [
      "# MANGA",
      "### Subtitle",
      "[简体中文](README.md)",
      '<img src="docs/assets/a.png" alt="a">',
      '<img src="docs/assets/b.png" alt="b">',
      "## Section One",
      "### Sub One",
      "[Guide (zh-CN)](docs/guides/quick-start.md)",
      "## Section Two",
    ].join("\n");
    assert.deepEqual(checkBilingualReadmeParity(dir, new Map([["README.md", goodZh], ["README.en.md", goodEn]]), { requireEnglish: true }), []);

    const brokenEn = [
      "# MANGA",
      "### Subtitle",
      "## 🚀 Section One",
      '<img src="docs/assets/a.png" alt="a">',
      "[Guide](docs/guides/quick-start.md)",
    ].join("\n");
    const errors = checkBilingualReadmeParity(dir, new Map([["README.md", goodZh], ["README.en.md", brokenEn]]), { requireEnglish: true });
    assert.ok(errors.some((e) => e.includes("emoji")));
    assert.ok(errors.some((e) => e.includes("H2 headings")));
    assert.ok(errors.some((e) => e.includes("H3 headings")));
    assert.ok(errors.some((e) => e.includes("switcher link to README.md")));
    assert.ok(errors.some((e) => e.includes("docs/assets/b.png")));
    assert.ok(errors.some((e) => e.includes("(zh-CN)")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
