import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const RENDERER_DIR = "apps/desktop/src/renderer";
const LIGHT_CSS = "apps/desktop/src/light/light.css";

interface CssRule {
  selector: string;
  body: string;
}

/** Extract leaf CSS rules (including rules nested inside @media / @container / @layer blocks). */
function parseCssRules(source: string): CssRule[] {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: CssRule[] = [];
  const stack: Array<{ kind: "wrapper" | "rule"; selector: string; body: string }> = [];
  let buf = "";

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    const top = stack[stack.length - 1];
    if (ch === ";" && top?.kind !== "rule") {
      buf = "";
      continue;
    }
    if (ch === "{") {
      const header = buf.trim();
      buf = "";
      if (/^@(?:media|container|supports|layer|keyframes)\b/i.test(header)) {
        stack.push({ kind: "wrapper", selector: header, body: "" });
      } else {
        stack.push({ kind: "rule", selector: header, body: "" });
      }
      continue;
    }
    if (ch === "}") {
      const popped = stack.pop();
      if (popped?.kind === "rule") {
        rules.push({ selector: popped.selector, body: (popped.body + buf).trim() });
      }
      buf = "";
      continue;
    }
    if (top?.kind === "rule") top.body += ch;
    else buf += ch;
  }
  return rules;
}

function allUiCssFiles(): string[] {
  const rendererCss = readdirSync(RENDERER_DIR)
    .filter((name) => name.endsWith(".css"))
    .sort()
    .map((name) => `${RENDERER_DIR}/${name}`);
  return [...rendererCss, LIGHT_CSS];
}

const LOCKED_TEXT_TOKENS: Record<string, string> = {
  "--text-micro": "11px",
  "--text-caption": "12px",
  "--text-body": "13px",
  "--text-subhead": "14px",
  "--text-title": "16px",
  "--text-page": "20px",
  "--text-display": "24px",
  "--text-code": "12px",
};

const ALLOWED_TEXT_VARS = new Set(Object.keys(LOCKED_TEXT_TOKENS).map((token) => `var(${token})`));

/** Documented reading, markdown prose, and zoomable canvas exceptions excluded from the UI chrome scale. */
function isProseOrCanvasException(file: string, selector: string): boolean {
  const base = path.basename(file);
  if (base === "styles-note.css" && /\.tiptap\b/.test(selector)) {
    return true;
  }
  if ((base === "styles-chat.css" || base === "styles-workspace.css") && /\.bubble-markdown\b/.test(selector) && !/codeblock-(?:head|btn)/.test(selector)) {
    return true;
  }
  if (
    base === "styles-canvas.css"
    && /\.wb-(?:node|card-title|text-body|group-head|ref-label|ref-head|ref-summary|ref-state)|\.react-flow__edge-text|\.mm-(?:topic|refcount|fold)/.test(selector)
  ) {
    return true;
  }
  return false;
}

