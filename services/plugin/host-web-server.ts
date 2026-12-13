// services/plugin/host-web-server.ts — the `webServer` host service a Cordis plugin injects.
//
// WHY THIS SERVICE EXISTS
//
// A Cordis plugin registers its HTTP surface by calling
//
//   ctx.webServer.register({ kind: "prefix" | "exact", path: "/dsh-pet-7340", handler(req, res) })
//
// and expects back a disposer. The handler receives Node's raw IncomingMessage/ServerResponse and
// does its own body reading, content-type setting and file streaming — verified against dsh-pet
// 0.4.11, whose handler builds its own readBody/sendJson/sendFile helpers and touches nothing else
// on the service except `port` and `getOrigin()`. So this service must hand over REAL Node objects;
// a fetch-Request-shaped shim would break every plugin written against the DSH contract.
//
// WHERE IT MOUNTS
//
// Our Node host (server/local.mjs) is a single `http.createServer` that forwards everything to the
// Worker's fetch handler, with a few sidecar-only routes (`/api/host`) in front. Plugin routes slot
// into that same pipeline as a prefix table consulted before the Worker forward: a plugin's
// `/dsh-pet-7340/*` must never reach the Worker, which would 404 it.
//
// LONGEST-PREFIX WINS, not first-registered. A plugin registering both `/a` and `/a/b` is legal and
// the more specific route must handle `/a/b/x`; first-match would hand it to `/a` depending on load
// order, which is a bug that only shows up with two plugins loaded.
//
// @module services/plugin/host-web-server

/** Node's raw request/response, described structurally so this module needs no @types/node. */
export interface RawRequest {
  readonly method?: string;
  readonly url?: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  on(event: "close" | "data" | "end" | "error", fn: (...args: unknown[]) => void): unknown;
  off?(event: string, fn: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, fn: (...args: unknown[]) => void): unknown;
}

export interface RawResponse {
  readonly destroyed?: boolean;
  readonly writableEnded?: boolean;
  readonly headersSent?: boolean;
  statusCode?: number;
  writeHead(status: number, headers?: Readonly<Record<string, string>>): unknown;
  write(chunk: unknown): unknown;
  end(chunk?: unknown): unknown;
  on(event: "close" | "error", fn: (...args: unknown[]) => void): unknown;
  off?(event: string, fn: (...args: unknown[]) => void): unknown;
  setHeader?(name: string, value: string): unknown;
}

/** One route as a plugin declares it. `kind: "prefix"` matches the path and everything under it. */
export interface WebServerRouteSpec {
  readonly kind: "prefix" | "exact";
  readonly path: string;
  readonly handler: (req: RawRequest, res: RawResponse) => unknown;
}

/** What a plugin sees as `ctx.webServer`. */
export interface HostWebServer {
  readonly v: 1;
  /** Bound port, or 0 before the server listens. Read as a getter by plugins (dsh-pet documents
   *  that it must be read late: the service is built before the port is known). */
  readonly port: number;
  /** `http://host:port`, the origin a plugin prefixes onto its own asset URLs. */
  getOrigin(): string;
  /** Register a route; returns the disposer Cordis expects from a register call. */
  register(spec: WebServerRouteSpec): () => void;
  /** Resolve a request to the handler that should see it, or null. Longest prefix wins. */
  match(pathname: string): WebServerRouteSpec | null;
  /** How many routes are live. For the host status view and for tests. */
  size(): number;
}

export interface WebServerOptions {
  /** The origin plugins should build URLs from. Defaults to http://127.0.0.1:0 until bound. */
  readonly origin?: () => string;
  readonly port?: () => number;
  /** Called when a handler throws, so the host can log it where it logs everything else. */
  readonly onError?: (path: string, error: unknown) => void;
}

/** Path shape guard. A plugin path must be absolute and must not try to escape the router. */
function normalizePath(raw: string): string | null {
  if (raw === "" || raw.charAt(0) !== "/") return null;
  if (raw.indexOf("\0") >= 0) return null;
  if (raw.indexOf("..") >= 0) return null;
  // Trailing slash is not part of the identity: "/a/" and "/a" must be the same route, or prefix
  // matching below has to special-case one of them at every comparison.
  return raw.length > 1 && raw.charAt(raw.length - 1) === "/" ? raw.slice(0, -1) : raw;
}

