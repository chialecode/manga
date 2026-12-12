import type { AcquisitionEngine, RqbitEngineOptions } from "./engine-port.ts";
import { createRqbitEngine } from "./rqbit/index.ts";

export function createBuiltinAcquisitionEngine(options: RqbitEngineOptions): AcquisitionEngine {
  return createRqbitEngine(options);
}
