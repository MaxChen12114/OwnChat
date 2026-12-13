/**
 * The character-memory slice's explicit dependency surface: the SQL facade, the shared memory
 * settings table, the active-card read, the refresh hook, the one-time IndexedDB move and the v1
 * import picker's platform handles.
 *
 * Why this file exists: `tooling/l0/wiring/char-memory.js` used to own the migration, the SQL port,
 * the window ports and the import UI in one classic script, reading `window.dbSvc`, `window.hostApi`,
 * `window.characterSvc`, `window.indexedDB`, `window.localStorage`, `document` and `alert` wherever a
 * branch needed one. The migration is a factory (services/memory/char-memory/migrate.ts), the import
 * picker another (services/memory/char-memory/import-ui.ts), and this resolver is the one file that
 * names a page global — `test/char-memory-deps-gate.test.mjs` keeps it that way.
 *
 * Late binding is load-bearing: `dbSvc` selects its adapter after boot, `memCore.config` is attached
 * by the next wiring step (memory-config.js), the active card changes per click and the refresh hook
 * is installed by the panel. Every member is therefore a method, never a captured value.
 * @module services/memory/char-memory/deps
 */
import type { DbPort } from "../../../core/db";
import type { ActiveCardLike, CharMemoryLimits, Copy, HostAppLike, KbScopeOwner } from "../char-memory";

/** The `dbSvc` facade slice this slice reads: the injected port first, then the selected adapter. */
export interface DbSvcLike {
  get(): DbPort;
  context?: { get(name: string): unknown } | null;
}

/** `window.hostApi.get("charMemoryUiRefresh")`: the optional panel hook. */
export type CharMemoryRefresh = () => void;

/** Everything the character-memory product reads off the page in one object. */
export interface CharMemoryDeps {
  /** The selected DbPort; throws the old "dbSvc 未接线" message when the storage layer is absent. */
  db(): DbPort;
  hostApp(): HostAppLike | null;
  activeCard(): ActiveCardLike | null;
  /** Injection limits from services/memory/config.ts; throws when the table is not mounted. */
  settings(): CharMemoryLimits;
  /** The optional panel refresh installed through hostApi. */
  uiRefresh(): void;
  /** A user-facing alert; rendered here because `alert` is the page's surface. */
  alertMsg(msg: Copy): void;
  /**
   * Extra knowledge-base owners for one speaker: the folder-library host mounts itself on the
   * `charMemory` facade (`facade.lib.scopesFor`), so this reads the registry per call. A missing
   * host, a missing method or a rejected promise all mean "no shared libraries", never an error.
   */
  extraScopes(cardId: string): Promise<KbScopeOwner[]>;
  /** `window.indexedDB`, or null on a non-browser host. */
  indexedDb(): IDBFactory | null;
  lsGet(key: string): string | null;
  lsSet(key: string, value: string): void;
  /** The v1 import picker: one hidden file input appended to `document.body`. */
  makeFileInput(): HTMLInputElement;
  appendToBody(el: HTMLElement): void;
  fileReader(): FileReader | null;
}

/** Render a copy descriptor through the page's i18n engine; a missing engine keeps the key visible. */
function renderCopy(copy: Copy): string {
  try {
    const api = window.hostApi && window.hostApi.get ? window.hostApi.get("i18n") : null;
    if (api && typeof api.tCopy === "function") return String(api.tCopy(copy));
  } catch (e) {
    // fall through: the key is a visible bug, not a silent empty string
  }
  return copy.key;
}

/** A record value; the two predicates below narrow page globals without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `{ get(): DbPort }` — the only member the SQL path needs. */
function isDbSvc(value: unknown): value is DbSvcLike {
  return isRecord(value) && typeof value["get"] === "function";
}

/** A `DbPort` in hand: three callable members, exactly what the old `typeof exec === "function"` gate led to. */
function isDbPort(value: unknown): value is DbPort {
  return (
    isRecord(value) &&
    typeof value["exec"] === "function" &&
    typeof value["transaction"] === "function" &&
    typeof value["search"] === "function"
  );
}

/** `hostApi.app` only promises five tool methods; the memory path needs the one-shot bridge. */
function isHostApp(value: unknown): value is HostAppLike {
  if (!isRecord(value)) return false;
  return typeof value["oneShot"] === "function";
}

