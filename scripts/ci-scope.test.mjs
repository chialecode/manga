import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyCiScope, isDocsOnlyPath } from "./ci-scope.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("isDocsOnlyPath allows docs, root markdown, and PR/issue templates only", () => {
  for (const allowed of [
    "docs/dev-rules/git-and-github.md",
    "docs/governance/documentation-policy.md",
    "docs/assets/models-settings-light.png",
    "docs/evidence/gate/report.json",
    "README.md",
    "README.en.md",
    "AGENTS.md",
    "LESSONS.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
    ".github/ISSUE_TEMPLATE/bug.md",
  ]) {
    assert.equal(isDocsOnlyPath(allowed), true, `expected docs-only: ${allowed}`);
  }

  for (const codeOrConfig of [
    "LICENSE",
    "THIRD-PARTY-NOTICES.txt",
    "package.json",
    "pnpm-lock.yaml",
    ".github/workflows/ci.yml",
    ".github/workflows/release.yml",
    ".github/actions-policy.json",
    ".github/dependabot.yml",
    "scripts/verify.mjs",
    "packages/app-core/src/index.ts",
    "packages/app-core/README.md",
    "apps/desktop/src/main/index.ts",
    "tests/fixtures/sample.md",
    "plugins/provider-deepseek/README.md",
    "../outside.md",
  ]) {
    assert.equal(isDocsOnlyPath(codeOrConfig), false, `expected full check: ${codeOrConfig}`);
  }
});

test("classifyCiScope selects docsOnly for pure docs PRs and fails open otherwise", () => {
  assert.equal(classifyCiScope({ eventName: "pull_request", files: ["docs/README.md", "AGENTS.md"] }).docsOnly, true);
  assert.equal(classifyCiScope({ eventName: "pull_request", files: [".github/PULL_REQUEST_TEMPLATE.md"] }).docsOnly, true);
  assert.equal(classifyCiScope({ eventName: "pull_request", files: ["docs/README.md", "scripts/verify.mjs"] }).docsOnly, false);
  assert.equal(classifyCiScope({ eventName: "pull_request", files: ["docs/README.md", "LICENSE"] }).docsOnly, false);
  assert.equal(classifyCiScope({ eventName: "workflow_dispatch", files: ["docs/README.md"] }).docsOnly, false);
  assert.equal(classifyCiScope({ eventName: "pull_request", files: [], diffOk: true }).docsOnly, false);
  assert.equal(classifyCiScope({ eventName: "pull_request", files: ["docs/README.md"], diffOk: false }).docsOnly, false);
  assert.equal(classifyCiScope({ eventName: "pull_request", files: null, diffOk: true }).docsOnly, false);
});

test("PR template uses plain bullets without tasklist checkboxes and keeps quick-gate command", () => {
  const bytes = fs.readFileSync(path.join(root, ".github/PULL_REQUEST_TEMPLATE.md"));
  assert.equal(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), false, "PR template must not have UTF-8 BOM");
  assert.equal(bytes.includes(0x0d), false, "PR template must use LF line endings");
  const text = bytes.toString("utf8");
  assert.equal(/^\s*-\s*\[[ xX]\]/m.test(text), false, "PR template must not contain tasklist checkboxes (- [ ])");
  assert.ok(text.includes("node scripts/quick-gate.mjs"), "PR template must reference node scripts/quick-gate.mjs");
});
