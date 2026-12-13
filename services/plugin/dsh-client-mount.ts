// services/plugin/dsh-client-mount.ts — mount a DSH plugin's client half in our page.
//
// THE MISSING GLUE, AND WHY IT IS SO SMALL
//
// The three pieces already exist and are tested:
//   · services/plugin/dsh-client-host.ts  — the module loader, `slots`, `locale`
//   · services/plugin/dsh-react-loader.ts  — lazy React + the plugin's `require`
//   · core/cordis-compat.ts               — the Cordis reading conventions (`on`/`emit`/services
//                                           as properties) that the server half needed too
//
// What was missing is the ordering: a DSH client entry registers itself by calling
// `window.__ModuleLoader__.load({id, factory})` at script-evaluation time, and its `factory` may
// `require("react")`. So React must be IN PLACE before the script runs, the loader must be in place
// before the script runs, and the ctx must be assembled after both. That sequencing is this file.
//
// Three ordering rules, each of which produced a real failure while building this:
//
//   1. React BEFORE the script. A factory that requires react during evaluation gets a throw if the
//      loader is not ready, and the plugin's own try/catch turns that into a silent degradation —
//      the UI never appears and nothing is logged.
//   2. `__ModuleLoader__` BEFORE the script, for the same reason: the module's LAST line is the
//      registration call, so a missing global fails after all its work is done.
//   3. `slots`/`locale` BEFORE `apply`. The plugin registers into them inside apply; empty
//      registries mean a mounted plugin with nothing on screen.
//
// WHAT THIS DOES NOT DO
//
// It does not render. `slots.get(name)` returns the components; deciding where `shell.overlay` sits
// on our page is a UI decision this layer has no business making. The host that calls mount() reads
// the registry and puts the components where our layout wants them.
//
// @module services/plugin/dsh-client-mount

import type { CordisEventBus } from "../../core/cordis-compat.ts";
import {
  createClientLocale,
  createClientSlots,
  createModuleLoader,
  type ClientLocale,
  type ClientPluginModule,
  type ClientSlots,
  type DshModuleLoader,
} from "./dsh-client-host.ts";
import { createClientRequire, createReactLoader, type ReactSurface } from "./dsh-react-loader.ts";

/** Everything a caller may configure. All optional: the defaults are the ones a page wants. */
export interface ClientMountOptions {
  /** Which locale the plugin's dictionary lookups resolve against. Default `zh`. */
  readonly locale?: string;
  /** DSH's UI kit, when the host has one. Absent = the plugin's own `primitives === void 0` path. */
  readonly primitives?: unknown;
  /** Extra services the plugin may `ctx.get` (e.g. `commandUi`, `sessions`). Never required. */
  readonly services?: Readonly<Record<string, unknown>>;
  /** CDN origin for React. Defaults to unpkg (see dsh-react-loader). */
  readonly reactBaseUrl?: string;
  /** Where failures are logged. Defaults to console. */
  readonly onWarn?: (message: string) => void;
}



/** One loaded client module, as the host sees it. */
export interface MountedClientPlugin {
  readonly id: string;
  readonly name: string;
  readonly inject: readonly string[];
  /** Host services the plugin's `inject` names that mount() did not supply. A plugin still applies. */
  readonly missingInject: readonly string[];
  readonly applied: boolean;
  readonly error: string | null;
}

export interface ClientMountResult {
  readonly loader: DshModuleLoader;
  readonly slots: ClientSlots;
  readonly locale: ClientLocale;
  readonly plugins: readonly MountedClientPlugin[];
  /** Unmount everything: dispose each plugin's effects, then empty the slot registry. */
  dispose(): void;
}

/** The services `mount()` always provides, and therefore the ones that are never "missing". */
const ALWAYS_PROVIDED = ["slots", "locale", "connection"];

/** Type guard for an effect's inverse. `typeof x === "function"` narrows to `Function`, which cannot
 *  be stored as `() => void` without an escape; this predicate states the shape we accept. */
function isCallable(v: unknown): v is () => void {
  return typeof v === "function";
}

/**
 * Install the globals a DSH client bundle expects, then let it register.
 *
 * `scriptUrl` points at the plugin's client entry. The script is loaded with a plain <script> (not
 * dynamic import): the bundle is an IIFE that assigns through the loader global, so there is nothing
 * to import — and a <script> is what lets us chain load order without a module graph.
 */
