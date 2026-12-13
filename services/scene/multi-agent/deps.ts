/**
 * The scene slice's explicit dependency surface: the one file allowed to read `window.<service>`
 * globals, `document` and `localStorage` for the topbar toggle and the two consoles that show the
 * stage roster.
 *
 * Why this file exists: `tooling/l0/wiring/scene-multi-agent.js` used to own the panel markup,
 * every `document.getElementById`, the localStorage hints and four sibling facades at the point of
 * use. The pieces now live as typed factories beside the scene engine; each receives one
 * {@link SceneDeps} object, and {@link resolveSceneDeps} — called by the wiring adapter — is the
 * seam. A panel module that re-adds `window.characterSvc` compiles and runs, which is exactly why
 * `test/scene-deps-gate.test.mjs` checks it mechanically.
 *
 * Services are getters, never snapshots: the scene wiring loads at boot row 180 while `fishbowlSvc`
 * appears later and `characterSvc` can be replaced by a reload, and the old code looked each of
 * them up at the click. A snapshot would freeze `undefined` into the panel.
 * @module services/scene/multi-agent/deps
 */

/** The slice's view of one role card; the character domain may carry any other fields. */
export interface SceneCardView {
  [key: string]: unknown;
  id?: unknown;
  name?: unknown;
  icon?: unknown;
}

/** The two members the panel reads off the character facade (both optional at boot). */
export interface SceneCharacterPort {
  listAllCards?(): readonly unknown[];
  archetypes?: readonly unknown[];
  setActiveId?(id: string): void;
  getActiveCard?(): unknown;
}

/** End-of-run statistics rendered by the discussion console. */
export interface SceneEndStats {
  totalRounds: number;
  durationSec: number;
  endReason: string;
  topic?: string;
}

/** One engine state snapshot. `state` is the only field every caller reads. */
export interface SceneFishbowlState {
  state: string;
  mode?: string;
  round?: number;
  speakerName?: string;
  endStats?: SceneEndStats | null;
}

/**
 * The engine surface the console uses. `resetEnded` is optional on purpose: the two mode-chip
 * paths already guard it, and the old wiring wrote `if (fb.resetEnded)` at both call sites.
 */
export interface SceneFishbowlPort {
  getMode(): string;
  getState(): SceneFishbowlState;
  stop(): void;
  setMode(mode: string): void;
  getTopic(): string;
  setTopic(topic: string): void;
  start(): void;
  getMaxRounds(): number;
  setMaxRounds(rounds: number): void;
  pause(): void;
  resume(): void;
  resetEnded?(): void;
}

/** The themed prompt when it is mounted; the native dialog is the fallback. */
export interface SceneFeedbackPort {
  prompt?(opts: Record<string, unknown>): Promise<unknown>;
}

/** Context accounting read by the console footer (one character's window, not the session's). */
export interface SceneContextInfo {
  label: string;
  total: number;
  included: number;
  speaker?: string;
}

/** Cost totals shown while a relay / discussion run is burning tokens. */
export interface SceneCostStats {
  today: number;
  total: number;
}

/** The `hostApi.app` members the panel calls; all optional, exactly as the old guards were. */
export interface SceneAppPort {
  updateSpacer?(): void;
  getContextInfo?(): SceneContextInfo | null;
  getRoleContextCount?(card: unknown): number | null;
  sendOne?(opts: { allowEmptyText?: boolean; asCard?: unknown }): Promise<unknown>;
  continueGroupChat?(reply: unknown, card: unknown): Promise<unknown>;
}

/** The cost facade read for the running total line. */
export interface SceneCostPort {
  getCostStats?(): SceneCostStats | null;
}

/** One HTML escaper (lib/escape.ts, boot row ahead of this wiring). */
export interface SceneEscapePort {
  esc(value: unknown): string;
}

/** The sibling facades the panel renders through; all late-bound. */
export interface SceneServices {
  escape(): SceneEscapePort;
  characters(): SceneCharacterPort | null;
  fishbowl(): SceneFishbowlPort | null;
  feedback(): SceneFeedbackPort | null;
  app(): SceneAppPort | null;
  cost(): SceneCostPort | null;
  /** One `slotRegistry.pick("fishbowlSlot")` call, narrowed to an element. */
  slotPick(id: string): HTMLElement | null;
}

/** The document half of the seam. */
export interface SceneDom {
  byId(id: string): HTMLElement | null;
  make(tag: string): HTMLElement;
  body(): HTMLElement | null;
  /** `document.readyState`: boot scripts are injected dynamically, so "already parsed" is common. */
  readyState(): string;
  q(root: HTMLElement, selector: string): HTMLElement | null;
  all(root: HTMLElement, selector: string): HTMLElement[];
  on(el: HTMLElement, type: string, listener: () => void): void;
  onDoc(type: string, listener: () => void): void;
  onWin(type: string, listener: () => void): void;
  dispatchWin(type: string, detail?: unknown): void;
}

