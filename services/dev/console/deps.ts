/**
 * The developer console's explicit dependency surface: the one file in this slice allowed to read
 * `window.<service>`, `document`, `localStorage` and the browser dialogs.
 *
 * Why the seam exists: tooling/l0/wiring/dev.js used to do all of this inline — it held 796 lines of
 * fetch interception, IndexedDB persistence, Dev Panel rendering, HUD drawing, the settings cards
 * and the long-press entry points, each reaching for `window.syncSvc` / `window.feedbackSvc` /
 * `window.escapeSvc` at the point of use. Nothing named a dependency, so a new one could appear in
 * any branch of the file. The logic now lives in the factories under this directory; each receives
 * this object and the adapter (tooling/l0/wiring/dev.js) calls {@link resolveDevDeps} once.
 *
 * Why getters for services and captures for DOM: the console loads at boot row 118, before the
 * settings cards and after the auth wrapper. `syncSvc` appears when the sync runtime plugin starts,
 * and `tauriSvc` only exists in the desktop shell, so a snapshot taken at load would freeze
 * `undefined` into the panel for the whole session. DOM handles are resolved per call too — the dev
 * cards mount into the settings panel long after this script runs.
 * @module services/dev/console/deps
 */
import type { EscapeApi } from "../../../lib/escape";
import type { SlotRegistryRuntime } from "../../../core/slot-registry";
import type { TauriFacade } from "../../ui/settings/deps";
import type { PipelineTraceResult } from "../../chat/pipeline";
import type { FeedbackApi } from "../../ui/feedback";

/** The four fetch shapes the interception reads; declared here so the wrapper stays assertion-free. */
export type FetchNext = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** One request pass: `next` is the original fetch, bound to the window. */
export type FetchMiddleware = (next: FetchNext, input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** DOM acquisition for the slice: every `document.*` lookup the console needs, in one place. */
export interface DevDom {
  /** The document node itself — listeners and `querySelector` on the root. */
  readonly doc: Document;
  /** `<html>` — the dev-mode class flip lands here. */
  root(): HTMLElement;
  /** `<body>` — the fallback toast and the HUD node append here. */
  body(): HTMLElement;
  byId(id: string): HTMLElement | null;
  input(id: string): HTMLInputElement | null;
  q<T extends Element = HTMLElement>(selector: string): T | null;
  all<T extends Element = HTMLElement>(selector: string): T[];
  make<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K];
  /** The mouse/pointer event target when it is an element. */
  target(event: Event): HTMLElement | null;
  closest(node: unknown, selector: string): HTMLElement | null;
  /** Narrow an `unknown` handle (slot node, query hit) to an element without `instanceof`. */
  of(value: unknown): HTMLElement | null;
  /** Checkbox/listener helper: `change` events arrive as a plain Event on the panel. */
  checked(event: Event): boolean;
  /** Escape closes the HUD's own overlays later; the panel reads keys through this. */
  key(event: Event): string;
}

/** Storage as the console uses it: keys are plain strings, a missing key reads as null. */
export interface DevStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  /** `[key, value]` pairs, in storage order (the two localStorage exporters walk them). */
  entries(): Array<[string, string]>;
}

