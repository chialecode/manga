import type { AcquisitionEngine, AcquisitionEngineEvent } from "../../packages/app-core/src/acquisition/engine-port.ts";
import { createBuiltinAcquisitionEngine } from "../../packages/app-core/src/acquisition/builtin-engine.ts";
import { locateRqbit } from "../../packages/app-core/src/acquisition/locate-rqbit.ts";
import { LOOPBACK } from "./acquisition-rig.ts";
import { tmpDir } from "./plugin-fixtures.ts";

export type Event = { name: string; payload: Record<string, any> };

/** The bundled `rqbit` the tests run (fetched by `node scripts/tools/fetch-rqbit.mjs` into the development tool cache). */
export function rqbitPath(): string {
  const found = locateRqbit();
  if (!found) throw new Error("the bundled rqbit is missing; run: node scripts/tools/fetch-rqbit.mjs");
  return found;
}

/**
 * The built-in engine on its own (A-160): the managed `rqbit` process kept to the loopback address, the calls the host makes, and every event it sent.
 * `call` takes the names the host's calls had on the wire before the engine was built in, so the engine's own tests read the same.
 */
export async function startEngine() {
  const engine: AcquisitionEngine = createBuiltinAcquisitionEngine({ executablePath: rqbitPath(), stagingRoot: tmpDir(), network: LOOPBACK });
  const events: Event[] = [];
  engine.onEvent((event: AcquisitionEngineEvent) => events.push({ name: event.name, payload: event.payload as Record<string, any> }));
  await engine.configure(LOOPBACK);
  const call = async <T = any>(method: string, params: Record<string, any> = {}): Promise<T> => {
    switch (method) {
      case "engine.add": return await engine.add(params as never) as T;
      case "engine.select": await engine.select(params as never); return { ok: true } as T;
      case "engine.remove": await engine.remove({ jobId: params.jobId, deleteFiles: params.deleteFiles }); return { ok: true } as T;
      case "engine.seed": await engine.seed(params as never); return { ok: true } as T;
      case "engine.limits": await engine.setLimits({ downKbps: params.downKbps ?? 0, upKbps: params.upKbps ?? 0 }); return { ok: true } as T;
      case "engine.status": return await engine.status() as T;
      case "engine.info": return await engine.info() as T;
      default: throw new Error(`no such method: ${method}`);
    }
  };
  return {
    engine, events, call,
    of: (jobId: string) => events.filter((event) => event.payload.jobId === jobId),
    async wait(jobId: string, name: string, ms = 20_000) {
      const started = Date.now();
      for (;;) {
        const hit = events.find((event) => event.name === name && event.payload.jobId === jobId);
        if (hit) return hit.payload;
        const failed = events.find((event) => event.name === "acq.error" && event.payload.jobId === jobId);
        if (failed && name !== "acq.error") throw new Error(`job ended with an error while waiting for ${name}: ${JSON.stringify(failed.payload)}`);
        if (Date.now() - started > ms) throw new Error(`gave up waiting for ${name} of ${jobId}; saw ${events.map((event) => event.name).join(", ")}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    },
    close: () => engine.shutdown(),
  };
}
export type Engine = Awaited<ReturnType<typeof startEngine>>;
