import { describe, expect, it, vi } from "vitest";
import { startApp } from "../helpers/app.ts";
import { sitePackage, sitePublisher } from "../helpers/sites.ts";

const kinds = ["bangumi", "dandanplay", "webpage", "trackers", "asr", "updates"] as const;

describe("optional site integrations", () => {
  it("adopts a new endpoint and response envelope from an upgraded package without restarting", async () => {
    const netFetch = vi.fn(async (_url: string) => Response.json({ result: { items: [{ id: 7, type: 2, name: "Synthetic" }] } }));
    const { app } = await startApp({ sites: ["bangumi"], options: { netFetch } });
    try {
      const upgrade = sitePackage("bangumi", "1.1.0", ({ site }) => {
        if (site?.kind !== "bangumi") throw new Error("wrong fixture");
        site.paths.search = "/v1/find";
        site.responseFields.search = { data: ["result", "items"] };
      });
      await app.plugins.install(upgrade, ["network"]);
      const result = await app.bangumiClient.search({ keyword: "Synthetic" });
      expect(result.subjects[0]?.id).toBe(7);
      expect(netFetch.mock.calls[0]?.[0]).toContain("/v1/find?");
      await app.plugins.uninstall("manga.site-bangumi", false);
      await expect(app.bangumiClient.search({ keyword: "Synthetic" })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
      expect(netFetch).toHaveBeenCalledTimes(1);
    } finally {
      app.close();
    }
  });

  it("requires explicit network permission, revokes in-flight work on upgrade and removes each site independently", async () => {
    const netFetch = vi.fn(async () => new Response("{}"));
    const { app } = await startApp({ options: { plugins: { firstPartyKeys: [sitePublisher] }, netFetch } });
    try {
      expect(app.metadata.providers().providers.map((item) => item.kind)).toEqual(["local"]);
      await expect(app.bangumiClient.subject(1)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
      await expect(app.dandan.searchEpisodes("example", 1)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
      await expect(app.research.fetch("https://example.org")).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
      expect(app.asrModels.list().every((model) => !model.sources.length)).toBe(true);
      expect(netFetch).not.toHaveBeenCalled();
      for (const kind of kinds) {
        const pkg = sitePackage(kind);
        await expect(app.plugins.install(pkg, [])).rejects.toMatchObject({ code: "FORBIDDEN" });
        await app.plugins.install(pkg, ["network"]);
        expect(app.plugins.site(kind)?.kind).toBe(kind);
      }
      expect(app.asrModels.list().every((model) => model.sources.length > 0)).toBe(true);
      expect(app.metadata.providers().providers.some((item) => item.id === "bangumi")).toBe(true);
      for (const kind of kinds) {
        const id = "manga.site-" + kind;
        const initial = app.plugins.site(kind)!;
        await app.plugins.install(sitePackage(kind, "1.1.0"), ["network"]);
        expect(initial.signal.aborted).toBe(true);
        const upgraded = app.plugins.site(kind)!;
        await app.plugins.rollback(id);
        expect(upgraded.signal.aborted).toBe(true);
        const restored = app.plugins.site(kind)!;
        await app.plugins.disable(id);
        expect(restored.signal.aborted).toBe(true);
        expect(app.plugins.site(kind)).toBeUndefined();
        await app.plugins.enable(id);
        const enabled = app.plugins.site(kind)!;
        await app.plugins.uninstall(id, false);
        expect(enabled.signal.aborted).toBe(true);
        expect(app.plugins.site(kind)).toBeUndefined();
      }
      expect(netFetch).not.toHaveBeenCalled();
    } finally {
      app.close();
    }
  });
});
