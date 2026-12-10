/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import { MediaPrefs, Modules, Providers, Recording, keyLabel } from "../../apps/desktop/src/renderer/pages/settings-media.tsx";
import { SettingsNav } from "../../apps/desktop/src/renderer/pages/settings/settings-nav.tsx";
import { hiddenSettingsPages } from "../../apps/desktop/src/renderer/pages/settings/settings-view.tsx";
import { DEFAULT_SHELL_PREFERENCE } from "@manga/contracts";
import { DEFAULT_RECORDING_SETTINGS, type RecordingSettings } from "../../apps/desktop/src/renderer/voice/use-recorder.ts";
import { overlayDocument } from "../../apps/desktop/src/main/overlay-model.ts";

const i18n = createTranslator("zh-CN");

type Call = { commandId: string; input: Record<string, unknown> };
type Handler = (input: Record<string, unknown>) => unknown;

const module = (featureId: string, wanted = true, extra: Record<string, unknown> = {}) => ({ featureId, moduleId: `manga.${featureId}`, displayName: featureId, wanted, state: wanted ? "active" : "disabled", core: false, ...extra });

function installHost(overrides: Record<string, Handler> = {}, secrets: string[] = []) {
  const calls: Call[] = [];
  let modules = [module("comic"), module("video"), module("metadata"), module("voice"), module("notes"), { ...module("settings"), core: true }];
  const handlers: Record<string, Handler> = {
    "settings.getModules": () => ({ modules }),
    "settings.setModule": (input) => {
      modules = modules.map((item) => item.featureId === input.featureId ? { ...item, wanted: input.enabled as boolean, state: input.enabled ? "active" : "disabled" } : item);
      return { modules };
    },
    "metadata.providers": () => ({ providers: [{ id: "bangumi", displayName: "Bangumi", kind: "online", namespace: "bangumi", enabled: true, credentialConfigured: false }, { id: "local-file", displayName: "文件内置资料", kind: "local", namespace: "local-file", enabled: true, credentialConfigured: false }] }),
    ...overrides,
  };
  (window as unknown as { manga: unknown }).manga = {
    async command(payload: { commandId: string; input?: Record<string, unknown> }) {
      const input = payload.input ?? {};
      calls.push({ commandId: payload.commandId, input });
      const handler = handlers[payload.commandId];
      if (!handler) return { status: "ok", value: {} };
      try { return { status: "ok", value: handler(input) }; } catch (error) {
        const failure = error as { code?: string; message?: string };
        return { status: "error", error: { code: failure.code ?? "INTERNAL", message: failure.message ?? "failed" } };
      }
    },
    async stashSecret(value: string) { secrets.push(value); return `secret_${secrets.length}`; },
  };
  return { calls, of: (id: string) => calls.filter((call) => call.commandId === id) };
}

const comicDefaults = { direction: "rtl", layout: "single", coverAlone: true, fit: "page", zoom: 1, autoFlipSeconds: 0, animation: "fade" } as const;
const videoDefaults = { rate: 1, rates: [0.5, 0.75, 1, 1.25, 1.5, 2, 3], customRate: 1.5, holdRate: 2, volume: 1, muted: false, seekStepSeconds: 5, autoNext: false, subtitlePlacement: "auto" as const, subtitleSizePct: 5, subtitleFont: "sans" as const, subtitleOutline: true, assStyle: "keep" as const, shotSubtitles: true, pauseOnQuickNote: false };

/**
 * Settings are separate pages now (modules, reading, recording, sources); each is rendered by its own component and shown by the
 * navigation. This puts the four components side by side, as the one old panel did, so every choice is exercised the same way. Which
 * pages the navigation offers for a set of modules is checked on its own below.
 */
