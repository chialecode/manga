import { z } from "zod";

/**
 * Plugin packages (PLUG-04): what a package says about itself, and the words the host uses for what it may do. A package is a zip of a manifest,
 * a payload and a signature. The manifest is a claim; only the signature checked against a key the host trusts turns it into an identity.
 */
export const PLUGIN_FORMAT = "manga-plugin-v1";
export const PLUGIN_SIGNATURE_FORMAT = "manga-plugin-signature-v1";

/**
 * What a plugin may ask the host for. The host only checks these at its own doors (the requests a plugin makes of the host); it does not
 * confine what the plugin's process does by itself, which is why an executable plugin is accepted only from a publisher the user trusts.
 */
export const PLUGIN_PERMISSIONS = ["network", "files", "library-import"] as const;
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

/** The places in the application a plugin can fill. A slot names one job, and the application decides who does it among the enabled plugins. */
export const PLUGIN_SLOTS = ["acquisition.engine", "model.provider", "acquisition.source"] as const;

/** Slots a package fills by declaration alone, with no entry and no process: the host does the work through its own adapters (计划 4.1, A-161). */
export const DECLARATIVE_SLOTS: readonly PluginSlot[] = ["model.provider", "acquisition.source"];
export type PluginSlot = (typeof PLUGIN_SLOTS)[number];

/** The parts of the interface a plugin turns on while it is enabled. */
export const PLUGIN_FACETS = ["acquisition"] as const;
export type PluginFacet = (typeof PLUGIN_FACETS)[number];

/** Why the host trusts a package's signature: the key is one of the application's own, or the person said to trust it. */
export type PluginTrust = "first-party" | "user" | "unknown";

const name = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const version = z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/, "a version is three numbers: 1.2.3");
const hasTraversalSegment = (relPath: string): boolean => relPath.split("/").some((segment) => segment === "." || segment === "..");

export const PluginManifestSchema = z.object({
  format: z.literal(PLUGIN_FORMAT),
  id: z.string().min(2).max(64).regex(name),
  name: z.string().trim().min(1).max(80),
  version,
  publisher: z.object({ id: z.string().min(2).max(64).regex(name), name: z.string().trim().min(1).max(80) }).strict(),
  description: z.string().max(500),
  /** The versions of the application the plugin works with. */
  host: z.object({ min: version, max: version.optional() }).strict(),
  permissions: z.array(z.enum(PLUGIN_PERMISSIONS)).max(PLUGIN_PERMISSIONS.length),
  /** The file under the payload that runs in its own process; null for a package that only declares what it provides. */
  entry: z.string().min(1).max(200).nullable(),
  provides: z.array(z.object({ slot: z.enum(PLUGIN_SLOTS), id: z.string().min(1).max(64).regex(name) }).strict()).max(8),
  facets: z.array(z.enum(PLUGIN_FACETS)).max(PLUGIN_FACETS.length),
  /** The provider file under the payload (`manga-provider-v1`); required by, and only allowed with, the `model.provider` slot. */
  provider: z.string().min(1).max(200).regex(/^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.json$/).refine((value) => !hasTraversalSegment(value), "path traversal segments are not allowed").optional(),
  /** The acquisition source file under the payload (`manga-acquisition-source-v1`); required by, and only allowed with, the `acquisition.source` slot. */
  source: z.string().min(1).max(200).regex(/^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.json$/).refine((value) => !hasTraversalSegment(value), "path traversal segments are not allowed").optional(),
}).strict().superRefine((manifest, ctx) => {
  const dupes = (items: string[]) => new Set(items).size !== items.length;
  if (dupes(manifest.permissions)) ctx.addIssue({ code: "custom", message: "a permission is listed twice", path: ["permissions"] });
  if (dupes(manifest.facets)) ctx.addIssue({ code: "custom", message: "a facet is listed twice", path: ["facets"] });
  if (dupes(manifest.provides.map((item) => `${item.slot}/${item.id}`))) ctx.addIssue({ code: "custom", message: "a slot is filled twice", path: ["provides"] });
  if (manifest.entry !== null && (!/^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:mjs|cjs|js)$/.test(manifest.entry) || hasTraversalSegment(manifest.entry))) ctx.addIssue({ code: "custom", message: "the entry is not a script inside the payload", path: ["entry"] });
  const declarative = manifest.provides.filter((item) => DECLARATIVE_SLOTS.includes(item.slot));
  const providesModel = manifest.provides.some((item) => item.slot === "model.provider");
  const providesSource = manifest.provides.some((item) => item.slot === "acquisition.source");
  if (manifest.entry === null && manifest.provides.length > declarative.length) ctx.addIssue({ code: "custom", message: "a package with no entry cannot fill a slot", path: ["provides"] });
  if (manifest.entry !== null && declarative.length) ctx.addIssue({ code: "custom", message: "a declarative slot is filled only by a package with no entry", path: ["provides"] });
  if (declarative.length > 1) ctx.addIssue({ code: "custom", message: "a package provides one declarative contribution", path: ["provides"] });
  if (manifest.provider && manifest.source) ctx.addIssue({ code: "custom", message: "a package cannot declare both provider and source files", path: ["source"] });
  if (providesModel && !manifest.provider) ctx.addIssue({ code: "custom", message: "a provider package names its provider file", path: ["provider"] });
  if (!providesModel && manifest.provider) ctx.addIssue({ code: "custom", message: "only a provider package names a provider file", path: ["provider"] });
  if (providesSource && !manifest.source) ctx.addIssue({ code: "custom", message: "an acquisition source package names its source file", path: ["source"] });
  if (!providesSource && manifest.source) ctx.addIssue({ code: "custom", message: "only an acquisition source package names a source file", path: ["source"] });
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export const PluginSignatureSchema = z.object({
  format: z.literal(PLUGIN_SIGNATURE_FORMAT),
  algorithm: z.literal("ed25519"),
  /** The first 16 hex digits of the SHA-256 of the raw public key. */
  keyId: z.string().regex(/^[a-f0-9]{16}$/),
  signedAt: z.string().max(40),
  signature: z.string().min(40).max(200),
}).strict();
export type PluginSignature = z.infer<typeof PluginSignatureSchema>;

/** Why a package or a request about one was refused; each has a sentence of its own in the plugin page. */
export const PLUGIN_REFUSALS = [
  "format", "size", "unsafe", "manifest", "entry", "unsigned", "signature", "untrusted", "incompatible", "permissions",
  "same-version", "older", "unknown", "disabled", "integrity", "no-previous", "running", "key", "source", "provider", "source-file",
] as const;
export type PluginRefusal = (typeof PLUGIN_REFUSALS)[number];
