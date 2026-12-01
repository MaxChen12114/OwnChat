/**
 * The page globals the runtime kernel slice reads, declared once so `deps.ts`'s resolver can name
 * them without an assertion.
 *
 * `runtimeCore` is a plain product global (`window.runtimeCore`), published by
 * tooling/l0/wiring/runtime.js — not a frozen `window.__*` contract, which is why it is declared here
 * and not in tooling/typecheck/globals.d.ts. The other kernel consumer in this batch
 * (core/runtime-manifest/) reads it through this same declaration.
 * @module core/runtime/window
 */
import type { RuntimeCoreProduct } from "./product";

declare global {
  interface Window {
    /** tooling/l0/wiring/runtime.js → core/runtime.ts: the kernel + page host. */
    runtimeCore?: RuntimeCoreProduct | null;
  }
}

export {};
