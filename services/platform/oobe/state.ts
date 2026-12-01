/**
 * The wizard's one mutable record (open dialog, page map, cache, focus restore) and the four reads
 * that turn page state into an {@link OobeState}.
 *
 * Separated from the dialog so the decisions stay where the engine put them: `shouldShow`,
 * `buildSteps`, `isComplete`, `judgeHealth`, `judgePassword`, `planModelKey` and `syncValue` are
 * services/platform/oobe.ts; this file only gathers their inputs (the native KV flags, the token,
 * the sync switch, the host probe).
 * @module services/platform/oobe/state
 */
import { ACCESS_TOKEN_KEY, OOBE_DONE_KEY, OOBE_MODEL_KEY, SYNC_ENABLED_KEY, judgeHealth, readFlag } from "../oobe.ts";
import type { HostHealth, OobeState } from "../oobe.ts";
import type { OobeDeps } from "./deps.ts";

/** Everything the dialog mutates between opens. One record, one open at a time. */
export interface OobeWizardState {
  /** The overlay root; null while closed. */
  dialog: HTMLElement | null;
  /** Guards a step's async work against a second click (the old `busy` flag). */
  busy: boolean;
  /** The last rendered state; step buttons answer from it instead of re-reading the page. */
  cached: OobeState | null;
  /** Element focus returns to on close. */
  lastFocus: Element | null;
  /** `documentElement.style.overflow` before the overlay locked scrolling. */
  prevOverflow: string;
  /** The five pages by id (`welcome`, the three steps, `done`). */
  pageEls: Record<string, HTMLElement>;
  currentPage: string;
  pageOrder: string[];
}

/** Fresh closed-wizard state; the page order is the flow the engine's step list mirrors. */
export function createOobeWizardState(): OobeWizardState {
  return {
    dialog: null,
    busy: false,
    cached: null,
    lastFocus: null,
    prevOverflow: "",
    pageEls: {},
    currentPage: "welcome",
    pageOrder: ["welcome", "password", "modelKey", "sync", "done"],
  };
}

/** Read one localStorage value; every failure degrades to the fallback. */
export function ls(deps: OobeDeps, key: string, fallback: string): string {
  const v = deps.localStorage.getItem(key);
  return v === null ? fallback : v;
}

/** Read one `host`-namespace flag (`"1"` is the only true value). */
export function flag(deps: OobeDeps, key: string): boolean {
  const kv = deps.hostKv;
  if (!kv) return false;
  try {
    return readFlag(kv.get(key));
  } catch (e) {
    return false;
  }
}

/** The access token: authSvc first, the legacy localStorage value otherwise. */
export function token(deps: OobeDeps): string {
  try {
    if (deps.auth && typeof deps.auth.getToken === "function") return String(deps.auth.getToken() || "");
  } catch (e) {
    /* fall through to the stored value */
  }
  return String(ls(deps, ACCESS_TOKEN_KEY, "") || "");
}

/** What the wizard was told plus what the page currently holds. */
export function currentState(deps: OobeDeps, health?: HostHealth): OobeState {
  return {
    shell: deps.shell,
    health: health || "unknown",
    hasToken: token(deps) !== "",
    modelKeySaved: flag(deps, OOBE_MODEL_KEY),
    syncOn: ls(deps, SYNC_ENABLED_KEY, "0") === "1",
    done: flag(deps, OOBE_DONE_KEY),
  };
}

/**
 * The host base. `hostSvc` owns the only host-port default (`DEFAULT_HOST_BASE` in
 * services/platform/host.ts); a shell host always answers it, so this read must not keep a second
 * copy of the address. A missing or throwing port reads as "" — the wizard never mounts without a
 * healthy host anyway, and the probe then targets the page origin instead of a stale literal.
 */
export function hostBase(deps: OobeDeps): string {
  try {
    const host = deps.host;
    return host ? String(host.base() || "") : "";
  } catch (e) {
    return "";
  }
}

/** Probe /config.js through the pre-router fetch (no stale Authorization involved). */
export function probe(deps: OobeDeps): Promise<HostHealth> {
  const host = deps.host;
  if (!host) return Promise.resolve("down");
  const base = hostBase(deps).replace(/\/+$/, "");
  return host.rawFetch(base + "/config.js", { method: "GET", redirect: "manual" }).then(
    function (res) {
      return res.text().then(
        function (body) {
          return judgeHealth(res.status, String(body || "").indexOf("APP_CTX_EXACT") >= 0);
        },
        function () {
          return "down";
        },
      );
    },
    function () {
      return "down";
    },
  );
}
