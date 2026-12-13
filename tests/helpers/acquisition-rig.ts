import fs from "node:fs";
import path from "node:path";
import type { AcquisitionOptions } from "../../packages/app-core/src/acquisition/service.ts";
import type { AcquisitionJobView } from "../../packages/app-core/src/acquisition/service.ts";
import { startApp, tempProfile } from "./app.ts";
import { FakeEngine } from "./fake-engine.ts";
import { tmpDir } from "./plugin-fixtures.ts";

export type Rig = Awaited<ReturnType<typeof startApp>> & { n: { value: number }; fake: FakeEngine | null };
type Call = Awaited<ReturnType<Rig["app"]["call"]>>;

export const LOOPBACK = { dht: false, lsd: false, natUpnp: false, natPmp: false } as const;

/**
 * An application with the download module on. By default its engine is an in-process stand-in (`ctx.fake`) the test drives; `engine: "builtin"` runs the
 * engine built into the application (the bundled `rqbit`), kept to the loopback address.
 */
export async function boot(options: { profileRoot?: string; acquisition?: Partial<NonNullable<AcquisitionOptions>>; engine?: "fake" | "builtin"; fake?: FakeEngine } = {}): Promise<Rig> {
  const fake = options.engine === "builtin" ? null : options.fake ?? new FakeEngine();
  const ctx = await startApp({
    profileRoot: options.profileRoot ?? tempProfile(),
    options: {
      appVersion: "0.1.0",
      acquisition: { network: LOOPBACK, progressNoticeMs: 20, progressPersistMs: 100, ...options.acquisition, ...(fake ? { engine: fake } : {}) } as never,
    },
  });
  return Object.assign(ctx, { n: { value: 0 }, fake });
}

export async function run(ctx: Rig, commandId: string, input: Record<string, unknown>): Promise<Call> {
  ctx.n.value += 1;
  return ctx.app.call(ctx.actor, { commandId, idempotencyKey: `acq-${ctx.n.value}-${Math.random().toString(36).slice(2, 8)}`, input }, ctx.grant.handle);
}
/** The value of a command that succeeded; anything else is an error carrying what the host said. */
export function ok<T = Record<string, any>>(result: Call): T {
  if (result.status !== "ok") throw new Error(`the command failed: ${JSON.stringify(result)}`);
  return result.value as T;
}

/** A library path of the kind given, in a fresh folder; returns the folder and the path's id. */
export async function addLibrary(ctx: Rig, kind: "novel" | "comic" | "video" = "novel", dir = tmpDir()): Promise<{ dir: string; pathId: string }> {
  const added = ok<{ path: { id: string } }>(await run(ctx, "library.paths.add", { pathHandle: ctx.app.registerPath("directory", dir), mediaKind: kind, autoScan: false }));
  await ctx.app.scan.whenIdle();
  return { dir, pathId: added.path.id };
}

export async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, ms = 30_000, what = "the condition"): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() - started > ms) throw new Error(`gave up waiting for ${what}; last: ${JSON.stringify(value).slice(0, 1500)}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export const jobOf = async (ctx: Rig, jobId: string): Promise<AcquisitionJobView> => ok<{ job: AcquisitionJobView }>(await run(ctx, "acquisition.get", { jobId })).job;
export const waitState = async (ctx: Rig, jobId: string, states: string[], ms = 30_000): Promise<AcquisitionJobView> =>
  until(() => jobOf(ctx, jobId), (job) => states.includes(job.state), ms, `job ${jobId} to be ${states.join("/")}`);

const fakeOf = (ctx: Rig): FakeEngine => { if (!ctx.fake) throw new Error("this rig runs the built-in engine, not the stand-in"); return ctx.fake; };
export const engineLog = async (ctx: Rig): Promise<Array<{ method: string; params: Record<string, any> }>> => fakeOf(ctx).log;
export const emit = async (ctx: Rig, name: string, payload: Record<string, unknown>): Promise<void> => { fakeOf(ctx).emit(name, payload); };

export const MAGNET = (hash: string) => `magnet:?xt=urn:btih:${hash}&dn=demo&tr=${encodeURIComponent("http://tracker.example.invalid:6969/announce?passkey=SECRETKEY123")}`;
export const HASH = (n: number) => String(n).padStart(40, "a");

/** Writes a staged file where the host expects the engine to have put it. */
export function stage(ctx: Rig, jobId: string, rel: string, body: string | Buffer): string {
  const file = path.join(ctx.app.acquisition.stagingOf(jobId), "data", ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}
