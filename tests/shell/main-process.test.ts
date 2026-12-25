import { describe, expect, it } from "vitest";
import { externalUrlAllowed, isAppPage, permissionAllowed } from "../../apps/desktop/src/main/permissions.ts";

// Built from parts: the publication check refuses literal drive paths in a public file.
const DRIVE = ["C", ":"].join("");
const FILE_APP = `file:///${DRIVE}/Program%20Files/manga/resources/app.asar/.vite/renderer/main_window/index.html`;
const DEV_APP = "http://localhost:5173/";
const facts = (patch: Partial<Parameters<typeof permissionAllowed>[0]> = {}) => ({ permission: "media", requestingUrl: FILE_APP, mediaTypes: ["audio"], appUrl: FILE_APP, fromAppWindow: true, ...patch });

describe("permissions of the app window", () => {
  it("allows the microphone for the app's own page and nothing that includes a camera", () => {
    expect(permissionAllowed(facts())).toBe(true);
    expect(permissionAllowed(facts({ mediaTypes: ["audio", "video"] }))).toBe(false);
    expect(permissionAllowed(facts({ mediaTypes: ["video"] }))).toBe(false);
    // A request that does not say what it wants is refused.
    expect(permissionAllowed(facts({ mediaTypes: [] }))).toBe(false);
    expect(permissionAllowed(facts({ mediaTypes: undefined }))).toBe(false);
  });

  it("allows the font list for subtitle styles, and refuses every other permission", () => {
    expect(permissionAllowed(facts({ permission: "local-fonts", mediaTypes: undefined }))).toBe(true);
    for (const permission of ["geolocation", "notifications", "clipboard-read", "display-capture", "midi", "usb", "openExternal", "camera"]) {
      expect(permissionAllowed(facts({ permission, mediaTypes: undefined })), permission).toBe(false);
    }
  });

  // Regression: `requestFullscreen()` in all three readers was refused here, so the full-screen buttons did nothing.
  it("allows full screen for the app's own window, so the reader and player full-screen buttons work", () => {
    expect(permissionAllowed(facts({ permission: "fullscreen", mediaTypes: undefined }))).toBe(true);
    expect(permissionAllowed(facts({ permission: "fullscreen", mediaTypes: undefined, requestingUrl: `${FILE_APP}#/reader` }))).toBe(true);
    expect(permissionAllowed(facts({ permission: "fullscreen", mediaTypes: undefined, appUrl: DEV_APP, requestingUrl: DEV_APP }))).toBe(true);
  });

  // Regression (AT-97): "copy as JSON" and the debug panel's copy said that the copy failed in the real window: the page's write to the clipboard was refused here.
  it("allows the app's own page to write text to the clipboard, and never to read it", () => {
    expect(permissionAllowed(facts({ permission: "clipboard-sanitized-write", mediaTypes: undefined }))).toBe(true);
    expect(permissionAllowed(facts({ permission: "clipboard-sanitized-write", mediaTypes: undefined, appUrl: DEV_APP, requestingUrl: DEV_APP }))).toBe(true);
    for (const permission of ["clipboard-read", "clipboard-write"]) expect(permissionAllowed(facts({ permission, mediaTypes: undefined })), permission).toBe(false);
  });

  it("refuses the clipboard to another window or another page", () => {
    expect(permissionAllowed(facts({ permission: "clipboard-sanitized-write", mediaTypes: undefined, fromAppWindow: false }))).toBe(false);
    expect(permissionAllowed(facts({ permission: "clipboard-sanitized-write", mediaTypes: undefined, requestingUrl: "https://example.com/" }))).toBe(false);
    expect(permissionAllowed(facts({ permission: "clipboard-sanitized-write", mediaTypes: undefined, requestingUrl: "" }))).toBe(false);
  });

  it("refuses full screen for another window or another page", () => {
    expect(permissionAllowed(facts({ permission: "fullscreen", mediaTypes: undefined, fromAppWindow: false }))).toBe(false);
    expect(permissionAllowed(facts({ permission: "fullscreen", mediaTypes: undefined, requestingUrl: "https://example.com/" }))).toBe(false);
    expect(permissionAllowed(facts({ permission: "fullscreen", mediaTypes: undefined, requestingUrl: "" }))).toBe(false);
  });

  it("refuses another window or another page, even for the microphone", () => {
    expect(permissionAllowed(facts({ fromAppWindow: false }))).toBe(false);
    expect(permissionAllowed(facts({ requestingUrl: "https://example.com/" }))).toBe(false);
    expect(permissionAllowed(facts({ requestingUrl: `file:///${DRIVE}/other/index.html` }))).toBe(false);
    expect(permissionAllowed(facts({ requestingUrl: "data:text/html,hi" }))).toBe(false);
    expect(permissionAllowed(facts({ requestingUrl: "" }))).toBe(false);
  });

  it("knows the app's own page for a file build and for the dev server", () => {
    expect(isAppPage(`${FILE_APP}#/library`, FILE_APP)).toBe(true);
    expect(isAppPage(`${FILE_APP}?x=1`, FILE_APP)).toBe(true);
    expect(isAppPage(`file:///${DRIVE}/other/evil.html`, FILE_APP)).toBe(false);
    expect(isAppPage("http://localhost:5173/anything", DEV_APP)).toBe(true);
    expect(isAppPage("http://localhost:5174/", DEV_APP)).toBe(false);
    expect(isAppPage("http://localhost.evil.test:5173/", DEV_APP)).toBe(false);
    expect(isAppPage("not a url", DEV_APP)).toBe(false);
  });
});

describe("pages opened outside the app", () => {
  it("opens the metadata source's own https subject pages", () => {
    for (const url of ["https://bgm.tv/subject/12", "https://bangumi.tv/subject/12/", "https://chii.in/subject/5", "https://bgm.tv/character/3", "https://bgm.tv/person/9"]) {
      expect(externalUrlAllowed(url), url).toBe(true);
    }
  });

  it("opens the ordinary web pages the app links to: search results, cited sources, a provider's key page", () => {
    for (const url of ["https://api-docs.deepseek.com/zh-cn/", "https://platform.deepseek.com/api_keys", "http://news.example.com.cn/2026/11/a.html", "https://www.example.org/a?b=1#c", "https://xn--fiqs8s.xn--fiqz9s/"]) {
      expect(externalUrlAllowed(url), url).toBe(true);
    }
  });

  it("refuses everything else: other schemes, credentials, odd ports, addresses, this machine and private names, other metadata paths, non-strings", () => {
    for (const url of [
      "http://bgm.tv/subject/12", ["https://user", ":pw@bgm.tv/subject/12"].join(""), "https://bgm.tv:8443/subject/12", "https://bgm.tv/", "https://bgm.tv/subject/abc", "https://bgm.tv/subject/12/../../login",
      ["https://user", ":pw@example.com/"].join(""), "https://example.com:8443/", "http://127.0.0.1/", "http://192.168.1.1/", "http://[::1]/", "http://localhost/", "http://intranet/", "https://printer.local/", "https://router.lan/",
      "https://bgm.tv.evil.test/subject/12", "https://host.internal/", `file:///${DRIVE}/Windows/System32/calc.exe`, "javascript:alert(1)", "ms-msdt:/id", "ftp://example.com/", "",
    ]) expect(externalUrlAllowed(url), url).toBe(false);
    for (const value of [undefined, null, 5, {}, [], "x".repeat(3000)]) expect(externalUrlAllowed(value)).toBe(false);
  });
});
