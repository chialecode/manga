import fs from "node:fs";
import crypto from "node:crypto";
import { base32ToHex } from "../../packages/app-core/src/acquisition/rqbit/bencode.ts";
import type {
  AcquisitionAddRequest,
  AcquisitionEngine,
  AcquisitionEngineConfig,
  AcquisitionEngineEvent,
  AcquisitionEngineStateInfo,
  AcquisitionJobDiagnostics,
  AcquisitionSeedRequest,
} from "../../packages/app-core/src/acquisition/engine-port.ts";

/**
 * A download engine that does nothing but what the test tells it: an in-process stand-in for the built-in engine that records every call the host
 * makes of it, and sends the events the test asks for (`emit`). With it the host's side of a download (what it accepts, what it writes, what it does
 * after a crash or when the engine goes away) is tested exactly, without a network or a child process.
 */
export const FAKE_ENGINE_ID = "test:fake-engine";
export const FAKE_RESUME_FORMAT = "fake-v1";

type Call = { method: string; params: Record<string, any> };

export class FakeEngine implements AcquisitionEngine {
  readonly id = FAKE_ENGINE_ID;
  readonly resumeFormat = FAKE_RESUME_FORMAT;
  readonly log: Call[] = [];
  /** Whether the engine's files are there; false is an application installed without them. */
  available = true;
  /** Optional canned diagnostics per jobId for testing TaskDetailDrawer Peers & Diagnostics tabs. */
  readonly diagnostics = new Map<string, AcquisitionJobDiagnostics>();
  private current: AcquisitionEngineStateInfo = { state: "stopped", available: true, pid: null };
  private readonly jobs = new Map<string, AcquisitionAddRequest | AcquisitionSeedRequest>();
  private readonly events = new Set<(event: AcquisitionEngineEvent) => void>();
  private readonly states = new Set<(info: AcquisitionEngineStateInfo) => void>();

  isAvailable(): boolean { return this.available; }
  state(): AcquisitionEngineStateInfo { return { ...this.current, available: this.available }; }

  private setState(state: AcquisitionEngineStateInfo["state"]): void {
    if (this.current.state === state) return;
    this.current = { state, available: this.available, pid: state === "running" ? 4242 : null };
    for (const listener of [...this.states]) listener(this.state());
  }

  /** What a lazily started engine does on the first command that needs its process. */
  private wake(): void {
    if (!this.available) throw new Error("the engine is not available");
    if (this.current.state !== "running") { this.setState("starting"); this.setState("running"); }
  }

  async configure(config: AcquisitionEngineConfig): Promise<void> { this.log.push({ method: "engine.configure", params: { ...config } }); }
  async info() { return { engine: "fake", resumeFormat: this.resumeFormat, version: "1.0.0" }; }
  async status() { return { jobs: [...this.jobs.keys()].map((jobId) => ({ jobId, infoHash: "", state: "running" })), pid: this.current.pid }; }
  async getJobDiagnostics(jobId: string): Promise<AcquisitionJobDiagnostics | null> { return this.diagnostics.get(jobId) ?? null; }
  async setLimits(limits: { downKbps: number; upKbps: number }): Promise<void> { this.log.push({ method: "engine.limits", params: { ...limits } }); }

  async add(request: AcquisitionAddRequest): Promise<{ infoHash: string }> {
    if (String(request.magnet ?? "").startsWith(`magnet:?xt=urn:btih:${"bad".padEnd(40, "0")}`)) throw new Error("this is not a magnet link");
    this.wake();
    if (this.jobs.has(request.jobId)) throw new Error("that job is already running");
    this.jobs.set(request.jobId, request);
    this.log.push({ method: "engine.add", params: { jobId: request.jobId, dir: request.dir, stateDir: request.stateDir, selected: request.selected ?? null, source: request.magnet ? "magnet" : "torrent" } });
    const m = /xt=urn:btih:([0-9a-zA-Z]{32,40})/.exec(String(request.magnet ?? ""));
    if (m) {
      const h = m[1]!;
      if (h.length === 40 && /^[0-9a-fA-F]+$/.test(h)) return { infoHash: h.toLowerCase() };
      const hex = h.length === 32 ? base32ToHex(h) : null;
      if (hex) return { infoHash: hex };
    }
    if (request.torrentPath) return { infoHash: crypto.createHash("sha1").update(fs.readFileSync(request.torrentPath)).digest("hex") };
    return { infoHash: "0".repeat(40) };
  }

  async select(request: { jobId: string; indexes: number[] }): Promise<void> { this.log.push({ method: "engine.select", params: { ...request } }); }

  async seed(request: AcquisitionSeedRequest): Promise<void> {
    this.wake();
    this.log.push({ method: "engine.seed", params: { ...request } });
    if (this.jobs.has(request.jobId)) throw new Error("that job is already running");
    this.jobs.set(request.jobId, request);
  }

  async remove(request: { jobId: string; deleteFiles?: boolean }): Promise<void> {
    this.log.push({ method: "engine.remove", params: { ...request } });
    const job = this.jobs.get(request.jobId);
    this.jobs.delete(request.jobId);
    if (job && request.deleteFiles) fs.rmSync(job.dir, { recursive: true, force: true });
  }

  onEvent(listener: (event: AcquisitionEngineEvent) => void): () => void { this.events.add(listener); return () => { this.events.delete(listener); }; }
  onState(listener: (info: AcquisitionEngineStateInfo) => void): () => void { this.states.add(listener); return () => { this.states.delete(listener); }; }

  async shutdown(): Promise<void> {
    this.log.push({ method: "engine.shutdown", params: {} });
    this.jobs.clear();
    this.setState("stopped");
  }

  // ---- what the test drives

  /** Sends an event as the engine would. The real engine lets go of a job before it says the job is verified, failed or has stopped sharing. */
  emit(name: string, payload: Record<string, unknown>): void {
    if (["acq.verified", "acq.error", "acq.seedStopped"].includes(name)) this.jobs.delete(String(payload.jobId));
    for (const listener of [...this.events]) listener({ name, payload } as AcquisitionEngineEvent);
  }

  /** The engine's process ends unexpectedly: every job it held is gone. */
  crash(): void { this.jobs.clear(); this.setState("failed"); }

  /** The engine's process is started again (as the next command that needs it would). */
  revive(): void { this.setState("starting"); this.setState("running"); }

  holds(jobId: string): boolean { return this.jobs.has(jobId); }
}
