import test from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeTerminalJson,
  sanitizeTerminalText,
  sanitizeTerminalValue,
} from "./terminal-sanitize.mjs";

test("sanitizeTerminalText escapes C0, ESC, BEL, DEL, C1 (8-bit CSI/OSC), and BiDi overrides", () => {
  const malicious = "ok\x1b[31mRED\x1b]0;pwn\x07\x08\x00\x7f\u009b31m\u009d0;title\u202eevil\u2066iso";
  const cleaned = sanitizeTerminalText(malicious);
  assert.equal(
    cleaned,
    "ok\\x1b[31mRED\\x1b]0;pwn\\x07\\x08\\x00\\x7f\\x9b31m\\x9d0;title\\u202eevil\\u2066iso",
  );
  assert.equal(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(cleaned), false);
});

test("sanitizeTerminalText preserves normal UTF-8, CJK, punctuation, and optional newlines", () => {
  const normal = "作品《轻小说》\n第二行\t状态: ok (100%)";
  assert.equal(sanitizeTerminalText(normal), normal);
  assert.equal(sanitizeTerminalText(normal, { preserveNewlines: false }), "作品《轻小说》\\x0a第二行\\x09状态: ok (100%)");
});

test("sanitizeTerminalJson recursively sanitizes nested keys and string values with zero raw control chars", () => {
  const payload = {
    status: "failed",
    "bad\x1bkey": "line1\n\x1b[2Jclear\x07",
    nested: [{ title: "anime\u009b1A\x7f", ok: true, count: 3 }],
  };
  const json = sanitizeTerminalJson(payload);
  // Raw ESC, BEL, DEL, and C1 controls must not appear anywhere in the serialized JSON.
  assert.equal(/[\u0000-\u001f\u007f-\u009f]/.test(json), false);
  const parsed = JSON.parse(json);
  assert.equal(parsed["bad\\x1bkey"], "line1\n\\x1b[2Jclear\\x07");
  assert.equal(parsed.nested[0].title, "anime\\x9b1A\\x7f");
  assert.equal(parsed.nested[0].ok, true);
  assert.equal(parsed.nested[0].count, 3);
});

test("sanitizeTerminalValue handles circular objects safely", () => {
  const obj = { name: "a\x07b" };
  obj.self = obj;
  const safe = sanitizeTerminalValue(obj);
  assert.equal(safe.name, "a\\x07b");
  assert.equal(safe.self, "[Circular]");
});
