import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const toolsDir = fileURLToPath(new URL("../../dist/tools/", import.meta.url));
const lock = JSON.parse(fs.readFileSync(new URL("mpv.lock.json", import.meta.url), "utf8"));
const home = path.join(toolsDir, "mpv", lock.version);
const matches = (file, hash) => fs.existsSync(file) && createHash("sha256").update(fs.readFileSync(file)).digest("hex") === hash;
const verified = (dir) => Object.entries(lock.files).every(([name, hash]) => matches(path.join(dir, name), hash));

if (process.platform !== "win32" || process.arch !== "x64") throw new Error("This MANGA runtime is for Windows x64");
if (!verified(home)) {
  fs.mkdirSync(toolsDir, { recursive: true });
  const staging = fs.mkdtempSync(path.join(toolsDir, "mpv-"));
  try {
    const zip = path.join(staging, lock.source.asset);
    const download = spawnSync("curl", ["--fail", "--silent", "--show-error", "--location", "--max-time", "180", "--output", zip, lock.source.url], { stdio: "inherit" });
    if (download.status !== 0 || !matches(zip, lock.source.sha256)) throw new Error("libmpv download or archive verification failed");
    const tar = path.join(process.env.SystemRoot ?? process.env.WINDIR ?? "", "System32/tar.exe");
    const unpack = spawnSync(tar, ["-xf", zip, "-C", staging, ...Object.keys(lock.files)], { stdio: "inherit" });
    if (unpack.status !== 0 || !verified(staging)) throw new Error("libmpv extraction or file verification failed");
    fs.mkdirSync(home, { recursive: true });
    for (const name of Object.keys(lock.files)) fs.copyFileSync(path.join(staging, name), path.join(home, name));
  } finally {
    for (const file of fs.readdirSync(staging)) fs.unlinkSync(path.join(staging, file));
    fs.rmdirSync(staging);
  }
}
console.log("libmpv " + lock.version + " verified");
