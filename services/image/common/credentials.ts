/**
 * Credential and header policy for every image request, in one place.
 *
 * The rules themselves (whose key may be used, what a guest may spend, which headers carry what)
 * live in `services/image/common.ts` as pure functions; this module is the lookup half: where the
 * legacy key, the app token and the active channel come from, and the two composed header shapes
 * the transport and the base-image table call before each request.
 *
 * The lookups are deliberately re-run per call. A channel switch or a logout must take effect on the
 * very next request, which is what the old `window.<service>` reads did by construction.
 * @module services/image/common/credentials
 */
import type { ImageChannel } from "../channels";
import type { ImageCommonDeps } from "./deps";
import { buildAuthHeaders, buildSyncHeaders } from "../common";

/** Storage key of the app's login token; written by the auth service. */
const LS_TOKEN = "cfw_auth_token_v1";
/** The pipeline's own channel key (pre-registry releases). */
const LS_LEGACY_KEY = "cfw_image_key_v1";
/** The standalone tool's key, still honoured as the last fallback. */
const LS_ALT_KEY = "moark_api_key";

/** The credential surface the transport, generator and base-image table share. */
export interface ImageCredentials {
  /** The active channel, or null when the registry is absent or throws. */
  getChannel(): ImageChannel | null;
  /** The app login token (from the auth service, then the stored copy). */
  appToken(): string;
  /** The pre-registry single key, if any. */
  legacyKey(): string;
  /** The key a request carries: the channel's own, else the legacy key. */
  getKey(): string;
  /** Auth headers for one channel; `extra` is copied first. */
  headersFor(ch: ImageChannel | null, extra?: Record<string, string>): Record<string, string>;
  /** Auth headers for the active channel. */
  authHeaders(extra?: Record<string, string>): Record<string, string>;
  /** The app token for the gallery/R2 endpoints (no provider key). */
  syncToken(): string;
  /** Headers for the gallery/R2 endpoints. */
  syncHeaders(extra?: Record<string, string>): Record<string, string>;
}

/**
 * @param deps - the resolved dependency object.
 * @returns The credential lookups every request path goes through.
 */
export function createImageCredentials(deps: ImageCommonDeps): ImageCredentials {
  function getChannel(): ImageChannel | null {
    try {
      const channels = deps.services.imageChannels;
      return channels && channels.getActive ? channels.getActive() : null;
    } catch (e) {
      return null;
    }
  }

  function appToken(): string {
    try {
      const auth = deps.services.auth;
      return (auth && auth.getToken && auth.getToken()) || deps.storage.read(LS_TOKEN) || "";
    } catch (e) {
      return "";
    }
  }

  function legacyKey(): string {
    return deps.storage.read(LS_LEGACY_KEY) || deps.storage.read(LS_ALT_KEY) || "";
  }

  function getKey(): string {
    const ch = getChannel();
    const own = ch && ch.key ? String(ch.key) : "";
    return own || legacyKey();
  }

  function headersFor(ch: ImageChannel | null, extra?: Record<string, string>): Record<string, string> {
    return buildAuthHeaders({ channel: ch, token: appToken(), legacyKey: legacyKey(), extra: extra });
  }

  function authHeaders(extra?: Record<string, string>): Record<string, string> {
    return headersFor(getChannel(), extra);
  }

  function syncToken(): string {
    try {
      const auth = deps.services.auth;
      return (auth && auth.getToken && auth.getToken()) || "";
    } catch (e) {
      return "";
    }
  }

  function syncHeaders(extra?: Record<string, string>): Record<string, string> {
    return buildSyncHeaders(syncToken(), extra);
  }

  return {
    getChannel: getChannel,
    appToken: appToken,
    legacyKey: legacyKey,
    getKey: getKey,
    headersFor: headersFor,
    authHeaders: authHeaders,
    syncToken: syncToken,
    syncHeaders: syncHeaders,
  };
}
