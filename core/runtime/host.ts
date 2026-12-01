/**
 * The page host for the runtime kernel: the plugin *registry* (define / start / unmount / status),
 * the private root it falls back to, and the two default ports.
 *
 * The host owns the registry, not the plugins. Each leaf wiring declares its module and the host
 * decides whether the dependency graph lets it apply. Two consequences worth knowing:
 *   · PENDING is visible, never silent. A plugin whose `inject` names are missing stays pending and
 *     `status()` reports the missing names; the status panel renders that list.
 *   · `unmount(name, reason)` is the only teardown entry, so "why did it go away" is recorded — the
 *     last dispose reason is what the status panel shows.
 *
 * A page whose storage facade failed to load gets a private root with a loud `db` stub, so the
 * panel/settings surfaces still work and the first real query reports "存储层未加载" instead of the
 * whole UI disappearing.
 * @module core/runtime/host
 */
import { createContext } from "../runtime.ts";
import type { ExplainResult, PluginHandle, PluginModule, RuntimeContext } from "../runtime.ts";
import { createDefaultKey, createDefaultTransport } from "./defaults.ts";
import type { VersionedSecretPort, VersionedTransportPort } from "./defaults.ts";
import type { RuntimeHostDeps } from "./deps.ts";

/** How many dispose reasons the status panel can page through. */
const MAX_DISPOSE_LOG = 10;

/** One registered plugin and its current mount. */
interface HostRecord {
  readonly name: string;
  readonly mod: PluginModule;
  handle: PluginHandle | null;
  reason: string;
  error: unknown;
}

/** One rendered plugin row for `status()`. */
export interface RuntimePluginStatus {
  name: string;
  id: string;
  status: string;
  missing: readonly string[];
  error: unknown;
  reason: string;
}

/** One dispose entry (`unmount` records these; the newest first). */
export interface RuntimeDisposeEntry {
  name: string;
  reason: string;
  at: number;
}

/** Everything `host.status()` answers; the status panel renders this object. */
export interface RuntimeHostStatus {
  v: number;
  root: boolean;
  plugins: RuntimePluginStatus[];
  pending: RuntimePluginStatus[];
  missingServices: string[];
  services: string[];
  lastDispose: RuntimeDisposeEntry | null;
  disposeLog: RuntimeDisposeEntry[];
  defined: string[];
}

/** The page host surface published as `runtimeCore.host`. */
export interface RuntimePageHost {
  v: number;
  define(name: unknown, mod: unknown): boolean;
  start(name: string, config?: unknown): PluginHandle | null;
  unmount(name: string, reason?: unknown): boolean;
  status(): RuntimeHostStatus;
  handle(name: string): PluginHandle | null;
  descriptor(name: string): PluginModule | null;
  root(): RuntimeContext | null;
  ensureDefaults(ctx?: RuntimeContext | null): RuntimeContext;
  defaults: { transport(): VersionedTransportPort; key(): VersionedSecretPort };
}

/** A record value; used to validate a module without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The plugin module contract: `apply` is the only required member. */
function isPluginModule(value: unknown): value is PluginModule {
  return isRecord(value) && typeof value["apply"] === "function";
}

/** `(e && e.message) || e` as a string, the old reason/error normalisation. */
function messageOf(error: unknown): string {
  if (isRecord(error) && error["message"]) return String(error["message"]);
  return String(error);
}

/**
 * Build the page host over one dependency object.
 * @param deps Platform ports (the db root, the page fetch, the two token readers, the clock).
 * @returns The host members the `runtimeCore` object exposes.
 */
