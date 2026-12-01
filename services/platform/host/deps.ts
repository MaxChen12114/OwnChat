/**
 * The host provider's explicit dependency surface: the one file allowed to read `dbSvc`, `tauriSvc`,
 * `authSvc`, the pre-router `fetch`, `location` and the default fetch slot.
 *
 * Why this file exists: `tooling/l0/wiring/host.js` used to probe the shell, capture `fetch` before
 * anything patched it, read the token, install the URL router and subscribe to the shell's two host
 * events — all inline. The registry itself stays in services/platform/host.ts; the boot gate, the
 * router, the saved-base handshake and the facade live one directory down behind {@link HostDeps},
 * and `test/host-deps-gate.test.mjs` keeps this resolver the only reader.
 *
 * `captureFetch` must run before `installFetch`: auth.js patches `window.fetch` later, and the router
 * must call the *original* function or every request would loop back through itself.
 * @module services/platform/host/deps
 */

/** The token key auth.js writes; the same literal services/auth/token.ts owns. */
const ACCESS_KEY = "cfw_auth_token_v1";

/** One captured fetch call: broad in, the response shape the registry reads out. */
export interface HostRawFetch {
  (input: unknown, init?: unknown): Promise<HostFetchResponse>;
}

/** The fetch slot itself (install/restore): the pass-through may answer anything the platform returns. */
export interface HostFetchSlot {
  (input: unknown, init?: unknown): Promise<unknown>;
}

/** The subset of `fetch`'s response this slice reads (matches services/platform/host.ts). */
export interface HostFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

/** The shell facade members the base handshake and the two event subscriptions use. */
export interface HostShellPort {
  available(): boolean;
  invoke?(command: string, args?: Record<string, unknown>): Promise<unknown>;
  listen?(event: string, handler: (event: unknown) => void): unknown;
}

/** The DbPort facade, as this slice drives it (services/platform/db.ts). */
export interface HostDbPort {
  context: HostContextPort;
  use(name: string, options?: unknown): unknown;
  adapter(): string;
}

/** The minimal runtime-context surface; the registry provides transport/key into it. */
export interface HostContextPort {
  provide(name: string, value: unknown): void;
  has(name: string): boolean;
}

export interface HostDeps {
  /** The shell facade, or null on the web (a hostile getter reads as absent). */
  shell(): HostShellPort | null;
  /** The `dbSvc` facade, or null before it mounts — the old wiring returned early on null. */
  db(): HostDbPort | null;
  /** The access token: `authSvc.getToken()` first, the stored key second. */
  token(): string;
  /** The page origin, used to leave third-party URLs alone. */
  pageOrigin(): string;
  /** The fetch function captured *now*, before the router (and auth) replace it. */
  captureFetch(): HostRawFetch | null;
  /** Write `window.fetch` (the router install and its inverse). */
  installFetch(next: HostFetchSlot): void;
  dispatch(type: string, detail?: unknown): void;
  setTimeout(fn: () => void, ms: number): void;
}

/** A record value; used to read facades without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The shell is claimed as soon as `available` is callable. `invoke`/`listen` stay optional and are
 * re-probed at each use, exactly like the old `typeof g.tauriSvc.invoke === "function"` checks — an
 * older shell without the event bridge still works through `invoke` alone.
 */
function isShell(value: unknown): value is HostShellPort {
  return isRecord(value) && typeof value["available"] === "function";
}

/** Same posture as {@link isShell}: `context` is claimed, not probed (the old wiring passed it raw). */
function isHostDb(value: unknown): value is HostDbPort {
  return isRecord(value) && typeof value["use"] === "function" && typeof value["adapter"] === "function";
}

/**
 * Resolve the host dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the host product factory.
 */
export function resolveHostDeps(): HostDeps {
  return {
    shell(): HostShellPort | null {
      try {
        const raw: unknown = window.hostApi.service("tauriSvc");
        return isShell(raw) ? raw : null;
      } catch (e) {
        return null;
      }
    },
    db(): HostDbPort | null {
      try {
        const raw: unknown = window.hostApi.service("dbSvc");
        return isHostDb(raw) ? raw : null;
      } catch (e) {
        return null;
      }
    },
    token(): string {
      // authSvc loads after this file; the arithmetic value is the same key it owns, so a boot-time
      // read is correct and a live read prefers the facade.
      try {
        const auth: unknown = window.hostApi.service("authSvc");
        if (isRecord(auth) && typeof auth["getToken"] === "function") {
          return String(Reflect.apply(auth["getToken"], auth, []) || "");
        }
      } catch (e) {
        /* fall through to the stored value */
      }
      try {
        return String(window.localStorage.getItem(ACCESS_KEY) || "");
      } catch (e) {
        return "";
      }
    },
    pageOrigin(): string {
      try {
        return String(window.location && window.location.origin ? window.location.origin : "");
      } catch (e) {
        return "";
      }
    },
    captureFetch(): HostRawFetch | null {
      const captured = window.fetch;
      if (typeof captured !== "function") return null;
      // Bind at capture time: the router and auth replace `window.fetch` afterwards, and re-reading
      // it per call would either recurse into the router or inherit auth's header twice.
      return function (input: unknown, init?: unknown): Promise<HostFetchResponse> {
        return Reflect.apply(captured, window, [input, init]);
      };
    },
    installFetch(next: HostRawFetch): void {
      // Reflect: the router passes through whatever the captured fetch answered, while the DOM
      // signature promises `Response`. Writing through Reflect keeps the runtime object intact.
      Reflect.set(window, "fetch", next);
    },
    dispatch(type: string, detail?: unknown): void {
      try {
        if (detail === undefined) window.dispatchEvent(new CustomEvent(type));
        else window.dispatchEvent(new CustomEvent(type, { detail: detail }));
      } catch (e) {
        /* older shells without CustomEvent simply do not get the broadcast */
      }
    },
    setTimeout(fn: () => void, ms: number): void {
      window.setTimeout(fn, ms);
    },
  };
}
