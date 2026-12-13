/**
 * Terminal control-character sanitizer for CLI, stage, and diagnostic outputs (P2-3).
 *
 * Escapes C0 controls (U+0000..U+001F), DEL (U+007F), C1 controls (U+0080..U+009F),
 * and Unicode BiDi override/isolate controls so untrusted file names, titles, or remote
 * strings can never inject ANSI/OSC escape sequences into a developer's or CI terminal.
 */

const ESCAPABLE_ALL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const ESCAPABLE_KEEP_WS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

function escapeControlChar(ch) {
  const code = ch.charCodeAt(0);
  if (code <= 0xff) {
    return `\\x${code.toString(16).padStart(2, "0")}`;
  }
  return `\\u${code.toString(16).padStart(4, "0")}`;
}

/**
 * Escapes C0/DEL/C1 and BiDi terminal control characters in diagnostic text.
 * By default preserves `\t`, `\n`, and `\r` so multiline logs remain readable.
 */
export function sanitizeTerminalText(input, { preserveNewlines = true } = {}) {
  const text = String(input ?? "");
  const re = preserveNewlines ? ESCAPABLE_KEEP_WS_RE : ESCAPABLE_ALL_RE;
  return text.replace(re, escapeControlChar);
}

/**
 * Recursively sanitizes string keys and string values in a JSON-serializable structure
 * so neither raw C0/DEL/C1 controls nor BiDi overrides can appear in emitted JSON.
 */
export function sanitizeTerminalValue(value, seen = new WeakSet()) {
  if (typeof value === "string") {
    return sanitizeTerminalText(value, { preserveNewlines: true });
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeTerminalValue(item, seen));
  }
  if (value instanceof Date) return value.toISOString();
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const safeKey = sanitizeTerminalText(k, { preserveNewlines: false });
    out[safeKey] = sanitizeTerminalValue(v, seen);
  }
  return out;
}

/**
 * Serializes a value to JSON after sanitizing all nested strings and keys for terminal safety.
 * Guarantees the returned string contains zero raw C0 (other than JSON whitespace), DEL, or C1 controls.
 */
export function sanitizeTerminalJson(value, space) {
  return JSON.stringify(sanitizeTerminalValue(value), null, space);
}
