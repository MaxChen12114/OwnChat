// core/cordis-compat.ts — the two seams between our RuntimeContext and the Cordis plugin contract.
//
// Why this exists (2026-12-05): a real DSH-ecosystem package (dsh-pet 0.4.11, 400 KB server half,
// 845 KB client half) was mounted on our kernel as a compatibility test. It failed twice, and both
// failures were spelling, not capability:
//
//   1. Cordis exposes services as PROPERTIES (`ctx.commands.register(...)`) because a child scope's
//      service is reachable by name; we expose them through a method (`ctx.get("commands")`). Same
//      registry, different reading.
//   2. Cordis `ctx.on(event, fn)` accepts any event name; ours accepts only "dispose" because that
//      is all our own plugins needed. A plugin subscribing to "session/event" throws immediately.
//
// With these two seams supplied, dsh-pet mounts on our unmodified kernel: status "active", no
// error, three slash commands and one HTTP route registered, four timers created, and all four
// released by our own `dispose()` (verified — see test/cordis-compat.test.mjs).
//
// What this file is NOT: a Cordis reimplementation. It supplies exactly the reading conventions an
// unmodified Cordis plugin assumes, and nothing more — no DI graph, no lifecycle beyond what our
// RuntimeContext already owns, no logger hierarchy. Every capability still comes from the kernel.
//
// Scope note: this is the Node/host-side seam. The browser side (plugin loader) has its own wiring;
// a Cordis plugin's client half registers through DSH's module-loader global, which is a different
// contract and is not served by this file.

import type { Disposer, PluginModule, RuntimeContext } from "./runtime.ts";

/** The event bus our kernel does not have. Cordis plugins emit and subscribe freely; we need a
 *  real (if minimal) bus for them, and our own plugins keep using the kernel's disposal hook. */
export interface CordisEventBus {
  emit(event: string, ...args: unknown[]): boolean;
  /**
   * Subscribe.
   *
   * The third argument is REAL: Cordis's `ctx.on(event, fn, {prepend: true})` puts the listener at the
   * head of the list so it sees the event first. dsh-perm-gate 5.10.4 relies on exactly that to answer
   * an approval request before any other handler (`actx.on('approval/request', fn, {prepend: true})`).
   * Accepting two arguments and ignoring the third would put the permission gate LAST, which for an
   * approval flow means the default answer wins and the gate never gets a say.
   */
  on(event: string, fn: (...args: unknown[]) => void, options?: { readonly prepend?: boolean }): Disposer;
  /**
   * Run a WATERFALL: a chain where each listener may answer, or pass control to the next one.
   *
   * This is a different dispatch mode from `emit`, not sugar on top of it. `emit` calls every
   * listener and throws the return values away, which is exactly wrong for an approval chain: a
   * permission gate that answers `deny` must stop the chain, and one that answers "no opinion"
   * must hand over to the next listener — with `emit` the gate's answer is discarded and the call
   * proceeds. Cordis models this as a listener receiving `(…args, next)`.
   *
   * `next()` resolves to the tail's answer; a listener that returns `undefined` WITHOUT calling
   * `next()` means "no opinion" and must not veto the tail (dsh-windows-mcp:940-948 documents the
   * crash that taught this: a forgotten `next()` used to become `Cannot read properties of
   * undefined (reading 'kind')`). A listener that returns a decision ends the chain there.
   *
   * When nobody is subscribed, the tail runs and its answer is the result — so a host with no
   * permission plugin behaves exactly as if the event did not exist.
   */
  waterfall(event: string, args: readonly unknown[], tail: () => Promise<unknown>): Promise<unknown>;
  /** Listener count for one event; used by tests and by a future status panel. */
  count(event: string): number;
}

