import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkGateCases, fullNameLikeJsonReporter, normalizeRel, validateGateCases } from "./check-gate-cases.mjs";

const scratchDirs = [];
function makeScratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  scratchDirs.push(dir);
  return dir;
}

test.after(() => {
  for (const dir of scratchDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function writeFixture(root, relPath, content) {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

test("fullNameLikeJsonReporter joins nested suites with spaces and preserves literal arrows in names", () => {
  const mod = { type: "module", name: "tests/sample.test.ts" };
  const outer = { type: "suite", name: "Settings > Voice", parent: mod };
  const inner = { type: "suite", name: "sub", parent: outer };
  const tc = { type: "test", name: "handles a > b cleanly", parent: inner };
  assert.equal(fullNameLikeJsonReporter(tc), "Settings > Voice sub handles a > b cleanly");
  assert.equal(fullNameLikeJsonReporter({ type: "test", name: "top-level", parent: mod }), "top-level");
});

test("validateGateCases passes when all required patterns and optionalSampleTests keys match", () => {
  const gate = {
    cases: [
      { id: "AT-1", kind: "AT", tests: ["^suite one works$", "^scripts/stage-report\\.test\\.mjs$"] },
      { id: "AT-2", kind: "AT", tests: ["^optional sample test "] },
    ],
    optionalSampleTests: {
      "^optional sample test ": ["video-mkv-hevc-10bit"],
    },
  };
  const names = [
    "suite one works",
    "optional sample test runs when available",
    "scripts/stage-report.test.mjs",
  ];
  const result = validateGateCases(gate, names);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.unmatchedPatterns, []);
  assert.deepEqual(result.counts, { cases: 2, requiredPatterns: 3, optionalPatterns: 1, collectedTests: 3 });
});

test("validateGateCases rejects an unmatched required regex and names both case id and pattern", () => {
  const gate = {
    cases: [
      { id: "AT-10", kind: "AT", tests: ["^alpha stays$", "^beta renamed$"] },
    ],
  };
  const result = validateGateCases(gate, ["alpha stays", "beta new name"]);
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /^AT-10:/);
  assert.ok(result.errors[0].includes("^beta renamed$"));
  assert.deepEqual(result.unmatchedPatterns, ["^beta renamed$"]);
});

test("validateGateCases rejects unknown and unmatched optionalSampleTests keys", () => {
  const unknownKeyGate = {
    cases: [
      { id: "AT-1", kind: "AT", tests: ["^alpha stays$"] },
    ],
    optionalSampleTests: {
      "^extra test that exists$": ["video-mkv-hevc-10bit"],
      "^missing optional test$": ["voice-recording-30min"],
    },
  };
  const result = validateGateCases(unknownKeyGate, ["alpha stays", "extra test that exists"]);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((err) => err.includes("optionalSampleTests") && err.includes("^extra test that exists$") && err.includes("not listed")));
  assert.ok(result.errors.some((err) => err.includes("optionalSampleTests") && err.includes("^missing optional test$") && err.includes("not listed")));
  assert.ok(result.errors.some((err) => err.includes("optionalSampleTests") && err.includes("^missing optional test$") && err.includes("matched no collected test")));
});

test("validateGateCases rejects invalid regexes in cases and optionalSampleTests without throwing", () => {
  const gate = {
    cases: [
      { id: "AT-99", kind: "AT", tests: ["^valid$", "[unclosed"] },
    ],
    optionalSampleTests: {
      "[unclosed": ["video-mkv-hevc-10bit"],
      "(bad": ["voice-recording-30min"],
    },
  };
  const result = validateGateCases(gate, ["valid"]);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((err) => err.startsWith("AT-99: invalid regex") && err.includes("[unclosed")));
  assert.ok(result.errors.some((err) => err.startsWith("optionalSampleTests: invalid regex") && err.includes("[unclosed")));
  assert.ok(result.errors.some((err) => err.startsWith("optionalSampleTests: invalid regex") && err.includes("(bad")));
});

test("validateGateCases rejects empty cases, empty test arrays, empty collected tests, and malformed optionalSampleTests", () => {
  assert.equal(validateGateCases({ cases: [] }, ["a"]).ok, false);
  assert.equal(validateGateCases({ cases: [{ id: "AT-1", tests: [] }] }, ["a"]).ok, false);
  assert.equal(validateGateCases({ cases: [{ id: "AT-1", tests: ["^a$"] }] }, []).ok, false);
  const badOpt = validateGateCases({ cases: [{ id: "AT-1", tests: ["^a$"] }], optionalSampleTests: ["^a$"] }, ["a"]);
  assert.equal(badOpt.ok, false);
  assert.ok(badOpt.errors.some((err) => err.includes("optionalSampleTests: must be an object")));
});

