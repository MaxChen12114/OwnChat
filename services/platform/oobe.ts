/**
 * First-run decisions: what the host setup wizard asks for, in what order, and when it may stay closed.
 *
 * The wizard is three facts, not three pages: an admin password (the sidecar's access gate), a model
 * key (so a chat can actually leave the machine), and the cloud-sync switch (optional, and only
 * meaningful on a host others also reach). This module owns the *decisions* — should it show, which
 * steps are still blocking, what is a usable key, how a probe result reads — plus the assembly; the
 * dialog under `services/platform/oobe/` owns the DOM and `deps.ts` there is the only page reader.
 * `tooling/l0/wiring/oobe.js` is now the adapter: resolve → init → publish `oobeSvc` → subscriptions.
 *
 * Copy is **addressed, not written**: every user-visible sentence here is a `Copy` descriptor
 * (`{ key, params }`) whose text lives in `public/locales/<lang>.json`. The dialog renders it with
 * the i18n port. That keeps this module free of both the DOM and the translation engine, and lets
 * `test/i18n-catalog.test.mjs` prove that every key it can emit exists in both catalogs.
 *
 * Storage split, deliberately: the "already seen" flag lives in the native KV (`ownchat` namespace,
 * via the storage port), while the two values that existing code reads keep their old homes
 * (`cfw_auth_token_v1` in localStorage via authSvc, `cfw_sync_enabled_v1` in localStorage). Moving
 * those readers is T3-D/T4-A work; writing two sources would be the split-brain this repo avoids.
 *
 * `modelKeySaved` is the only wizard-local fact: the provider registry has no "this key came from the
 * wizard" marker, and inferring it from "any custom provider exists" would hide the step from users
 * who tried one and it failed.
 * @module services/platform/oobe
 */
import type { OobeDeps } from "./oobe/deps.ts";
import { createOobeWizard } from "./oobe/dialog.ts";
import { createOobeWizardState, currentState, probe } from "./oobe/state.ts";

/** A message in the catalog: `key` plus interpolation params (params may nest descriptors). */
export interface Copy {
  readonly key: string;
  readonly params?: Record<string, unknown>;
}

/** Host namespaces and legacy keys the wizard reads or writes. */
export const OOBE_NS = "host";
export const OOBE_DONE_KEY = "oobe_done_v1";
export const OOBE_MODEL_KEY = "oobe_model_key_v1";
export const ACCESS_TOKEN_KEY = "cfw_auth_token_v1";
export const SYNC_ENABLED_KEY = "cfw_sync_enabled_v1";

/** Defaults for the model-key step (a DeepSeek-compatible endpoint; editable by the user). */
export const DEFAULT_MODEL_ENDPOINT = "https://api.deepseek.com/v1/chat/completions";
export const DEFAULT_MODEL_ID = "deepseek-chat";

export type HostHealth = "ok" | "down" | "unknown";

/** What the wiring observed; nothing here is derived from DOM state. */
export interface OobeState {
  readonly shell: boolean;
  readonly health: HostHealth;
  readonly hasToken: boolean;
  readonly modelKeySaved: boolean;
  readonly syncOn: boolean;
  /** The user pressed 完成 at least once (native KV flag). */
  readonly done: boolean;
}

/** One row in the dialog. `blocking` steps gate the 完成 button. */
export interface OobeStepView {
  readonly id: "password" | "modelKey" | "sync";
  readonly title: Copy;
  readonly done: boolean;
  readonly blocking: boolean;
  readonly status: Copy;
}

/** `POST /api/unlock` outcome, mirroring services/auth/token.ts (401 = wrong, 500 = store unbound). */
export interface PasswordVerdict {
  readonly ok: boolean;
  /** null when ok; otherwise the sentence to show under the password field. */
  readonly message: Copy | null;
}

