import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import {
  checkThirdPartyNotices,
  collectWorkspaceRuntimeDeps,
  parsePnpmLockVersions,
} from "./deps.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeFixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manga-notices-test-"));
  const files = {
    "package.json": JSON.stringify({ name: "manga", private: true }),
    "packages/core/package.json": JSON.stringify({
      name: "@manga/core",
      dependencies: {
        zod: "4.6.7",
        "@scope/helper": "1.2.3",
        "@manga/internal": "workspace:*",
      },
    }),
    "pnpm-lock.yaml": [
      "lockfileVersion: '9.0'",
      "packages:",
      "  '@scope/helper@1.2.3':",
      "    resolution: {integrity: sha512-aaa}",
      "  zod@4.6.7:",
      "    resolution: {integrity: sha512-bbb}",
      "snapshots:",
      "  zod@4.6.7: {}",
      "",
    ].join("\n"),
    "scripts/tools/rqbit.lock.json": JSON.stringify({ version: "v9.1.0" }),
    "THIRD-PARTY-NOTICES.txt": [
      "THIRD-PARTY SOFTWARE NOTICES",
      "- rqbit 9.1.0 (Apache-2.0)",
      "- @scope/helper 1.2.3 (MIT)",
      "- zod 4.6.7 (MIT)",
      "",
    ].join("\n"),
    "node_modules/zod/package.json": JSON.stringify({ name: "zod", version: "4.6.7", license: "MIT" }),
    "node_modules/@scope/helper/package.json": JSON.stringify({ name: "@scope/helper", version: "1.2.3", license: "ISC" }),
    ...overrides,
  };
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
}

test("P0-5: live repository THIRD-PARTY-NOTICES.txt matches workspace package.json and pnpm-lock.yaml", () => {
  const result = checkThirdPartyNotices(repoRoot);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.ok(result.checkedRuntimeDeps >= 40);
});

test("P0-5: deleting any locked direct runtime dependency from THIRD-PARTY-NOTICES.txt fails the check", () => {
  const dir = makeFixture({
    "THIRD-PARTY-NOTICES.txt": [
      "THIRD-PARTY SOFTWARE NOTICES",
      "- rqbit 9.1.0 (Apache-2.0)",
      "- @scope/helper 1.2.3 (MIT)",
      "",
    ].join("\n"),
  });
  try {
    const result = checkThirdPartyNotices(dir);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("zod 4.6.7")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-5: version drift in pnpm-lock.yaml or rqbit.lock.json fails THIRD-PARTY-NOTICES.txt parity", () => {
  const dir = makeFixture({
    "THIRD-PARTY-NOTICES.txt": [
      "THIRD-PARTY SOFTWARE NOTICES",
      "- rqbit 9.0.0 (Apache-2.0)",
      "- @scope/helper 1.2.3 (MIT)",
      "- zod 4.6.6 (MIT)",
      "",
    ].join("\n"),
  });
  try {
    const result = checkThirdPartyNotices(dir);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("zod")));
    assert.ok(result.errors.some((e) => e.includes("rqbit")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-5: forbidden copyleft runtime license (GPL/AGPL) is rejected", () => {
  const dir = makeFixture({
    "node_modules/@scope/helper/package.json": JSON.stringify({
      name: "@scope/helper",
      version: "1.2.3",
      license: "GPL-3.0-only",
    }),
  });
  try {
    const result = checkThirdPartyNotices(dir);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("@scope/helper") && e.includes("GPL-3.0-only")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-5: workspace dep collector ignores internal @manga/* workspace refs and parses quoted scoped lock entries", () => {
  const dir = makeFixture();
  try {
    const deps = collectWorkspaceRuntimeDeps(dir);
    assert.deepEqual(deps.map((d) => d.name), ["@scope/helper", "zod"]);
    const versions = parsePnpmLockVersions(fs.readFileSync(path.join(dir, "pnpm-lock.yaml"), "utf8"));
    assert.equal(versions.get("@scope/helper")?.has("1.2.3"), true);
    assert.equal(versions.get("zod")?.has("4.6.7"), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
