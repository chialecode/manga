import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PluginManifestSchema, type SiteKind, type SiteBinding } from "@manga/contracts";
import { buildPluginPackage } from "../../packages/app-core/src/plugins/package.ts";
import { makeKey, tmpDir } from "./plugin-fixtures.ts";

export const sitePublisher = makeKey("测试站点发布者");

function siteManifest(kind: SiteKind) {
  const file = path.join(import.meta.dirname, "../../plugins/site-" + kind, "plugin.json");
  return PluginManifestSchema.parse(JSON.parse(readFileSync(file, "utf8")).manifest);
}

export function siteFixture<K extends SiteKind>(kind: K): SiteBinding<K> {
  return { ...siteManifest(kind).site, signal: new AbortController().signal } as SiteBinding<K>;
}

export function sitePackage(kind: SiteKind, version = "1.0.0", configure?: (manifest: ReturnType<typeof siteManifest>) => void) {
  const file = path.join(tmpDir(), kind + ".manga-plugin");
  const manifest = { ...siteManifest(kind), version };
  configure?.(manifest);
  writeFileSync(file, buildPluginPackage({ manifest, files: {}, privateKeyPem: sitePublisher.privateKeyPem }));
  return { path: file };
}
