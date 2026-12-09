/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createTranslator } from "@manga/i18n";
import { Toasts } from "../../apps/desktop/src/renderer/components/toast.tsx";
import { MatchHost } from "../../apps/desktop/src/renderer/pages/work-match.tsx";

const i18n = createTranslator("zh-CN");

afterEach(() => {
  Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
  cleanup();
});

function themeBlock(css: string, head: string): string {
  const start = css.indexOf(head);
  expect(start, head).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start));
}

function tokenHex(block: string, name: string): string | null {
  const match = block.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6,8})\\s*;`));
  return match?.[1] ?? null;
}

const channel = (value: number) => {
  const unit = value / 255;
  return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) =>
  0.2126 * channel(parseInt(hex.slice(1, 3), 16))
  + 0.7152 * channel(parseInt(hex.slice(3, 5), 16))
  + 0.0722 * channel(parseInt(hex.slice(5, 7), 16));
const contrast = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
};

describe("a notice with one follow-up action", () => {
  it("shows the action beside the notice, runs it once, and closes the notice", () => {
    const action = vi.fn();
    const close = vi.fn();
    render(<Toasts notice="导入完成" noticeAction={{ label: "匹配 Bangumi", onClick: action }} closeLabel="关闭" onCloseNotice={close} onCloseError={() => undefined} />);
    expect(screen.getByTestId("toast-notice").textContent).toContain("导入完成");
    fireEvent.click(screen.getByTestId("toast-notice-action"));
    expect(action).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("shows no action button when none is given", () => {
    render(<Toasts notice="已保存" closeLabel="关闭" onCloseNotice={() => undefined} onCloseError={() => undefined} />);
    expect(screen.queryByTestId("toast-notice-action")).toBeNull();
  });

  it("portals out of shell-main's isolated stacking context to document.body and follows screen fullscreen", () => {
    const fullscreenHost = document.createElement("div");
    fullscreenHost.className = "video-shell";
    document.body.appendChild(fullscreenHost);
    try {
      render(
        <div className="shell-body">
          <main className="shell-main" data-testid="shell-main">
            <Toasts
              notice="笔记已删除，可在“设置 → 记录”里恢复"
              noticeAction={{ label: "撤销", onClick: () => undefined }}
              closeLabel="关闭"
              onCloseNotice={() => undefined}
              onCloseError={() => undefined}
            />
          </main>
          <aside className="shell-dock" data-testid="shell-dock" />
        </div>,
      );

      const shellMain = screen.getByTestId("shell-main");
      const toasts = screen.getByTestId("toasts");
      // Must escape `.shell-main` (`isolation: isolate`) so later siblings (`.shell-divider`, `.shell-dock`) cannot paint over the toast.
      expect(shellMain.contains(toasts)).toBe(false);
      expect(toasts.parentElement).toBe(document.body);

      // Entering browser screen fullscreen moves toasts into the fullscreen element; exiting returns them to document.body.
      act(() => {
        Object.defineProperty(document, "fullscreenElement", { configurable: true, value: fullscreenHost });
        document.dispatchEvent(new Event("fullscreenchange"));
      });
      expect(screen.getByTestId("toasts").parentElement).toBe(fullscreenHost);

      act(() => {
        Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
        document.dispatchEvent(new Event("fullscreenchange"));
      });
      expect(screen.getByTestId("toasts").parentElement).toBe(document.body);
    } finally {
      fullscreenHost.remove();
    }
  });

  it("keeps toast styling opaque with semantic surface tokens, readable contrast in light/dark themes, and top stacking z-index", () => {
    const wsCss = readFileSync("apps/desktop/src/renderer/styles-workspace.css", "utf8");
    const themeCss = readFileSync("apps/desktop/src/renderer/styles.css", "utf8");

    const toastsRule = wsCss.match(/\.toasts\s*\{([^}]*)\}/)?.[1] ?? "";
    const toastRule = wsCss.match(/\.toast\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(toastsRule).toContain("position: fixed");
    const zIndex = Number(toastsRule.match(/z-index:\s*(\d+)/)?.[1] ?? 0);
    // Above shell-divider (5), shell-top (40), dock overlay (45), modal (61), and fullscreen edge handle (64).
    expect(zIndex).toBeGreaterThanOrEqual(70);

    expect(toastRule).toContain("background: var(--color-surface)");
    expect(toastRule).toContain("color: var(--color-text)");
    expect(toastRule).toContain("border: 1px solid var(--color-border)");
    expect(toastRule).toContain("box-shadow: var(--shadow-popover)");
    expect(toastRule).not.toMatch(/transparent|rgba\(|--color-glass-surface|backdrop-filter|\bopacity:/);

    const lightBlock = themeBlock(themeCss, "@theme {");
    const darkBlock = themeBlock(themeCss, ':root[data-theme="dark"] {');
    for (const [name, block] of [["light", lightBlock], ["dark", darkBlock]] as const) {
      const surface = tokenHex(block, "color-surface");
      const text = tokenHex(block, "color-text");
      const dangerText = tokenHex(block, "color-danger-text");
      // Strictly 6-digit hex (no alpha channel) so the toast surface is 100% opaque in both themes.
      expect(surface, `${name} --color-surface`).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(text, `${name} --color-text`).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(dangerText, `${name} --color-danger-text`).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(contrast(text!, surface!), `${name} toast text contrast`).toBeGreaterThanOrEqual(7);
      expect(contrast(dangerText!, surface!), `${name} toast danger contrast`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("the match dialog opened for a work that is not on screen", () => {
  const host = (works: (input: Record<string, unknown>) => unknown) => {
    const calls: Array<{ commandId: string; input: Record<string, unknown> }> = [];
    (window as unknown as { manga: unknown }).manga = {
      async command(payload: { commandId: string; input?: Record<string, unknown> }) {
        calls.push({ commandId: payload.commandId, input: payload.input ?? {} });
        if (payload.commandId === "works.get") {
          try { return { status: "ok", value: works(payload.input ?? {}) }; } catch (error) { return { status: "error", error: { code: "NOT_FOUND", message: (error as Error).message } }; }
        }
        return { status: "ok", value: payload.commandId === "metadata.candidates" ? { candidates: [] } : {} };
      },
    };
    return calls;
  };
  const work = { id: "w9", title: "刚导入的作品", mediaKind: "comic", linked: false, resources: [], fields: {}, links: [], snapshots: [], override: { fields: {}, locked: [], cleared: [] } };

  it("loads the work, then opens with its title in the box", async () => {
    const calls = host(() => work);
    render(<MatchHost t={i18n.t} workId="w9" formatDate={i18n.formatDate} onClose={() => undefined} onApplied={() => undefined} onOpenExternal={() => undefined} onError={() => undefined} />);
    expect(screen.queryByTestId("work-match")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("work-match")).toBeTruthy());
    expect((screen.getByTestId("match-query") as HTMLInputElement).value).toBe("刚导入的作品");
    expect(calls.find((call) => call.commandId === "works.get")?.input).toEqual({ workId: "w9" });
    // Opening writes nothing.
    expect(calls.filter((call) => call.commandId === "metadata.link")).toHaveLength(0);
  });

  it("reports a work that cannot be read and closes instead of showing an empty dialog", async () => {
    host(() => { throw new Error("no such work"); });
    const closed = vi.fn();
    const errors: string[] = [];
    render(<MatchHost t={i18n.t} workId="gone" formatDate={i18n.formatDate} onClose={closed} onApplied={() => undefined} onOpenExternal={() => undefined} onError={(message) => errors.push(message)} />);
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect(errors).toEqual(["no such work"]);
    expect(screen.queryByTestId("work-match")).toBeNull();
  });
});
