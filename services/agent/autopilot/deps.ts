/**
 * The autopilot slice's explicit dependency surface: the one file allowed to read `localStorage`, the
 * chat DOM, the keydown subscription and the five sibling facades the loop drives
 * (`hostApi.app`, `hostApi.get("abortCurrent")`, `fishbowlSvc`, `AgentKernel`, `tauriSvc`,
 * `omniTtsSvc`, `choicesSvc`).
 *
 * Why this file exists: `tooling/l0/wiring/autopilot.js` used to own the send loop, the storage
 * accessors, the TTS gate, the pause chips and the two page globals in one IIFE, reading each facade
 * where it was called. The decision rules stay in services/agent/autopilot.ts; the loop, its state
 * and the facade live one directory down behind {@link AutopilotDeps}, and
 * `test/autopilot-deps-gate.test.mjs` keeps this resolver the only reader.
 *
 * Every service is a getter: `choicesSvc`/`omniTtsSvc` mount later than this script and the whole
 * point of re-reading them per round is that a remount is seen.
 * @module services/agent/autopilot/deps
 */

/** The minimal storage surface the loop needs; a denied store throws exactly as before. */
export interface AutopilotStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** The `hostApi.app` members the loop calls (both optional, guarded at the call site). */
export interface AutopilotAppPort {
  sendOne?(options: Record<string, unknown>): Promise<unknown>;
  abortCurrent?(discardPartial?: boolean): void;
}

/** The fishbowl state probe the exclusivity snapshot reads, plus the takeover stop. */
export interface AutopilotFishbowlPort {
  getState?(): unknown;
  stop?(): void;
}

/** The keydown object the panic hotkey reads; a real `KeyboardEvent` satisfies it. */
export interface KeyEventLike {
  readonly key?: unknown;
  readonly shiftKey?: unknown;
  preventDefault?(): void;
}

/** The one AgentKernel fact the busy check needs (`isRunning`, legacy `running`/`state`). */
export interface AutopilotKernelPort {
  isRunning?(): unknown;
  running?: unknown;
  state?: unknown;
}

/** The TTS surface the "read it all before the next segment" gate drives. */
export interface AutopilotTtsPort {
  whenIdle?(): Promise<unknown> | unknown;
  isPlaying?(): unknown;
  stop?(): void;
}

/** The pause-exit chip renderer (options service). */
export interface AutopilotChoicesPort {
  getLastOptions?(): unknown;
  parseChoices?(text: string): unknown;
  renderChoices?(options: unknown, config: unknown): void;
  clearChoices?(): void;
}

/** Everything the loop cannot get without a browser. */
export interface AutopilotDeps {
  readonly storage: AutopilotStorage;
  /** `hostApi.app` or null when the compat layer is absent. */
  app(): AutopilotAppPort | null;
  /** The frozen `abortCurrent` contract; null in a standalone harness. */
  abortContract(): ((discardPartial?: boolean) => void) | null;
  fishbowl(): AutopilotFishbowlPort | null;
  kernel(): AutopilotKernelPort | null;
  tts(): AutopilotTtsPort | null;
  choices(): AutopilotChoicesPort | null;
  /** Whether the shell answers at all (`tauriSvc.has()`); the TTS gate only runs there. */
  shellReady(): boolean;
  /** Text of the last AI bubble in `#chat`; "" when there is none or the DOM is unavailable. */
  lastAiText(): string;
  /** Whether an AI row is currently streaming (`data-streaming="1"`). */
  streaming(): boolean;
  sleep(ms: number): Promise<void>;
  /** The Shift+Escape panic subscription; a shell without addEventListener stays silent. */
  onKeydown(listener: (event: KeyEventLike) => void): void;
}

/** A record value; used to read facades without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The frozen `abortCurrent` contract, narrowed from `hostApi.get`'s `unknown`. */
function isAbortFn(value: unknown): value is (discardPartial?: boolean) => void {
  return typeof value === "function";
}

/** `el.innerText` verbatim (textContent would drop the rendered line breaks the prompt copy keeps). */
function innerTextOf(el: Element | undefined): string {
  if (!el) return "";
  const value: unknown = Reflect.get(el, "innerText");
  return typeof value === "string" ? value : String(value || "");
}

/**
 * Resolve the autopilot dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the autopilot product factory.
 */
export function resolveAutopilotDeps(): AutopilotDeps {
  const storage: AutopilotStorage = {
    get(key: string): string | null {
      try {
        return window.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    set(key: string, value: string): void {
      try {
        window.localStorage.setItem(key, value);
      } catch (e) {
        /* storage denied: the setting stays as it was */
      }
    },
  };

  return {
    storage: storage,
    app(): AutopilotAppPort | null {
      const api = window.hostApi;
      if (!api) return null;
      const app: unknown = api.app;
      return isRecord(app) ? app : null;
    },
    abortContract(): ((discardPartial?: boolean) => void) | null {
      const api = window.hostApi;
      if (!api) return null;
      const abort: unknown = api.get("abortCurrent");
      return isAbortFn(abort) ? abort : null;
    },
    fishbowl(): AutopilotFishbowlPort | null {
      const raw: unknown = window.hostApi.service("fishbowlSvc");
      return isRecord(raw) ? raw : null;
    },
    kernel(): AutopilotKernelPort | null {
      const raw: unknown = window.hostApi.service("AgentKernel");
      return isRecord(raw) ? raw : null;
    },
    tts(): AutopilotTtsPort | null {
      const raw: unknown = window.hostApi.service("omniTtsSvc");
      return isRecord(raw) ? raw : null;
    },
    choices(): AutopilotChoicesPort | null {
      const raw: unknown = window.hostApi.service("choicesSvc");
      return isRecord(raw) ? raw : null;
    },
    shellReady(): boolean {
      const tauri: unknown = window.hostApi.service("tauriSvc");
      return isRecord(tauri) && typeof tauri["has"] === "function" ? tauri["has"]() === true : false;
    },
    lastAiText(): string {
      try {
        const els = document.querySelectorAll("#chat .row.ai .bubble.ai");
        return innerTextOf(els[els.length - 1]);
      } catch (e) {
        return "";
      }
    },
    streaming(): boolean {
      try {
        return !!document.querySelector('#chat .row.ai[data-streaming="1"]');
      } catch (e) {
        return false;
      }
    },
    sleep(ms: number): Promise<void> {
      return new Promise(function (resolve) {
        window.setTimeout(resolve, ms);
      });
    },
    onKeydown(listener: (event: KeyEventLike) => void): void {
      try {
        window.addEventListener("keydown", listener);
      } catch (e) {
        /* a page without a window key bridge simply has no panic hotkey */
      }
    },
  };
}