/** The character facade's `getActiveCard` returns a card record or null. */
function isCardLike(value: unknown): value is ActiveCardLike {
  return isRecord(value);
}

/** `hostApi.get("memCore")` → the config table memory-config.js attaches to the facade. */
interface MemCoreWithConfig {
  config?: { read(): CharMemoryLimits };
}

function isMemCoreWithConfig(value: unknown): value is MemCoreWithConfig {
  if (!isRecord(value)) return false;
  return isRecord(value["config"]);
}

function isRefreshHook(value: unknown): value is CharMemoryRefresh {
  return typeof value === "function";
}

/**
 * The library host is another slice: its returned array is untrusted shape at this boundary. Keep
 * only non-empty owner strings and normalise the label, so the engine never sees a half-record.
 */
function scopeOwnersOf(value: unknown): KbScopeOwner[] {
  const out: KbScopeOwner[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    if (!isRecord(item)) continue;
    const owner = typeof item["owner"] === "string" ? item["owner"] : "";
    if (!owner) continue;
    out.push({ owner: owner, label: typeof item["label"] === "string" ? item["label"] : "" });
  }
  return out;
}

/**
 * Resolve the character-memory dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the product factory.
 */
export function resolveCharMemoryDeps(): CharMemoryDeps {
  function db(): DbPort {
    const svc: unknown = window.hostApi.service("dbSvc");
    if (!isDbSvc(svc)) throw new Error("dbSvc 未接线（存储层未加载）");
    const ctx = svc.context;
    const injected = ctx && typeof ctx.get === "function" ? ctx.get("db") : null;
    return isDbPort(injected) ? injected : svc.get();
  }

  function uiRefresh(): void {
    // The hook is optional page state, not a platform port: read it through the contract registry
    // and call only when a page actually installed one.
    try {
      const refresh = window.hostApi.get("charMemoryUiRefresh");
      if (isRefreshHook(refresh)) refresh();
    } catch (e) {
      // no hook installed
    }
  }

  return {
    db: db,
    hostApp() {
      try {
        const app: unknown = window.hostApi && window.hostApi.app ? window.hostApi.app : null;
        return isHostApp(app) ? app : null;
      } catch (e) {
        return null;
      }
    },
    activeCard() {
      try {
        const character = window.hostApi.service("characterSvc");
        const raw: unknown = character && character.getActiveCard ? character.getActiveCard() : null;
        return isCardLike(raw) ? raw : null;
      } catch (e) {
        return null;
      }
    },
    settings() {
      // The shared table lives on the memory facade (memory-config.js). Missing wiring throws on
      // purpose: buildInjection catches it, warns, and skips the block instead of guessing limits.
      const core = window.hostApi.get("memCore");
      if (!isMemCoreWithConfig(core) || !core.config) throw new Error("memory config 未接线（memory-config.js 未加载）");
      const c = core.config.read();
      return { injectMaxChunks: c.injectMaxChunks, injectMaxChars: c.injectMaxChars };
    },
    uiRefresh: uiRefresh,
    alertMsg(msg: Copy) {
      if (typeof alert === "function") alert(renderCopy(msg));
    },
    extraScopes(cardId: string) {
      // Deferred by design: the library host attaches itself to the facade after this product is
      // provided (`hostApi.get("charMemory").lib = ...`), and its registry changes at runtime.
      try {
        const facade: unknown = window.hostApi.get("charMemory");
        const lib = isRecord(facade) ? facade["lib"] : null;
        const fn = isRecord(lib) ? lib["scopesFor"] : null;
        if (typeof fn !== "function") return Promise.resolve([]);
        return Promise.resolve(fn(cardId)).then(scopeOwnersOf, function () { return []; });
      } catch (e) {
        return Promise.resolve([]);
      }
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
    makeFileInput() {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".txt,.md,.json,.csv,.log,text/*";
      input.style.display = "none";
      return input;
    },
    appendToBody(el: HTMLElement) {
      document.body.appendChild(el);
    },
    fileReader() {
      try {
        return typeof FileReader === "undefined" ? null : new FileReader();
      } catch (e) {
        return null;
      }
    },
  };
}
