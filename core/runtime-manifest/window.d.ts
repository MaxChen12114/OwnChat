/**
 * The page globals the runtime-manifest slice reads.
 *
 * `runtimeManifest` is its own product global (non-`__`: it is a port, not a frozen contract). The
 * tooling unit tests read it directly off the sandbox, and `core/runtime-manifest/deps.ts` names it
 * for the `registerProvider`/`refresh` paths. `runtimeCore` is declared by core/runtime/window.d.ts
 * and not repeated here.
 * @module core/runtime-manifest/window
 */
import type { RuntimeManifestFacade } from "./product";

declare global {
  interface Window {
    /** tooling/l0/wiring/runtime-manifest.js → core/runtime-manifest.ts: the applied manifest + kernel. */
    runtimeManifest?: RuntimeManifestFacade | null;
  }
}

export {};