test("checkGateCases collects skipped, parameterized, escaped, template-literal, and self-test names via Vitest, catches renames, and ignores nested non-test calls", async () => {
  const dir = makeScratch("manga-gate-cases-fixture-");
  writeFixture(dir, "vitest.config.mjs", `export default { test: { include: ["tests/**/*.test.mjs"], environment: "node" } };\n`);
  writeFixture(dir, "scripts/fake-self.test.mjs", `// self-test placeholder\n`);
  writeFixture(dir, "tests/plain.test.mjs", [
    'import { describe, expect, it } from "vitest";',
    'describe("plain suite", () => {',
    '  it("keeps plain test", () => { expect(1).toBe(1); });',
    '  it("handles literal > arrow", () => { expect(1).toBe(1); });',
    '});',
    'describe.skipIf(true)("skipped suite", () => {',
    '  it("still counts skipped test", () => { expect(1).toBe(1); });',
    '});',
    'describe("runIf suite", () => {',
    '  it.runIf(false)("platform gated test", () => { expect(1).toBe(1); });',
    '});',
    'describe("nested non-test call", () => {',
    '  it("calls translator t inside body", () => {',
    '    const testLocale = { t: (k) => k };',
    '    expect(testLocale.t("phantom.key")).toBe("phantom.key");',
    '  });',
    '});',
  ].join("\n") + "\n");
  writeFixture(dir, "tests/dynamic.test.mjs", [
    'import { describe, expect, it } from "vitest";',
    'const LIMIT = 30;',
    'describe.each(["native", "pi"])("runtime %s", (rt) => {',
    '  it("runs under it", () => { expect(rt).toBeTruthy(); });',
    '});',
    'describe("escapes and templates", () => {',
    '  it("keeps \\"quoted\\" and \\\\fn intact", () => { expect(1).toBe(1); });',
    '  it(`caps at ${LIMIT} tabs`, () => { expect(LIMIT).toBe(30); });',
    '});',
  ].join("\n") + "\n");

  const gate = {
    cases: [
      { id: "AT-1", kind: "AT", tests: ["^plain suite keeps plain test$", "^plain suite handles literal > arrow$"] },
      { id: "AT-2", kind: "AT", tests: ["^skipped suite still counts skipped test$", "^runIf suite platform gated test$"] },
      { id: "AT-3", kind: "AT", tests: ["^runtime native runs under it$", "^runtime pi runs under it$"] },
      { id: "AT-4", kind: "AT", tests: ['^escapes and templates keeps "quoted" and \\\\fn intact$', "^escapes and templates caps at 30 tabs$"] },
      { id: "AT-5", kind: "AT", tests: ["^scripts/fake-self\\.test\\.mjs$"] },
    ],
    optionalSampleTests: {
      "^skipped suite still counts skipped test$": ["video-mkv-hevc-10bit"],
    },
  };
  writeFixture(dir, "gate.json", `${JSON.stringify(gate, null, 2)}\n`);

  const opts = { root: dir, configFile: "vitest.config.mjs", gatePath: "gate.json", selfTests: ["scripts/fake-self.test.mjs"] };

  // 1. All required patterns + skipped + parameterized + escaped + template + self-test pass cleanly.
  const passing = await checkGateCases(opts);
  assert.equal(passing.ok, true, JSON.stringify(passing.errors));
  assert.equal(passing.usedFallback, false);

  // 2. A nested `testLocale.t("phantom.key")` call must NOT satisfy a required pattern.
  const phantomGate = {
    ...gate,
    cases: [...gate.cases, { id: "AT-PHANTOM", kind: "AT", tests: ["phantom\\.key"] }],
  };
  writeFixture(dir, "gate.json", `${JSON.stringify(phantomGate, null, 2)}\n`);
  const phantom = await checkGateCases(opts);
  assert.equal(phantom.ok, false);
  assert.ok(phantom.errors.some((err) => err.startsWith("AT-PHANTOM:") && err.includes("phantom\\.key")));

  // 3. Renaming a required test causes checkGateCases to fail naming the exact case and pattern; renaming back passes.
  writeFixture(dir, "gate.json", `${JSON.stringify(gate, null, 2)}\n`);
  const originalPlain = fs.readFileSync(path.join(dir, "tests/plain.test.mjs"), "utf8");
  writeFixture(dir, "tests/plain.test.mjs", originalPlain.replace("keeps plain test", "renamed plain test"));
  const renamed = await checkGateCases(opts);
  assert.equal(renamed.ok, false);
  assert.ok(renamed.errors.some((err) => err.startsWith("AT-1:") && err.includes("^plain suite keeps plain test$")));

  writeFixture(dir, "tests/plain.test.mjs", originalPlain);
  const restored = await checkGateCases(opts);
  assert.equal(restored.ok, true, JSON.stringify(restored.errors));

  // 4. Deleting a declared self-test file causes its gate pattern to fail.
  fs.rmSync(path.join(dir, "scripts/fake-self.test.mjs"));
  const missingSelf = await checkGateCases(opts);
  assert.equal(missingSelf.ok, false);
  assert.ok(missingSelf.errors.some((err) => err.startsWith("AT-5:") && err.includes("fake-self")));
});

