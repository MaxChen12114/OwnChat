/**
 * Reach transport factory: the three fetch paths, the deadline wrappers and the two search
 * front doors.
 *
 * Everything here is IO with one shape: a promise in, a flattened reply out. The service
 * (`services/agent/reach.ts`) never touches a `Response`, which is what lets the parsers be tested
 * in Node. The ports come from {@link ReachDeps} and the parser helpers from the service, so this
 * module makes no decisions of its own beyond "which hop, and when do we give up".
 *
 * Deadline rule, unchanged from the old wiring: every outbound call needs one. Without it, a host
 * that accepts the connection and then never answers leaves fetch pending forever and the agent
 * loop hangs with it — the symptom is "reasoning stops returning at round N". AbortController
 * enforces the browser deadline; the desktop additionally gets a native `http_request` fallback
 * that does not depend on the Jina reader.
 *
 * @module services/agent/reach/transport
 */
import type { ReachDeps } from "./deps";
import type { FlatResponse, ReachApi } from "../reach";

/** The 20s ceiling the old wiring used for every browser fetch and native call. */
const REACH_TIMEOUT_MS = 20000;
/** Per-source budget inside multiSourceSearch (the old `PER_SOURCE_TIMEOUT`). */
const REACH_PER_SOURCE_TIMEOUT = 12000;
/** The native read limit: a whole page has to come back before the offset slice applies. */
const REACH_NATIVE_READ_LIMIT = 500000;

/** The subset of `Response` the reach bodies read; a native reply is mimicked with the same shape. */
export interface ReachFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

/** One search answer, already narrowed to the shape the tool echoes. */
export interface ReachSearchFound {
  readonly source: string;
  readonly results: readonly unknown[];
}

/** Everything the tool bodies use to reach the network. */
export interface ReachTransport {
  /** The 20s default, for bodies that pass their own deadline (fetch_page's same-origin read). */
  readonly defaultTimeoutMs: number;
  /** Plain fetch with an abort timeout, flattened for the service port. */
  fetchText(url: string, init: unknown, timeoutMs: number): Promise<FlatResponse>;
  /** Desktop-only Rust direct request; null when unavailable, failed, or timed out. */
  tryNativeFetch(url: string, maxChars: number, headers?: unknown, rawHtml?: boolean): Promise<string | null>;
  /** Browser fetch with an abort deadline; the response stays a `Response`-like handle. */
  fetchWithTimeout(url: string, init?: RequestInit, timeoutMs?: number): Promise<ReachFetchResponse>;
  /** Resolve or reject within `ms`; the timer is always cleared on both paths. */
  withTimeout<T>(promise: PromiseLike<T> | Promise<T>, ms?: number, label?: string): Promise<T>;
  /** The one wrapper every tool-compiled fetch goes through: proxied, or native-first on desktop. */
  safeFetch(url: string, init?: RequestInit): Promise<ReachFetchResponse>;
  /** Desktop-only DDG html fallback for when the worker's egress is blocked. */
  nativeDdgSearch(query: string, count: number): Promise<ReachSearchFound | null>;
  /** `source` is whatever the worker reported; only `exa` bills. */
  multiSourceSearch(query: string, count: number, deep: boolean): Promise<ReachSearchFound | null>;
}

/** Shallow copy into a record view; every read below is a typeof check on a field. */
function recordOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  }
  return out;
}

/** Falsy replies read as empty, exactly like the old `|| ""` fallbacks. */
function stringOf(value: unknown): string {
  return value ? String(value) : "";
}

/**
 * Build the transport over resolved page ports and the service's parsers.
 *
 * @param deps - The page ports (shell invocation).
 * @param svc - The pure half: HTML→text, DDG parsing and the service's own URLs.
 * @param proxy - Worker proxy path, resolved once by `initReach` from `__agentReachProxy`.
 */
