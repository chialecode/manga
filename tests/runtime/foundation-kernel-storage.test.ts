import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MangaRuntime, ResourceScope, SequencedBus } from "../../packages/kernel/src/index.ts";
import type { MangaModule, ModuleContext } from "../../packages/plugin-sdk/src/index.ts";
import { DrizzleStore, acquireHostLock, matchQuery, releaseHostLock } from "@manga/storage-drizzle";

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("kernel: planner, runtime, scope, bus", () => {
  it("does not bounce unaffected sibling modules when toggling an unrelated module (F-01)", async () => {
    let agentStarts = 0;
    let agentStops = 0;

    const coreMod: MangaModule = {
      manifest: {
        moduleId: "manga.core",
        version: "1.0.0",
        displayName: "Core",
        featureId: "core",
        contributes: [{ capabilityId: "core.api", version: "1.0.0" }],
        needs: [],
      },
      activate: () => {},
      deactivate: () => {},
    };
    const agentMod: MangaModule = {
      manifest: {
        moduleId: "manga.agent",
        version: "1.0.0",
        displayName: "Agent",
        featureId: "agent",
        contributes: [{ capabilityId: "agent.api", version: "1.0.0" }],
        needs: [{ capabilityId: "core.api", version: "^1.0.0" }],
      },
      activate: (ctx) => {
        agentStarts += 1;
        ctx.register({ id: "agent-res", kind: "subscription", dispose: () => { agentStops += 1; } });
      },
      deactivate: () => {},
    };
    const voiceMod: MangaModule = {
      manifest: {
        moduleId: "manga.voice",
        version: "1.0.0",
        displayName: "Voice",
        featureId: "voice",
        contributes: [{ capabilityId: "voice.api", version: "1.0.0" }],
        needs: [{ capabilityId: "core.api", version: "^1.0.0" }],
      },
      activate: () => {},
      deactivate: () => {},
    };

    const runtime = new MangaRuntime([coreMod, agentMod, voiceMod]);
    await runtime.applyProfile({ profileId: "p", revision: 1, enabledFeatures: ["core", "agent", "voice"], disabledFeatures: [], preferredProviders: {} });
    expect(agentStarts).toBe(1);
    expect(agentStops).toBe(0);

    // Turning off voice must NOT stop or restart agent.
    await runtime.applyProfile({ profileId: "p", revision: 2, enabledFeatures: ["core", "agent"], disabledFeatures: ["voice"], preferredProviders: {} });
    expect(agentStarts).toBe(1);
    expect(agentStops).toBe(0);

    // Re-enabling voice must also leave agent untouched.
    await runtime.applyProfile({ profileId: "p", revision: 3, enabledFeatures: ["core", "agent", "voice"], disabledFeatures: [], preferredProviders: {} });
    expect(agentStarts).toBe(1);
    expect(agentStops).toBe(0);
  });

  it("deduplicates concurrent ResourceScope disposal so dispose runs once (F-18)", async () => {
    const scope = new ResourceScope();
    let disposed = 0;
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    const disposer = scope.register({
      id: "timer-1",
      kind: "timer",
      dispose: async () => {
        disposed += 1;
        await gate;
      },
    });

    const p1 = disposer();
    const p2 = scope.stop();
    const p3 = disposer();
    releaseGate();
    await Promise.all([p1, p2, p3]);
    expect(disposed).toBe(1);
    expect(scope.size).toBe(0);
    expect(scope.activeCounts).toEqual({ timer: 0 });
  });

  it("disables a module as soon as its last running command returns, and gives up after 5 s when one never does", async () => {
    const finish: Array<() => void> = [];
    const slowMod: MangaModule = {
      manifest: { moduleId: "manga.slow", version: "1.0.0", displayName: "Slow", featureId: "slow", contributes: [{ capabilityId: "slow.api", version: "1.0.0" }], needs: [] },
      activate: () => { runtime.registerCommand("manga.slow", "slow.run", () => new Promise<string>((resolve) => { finish.push(() => resolve("done")); })); },
      deactivate: () => {},
    };
    const runtime = new MangaRuntime([slowMod]);
    const on = { profileId: "p", revision: 1, enabledFeatures: ["slow"], disabledFeatures: [], preferredProviders: {} };
    await runtime.applyProfile(on);
    const run = () => runtime.gateway.execute(runtime.gateway.sealFromTrusted({ untrusted: { commandId: "slow.run", idempotencyKey: `k-${finish.length}`, input: {} }, actor: { kind: "user", id: "owner" }, scopeHandle: "library" }));

    const first = run();
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    let stopped = false;
    const stopping = runtime.deactivate("manga.slow").then(() => { stopped = true; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stopped).toBe(false);
    expect(runtime.snapshot().modules["manga.slow"]?.state).toBe("draining");
    finish[0]!();
    await stopping;
    await first;
    expect(runtime.snapshot().modules["manga.slow"]?.state).toBe("disabled");
    expect(runtime.resourceTotals().leases).toBe(0);

    await runtime.applyProfile({ ...on, revision: 2 });
    vi.useFakeTimers();
    try {
      const stuck = run();
      await vi.waitFor(() => expect(finish).toHaveLength(2));
      const refused = runtime.deactivate("manga.slow").then(() => null, (error: unknown) => error);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await refused).toMatchObject({ code: "RESTART_REQUIRED" });
      finish[1]!();
      await stuck;
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps SequencedBus event history while preserving monotonic sequence numbers (F-33)", () => {
    const bus = new SequencedBus(5);
    const now = new Date().toISOString();
    for (let i = 1; i <= 12; i += 1) {
      bus.publish("test", { i }, `evt-${i}`, now);
    }
    const all = bus.snapshotFrom(0);
    expect(all).toHaveLength(5);
    expect(all.map((e) => e.seq)).toEqual([8, 9, 10, 11, 12]);
  });

  it("runs ctx.onActive callbacks in order once active, supports manual cancel, and admits commands", async () => {
    const events: string[] = [];
    let activeCtx!: ModuleContext;
    const mod: MangaModule = {
      manifest: {
        moduleId: "manga.post",
        version: "1.0.0",
        displayName: "Post",
        featureId: "post",
        contributes: [{ capabilityId: "post.api", version: "1.0.0" }],
        needs: [],
      },
      activate: (ctx) => {
        activeCtx = ctx;
        events.push(`activate:current=${ctx.isCurrent()}`);
        runtime.registerCommand("manga.post", "post.ping", () => "pong");
        ctx.onActive(() => {
          events.push(`cb1:current=${ctx.isCurrent()}:state=${runtime.snapshot().modules["manga.post"]?.state}`);
        });
        const cancelSecond = ctx.onActive(() => {
          events.push("cb2");
        });
        cancelSecond();
        ctx.onActive(() => {
          events.push("cb3");
        });
        events.push("activate:end");
      },
      deactivate: () => {},
    };

    const runtime = new MangaRuntime([mod]);
    await runtime.activate("manga.post");

    expect(events).toEqual([
      "activate:current=false",
      "activate:end",
      "cb1:current=true:state=active",
      "cb3",
    ]);

    const res = await runtime.gateway.execute(runtime.gateway.sealFromTrusted({
      untrusted: { commandId: "post.ping", idempotencyKey: "post-ping-1", input: {} },
      actor: { kind: "user", id: "owner" },
      scopeHandle: "library",
    }));
    expect(res).toMatchObject({ status: "ok", value: "pong" });

    // Registering onActive on an already-active current context runs asynchronously unless cancelled.
    const postActive: string[] = [];
    activeCtx.onActive(() => { postActive.push(`late:${activeCtx.isCurrent()}`); });
    const cancelLate = activeCtx.onActive(() => { postActive.push("cancelled-late"); });
    cancelLate();
    expect(postActive).toEqual([]);
    await Promise.resolve();
    expect(postActive).toEqual(["late:true"]);
  });

  it("cancels ctx.onActive callbacks when activation fails and isolates the failed context from later activations", async () => {
    let attempt = 0;
    let failedSyncCtx!: ModuleContext;
    let failedAsyncCtx!: ModuleContext;
    const ran: string[] = [];

    const mod: MangaModule = {
      manifest: {
        moduleId: "manga.flaky",
        version: "1.0.0",
        displayName: "Flaky",
        featureId: "flaky",
        contributes: [{ capabilityId: "flaky.api", version: "1.0.0" }],
        needs: [],
      },
      activate: async (ctx) => {
        attempt += 1;
        if (attempt === 1) {
          failedSyncCtx = ctx;
          ctx.onActive(() => { ran.push("sync-fail"); });
          throw new Error("sync boom");
        }
        if (attempt === 2) {
          failedAsyncCtx = ctx;
          ctx.onActive(() => { ran.push("async-fail"); });
          await Promise.resolve();
          throw new Error("async boom");
        }
        ctx.onActive(() => { ran.push(`ok:epoch=${ctx.epoch}:current=${ctx.isCurrent()}`); });
      },
      deactivate: () => {},
    };

    const runtime = new MangaRuntime([mod]);
    await expect(runtime.activate("manga.flaky")).rejects.toThrow("sync boom");
    expect(runtime.snapshot().modules["manga.flaky"]?.state).toBe("failed");
    expect(ran).toEqual([]);

    await expect(runtime.activate("manga.flaky")).rejects.toThrow("async boom");
    expect(runtime.snapshot().modules["manga.flaky"]?.state).toBe("failed");
    expect(ran).toEqual([]);

    await runtime.activate("manga.flaky");
    expect(runtime.snapshot().modules["manga.flaky"]?.state).toBe("active");
    expect(ran).toEqual(["ok:epoch=3:current=true"]);

    expect(failedSyncCtx.isCurrent()).toBe(false);
    expect(failedAsyncCtx.isCurrent()).toBe(false);
    failedSyncCtx.onActive(() => { ran.push("stale-sync"); });
    failedAsyncCtx.onActive(() => { ran.push("stale-async"); });
    await Promise.resolve();
    expect(ran).toEqual(["ok:epoch=3:current=true"]);
  });

  it("cancels ctx.onActive callbacks when deactivated during activation, immediately after, or from an earlier callback", async () => {
    let releaseGate!: () => void;
    let gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    const asyncRan: string[] = [];

    const asyncMod: MangaModule = {
      manifest: {
        moduleId: "manga.async-cancel",
        version: "1.0.0",
        displayName: "AsyncCancel",
        featureId: "async-cancel",
        contributes: [{ capabilityId: "async-cancel.api", version: "1.0.0" }],
        needs: [],
      },
      activate: async (ctx) => {
        ctx.onActive(() => { asyncRan.push("before-gate"); });
        await gate;
        ctx.onActive(() => { asyncRan.push("after-gate"); });
      },
      deactivate: () => {},
    };

    const syncRan: string[] = [];
    const syncMod: MangaModule = {
      manifest: {
        moduleId: "manga.sync-cancel",
        version: "1.0.0",
        displayName: "SyncCancel",
        featureId: "sync-cancel",
        contributes: [{ capabilityId: "sync-cancel.api", version: "1.0.0" }],
        needs: [],
      },
      activate: (ctx) => {
        ctx.onActive(() => { syncRan.push("sync-immediate"); });
      },
      deactivate: () => {},
    };

    const selfStopRan: string[] = [];
    let selfDeactivate!: Promise<void>;
    const selfStopMod: MangaModule = {
      manifest: {
        moduleId: "manga.self-stop",
        version: "1.0.0",
        displayName: "SelfStop",
        featureId: "self-stop",
        contributes: [{ capabilityId: "self-stop.api", version: "1.0.0" }],
        needs: [],
      },
      activate: (ctx) => {
        ctx.onActive(() => {
          selfStopRan.push("first");
          selfDeactivate = runtime.deactivate("manga.self-stop");
        });
        ctx.onActive(() => {
          selfStopRan.push("second");
        });
      },
      deactivate: () => {},
    };

    const runtime = new MangaRuntime([asyncMod, syncMod, selfStopMod]);

    // Case 1: deactivated while awaiting async activate.
    const actAsync = runtime.activate("manga.async-cancel");
    const deactAsync = runtime.deactivate("manga.async-cancel");
    releaseGate();
    await Promise.all([actAsync, deactAsync]);
    expect(runtime.snapshot().modules["manga.async-cancel"]?.state).toBe("disabled");
    expect(asyncRan).toEqual([]);

    // Case 2: synchronous activate followed immediately by deactivate in the same tick.
    const actSync = runtime.activate("manga.sync-cancel");
    const deactSync = runtime.deactivate("manga.sync-cancel");
    await Promise.all([actSync, deactSync]);
    expect(runtime.snapshot().modules["manga.sync-cancel"]?.state).toBe("disabled");
    expect(syncRan).toEqual([]);

    // Case 3: first onActive callback deactivates the module before subsequent callbacks run.
    await runtime.activate("manga.self-stop");
    await selfDeactivate;
    expect(selfStopRan).toEqual(["first"]);
    expect(runtime.snapshot().modules["manga.self-stop"]?.state).toBe("disabled");

    // Case 4: post-active registration cancelled when deactivated before microtask flushes.
    gate = Promise.resolve();
    let liveCtx!: ModuleContext;
    const postCancelRan: string[] = [];
    const postMod: MangaModule = {
      manifest: {
        moduleId: "manga.post-cancel",
        version: "1.0.0",
        displayName: "PostCancel",
        featureId: "post-cancel",
        contributes: [{ capabilityId: "post-cancel.api", version: "1.0.0" }],
        needs: [],
      },
      activate: (ctx) => { liveCtx = ctx; },
      deactivate: () => {},
    };
    const postRuntime = new MangaRuntime([postMod]);
    await postRuntime.activate("manga.post-cancel");
    liveCtx.onActive(() => { postCancelRan.push("should-not-run"); });
    await postRuntime.deactivate("manga.post-cancel");
    await Promise.resolve();
    expect(postCancelRan).toEqual([]);
  });

  it("isolates ctx.onActive callbacks across repeated enable/disable cycles and binding epoch changes", async () => {
    const contexts: ModuleContext[] = [];
    const ran: Array<{ epoch: number; bindingEpoch: number; current: boolean }> = [];

    const providerA: MangaModule = {
      manifest: {
        moduleId: "manga.prov-a",
        version: "1.0.0",
        displayName: "ProvA",
        featureId: "provA",
        contributes: [{ capabilityId: "shared.prov", version: "1.0.0" }],
        needs: [],
      },
      activate: () => {},
      deactivate: () => {},
    };
    const providerB: MangaModule = {
      manifest: {
        moduleId: "manga.prov-b",
        version: "1.0.0",
        displayName: "ProvB",
        featureId: "provB",
        contributes: [{ capabilityId: "shared.prov", version: "1.0.0" }],
        needs: [],
      },
      activate: () => {},
      deactivate: () => {},
    };
    const consumer: MangaModule = {
      manifest: {
        moduleId: "manga.consumer",
        version: "1.0.0",
        displayName: "Consumer",
        featureId: "consumer",
        contributes: [{ capabilityId: "consumer.api", version: "1.0.0" }],
        needs: [{ capabilityId: "shared.prov", version: "1.0.0", cardinality: "single", required: true }],
      },
      activate: (ctx) => {
        contexts.push(ctx);
        ctx.onActive(() => {
          ran.push({ epoch: ctx.epoch, bindingEpoch: ctx.bindingEpoch, current: ctx.isCurrent() });
        });
      },
      deactivate: (ctx) => {
        ctx.onActive(() => {
          ran.push({ epoch: -1, bindingEpoch: -1, current: ctx.isCurrent() });
        });
      },
    };

    const runtime = new MangaRuntime([providerA, providerB, consumer]);
    for (let cycle = 1; cycle <= 4; cycle += 1) {
      await runtime.applyProfile({
        profileId: "p",
        revision: cycle * 2 - 1,
        enabledFeatures: ["provA", "consumer"],
        disabledFeatures: ["provB"],
        preferredProviders: { "shared.prov": ["manga.prov-a"] },
      });
      await runtime.applyProfile({
        profileId: "p",
        revision: cycle * 2,
        enabledFeatures: ["provA"],
        disabledFeatures: ["provB", "consumer"],
        preferredProviders: { "shared.prov": ["manga.prov-a"] },
      });
    }

    // Live rebind to a different provider while consumer stays enabled advances both epoch and bindingEpoch.
    await runtime.applyProfile({
      profileId: "p",
      revision: 9,
      enabledFeatures: ["provA", "consumer"],
      disabledFeatures: ["provB"],
      preferredProviders: { "shared.prov": ["manga.prov-a"] },
    });
    const beforeRebind = ran.at(-1)!;
    await runtime.applyProfile({
      profileId: "p",
      revision: 10,
      enabledFeatures: ["provB", "consumer"],
      disabledFeatures: ["provA"],
      preferredProviders: { "shared.prov": ["manga.prov-b"] },
    });
    const afterRebind = ran.at(-1)!;

    expect(contexts).toHaveLength(6);
    expect(ran.map((item) => ({ epoch: item.epoch, current: item.current }))).toEqual([
      { epoch: 1, current: true },
      { epoch: 2, current: true },
      { epoch: 3, current: true },
      { epoch: 4, current: true },
      { epoch: 5, current: true },
      { epoch: 6, current: true },
    ]);
    expect(afterRebind.bindingEpoch).toBeGreaterThan(beforeRebind.bindingEpoch);

    // Stale contexts from previous epochs/bindings must never fire callbacks even while the module is active.
    const staleRan: number[] = [];
    for (const stale of contexts.slice(0, -1)) {
      expect(stale.isCurrent()).toBe(false);
      stale.onActive(() => { staleRan.push(stale.epoch); });
    }
    await Promise.resolve();
    expect(staleRan).toEqual([]);
  });

  it("isolates synchronous throws and async rejections inside ctx.onActive callbacks", async () => {
    const errors: Array<{ moduleId: string; message: string }> = [];
    const seen: string[] = [];

    const mod: MangaModule = {
      manifest: {
        moduleId: "manga.noisy",
        version: "1.0.0",
        displayName: "Noisy",
        featureId: "noisy",
        contributes: [{ capabilityId: "noisy.api", version: "1.0.0" }],
        needs: [],
      },
      activate: (ctx) => {
        ctx.onActive(() => {
          seen.push("sync-throw");
          throw new Error("sync callback boom");
        });
        ctx.onActive(async () => {
          seen.push("async-reject");
          await Promise.resolve();
          throw new Error("async callback boom");
        });
        ctx.onActive(() => {
          seen.push("after-errors");
        });
      },
      deactivate: () => {},
    };

    const runtime = new MangaRuntime([mod], {
      onActiveError: (moduleId, error) => {
        errors.push({ moduleId, message: error instanceof Error ? error.message : String(error) });
      },
    });

    await runtime.activate("manga.noisy");
    await vi.waitFor(() => expect(errors).toHaveLength(2));

    expect(runtime.snapshot().modules["manga.noisy"]?.state).toBe("active");
    expect(seen).toEqual(["sync-throw", "async-reject", "after-errors"]);
    expect(errors).toEqual([
      { moduleId: "manga.noisy", message: "sync callback boom" },
      { moduleId: "manga.noisy", message: "async callback boom" },
    ]);
  });
});

describe("storage-drizzle: lock, ngrams, rebuildSearchIndex, commit isolation", () => {
  it("recovers from stale .WRITE_LOCK.guard and corrupt WRITE_LOCK.json (F-05)", () => {
    const dir = makeTmp("manga-lock-");
    const guardPath = path.join(dir, ".WRITE_LOCK.guard");
    const lockPath = path.join(dir, "WRITE_LOCK.json");

    fs.mkdirSync(guardPath);
    const old = new Date(Date.now() - 20_000);
    fs.utimesSync(guardPath, old, old);
    fs.writeFileSync(lockPath, "{corrupt json", "utf8");

    const acquired = acquireHostLock(dir, "host-1");
    expect(acquired).toMatchObject({ hostId: "host-1", pid: process.pid });
    expect(fs.existsSync(guardPath)).toBe(false);
    expect(JSON.parse(fs.readFileSync(lockPath, "utf8"))).toMatchObject({ pid: process.pid, hostId: "host-1" });
    releaseHostLock(dir, "host-1");
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it("matches CJK queries containing punctuation/spaces and multi-word English queries (F-06)", () => {
    const store = new DrizzleStore({ profileDir: makeTmp("manga-fts-") });
    try {
      const mutations = [
        ...store.indexFragment({ id: "frag-1", resourceId: "res-1", objectId: "obj-1", kind: "body", text: "进击的巨人 - 第1话：致二千年后的你" }),
        ...store.indexFragment({ id: "frag-2", resourceId: "res-2", objectId: "obj-2", kind: "body", text: "魔法少女：「圆环」火影  忍者" }),
        ...store.indexFragment({ id: "frag-3", resourceId: "res-3", objectId: "obj-3", kind: "body", text: "Attack on Titan Episode 1" }),
      ];
      store.commit({
        actor: { kind: "user", id: "u1" },
        commandId: "test.index",
        idempotencyKey: "fts-1",
        mutations,
        events: [],
        result: { ok: true },
      });

      const search = (q: string) =>
        store.sqlite.prepare("SELECT fragment_id FROM search_idx WHERE search_idx MATCH ?").all(matchQuery(q)) as Array<{ fragment_id: string }>;

      expect(search("进击的巨人 - 第1话").map((r) => r.fragment_id)).toContain("frag-1");
      expect(search("魔法少女：「圆环」").map((r) => r.fragment_id)).toContain("frag-2");
      expect(search("火影  忍者").map((r) => r.fragment_id)).toContain("frag-2");
      expect(search("Attack Titan").map((r) => r.fragment_id)).toContain("frag-3");
      expect(matchQuery("   ---   ")).toBe("");
    } finally {
      store.close();
    }
  });

  it("preserves resource_id for anchorless resource notes in rebuildSearchIndex and cleans old FTS rows on re-index (F-11)", () => {
    const store = new DrizzleStore({ profileDir: makeTmp("manga-rebuild-") });
    try {
      const now = new Date().toISOString();
      store.sqlite.prepare(
        "INSERT INTO content_objects(id, type, owner_module_id, scope_json, schema_version, revision, title, payload_json, tags_json, attachment_ids_json, preview_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).run(
        "obj-note-1", "notes.document", "manga.notes", JSON.stringify({ resourceId: "res-scope-1" }), 1, 1,
        "无锚点笔记", JSON.stringify({ blocks: [{ id: "b1", type: "paragraph", text: "独特短语星辰大海" }] }),
        "[]", "[]", JSON.stringify({ text: "独特短语星辰大海" }), now, now,
      );

      store.rebuildSearchIndex();
      const row = store.sqlite.prepare("SELECT resource_id, object_id FROM text_fragments WHERE object_id = 'obj-note-1'").get() as { resource_id: string | null; object_id: string };
      expect(row).toEqual({ resource_id: "res-scope-1", object_id: "obj-note-1" });

      // Re-indexing a fragment removes stale text from FTS5.
      store.commit({
        actor: { kind: "user", id: "u1" },
        commandId: "test.index1",
        idempotencyKey: "re-1",
        mutations: store.indexFragment({ id: "frag-re", resourceId: "res-scope-1", kind: "body", text: "旧关键词琥珀" }),
        events: [],
        result: { ok: true },
      });
      store.commit({
        actor: { kind: "user", id: "u1" },
        commandId: "test.index2",
        idempotencyKey: "re-2",
        mutations: store.indexFragment({ id: "frag-re", resourceId: "res-scope-1", kind: "body", text: "新关键词琉璃" }),
        events: [],
        result: { ok: true },
      });
      const oldHits = store.sqlite.prepare("SELECT fragment_id FROM search_idx WHERE search_idx MATCH ?").all(matchQuery("琥珀"));
      const newHits = store.sqlite.prepare("SELECT fragment_id FROM search_idx WHERE search_idx MATCH ?").all(matchQuery("琉璃"));
      expect(oldHits).toHaveLength(0);
      expect(newHits).toHaveLength(1);

      // Fresh chunk inserts must not emit O(N) FTS5 DELETE scans on unindexed fragment_id (#109).
      const chunkMutations = store.indexTextChunks({
        resourceId: "res-scope-1",
        resourceRevisionId: "rev-1",
        partId: "body",
        representationId: "rev-1",
        kind: "body",
        text: "甲".repeat(8500),
      });
      expect(chunkMutations.filter((m) => m.sql.startsWith("DELETE FROM search_idx"))).toHaveLength(0);
      expect(chunkMutations).toHaveLength(6); // 3 chunks * (INSERT text_fragments + INSERT search_idx)
    } finally {
      store.close();
    }
  });

  it("isolates post-commit listener errors without rolling back committed SQLite writes (F-26)", () => {
    const store = new DrizzleStore({ profileDir: makeTmp("manga-commit-") });
    try {
      const seen: string[] = [];
      store.onEvent(() => { throw new Error("listener boom"); });
      store.onEvent((event) => { seen.push(event.type); });

      store.commit({
        actor: { kind: "user", id: "u1" },
        commandId: "test.cmd",
        idempotencyKey: "idem-commit-1",
        mutations: [{ sql: "INSERT OR REPLACE INTO schema_meta(key, value) VALUES (?, ?)", params: ["commit-test", "saved"] }],
        events: [{ type: "test.committed", payload: { ok: true } }],
        result: { ok: true },
      });

      expect(store.getMeta("commit-test")).toBe("saved");
      expect(seen).toEqual(["test.committed"]);
    } finally {
      store.close();
    }
  });
});
