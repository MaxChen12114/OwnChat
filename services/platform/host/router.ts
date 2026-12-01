/**
 * The fetch router: the shell loads the bundled page (tauri origin) while the data plane is the
 * sidecar, so relative `/api/*`, `/sync*` and `/img/*` calls have to reach the host.
 *
 * It is installed HERE, before services/auth/token.js, so auth's wrapper sends the token to the
 * rewritten URL and no other wrapper has to know about hosts. `rawFetch` (captured before the router)
 * is the escape hatch for probes and password checks, which must not inherit a stale Authorization
 * header.
 *
 * The routing decision is `host.route` (pure, in services/platform/host.ts); this module only decides
 * *when* to rewrite and how to wait for a cold sidecar. A router bug must never break fetch: anything
 * unrecognised or throwing falls through to the untouched call.
 * @module services/platform/host/router
 */
import type { HostRegistry } from "../host";
import type { BootGate } from "./gate";
import type { HostDeps, HostFetchSlot, HostRawFetch } from "./deps";

/** A record value; used to read a Request-like input without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Install the router over `window.fetch`.
 * @param deps Platform ports (the fetch slot writer).
 * @param host The registry whose `route` decides the target.
 * @param gate The boot gate every rewritten call waits behind.
 * @param rawFetch The pre-router fetch captured by the caller; null means "nothing to route".
 * @returns The restore function (writes `rawFetch` back), or null when no router was installed.
 */
export function installRouter(deps: HostDeps, host: HostRegistry, gate: BootGate, rawFetch: HostRawFetch | null): (() => void) | null {
  if (!rawFetch) return null;
  const captured = rawFetch;

  const router: HostFetchSlot = function (input: unknown, init?: unknown): Promise<unknown> {
    try {
      if (typeof input === "string") {
        const target = host.route(input);
        if (target !== input) return gate.gated(function () { return captured(target, init); });
      } else if (typeof URL === "function" && input instanceof URL) {
        const href = host.route(input.href);
        if (href !== input.href) return gate.gated(function () { return captured(href, init); });
      } else if (isRecord(input)) {
        const url = input["url"];
        if (typeof url === "string") {
          const rewritten = host.route(url);
          if (rewritten !== url) {
            return gate.gated(function () {
              if (typeof Request === "function") return captured(Reflect.construct(Request, [rewritten, input]), init);
              return captured(rewritten, init);
            });
          }
        }
      }
    } catch (e) {
      /* A router bug must never break fetch: fall through to the untouched call. */
    }
    return captured(input, init);
  };

  deps.installFetch(router);
  return function () {
    deps.installFetch(captured);
  };
}
