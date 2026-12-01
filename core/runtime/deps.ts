/**
 * The runtime kernel's browser-host dependency surface: the one file allowed to read `dbSvc`,
 * `authSvc`, `byoProviderSvc` and the page's `fetch`.
 *
 * Why this file exists: `tooling/l0/wiring/runtime.js` used to own the plugin registry *and* the two
 * default ports, reading each facade where it mounted. The registry lives one directory down now
 * (services-free: it only touches the kernel classes), and this resolver is the seam between it and
 * the page. `test/runtime-deps-gate.test.mjs` keeps it the only platform reader.
 *
 * `dbSvc.context` is the shared root; the kernel never owns it. A page whose storage facade failed to
 * load answers null here and the host falls back to its private root with the loud `db` stub.
 * @module core/runtime/deps
 */
import type { RuntimeContext } from "../runtime.ts";

/** The request shape the default transport port accepts (core/ports' TransportRequest subset). */
export interface RuntimeFetchInit {
  method?: string;
  headers?: Record<string, string>;
  /** The port's body is already a string; `fetch`'s BodyInit accepts it unchanged. */
  body?: string;
}

/** The response shape the default transport port promises. */
export interface RuntimeFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

/** The BYO provider facade slice the key port reads. */
export interface RuntimeByoPort {
  get?(): unknown;
}

/** The auth facade slice the key port reads. */
export interface RuntimeAuthPort {
  getToken?(): unknown;
}

export interface RuntimeHostDeps {
  /** The DbPort facade's root context, or null when the storage layer is absent. */
  dbRoot(): RuntimeContext | null;
  /** The page's fetch; the default transport port is the only caller. */
  fetch(url: string, init: RuntimeFetchInit): Promise<RuntimeFetchResponse>;
  /** The session bearer, read per call so a sign-in is seen immediately. */
  authToken(): string;
  /** The user-configured provider key, read per call. */
  byoKey(): string;
  now(): number;
}

/** A record value; used to read facades without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * A runtime context as this slice drives it. Claimed structurally, not by `instanceof`: a test (or a
 * native host) may hand in any object with the four kernel members, which is what the old wiring did.
 */
function isRuntimeContext(value: unknown): value is RuntimeContext {
  return (
    isRecord(value) &&
    typeof value["provide"] === "function" &&
    typeof value["get"] === "function" &&
    typeof value["has"] === "function" &&
    typeof value["explain"] === "function"
  );
}

/**
 * Resolve the runtime host dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the runtime host factory.
 */
export function resolveRuntimeHostDeps(): RuntimeHostDeps {
  return {
    dbRoot(): RuntimeContext | null {
      try {
        const svc: unknown = window.hostApi.service("dbSvc");
        if (!isRecord(svc)) return null;
        const ctx: unknown = svc["context"];
        return isRuntimeContext(ctx) ? ctx : null;
      } catch (e) {
        return null;
      }
    },
    fetch(url: string, init: RuntimeFetchInit): Promise<RuntimeFetchResponse> {
      return window.fetch(String(url), init);
    },
    authToken(): string {
      try {
        const auth: unknown = window.hostApi.service("authSvc");
        if (!isRecord(auth) || typeof auth["getToken"] !== "function") return "";
        return String(Reflect.apply(auth["getToken"], auth, []) || "");
      } catch (e) {
        return "";
      }
    },
    byoKey(): string {
      try {
        const byo: unknown = window.hostApi.service("byoProviderSvc");
        if (!isRecord(byo) || typeof byo["get"] !== "function") return "";
        const provider: unknown = Reflect.apply(byo["get"], byo, []);
        if (!isRecord(provider)) return "";
        return provider["apiKey"] ? String(provider["apiKey"]) : "";
      } catch (e) {
        return "";
      }
    },
    now(): number {
      return Date.now();
    },
  };
}
