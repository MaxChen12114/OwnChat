/**
 * The manifest host's mutable state: the kernel, the last applied pair, the in-flight boot promise,
 * the subscriber list and the providers registered before boot.
 *
 * The old wiring kept these as six module-level variables. A factory keeps two products in one realm
 * (tests) from sharing a kernel; the field names are the old variable names so the apply/boot flow
 * reads in place.
 * @module core/runtime-manifest/state
 */
import type { CapabilityKernel, KernelApplyResult, KernelProvider, RuntimeManifest } from "../runtime-manifest";

/** One applied manifest and the kernel result (or null when the kernel never existed). */
export interface ManifestCurrent {
  manifest: RuntimeManifest;
  result: KernelApplyResult | null;
}

/** A change broadcast: to `onChange` subscribers and as the `runtime-manifest` window event. */
export interface ManifestChange {
  manifest: RuntimeManifest;
  result: KernelApplyResult | null;
}

export type ManifestListener = (change: ManifestChange) => void;

export interface ManifestState {
  listeners: ManifestListener[];
  kernel: CapabilityKernel | null;
  current: ManifestCurrent | null;
  /** The in-flight boot, or null; `bootOnce` dedupes on it. */
  booting: Promise<ManifestCurrent> | null;
  started: boolean;
  /** Providers registered through `registerProvider` before boot; drained at start. */
  pendingProviders: KernelProvider[];
}

/**
 * @returns A fresh state object for one manifest host.
 */
export function createManifestState(): ManifestState {
  return {
    listeners: [],
    kernel: null,
    current: null,
    booting: null,
    started: false,
    pendingProviders: [],
  };
}
