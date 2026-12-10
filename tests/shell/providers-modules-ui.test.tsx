/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import { ModulesPage } from "../../apps/desktop/src/renderer/pages/settings/modules-page.tsx";
import { ProvidersPage } from "../../apps/desktop/src/renderer/pages/settings/providers-page.tsx";

const i18n = createTranslator("zh-CN");
type Call = { commandId: string; input: Record<string, unknown> };
type Handler = (input: Record<string, unknown>) => unknown;

const mod = (featureId: string, wanted = true, extra: Record<string, unknown> = {}) => ({
  featureId,
  moduleId: `manga.${featureId}`,
  displayName: featureId,
  wanted,
  state: wanted ? "active" : "disabled",
  core: false,
  needs: [],
  requiredBy: [],
  ...extra,
});

function installHost(overrides: Record<string, Handler> = {}, secrets: string[] = []) {
  const calls: Call[] = [];
  let modules = [
    mod("comic"),
    mod("video"),
    mod("notes"),
    mod("projects", true, { requiredBy: ["copywriting", "mindmap", "roughcut", "whiteboard"] }),
    mod("whiteboard", true, { needs: ["projects"] }),
    mod("agent", false),
    { ...mod("settings"), core: true },
  ];
  const handlers: Record<string, Handler> = {
    "settings.getModules": () => ({ modules }),
    "settings.setModule": (input) => {
      modules = modules.map((item) => item.featureId === input.featureId ? { ...item, wanted: input.enabled as boolean, state: input.enabled ? "active" : "disabled" } : item);
      return { modules };
    },
    "metadata.providers": () => ({
      providers: [
        { id: "bangumi", displayName: "Bangumi", kind: "online", namespace: "bangumi", enabled: true, credentialConfigured: false },
        { id: "local-file", displayName: "文件内置资料", kind: "local", namespace: "local-file", enabled: true, credentialConfigured: false },
      ],
    }),
    ...overrides,
  };
  (window as unknown as { manga: unknown }).manga = {
    async command(payload: { commandId: string; input?: Record<string, unknown> }) {
      const input = payload.input ?? {};
      calls.push({ commandId: payload.commandId, input });
      const handler = handlers[payload.commandId];
      if (!handler) return { status: "ok", value: {} };
      try {
        return { status: "ok", value: handler(input) };
      } catch (error) {
        const failure = error as { code?: string; message?: string };
        return { status: "error", error: { code: failure.code ?? "INTERNAL", message: failure.message ?? "failed" } };
      }
    },
    async stashSecret(value: string) {
      secrets.push(value);
      return `secret_${secrets.length}`;
    },
  };
  return { calls, of: (id: string) => calls.filter((call) => call.commandId === id) };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("ModulesPage (4 domains, dependencies, Chinese dependency refusal)", () => {
  it("groups optional modules into 4 domains, excludes core modules, renders dependency badges, and filters by state/search", async () => {
    installHost();
    render(<ModulesPage t={i18n.t} onChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("module-projects")).toBeTruthy());
    expect(screen.queryByTestId("module-settings")).toBeNull();
    expect(within(screen.getByTestId("modules-group-media")).getByTestId("module-comic")).toBeTruthy();
    expect(within(screen.getByTestId("modules-group-organize")).getByTestId("module-notes")).toBeTruthy();
    expect(within(screen.getByTestId("modules-group-creative")).getByTestId("module-projects")).toBeTruthy();
    expect(within(screen.getByTestId("modules-group-intelligence")).getByTestId("module-agent")).toBeTruthy();
    expect(screen.getByTestId("module-required-by-projects").textContent).toContain("4 项依赖");
    expect(screen.getByTestId("module-needs-whiteboard").textContent).toContain("依赖：项目");
    expect(screen.getByTestId("module-state-video").textContent).toBe("已开启");
    expect(screen.getByTestId("module-state-agent").textContent).toBe("已关闭");

    fireEvent.click(screen.getByTestId("modules-filter-off"));
    expect(screen.getByTestId("module-agent")).toBeTruthy();
    expect(screen.queryByTestId("module-comic")).toBeNull();

    fireEvent.click(screen.getByTestId("modules-filter-all"));
    fireEvent.change(screen.getByTestId("modules-search"), { target: { value: "白板" } });
    expect(screen.getByTestId("module-whiteboard")).toBeTruthy();
    expect(screen.queryByTestId("module-comic")).toBeNull();
  });

  it("shows clear Chinese guidance listing dependent modules while preserving backend error details on refusal", async () => {
    installHost({
      "settings.setModule": () => {
        throw Object.assign(new Error("required feature projects is explicitly disabled"), { code: "DEPENDENCY_UNSATISFIED" });
      },
    });
    render(<ModulesPage t={i18n.t} onChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("module-projects")).toBeTruthy());
    fireEvent.click(screen.getByTestId("module-projects"));
    const error = await screen.findByTestId("msettings-module-error");
    expect(error.textContent).toContain("无法关闭「项目」");
    expect(error.textContent).toContain("白板");
    expect(error.textContent).toContain("projects is explicitly disabled");
    expect((screen.getByTestId("module-projects") as HTMLInputElement).checked).toBe(true);
  });
});

describe("ProvidersPage (built-in local row and online token management)", () => {
  it("shows built-in local metadata without provider-local-file testid, toggles online source, and saves/clears token via credential handle", async () => {
    const secrets: string[] = [];
    let configured = false;
    const host = installHost({
      "metadata.providers": () => ({
        providers: [
          { id: "bangumi", displayName: "Bangumi", kind: "online", namespace: "bangumi", enabled: true, credentialConfigured: configured },
          { id: "local-file", displayName: "文件内置资料", kind: "local", namespace: "local-file", enabled: true, credentialConfigured: false },
        ],
      }),
      "metadata.setProvider": (input) => {
        if (input.credentialHandle) configured = true;
        if (input.clearCredential) configured = false;
        return {};
      },
    }, secrets);

    render(<ProvidersPage t={i18n.t} onError={vi.fn()} onNotice={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("provider-bangumi")).toBeTruthy());
    expect(screen.queryByTestId("provider-local-file")).toBeNull();
    expect(screen.getByTestId("msettings-metadata").textContent).toContain("文件内置资料");

    fireEvent.change(screen.getByTestId("provider-token-bangumi"), { target: { value: "合成令牌-999" } });
    fireEvent.click(screen.getByTestId("provider-token-save-bangumi"));
    await waitFor(() => expect(screen.getByTestId("provider-token-set-bangumi")).toBeTruthy());
    expect(secrets).toEqual(["合成令牌-999"]);
    expect((screen.getByTestId("provider-token-bangumi") as HTMLInputElement).value).toBe("");

    fireEvent.click(screen.getByTestId("provider-token-clear-bangumi"));
    await waitFor(() => expect(screen.queryByTestId("provider-token-set-bangumi")).toBeNull());
    expect(host.of("metadata.setProvider").at(-1)!.input).toEqual({ providerId: "bangumi", enabled: true, clearCredential: true });
  });
});
