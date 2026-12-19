import fs from "node:fs";
import path from "node:path";
import type { Channel } from "@manga/contracts";

export const BRAND = "MANGA";
export const APP_ID = "manga";
export const WINDOWS_EXE = BRAND + ".exe";
export const TEST_FOLDER = APP_ID + "-test";

export function channelFolderName(channel: Channel, testIdentity = false): string {
  return channel === "test" || testIdentity ? TEST_FOLDER : BRAND;
}

/** File lookups on Windows ignore case. Enumerate the parent to check the stored name. */
export function normalizeBrandDirectory(parent: string): void {
  try {
    const matches = fs.readdirSync(parent, { withFileTypes: true }).filter((entry) => entry.name.toLowerCase() === APP_ID);
    const entry = matches[0];
    if (!entry || matches.length > 1 || entry.name === BRAND || !entry.isDirectory() || entry.isSymbolicLink()) return;
    fs.renameSync(path.join(parent, entry.name), path.join(parent, BRAND));
  } catch {
    // A redirected folder may be offline or locked. Never make a cosmetic rename a startup requirement.
  }
}
