/**
 * The memory-core slice's dependency surface: the SQL facade (injected or selected), the shared
 * settings table on the `memCore` contract, the host one-shot bridge, the vector-leg origin, the
 * one-time IndexedDB bank and the plugin's lifetime flag.
 *
 * Why this file exists: `tooling/l0/wiring/memory.js` used to own the migration, the deferred port,
 * the vector loader and the contract mount in one classic script, reading `window.dbSvc`,
 * `window.hostApi`, `window.appSvc`, `window.indexedDB`, `window.localStorage` and `location`
 * wherever a branch needed one. The migration is services/memory/core/migrate.ts, the vector loader
 * services/memory/core/vector.ts, and this resolver is the one file that names a page global —
 * `test/memory-core-deps-gate.test.mjs` keeps it that way.
 *
 * The disposed flag lives here because the old wiring's `dbPort()` was the only place that refused
 * after teardown; keeping the refusal at the same seam is what makes a caller holding a stale facade
 * fail with the same message.
 * @module services/memory/core/deps
 */
import type { DbPort } from "../../../core/db";
import type { MemoryConfig } from "../config";
import type { MemApp } from "../core";

/** The runtime context the plugin receives: inject and provide are the only members read. */
export interface MemoryRuntimePort {
  get(name: string): unknown;
  provide?(name: string, value: unknown): void;
}

/** `dbSvc` facade slice: `get()` is the selected adapter. */
export interface DbSvcLike {
  get(): DbPort;
}

/** `hostApi.get("memCore")` → the config table memory-config.js attached to the facade. */
interface MemCoreWithConfig {
  config?: {
    read(): MemoryConfig;
    write(patch: Record<string, unknown>): MemoryConfig;
  };
}

/** Everything the memory-core product reads off the platform in one object. */
export interface MemoryDeps {
  /** Throws the old teardown message once `markDisposed()` ran. */
  db(): DbPort;
  settings(): MemoryConfig;
  setVecEnabled(on: boolean): void;
  app(): MemApp | null;
  /** `location.origin`; the vector module and its model live on the same origin. */
  locationOrigin(): string;
  indexedDb(): IDBFactory | null;
  lsGet(key: string): string | null;
  lsSet(key: string, value: string): void;
  /** hostApi.provide("memCore", api). */
  publishMemCore(api: unknown): void;
  /** Clears the contract only when it still points at this instance. */
  clearMemCore(api: unknown): void;
  /** ctx.provide("memory", {v:1, core, ready}) when the runtime host offered a context. */
  publishRuntimeMemory(api: unknown, ready: Promise<void>): void;
  /** The plugin's teardown flag; every later db() call refuses. */
  markDisposed(): void;
}

/** A record value; page globals are narrowed without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isDbPort(value: unknown): value is DbPort {
  return (
    isRecord(value) &&
    typeof value["exec"] === "function" &&
    typeof value["transaction"] === "function" &&
    typeof value["search"] === "function"
  );
}

function isDbSvc(value: unknown): value is DbSvcLike {
  return isRecord(value) && typeof value["get"] === "function";
}

function isMemCoreWithConfig(value: unknown): value is MemCoreWithConfig {
  if (!isRecord(value)) return false;
  return isRecord(value["config"]);
}

/** `appSvc` only promises orchestration entries in the shared declaration; memory needs oneShot. */
function isMemApp(value: unknown): value is MemApp {
  if (!isRecord(value)) return false;
  return typeof value["oneShot"] === "function";
}

/**
 * Resolve the memory-core dependency object.
 * @param runtime - the plugin context (or a no-op stand-in on the plain-script path).
 * @returns The dependency object the wiring hands to the product factory.
 */
export function resolveMemoryDeps(runtime: MemoryRuntimePort): MemoryDeps {
  let disposed = false;

  function db(): DbPort {
    if (disposed) throw new Error("memory: 记忆插件已卸载（调用方持有的门面应立即重取）");
    const injected = runtime.get("db");
    if (isDbPort(injected)) return injected;
    const svc: unknown = window.hostApi.service("dbSvc");
    if (!isDbSvc(svc)) throw new Error("dbSvc 未接线（存储层未加载）");
    return svc.get();
  }

  function memConfig(): MemCoreWithConfig {
    const core: unknown = window.hostApi.get("memCore");
    // Settings are owned by services/memory/config.ts and mounted on this same facade by the next
    // wiring step (memory-config.js). A missing table throws and the service reports it instead of
    // guessing defaults.
    if (!isMemCoreWithConfig(core) || !core.config) throw new Error("memory config 未接线（memory-config.js 未加载）");
    return core;
  }

  return {
    db: db,
    settings() {
      const core = memConfig();
      if (!core.config) throw new Error("memory config 未接线（memory-config.js 未加载）");
      return core.config.read();
    },
    setVecEnabled(on: boolean) {
      const core = memConfig();
      if (!core.config) throw new Error("memory config 未接线（memory-config.js 未加载）");
      core.config.write({ vecEnabled: !!on });
    },
    app() {
      const raw: unknown = window.hostApi.service("appSvc") || null;
      return isMemApp(raw) ? raw : null;
    },
    locationOrigin() {
      return location && location.origin ? location.origin : "";
    },
    indexedDb() {
      try {
        return typeof indexedDB === "undefined" ? null : indexedDB;
      } catch (e) {
        return null;
      }
    },
    lsGet(key: string) {
      try {
        return window.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    lsSet(key: string, value: string) {
      try {
        window.localStorage.setItem(key, value);
      } catch (e) {
        // quota or private mode
      }
    },
    publishMemCore(api: unknown) {
      window.hostApi.provide("memCore", api);
    },
    clearMemCore(api: unknown) {
      if (window.hostApi.get("memCore") === api) {
        window.hostApi.provide("memCore", undefined);
      }
    },
    publishRuntimeMemory(api: unknown, ready: Promise<void>) {
      if (runtime && typeof runtime.provide === "function") {
        runtime.provide("memory", { v: 1, core: api, ready: ready });
      }
    },
    markDisposed() {
      disposed = true;
    },
  };
}
