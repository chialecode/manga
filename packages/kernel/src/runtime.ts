import {
  MangaError,
  createId,
  type Actor,
  type CommandEnvelope,
  type Facet,
  type ModuleManifest,
  type ModuleState,
  type ProfileConfig,
  type ResourceHandle,
} from "@manga/contracts";
import type { MangaModule, ModuleContext } from "@manga/plugin-sdk";
import { planComposition } from "./planner.ts";
import { CommandGateway, type CommandHandler } from "./gateway.ts";
import { ResourceScope } from "./scope.ts";
import { SequencedBus } from "./bus.ts";

export type RuntimeOptions = {
  trustedScope?: (actor: Actor, requested: string) => boolean;
  isCommandAdmitted?: (commandId: string, envelope: CommandEnvelope) => boolean;
  hostFacets?: Facet[];
  onActiveError?: (moduleId: string, error: unknown) => void;
};

export type RuntimeSnapshot = {
  registryGeneration: number;
  modules: Record<string, {
    state: ModuleState;
    epoch: number;
    bindingEpoch: number;
    resources: Record<string, number>;
  }>;
  lastValidProfile?: ProfileConfig;
};

type PendingOnActive = {
  epoch: number;
  bindingEpoch: number;
  fn: () => Promise<void> | void;
  cancelled: boolean;
};

type ModuleSlot = {
  module: MangaModule;
  state: ModuleState;
  epoch: number;
  bindingEpoch: number;
  scope: ResourceScope;
  activating?: Promise<void>;
  stopping?: Promise<void>;
  pendingDeactivations: number;
  onActiveCallbacks: PendingOnActive[];
  commands: string[];
};

export class MangaRuntime {
  readonly bus = new SequencedBus();
  readonly gateway: CommandGateway;
  private registryGeneration = 1;
  private readonly slots = new Map<string, ModuleSlot>();
  private readonly commandOwner = new Map<string, string>();
  private readonly leases = new Map<string, string>();
  /** Called once a module has no lease left: the deactivations waiting for its invocations to stop. */
  private readonly drained = new Map<string, Set<() => void>>();
  private lastValidProfile: ProfileConfig | undefined;
  private profile: ProfileConfig | undefined;
  private applying: Promise<void> = Promise.resolve();
  private readonly pauseGates = new Map<string, Promise<void>>();
  private readonly pauseResolvers = new Map<string, () => void>();
  private readonly hostFacets: Facet[];
  private readonly extraAdmission?: (commandId: string, envelope: CommandEnvelope) => boolean;
  private readonly onActiveError?: (moduleId: string, error: unknown) => void;

  constructor(modules: MangaModule[], options: RuntimeOptions = {}) {
    this.hostFacets = options.hostFacets ?? ["service"];
    this.extraAdmission = options.isCommandAdmitted;
    this.onActiveError = options.onActiveError;
    for (const module of modules) {
      this.slots.set(module.manifest.moduleId, {
        module,
        state: "discovered",
        epoch: 1,
        bindingEpoch: 1,
        scope: new ResourceScope(),
        pendingDeactivations: 0,
        onActiveCallbacks: [],
        commands: [],
      });
    }
    this.gateway = new CommandGateway({
      isCommandAdmitted: (commandId, envelope) => this.isAdmitted(commandId) && (this.extraAdmission?.(commandId, envelope) ?? true),
      getEpoch: (commandId) => this.epochForCommand(commandId),
      trustedScope: options.trustedScope ?? ((actor, scope) => ["user", "agent", "workflow"].includes(actor.kind) && scope === "library"),
      acquireLease: (envelope) => this.acquireLease(envelope),
    });
  }

  getManifests(): ModuleManifest[] {
    return [...this.slots.values()].map((slot) => slot.module.manifest);
  }

  snapshot(): RuntimeSnapshot {
    const modules: RuntimeSnapshot["modules"] = {};
    for (const [id, slot] of this.slots) {
      modules[id] = {
        state: slot.state,
        epoch: slot.epoch,
        bindingEpoch: slot.bindingEpoch,
        resources: slot.scope.activeCounts,
      };
    }
    return {
      registryGeneration: this.registryGeneration,
      modules,
      lastValidProfile: this.lastValidProfile,
    };
  }

  resourceTotals(): Record<string, number> {
    const totals: Record<string, number> = {};
    for (const slot of this.slots.values()) {
      for (const [kind, count] of Object.entries(slot.scope.activeCounts)) {
        totals[kind] = (totals[kind] ?? 0) + count;
      }
    }
    totals.leases = this.leases.size;
    return totals;
  }

