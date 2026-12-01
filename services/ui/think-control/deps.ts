/**
 * The think toggle's dependency surface: the document, localStorage, the two provider registries,
 * the theme probe and the platform clock, plus the one resolver allowed to read them.
 *
 * Why this file exists: `tooling/l0/wiring/think-control.js` used to own the toggle button, the
 * popup menu and every platform read in one classic script. The menu DOM is now a typed factory
 * beside the policy engine ({@link ThinkControlDeps}), and this resolver is the only place that
 * names `document`, `localStorage`, `byoProviderSvc`, `providersSvc`, `themeSvc` or `hostApi`.
 *
 * Two reads stay lazy on purpose:
 *  - The level table is fetched at `create()` time, not here. `tooling/l0/wiring/think-control.js`
 *    runs before some hosts finish publishing, and a snapshot at resolve time would pin a missing
 *    table for the life of the page.
 *  - The active-channel probe runs on every capability read (both branches call
 *    `host.getMode()` / `host.getModel()`), because the channel can change while the page stays up.
 * @module services/ui/think-control/deps
 */
import type { HostServiceReader } from "../../../core/host-api";
import { thinkStyleFromMeta, thinkStyleOf } from "../think-control";

/** A model's effective strength list from the emitted dialect table. */
export interface ThinkChannelInput {
  supports: boolean;
  style: string;
  model: string;
  allowed: string[] | null;
}

/** The host instance the wiring passes to `create()`; the four entry points are always supplied. */
export interface ThinkToggleHost {
  getMode(): string;
  getModel(): string;
  isThinkingOn(): boolean;
  setThinkingOn(on: boolean): void;
  lsThinkingKey?: string;
}

/** A provider record from `byoProviderSvc.get()`. */
interface ByoProvider {
  supportsThinking?: boolean;
  thinkingStyle?: unknown;
  model?: string;
  effortValues?: string[] | null;
}

/** The preset half of `providersSvc`: only the members the capability read touches. */
interface ProvidersRegistry {
  read?: unknown;
  effectiveKey?: (mode: string) => string | null | undefined;
  parseKey?: (key: string) => { kind?: string; id?: string } | null | undefined;
  presetMeta?: (id: string) => {
    supportsThinking?: boolean;
    thinkingStyle?: unknown;
    effortValues?: string[] | null;
  } | null | undefined;
}

/** The byo registry answers `get()`; the shared Window declaration only describes the record. */
function isByoProviderApi(value: unknown): value is { get(): unknown } {
  return !!value && typeof value === "object" && typeof Reflect.get(value, "get") === "function";
}

/** A provider record. Members stay optional: the capability read treats every one as unknown. */
function isByoProvider(value: unknown): value is ByoProvider {
  return !!value && typeof value === "object";
}

/** The preset half of providersSvc. Every member is re-checked where it is called. */
function isProvidersRegistry(value: unknown): value is ProvidersRegistry {
  return !!value && typeof value === "object";
}

/** The platform global as this slice reads it. Only `hostApi` is required, like the old code. */
export interface ThinkPlatformGlobal {
  document?: Document;
  localStorage?: Storage;
  hostApi: HostServiceReader & { get(name: string): unknown };
  setTimeout?: (handler: () => void, ms?: number) => unknown;
  innerWidth?: number;
}

/** Everything the toggle/menu factory needs from the platform. */
export interface ThinkControlDeps {
  readonly doc: Document;
  /** Raw `__modelThink` payload; the engine validates it. */
  table(): unknown;
  /** Active channel as capability input, or null when neither registry answers. */
  channel(host: ThinkToggleHost): ThinkChannelInput | null;
  lsGet(key: string): string | null;
  lsSet(key: string, value: string): void;
  /** `themeSvc.is("light")`, falling back to the stored theme key. */
  isLightTheme(): boolean;
  setTimeout(handler: () => void, ms: number): unknown;
  innerWidth(): number;
}

/**
 * Resolve the slice's dependency object from the platform global the adapter passed in.
 * @param global - `globalThis` (or the old IIFE's `this`) as the adapter saw it.
 */
export function resolveThinkControlDeps(global: ThinkPlatformGlobal): ThinkControlDeps {
  return {
    get doc() {
      return global.document;
    },
    table() {
      return global.hostApi.get("modelThink") || null;
    },
    channel(host: ThinkToggleHost): ThinkChannelInput | null {
      try {
        // The two registries are read through the service registry now, so their value type is the
        // shared `Window` declaration — narrower than what each product actually publishes. These
        // three predicates are the narrowing step: they answer "object, and here is the slice this
        // code touches", with every member still re-checked at its call site (same probes as before).
        const byoApi: unknown = global.hostApi.service("byoProviderSvc");
        const byo: unknown = isByoProviderApi(byoApi) ? byoApi.get() : null;
        if (isByoProvider(byo)) {
          return {
            supports: byo.supportsThinking,
            style: thinkStyleOf(byo.thinkingStyle),
            model: byo.model,
            allowed: byo.effortValues,
          };
        }
        // Bind to `unknown` first: the shared Window shape and the predicate's slice are otherwise
        // intersected, and the members this read needs are exactly the ones the shared shape omits.
        const registry: unknown = global.hostApi.service("providersSvc");
        if (isProvidersRegistry(registry) && registry.read) {
          const P = registry;
          const key = P.effectiveKey ? P.effectiveKey(host.getMode()) : null;
          const parsed = key && P.parseKey ? P.parseKey(key) : null;
          if (parsed && parsed.kind === "preset") {
            const meta: {
              supportsThinking?: boolean;
              thinkingStyle?: unknown;
              effortValues?: string[] | null;
            } = (P.presetMeta && parsed.id ? P.presetMeta(parsed.id) : null) || {};
            return {
              supports: meta.supportsThinking !== false,
              style: thinkStyleFromMeta(meta.thinkingStyle, parsed.id),
              model: host.getModel(),
              allowed: meta.effortValues,
            };
          }
        }
      } catch (e) { swallow("ui.think-control.deps", e); }
      return null;
    },
    lsGet(key: string) {
      try {
        return global.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    lsSet(key: string, value: string) {
      try {
        global.localStorage.setItem(key, String(value));
      } catch (e) { swallow("ui.think-control.deps", e); }
    },
    isLightTheme() {
      const svc = global.hostApi.service("themeSvc");
      if (svc && typeof svc.is === "function") return svc.is("light");
      try {
        return global.localStorage.getItem("my-theme") === "light";
      } catch (e) {
        return false;
      }
    },
    setTimeout(handler: () => void, ms: number) {
      return global.setTimeout(handler, ms);
    },
    innerWidth() {
      return global.innerWidth || 0;
    },
  };
}