export function createHostWebServer(options: WebServerOptions = {}): HostWebServer {
  // The normalized path is stored BESIDE the spec, and `match()` reports the stored form rather than
  // the spec the plugin handed us: a plugin registering "/pet/" must be matchable and reportable as
  // "/pet", or every log line and every test compares against whichever spelling was registered.
  const routes: Array<{ spec: WebServerRouteSpec; path: string }> = [];

  return {
    v: 1,
    get port(): number {
      return options.port === undefined ? 0 : options.port();
    },
    getOrigin(): string {
      return options.origin === undefined ? "http://127.0.0.1:0" : options.origin();
    },
    register(spec) {
      const path = normalizePath(spec.path);
      if (path === null) {
        // A bad path is a plugin bug, and a thrown error here is what Cordis turns into a failed
        // activation with a message — exactly the failure mode we want (loud, attributed) instead
        // of a route that silently never matches.
        throw new Error("webServer.register: 非法路径 " + JSON.stringify(spec.path) + "（必须以 / 开头、不含 .. 与 NUL）");
      }
      if (typeof spec.handler !== "function") {
        throw new Error("webServer.register: handler 必须是函数（" + path + "）");
      }
      if (spec.kind !== "prefix" && spec.kind !== "exact") {
        throw new Error("webServer.register: kind 只能是 prefix 或 exact，收到 " + JSON.stringify(spec.kind));
      }
      const entry = { spec: spec, path: path };
      routes.push(entry);
      let live = true;
      return () => {
        // Idempotent: Cordis may dispose an effect twice (unmount + explicit release), and a second
        // splice on an index computed earlier would remove a DIFFERENT route.
        if (!live) return;
        live = false;
        const i = routes.indexOf(entry);
        if (i >= 0) routes.splice(i, 1);
      };
    },
    match(pathname) {
      let best: { spec: WebServerRouteSpec; path: string } | null = null;
      for (const entry of routes) {
        const hit = entry.spec.kind === "exact"
          ? pathname === entry.path
          : pathname === entry.path || pathname.startsWith(entry.path + "/");
        if (!hit) continue;
        // Longest path wins. Equal lengths cannot happen for distinct strings, and a duplicate path
        // is two plugins claiming the same URL — the later registration shadows, which is at least
        // deterministic and is what a mount order review would see.
        if (best === null || entry.path.length > best.path.length) best = entry;
      }
      // Report the normalized path: callers log and compare against a route's identity, and the
      // identity is the slash-stripped form regardless of which spelling the plugin registered.
      return best === null ? null : { kind: best.spec.kind, path: best.path, handler: best.spec.handler };
    },
    size() {
      return routes.length;
    },
  };
}

/**
 * Run one matched route, converting a thrown handler into a 500 and swallowing the difference
 * between "already answered" and "must answer".
 *
 * Why separate from match(): the host's request listener needs to treat a plugin route like any
 * other middleware — resolve, invoke, and make sure a response actually leaves. A handler that
 * throws after `res.end()` must not get a second `writeHead` (Node throws ERR_HTTP_HEADERS_SENT and
 * kills the socket), so the "already answered" check is load-bearing.
 */
export async function invokeRoute(
  spec: WebServerRouteSpec,
  req: RawRequest,
  res: RawResponse,
  onError?: (path: string, error: unknown) => void,
): Promise<void> {
  try {
    await spec.handler(req, res);
  } catch (e) {
    if (onError !== undefined) onError(spec.path, e);
    const answered = res.headersSent === true || res.writableEnded === true;
    if (!answered && res.destroyed !== true) {
      try {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "plugin route failed", path: spec.path }));
      } catch (writeError) {
        // The socket died between the check and the write. Nothing left to do, and throwing here
        // would take down the request listener for every other route.
      }
    }
  }
}
