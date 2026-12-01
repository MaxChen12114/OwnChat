/**
 * The two fetch wrappers every image request goes through.
 *
 * `fetchWithTimeout` exists because a stalled mobile network must fail fast instead of hanging a
 * generation forever; a caller-supplied signal wins, since wrapping it would swallow its abort.
 *
 * `dlFetch` exists because the download proxy authenticates with the app token and must never see a
 * provider key: `data:` and same-origin links are fetched directly, and only a cross-origin http(s)
 * URL goes through `/img/dl?url=` with `X-Sync-Token`.
 *
 * Both return the raw promise; nothing here inspects a response body.
 * @module services/image/common/transport
 */
import type { ImageCommonDeps } from "./deps";
import type { ImageCredentials } from "./credentials";
import { ENDPOINTS } from "../common";

/** Options the download wrapper reads; a caller-supplied signal is forwarded untouched. */
export interface DownloadOptions {
  signal?: AbortSignal | null;
}

/** The transport surface the generator and the base-image table share. */
export interface ImageTransport {
  /** Fetch with one timeout, unless the caller passed its own signal. */
  fetchWithTimeout(url: string, init?: RequestInit | null, ms?: number): Promise<Response>;
  /** Fetch a download URL: direct for data:/same-origin, via the proxy otherwise. */
  dlFetch(url: string, opts?: DownloadOptions): Promise<Response>;
}

/**
 * @param deps - the resolved dependency object (fetch + abort controller).
 * @param credentials - the credential lookups, for the download proxy token.
 * @returns The two request wrappers.
 */
export function createImageTransport(deps: ImageCommonDeps, credentials: ImageCredentials): ImageTransport {
  function fetchWithTimeout(url: string, init?: RequestInit | null, ms?: number): Promise<Response> {
    const o = init || {};
    if (o.signal) return deps.fetch(url, o);
    const ctrl = deps.abort();
    const timer = setTimeout(function () {
      ctrl.abort();
    }, ms || 60000);
    const withSignal = Object.assign({}, o, { signal: ctrl.signal });
    return deps.fetch(url, withSignal).finally(function () {
      clearTimeout(timer);
    });
  }

  function dlFetch(url: string, opts?: DownloadOptions): Promise<Response> {
    const link = url || "";
    const o = opts || {};
    const init: RequestInit = { method: "GET", signal: o.signal || null };
    if (/^data:/i.test(link)) return deps.fetch(link, init);
    if (link.charAt(0) === "/") return deps.fetch(link, init);
    const headers: Record<string, string> = {};
    const t = credentials.appToken();
    if (t) headers["X-Sync-Token"] = t;
    init.headers = headers;
    return deps.fetch(ENDPOINTS.download + encodeURIComponent(link), init);
  }

  return { fetchWithTimeout: fetchWithTimeout, dlFetch: dlFetch };
}
