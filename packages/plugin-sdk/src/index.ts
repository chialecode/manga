import type {
  ModuleManifest,
  ResourceHandle,
  Facet,
} from "@manga/contracts";

export type Disposer = () => Promise<void> | void;

export interface ModuleContext {
  moduleId: string;
  epoch: number;
  bindingEpoch: number;
  facet: Facet;
  hostFacets?: Facet[];
  register(handle: ResourceHandle): Disposer;
  /** Runs `fn` once this activation enters `active` while still current; cancelled automatically on failure or deactivation. */
  onActive(fn: () => Promise<void> | void): () => void;
  isCurrent(): boolean;
}

export interface MangaModule {
  manifest: ModuleManifest;
  activate(ctx: ModuleContext): Promise<void> | void;
  deactivate(ctx: ModuleContext): Promise<void> | void;
  contribute?(capabilityId: string): unknown;
}

export function defineModule(module: MangaModule): MangaModule {
  return module;
}
