/**
 * The agent-workspace slice's dependency surface: the storage trio, the platform exits and the two
 * page services, plus the one function in this slice allowed to read a `window.<service>` global.
 *
 * Why this file exists: the data layer (services/data/agent-workspace.ts) was already port-shaped,
 * but its browser half — 647 lines of classic script — reached for `window.dbSvc`,
 * `window.indexedDB`, `window.appSvc`, `window.tauriSvc`, `window.textSearchSvc`, `document` and
 * `window.crypto` wherever it needed one. Nothing named the set, so a new store could invent another
 * global silently. The SQL trio, the legacy IndexedDB adapter, the one-time import, the backend
 * choice and the disk export are now typed modules under this directory; each receives
 * {@link WorkspaceDeps} and touches nothing else. {@link resolveWorkspaceDeps} — called by
 * tooling/l0/wiring/agent-workspace.js, which is the adapter — is the seam.
 *
 * Four choices are load-bearing:
 *  - `db` is probed lazily on every call, exactly like the old `wsPort()`: the facade resolves its
 *    adapter on the first call, and this slice loads before that can be assumed.
 *  - `textSearch` is a getter because nothing guarantees it loads before this module; the old code
 *    also read it at call time.
 *  - `indexedDB` is returned as the real `IDBFactory | null` instead of a hand-written lookalike:
 *    lib.dom already declares every member the legacy adapter calls, and the vm tests' fake factory
 *    is only touched through those members. A lookalike would force a cast at the seam.
 *  - `tauriSvc`'s declared type answers `Promise<LocalEnvInfo>` for every command (it was written for
 *    `local_env_info`), while `export_text_file` really resolves with a path string. The export path
 *    therefore treats the value as `String(...)`-able, which is what the old script did; widening the
 *    shared declaration is not this slice's call.
 * @module services/data/agent-workspace/deps
 */
import type { TextSearchPort } from "../agent-workspace";

/** The unified DbPort subset this domain calls (services/platform/db.ts facade). */
export interface WorkspaceDbPort {
  exec(sql: string, params?: unknown[]): Promise<{ rows?: unknown[] } | null>;
  transaction(run: (tx: { exec(sql: string, params?: unknown[]): void }) => void): Promise<unknown>;
}

/** The DbPort facade global: `get()` resolves the adapter on the first call. */
export interface WorkspaceDbFacade {
  get(): WorkspaceDbPort | null;
}

/** The real disk exit: the shell's invoke, or null on the plain web. */
export type TauriInvoke = ((command: string, args?: Record<string, unknown>) => Promise<unknown>) | null;

/** Everything this slice reads off a `window` global or platform API. */
export interface WorkspaceDeps {
  /** The document (the web download path creates an `<a>` and clicks it). */
  readonly doc: Document;
  /** Active conversation id; the workspace keys every file by it. */
  convId(): string;
  /** Current timestamp for the `ts` stamp. */
  now(): number;
  /** The unified SQLite port, or null when this host has none. */
  db(): WorkspaceDbPort | null;
  /** The legacy IndexedDB factory, or null when the host cannot use it. */
  idbFactory(): IDBFactory | null;
  /** SubtleCrypto for the content hash; null disables history. */
  crypto(): Crypto | null;
  /** Real-disk export through the desktop shell; null on the plain web. */
  tauriInvoke(): TauriInvoke;
  /** Text slicing and search, read on every call because it may load after this module. */
  textSearch(): TextSearchPort | null;
  /** Console warning channel; a closed console must not break a migration. */
  warn(message: string, ...details: unknown[]): void;
}

/* ── The one window read ─────────────────────────────────────────────────────────────────── */

/** A facade is usable when `get` is callable; the port it returns is checked separately. */
function isDbFacade(value: unknown): value is WorkspaceDbFacade {
  if (!value || typeof value !== "object") return false;
  if (!("get" in value)) return false;
  return typeof value.get === "function";
}

/** A resolved port is usable when both members the stores call are callable. */
export function isDbPort(value: unknown): value is WorkspaceDbPort {
  if (!value || typeof value !== "object") return false;
  if (!("exec" in value) || typeof value.exec !== "function") return false;
  if (!("transaction" in value) || typeof value.transaction !== "function") return false;
  return true;
}

/**
 * Resolve the slice's dependency object from the browser globals.
 *
 * The DbPort probe keeps the old failure shape: a hostile facade, a `get()` that throws and a port
 * missing `exec`/`transaction` all end in the recorded fallback instead of a half-working SQL store,
 * because a port that cannot transact would lose the migration marker and re-import forever.
 * @returns The dependency object the wiring hands to `initAgentWorkspace`.
 */
export function resolveWorkspaceDeps(): WorkspaceDeps {
  function warn(message: string, ...details: unknown[]): void {
    try {
      console.warn("[agent-workspace] " + message, ...details);
    } catch (e) { swallow("data.agent-workspace.deps", e); }
  }

  function db(): WorkspaceDbPort | null {
    try {
      const svc = window.hostApi.service("dbSvc");
      if (!isDbFacade(svc)) return null;
      const port = svc.get();
      return isDbPort(port) ? port : null;
    } catch (e) {
      warn("DbPort 不可用，本次回退 IndexedDB", e);
      return null;
    }
  }

  return {
    get doc() {
      return document;
    },
    convId() {
      try {
        const app = window.hostApi.service("appSvc");
        if (app && app.getActiveConvId) return app.getActiveConvId() || "__none__";
      } catch (e) { swallow("data.agent-workspace.deps", e); }
      return "__none__";
    },
    now() {
      return Date.now();
    },
    db: db,
    idbFactory() {
      try {
        const factory = window.indexedDB;
        return factory && typeof factory.open === "function" ? factory : null;
      } catch (e) {
        return null;
      }
    },
    crypto() {
      try {
        const c = window.crypto;
        return c || null;
      } catch (e) {
        return null;
      }
    },
    tauriInvoke() {
      try {
        const svc = window.hostApi.service("tauriSvc");
        return svc && typeof svc.invokeOrNull === "function" ? svc.invokeOrNull() : null;
      } catch (e) {
        return null;
      }
    },
    textSearch() {
      try {
        return window.hostApi.service("textSearchSvc") || null;
      } catch (e) {
        return null;
      }
    },
    warn: warn,
  };
}
