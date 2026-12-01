/**
 * The fishbowl slice's explicit dependency surface: the one file allowed to read `localStorage`, the
 * `fishbowl:tick` event sink and the four sibling facades (`hostApi.app`, `multiSvc`,
 * `characterSvc`, `window.alert`) the run loop calls.
 *
 * Why this file exists: `tooling/l0/wiring/fishbowl.js` used to own the run loop, the storage
 * accessors, the tick event and every hostApi call in one IIFE, reading each facade at the call
 * site. The engine rules stay in services/agent/fishbowl.ts; the loop, the settings accessors and the
 * facade live one directory down behind {@link FishbowlDeps}, and
 * `test/fishbowl-deps-gate.test.mjs` keeps this resolver the only reader.
 *
 * Services are getters, never snapshots: `multiSvc`/`characterSvc` mount after this script and a
 * remount replaces them, so a captured object would go stale between rounds.
 * @module services/agent/fishbowl/deps
 */

/** The minimal storage surface the settings need; a missing store throws exactly as before. */
export interface FishbowlStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** The `hostApi.app` members the loop calls; all optional, guarded at every call site. */
export interface FishbowlAppPort {
  showTyping?(name: unknown): void;
  hideTyping?(): void;
  abortCurrent?(): void;
  sendOne?(options: Record<string, unknown>): Promise<string> | Promise<unknown>;
}

/** A scene card as the loop uses it: only `id` and `name` are read. */
export interface FishbowlCard {
  [key: string]: unknown;
  id?: unknown;
  name?: unknown;
}

/** The multi-character scene, as this slice calls it. */
export interface FishbowlScenePort {
  getSceneCards?(): FishbowlCard[];
  getSceneIds?(): string[];
  summonByName?(name: string): FishbowlCard | null;
}

/** The character facade member the round start syncs. */
export interface FishbowlCharacterPort {
  setActiveId?(id: string): void;
}

/** Everything the loop cannot get without a browser. */
export interface FishbowlDeps {
  readonly storage: FishbowlStorage;
  /** Wall clock for `startedAt` / `endedAt`. */
  now(): number;
  /** `Math.random()` for the humanized jitter (injected so a harness could fix it). */
  rand(): number;
  sleep(ms: number): Promise<void>;
  alert(message: string): void;
  /** Dispatch one window event with a detail bag; a shell without CustomEvent stays silent. */
  dispatch(type: string, detail: unknown): void;
  /** `hostApi.app` or null when the compat layer is absent (standalone harness). */
  app(): FishbowlAppPort | null;
  scene(): FishbowlScenePort | null;
  character(): FishbowlCharacterPort | null;
  warn(message: string, error: unknown): void;
  log(message: string): void;
}

/** A record value; used to read facades without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Resolve the fishbowl dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the fishbowl product factory.
 */
export function resolveFishbowlDeps(): FishbowlDeps {
  const storage: FishbowlStorage = {
    get(key: string): string | null {
      return window.localStorage.getItem(key);
    },
    set(key: string, value: string): void {
      window.localStorage.setItem(key, value);
    },
  };

  return {
    storage: storage,
    now(): number {
      return Date.now();
    },
    rand(): number {
      return Math.random();
    },
    sleep(ms: number): Promise<void> {
      return new Promise(function (resolve) {
        window.setTimeout(resolve, ms);
      });
    },
    alert(message: string): void {
      window.alert(message);
    },
    dispatch(type: string, detail: unknown): void {
      try {
        window.dispatchEvent(new CustomEvent(type, { detail: detail }));
      } catch (e) {
        /* older shells without CustomEvent simply do not get the broadcast */
      }
    },
    app(): FishbowlAppPort | null {
      const api = window.hostApi;
      if (!api) return null;
      const app: unknown = api.app;
      return isRecord(app) ? app : null;
    },
    scene(): FishbowlScenePort | null {
      const raw: unknown = window.hostApi.service("multiSvc");
      return isRecord(raw) ? raw : null;
    },
    character(): FishbowlCharacterPort | null {
      const raw: unknown = window.hostApi.service("characterSvc");
      return isRecord(raw) ? raw : null;
    },
    warn(message: string, error: unknown): void {
      console.warn(message, error);
    },
    log(message: string): void {
      console.log(message);
    },
  };
}
