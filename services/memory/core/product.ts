/**
 * The memory-core product assembly: the one-time migration, the deferred SQL port, the vector
 * loader, the engine and the two publishes (`memCore` plus the runtime `memory` service).
 *
 * `dispose` is the old plugin teardown: it flips the dependency object's disposed flag (every later
 * db() call refuses with the same message) and clears the contract only when it still points at
 * this instance, so a remount never erases a newer facade.
 * @module services/memory/core/product
 */
import { createMemCore } from "../core";
import type { MemoryFacade } from "../core";
import type { MemoryDeps } from "./deps";
import { createMemoryMigration } from "./migrate";
import { createVectorLoader } from "./vector";

/** What the wiring adapter publishes. */
export interface MemoryProduct {
  readonly api: MemoryFacade;
  readonly ready: Promise<void>;
  dispose(): void;
}

/**
 * Build the memory-core product over one dependency object.
 * @param deps - platform and contract ports resolved by the adapter.
 * @returns The facade, its migration readiness and the teardown hook.
 */
export function createMemoryProduct(deps: MemoryDeps): MemoryProduct {
  const migration = createMemoryMigration(deps);
  const api: MemoryFacade = createMemCore({
    settings: deps.settings,
    setVecEnabled: deps.setVecEnabled,
    db: migration.port,
    app: deps.app,
    loadVectorPipe: createVectorLoader(deps),
  });
  deps.publishMemCore(api);
  // Other plugins inject the memory core; the hostApi contract is the compat surface.
  deps.publishRuntimeMemory(api, migration.ready);
  return {
    api: api,
    ready: migration.ready,
    dispose() {
      deps.markDisposed();
      deps.clearMemCore(api);
    },
  };
}
