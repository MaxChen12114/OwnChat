/**
 * Explicit dependency contract for the deploy card slice (`services/ui/settings-deploy.ts` plus the
 * card/ports/first-connect factories under this directory).
 *
 * Why this file exists: `tooling/l0/wiring/settings-deploy.js` used to be a 766-line classic script
 * mixing the pack selector, the run/rollback confirmations, the executor's four ports, the
 * first-connect three-way notice and its boot probe, reaching for `window.deployerSvc`,
 * `window.backupSvc`, `window.syncSvc`, `window.runtimeManifest`, `window.feedbackSvc`,
 * the i18n contract, `window.slotRegistry`, `window.tauriSvc` and `window.planFirstConnect` at the
 * point of use. The bodies now live in typed factories under this directory, and
 * {@link resolveDeployDeps} — called by `tooling/l0/wiring/settings-deploy.js`, which is the
 * adapter — is the slice's only page boundary.
 *
 * Two choices are load-bearing:
 *  - every facade is a **reflective** read with a structural wrapper, never a cast. The type
 *    ratchet counts `as`/`any` as escapes, and half of these globals (`deployerSvc`, `backupSvc`,
 *    `runtimeManifest`, `planFirstConnect`) have no `Window` declaration at all; a wrapper keeps the
 *    three callable members explicit instead of asserting a shape nobody verified.
 *  - all reads are per call, not captured at resolve time. The first-connect notice runs *before*
 *    the sync runtime plugin may exist, and the executor is only present on hosts with the deploy
 *    capability — a captured value would turn "not yet" into "never".
 *
 * @module services/ui/settings-deploy/deps
 */
import type { HostServiceName } from "../../../core/host-api";
import type { FirstConnectPlan } from "../../../core/runtime-manifest";

/** Dialog options the card passes; shaped like services/ui/feedback's dialog options. */
export interface DeployDialogOptions {
  title?: string;
  message?: string;
  okText?: string;
  danger?: boolean;
}

/** The four storage operations the card and the journal need; the strict setter is separate. */
export interface DeployStorage {
  get(key: string): string | null;
  /** Best-effort write; false when the store is unavailable (quota / private mode). */
  set(key: string, value: string): boolean;
  /** Strict write: a failure reaches the caller (the journal must report resume as unavailable). */
  setStrict(key: string, value: string): void;
  remove(key: string): void;
}

/** One executor HTTP request (the verify step's transport shape). */
export interface DeployHttpRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body?: unknown;
}

/** A `Response`-like reply from the capability kernel's transport. */
export interface DeployHttpReply {
  readonly status: number;
  text(): Promise<string>;
}

/** The capability kernel's transport slot, or null when the manifest has not applied yet. */
export interface DeployTransport {
  send(request: DeployHttpRequest): Promise<DeployHttpReply>;
}

/** One pack input as the executor validates it; the card only renders what it is given. */
export interface DeployInputSpec {
  id: string;
  label: string;
  required?: boolean;
  kind?: string;
  placeholder?: string;
  default?: unknown;
  hint?: string;
}

/** The validated pack the card holds after a successful `validatePack`. */
export interface DeployPack {
  id: string;
  name?: string;
  description?: string;
  inputs: DeployInputSpec[];
  steps: unknown[];
  resultProfile?: string;
}

export interface DeployValidation {
  ok: boolean;
  errors?: unknown;
  pack?: DeployPack;
}

export interface DeployPlanResult {
  ok: boolean;
  errors?: unknown;
  entries?: unknown;
}

/** The state a run leaves behind; `completed` is what rollback walks. */
export interface DeployRunState {
  packId?: string;
  baseUrl?: string;
  completed?: unknown[];
}

export interface DeployRunResult {
  ok?: boolean;
  packId?: string;
  stopReason?: string;
  state?: DeployRunState;
  errors?: unknown[];
}

export interface DeployRollbackResult {
  ok?: boolean;
  ran: unknown[];
  skipped: unknown[];
  errors: unknown[];
}

/** `services/platform/deployer.ts`'s published facade. */
export interface DeployerFacade {
  validatePack(json: unknown): DeployValidation;
  plan(pack: DeployPack, inputs: Record<string, string>): DeployPlanResult;
  run(pack: DeployPack, inputs: Record<string, string>, ports: unknown, opts: unknown): Promise<DeployRunResult>;
  rollback(pack: DeployPack, state: DeployRunState, inputs: Record<string, string>, ports: unknown, opts: unknown): Promise<DeployRollbackResult>;
}

/** `services/data/sync.ts` subset the first-connect choice calls. */
export interface DeploySync {
  getStatus?(): { hasToken?: boolean } | null;
  pushNow?(): Promise<unknown>;
  pullOnStartup?(): Promise<unknown>;
}

