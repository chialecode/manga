import {
  BUILTIN_RQBIT_ENGINE_ID,
  BUILTIN_RQBIT_RESUME_FORMAT,
  type AcquisitionEngine,
  type RqbitEngineOptions,
} from "../engine-port.ts";
import { RqbitTransferEngine } from "./engine.ts";

export { BUILTIN_RQBIT_ENGINE_ID, BUILTIN_RQBIT_RESUME_FORMAT };
export { RqbitTransferEngine };
export { validateSocksUrl } from "./process.ts";
export { redactRqbitText, rqbitEtaSeconds, rqbitSpeedToBytesPerSec } from "./client.ts";
export { parseAndSanitizeMagnet, parseTorrentBytes } from "./bencode.ts";

export function createRqbitEngine(options: RqbitEngineOptions): AcquisitionEngine {
  return new RqbitTransferEngine(options);
}