/** Window-level platform calls: reload, the event bus, timing, vibration, clipboard and files. */
export interface DevWin {
  reload(): void;
  origin(): string;
  on(type: string, listener: (event: Event) => void): void;
  now(): number;
  /** `performance.now` with the historical `Date.now` fallback. */
  perfNow(): number;
  vibrate(pattern: number | number[]): void;
  clipboardWrite(text: string): Promise<void>;
  openUrl(url: string, target: string): void;
  objectUrl(blob: Blob): string;
  revokeUrl(url: string): void;
  alert(message: string): void;
  confirm(message: string): boolean;
  later(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  every(fn: () => void, ms: number): ReturnType<typeof setInterval>;
  /** Wrap `window.fetch`; the console decides what happens to each request. */
  installFetch(middleware: FetchMiddleware): void;
}

/** The sync status the HUD and the panel show; the extras are read defensively at the seam. */
export interface DevSyncStatus {
  enabled: boolean;
  paused: boolean;
  includeChat: boolean;
  /** Push count today (the Cloudflare KV free-tier readout). */
  pushCount: number;
}

/** Sibling services; every member is a live read, never a captured value. */
export interface DevServices {
  readonly feedback: FeedbackApi | null;
  readonly escape: EscapeApi | null;
  readonly tauri: TauriFacade | null;
  readonly pipeline: { trace(raw: unknown, opts?: Record<string, unknown>): PipelineTraceResult } | null;
  readonly pricing: Record<string, unknown>;
  readonly slots: SlotRegistryRuntime | null;
  /** The dev card's own sync-pause button state; null when the engine is not loaded. */
  syncStatus(): DevSyncStatus | null;
  syncAvailable(): boolean;
  syncPaused(): boolean;
  syncToggle(): void;
}

export interface DevDeps {
  readonly dom: DevDom;
  readonly storage: DevStorage;
  readonly win: DevWin;
  readonly services: DevServices;
  /** `hostApi.provide("ioTools", …)`: the one contract this slice publishes. */
  provideIoTools(impl: unknown): void;
}

/**
 * Duck-typed element check. `instanceof HTMLElement` is a ReferenceError in a headless realm (the
 * artifact-level tests boot this product in `node:vm` with no DOM constructors), and those realms
 * pass element-shaped fakes; the members below are the ones every call site uses.
 */
function isElement(value: unknown): value is HTMLElement {
  if (!value || typeof value !== "object") return false;
  if (!("style" in value) || !("addEventListener" in value)) return false;
  return typeof value.addEventListener === "function";
}

function isInput(value: unknown): value is HTMLInputElement {
  return isElement(value) && "checked" in value && "value" in value;
}

function elOf(value: unknown): HTMLElement | null {
  return isElement(value) ? value : null;
}

function dom(): DevDom {
  return {
    doc: document,
    root() {
      return document.documentElement;
    },
    body() {
      return document.body;
    },
    byId(id: string) {
      return document.getElementById(id);
    },
    input(id: string) {
      const node = document.getElementById(id);
      return isInput(node) ? node : null;
    },
    q<T extends Element = HTMLElement>(selector: string) {
      return document.querySelector<T>(selector);
    },
    all<T extends Element = HTMLElement>(selector: string) {
      return Array.from(document.querySelectorAll<T>(selector));
    },
    make<K extends keyof HTMLElementTagNameMap>(tag: K) {
      return document.createElement<K>(tag);
    },
    target(event: Event) {
      return elOf(event.target);
    },
    closest(node: unknown, selector: string) {
      const el = elOf(node);
      return el && el.closest ? el.closest(selector) : null;
    },
    of(value: unknown) {
      return elOf(value);
    },
    checked(event: Event) {
      const node = event.target;
      if (!node || typeof node !== "object" || !("checked" in node)) return false;
      return !!node.checked;
    },
    key(event: Event) {
      return "key" in event && typeof event.key === "string" ? event.key : "";
    },
  };
}

/** `localStorage` as a key/value map; iteration order is the browser's storage order. */
function storage(): DevStorage {
  return {
    get(key: string) {
      try {
        return localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    set(key: string, value: string) {
      localStorage.setItem(key, value);
    },
    remove(key: string) {
      localStorage.removeItem(key);
    },
    entries() {
      const out: Array<[string, string]> = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key == null) continue;
        out.push([key, localStorage.getItem(key) || ""]);
      }
      return out;
    },
  };
}

function statusOf(): DevSyncStatus | null {
  const svc: unknown = window.hostApi.service("syncSvc");
  if (!svc || typeof svc !== "object") return null;
  const getStatus = "getStatus" in svc ? svc.getStatus : undefined;
  if (typeof getStatus !== "function") return null;
  let raw: unknown = null;
  try {
    raw = getStatus.call(svc);
  } catch (e) {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  return {
    enabled: "enabled" in raw && !!raw.enabled,
    paused: "paused" in raw && raw.paused === true,
    includeChat: "includeChat" in raw && !!raw.includeChat,
    pushCount: "pushCount" in raw && typeof raw.pushCount === "number" ? raw.pushCount : 0,
  };
}

function syncPaused(): boolean {
  const svc: unknown = window.hostApi.service("syncSvc");
  if (!svc || typeof svc !== "object" || !("isPaused" in svc) || typeof svc.isPaused !== "function") return false;
  try {
    return !!svc.isPaused.call(svc);
  } catch (e) {
    return false;
  }
}

function syncToggle(): void {
  const svc: unknown = window.hostApi.service("syncSvc");
  if (!svc || typeof svc !== "object") return;
  try {
    if (syncPaused()) {
      if ("resume" in svc && typeof svc.resume === "function") svc.resume.call(svc);
    } else if ("pause" in svc && typeof svc.pause === "function") svc.pause.call(svc);
  } catch (e) {
    /* a missing sync engine must not break the topbar button */
  }
}

function services(): DevServices {
  return {
    get feedback() {
      return window.hostApi.service("feedbackSvc") || null;
    },
    get escape() {
      return window.hostApi.service("escapeSvc") || null;
    },
    get tauri() {
      return window.hostApi.service("tauriSvc") || null;
    },
    get pipeline() {
      return window.hostApi.service("pipelineSvc") || null;
    },
    get pricing() {
      return window.hostApi.service("DEEPSEEK_PRICING") || {};
    },
    get slots() {
      return window.hostApi.service("slotRegistry") || null;
    },
    syncStatus: statusOf,
    syncAvailable: function () { return !!window.hostApi.service("syncSvc"); },
    syncPaused: syncPaused,
    syncToggle: syncToggle,
  };
}

function win(): DevWin {
  return {
    reload() {
      location.reload();
    },
    origin() {
      return location.origin;
    },
    on(type, listener) {
      window.addEventListener(type, listener);
    },
    now() {
      return Date.now();
    },
    perfNow() {
      const perf = window.performance;
      return perf && typeof perf.now === "function" ? perf.now() : Date.now();
    },
    vibrate(pattern) {
      try {
        if (navigator.vibrate) navigator.vibrate(pattern);
      } catch (e) {
        /* vibration is an easter-egg nicety on hardware that may not have it */
      }
    },
    clipboardWrite(text) {
      return navigator.clipboard.writeText(text);
    },
    openUrl(url, target) {
      window.open(url, target);
    },
    objectUrl(blob) {
      return URL.createObjectURL(blob);
    },
    revokeUrl(url) {
      URL.revokeObjectURL(url);
    },
    alert(message) {
      window.alert(message);
    },
    confirm(message) {
      return window.confirm(message);
    },
    later(fn, ms) {
      return setTimeout(fn, ms);
    },
    every(fn, ms) {
      return setInterval(fn, ms);
    },
    installFetch(middleware) {
      if (typeof window.fetch !== "function") return;
      const orig = window.fetch.bind(window);
      window.fetch = function (input, init) {
        return middleware(orig, input, init);
      };
    },
  };
}

/**
 * Build the dependency object. This is the only place in the dev console slice that reads a
 * `window.<name>` service or the document root.
 * @returns The resolved dependencies for `initDevConsole`.
 */
export function resolveDevDeps(): DevDeps {
  return {
    dom: dom(),
    storage: storage(),
    win: win(),
    services: services(),
    provideIoTools(impl: unknown) {
      window.hostApi.provide("ioTools", impl);
    },
  };
}