/** The window half: dialogs, timers and the two localStorage hints. */
export interface SceneWin {
  alert(message: string): void;
  prompt(message: string, value: string): string | null;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  storageRead(key: string): string | null;
  storageWrite(key: string, value: string): void;
}

/** One dependency object per scene product run. */
export interface SceneDeps {
  readonly dom: SceneDom;
  readonly win: SceneWin;
  readonly services: SceneServices;
  /** Catalog lookup for the console's status labels and its two dialogs. */
  t(key: string, params?: Record<string, unknown>): string;
}

/** A record value; used to read untrusted facades without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The character facade arrives as an object whose members are optional at boot. Every member is
 * still read through an `if (ch && ch.member)` guard, exactly like the old wiring, so claiming the
 * object shape here does not skip a check — it only names the shape the guards already assumed.
 */
function isCharacterPort(value: unknown): value is SceneCharacterPort {
  return isRecord(value);
}

/** Every member the console calls without a guard must really exist; `resetEnded` is optional. */
function isFishbowlPort(value: unknown): value is SceneFishbowlPort {
  if (!isRecord(value)) return false;
  const required = [
    "getMode",
    "getState",
    "stop",
    "setMode",
    "getTopic",
    "setTopic",
    "start",
    "getMaxRounds",
    "setMaxRounds",
    "pause",
    "resume",
  ];
  for (let i = 0; i < required.length; i++) {
    if (typeof value[required[i]] !== "function") return false;
  }
  return true;
}

/** The themed prompt facade: one optional member, read through the old `if (feedbackSvc.prompt)`. */
function isFeedbackPort(value: unknown): value is SceneFeedbackPort {
  return isRecord(value);
}

/** The slot registry's pick returns `unknown`; the panel needs an element or nothing. */
function elOf(value: unknown): HTMLElement | null {
  return value instanceof HTMLElement ? value : null;
}

/**
 * Resolve the scene dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the scene product factory.
 */
export function resolveSceneDeps(): SceneDeps {
  const t = function (key: string, params?: Record<string, unknown>): string {
    try {
      const api = window.hostApi && window.hostApi.get ? window.hostApi.get("i18n") : null;
      return api && typeof api.t === "function" ? String(api.t(key, params)) : key;
    } catch (e) {
      return key;
    }
  };
  const dom: SceneDom = {
    byId(id: string) {
      try {
        return document.getElementById(id);
      } catch (e) {
        return null;
      }
    },
    make(tag: string) {
      return document.createElement(tag);
    },
    body() {
      return document.body || null;
    },
    readyState() {
      try {
        return document.readyState;
      } catch (e) {
        return "complete";
      }
    },
    q(root: HTMLElement, selector: string) {
      try {
        return elOf(root.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    all(root: HTMLElement, selector: string) {
      const out: HTMLElement[] = [];
      try {
        const nodes = root.querySelectorAll(selector);
        for (let i = 0; i < nodes.length; i++) {
          const el = elOf(nodes[i]);
          if (el) out.push(el);
        }
      } catch (e) {
        return [];
      }
      return out;
    },
    on(el: HTMLElement, type: string, listener: () => void) {
      el.addEventListener(type, listener);
    },
    onDoc(type: string, listener: () => void) {
      document.addEventListener(type, listener);
    },
    onWin(type: string, listener: () => void) {
      window.addEventListener(type, listener);
    },
    dispatchWin(type: string, detail?: unknown) {
      if (detail === undefined) window.dispatchEvent(new CustomEvent(type));
      else window.dispatchEvent(new CustomEvent(type, { detail: detail }));
    },
  };

  const win: SceneWin = {
    alert(message: string) {
      window.alert(message);
    },
    prompt(message: string, value: string) {
      return window.prompt(message, value);
    },
    setTimeout(fn: () => void, ms: number) {
      return window.setTimeout(fn, ms);
    },
    clearTimeout(id: number) {
      window.clearTimeout(id);
    },
    storageRead(key: string) {
      return window.localStorage.getItem(key);
    },
    storageWrite(key: string, value: string) {
      window.localStorage.setItem(key, value);
    },
  };

  const services: SceneServices = {
    escape() {
      return window.hostApi.service("escapeSvc");
    },
    characters() {
      const raw: unknown = window.hostApi.service("characterSvc");
      return isCharacterPort(raw) ? raw : null;
    },
    fishbowl() {
      const raw: unknown = window.hostApi.service("fishbowlSvc");
      return isFishbowlPort(raw) ? raw : null;
    },
    feedback() {
      const raw: unknown = window.hostApi.service("feedbackSvc");
      return isFeedbackPort(raw) ? raw : null;
    },
    app() {
      const api = window.hostApi;
      return api && api.app ? api.app : null;
    },
    cost() {
      const api = window.hostApi;
      return api && api.cost ? api.cost : null;
    },
    slotPick(id: string) {
      try {
        const registry = window.hostApi.service("slotRegistry");
        return registry && typeof registry.pick === "function" ? elOf(registry.pick(id)) : null;
      } catch (e) {
        return null;
      }
    },
  };

  return { dom: dom, win: win, services: services, t: t };
}
