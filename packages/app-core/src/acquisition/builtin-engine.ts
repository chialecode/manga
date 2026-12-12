import { MangaError } from "@manga/contracts";
import {
  BUILTIN_RQBIT_ENGINE_ID,
  BUILTIN_RQBIT_RESUME_FORMAT,
  type AcquisitionEngine,
  type AcquisitionEngineStateInfo,
  type RqbitEngineOptions,
} from "./engine-port.ts";

/**
 * Fallback engine used when the bundled `rqbit` binary is not present on disk.
 * Replaced by `createRqbitEngine` once the `rqbit` runtime module is wired in.
 */
export function createUnavailableAcquisitionEngine(reason = "the built-in download engine binary is missing"): AcquisitionEngine {
  const stateInfo: AcquisitionEngineStateInfo = { state: "stopped", available: false, pid: null, lastError: reason };
  const unavailable = () => Promise.reject(new MangaError("PROVIDER_UNAVAILABLE", reason, { details: { reason: "no-engine" } }));
  return {
    id: BUILTIN_RQBIT_ENGINE_ID,
    resumeFormat: BUILTIN_RQBIT_RESUME_FORMAT,
    isAvailable: () => false,
    state: () => stateInfo,
    configure: async () => undefined,
    info: async () => ({ engine: BUILTIN_RQBIT_ENGINE_ID, resumeFormat: BUILTIN_RQBIT_RESUME_FORMAT }),
    status: async () => ({ jobs: [], pid: null }),
    setLimits: async () => undefined,
    add: unavailable,
    select: unavailable,
    seed: unavailable,
    remove: async () => undefined,
    onEvent: () => () => undefined,
    onState: () => () => undefined,
    shutdown: async () => undefined,
  };
}

export function createBuiltinAcquisitionEngine(_options: RqbitEngineOptions): AcquisitionEngine {
  return createUnavailableAcquisitionEngine();
}
