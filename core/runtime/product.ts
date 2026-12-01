/**
 * The `runtimeCore` product: the kernel classes plus the page host, assembled in the shape every
 * caller reads.
 *
 * `createContext` / `RuntimeContext` are the kernel's own exports and are bridged to globalThis by
 * the emitter; the host object is the page registry. T4-A mounts its plugins on `dbSvc.context`,
 * which is a context from here, so the constructor stays published and that code does not depend on
 * this file's wiring.
 * @module core/runtime/product
 */
import { RuntimeContext, createContext } from "../runtime.ts";
import { createRuntimePageHost } from "./host.ts";
import type { RuntimePageHost } from "./host.ts";
import type { RuntimeHostDeps } from "./deps.ts";

/** The `window.runtimeCore` surface. */
export interface RuntimeCoreProduct {
  v: number;
  createContext: typeof createContext;
  RuntimeContext: typeof RuntimeContext;
  host: RuntimePageHost;
}

/**
 * Build the runtime core over one dependency object.
 * @param deps - browser ports resolved by the adapter.
 * @returns The object the adapter assigns to `window.runtimeCore`.
 */
export function createRuntimeCoreProduct(deps: RuntimeHostDeps): RuntimeCoreProduct {
  return {
    v: 1,
    createContext: createContext,
    RuntimeContext: RuntimeContext,
    host: createRuntimePageHost(deps),
  };
}