  /** Every registered command with the module that registered it (the command snapshot test reads this). */
  commandOwners(): Array<{ commandId: string; moduleId: string }> {
    return [...this.commandOwner].map(([commandId, moduleId]) => ({ commandId, moduleId }));
  }

  registerCommand(moduleId: string, commandId: string, handler: CommandHandler): void {
    const slot = this.must(moduleId);
    if (slot.state !== "activating" && slot.state !== "active") throw new MangaError("CAPABILITY_UNAVAILABLE", "module cannot register while stopped");
    if (this.commandOwner.has(commandId)) throw new MangaError("VALIDATION_ERROR", `duplicate command ${commandId}`);
    this.commandOwner.set(commandId, moduleId);
    slot.commands.push(commandId);
    this.gateway.register(commandId, handler);
  }

  setPauseGate(name: string): Promise<void> {
    const existing = this.pauseGates.get(name);
    if (existing) return existing;
    const gate = new Promise<void>((resolve) => this.pauseResolvers.set(name, resolve));
    this.pauseGates.set(name, gate);
    return gate;
  }

  releasePauseGate(name: string): void {
    this.pauseResolvers.get(name)?.();
    this.pauseResolvers.delete(name);
    this.pauseGates.delete(name);
  }

  async applyProfile(profile: ProfileConfig): Promise<void> {
    const work = this.applying.then(() => this.applyProfileNow(profile));
    this.applying = work.catch(() => undefined);
    return work;
  }