/** A usable model-key submission, or the reason it is not usable. */
export interface ModelKeyPlan {
  readonly ok: boolean;
  /** null when ok; otherwise the sentence to show under the key field. */
  readonly error: Copy | null;
  /** "" when the user left it blank — the wiring fills in the catalog's default name. */
  readonly name: string;
  readonly endpoint: string;
  readonly model: string;
  readonly apiKey: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Show the wizard only on a true first run.
 *
 * A desktop installation that already has an access token or a wizard-saved model key predates this
 * wizard (or finished it), so it must not be greeted again just because the new
 * `oobe_done_v1` / `oobe_model_key_v1` flags are absent in the native KV. The same rule keeps a
 * transient host-down probe from turning into a first-run dialog: host health has its own indicator,
 * and the wizard is not a reconnect banner.
 *
 * On the web this never shows: there is no local host to configure (the deployment is the host), and
 * a "paste your admin password" prompt would be the wrong shape there.
 */
export function shouldShow(state: OobeState): boolean {
  if (!state.shell) return false;
  if (state.done) return false;
  return !state.hasToken && !state.modelKeySaved;
}

/** The three rows, in the order the dialog renders them. */
export function buildSteps(state: OobeState): OobeStepView[] {
  return [
    {
      id: "password",
      title: { key: "oobe.steps.password.title" },
      done: state.hasToken,
      blocking: true,
      status: state.hasToken ? { key: "oobe.steps.password.done" } : { key: "oobe.steps.password.pending" },
    },
    {
      id: "modelKey",
      title: { key: "oobe.steps.modelKey.title" },
      done: state.modelKeySaved,
      blocking: true,
      status: state.modelKeySaved ? { key: "oobe.steps.modelKey.done" } : { key: "oobe.steps.modelKey.pending" },
    },
    {
      id: "sync",
      title: { key: "oobe.steps.sync.title" },
      done: state.syncOn,
      blocking: false,
      status: state.syncOn ? { key: "oobe.steps.sync.on" } : { key: "oobe.steps.sync.off" },
    },
  ];
}

/** Whether 完成 may close the dialog (optional steps never block). */
export function isComplete(state: OobeState): boolean {
  return state.hasToken && state.modelKeySaved;
}

/** `/config.js` probe result: a 2xx with the OwnChat marker is healthy. */
export function judgeHealth(status: number, bodyHasMarker: boolean): HostHealth {
  if (status >= 200 && status < 300 && bodyHasMarker) return "ok";
  return "down";
}

/** `POST /api/unlock` judgement. Kept in step with services/auth/token.ts. */
export function judgePassword(status: number): PasswordVerdict {
  if (status === 401) return { ok: false, message: { key: "oobe.password.wrong" } };
  if ((status >= 200 && status < 300) || status === 500) return { ok: true, message: null };
  return { ok: false, message: { key: "oobe.password.network", params: { status: status } } };
}

/**
 * Validate the model-key step. The endpoint must be absolute (a bare host would silently become a
 * page-relative path — the same failure normalizeBase refuses), the model id must be non-empty, and
 * the key must look like a key rather than a placeholder.
 */
export function planModelKey(input: unknown): ModelKeyPlan {
  const rec = isRecord(input) ? input : {};
  const endpoint = (typeof rec.endpoint === "string" && rec.endpoint.trim()) || DEFAULT_MODEL_ENDPOINT;
  const model = (typeof rec.model === "string" && rec.model.trim()) || DEFAULT_MODEL_ID;
  const apiKey = typeof rec.apiKey === "string" ? rec.apiKey.trim() : "";
  const name = typeof rec.name === "string" ? rec.name.trim() : "";
  const fail = (error: Copy): ModelKeyPlan => ({ ok: false, error: error, name: name, endpoint: endpoint, model: model, apiKey: "" });
  if (!/^https?:\/\//i.test(endpoint)) return fail({ key: "oobe.modelKey.error.scheme" });
  if (!apiKey) return fail({ key: "oobe.modelKey.error.empty" });
  if (apiKey.length < 8) return fail({ key: "oobe.modelKey.error.short" });
  if (/\s/.test(apiKey)) return fail({ key: "oobe.modelKey.error.space" });
  return { ok: true, error: null, name: name, endpoint: endpoint.replace(/\/+$/, ""), model: model, apiKey: apiKey };
}

/** The localStorage value the sync engine reads (`=== "1"` is the only on-state). */
export function syncValue(on: boolean): "1" | "0" {
  return on ? "1" : "0";
}

/** Parse the `host` namespace JSON blobs without letting a corrupt value crash the dialog. */
export function readFlag(raw: string | null): boolean {
  return typeof raw === "string" && raw === "1";
}

/* ── Assembly ─────────────────────────────────────────────────────────────────────────────── */

/** The frozen `window.oobeSvc` surface: version, open/close, state snapshot, probe-and-render. */
export interface OobeApi {
  v: number;
  open(): void;
  close(): void;
  /** The current state; `health` is the probe result the caller already has, when it has one. */
  state(health?: HostHealth): OobeState;
  /** Probe, render, and answer the state the probe produced. */
  refresh(): Promise<OobeState>;
}

/** What the adapter mounts: the published api plus the tray / first-run subscriptions. */
export interface OobeHost {
  api: OobeApi;
  start(): void;
}

/**
 * Build the wizard from resolved dependencies.
 *
 * The gate is the old file's: no `storageSvc` or no `hostSvc` means a web build (there is no local
 * host to configure), and a non-shell page never opens the wizard — the deployment is the host and a
 * "paste your admin password" prompt would be the wrong shape there.
 * @param deps - page services and ports resolved by tooling/l0/wiring/oobe.js.
 * @returns The product, or null when this page must stay out of the way.
 */
function initOobe(deps: OobeDeps): OobeHost | null {
  if (!deps.storage || !deps.host) return null;
  if (!deps.shell) return null;
  // Touch the lazy `host` namespace once the gate passed: the old file opened it at load, so its
  // preload had a head start before the 900 ms first-run decision reads the flags. The web never
  // reaches this line, which is why the resolver defers it.
  void deps.hostKv;
  const wiz = createOobeWizardState();
  const wizard = createOobeWizard(deps, wiz);
  const api: OobeApi = {
    v: 1,
    open: wizard.open,
    close: wizard.close,
    state: function (health?: HostHealth) {
      return currentState(deps, health);
    },
    refresh: function () {
      return probe(deps).then(function (health) {
        wizard.render(currentState(deps, health));
        return currentState(deps, health);
      });
    },
  };

  function start(): void {
    // Tray entry → host wiring re-broadcast → here.
    deps.win.on("ownchat:host-settings", function () {
      wizard.open();
    });

    // First run: wait for the first paint, then decide. `shouldShow` is the engine's call.
    setTimeout(function () {
      probe(deps).then(function (health) {
        const state = currentState(deps, health);
        if (shouldShow(state)) wizard.open();
      });
    }, 900);
  }

  return { api: api, start: start };
}
