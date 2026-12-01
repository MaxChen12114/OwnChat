/**
 * The `/api/runtime` fetch: one GET, four named failure shapes, never a rejection.
 *
 * Why the fetch waits for DOMContentLoaded in the caller: auth.js patches `window.fetch` to attach the
 * access token, and it loads after this file. Fetching at parse time would ask `/api/runtime` without
 * the token and read a guest manifest on an account host. All classic scripts have run by
 * DOMContentLoaded, so that is the first moment the answer is trustworthy.
 *
 * Failure posture: an unreachable or 401 manifest applies the local fallback and records the reason in
 * `manifest().issues`; boot never waits for the network. The guest fallback keeps chat on.
 * @module core/runtime-manifest/net
 */
import type { ManifestDeps } from "./deps";

/** One fetch outcome: parsed JSON, or a named error the caller turns into a reason sentence. */
export interface ManifestFetchOutcome {
  json?: unknown;
  error?: string;
  status?: number;
}

/**
 * Fetch and parse the manifest.
 * @param deps The page fetch.
 * @returns `{ json }` or `{ error, status }`; never rejects.
 */
export function fetchManifest(deps: ManifestDeps): Promise<ManifestFetchOutcome> {
  return deps
    .fetch("/api/runtime", {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    })
    .then(function (res) {
      if (res.status === 401) return { error: "unauthorized", status: 401 };
      return res.text().then(function (text) {
        if (!res.ok) return { error: "http_" + res.status, status: res.status };
        try {
          return { json: JSON.parse(text) };
        } catch (e) {
          return { error: "bad_json", status: res.status };
        }
      });
    })
    .catch(function () {
      return { error: "network", status: 0 };
    });
}