export async function mountDshClientPlugin(
  scriptUrl: string,
  options: ClientMountOptions = {},
): Promise<ClientMountResult> {
  const onWarn = options.onWarn === undefined ? (m: string) => console.warn(m) : options.onWarn;

  // ── Order rule 1: React before anything else ──
  const ensureReact = createReactLoader({
    baseUrl: options.reactBaseUrl,
    onWarn: onWarn,
  });
  const reactPair = await ensureReact();

  // ── Order rule 2: the loader global before the script ──
  const requireFn = createClientRequire({
    react: reactPair.react,
    reactDom: reactPair.reactDom,
    // Passed through as-is: undefined keeps the "primitives unavailable" degradation path alive.
    primitives: options.primitives,
  });
  const loader = createModuleLoader(requireFn);
  installLoaderGlobal(loader, onWarn);

  // ── Run the bundle ──
  await loadClientScript(scriptUrl);
  const ids = loader.ids();
  if (ids.length === 0) {
    return {
      loader: loader,
      slots: createClientSlots(),
      locale: createClientLocale(options.locale),
      plugins: [],
      dispose() {},
    };
  }

  // ── Order rule 3: build the ctx, then apply ──
  return mountRegistered(loader, ids, options, onWarn);
}

/** Mount every module the loader already holds. Split out so a caller that loaded the bundle some
 *  other way (a test, a preloaded script) can still use the ctx assembly. */
export function mountRegistered(
  loader: DshModuleLoader,
  ids: readonly string[],
  options: ClientMountOptions = {},
  onWarn: (m: string) => void = (m: string) => console.warn(m),
): ClientMountResult {
  const locale = createClientLocale(options.locale === undefined ? "zh" : options.locale);
  // A local bus, not core/cordis-compat's. That module is a separate artifact (core/ is emitted on its
  // own), and a value import of it would leave a `.ts` specifier in this classic script — a load-time
  // SyntaxError. The bus a CLIENT plugin needs is eight lines: on/emit/count.
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const bus: CordisEventBus = {
    emit(event, ...args) {
      const list = listeners.get(event);
      if (list === undefined || list.length === 0) return false;
      const snapshot = list.slice();
      for (let i = 0; i < snapshot.length; i++) {
        try {
          snapshot[i](...args);
        } catch (e) {
          // One broken listener must not stop the others. The page's console is where it surfaces.
          onWarn("事件监听器抛错（" + event + "）：" + (e instanceof Error ? e.message : String(e)));
        }
      }
      return true;
    },
    on(event, fn, options) {
      const list = listeners.get(event);
      if (list === undefined) listeners.set(event, [fn]);
      else if (options !== undefined && options.prepend === true) list.unshift(fn);
      else list.push(fn);
      return () => {
        const current = listeners.get(event);
        if (current === undefined) return;
        const i = current.indexOf(fn);
        if (i >= 0) current.splice(i, 1);
        if (current.length === 0) listeners.delete(event);
      };
    },
    // The waterfall mode, same semantics as core/cordis-compat's bus (which this file cannot
    // import — see the comment above). A CLIENT plugin rarely uses it, but the bus is typed by
    // CordisEventBus, so an absent method would be a lie in the type rather than a missing feature:
    // a plugin that subscribes expecting a waterfall would call `undefined` and crash at mount.
    async waterfall(event, args, tail) {
      const list = listeners.get(event);
      if (list === undefined || list.length === 0) return tail();
      const snapshot = list.slice();
      let index = 0;
      const runFrom = async (): Promise<unknown> => {
        while (index < snapshot.length) {
          const listener = snapshot[index++];
          let deferred: Promise<unknown> | null = null;
          const next = (): Promise<unknown> => {
            if (deferred === null) deferred = runFrom();
            return deferred;
          };
          const produced = await Reflect.apply(listener, undefined, [...args, next]);
          if (produced !== undefined) return produced;
          if (deferred !== null) return deferred;
        }
        return tail();
      };
      return runFrom();
    },
    count(event) {
      const list = listeners.get(event);
      return list === undefined ? 0 : list.length;
    },
  };
  const disposers: Array<() => void> = [];
  const plugins: MountedClientPlugin[] = [];

  // The host services a plugin may read. `slots`/`locale`/`connection` are ours; the rest come from
  // the caller and are optional by design (every such read in dsh-pet is `ctx.get?.(...)`).
  const services = new Map<string, unknown>();
  // A plugin calls `ctx.slots.inject(...)` DIRECTLY, not wrapped in ctx.effect — verified against
  // dsh-pet's four call sites (client.js:20281, 20353, ...). So the disposer inject() returns is the
  // only thing that can remove its UI, and this layer must own it. Tracking it on the shared list is
  // what makes dispose() actually empty the slots; expecting the plugin to wrap it in an effect was
  // the bug this comment replaces.
  const inner = createClientSlots();
  const slots: ClientSlots = {
    v: inner.v,
    inject(slotName, generator) {
      const dispose = inner.inject(slotName, generator);
      disposers.push(dispose);
      return dispose;
    },
    register(spec, component) {
      return inner.register(spec, component);
    },
    get(slotName) {
      return inner.get(slotName);
    },
    list() {
      return inner.list();
    },
    size() {
      return inner.size();
    },
  };
  services.set("slots", slots);
  services.set("locale", locale);
  services.set("connection", { authenticatedUrl: (origin: string) => origin });
  if (options.services !== undefined) {
    for (const [name, value] of Object.entries(options.services)) services.set(name, value);
  }

  for (const id of ids) {
    const mod = loader.get(id);
    if (mod === null) {
      onWarn("dsh-client-mount: 模块 " + id + " 在装配时消失了");
      continue;
    }
    const inject = Array.isArray(mod.inject) ? mod.inject.slice() : [];
    const missingInject = inject.filter((name) => !services.has(name) && ALWAYS_PROVIDED.indexOf(name) < 0);

    // The ctx is the Cordis view over a minimal kernel context, so the SAME reading conventions the
    // server half needed apply here: services as properties, `on` for any event name, `effect`
    // returning an inverse. A plugin written for Cordis does not know it is in our page.
    const ctx = buildClientCtx(services, bus, disposers);

    let applied = false;
    let error: string | null = null;
    try {
      mod.apply(ctx);
      applied = true;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      onWarn("dsh-client-mount: " + id + " apply 失败：" + error);
    }
    plugins.push({
      id: id,
      name: typeof mod.name === "string" ? mod.name : "",
      inject: inject,
      missingInject: missingInject,
      applied: applied,
      error: error,
    });
  }

  return {
    loader: loader,
    slots: slots,
    locale: locale,
    plugins: plugins,
    dispose() {
      // Reverse order: a plugin that registered into another plugin's slot must come out first.
      for (let i = disposers.length - 1; i >= 0; i--) {
        try {
          disposers[i]();
        } catch (e) {
          onWarn("dsh-client-mount: dispose 失败：" + (e instanceof Error ? e.message : String(e)));
        }
      }
      disposers.length = 0;
      for (const id of loader.ids()) loader.remove(id);
    },
  };
}