  private async applyProfileNow(profile: ProfileConfig, rollback = true): Promise<void> {
    const plan = planComposition(this.getManifests(), profile);
    const previous = this.profile;
    const oldPlan = previous ? planComposition(this.getManifests(), previous) : undefined;
    const bindingsFor = (bindings: typeof plan.bindings, capability: string) =>
      [...new Set(bindings.filter((item) => item.capabilityId === capability).map((item) => item.providerModuleId))].sort().join("|");
    const changed = new Set(plan.bindings.concat(oldPlan?.bindings ?? []).map((item) => item.capabilityId).filter((capability) => bindingsFor(plan.bindings, capability) !== bindingsFor(oldPlan?.bindings ?? [], capability)));
    const rebound = new Set<string>();
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const [id, slot] of this.slots) {
        if (!rebound.has(id) && (slot.module.manifest.needs ?? []).some((need) => changed.has(need.capabilityId))) {
          rebound.add(id); expanded = true;
          for (const cap of slot.module.manifest.contributes) changed.add(cap.capabilityId);
        }
      }
    }
    const wanted = new Set(plan.enabledModules);
    const currentActive = [...this.slots.entries()]
      .filter(([, slot]) => slot.state === "active" || slot.state === "activating")
      .map(([id]) => id);
    const stopOrder = currentActive.filter((id) => !wanted.has(id) || rebound.has(id));
    const oldOrder = oldPlan?.activationOrder ?? currentActive;
    stopOrder.sort((a, b) => oldOrder.indexOf(b) - oldOrder.indexOf(a));
    for (const id of stopOrder) await this.deactivate(id);
    for (const id of rebound) this.must(id).bindingEpoch += 1;
    const startOrder = plan.enabledModules.filter((id) => this.must(id).state !== "active");
    startOrder.sort((a, b) => plan.activationOrder.indexOf(a) - plan.activationOrder.indexOf(b));
    try {
      for (const id of startOrder) await this.activate(id);
      this.profile = profile;
      this.lastValidProfile = profile;
    } catch (error) {
      for (const id of [...startOrder].reverse()) {
        const slot = this.must(id);
        if (slot.state !== "disabled" && slot.state !== "discovered") {
          await this.deactivate(id).catch(() => undefined);
        }
      }
      if (rollback && previous) {
        try { await this.applyProfileNow(previous, false); }
        catch (recoveryError) { throw new AggregateError([error, recoveryError], "profile switch and rollback failed"); }
      }
      throw error;
    }
  }

  async restoreLastValid(): Promise<void> {
    if (!this.lastValidProfile) {
      throw new MangaError("ACTIVATION_FAILED", "no last valid profile");
    }
    await this.applyProfile(this.lastValidProfile);
  }

  async activate(moduleId: string): Promise<void> {
    const slot = this.must(moduleId);
    if (slot.state === "failed" && (slot.scope.size > 0 || slot.commands.length > 0)) {
      throw new MangaError("RESTART_REQUIRED", "failed cleanup left resources; restart required");
    }
    if (slot.stopping) await slot.stopping;
    if (slot.state === "active") return;
    if (slot.activating) return slot.activating;
    let run!: Promise<void>;
    run = (async () => {
      slot.state = "activating";
      const epoch = slot.epoch;
      const bindingEpoch = slot.bindingEpoch;
      let activated = false;
      try {
        await this.runActivate(slot);
        if (slot.state === "activating" && slot.epoch === epoch && slot.bindingEpoch === bindingEpoch) {
          slot.state = "active";
          activated = true;
        }
      } catch (error) {
        if (slot.epoch === epoch && slot.bindingEpoch === bindingEpoch) {
          slot.state = "failed";
          slot.epoch += 1;
          this.clearOnActive(slot);
          this.removeCommands(slot);
          let cleanupError;
          try { await slot.scope.stop(); } catch (failure) { cleanupError = failure; }
          if (!cleanupError) slot.scope = new ResourceScope();
          if (cleanupError) throw new AggregateError([error, cleanupError], "activation and cleanup failed");
        }
        throw error;
      } finally {
        if (slot.activating === run) slot.activating = undefined;
      }
      if (activated) {
        if (slot.pendingDeactivations > 0) {
          this.clearOnActive(slot);
        } else {
          this.flushOnActive(slot, epoch, bindingEpoch);
        }
      }
    })();
    slot.activating = run;
    return run;
  }

  async deactivate(moduleId: string): Promise<void> {
    const slot = this.must(moduleId);
    if (slot.activating) {
      slot.pendingDeactivations += 1;
      this.clearOnActive(slot);
      try {
        await slot.activating;
      } catch {
        /* cleanup below */
      } finally {
        slot.pendingDeactivations -= 1;
      }
    }
    if (slot.state === "disabled" || slot.state === "discovered") return;
    if (slot.stopping) return slot.stopping;
    slot.state = "draining";
    this.clearOnActive(slot);
    this.gateway.cancelCommands(slot.commands);
    slot.epoch += 1;
    this.registryGeneration += 1;
    const work = this.runDeactivate(slot);
    slot.stopping = work;
    try {
      await work;
      slot.state = "disabled";
    } catch (error) {
      slot.state = "failed";
      throw error;
    } finally {
      slot.stopping = undefined;
    }
  }

  bumpUnrelatedRegistry(): void {
    this.registryGeneration += 1;
  }

  private async runActivate(slot: ModuleSlot): Promise<void> {
    const ctx = this.context(slot);
    await slot.module.activate(ctx);
  }

  private async runDeactivate(slot: ModuleSlot): Promise<void> {
    await this.drainLeases(slot.module.manifest.moduleId);
    const ctx = this.context(slot);
    const errors: unknown[] = [];
    try { await slot.module.deactivate(ctx); } catch (error) { errors.push(error); }
    try { await slot.scope.stop(); } catch (error) { errors.push(error); }
    this.removeCommands(slot);
    if (errors.length) throw new AggregateError(errors, "module cleanup failed; restart required");
    slot.scope = new ResourceScope();
  }

  private removeCommands(slot: ModuleSlot): void {
    for (const commandId of slot.commands) {
      this.gateway.unregister(commandId);
      this.commandOwner.delete(commandId);
    }
    slot.commands = [];
  }

  private clearOnActive(slot: ModuleSlot): void {
    for (const entry of slot.onActiveCallbacks.splice(0)) {
      entry.cancelled = true;
    }
  }

  private flushOnActive(slot: ModuleSlot, epoch: number, bindingEpoch: number): void {
    const entries = slot.onActiveCallbacks.splice(0);
    for (const entry of entries) {
      if (entry.epoch !== epoch || entry.bindingEpoch !== bindingEpoch) continue;
      this.invokeOnActive(slot, entry);
    }
  }

  private invokeOnActive(slot: ModuleSlot, entry: PendingOnActive): void {
    if (entry.cancelled) return;
    if (
      slot.state !== "active"
      || slot.epoch !== entry.epoch
      || slot.bindingEpoch !== entry.bindingEpoch
      || slot.pendingDeactivations > 0
    ) {
      return;
    }
    try {
      const result = entry.fn();
      if (result && typeof (result as PromiseLike<void>).then === "function") {
        void Promise.resolve(result).catch((error) => {
          this.reportOnActiveError(slot.module.manifest.moduleId, error);
        });
      }
    } catch (error) {
      this.reportOnActiveError(slot.module.manifest.moduleId, error);
    }
  }

  private reportOnActiveError(moduleId: string, error: unknown): void {
    try {
      this.onActiveError?.(moduleId, error);
    } catch {
      /* isolate callback error reporting */
    }
  }

  private context(slot: ModuleSlot): ModuleContext {
    const epoch = slot.epoch;
    const bindingEpoch = slot.bindingEpoch;
    const scope = slot.scope;
    return {
      moduleId: slot.module.manifest.moduleId,
      epoch: slot.epoch,
      bindingEpoch: slot.bindingEpoch,
      facet: "service",
      hostFacets: this.hostFacets,
      isCurrent: () => this.must(slot.module.manifest.moduleId).epoch === epoch
        && this.must(slot.module.manifest.moduleId).bindingEpoch === bindingEpoch
        && this.must(slot.module.manifest.moduleId).state === "active",
      register: (handle: ResourceHandle) => {
        if (slot.epoch !== epoch || slot.bindingEpoch !== bindingEpoch || !["activating", "active"].includes(slot.state)) {
          throw new Error("stale activation scope");
        }
        return scope.register(handle);
      },
      onActive: (fn: () => Promise<void> | void) => {
        if (
          slot.epoch !== epoch
          || slot.bindingEpoch !== bindingEpoch
          || slot.pendingDeactivations > 0
          || (slot.state !== "activating" && slot.state !== "active")
        ) {
          return () => {};
        }
        const entry: PendingOnActive = { epoch, bindingEpoch, fn, cancelled: false };
        slot.onActiveCallbacks.push(entry);
        const cancel = () => {
          if (entry.cancelled) return;
          entry.cancelled = true;
          const index = slot.onActiveCallbacks.indexOf(entry);
          if (index >= 0) slot.onActiveCallbacks.splice(index, 1);
        };
        if (slot.state === "active") {
          queueMicrotask(() => {
            const index = slot.onActiveCallbacks.indexOf(entry);
            if (index >= 0) slot.onActiveCallbacks.splice(index, 1);
            this.invokeOnActive(slot, entry);
          });
        }
        return cancel;
      },
    };
  }

  private isAdmitted(commandId: string): boolean {
    const owner = this.commandOwner.get(commandId);
    if (!owner) return false;
    const slot = this.slots.get(owner);
    return slot?.state === "active";
  }

  private epochForCommand(commandId: string) {
    const owner = this.commandOwner.get(commandId);
    const slot = owner ? this.slots.get(owner) : undefined;
    return {
      moduleEpoch: slot?.epoch ?? 0,
      bindingEpoch: slot?.bindingEpoch ?? 0,
      registryGeneration: this.registryGeneration,
    };
  }

  private acquireLease(envelope: CommandEnvelope): { release: () => void } {
    const owner = this.commandOwner.get(envelope.commandId);
    const slot = owner ? this.slots.get(owner) : undefined;
    if (!slot || slot.state !== "active") {
      throw new MangaError("CAPABILITY_UNAVAILABLE", "module is not active");
    }
    if (
      (envelope.moduleEpoch !== undefined && envelope.moduleEpoch !== slot.epoch)
      || (envelope.bindingEpoch !== undefined && envelope.bindingEpoch !== slot.bindingEpoch)
    ) {
      throw new MangaError("EPOCH_MISMATCH", "lease refused for stale epoch");
    }
    const id = envelope.requestId || createId("lease");
    if (this.leases.has(id)) throw new MangaError("VALIDATION_ERROR", "duplicate request id");
    this.leases.set(id, owner!);
    return {
      release: () => {
        if (!this.leases.delete(id) || this.hasLeases(owner!)) return;
        for (const done of [...this.drained.get(owner!) ?? []]) done();
      },
    };
  }

  private hasLeases(moduleId: string): boolean {
    for (const owner of this.leases.values()) if (owner === moduleId) return true;
    return false;
  }

  private async drainLeases(moduleId: string): Promise<void> {
    const gate = this.pauseGates.get(`drain:${moduleId}`);
    if (gate) await gate;
    if (!this.hasLeases(moduleId)) return;
    const waiting = this.drained.get(moduleId) ?? new Set<() => void>();
    this.drained.set(moduleId, waiting);
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(done);
          reject(new MangaError("RESTART_REQUIRED", "active invocation did not stop; module is not disabled"));
        }, 5_000);
        const done = () => { clearTimeout(timer); waiting.delete(done); resolve(); };
        waiting.add(done);
      });
    } finally {
      if (!waiting.size) this.drained.delete(moduleId);
    }
  }

  private must(moduleId: string): ModuleSlot {
    const slot = this.slots.get(moduleId);
    if (!slot) throw new MangaError("NOT_FOUND", `unknown module ${moduleId}`);
    return slot;
  }
}

export { CommandGateway } from "./gateway.ts";
