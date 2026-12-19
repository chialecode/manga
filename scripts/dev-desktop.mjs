import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { repoRoot, desktopOutput } from "./desktop-paths.ts";
import { packAllPlugins, pluginBuildDir } from "./desktop-plugins.ts";

const prepared = spawnSync(process.execPath, ["scripts/verify-electron-sqlite.mjs"], { cwd: repoRoot, stdio: "inherit", windowsHide: true });
if (prepared.status !== 0) process.exit(prepared.status ?? 1);
// Source runs use the workspace sandbox by default.
const devRoot = path.join(desktopOutput, "development");
fs.mkdirSync(devRoot, { recursive: true });
const env = {
  MANGA_PROFILE_ROOT: path.join(devRoot, "profile"),
  MANGA_POINTER_FILE: path.join(devRoot, "launcher/pointer.json"),
  MANGA_DOCUMENTS_DIR: path.join(devRoot, "documents"),
  MANGA_DOWNLOADS_DIR: path.join(devRoot, "downloads"),
  ...process.env,
  MANGA_CHANNEL: "development",
};
// The plugins that come with the application are built and signed here, so the plugin settings offer them; without the first party's key they are left out.
try {
  const built = await packAllPlugins();
  env.MANGA_PLUGINS_DIR = pluginBuildDir;
  for (const item of built) console.log(`Bundled plugin ${item.id} ${item.version} built into dist/plugins.`);
} catch (error) {
  console.log(`Bundled plugins were not built: ${error instanceof Error ? error.message : String(error)}`);
}
console.log("Source runs use the workspace sandbox by default.");
const require = createRequire(path.join(repoRoot, "apps/desktop/package.json"));
delete env.ELECTRON_RUN_AS_NODE;
const result = spawnSync(process.execPath, [require.resolve("@electron-forge/cli/dist/electron-forge.js"), "start", "--", ...process.argv.slice(2).filter((arg) => arg !== "--isolated")], {
  cwd: path.join(repoRoot, "apps/desktop"), env, stdio: "inherit", windowsHide: true,
});
process.exitCode = result.status ?? 1;
