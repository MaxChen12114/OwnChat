/**
 * The two default ports the browser host provides on its root: `transport` (fetch) and `key`
 * (read-only token access).
 *
 * Why they live here and not in core/ports.ts: the shapes belong to the port contract, but the
 * *page bindings* are this host's business — a Tauri/sidecar host replaces both on its own root.
 * `ensureDefaults` never overwrites an existing service, so a host that registered its own wins.
 *
 * `key` answers three spellings per id family because the old call sites used all three
 * (`auth` / `auth-token` / `token`, `byo` / `byo-key` / `provider`) and an unknown id must answer ""
 * — a secret reader never invents a value.
 *
 * The two ports still carry the `v: 1` tag the old wiring published; the transport's old
 * `req || {}` guard is gone because `TransportPort.send` requires a request — the guard's only reachable
 * effect was fetching the literal string "undefined", which no caller ever asked for.
 * @module core/runtime/defaults
 */
import type { SecretPort, TransportPort, TransportRequest, TransportResponse } from "../ports.ts";
import type { RuntimeHostDeps } from "./deps.ts";

/** A transport port with the version tag the page host published. */
export interface VersionedTransportPort extends TransportPort {
  readonly v: number;
}

/** A secret port with the version tag the page host published. */
export interface VersionedSecretPort extends SecretPort {
  readonly v: number;
}

/**
 * TransportPort over the page's fetch: headers/body pass through, only status+text are promised.
 * @param deps The page fetch.
 * @returns A fresh port (a new object per call, like the old `defaults.transport`).
 */
export function createDefaultTransport(deps: RuntimeHostDeps): VersionedTransportPort {
  return {
    v: 1,
    send(req: TransportRequest): Promise<TransportResponse> {
      const init: { method: string; headers?: Record<string, string>; body?: string } = { method: req.method || "GET" };
      if (req.headers) init.headers = req.headers;
      if (req.body !== undefined) init.body = req.body;
      return deps.fetch(String(req.url), init).then(function (res) {
        return {
          ok: !!res.ok,
          status: res.status,
          text: function () {
            return res.text();
          },
        };
      });
    },
  };
}

/**
 * SecretPort over the existing stores. Ids are the port's, not a token format: "auth-token" answers
 * the session bearer, "byo"/"byo-key" the user-configured provider key. An unknown id answers "".
 * @param deps The auth/BYO readers.
 * @returns A fresh read-only port.
 */
export function createDefaultKey(deps: RuntimeHostDeps): VersionedSecretPort {
  function read(id: unknown): string {
    const key = String(id === undefined || id === null ? "" : id);
    if (key === "auth" || key === "auth-token" || key === "token") return deps.authToken();
    if (key === "byo" || key === "byo-key" || key === "provider") return deps.byoKey();
    return "";
  }
  return {
    v: 1,
    get: read,
    has(id: string): boolean {
      return read(id) !== "";
    },
  };
}