/** `core/slot-registry.ts` subset the mount path uses. */
export interface DeploySlot {
  pick(slotId: string): unknown;
  claim(claim: { cardId: string; slotId: string }): unknown;
}

/** The one-shot first-connect plan (`window.planFirstConnect`); null when core did not load. */
export type DeployFirstConnectPlan = FirstConnectPlan;

/** The page ports the deploy card needs. */
export interface DeployDeps {
  /** `__i18n.t`, falling back to the key (a missing dictionary must not blank the card). */
  t(key: string, params?: Record<string, unknown>): string;
  /** `__i18n.tCopy`, falling back to the descriptor's key. */
  tCopy(copy: unknown): string;
  /** Run once the dictionary is ready; paints with whatever exists when there is no engine. */
  copyReady(fn: () => void): void;
  /** The dictionary's current language tag (`"en"` or anything else), or null. */
  lang(): string | null;
  toast(message: string, type?: string): void;
  confirm(opts: DeployDialogOptions): Promise<boolean>;
  alert(message: string): Promise<void>;
  /** The runtime manifest object, or null before `/api/runtime` applies. */
  manifest(): unknown;
  /** Subscribe to manifest changes; null when the page cannot subscribe, else the unsubscribe. */
  manifestOnChange(fn: () => void): (() => void) | null;
  hostKey(): string;
  /** The capability kernel's transport, or null when the manifest has not applied yet. */
  transport(): DeployTransport | null;
  /** A backup runner (the first available of four spellings), or null when backupSvc is absent. */
  backup(): (() => Promise<unknown>) | null;
  /** Load a deferred boot group (the backup it reads is in the settings group now). */
  ensureGroup(group: string): Promise<unknown>;
  sync(): DeploySync | null;
  deployer(): DeployerFacade | null;
  slot(): DeploySlot | null;
  planFirstConnect(current: string, previous: string, hasBackup: boolean): DeployFirstConnectPlan | null;
  /** The shell's `invoke`, or null when the desktop shell is absent. */
  invoke(): ((command: string, args?: Record<string, unknown>) => Promise<unknown>) | null;
  storage: DeployStorage;
}