function renderSettings(options: { facets?: string[]; recording?: Partial<RecordingSettings>; save?: (patch: Partial<RecordingSettings>) => Promise<boolean>; onModulesChanged?: () => void; onError?: (message: string) => void; onNotice?: (message: string) => void; comic?: (patch: unknown) => void; video?: (patch: unknown) => void } = {}) {
  const facets = new Set(options.facets ?? ["comic", "video", "metadata", "voice", "notes"]);
  const hidden = hiddenSettingsPages(facets);
  return render(
    <>
      <Modules t={i18n.t} onChanged={options.onModulesChanged ?? (() => undefined)} />
      <MediaPrefs
        t={i18n.t}
        facets={facets}
        reading={DEFAULT_SHELL_PREFERENCE.reading}
        onReading={() => undefined}
        comic={comicDefaults}
        onComic={(options.comic ?? (() => undefined)) as never}
        video={videoDefaults}
        onVideo={(options.video ?? (() => undefined)) as never}
      />
      {hidden.has("recording") ? null : <Recording t={i18n.t} settings={{ ...DEFAULT_RECORDING_SETTINGS, ...options.recording }} save={options.save ?? (async () => true)} onNotice={options.onNotice ?? (() => undefined)} />}
      {hidden.has("sources") ? null : <Providers t={i18n.t} onError={options.onError ?? (() => undefined)} onNotice={options.onNotice ?? (() => undefined)} />}
    </>,
  );
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("settings for media, recording and metadata", () => {
  it("lists the optional modules as switches and leaves out the ones the app cannot run without", async () => {
    installHost();
    renderSettings();
    await waitFor(() => expect(screen.getByTestId("module-comic")).toBeTruthy());
    expect((screen.getByTestId("module-voice") as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByTestId("module-settings")).toBeNull();
    expect(screen.getByTestId("msettings-modules").textContent).toContain("录音");
    expect(screen.getByTestId("module-state-video").textContent).toBe("已开启");
  });

  it("turns a module off, shows it as off, and tells the app to reload what is on", async () => {
    const host = installHost();
    const changed = vi.fn();
    renderSettings({ onModulesChanged: changed });
    await waitFor(() => expect(screen.getByTestId("module-video")).toBeTruthy());
    fireEvent.click(screen.getByTestId("module-video"));
    await waitFor(() => expect((screen.getByTestId("module-video") as HTMLInputElement).checked).toBe(false));
    expect(host.of("settings.setModule")[0]!.input).toEqual({ featureId: "video", enabled: false });
    expect(screen.getByTestId("module-state-video").textContent).toBe("已关闭");
    await waitFor(() => expect(changed).toHaveBeenCalled());
  });

  it("says why a module could not be turned off and leaves the switch as it was", async () => {
    installHost({ "settings.setModule": () => { throw Object.assign(new Error("required feature comic is explicitly disabled"), { code: "DEPENDENCY_UNSATISFIED" }); } });
    renderSettings();
    await waitFor(() => expect(screen.getByTestId("module-comic")).toBeTruthy());
    fireEvent.click(screen.getByTestId("module-comic"));
    await waitFor(() => expect(screen.getByTestId("msettings-module-error").textContent).toContain("comic is explicitly disabled"));
    expect((screen.getByTestId("module-comic") as HTMLInputElement).checked).toBe(true);
  });

  it("shows only the sections of the modules that are on", async () => {
    installHost();
    renderSettings({ facets: ["comic", "notes"] });
    await waitFor(() => expect(screen.getByTestId("msettings-modules")).toBeTruthy());
    expect(screen.getByTestId("msettings-comic")).toBeTruthy();
    expect(screen.queryByTestId("msettings-video")).toBeNull();
    expect(screen.queryByTestId("msettings-recording")).toBeNull();
    expect(screen.queryByTestId("msettings-metadata")).toBeNull();
  });

  it("leaves a page out of the settings navigation only when its module is off, and keeps the others reachable; the records are no page of it (A-101)", () => {
    const listed = (facets: string[]) => {
      const view = render(<SettingsNav t={i18n.t} page="general" hidden={hiddenSettingsPages(new Set(facets))} onPage={() => undefined} />);
      const ids = [...view.container.querySelectorAll("[data-testid^='settings-nav-']")].map((node) => node.getAttribute("data-testid")!.replace("settings-nav-", ""));
      view.unmount();
      return ids;
    };
    const everything = listed(["agent", "comic", "video", "metadata", "voice", "notes"]);
    expect(everything).toEqual(expect.arrayContaining(["general", "appearance", "reading", "recording", "library", "sources", "storage", "modules", "shortcuts", "models", "quick", "usage", "logs"]));
    expect(everything).not.toContain("records");
    const minimal = listed(["agent"]);
    expect(minimal).not.toContain("recording");
    expect(minimal).not.toContain("sources");
    // The pages that hold the switches and the logs stay, so a module that was turned off can always be turned on again.
    expect(minimal).toEqual(expect.arrayContaining(["general", "library", "modules", "logs"]));
    expect(listed([])).not.toEqual(expect.arrayContaining(["models", "agent", "quick", "usage"]));
  });

  it("changes recording choices one at a time", async () => {
    installHost();
    const save = vi.fn(async () => true);
    renderSettings({ save });
    fireEvent.change(screen.getByTestId("msettings-retention"), { target: { value: "discard" } });
    fireEvent.change(screen.getByTestId("msettings-duck"), { target: { value: "pause" } });
    const margin = screen.getByTestId("msettings-margin");
    fireEvent.focus(margin);
    fireEvent.change(margin, { target: { value: "450" } });
    fireEvent.blur(margin);
    fireEvent.focus(margin);
    fireEvent.change(margin, { target: { value: "99999" } });
    fireEvent.blur(margin);
    expect(save.mock.calls.map((call) => call[0])).toEqual([{ retention: "discard" }, { duckPlayback: "pause" }, { boundaryMarginMs: 450 }, { boundaryMarginMs: 2000 }]);
  });

  it("lists the microphones and chooses one, or the system default", async () => {
    installHost();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { enumerateDevices: async () => [
      { kind: "audioinput", deviceId: "default", label: "默认" }, { kind: "audioinput", deviceId: "mic1", label: "耳机麦克风" }, { kind: "videoinput", deviceId: "cam", label: "相机" },
    ] } });
    const save = vi.fn(async () => true);
    renderSettings({ save });
    await waitFor(() => expect(screen.getByRole("option", { name: "耳机麦克风" })).toBeTruthy());
    expect(screen.queryByRole("option", { name: "相机" })).toBeNull();
    fireEvent.change(screen.getByTestId("msettings-device"), { target: { value: "mic1" } });
    fireEvent.change(screen.getByTestId("msettings-device"), { target: { value: "" } });
    expect(save.mock.calls.map((call) => call[0])).toEqual([{ deviceId: "mic1" }, { deviceId: null }]);
  });

  it("keeps a chosen microphone that is no longer plugged in, so the choice is visible", async () => {
    installHost();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { enumerateDevices: async () => [] } });
    renderSettings({ recording: { deviceId: "gone" } });
    await waitFor(() => expect((screen.getByTestId("msettings-device") as HTMLSelectElement).value).toBe("gone"));
    expect(screen.getByTestId("msettings-device").textContent).not.toContain("gone");
  });

  it("picks a key by pressing it, refuses the other action's key, and lets Escape back out", async () => {
    installHost();
    const save = vi.fn(async () => true);
    renderSettings({ save });
    const hold = screen.getByTestId("msettings-hold-key");
    expect(hold.textContent).toBe("F9");
    fireEvent.click(hold);
    expect(hold.textContent).toBe("请按键…");
    fireEvent.keyDown(window, { code: "KeyR" });
    expect(save).toHaveBeenLastCalledWith({ holdKey: "KeyR" });
    // The toggle key is F8: choosing it for the hold key is refused.
    fireEvent.click(hold);
    fireEvent.keyDown(window, { code: "F8" });
    expect(screen.getByTestId("msettings-key-clash")).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(1);
    fireEvent.click(hold);
    fireEvent.keyDown(window, { code: "Escape" });
    expect(save).toHaveBeenCalledTimes(1);
    expect(hold.textContent).toBe("F9");
    expect(keyLabel("KeyR")).toBe("R");
    expect(keyLabel("Digit5")).toBe("5");
  });

  it("AT-172 restores the floating box's default position without size controls", async () => {
    installHost();
    const save = vi.fn(async () => true);
    const notices: string[] = [];
    renderSettings({ save, onNotice: (message) => notices.push(message) });
    const resetBtn = screen.getByTestId("msettings-overlay-reset");
    expect(resetBtn.textContent).toBe("恢复默认位置");
    fireEvent.click(resetBtn);
    await waitFor(() => expect(notices).toHaveLength(1));
    expect(save).toHaveBeenCalledWith({ overlay: { x: null, y: null } });
  });

  it("changes the comic and video preferences", async () => {
    installHost();
    const comic = vi.fn();
    const video = vi.fn();
    renderSettings({ comic, video });
    fireEvent.change(screen.getByTestId("msettings-comic-direction"), { target: { value: "ltr" } });
    fireEvent.click(screen.getByTestId("msettings-comic-cover"));
    const step = screen.getByTestId("msettings-video-step");
    fireEvent.focus(step);
    fireEvent.change(step, { target: { value: "10" } });
    fireEvent.blur(step);
    fireEvent.focus(step);
    fireEvent.change(step, { target: { value: "500" } });
    fireEvent.blur(step);
    fireEvent.change(screen.getByTestId("msettings-video-hold"), { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("msettings-video-autonext"));
    const pauseBox = screen.getByTestId("msettings-video-pause-quicknote") as HTMLInputElement;
    expect(pauseBox.checked).toBe(false);
    fireEvent.click(pauseBox);
    expect(comic.mock.calls.map((call) => call[0])).toEqual([{ direction: "ltr" }, { coverAlone: false }]);
    expect(video.mock.calls.map((call) => call[0])).toEqual([{ seekStepSeconds: 10 }, { seekStepSeconds: 120 }, { holdRate: 3 }, { autoNext: true }, { pauseOnQuickNote: true }]);
  });

  it("keeps the subtitles in a screenshot unless the person turns that off, and a reset of the style leaves it alone (AT-109)", async () => {
    installHost();
    const video = vi.fn();
    renderSettings({ video });
    const box = screen.getByTestId("msettings-shot-subtitles") as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.labels?.[0]?.textContent).toBe("截图带字幕");
    expect(screen.getByTestId("msettings-subtitle-preview")).toBeTruthy();
    fireEvent.click(box);
    fireEvent.click(screen.getByTestId("msettings-subtitle-reset"));
    expect(video.mock.calls.map((call) => call[0])).toEqual([
      { shotSubtitles: false },
      { subtitlePlacement: "auto", subtitleSizePct: 5, subtitleFont: "sans", subtitleOutline: true, assStyle: "keep" },
    ]);
  });

  it("changes the subtitle style, and puts it back to the standard's default in one step", async () => {
    installHost();
    const video = vi.fn();
    renderSettings({ video });
    const size = screen.getByTestId("msettings-subtitle-size");
    expect(size).toHaveProperty("value", "5");
    fireEvent.focus(size);
    fireEvent.change(size, { target: { value: "6.5" } });
    fireEvent.blur(size);
    // Out-of-range size clamps to the standard maximum on commit.
    fireEvent.focus(size);
    fireEvent.change(size, { target: { value: "20" } });
    fireEvent.blur(size);
    fireEvent.change(screen.getByTestId("msettings-subtitle-font"), { target: { value: "kai" } });
    fireEvent.change(screen.getByTestId("msettings-subtitle-placement"), { target: { value: "inside" } });
    fireEvent.click(screen.getByTestId("msettings-subtitle-outline"));
    fireEvent.change(screen.getByTestId("msettings-ass-style"), { target: { value: "standard" } });
    fireEvent.click(screen.getByTestId("msettings-subtitle-reset"));
    expect(video.mock.calls.map((call) => call[0])).toEqual([
      { subtitleSizePct: 6.5 }, { subtitleSizePct: 8 }, { subtitleFont: "kai" }, { subtitlePlacement: "inside" }, { subtitleOutline: false }, { assStyle: "standard" },
      { subtitlePlacement: "auto", subtitleSizePct: 5, subtitleFont: "sans", subtitleOutline: true, assStyle: "keep" },
    ]);
  });

  it("turns the online source off and on", async () => {
    const host = installHost();
    renderSettings();
    await waitFor(() => expect(screen.getByTestId("provider-enabled-bangumi")).toBeTruthy());
    expect(screen.queryByTestId("provider-local-file")).toBeNull();
    fireEvent.click(screen.getByTestId("provider-enabled-bangumi"));
    await waitFor(() => expect(host.of("metadata.setProvider")).toHaveLength(1));
    expect(host.of("metadata.setProvider")[0]!.input).toEqual({ providerId: "bangumi", enabled: false });
  });

  it("stores a token through the credential handle and never sends the token itself in the command", async () => {
    const secrets: string[] = [];
    const host = installHost({}, secrets);
    renderSettings();
    await waitFor(() => expect(screen.getByTestId("provider-token-bangumi")).toBeTruthy());
    expect((screen.getByTestId("provider-token-save-bangumi") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("provider-token-bangumi"), { target: { value: "合成令牌-123" } });
    fireEvent.click(screen.getByTestId("provider-token-save-bangumi"));
    await waitFor(() => expect(host.of("metadata.setProvider")).toHaveLength(1));
    expect(secrets).toEqual(["合成令牌-123"]);
    expect(host.of("metadata.setProvider")[0]!.input).toEqual({ providerId: "bangumi", enabled: true, credentialHandle: "secret_1" });
    expect(JSON.stringify(host.calls)).not.toContain("合成令牌-123");
    // The field is emptied: the token is not kept on screen.
    await waitFor(() => expect((screen.getByTestId("provider-token-bangumi") as HTMLInputElement).value).toBe(""));
  });

  it("shows that a token is saved and clears it on request", async () => {
    const host = installHost({ "metadata.providers": () => ({ providers: [{ id: "bangumi", displayName: "Bangumi", kind: "online", namespace: "bangumi", enabled: true, credentialConfigured: true }] }) });
    renderSettings();
    await waitFor(() => expect(screen.getByTestId("provider-token-set-bangumi")).toBeTruthy());
    fireEvent.click(screen.getByTestId("provider-token-clear-bangumi"));
    await waitFor(() => expect(host.of("metadata.setProvider")).toHaveLength(1));
    expect(host.of("metadata.setProvider")[0]!.input).toEqual({ providerId: "bangumi", enabled: true, clearCredential: true });
  });

  it("AT-172 drives the compact overlay DOM across silent, speaking, reduced-motion, and stopping states", () => {
    const html = overlayDocument();
    const bodyMatch = /<body>([\s\S]*?)<script>([\s\S]*?)<\/script><\/body>/.exec(html)!;
    document.body.innerHTML = bodyMatch[1]!;
    let onState: ((state: unknown) => void) | undefined;
    const stop = vi.fn();
    let reduceMotion = false;
    const prevMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({ get matches() { return reduceMotion; } }),
    });
    (window as unknown as { mangaOverlay?: unknown }).mangaOverlay = {
      onState: (listener: (state: unknown) => void) => { onState = listener; },
      stop,
    };
    try {
      new Function(bodyMatch[2]!)();
      const strings = {
        recording: "正在录音", stopping: "正在保存…", stop: "停止录音",
        keep: "保留音频", discard: "转写后清理音频", hold: "按住录音", toggle: "单击切换", mic: "麦克风",
      };
      // Silent frame: visible text is ONLY m:ss, mic is gray, aria-label carries status/mode/retention/device.
      onState!({ phase: "recording", elapsedMs: 83_000, level: 0.005, retention: "keep", mode: "toggle", label: "USB 麦克风", strings });
      expect(document.body.textContent?.trim()).toBe("1:23");
      expect(document.getElementById("mic")?.getAttribute("data-color")).toBe("#9CA3AF");
      expect(document.getElementById("box")?.getAttribute("aria-label")).toBe("正在录音 1:23，单击切换，保留音频，麦克风：USB 麦克风");

      // Speaking frame (normal motion): color deepens with volume.
      onState!({ phase: "recording", elapsedMs: 84_000, level: 0.15, retention: "keep", mode: "toggle", label: "USB 麦克风", strings });
      const softColor = document.getElementById("mic")?.getAttribute("data-color");
      onState!({ phase: "recording", elapsedMs: 84_100, level: 0.75, retention: "keep", mode: "toggle", label: "USB 麦克风", strings });
      const loudColor = document.getElementById("mic")?.getAttribute("data-color");
      expect(softColor).not.toBe("#9CA3AF");
      expect(loudColor).not.toBe(softColor);

      // Reduced motion: binary switch between #9CA3AF and #AD3268.
      reduceMotion = true;
      onState!({ phase: "recording", elapsedMs: 85_000, level: 0.12, retention: "keep", mode: "toggle", label: "USB 麦克风", strings });
      expect(document.getElementById("mic")?.getAttribute("data-color")).toBe("#AD3268");
      onState!({ phase: "recording", elapsedMs: 85_100, level: 0.9, retention: "keep", mode: "toggle", label: "USB 麦克风", strings });
      expect(document.getElementById("mic")?.getAttribute("data-color")).toBe("#AD3268");

      // Stopping: clock freezes at 1:25 even if elapsedMs jumps, mic turns gray, stop button disables; before stopping, click works.
      fireEvent.click(document.getElementById("stop")!);
      expect(stop).toHaveBeenCalledTimes(1);
      onState!({ phase: "stopping", elapsedMs: 92_000, level: 0.8, retention: "keep", mode: "toggle", label: "USB 麦克风", strings });
      expect(document.body.textContent?.trim()).toBe("1:25");
      expect(document.getElementById("mic")?.getAttribute("data-color")).toBe("#9CA3AF");
      expect((document.getElementById("stop") as HTMLButtonElement).disabled).toBe(true);
    } finally {
      delete (window as unknown as { mangaOverlay?: unknown }).mangaOverlay;
      Object.defineProperty(window, "matchMedia", { configurable: true, value: prevMatchMedia });
      document.body.innerHTML = "";
    }
  });
});