test("checkGateCases falls back to full runtime collection when a test is registered by an imported helper", async () => {
  const dir = makeScratch("manga-gate-cases-fallback-");
  writeFixture(dir, "vitest.config.mjs", `export default { test: { include: ["tests/**/*.test.mjs"], environment: "node" } };\n`);
  writeFixture(dir, "tests/helper.mjs", [
    'import { describe, expect, it } from "vitest";',
    'export function registerShared(label) {',
    '  describe(`helper ${label}`, () => {',
    '    it("works dynamically", () => { expect(label).toBeTruthy(); });',
    '  });',
    '}',
  ].join("\n") + "\n");
  writeFixture(dir, "tests/uses-helper.test.mjs", [
    'import { expect, it } from "vitest";',
    'import { registerShared } from "./helper.mjs";',
    'it("plain sibling test", () => { expect(1).toBe(1); });',
    'registerShared("via import");',
  ].join("\n") + "\n");
  writeFixture(dir, "gate.json", `${JSON.stringify({
    cases: [
      { id: "AT-HELPER", kind: "AT", tests: ["^helper via import works dynamically$"] },
    ],
  }, null, 2)}\n`);

  const result = await checkGateCases({ root: dir, configFile: "vitest.config.mjs", gatePath: "gate.json", selfTests: [] });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.usedFallback, true);
});

test("checkGateCases reports unreadable gate config and broken test files cleanly", async () => {
  const dir = makeScratch("manga-gate-cases-errors-");
  const missing = await checkGateCases({ root: dir, configFile: "vitest.config.mjs", gatePath: "missing.json", selfTests: [] });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((err) => err.includes("cannot read missing.json")));

  writeFixture(dir, "vitest.config.mjs", `export default { test: { include: ["tests/**/*.test.mjs"], environment: "node" } };\n`);
  writeFixture(dir, "tests/broken.test.mjs", `import { it } from "vitest";\nit("broken", () => {\n`);
  writeFixture(dir, "gate.json", `${JSON.stringify({ cases: [{ id: "AT-BROKEN", kind: "AT", tests: ["^broken$"] }] }, null, 2)}\n`);
  const broken = await checkGateCases({ root: dir, configFile: "vitest.config.mjs", gatePath: "gate.json", selfTests: [] });
  assert.equal(broken.ok, false);
  assert.ok(broken.errors.some((err) => err.includes("vitest collect failed in tests/broken.test.mjs")));
});

test("normalizeRel and checkGateCases handle aliased or symlinked root paths consistently", async () => {
  const base = makeScratch("manga-gate-cases-alias-");
  const realRoot = path.join(base, "real-workspace-long-name");
  const aliasRoot = path.join(base, "alias");
  writeFixture(realRoot, "vitest.config.mjs", `export default { test: { include: ["tests/**/*.test.mjs"], environment: "node" } };\n`);
  writeFixture(realRoot, "tests/dynamic.test.mjs", [
    'import { describe, expect, it } from "vitest";',
    'describe.each(["a", "b"])("alias suite %s", (tag) => {',
    '  it("collects through alias", () => { expect(tag).toBeTruthy(); });',
    '});',
  ].join("\n") + "\n");
  writeFixture(realRoot, "gate.json", `${JSON.stringify({
    cases: [
      { id: "AT-ALIAS", kind: "AT", tests: ["^alias suite a collects through alias$", "^alias suite b collects through alias$"] },
    ],
  }, null, 2)}\n`);

  fs.symlinkSync(realRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");
  try {
    assert.equal(
      normalizeRel(aliasRoot, path.join(realRoot, "tests", "dynamic.test.mjs")),
      "tests/dynamic.test.mjs",
    );
    assert.equal(
      normalizeRel(realRoot, path.join(aliasRoot, "tests", "dynamic.test.mjs")),
      "tests/dynamic.test.mjs",
    );
    assert.equal(
      normalizeRel(aliasRoot, path.join(realRoot, "tests", "nonexistent.test.mjs")),
      "tests/nonexistent.test.mjs",
    );

    const passing = await checkGateCases({ root: aliasRoot, configFile: "vitest.config.mjs", gatePath: "gate.json", selfTests: [] });
    assert.equal(passing.ok, true, JSON.stringify(passing.errors));
    assert.equal(passing.usedFallback, false);

    writeFixture(realRoot, "tests/broken.test.mjs", `import { it } from "vitest";\nit("broken", () => {\n`);
    const broken = await checkGateCases({ root: aliasRoot, configFile: "vitest.config.mjs", gatePath: "gate.json", selfTests: [] });
    assert.equal(broken.ok, false);
    assert.ok(
      broken.errors.some((err) => err.includes("vitest collect failed in tests/broken.test.mjs")),
      JSON.stringify(broken.errors),
    );
  } finally {
    fs.rmSync(aliasRoot, { recursive: true, force: true });
  }
});
