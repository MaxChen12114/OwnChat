/**
 * Explicit dependency contract for the agent reach slice (`services/agent/reach.ts` plus the
 * transport/tool factories under this directory).
 *
 * Why this file exists: `tooling/l0/wiring/agent-reach.js` used to hold the six tool bodies, the
 * transports and the wiring in one 555-line classic script, reaching for `window.tauriSvc`,
 * `window.hostApi`, `localStorage`, `location`, `navigator`, `fetch` and `AbortController` wherever
 * it needed them. Nothing named a dependency, so every tool could invent a new one silently. The
 * bodies now live in typed factories under this directory; each receives one {@link ReachDeps} (plus
 * the service and transport it was built with), and {@link resolveReachDeps} — called by
 * `tooling/l0/wiring/agent-reach.js`, which is the adapter — is the slice's only page boundary.
 *
 * Two choices are load-bearing:
 *  - `proxy` and `isDesktop` are resolved **once** by `initReach`, exactly like the old
 *    `PROXY`/`IS_DESKTOP` constants: the service constructor takes both facts and never re-reads
 *    them, so a later change (the shell appearing, a different proxy global) cannot silently move a
 *    running tool onto a different transport.
 *  - the shell invocation stays late-bound. The desktop command channel may not exist on the web,
 *    and the old code re-probed `tauriSvc` per call; a captured `invoke` would turn "not yet" into
 *    "never". `invoke()` therefore answers null on every call where the shell is absent.
 *
 * `hasInvoke()` is defined as `invoke() !== null`: the old wiring's `tauriSvc.available()` *is*
 * `invokeOrNull() != null` inside services/platform/tauri.ts, so one predicate serves both.
 *
 * @module services/agent/reach/deps
 */

/** A bound shell command invoker; the shape `services/platform/tauri.ts`'s `invokeOrNull` returns. */
export type ReachShellInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/** localStorage behind the cost ledger; every failure reads as "absent" and writes are best-effort. */
export interface ReachStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** The page ports one reach product needs. */
export interface ReachDeps {
  /** Worker proxy path, `__agentReachProxy` when a host overrides it, `/api/fetch` otherwise. */
  proxy(): string;
  /** True inside the Tauri shell (Rust `http_request` available, no CORS / GFW). */
  isDesktop(): boolean;
  /** Whether a shell invoker exists right now; same predicate the diagnose report prints. */
  hasInvoke(): boolean;
  /** The bound `http_request` invoker, or null when the shell is absent or shaped differently. */
  invoke(): ReachShellInvoke | null;
  now(): number;
  origin(): string;
  onLine(): unknown;
  storage: ReachStorage;
}

/** The page, or null in a realm without one. Port bodies call this, never the resolver. */
function pageOf(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** The shell facade, or undefined on the web. Never throws, even for a hostile getter. */
function shellOf(): Window["tauriSvc"] {
  const page = pageOf();
  if (!page) return undefined;
  try {
    return page.hostApi.service("tauriSvc");
  } catch (e) {
    return undefined;
  }
}

/** The bound invoker, or null. Mirrors `tauriSvc.invokeOrNull()` including its try/catch posture. */
function invokeOf(): ReachShellInvoke | null {
  const shell = shellOf();
  if (!shell || typeof shell.invokeOrNull !== "function") return null;
  try {
    const bound = shell.invokeOrNull();
    if (!bound) return null;
    return function (command: string, args?: Record<string, unknown>): Promise<unknown> {
      return bound(command, args);
    };
  } catch (e) {
    return null;
  }
}

/** `__agentReachProxy` when it is a string, `/api/fetch` otherwise — the old literal fallback. */
function proxyOf(): string {
  const page = pageOf();
  if (!page) return "/api/fetch";
  let raw: unknown;
  try {
    raw = page.hostApi ? page.hostApi.get("agentReachProxy") : undefined;
  } catch (e) {
    raw = undefined;
  }
  return typeof raw === "string" ? raw : "/api/fetch";
}

function storageGet(key: string): string | null {
  try {
    const page = pageOf();
    return page && page.localStorage ? page.localStorage.getItem(key) : null;
  } catch (e) {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    const page = pageOf();
    if (page && page.localStorage) page.localStorage.setItem(key, value);
  } catch (e) {
    /* quota or private mode: the ledger write is best-effort, same as before */
  }
}

function originOf(): string {
  try {
    const page = pageOf();
    return page && page.location ? page.location.origin : "";
  } catch (e) {
    return "";
  }
}

function onLineOf(): unknown {
  try {
    const page = pageOf();
    return page && page.navigator ? page.navigator.onLine : undefined;
  } catch (e) {
    return undefined;
  }
}

/**
 * Resolve the page ports for one reach product.
 *
 * Nothing here is evaluated eagerly: every entry is a function over `window`, so a shell that mounts
 * later still answers on the next tool call. The only exceptions are the storage wrappers, which are
 * stateless helpers with the same shape.
 */
export function resolveReachDeps(): ReachDeps {
  return {
    proxy: proxyOf,
    isDesktop: function (): boolean {
      return invokeOf() !== null;
    },
    hasInvoke: function (): boolean {
      return invokeOf() !== null;
    },
    invoke: invokeOf,
    now: function (): number {
      return Date.now();
    },
    origin: originOf,
    onLine: onLineOf,
    storage: {
      get: storageGet,
      set: storageSet,
    },
  };
}
