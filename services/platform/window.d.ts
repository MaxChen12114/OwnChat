/**
 * The endpoints product's page global, declared once so every consumer and the settings resolver
 * can name it without an assertion.
 *
 * `endpointsSvc` is an ordinary product global (not a frozen `window.__*` contract): the wiring
 * publishes it through `hostApi.provideService`, and readers go through `hostApi.service`. The
 * declaration here is the one `HostServiceValueMap` reads for the table entry, so the service name
 * and the value shape cannot drift.
 * @module services/platform/window
 */
import type { EndpointsApi } from "./endpoints.ts";

declare global {
  interface Window {
    /** tooling/l0/wiring/endpoints.ts → services/platform/endpoints.ts: the one local-endpoint table. */
    endpointsSvc?: EndpointsApi;
  }
}

export {};
