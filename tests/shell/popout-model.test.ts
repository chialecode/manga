import { describe, expect, it } from "vitest";
import { permissionAllowed } from "../../apps/desktop/src/main/permissions.ts";
import { placePopout, popoutKindOf, popoutsStayInactive, POPOUT_FRAME_PREFIX, POPOUT_SIZE } from "../../apps/desktop/src/main/popout-model.ts";
import { POPOUT_FRAME_PREFIX as PAGE_PREFIX } from "../../apps/desktop/src/renderer/lib/popout.tsx";

const APP = "file:///opt/manga/renderer/main_window/index.html";
const primary = { x: 0, y: 0, width: 1920, height: 1040 };
const left = { x: -1600, y: 100, width: 1600, height: 860 };
const appWindow = { x: 200, y: 100, width: 1400, height: 820 };

describe("the tool windows of the app window (A-149)", () => {
  it("lets through only a blank page named for 对话, 速记, the screenshot or 加入粗剪", () => {
    expect(PAGE_PREFIX).toBe(POPOUT_FRAME_PREFIX);
    for (const kind of ["chat", "note", "shot", "roughcut"] as const) {
      expect(popoutKindOf({ url: "about:blank", frameName: `${POPOUT_FRAME_PREFIX}${kind}` })).toBe(kind);
    }
    expect(popoutKindOf({ url: "", frameName: `${POPOUT_FRAME_PREFIX}note` })).toBe("note");
    // Any page with an address, another name, or no name is refused: the app window opens nothing else.
    expect(popoutKindOf({ url: "https://example.com/", frameName: `${POPOUT_FRAME_PREFIX}chat` })).toBeNull();
    expect(popoutKindOf({ url: APP, frameName: `${POPOUT_FRAME_PREFIX}chat` })).toBeNull();
    expect(popoutKindOf({ url: "about:blank", frameName: `${POPOUT_FRAME_PREFIX}dock` })).toBeNull();
    expect(popoutKindOf({ url: "about:blank", frameName: "chat" })).toBeNull();
    expect(popoutKindOf({ url: "about:blank", frameName: "" })).toBeNull();
  });

  it("opens one never moved at the right of the app window, in the middle of its height, at its own size", () => {
    const chat = POPOUT_SIZE.chat;
    expect(placePopout("chat", undefined, [primary], appWindow)).toEqual({
      x: appWindow.x + appWindow.width - chat.width - 24,
      y: Math.round(appWindow.y + (appWindow.height - chat.height) / 2),
      width: chat.width,
      height: chat.height,
    });
    // An app window against the screen's right edge: the popout stays on the screen.
    const atEdge = placePopout("note", null, [primary], { x: 1200, y: 0, width: 720, height: 1040 });
    expect(atEdge.x + atEdge.width).toBeLessThanOrEqual(primary.x + primary.width);
  });

  it("opens where it was left, on any screen, with the size it was given", () => {
    const there = { x: -1200, y: 300, width: 500, height: 600 };
    expect(placePopout("chat", there, [primary, left], appWindow)).toEqual(there);
    // Partly off the edge of its screen: pulled in, size kept.
    expect(placePopout("note", { x: 1700, y: 900, width: 460, height: 260 }, [primary, left], appWindow)).toEqual({ x: 1460, y: 780, width: 460, height: 260 });
    // A screen smaller than it was: made to fit, never smaller than it can be.
    const small = { x: 0, y: 0, width: 800, height: 500 };
    const fitted = placePopout("chat", { x: 10, y: 10, width: 1200, height: 900 }, [small], { x: 0, y: 0, width: 800, height: 500 });
    expect(fitted).toEqual({ x: 0, y: 0, width: 800, height: 500 });
  });

  it("keeps one that straddles two screens on the screen with most of it", () => {
    // Mostly on the left screen, its right edge over the primary one: it stays on the left screen.
    const straddling = { x: -400, y: 300, width: 460, height: 260 };
    expect(placePopout("note", straddling, [primary, left], appWindow)).toEqual({ x: -460, y: 300, width: 460, height: 260 });
    // Mostly on the primary one: pulled onto it.
    expect(placePopout("note", { x: -60, y: 300, width: 460, height: 260 }, [primary, left], appWindow)).toEqual({ x: 0, y: 300, width: 460, height: 260 });
  });

  it("puts one left on a screen that is gone back beside the app window", () => {
    const gone = { x: 4000, y: 200, width: 420, height: 640 };
    expect(placePopout("chat", gone, [primary], appWindow)).toEqual(placePopout("chat", undefined, [primary], appWindow));
    // Its top row has to be reachable: a place with the top above the screen is not kept.
    expect(placePopout("shot", { x: 300, y: -400, width: 380, height: 440 }, [primary], appWindow)).toEqual(placePopout("shot", undefined, [primary], appWindow));
  });

  it("lets a tool window copy, and nothing else", () => {
    const popout = { requestingUrl: "about:blank", appUrl: APP, fromAppWindow: false, fromPopout: true };
    expect(permissionAllowed({ ...popout, permission: "clipboard-sanitized-write" })).toBe(true);
    expect(permissionAllowed({ ...popout, requestingUrl: APP, permission: "clipboard-sanitized-write" })).toBe(true);
    for (const permission of ["media", "fullscreen", "local-fonts", "clipboard-read", "notifications"]) {
      expect(permissionAllowed({ ...popout, permission, mediaTypes: ["audio"] }), permission).toBe(false);
    }
    expect(permissionAllowed({ ...popout, requestingUrl: "https://example.com/", permission: "clipboard-sanitized-write" })).toBe(false);
    // The app window keeps what it had.
    expect(permissionAllowed({ permission: "fullscreen", requestingUrl: APP, appUrl: APP, fromAppWindow: true })).toBe(true);
  });

  it("keeps popouts inactive under smoke, hidden test, test channel, and test identities while leaving normal user modes focused (#186)", () => {
    // Normal MANGA and MANGA Dev sessions take focus as expected.
    expect(popoutsStayInactive({ smoke: false, hideWindow: false, testIdentity: false, channel: "release" })).toBe(false);
    expect(popoutsStayInactive({ smoke: false, hideWindow: false, testIdentity: false, channel: "development" })).toBe(false);
    // Test installation identities (MANGA Test / MANGA Dev Test).
    expect(popoutsStayInactive({ smoke: false, hideWindow: false, testIdentity: true, channel: "release" })).toBe(true);
    expect(popoutsStayInactive({ smoke: false, hideWindow: false, testIdentity: true, channel: "development" })).toBe(true);
    // Smoke walks (`--manga-smoke`), hidden test runs (`MANGA_WINDOW_HIDDEN=1`), and the test channel.
    expect(popoutsStayInactive({ smoke: true, hideWindow: true, testIdentity: false, channel: "development" })).toBe(true);
    expect(popoutsStayInactive({ smoke: true, hideWindow: false, testIdentity: false, channel: "release" })).toBe(true);
    expect(popoutsStayInactive({ smoke: false, hideWindow: true, testIdentity: false, channel: "release" })).toBe(true);
    expect(popoutsStayInactive({ smoke: false, hideWindow: false, testIdentity: false, channel: "test" })).toBe(true);
  });
});
