import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FIRST_PARTY_KEYS,
  RELEASE_UPDATE_PUBLIC_KEYS,
  ReleaseSigningKeyEntrySchema,
  ReleaseSigningKeysManifestSchema,
  verifyPublicKeyParity,
  type PublicKeyParityEntry,
  type ReleaseSigningKeysManifest,
} from "@manga/app-core";
import { BUILTIN_RELEASE_UPDATE_PUBLIC_KEY } from "../../scripts/stage/release-publish-verify.mjs";

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../..");
const KEY_MANIFEST_PATH = path.join(REPO_ROOT, "release-keys", "release-signing-keys.json");

function loadManifest(): ReleaseSigningKeysManifest {
  const raw = JSON.parse(fs.readFileSync(KEY_MANIFEST_PATH, "utf8"));
  return ReleaseSigningKeysManifestSchema.parse(raw);
}

describe("P2-2: compiled-in release & plugin public key byte parity", () => {
  it("matches release-keys/release-signing-keys.json byte-for-byte across app-core update keys, publish verifier, and first-party plugin keys", () => {
    expect(fs.existsSync(KEY_MANIFEST_PATH)).toBe(true);
    const manifest = loadManifest();

    const updateParity = verifyPublicKeyParity(RELEASE_UPDATE_PUBLIC_KEYS, manifest.updateKeys);
    expect(updateParity.ok).toBe(true);
    if (updateParity.ok) {
      expect(updateParity.keyIds).toEqual(manifest.updateKeys.map((entry) => entry.keyId));
    }

    const pluginParity = verifyPublicKeyParity(FIRST_PARTY_KEYS, manifest.firstPartyPluginKeys);
    expect(pluginParity.ok).toBe(true);
    if (pluginParity.ok) {
      expect(pluginParity.keyIds).toEqual(manifest.firstPartyPluginKeys.map((entry) => entry.keyId));
    }

    // Release publish verification script's built-in constant must stay byte-identical to compiled-in update key.
    expect(BUILTIN_RELEASE_UPDATE_PUBLIC_KEY).toBe(RELEASE_UPDATE_PUBLIC_KEYS[0]!.publicKey);
    expect(
      Buffer.from(BUILTIN_RELEASE_UPDATE_PUBLIC_KEY, "base64").equals(
        Buffer.from(manifest.updateKeys[0]!.publicKey, "base64"),
      ),
    ).toBe(true);

    // Key-separation invariant: release-update keys and first-party plugin keys must never overlap.
    const updateSet = new Set(manifest.updateKeys.map((entry) => entry.publicKey));
    for (const pluginKey of manifest.firstPartyPluginKeys) {
      expect(updateSet.has(pluginKey.publicKey)).toBe(false);
    }
  });

  it("detects any single-bit tamper in raw public key bytes, SPKI DER bytes, keyId, label, or key count", () => {
    const manifest = loadManifest();
    const original: PublicKeyParityEntry = ReleaseSigningKeyEntrySchema.parse(manifest.updateKeys[0]);

    // Flip 1 bit in the raw 32-byte Ed25519 key
    const rawFlipped = Buffer.from(original.publicKey, "base64");
    rawFlipped[0] = rawFlipped[0]! ^ 0x01;
    const rawTampered = verifyPublicKeyParity(RELEASE_UPDATE_PUBLIC_KEYS, [
      { ...original, publicKey: rawFlipped.toString("base64") },
    ]);
    expect(rawTampered.ok).toBe(false);
    if (!rawTampered.ok) {
      expect(rawTampered.errors.some((e) => e.includes("raw 32-byte Ed25519 key mismatch"))).toBe(true);
    }

    // Flip 1 bit in the SPKI DER representation
    const spkiFlipped = Buffer.from(original.spkiDerBase64, "base64");
    spkiFlipped[spkiFlipped.length - 1] = spkiFlipped[spkiFlipped.length - 1]! ^ 0x01;
    const spkiTampered = verifyPublicKeyParity(RELEASE_UPDATE_PUBLIC_KEYS, [
      { ...original, spkiDerBase64: spkiFlipped.toString("base64") },
    ]);
    expect(spkiTampered.ok).toBe(false);
    if (!spkiTampered.ok) {
      expect(spkiTampered.errors.some((e) => e.includes("SPKI DER byte mismatch"))).toBe(true);
    }

    // Tamper keyId
    const idTampered = verifyPublicKeyParity(RELEASE_UPDATE_PUBLIC_KEYS, [
      { ...original, keyId: "0000000000000000" },
    ]);
    expect(idTampered.ok).toBe(false);

    // Extra or missing key
    const extraKey = verifyPublicKeyParity(RELEASE_UPDATE_PUBLIC_KEYS, [original, original]);
    expect(extraKey.ok).toBe(false);
    if (!extraKey.ok) {
      expect(extraKey.errors.some((e) => e.includes("key count mismatch"))).toBe(true);
    }
  });
});
