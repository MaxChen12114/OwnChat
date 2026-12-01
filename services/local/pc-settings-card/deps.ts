/**
 * The remote-PC card's dependency surface: localStorage, the document, the fetch seam, the shell
 * probe, the toast channel, the `pcTools` contract and the desk opener, plus the resolver.
 *
 * Why this file exists: `tooling/l0/wiring/pc-settings-card.js` used to own the mount, the health
 * refresh, the three toggle plans' persistence and every listener in one classic script. The card
 * is a typed factory now (`card.ts`) and this resolver is the only place that names
 * `localStorage`, `document`, `fetch`, `tauriSvc`, `feedbackSvc`, `hostApi` or `open`.
 *
 * The eight storage keys arrive from the adapter on purpose: `test/pc-settings-card-wiring.test.mjs`
 * pins the key literals to the classic file (a key rename there is the only way the card can start
 * reading a different setting), so the adapter remains their single textual home.
 * @module services/local/pc-settings-card/deps
 */
import type { HostServiceReader } from "../../../core/host-api";
import type { PcApiRequest } from "../pc-settings-card";

/** The eight localStorage keys the card reads and writes. */
export interface PcStorageKeys {
  unlocked: string;
  enabled: string;
  skip: string;
  token: string;
  auth: string;
  desk: string;
  deskOn: string;
  bridge: string;
}

/** The `pcTools` contract member the allow-toggle forwards to. */
export interface PcToolsPort {
  setEnabled?(on: boolean): void;
}

/** The response subset `api()` reads; `json` answers a parsed body or throws. */
export interface PcFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

/** The fetch shape the card installs and calls. */
export type PcFetch = (url: string, init: PcApiRequest["init"]) => Promise<PcFetchResponse>;

/** The platform global as this slice reads it. */
export interface PcSettingsPlatformGlobal {
  localStorage: Storage;
  document: Document;
  fetch?: PcFetch;
  /** The registry view this slice needs: shell and toast arrive as service reads. */
  hostApi?: HostServiceReader & { get(name: string): PcToolsPort | null | undefined };
  /** `window.open`; the card keeps its try/catch around the call. */
  open?(url: string, target?: string, features?: string): unknown;
  setTimeout?: (handler: () => void, ms?: number) => unknown;
}

/** Everything the card factory needs from the platform. */
export interface PcSettingsDeps {
  readonly doc: Document;
  lsGet(key: string): string | null;
  lsSet(key: string, value: string): void;
  lsDel(key: string): void;
  byId(id: string): HTMLElement | null;
  /** The shell probe, swallowed like the old `try { ... } catch { false }`. */
  isTauri(): boolean;
  /** Hand a toast to the shared surface; true when it accepted (including when it threw). */
  feedbackToast(message: string): boolean;
  fetch: PcFetch;
  /** `window.open`; may throw exactly like the browser API. */
  open(url: string, target: string, features: string): unknown;
  /** The `pcTools` contract, or null when it is not published yet. */
  pcTools(): PcToolsPort | null;
  /** The PC bridge authority printed in the desktop-only copy (`endpointsSvc` → pcBridge). */
  bridgeHost(): string;
  setTimeout(handler: () => void, ms: number): unknown;
}

/**
 * Resolve the slice's dependency object from the platform global the adapter passed in.
 * @param global - `globalThis` (or the old IIFE's `window`) as the adapter saw it.
 */
export function resolvePcSettingsDeps(global: PcSettingsPlatformGlobal): PcSettingsDeps {
  return {
    get doc() {
      return global.document;
    },
    lsGet(key: string) {
      try {
        return global.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    lsSet(key: string, value: string) {
      try {
        global.localStorage.setItem(key, value);
      } catch (e) { swallow("local.pc-settings-card.deps", e); }
    },
    lsDel(key: string) {
      try {
        global.localStorage.removeItem(key);
      } catch (e) { swallow("local.pc-settings-card.deps", e); }
    },
    byId(id: string) {
      return global.document.getElementById(id);
    },
    isTauri() {
      try {
        const shell = global.hostApi.service("tauriSvc");
        return !!(shell && shell.available());
      } catch (e) {
        return false;
      }
    },
    feedbackToast(message: string) {
      try {
        const svc = global.hostApi.service("feedbackSvc");
        if (svc && svc.toast) {
          svc.toast(message, { ms: 2200 });
          return true;
        }
      } catch (e) {
        return true;
      }
      return false;
    },
    fetch: global.fetch,
    open(url: string, target: string, features: string) {
      return global.open(url, target, features);
    },
    pcTools() {
      if (!global.hostApi) return null;
      return global.hostApi.get("pcTools") || null;
    },
    bridgeHost() {
      if (!global.hostApi) return "";
      const endpoints = global.hostApi.service("endpointsSvc");
      return endpoints ? endpoints.host("pcBridge") : "";
    },
    setTimeout(handler: () => void, ms: number) {
      return global.setTimeout(handler, ms);
    },
  };
}