/** The page, or null in a realm without one. Port bodies call this, never the resolver. */
function pageOf(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** One service by name, read through the registry so a hostile getter cannot break the boot.
 *  The literal type is the point: every name below is a table entry, so a typo cannot compile, and
 *  a missing service reads `undefined` — the same answer `Reflect.get(page, name)` gave. */
function rawGlobal(name: HostServiceName): unknown {
  const page = pageOf();
  if (!page || !page.hostApi) return null;
  try {
    return page.hostApi.service(name);
  } catch (e) {
    return null;
  }
}

/** A reflective method lookup: a missing or non-callable member reads as null. */
function methodOf(target: unknown, name: string): Function | null {
  if (!target || typeof target !== "object") return null;
  let fn: unknown;
  try {
    fn = Reflect.get(target, name);
  } catch (e) {
    return null;
  }
  return typeof fn === "function" ? fn : null;
}

/** `__i18n`, read through the contract registry (the frozen name has one access surface). */
function i18nOf(): unknown {
  const page = pageOf();
  if (!page) return null;
  try {
    return page.hostApi ? page.hostApi.get("i18n") : null;
  } catch (e) {
    return null;
  }
}

/** `String(v || "")` — the spelling every optional text field in this slice used. */
export function textOf(value: unknown): string {
  return value ? String(value) : "";
}

/** A `Response`-like reply narrowed to the two members the executor's http port reads. */
function replyOf(value: unknown): DeployHttpReply {
  const status = value && typeof value === "object" ? Reflect.get(value, "status") : 0;
  const text = value && typeof value === "object" ? Reflect.get(value, "text") : undefined;
  return {
    status: typeof status === "number" ? status : 0,
    text: function (): Promise<string> {
      if (typeof text !== "function") return Promise.resolve("");
      return Promise.resolve(Reflect.apply(text, value, [])).then(function (body) {
        return body == null ? "" : String(body);
      });
    },
  };
}

/** The status view the first-connect branch reads: only the token flag matters. */
function syncStatusOf(value: unknown): { hasToken?: boolean } | null {
  if (!value || typeof value !== "object") return null;
  const hasToken = Reflect.get(value, "hasToken");
  return { hasToken: !!hasToken };
}

/**
 * Resolve the page ports for one deploy card.
 *
 * Every entry is a closure over `window`; resolving touches no global service, which is what lets a
 * bare-sandbox test boot the product.
 */
export function resolveDeployDeps(): DeployDeps {
  // The two copy helpers are local first: confirm() needs the same fallback spelling.
  function tImpl(key: string, params?: Record<string, unknown>): string {
    try {
      const api = i18nOf();
      const fn = methodOf(api, "t");
      if (!fn) throw new Error("i18n.t is not available");
      return String(Reflect.apply(fn, api, [key, params]));
    } catch (e) {
      return key;
    }
  }
  function tCopyImpl(copy: unknown): string {
    try {
      const api = i18nOf();
      const fn = methodOf(api, "tCopy");
      if (!fn) throw new Error("i18n.tCopy is not available");
      return String(Reflect.apply(fn, api, [copy]));
    } catch (e) {
      const key = copy && typeof copy === "object" ? Reflect.get(copy, "key") : undefined;
      return key ? String(key) : "";
    }
  }

  function deployerOf(): DeployerFacade | null {
    const raw = rawGlobal("deployerSvc");
    const validatePack = methodOf(raw, "validatePack");
    const plan = methodOf(raw, "plan");
    const run = methodOf(raw, "run");
    const rollback = methodOf(raw, "rollback");
    if (!validatePack || !plan || !run || !rollback) return null;
    return {
      validatePack: function (json: unknown): DeployValidation {
        return Reflect.apply(validatePack, raw, [json]);
      },
      plan: function (pack: DeployPack, inputs: Record<string, string>): DeployPlanResult {
        return Reflect.apply(plan, raw, [pack, inputs]);
      },
      run: function (pack: DeployPack, inputs: Record<string, string>, ports: unknown, opts: unknown): Promise<DeployRunResult> {
        return Promise.resolve(Reflect.apply(run, raw, [pack, inputs, ports, opts]));
      },
      rollback: function (
        pack: DeployPack,
        state: DeployRunState,
        inputs: Record<string, string>,
        ports: unknown,
        opts: unknown,
      ): Promise<DeployRollbackResult> {
        return Promise.resolve(Reflect.apply(rollback, raw, [pack, state, inputs, ports, opts]));
      },
    };
  }

  function backupOf(): (() => Promise<unknown>) | null {
    const raw = rawGlobal("backupSvc");
    const names = ["exportAll", "exportBackup", "backupNow", "createBackup"];
    for (let i = 0; i < names.length; i++) {
      const fn = methodOf(raw, names[i]);
      if (fn) {
        return function (): Promise<unknown> {
          return Promise.resolve(Reflect.apply(fn, raw, []));
        };
      }
    }
    return null;
  }

  function syncOf(): DeploySync | null {
    const raw = rawGlobal("syncSvc");
    if (!raw || typeof raw !== "object") return null;
    const getStatus = methodOf(raw, "getStatus");
    const pushNow = methodOf(raw, "pushNow");
    const pullOnStartup = methodOf(raw, "pullOnStartup");
    return {
      getStatus: getStatus
        ? function () {
            return syncStatusOf(Reflect.apply(getStatus, raw, []));
          }
        : undefined,
      pushNow: pushNow
        ? function () {
            return Promise.resolve(Reflect.apply(pushNow, raw, []));
          }
        : undefined,
      pullOnStartup: pullOnStartup
        ? function () {
            return Promise.resolve(Reflect.apply(pullOnStartup, raw, []));
          }
        : undefined,
    };
  }

  function slotOf(): DeploySlot | null {
    const raw = rawGlobal("slotRegistry");
    const pick = methodOf(raw, "pick");
    const claim = methodOf(raw, "claim");
    if (!pick || !claim) return null;
    return {
      pick: function (slotId: string) {
        return Reflect.apply(pick, raw, [slotId]);
      },
      claim: function (value: { cardId: string; slotId: string }) {
        return Reflect.apply(claim, raw, [value]);
      },
    };
  }

  function manifestOf(): unknown {
    const raw = rawGlobal("runtimeManifest");
    const fn = methodOf(raw, "manifest");
    if (!fn) return null;
    try {
      return Reflect.apply(fn, raw, []);
    } catch (e) {
      return null;
    }
  }

  function transportOf(): DeployTransport | null {
    const raw = rawGlobal("runtimeManifest");
    const get = methodOf(raw, "get");
    if (!get) return null;
    const transport = Reflect.apply(get, raw, ["transport"]);
    const send = methodOf(transport, "send");
    if (!send) return null;
    return {
      send: function (request: DeployHttpRequest): Promise<DeployHttpReply> {
        return Promise.resolve(Reflect.apply(send, transport, [request])).then(replyOf);
      },
    };
  }

  function hostKeyOf(): string {
    const raw = rawGlobal("runtimeManifest");
    const fn = methodOf(raw, "hostKey");
    if (!fn) return "";
    try {
      const value = Reflect.apply(fn, raw, []);
      return value ? String(value) : "";
    } catch (e) {
      return "";
    }
  }

  function planOf(current: string, previous: string, hasBackup: boolean): DeployFirstConnectPlan | null {
    const fn = rawGlobal("planFirstConnect");
    if (typeof fn !== "function") return null;
    try {
      return Reflect.apply(fn, undefined, [current, previous, hasBackup]);
    } catch (e) {
      return null;
    }
  }

  return {
    t: tImpl,
    tCopy: tCopyImpl,
    copyReady: function (fn: () => void): void {
      try {
        const api = i18nOf();
        const whenReady = methodOf(api, "whenReady");
        if (whenReady) {
          Reflect.apply(whenReady, api, [fn]);
          return;
        }
      } catch (e) {
        /* paint with whatever the engine has */
      }
      fn();
    },
    lang: function (): string | null {
      const api = i18nOf();
      if (!api || typeof api !== "object") return null;
      try {
        const lang = Reflect.get(api, "lang");
        return typeof lang === "string" ? lang : null;
      } catch (e) {
        return null;
      }
    },
    toast: function (message: string, type?: string): void {
      try {
        const raw = rawGlobal("feedbackSvc");
        const fn = methodOf(raw, "toast");
        if (fn) Reflect.apply(fn, raw, [message, { type: type || "info", ms: 3200 }]);
      } catch (e) {
        /* a failed toast is not a failed deploy */
      }
    },
    confirm: function (opts: DeployDialogOptions): Promise<boolean> {
      try {
        const raw = rawGlobal("feedbackSvc");
        const fn = methodOf(raw, "confirm");
        if (fn) return Promise.resolve(Reflect.apply(fn, raw, [opts]));
      } catch (e) {
        /* fall through to the native dialog */
      }
      const page = pageOf();
      const message = opts && opts.message ? String(opts.message) : tImpl("common.confirm");
      return Promise.resolve(page ? page.confirm(message) : false);
    },
    alert: function (message: string): Promise<void> {
      try {
        const raw = rawGlobal("feedbackSvc");
        const fn = methodOf(raw, "alert");
        if (fn) return Promise.resolve(Reflect.apply(fn, raw, [message])).then(function () {});
      } catch (e) {
        /* fall through */
      }
      const page = pageOf();
      if (page) page.alert(String(message));
      return Promise.resolve();
    },
    manifest: manifestOf,
    manifestOnChange: function (fn: () => void): (() => void) | null {
      const raw = rawGlobal("runtimeManifest");
      const sub = methodOf(raw, "onChange");
      if (!sub) return null;
      try {
        const result = Reflect.apply(sub, raw, [fn]);
        if (typeof result === "function") {
          return function () {
            try {
              Reflect.apply(result, undefined, []);
            } catch (e) {
              /* one-shot: an already-consumed subscription is fine */
            }
          };
        }
        return function () {};
      } catch (e) {
        return null;
      }
    },
    hostKey: hostKeyOf,
    transport: transportOf,
    backup: backupOf,
    // 2026-12-16 boot 分层：backupSvc 是延迟模块。首连通知在 boot 时就渲染，但备份只在用户
    // 做出选择后才跑；apply 先按组加载再读 backupOf()，否则会把「还没加载」误判成「没有备份」。
    ensureGroup: function (group: string): Promise<unknown> {
      const raw = rawGlobal("deferredBoot");
      const load = methodOf(raw, "load");
      if (!load) return Promise.resolve();
      return Promise.resolve(Reflect.apply(load, raw, [group]));
    },
    sync: syncOf,
    deployer: deployerOf,
    slot: slotOf,
    planFirstConnect: planOf,
    invoke: function (): ((command: string, args?: Record<string, unknown>) => Promise<unknown>) | null {
      const raw = rawGlobal("tauriSvc");
      const invoke = methodOf(raw, "invoke");
      const available = methodOf(raw, "available");
      if (!raw || !invoke || !available) return null;
      let ok = false;
      try {
        ok = !!Reflect.apply(available, raw, []);
      } catch (e) {
        ok = false;
      }
      if (!ok) return null;
      return function (command: string, args?: Record<string, unknown>): Promise<unknown> {
        return Promise.resolve(Reflect.apply(invoke, raw, [command, args]));
      };
    },
    storage: {
      get: function (key: string): string | null {
        try {
          return localStorage.getItem(key);
        } catch (e) {
          return null;
        }
      },
      set: function (key: string, value: string): boolean {
        try {
          localStorage.setItem(key, value);
          return true;
        } catch (e) {
          return false;
        }
      },
      setStrict: function (key: string, value: string): void {
        localStorage.setItem(key, value);
      },
      remove: function (key: string): void {
        try {
          localStorage.removeItem(key);
        } catch (e) {
          /* nothing to remove */
        }
      },
    },
  };
}