describe("unified desktop typography tokens and chrome discipline", () => {
  const stylesCss = readFileSync(`${RENDERER_DIR}/styles.css`, "utf8");
  const frameCss = readFileSync(`${RENDERER_DIR}/styles-frame.css`, "utf8");
  const detailCss = readFileSync(`${RENDERER_DIR}/styles-detail.css`, "utf8");
  const popoutCss = readFileSync(`${RENDERER_DIR}/styles-popout.css`, "utf8");
  const lightCss = readFileSync(LIGHT_CSS, "utf8");

  it("defines the locked integer-px typography, line-height, weight, and tracking tokens in styles.css @theme", () => {
    const themeRule = parseCssRules(stylesCss).find((rule) => rule.selector === "@theme");
    expect(themeRule, "@theme block exists").toBeDefined();
    const theme = themeRule!.body;

    for (const [token, value] of Object.entries(LOCKED_TEXT_TOKENS)) {
      expect(theme, token).toMatch(new RegExp(`${token}:\\s*${value};`));
      expect(value).toMatch(/^\d+px$/);
    }

    const expectedLeadings: Record<string, string> = {
      "--leading-none": "1",
      "--leading-tight": "1.25",
      "--leading-snug": "1.35",
      "--leading-normal": "1.5",
      "--leading-relaxed": "1.65",
    };
    for (const [token, value] of Object.entries(expectedLeadings)) {
      expect(theme, token).toMatch(new RegExp(`${token}:\\s*${value.replace(".", "\\.")};`));
    }

    expect(theme).toMatch(/--font-weight-regular:\s*400;/);
    expect(theme).toMatch(/--font-weight-medium:\s*500;/);
    expect(theme).toMatch(/--font-weight-semibold:\s*600;/);
    expect(theme).toMatch(/--tracking-tight:\s*-0\.015em;/);
    expect(theme).toMatch(/--tracking-normal:\s*0;/);
    expect(theme).toMatch(/--tracking-eyebrow:\s*0\.03em;/);
  });

  it("sets base UI size on body, modals, and popouts without mutating html root font-size (blocks portal 16px leaks)", () => {
    const styleRules = parseCssRules(stylesCss);
    for (const rule of styleRules) {
      if (/\bhtml\b/.test(rule.selector)) {
        expect(rule.body, `html rule "${rule.selector}" must not override font-size`).not.toMatch(/\bfont-size\s*:/);
      }
    }

    const bodyRule = styleRules.find((rule) => rule.selector === "body");
    expect(bodyRule, "body base rule exists").toBeDefined();
    expect(bodyRule!.body).toMatch(/\bfont-size:\s*var\(--text-body\);/);
    expect(bodyRule!.body).toMatch(/\bline-height:\s*var\(--leading-normal\);/);

    const detailRules = parseCssRules(detailCss);
    const modalContent = detailRules.find((rule) => rule.selector === ".modal-content");
    const modalBody = detailRules.find((rule) => rule.selector === ".modal-body");
    const modalTitle = detailRules.find((rule) => rule.selector === ".modal-title");
    expect(modalContent?.body).toMatch(/\bfont-size:\s*var\(--text-body\);/);
    expect(modalContent?.body).toMatch(/\bline-height:\s*var\(--leading-normal\);/);
    expect(modalBody?.body).toMatch(/\bfont-size:\s*var\(--text-body\);/);
    expect(modalBody?.body).toMatch(/\bline-height:\s*var\(--leading-normal\);/);
    expect(modalTitle?.body).toMatch(/\bfont-size:\s*var\(--text-title\);/);
    // Paragraphs and labels must inherit from .modal-body (or nested 12px caption containers) rather than forcing a direct element override.
    expect(detailCss).not.toMatch(/:where\(\.modal-body\s+p\b/);
    expect(detailCss).toMatch(/:where\(\.modal-body h3,\s*\.modal-body h4,\s*\.modal-body h5\)\s*\{[^}]*font-size:\s*var\(--text-body\);/);

    const popoutFrame = parseCssRules(popoutCss).find((rule) => rule.selector === ".popout-frame");
    expect(popoutFrame?.body).toMatch(/\bfont-size:\s*var\(--text-body\);/);
    expect(popoutFrame?.body).toMatch(/\bline-height:\s*var\(--leading-normal\);/);

    const mangaShell = parseCssRules(frameCss).find((rule) => rule.selector === ".manga-shell");
    expect(mangaShell?.body ?? "").not.toMatch(/\bfont-size\s*:/);
    const lightShell = parseCssRules(lightCss).find((rule) => rule.selector === ".light-shell");
    expect(lightShell?.body ?? "").not.toMatch(/\bfont-size\s*:/);
  });

  it("eliminates raw px and fractional-px font-size declarations from App UI Chrome across all renderer and light stylesheets", () => {
    const violations: string[] = [];

    for (const file of allUiCssFiles()) {
      const css = readFileSync(file, "utf8");
      for (const rule of parseCssRules(css)) {
        if (rule.selector === "@theme") continue;
        const exception = isProseOrCanvasException(file, rule.selector);
        for (const match of rule.body.matchAll(/(?:^|[;\s])font-size\s*:\s*([^;]+)/gi)) {
          const value = match[1]!.trim();
          if (exception) {
            // Even in prose/canvas exceptions, reject UI-chrome-style stray px unless documented relative em or prose/canvas size.
            if (file.endsWith("styles-canvas.css") && /\d+\.\d+px\b/i.test(value)) {
              violations.push(`${file} [${rule.selector}]: fractional canvas font-size "${value}"`);
            }
            continue;
          }
          if (ALLOWED_TEXT_VARS.has(value) || value === "inherit") continue;
          violations.push(`${file} [${rule.selector}]: unapproved UI chrome font-size "${value}"`);
        }
      }
    }

    expect(violations, violations.join("\n")).toEqual([]);
  });

  it("caps App UI Chrome font-weight at 600 across all renderer and light stylesheets", () => {
    const violations: string[] = [];

    for (const file of allUiCssFiles()) {
      const css = readFileSync(file, "utf8");
      for (const rule of parseCssRules(css)) {
        if (rule.selector === "@theme") continue;
        if (isProseOrCanvasException(file, rule.selector)) continue;
        for (const match of rule.body.matchAll(/(?:^|[;\s])font-weight\s*:\s*([^;]+)/gi)) {
          const value = match[1]!.trim();
          if (/^(?:700|800|900|bold|bolder)\b/i.test(value)) {
            violations.push(`${file} [${rule.selector}]: UI chrome font-weight "${value}" exceeds 600 cap`);
          }
        }
      }
    }

    expect(violations, violations.join("\n")).toEqual([]);
  });
});
