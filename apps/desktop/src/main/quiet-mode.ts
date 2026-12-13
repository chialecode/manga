/**
 * Unified quiet-mode flags for automated tests, smoke runs, and CI (`MANGA_QUIET=1`).
 * Node-only (no Electron or app-core imports) so `bootstrap.ts`, `light/main.ts`, `popout-model.ts`,
 * and `index.ts` share it without expanding the light-open import closure.
 */
export function isMangaQuiet(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.MANGA_QUIET?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

/** True when windows must open hidden / without stealing focus (smoke, `MANGA_WINDOW_HIDDEN=1`, or `MANGA_QUIET=1`). */
export function shouldHideWindow(input: { smoke?: boolean; env?: NodeJS.ProcessEnv } = {}): boolean {
  const env = input.env ?? process.env;
  return Boolean(input.smoke || env.MANGA_WINDOW_HIDDEN === "1" || isMangaQuiet(env));
}

/** True when Chromium audio should be muted at startup (smoke or `MANGA_QUIET=1`). */
export function shouldMuteAudio(input: { smoke?: boolean; env?: NodeJS.ProcessEnv } = {}): boolean {
  const env = input.env ?? process.env;
  return Boolean(input.smoke || isMangaQuiet(env));
}

/** True when blocking native OS dialogs (`showMessageBox`, `showErrorBox`, `showOpenDialog`) must be suppressed. */
export function shouldSuppressDialogs(input: { smoke?: boolean; env?: NodeJS.ProcessEnv } = {}): boolean {
  const env = input.env ?? process.env;
  return Boolean(input.smoke || isMangaQuiet(env));
}
