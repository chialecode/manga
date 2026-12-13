/**
 * The tool windows that pop out of the app window (A-149) without Electron: which `window.open` may become one, how big it
 * opens, and where it goes. The handlers in `popouts.ts` pass the facts in and act on the answer.
 */
import { POPOUT_KINDS, type PopoutBounds, type PopoutKind } from "@manga/contracts";
import type { Rect } from "./overlay-model.ts";

/** The name the page gives `window.open` for a popout: the prefix and the kind (the page's `lib/popout.tsx` uses the same). */
export const POPOUT_FRAME_PREFIX = "manga-popout-";

/** Passed to the main window's preload when popouts must open without taking focus (tests, test identities, `--manga-smoke`). */
export const POPOUTS_INACTIVE_ARG = "--manga-popouts-inactive";

/**
 * Whether tool windows must open without taking focus: true under smoke walks (`--manga-smoke`), hidden test runs
 * (`MANGA_WINDOW_HIDDEN=1`), quiet mode (`MANGA_QUIET=1`), the test channel (`channel === "test"`), or the test installation identities
 * (`MANGA Test` / `MANGA Dev Test`). Normal user sessions (`MANGA` / `MANGA Dev`) return false.
 */
export function popoutsStayInactive(input: {
  smoke?: boolean;
  hideWindow?: boolean;
  quiet?: boolean;
  testIdentity?: boolean;
  channel?: string;
}): boolean {
  return Boolean(input.smoke || input.hideWindow || input.quiet || input.testIdentity || input.channel === "test");
}

/** The size a popout opens at the first time, and the least it can be made. */
export const POPOUT_SIZE: Record<PopoutKind, { width: number; height: number; minWidth: number; minHeight: number }> = {
  chat: { width: 420, height: 640, minWidth: 320, minHeight: 360 },
  note: { width: 460, height: 260, minWidth: 320, minHeight: 180 },
  shot: { width: 380, height: 440, minWidth: 300, minHeight: 280 },
  roughcut: { width: 460, height: 520, minWidth: 360, minHeight: 360 },
};

/** How far from the app window's right edge a popout opens the first time. */
const FIRST_MARGIN = 24;
/** How much of a saved popout must still be on some screen (its top row, where it is dragged) for the place to be kept. */
const MIN_VISIBLE = 48;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/**
 * Which popout a `window.open` of the app window asks for. Only a blank page named for one of the kinds is one; any other
 * address or name is refused (the app window opens nothing else).
 */
export function popoutKindOf(request: { url: string; frameName: string }): PopoutKind | null {
  if (request.url !== "about:blank" && request.url !== "") return null;
  if (!request.frameName.startsWith(POPOUT_FRAME_PREFIX)) return null;
  const kind = request.frameName.slice(POPOUT_FRAME_PREFIX.length);
  return (POPOUT_KINDS as readonly string[]).includes(kind) ? (kind as PopoutKind) : null;
}

/**
 * Where a popout goes. Its saved place and size are kept while its top row is still on some screen (pulled in if part of it
 * hangs off, made smaller if the screen is smaller); a place on no screen (an unplugged monitor) or none at all puts it at
 * the right of the app window, in the middle of its height, on the screen the app window is on.
 */
export function placePopout(kind: PopoutKind, saved: Partial<PopoutBounds> | null | undefined, workAreas: Rect[], appWindow: Rect): PopoutBounds {
  const size = POPOUT_SIZE[kind];
  const areas = workAreas.length > 0 ? workAreas : [{ x: 0, y: 0, width: 1280, height: 720 }];
  const fit = (box: PopoutBounds, area: Rect): PopoutBounds => {
    const width = Math.round(clamp(box.width, Math.min(size.minWidth, area.width), area.width));
    const height = Math.round(clamp(box.height, Math.min(size.minHeight, area.height), area.height));
    return {
      x: Math.round(clamp(box.x, area.x, area.x + area.width - width)),
      y: Math.round(clamp(box.y, area.y, area.y + area.height - height)),
      width,
      height,
    };
  };
  if (saved && finite(saved.x) && finite(saved.y)) {
    const box = {
      x: saved.x,
      y: saved.y,
      width: finite(saved.width) ? saved.width : size.width,
      height: finite(saved.height) ? saved.height : size.height,
    };
    // The top row (where the window is dragged) has to be reachable on the screen it is kept on; of the screens where it is,
    // the one with most of the window (a window mostly on the second screen stays there, not pulled onto the first).
    const reachable = areas.filter((area) => box.x + MIN_VISIBLE <= area.x + area.width && box.x + box.width - MIN_VISIBLE >= area.x
      && box.y >= area.y - MIN_VISIBLE / 2 && box.y + MIN_VISIBLE / 2 <= area.y + area.height);
    const home = reachable.reduce<Rect | null>((best, area) => (best && overlap(box, best) >= overlap(box, area) ? best : area), null);
    if (home) return fit(box, home);
  }
  const centerX = appWindow.x + appWindow.width / 2;
  const centerY = appWindow.y + appWindow.height / 2;
  const area = areas.find((item) => centerX >= item.x && centerX < item.x + item.width && centerY >= item.y && centerY < item.y + item.height) ?? areas[0]!;
  return fit({
    x: appWindow.x + appWindow.width - size.width - FIRST_MARGIN,
    y: Math.round(appWindow.y + (appWindow.height - size.height) / 2),
    width: size.width,
    height: size.height,
  }, area);
}
