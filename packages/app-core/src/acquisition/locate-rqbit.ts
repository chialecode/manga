import fs from "node:fs";
import path from "node:path";
import { findWorkspaceRoot } from "../shared/utils.ts";

const EXE = process.platform === "win32" ? ".exe" : "";

function rqbitAt(file: string): string | null {
  try {
    return fs.existsSync(file) && fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

/**
 * Where the bundled `rqbit` executable is looked for, in order: explicit override (`MANGA_RQBIT_PATH` /
 * `MANGA_RQBIT_DIR`), the copy shipped with a packaged build (`resources/rqbit/rqbit.exe`), and the
 * development copy under `dist/tools/rqbit`. Never searched on PATH so behavior stays pinned to the
 * verified version.
 */
export function locateRqbit(options: { env?: NodeJS.ProcessEnv; resourcesPath?: string; cwd?: string } = {}): string | null {
  const env = options.env ?? process.env;
  const candidates: string[] = [];
  if (env.MANGA_RQBIT_PATH) candidates.push(env.MANGA_RQBIT_PATH);
  if (env.MANGA_RQBIT_DIR) candidates.push(path.join(env.MANGA_RQBIT_DIR, `rqbit${EXE}`));
  const resources = options.resourcesPath ?? (process as unknown as { resourcesPath?: string }).resourcesPath;
  if (resources) candidates.push(path.join(resources, "rqbit", `rqbit${EXE}`), path.join(resources, `rqbit${EXE}`));
  const root = findWorkspaceRoot(options.cwd ?? process.cwd()) ?? findWorkspaceRoot(import.meta.dirname ?? ".");
  if (root) {
    const base = path.join(root, "dist", "tools", "rqbit");
    candidates.push(path.join(base, `rqbit${EXE}`));
    if (fs.existsSync(base)) {
      for (const name of fs.readdirSync(base).sort().reverse()) {
        candidates.push(path.join(base, name, `rqbit${EXE}`));
      }
    }
  }
  for (const candidate of candidates) {
    const found = rqbitAt(candidate);
    if (found) return found;
  }
  return null;
}
