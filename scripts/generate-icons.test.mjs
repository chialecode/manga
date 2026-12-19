import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { ICON_TARGETS, checkAppIcons, regenerateAppIcons } from "./generate-icons.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function copyAssetsFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manga-icons-test-"));
  for (const target of ICON_TARGETS) {
    for (const rel of [target.svg, target.png, target.ico]) {
      const dst = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(repoRoot, rel), dst);
    }
  }
  return dir;
}

test("P1-4: live desktop icon PNG/ICO assets match their SVG masters", async () => {
  const result = await checkAppIcons(repoRoot);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.equal(result.checked.length, 1);
});

test("P1-4: modifying an SVG master without regenerating PNG/ICO fails --check, and regenerateAppIcons repairs it", async () => {
  const dir = copyAssetsFixture();
  try {
    const svg = path.join(dir, "apps/desktop/assets/icon.svg");
    const mutated = fs.readFileSync(svg, "utf8").replace("</svg>", '<rect width="50%" height="50%" fill="#00CC66"/></svg>');
    fs.writeFileSync(svg, mutated, "utf8");

    const drifted = await checkAppIcons(dir, { strictBytes: false });
    assert.equal(drifted.ok, false);
    assert.ok(drifted.errors.some((e) => e.includes("icon.png")));
    assert.ok(drifted.errors.some((e) => e.includes("icon.ico")));

    await regenerateAppIcons(dir);
    const repaired = await checkAppIcons(dir, { strictBytes: true });
    assert.deepEqual(repaired.errors, []);
    assert.equal(repaired.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-4: corrupting a committed ICO fails --check cleanly", async () => {
  const dir = copyAssetsFixture();
  try {
    fs.writeFileSync(path.join(dir, "apps/desktop/assets/icon.ico"), Buffer.from("not-an-ico"));
    const result = await checkAppIcons(dir, { strictBytes: false });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("icon.ico")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
