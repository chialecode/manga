// Fetch and verify the pinned rqbit standalone Windows x64 BitTorrent engine binary and its Apache-2.0 licence into dist/tools/rqbit/.
// rqbit is a separate program that MANGA starts as a child process; it is not stored in Git.
// node scripts/tools/fetch-rqbit.mjs [--print-dir]
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const lock = JSON.parse(fs.readFileSync(path.join(root, "scripts/tools/rqbit.lock.json"), "utf8"));
const dir = path.join(root, "dist/tools/rqbit");
fs.mkdirSync(dir, { recursive: true });
const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

for (const [name, item] of Object.entries(lock.files)) {
  const file = path.join(dir, name);
  if (fs.existsSync(file) && fs.statSync(file).size === item.bytes && sha256(file) === item.sha256) continue;
  const part = `${file}.${process.pid}.part`;
  fs.rmSync(part, { force: true });
  try {
    const result = spawnSync("curl", ["-L", "--fail", "--silent", "--show-error", "-o", part, item.url], { stdio: "inherit" });
    if (result.status !== 0) throw new Error(`download failed: ${item.url}`);
    const size = fs.statSync(part).size;
    const actual = sha256(part);
    if (size !== item.bytes || actual !== item.sha256) {
      throw new Error(`verification mismatch for ${name}: expected ${item.bytes}B / ${item.sha256}, got ${size}B / ${actual}`);
    }
    fs.renameSync(part, file);
  } finally {
    fs.rmSync(part, { force: true });
  }
}

if (process.argv.includes("--print-dir")) console.log(dir);
else console.log(`${lock.name} ${lock.version} verified at ${path.relative(root, dir).replaceAll("\\", "/")}`);