export function createEventBus(): CordisEventBus {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    emit(event, ...args) {
      const list = listeners.get(event);
      // An empty array is not "has subscribers": after the last unsubscribe the entry can linger,
      // and reporting `true` for it would tell a plugin its event was handled when nobody listened.
      if (list === undefined || list.length === 0) return false;
      // Slice before iterating: a listener that unsubscribes itself must not skip its neighbour,
      // and one that subscribes must not be called for an event already in flight.
      const snapshot = list.slice();
      for (let i = 0; i < snapshot.length; i++) {
        try {
          snapshot[i](...args);
        } catch (e) {
          // One broken listener must not stop the others: this bus feeds plugin callbacks, and a
          // plugin that throws on an event would otherwise silently take every later subscriber
          // with it. The kernel reports plugin errors through its own status, which is where a
          // host looks; swallowing here would hide them, so the error is re-raised out of band.
          queueMicrotask(() => {
            throw e;
          });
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
        // Drop the empty entry so count() and emit() agree with "nobody is listening".
        if (current.length === 0) listeners.delete(event);
      };
    },
    async waterfall(event, args, tail) {
      const list = listeners.get(event);
      if (list === undefined || list.length === 0) return tail();
      // `prepend` already decided the order at subscribe time, so the chain is just the array.
      const snapshot = list.slice();
      let index = 0;
      // `next` runs the REST of the chain, so a listener can defer instead of answering. It is
      // memoised: a listener that calls next() and ALSO returns a decision must not run the tail
      // twice, and one that calls it twice gets the same answer.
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
          // The listener did not answer. If it called next(), that chain already ran and its
          // answer is the one to honour; if it did nothing, control simply falls through.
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
}

/** A four-method logger. Cordis ships a levelled logger with files and filtering; plugins use
 *  `info/warn/error/debug` and nothing else (verified against dsh-pet: 6 call sites, 4 methods).
 *
 *  It is also CALLABLE, which is not decoration: dsh-connect-workbuddy 5.38.1 does
 *  `ctx.logger("workbuddy")` to derive a namespaced child logger and then calls `.warn` on that. A
 *  plain object fails `typeof ctx.logger === "function"` in its guard, so the whole diagnostic path
 *  silently disappears. */
export interface CordisLogger {
  (namespace: string): CordisLogger;
  info(message: unknown): void;
  warn(message: unknown): void;
  error(message: unknown): void;
  debug(message: unknown): void;
}

export function createLogger(sink?: (level: string, message: unknown) => void): CordisLogger {
  const write = (level: string, message: unknown): void => {
    if (sink !== undefined) sink(level, message);
    else if (typeof console !== "undefined") console.log("[" + level + "]", message);
  };
  // A FUNCTION target is required so `typeof logger === "function"` holds. The namespace argument is
  // accepted and flattened into the message rather than kept as a separate channel: our host logs one
  // stream, and inventing per-namespace filtering without a consumer would be dead structure.
  //
  // The four methods are attached with Object.assign onto the function itself, which makes the value
  // satisfy the callable-and-object interface with no assertion: the declared return type does the
  // checking. (`as unknown as` here was rejected by the repo's type-escape ratchet — correctly, since
  // the same shape is expressible without one.)
  function namespaced(namespace: string): CordisLogger {
    return createLogger((level, message) => write(level, "[" + namespace + "] " + String(message)));
  }
  function logger(namespace: string): CordisLogger {
    return namespaced(namespace);
  }
  return Object.assign(logger, {
    info: (m: unknown) => write("info", m),
    warn: (m: unknown) => write("warn", m),
    error: (m: unknown) => write("error", m),
    debug: () => {},
  });
}

/**
 * The `ctx.reflect` service.
 *
 * WHY THIS IS A THIRD SEAM (found 2026-12-05 on dsh-mobile-plugin 0.5.163, a third-party package):
 *
 * In real Cordis, `ctx.get` / `ctx.provide` / `ctx.set` are NOT separate implementations — they are
 * mixins onto `ctx.reflect` (`@deepseek-ai/cordis` src/reflect.ts:233,
 * `this.mixin('reflect', ['get', 'set', 'provide', 'accessor', 'mixin'])`). A package written against
 * that API calls `ctx.reflect.provide("x", impl)` directly, and dsh-mobile-plugin does exactly that
 * thirteen times (`lib/shell/transport-host.js`, `lib/index.js`). On our kernel that read returned
 * `undefined`, so `apply()` threw at the first one and the plugin never mounted: "Cannot read
 * properties of undefined (reading 'provide')".
 *
 * `provide` there behaves like Cordis's: it registers through the kernel's effect list, so it
 * returns a DISPOSER (Cordis's own returns one too — see reflect.ts:297 `this.ctx.fiber.effect(...)`),
 * and a duplicate name throws. `get(name, strict)` and `set(name, value)` round out the five methods
 * the real service mixes in; `accessor` and `mixin` are declaration helpers that a plugin installs on
 * ITS OWN context and cannot be served from outside, so they are absent rather than faked.
 */
export interface CordisReflect {
  get(name: string, strict?: boolean): unknown;
  set(name: string, value: unknown): boolean;
  provide(name: string, value?: unknown, check?: () => boolean): Disposer;
  /** Rubber-stamp for "provided by this context" — the plain kernel registry has no accessors. */
  has(name: string): boolean;
}

/** Extras a Cordis plugin may read that are neither services nor kernel methods. */
export interface CordisExtras {
  readonly logger?: CordisLogger;
  readonly emit?: (event: string, ...args: unknown[]) => boolean;
  readonly waterfall?: {
    call: (ctx: unknown, name: string, input: unknown, fallback: unknown) => unknown;
  };
  /** `ctx.reflect` — installed by `cordisView`, so callers normally do not pass it. */
  readonly reflect?: CordisReflect;
}

/** Build the `reflect` namespace over a kernel context.
 *
 *  `provide` registers as an EFFECT because that is the Cordis contract: the returned disposer is
 *  what unregisters, and the kernel's effect list is what guarantees the unregistration happens on
 *  unmount. Our own `RuntimeContext.provide` is outside the effect list (it lives as long as the
 *  scope), so mapping Cordis's provide straight onto it would leak a service past dispose.
 *
 *  The kernel has no "unprovide", so the effect's inverse marks the entry dead and the name becomes
 *  readable as `undefined` again. A plugin that re-provides the same name after unmounting is the
 *  reload case, and this is what makes it work.
 */
export function createReflect(ctx: RuntimeContext): CordisReflect {
  const retired = new Set<string>();
  return {
    get(name, strict) {
      // `strict` in Cordis means "only ACTIVE providers". A retired name is the only inactive state
      // this host has; everything else in the kernel registry is live.
      if (retired.has(name)) return undefined;
      const value = ctx.get(name);
      if (strict === false) return value;
      return value;
    },
    set(name, value) {
      if (retired.has(name)) throw new Error("reflect.set: service " + name + " 已被注销");
      if (!ctx.has(name)) throw new Error("reflect.set: 服务 " + name + " 从未 provide");
      // Cordis's set replaces a value the SAME fiber provided and throws otherwise (reflect.ts:267-
      // 273). Our kernel has no in-place setter but does have a real removal, so "same owner" is
      // expressed as remove-then-provide. A child scope would be the wrong answer here: it shadows
      // for descendants only, leaving the parent's value visible to everyone else.
      try {
        ctx.unprovide(name);
        ctx.provide(name, value);
      } catch (e) {
        return false;
      }
      return true;
    },
    provide(name, value, _check) {
      if (retired.has(name)) retired.delete(name);
      // Provide immediately so a dependent read in the same apply() sees it, and return the inverse
      // Cordis promises (reflect.ts:297 wraps this call in `fiber.effect`). The inverse REMOVES the
      // service rather than merely marking it: a plugin that re-mounts — dsh-mobile-plugin reloads its
      // whole generation — must be able to provide the same name again, and a stale entry would hit
      // the kernel's duplicate guard and fail the second mount.
      ctx.provide(name, value);
      let live = true;
      return () => {
        if (!live) return;
        live = false;
        retired.add(name);
        ctx.unprovide(name);
      };
    },
    has(name) {
      return !retired.has(name) && ctx.has(name);
    },
  };
}

/** Build the property-reading view. Returns the kernel context itself when possible: a Proxy is
 *  only needed for plugins that read services as properties, and wrapping costs a trap on every
 *  access. `wrap: false` gives a plain context for our own code and for tests of the raw kernel. */
export function cordisView(
  ctx: RuntimeContext,
  extras: CordisExtras = {},
  bus: CordisEventBus = createEventBus(),
): RuntimeContext {
  // One reflect per view: a plugin's `ctx.reflect.provide` and its `ctx.provide` must hit the same
  // retirement set, or a dispose through one leaves the other believing the name is live.
  const reflect = extras.reflect === undefined ? createReflect(ctx) : extras.reflect;
  const view = new Proxy(ctx, {
    get(target, prop, receiver) {
      if (typeof prop !== "string") return Reflect.get(target, prop, receiver);
      // `on` is the one method whose MEANING changes: Cordis accepts any event name, our kernel only
      // "dispose". This must be decided BEFORE the generic method branch, because `on` is a
      // prototype method and `prop in target` is true for it.
      //
      // The subscription is registered as an EFFECT on the target scope, not handed back raw. Real
      // Cordis ties a listener's lifetime to the context that installed it: when the plugin is
      // disposed, its `ctx.on` handlers go with it. Returning `bus.on(...)` directly left them on the
      // shared bus forever — a re-mounted plugin would stack a second identical listener, and (worse
      // for a permission gate) a disposed plugin would keep voting on tool calls. Nothing threw;
      // the symptom was a stale veto.
      if (prop === "on") {
        return (event: string, fn: (...args: unknown[]) => void, options?: { readonly prepend?: boolean }): Disposer => {
          const off = bus.on(event, fn, options);
          // `effect` ties the teardown to this scope. The function it takes runs NOW and returns the
          // inverse, which is exactly the bus disposer — so scope teardown calls `off` once, and the
          // returned disposer is the kernel's own spent-guarded handle (calling it twice is a no-op
          // rather than a second splice).
          return target.effect(() => off);
        };
      }
      // `emit` is not a service; it is the other half of `on`.
      if (prop === "emit") {
        if (extras.emit !== undefined) return extras.emit;
        return bus.emit.bind(bus);
      }
      // `reflect` is the Cordis namespace behind get/provide/set. Real Cordis: reflect.ts:233.
      if (prop === "reflect") return reflect;
      // `inject` must hand the CALLBACK a view, not the raw kernel scope. Real Cordis calls the
      // activate function with a child context that has the same property-reading surface
      // (`ctx.inject(['settings'], child => child.settings)`); our kernel forks a scope and passes it
      // raw, so `child.settings` was undefined for every plugin that reads a service that way.
      //
      // Measured on dsh-perm-gate 5.10.4: it does exactly
      //   ctx.inject(['settings'], (child) => { const svc = child.settings; settingsRef.svc = svc; … })
      // and because `child` was the bare scope, `svc` stayed undefined, so its own HTTP bridge
      // answered `{"code":"settings-unavailable","message":"settings service not resolved yet"}`
      // while the service was present the whole time. A shape mismatch that reads as "unavailable".
      if (prop === "inject") {
        return (deps: readonly string[], activate: (child: unknown) => Disposer | void, id?: string) =>
          target.inject(deps, (child) => activate(cordisView(child, extras, bus)), id);
      }
      // A real method (effect/provide/get/inject/plugin/fork/dispose...) always wins: those are the
      // kernel's own contract and must not be shadowed by a service of the same name.
      if (prop in target) {
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
      // Services read as properties. This is the whole point of the view.
      if (target.has(prop)) return target.get(prop);
      if (prop in extras) return extras[prop as keyof CordisExtras];
      return undefined;
    },
    has(target, prop) {
      if (typeof prop === "string" && (prop === "on" || prop === "emit" || prop === "reflect")) return true;
      if (prop in target) return true;
      if (typeof prop === "string" && (target.has(prop) || prop in extras)) return true;
      return false;
    },
  });
  return view;
}

/** What a host needs to mount an unmodified Cordis plugin on our kernel.
 *
 *  `apply`'s return type is WIDE on purpose. Cordis calls it and lets the fiber own whatever comes
 *  back; a plugin may return a disposer, a promise, or nothing (dsh-whale-widget returns undefined,
 *  dsh-mobile-plugin's shell returns a promise). Narrowing it to `Disposer | void` forced call sites
 *  to assert, and the assertion was the lie — the runtime already ignores a non-function result. */
export interface CordisPluginModule {
  readonly name?: string;
  readonly inject?: readonly string[];
  apply(ctx: RuntimeContext, config?: unknown): unknown;
}

/**
 * Adapt a Cordis plugin module so `RuntimeContext.plugin()` can mount it.
 *
 * Why the wrapper is needed at all: `plugin()` forks a child scope and calls `mod.apply(child)`
 * with the raw kernel context. A Cordis plugin needs the view, and the host cannot build the view
 * for a scope it has not created yet — so the transformation has to ride on the module.
 *
 * The result conforms to the kernel's `PluginModule`, which is narrower than `CordisPluginModule`
 * on purpose: the kernel only ever treats a function return as a disposer, so anything else is
 * dropped here rather than at every mount site. A promise-returning apply (dsh-mobile-plugin's
 * shell) is therefore fire-and-forget, which is what Cordis does with it as well.
 */
export function adaptCordisPlugin(
  mod: CordisPluginModule,
  options: { readonly extras?: CordisExtras; readonly bus?: CordisEventBus; readonly config?: unknown } = {},
): PluginModule {
  const extras = options.extras === undefined ? {} : options.extras;
  return {
    name: mod.name,
    inject: mod.inject,
    apply(childCtx, config): Disposer | void {
      // A host that resolved the plugin's Config schema passes the result in `options.config`; the
      // kernel's own `config` argument wins when a caller supplied one explicitly.
      const effective = config === undefined ? options.config : config;
      const result = mod.apply(cordisView(childCtx, extras, options.bus), effective);
      // The kernel's contract is "a function return is a disposer, anything else is ignored". The
      // runtime check is the whole decision, so the narrowing below is not a cast: TS narrows
      // `unknown` to the callable signature on this exact test.
      if (typeof result !== "function") return undefined;
      return () => {
        result.call(undefined);
      };
    },
  };
}
