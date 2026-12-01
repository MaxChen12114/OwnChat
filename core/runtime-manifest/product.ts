/**
 * The `runtimeManifest` product: the facade the page reads, over the state and the apply/boot flow.
 *
 * The member list and order are the old wiring's; `profile()`/`capabilities()`/`limits()` read the
 * last applied pair, `apply()` normalises the raw arg through the parser (never trusting callers), and
 * `refresh()` only re-boots when the kernel is started. `hostKey()` is `origin|adapter`, with the
 * adapter selected first `get()` — an empty name would turn the host key from `origin|unknown` into
 * `origin|d1` once a data-capable profile starts, a false "new host" on the very next boot.
 * @module core/runtime-manifest/product
 */
import { parseRuntimeManifest } from "../runtime-manifest";
import type { ExplainResult } from "../runtime";
import type { KernelApplyResult, KernelProvider, RuntimeLimits, RuntimeManifest, RuntimeLimitVerdict } from "../runtime-manifest";
import { hostKey } from "../runtime-manifest";
import { createManifestFlow } from "./apply";
import type { ManifestDeps } from "./deps";
import { createManifestState } from "./state";
import type { ManifestChange, ManifestCurrent, ManifestListener } from "./state";

/** The `window.runtimeManifest` surface (non-`__`: it is a port, not a frozen contract). */
export interface RuntimeManifestFacade {
  v: number;
  ready(): boolean;
  profile(): string;
  capabilities(): Readonly<Record<string, boolean>>;
  limits(): RuntimeLimits | null;
  manifest(): RuntimeManifest | null;
  status(): KernelApplyResult | null;
  get(service: string): unknown;
  has(service: string): boolean;
  explain(id: string): ExplainResult | null;
  checkLimit(surface: unknown, bytes: unknown): RuntimeLimitVerdict;
  apply(raw: unknown): { manifest: RuntimeManifest | null; result: KernelApplyResult | null };
  refresh(): Promise<ManifestChange | null>;
  onChange(fn: unknown): () => void;
  hostKey(): string;
  registerProvider(provider: unknown): boolean;
  dispose(): void;
}

/** What the wiring adapter publishes and starts. */
export interface RuntimeManifestProduct {
  readonly facade: RuntimeManifestFacade;
  /** Boot now (or on DOMContentLoaded when the document is still loading). */
  start(): void;
}

/** A subscriber is any callable; `onChange` keeps the old `typeof fn === "function"` gate. */
function isListener(value: unknown): value is ManifestListener {
  return typeof value === "function";
}

/** A provider must carry a non-empty name and a callable apply, exactly as before. */
function isProvider(value: unknown): value is KernelProvider {
  return value !== null && typeof value === "object" && typeof Reflect.get(value, "name") === "string" && typeof Reflect.get(value, "apply") === "function";
}

/**
 * Build the manifest product over one dependency object.
 * @param deps - platform ports resolved by the adapter.
 * @returns The facade and the boot trigger.
 */
export function createRuntimeManifestProduct(deps: ManifestDeps): RuntimeManifestProduct {
  const state = createManifestState();
  const flow = createManifestFlow(deps, state);

  /**
   * The DbPort adapter name, selected first so an empty name is never reported.
   * A broken facade reads as "no adapter", not as a crash.
   */
  function dbAdapter(): string {
    try {
      const db = deps.db();
      if (db) {
        // Select the adapter before reading its name. `adapter()` is empty until the first get(),
        // and an empty name would turn the host key from `origin|unknown` into `origin|d1` once a
        // data-capable profile starts — a false "new host" on the very next boot.
        if (typeof db.get === "function") db.get();
        if (typeof db.adapter === "function") return String(db.adapter() || "");
      }
    } catch (e) {
      /* A broken facade must read as "no adapter", not crash the manifest. */
    }
    return "";
  }

  const facade: RuntimeManifestFacade = {
    v: 1,
    ready(): boolean {
      return state.started === true;
    },
    profile(): string {
      return state.current ? state.current.manifest.profile : "guest";
    },
    capabilities(): Readonly<Record<string, boolean>> {
      return state.current ? state.current.manifest.capabilities : {};
    },
    limits(): RuntimeLimits | null {
      return state.current ? state.current.manifest.limits : null;
    },
    manifest(): RuntimeManifest | null {
      return state.current ? state.current.manifest : null;
    },
    status(): KernelApplyResult | null {
      return state.kernel ? state.kernel.status() : null;
    },
    get(service: string): unknown {
      return state.kernel ? state.kernel.get(service) : undefined;
    },
    has(service: string): boolean {
      return state.kernel ? state.kernel.has(service) : false;
    },
    explain(id: string): ExplainResult | null {
      return state.kernel ? state.kernel.explain(id) : null;
    },
    checkLimit(surface: unknown, bytes: unknown): RuntimeLimitVerdict {
      if (state.kernel) return state.kernel.checkLimit(surface, bytes);
      return { ok: false, surface: String(surface || ""), size: Number(bytes) || 0, limit: 0, error: "manifest 尚未应用" };
    },
    apply(raw: unknown): { manifest: RuntimeManifest | null; result: KernelApplyResult | null } {
      if (!state.kernel) return { manifest: null, result: null };
      const parsed = parseRuntimeManifest(raw);
      const applied: ManifestCurrent = flow.applyParsed(parsed.manifest, "external");
      return { manifest: applied.manifest, result: applied.result };
    },
    refresh(): Promise<ManifestChange | null> {
      return state.started ? flow.bootOnce() : Promise.resolve(null);
    },
    onChange(fn: unknown): () => void {
      if (!isListener(fn)) return function () {};
      state.listeners.push(fn);
      return function () {
        const i = state.listeners.indexOf(fn);
        if (i >= 0) state.listeners.splice(i, 1);
      };
    },
    hostKey(): string {
      const origin = deps.origin();
      if (!origin) return "";
      return hostKey({ origin: origin, adapter: dbAdapter() });
    },
    registerProvider(provider: unknown): boolean {
      if (!isProvider(provider) || !provider.name) return false;
      // Registered before boot only: the kernel copies its provider list at construction.
      if (state.started) return false;
      state.pendingProviders.push(provider);
      return true;
    },
    dispose(): void {
      if (state.kernel) state.kernel.dispose();
      state.kernel = null;
      state.current = null;
      state.started = false;
      state.booting = null;
    },
  };

  return {
    facade: facade,
    start(): void {
      deps.scheduleStart(function () {
        flow.start();
      });
    },
  };
}