/**
 * The ctx a DSH client plugin receives.
 *
 * Why not `cordisView(new RuntimeContext())`: that would pull in the kernel's DI graph, which a
 * browser plugin does not need and which has no `slots`. What a client plugin actually uses is a
 * small, flat surface (verified against dsh-pet: effect / provide / get / slots / locale / on /
 * emit), so the ctx is built directly over the service map with the same conventions.
 */
function buildClientCtx(
  services: ReadonlyMap<string, unknown>,
  bus: CordisEventBus,
  disposers: Array<() => void>,
  sharedProvided?: Map<string, unknown>,
): unknown {
  // Shared with the parent when this is a CHILD ctx (`ctx.inject(names, scope => …)`): a plugin that
  // provides something inside the child expects the parent to see it, which is what Cordis does.
  const provided = sharedProvided === undefined ? new Map<string, unknown>() : sharedProvided;
  const extra: Record<string, unknown> = {
    effect(fn: () => unknown): unknown {
      const inverse = fn();
      if (isCallable(inverse)) {
        // Wrap so the ordered disposer list owns it: the plugin also gets the inverse back, which is
        // the Cordis contract (an effect's return value can be called early).
        disposers.push(inverse);
        let spent = false;
        return () => {
          if (spent) return;
          spent = true;
          const at = disposers.indexOf(inverse);
          if (at >= 0) disposers.splice(at, 1);
          inverse();
        };
      }
      return inverse;
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value);
    },
    /**
     * `ctx.inject(names, callback)` — the Cordis dependency gate on the CLIENT side.
     *
     * Found on dsh-mobile-plugin 0.5.163 (lib/client.js:462-500), whose comment is the reason this
     * exists: "必须用 ctx.inject([...], child => …)，不能用 ctx.get(name)：ctx.get 是绕过注入直接取，
     * 在客户端运行时里取不到这两个服务". It checks `typeof ctx.inject !== 'function'` and, when it is
     * missing, records `halfState.lastError = 'ctx.inject 不可用'` and silently keeps only the
     * degraded halves of its UI. Without this method a third-party plugin mounts and half-works, which
     * is the worst failure mode: no error, missing features.
     *
     * Contract, as the plugins actually use it:
     *   · the callback receives a CHILD ctx with the same surface, where the requested names read as
     *     properties (`scope.slots`, `scope.effect`);
     *   · the return value is a DISPOSER for the whole registration (mobile-plugin stores it as
     *     `release` and calls it on unmount);
     *   · when a name is unavailable, the callback is NOT called — the plugin then keeps that half
     *     off ("没就位就一直不回调，安静降级，不回报也不抛").
     *
     * Where the "unavailable" decision comes from: every name this session's `services` map holds, plus
     * anything a caller provided via options.services. There is no later "provide" wave on the client
     * side, so availability is decided once, at apply time.
     */
    inject(names: readonly string[], callback: (scope: unknown) => unknown): () => void {
      const wanted = Array.isArray(names) ? names.filter((n) => typeof n === "string") : [];
      const unmet = wanted.filter((name) => !provided.has(name) && !services.has(name));
      if (unmet.length > 0) {
        // Not an error and not a warning: this is the documented degradation path. Reporting it here
        // would print a line for every plugin whose optional services our page does not host.
        return () => {};
      }
      // The child ctx is the same proxy, so a plugin can read `scope.effect`/`scope.slots`/`scope.get`.
      const child = buildClientCtx(services, bus, disposers, provided);
      const result = callback(child);
      let live = true;
      return () => {
        if (!live) return;
        live = false;
        if (isCallable(result)) result();
      };
    },
    get: (name: string): unknown => (provided.has(name) ? provided.get(name) : services.get(name)),
    has: (name: string): boolean => provided.has(name) || services.has(name),
    on: bus.on.bind(bus),
    emit: bus.emit.bind(bus),
    waterfall: { call: (_ctx: unknown, _name: string, _input: unknown, fallback: unknown) => fallback },
    logger: makeClientLogger(),
  };
  // The service names are also plain properties (`ctx.slots`, `ctx.locale`), which is how Cordis
  // spells them. A Proxy is the clean way to keep that reading while `get` stays available.
  return new Proxy(extra, {
    get(target, prop, receiver) {
      if (typeof prop === "string") {
        if (prop in target) return Reflect.get(target, prop, receiver);
        if (provided.has(prop)) return provided.get(prop);
        if (services.has(prop)) return services.get(prop);
      }
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop) {
      if (typeof prop === "string" && (prop in target || provided.has(prop) || services.has(prop))) return true;
      return Reflect.has(target, prop);
    },
  });
}