export function createReachTransport(deps: ReachDeps, svc: ReachApi, proxy: string): ReachTransport {
  /**
   * The shared browser fetch: `init` stays `unknown` because the service port forwards whatever the
   * caller passed (the old wiring spread it straight into `Object.assign`), and the deadline is
   * armed before the request so a socket that never answers cannot outlive it.
   */
  function runFetch(url: string, init: unknown, ms: number): Promise<ReachFetchResponse> {
    const ctrl = new AbortController();
    const timer = setTimeout(function () {
      try {
        ctrl.abort();
      } catch (e) {
        /* already settled */
      }
    }, ms);
    const opts = Object.assign({}, init || {}, { signal: ctrl.signal });
    return fetch(url, opts).finally(function () {
      clearTimeout(timer);
    });
  }

  function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs?: number): Promise<ReachFetchResponse> {
    return runFetch(url, init, timeoutMs || REACH_TIMEOUT_MS);
  }

  function withTimeout<T>(promise: PromiseLike<T> | Promise<T>, ms?: number, label?: string): Promise<T> {
    return new Promise<T>(function (resolve, reject) {
      const timer = setTimeout(
        function () {
          reject(new Error((label || "操作") + "超时(" + (ms || REACH_TIMEOUT_MS) + "ms)"));
        },
        ms || REACH_TIMEOUT_MS,
      );
      Promise.resolve(promise).then(
        function (v) {
          clearTimeout(timer);
          resolve(v);
        },
        function (e) {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  }

  async function fetchText(url: string, init: unknown, timeoutMs: number): Promise<FlatResponse> {
    const r = await runFetch(url, init, timeoutMs || REACH_TIMEOUT_MS);
    const body = await r.text();
    const ct = (r.headers && r.headers.get && r.headers.get("content-type")) || "";
    return { ok: !!r.ok, status: typeof r.status === "number" ? r.status : 0, body: body, contentType: ct };
  }

  /**
   * Desktop native fallback: plain text on success, null when not on desktop, on failure or on
   * timeout. `headers` is optional and is forwarded to the Rust http_request call. `rawHtml=true`
   * skips htmlToText and returns raw HTML, which nativeDdgSearch needs to parse DDG's result
   * structure.
   */
  async function tryNativeFetch(url: string, maxChars: number, headers?: unknown, rawHtml?: boolean): Promise<string | null> {
    const invoke = deps.invoke();
    if (!invoke) return null;
    try {
      const r = await withTimeout(
        invoke("http_request", { method: "GET", url: url, follow_redirects: true, headers: headers || {} }),
        REACH_TIMEOUT_MS,
        "原生抓取",
      );
      const reply = recordOf(r);
      const status = typeof reply.status === "number" ? reply.status : 0;
      if (status < 200 || status >= 400) return null;
      let raw = "";
      try {
        const bin = atob(stringOf(reply.body_base64));
        raw = new TextDecoder("utf-8").decode(
          Uint8Array.from(bin, function (c) {
            return c.charCodeAt(0);
          }),
        );
      } catch (e) {
        raw = "";
      }
      if (!raw) return null;
      const ct = stringOf(reply.content_type);
      // rawHtml=true skips htmlToText and returns raw HTML, which nativeDdgSearch needs to parse
      // DDG's result structure.
      const text = rawHtml ? raw : /text\/html/i.test(ct) || /^\s*</.test(raw) ? svc.htmlToText(raw) : raw;
      return text.slice(0, maxChars);
    } catch (e) {
      return null;
    }
  }

  /**
   * The one fetch wrapper every tool goes through: proxied on the web, native-first on desktop
   * with the proxy as the fallback.
   */
  async function safeFetch(url: string, init?: RequestInit): Promise<ReachFetchResponse> {
    // Web: proxy straight away. A direct attempt only spends the full timeout learning the host is
    // unreachable from here.
    if (!deps.isDesktop()) {
      return fetchWithTimeout(proxyUrl(url), init);
    }
    // Desktop: Rust http_request first (no CORS, no egress blocking), proxy on failure.
    const raw = await tryNativeFetch(url, REACH_NATIVE_READ_LIMIT, (init && init.headers) || {});
    if (raw != null) {
      return {
        ok: true,
        status: 200,
        headers: {
          get: function () {
            return null;
          },
        },
        text: function () {
          return Promise.resolve(raw);
        },
        json: function () {
          try {
            return Promise.resolve(JSON.parse(raw));
          } catch (e) {
            return Promise.reject(e);
          }
        },
      };
    }
    return fetchWithTimeout(proxyUrl(url), init);
  }

  /**
   * Desktop-only fallback for the case the worker cannot cover: DDG routinely answers a Cloudflare
   * egress IP with zero results. The desktop can reach DDG's HTML endpoint from the user's own
   * address instead, and reuses the same result parsing as the worker path. Web has no native
   * transport, so it returns null and keeps the existing behaviour.
   */
  async function nativeDdgSearch(query: string, count: number): Promise<ReachSearchFound | null> {
    if (!deps.isDesktop()) return null;
    const n = Math.max(1, Math.min(10, Number(count) || 5));
    // rawHtml=true: DDG's result structure has to be parsed out of the raw HTML.
    const html = await tryNativeFetch(
      svc.ddgUrl(query),
      REACH_NATIVE_READ_LIMIT,
      {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      },
      true,
    );
    if (!html) return null;
    const results = svc.parseDdgHtml(html, n);
    if (!results.length) return null;
    return { source: "native-ddg", results: results };
  }

  /**
   * Web search through the worker's /api/search: DDG runs server-side on the Cloudflare egress, so
   * the browser needs neither a key nor CORS, and no host has to be reachable from the client.
   * Desktop calls the same endpoint; the web just fetches it.
   *
   * Running the search server-side is the architecture, not a workaround: an earlier version
   * called the search hosts directly and every one of them failed client-side.
   */
  async function multiSourceSearch(query: string, count: number, deep: boolean): Promise<ReachSearchFound | null> {
    count = count || 5;
    try {
      const apiUrl = "/api/search?q=" + encodeURIComponent(query) + "&n=" + count + (deep ? "&engine=exa" : "");
      const r = await withTimeout(fetchWithTimeout(apiUrl, {}, REACH_PER_SOURCE_TIMEOUT), REACH_PER_SOURCE_TIMEOUT, "worker-search");
      if (r.ok) {
        const data = await r.json().catch(function () {
          return null;
        });
        const body = recordOf(data);
        if (body && body.ok && Array.isArray(body.results) && body.results.length > 0) {
          // Keep the source the worker reports (exa / ddg) instead of hardcoding it: a hardcoded
          // value would neither bill Exa nor label the result correctly.
          return {
            source: typeof body.source === "string" && body.source ? body.source : "worker-ddg",
            results: body.results,
          };
        }
      }
    } catch (e) {
      /* the worker is one hop of three; the native fallback below gets its turn */
    }
    // Landing here means the worker returned nothing, usually because DDG blocked the Cloudflare
    // egress IP. The native path uses the user's own address.
    try {
      const native = await nativeDdgSearch(query, count);
      if (native && native.results && native.results.length > 0) return native;
    } catch (e) {
      /* same posture as before: an unreachable native hop is "no results", not a thrown tool */
    }
    return null;
  }

  /** The proxy endpoint with the target encoded, the single request shape the old code used. */
  function proxyUrl(url: string): string {
    return proxy + "?url=" + encodeURIComponent(url);
  }

  return {
    defaultTimeoutMs: REACH_TIMEOUT_MS,
    fetchText: fetchText,
    tryNativeFetch: tryNativeFetch,
    fetchWithTimeout: fetchWithTimeout,
    withTimeout: withTimeout,
    safeFetch: safeFetch,
    nativeDdgSearch: nativeDdgSearch,
    multiSourceSearch: multiSourceSearch,
  };
}