export function createRuntimePageHost(deps: RuntimeHostDeps): RuntimePageHost {
  const records: Record<string, HostRecord> = {};
  const disposeLog: RuntimeDisposeEntry[] = [];
  let standalone: RuntimeContext | null = null;

  function now(): number {
    return deps.now();
  }

  function root(): RuntimeContext | null {
    return deps.dbRoot();
  }

  /**
   * The context plugins mount on. Normally `dbSvc.context`; a page whose storage facade failed to
   * load gets a private root with a loud `db` stub, so the panel/settings surfaces still work and
   * the first real query reports "存储层未加载" instead of the whole UI disappearing.
   */
  function ensureRoot(): RuntimeContext {
    const ctx = root();
    if (ctx) return ctx;
    if (!standalone) standalone = createContext();
    if (!standalone.has("db")) {
      standalone.provide("db", {
        v: 0,
        exec: function () {
          return Promise.reject(new Error("db 服务未接线（存储层未加载）"));
        },
        transaction: function () {
          return Promise.reject(new Error("db 服务未接线（存储层未加载）"));
        },
        search: function () {
          return Promise.reject(new Error("db 服务未接线（存储层未加载）"));
        },
      });
    }
    return standalone;
  }

  /** Provide the browser port defaults once; an existing provider always wins. */
  function ensureDefaults(ctx?: RuntimeContext | null): RuntimeContext {
    const target = ctx || ensureRoot();
    try {
      if (!target.has("transport")) target.provide("transport", createDefaultTransport(deps));
    } catch (e) {
      /* a duplicate from a racing caller is not an error */
    }
    try {
      if (!target.has("key")) target.provide("key", createDefaultKey(deps));
    } catch (e) {
      /* same */
    }
    return target;
  }

  function define(name: unknown, mod: unknown): boolean {
    if (!name || typeof name !== "string") throw new Error("runtime-host: 插件名不能为空");
    if (!isPluginModule(mod)) throw new Error("runtime-host: 插件 " + name + " 缺 apply");
    records[name] = { name: name, mod: mod, handle: null, reason: "", error: null };
    return true;
  }

  function start(name: string, config?: unknown): PluginHandle | null {
    const rec = records[name];
    if (!rec) return null;
    if (rec.handle && (rec.handle.status === "active" || rec.handle.status === "pending")) return rec.handle;
    try {
      const ctx = ensureDefaults(ensureRoot());
      rec.handle = ctx.plugin(rec.mod, config);
      rec.error = null;
    } catch (e) {
      rec.handle = null;
      rec.error = e;
      rec.reason = messageOf(e);
    }
    return rec.handle;
  }

  function unmount(name: string, reason?: unknown): boolean {
    const rec = records[name];
    if (!rec) return false;
    const handle = rec.handle;
    rec.handle = null;
    rec.reason = String(reason === undefined || reason === null ? "manual" : reason);
    disposeLog.unshift({ name: name, reason: rec.reason, at: now() });
    if (disposeLog.length > MAX_DISPOSE_LOG) disposeLog.length = MAX_DISPOSE_LOG;
    if (!handle) return false;
    try {
      handle.dispose();
    } catch (e) {
      /* the reason record stays; teardown is best-effort */
    }
    return true;
  }

  /** Explainable snapshot: every mounted plugin, the pending ones, and the last dispose reason. */
  function status(): RuntimeHostStatus {
    const plugins: RuntimePluginStatus[] = [];
    const pending: RuntimePluginStatus[] = [];
    const missingSet: Record<string, number> = {};
    const ctx = root() || standalone;
    const names = Object.keys(records);
    for (let i = 0; i < names.length; i++) {
      const rec = records[names[i]];
      const handle = rec.handle;
      let info: ExplainResult | null = null;
      try {
        info = ctx && typeof ctx.explain === "function" ? ctx.explain(rec.name) : null;
      } catch (e) {
        info = null;
      }
      const missing = info && info.missing ? info.missing.slice() : handle && handle.missing ? handle.missing.slice() : [];
      for (let m = 0; m < missing.length; m++) missingSet[missing[m]] = 1;
      const entry: RuntimePluginStatus = {
        name: rec.name,
        id: handle ? handle.id : rec.name,
        status: info ? info.status : handle ? handle.status : "unmounted",
        missing: missing,
        error: info ? info.error : handle ? handle.error : rec.error,
        reason: rec.reason || "",
      };
      plugins.push(entry);
      if (entry.status === "pending") pending.push(entry);
    }
    const services: string[] = [];
    if (ctx && typeof ctx.has === "function") {
      const probes = ["db", "transport", "key"];
      for (let p = 0; p < probes.length; p++) {
        try {
          if (ctx.has(probes[p])) services.push(probes[p]);
        } catch (e) {
          /* disposed root */
        }
      }
    }
    return {
      v: 1,
      root: !!root(),
      plugins: plugins,
      pending: pending,
      missingServices: Object.keys(missingSet),
      services: services,
      lastDispose: disposeLog.length ? disposeLog[0] : null,
      disposeLog: disposeLog.slice(),
      defined: names,
    };
  }

  function handleOf(name: string): PluginHandle | null {
    const rec = records[name];
    return rec ? rec.handle : null;
  }

  function descriptor(name: string): PluginModule | null {
    const rec = records[name];
    return rec ? rec.mod : null;
  }

  return {
    v: 1,
    define: define,
    start: start,
    unmount: unmount,
    status: status,
    handle: handleOf,
    descriptor: descriptor,
    root: root,
    ensureDefaults: ensureDefaults,
    defaults: {
      transport: function () {
        return createDefaultTransport(deps);
      },
      key: function () {
        return createDefaultKey(deps);
      },
    },
  };
}