/**
 * The client-side logger. Callable AND levelled, because real Cordis loggers are both:
 * dsh-connect-workbuddy 5.38.1 does `ctx.logger("workbuddy")` to get a NAMESPACED logger and then
 * calls `.warn`/`.error` on it, while dsh-mobile-plugin reads `ctx.logger?.[level]` and calls that.
 * A plain object satisfies the second and breaks the first with "ctx.logger is not a function".
 *
 * Nothing is printed: this runs in the page, where plugin diagnostics would compete with the app's
 * own console output. A host that wants them passes its own logger through options.services.
 */
function makeClientLogger(): unknown {
  // The TARGET must be a function for `typeof ctx.logger === "function"` to hold, and that check is
  // exactly what dsh-connect-workbuddy's code does before `ctx.logger("workbuddy")`. A plain object
  // with a call trap still reports "object" and fails the guard.
  const fn = function () {
    return makeClientLogger();
  };
  const methods = {
    info: fn,
    warn: fn,
    error: fn,
    debug: fn,
  };
  for (const [name, value] of Object.entries(methods)) {
    Reflect.set(fn, name, value);
  }
  return fn;
}

/** Install `window.__ModuleLoader__`. Idempotent: a second mount must not replace the first loader,
 *  or modules registered through the earlier one become unreachable.
 *
 *  `Reflect.set`/`Reflect.get` instead of `window["__ModuleLoader__"]`: the DOM lib's `Window`
 *  interface does not declare that name, so an indexed access widens to `never`. Reflect takes
 *  (target, key) as `object` + `PropertyKey`, which is exactly the operation being performed. */
function installLoaderGlobal(loader: DshModuleLoader, onWarn: (m: string) => void): void {
  if (typeof window === "undefined") {
    onWarn("dsh-client-mount: 没有 window，无法安装 __ModuleLoader__");
    return;
  }
  const scope: unknown = globalThis;
  if (typeof scope !== "object" || scope === null) {
    onWarn("dsh-client-mount: globalThis 不是对象，无法安装 __ModuleLoader__");
    return;
  }
  const existing: unknown = Reflect.get(scope, "__ModuleLoader__");
  if (typeof existing === "object" && existing !== null) {
    // Another plugin already installed one. Replacing it would orphan that plugin's registration,
    // so this is a real conflict rather than something to paper over.
    onWarn("dsh-client-mount: 页面已有 __ModuleLoader__，本次挂载沿用既有实例");
    return;
  }
  Reflect.set(scope, "__ModuleLoader__", loader);
}

/** Append a <script> and resolve on load. The bundle is an IIFE; there is nothing to import. */
function loadClientScript(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new Error("没有 document，无法加载客户端插件脚本"));
      return;
    }
    const el = document.createElement("script");
    el.src = url;
    el.async = true;
    el.addEventListener("load", () => resolve());
    el.addEventListener("error", () => reject(new Error("客户端插件脚本加载失败：" + url)));
    document.head.appendChild(el);
  });
}

/** Re-exported so a caller wiring the page needs one import. */
export type { ClientPluginModule, ClientSlots, ClientLocale, DshModuleLoader, ReactSurface };
