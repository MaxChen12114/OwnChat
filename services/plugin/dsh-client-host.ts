// services/plugin/dsh-client-host.ts — the browser-side seam for a DSH plugin's client half.
//
// WHY THIS IS A SEPARATE LAYER FROM THE NODE HOST
//
// A DSH plugin ships two halves that speak two different contracts:
//   · the server half is a Cordis plugin (`export function apply(ctx)`) — mounted by
//     services/plugin/node-host.ts, and now measurably working;
//   · the client half is a self-contained IIFE that ends with
//         window.__ModuleLoader__.load({ id, factory })
//     and builds its UI out of React + host-provided slots. That global does not exist in our page,
//     so without this file the client half loads and registers nowhere.
//
// WHAT THIS PROVIDES — and the three things it deliberately does not
//
// Provides: the module loader itself, the `slots` service (four CSS-free mount points a plugin
// registers into) and the `locale` service (namespaced dictionaries). All three verified against
// dsh-pet 0.4.11's actual call sites, not against the DSH documentation.
//
// Does NOT provide:
//   · React. The plugin's `require("react")` is answered by whatever the caller injects, and the
//     caller loads React lazily — see services/plugin/dsh-react-loader.ts. Keeping React out of this
//     file is what lets the loader be tested with a plain object.
//   · DSH's UI primitives (`Modal`/`Button`/`ImageLightbox`). dsh-pet passes them through to a
//     sidebar panel it does not render itself (`primitives === void 0 ? {} : {ui: {...}}`), so an
//     absent primitives module is a supported state: `require` throws, the plugin's own try/catch
//     logs one warning, and the panel registers without UI helpers.
//   · Any DOM. This module owns registries; rendering is the page's job. That split is why the whole
//     thing is testable in Node with no jsdom.
//
// @module services/plugin/dsh-client-host

/** The `require` a DSH client module gets. Bare specifiers only; a path would escape the sandbox. */
export type ClientRequire = (specifier: string) => unknown;

/** What `window.__ModuleLoader__.load` receives. `factory` is the module's own thunk. */
export interface ModuleLoadSpec {
  readonly id: string;
  readonly factory: unknown;
}

/** The plugin module a factory produces. `apply` is the Cordis-shaped entry; `inject` names services. */
export interface ClientPluginModule {
  readonly name?: string;
  readonly inject?: readonly string[];
  readonly apply: (ctx: unknown) => unknown;
}

/** The loader DSH plugins look for at `window.__ModuleLoader__`. */
export interface DshModuleLoader {
  readonly v: 1;
  load(spec: ModuleLoadSpec): void;
  /** The registered module for an id, or null. The host uses this to mount what was loaded. */
  get(id: string): ClientPluginModule | null;
  ids(): readonly string[];
  /** Unregister one id (used on unmount). */
  remove(id: string): void;
}

/**
 * Build the module loader.
 *
 * `requireFn` is the caller's resolver: this module never decides what "react" means. A throw from
 * it is the CORRECT answer for an unavailable package — the plugin's own factory wraps each require
 * in try/catch and degrades, so throwing keeps that degradation path working. Returning a fake
 * object would make the plugin believe a UI kit exists.
 */
export function createModuleLoader(requireFn: ClientRequire): DshModuleLoader {
  const modules = new Map<string, ClientPluginModule>();

  function isPluginModule(v: unknown): v is ClientPluginModule {
    if (typeof v !== "object" || v === null) return false;
    const record: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(v));
    return typeof record["apply"] === "function";
  }

  return {
    v: 1,
    load(spec) {
      const id = spec.id;
      if (typeof id !== "string" || id.trim() === "") {
        // A load with no id cannot be mounted or removed later; failing loudly is better than
        // registering an entry nobody can address.
        throw new Error("__ModuleLoader__.load: id 必须是非空字符串");
      }
      // The factory may be a thunk (dsh-pet's shape) or an already-built object (a hand-written
      // plugin). Both are accepted because the DSH contract only ever calls it once and never
      // inspects it.
      const produced = typeof spec.factory === "function"
        ? (spec.factory as (req: ClientRequire) => unknown)(requireFn)
        : spec.factory;
      if (!isPluginModule(produced)) {
        throw new Error("__ModuleLoader__.load: factory 必须返回带 apply() 的模块（" + id + "）");
      }
      modules.set(id, produced);
    },
    get(id) {
      const found = modules.get(id);
      return found === undefined ? null : found;
    },
    ids() {
      return [...modules.keys()].sort();
    },
    remove(id) {
      modules.delete(id);
    },
  };
}

// ── slots ───────────────────────────────────────────────────────────────────────────────────

/** One registered component in a slot. `component` stays opaque: it is whatever the plugin built
 *  (a React component), and this registry never inspects it. */
export interface SlotEntry {
  readonly slot: string;
  readonly id: string;
  readonly order: number;
  readonly component: unknown;
}

export interface ClientSlots {
  readonly v: 1;
  /**
   * Declare interest in a slot and register into it.
   *
   * TWO shapes are real, and both must work (each failed a real plugin once):
   *
   *   generator (dsh-pet 0.4.11, client.js:20281):
   *     ctx.slots.inject("shell.overlay", function* () {
   *       yield ctx.slots.register({…}, Layer);
   *     });
   *     The generator is ITERATED and every yielded value is a disposer — a plugin may yield several
   *     registrations, and looking only at the first silently drops the rest.
   *
   *   plain function (dsh-mobile-plugin 0.5.163, client.js:2889):
   *     ctx.slots.inject('main', () => {
   *       const off = ctx.slots.register({…}, Pages);
   *       return off;                      // ← the RETURN VALUE is the disposer
   *     });
   *     Here the callback is an ordinary function whose return value is the disposer. Calling
   *     `.next()` on its return value threw "iterator.next is not a function" and the whole apply()
   *     aborted — the plugin mounted, rendered one settings card, and reported applied=false.
   *
   * Dispatch rule: call it, then ask whether the RESULT is an iterator (has `next`). A generator
   * function and a plain function are indistinguishable before the call, so the shape is decided
   * from the value, not from the function.
   */
  inject(slotName: string, generator: () => unknown): () => void;
  register(
    spec: { readonly name: string; readonly id?: string; readonly key?: string; readonly order?: number },
    component: unknown,
  ): () => void;
  /** Everything registered in one slot, ordered by `order` ascending then id (stable for the DOM). */
  get(slotName: string): readonly SlotEntry[];
  /** Slot names that currently have at least one component. */
  list(): readonly string[];
  /** Total registrations, for a status view. */
  size(): number;
}

export function createClientSlots(): ClientSlots {
  const entries: SlotEntry[] = [];

  /** Type guard, not an assertion: `typeof v === "function"` narrows to `Function`, which is not
   *  callable as `() => void` without an escape. This predicate states the shape we accept. */
  function isDisposer(v: unknown): v is () => void {
    return typeof v === "function";
  }

  /** Drain a generator-shaped slot callback. Returns false when the value is not iterable, so the
   *  caller can fall through to the plain-function shape.
   *
   *  Written as a DRAINER rather than a type predicate on purpose: `v is Iterator<A,B,C>` is a type
   *  assertion, and the repo's type-escape ratchet counts it. Collecting the disposers here keeps the
   *  call site free of both an assertion and a cast. */
  function drainIfIterator(v: unknown, into: Array<() => void>): boolean {
    if (v === null || typeof v !== "object") return false;
    let next: unknown;
    try {
      next = Reflect.get(v, "next");
    } catch (e) {
      return false;
    }
    if (typeof next !== "function") return false;
    for (;;) {
      // `Reflect.apply` rather than `next.call(v)`: `next` is `unknown` narrowed to function, and
      // calling it with a typed receiver is the operation without any assertion.
      const step: unknown = Reflect.apply(next, v, []);
      if (step === null || typeof step !== "object") return true;
      if (Reflect.get(step, "done") === true) return true;
      const value = Reflect.get(step, "value");
      // A yielded function is the registration's disposer. Anything else (undefined, a promise from
      // an async registration) is ignored rather than treated as a disposer, because calling a
      // non-function at dispose time would throw and hide the real cleanup.
      if (isDisposer(value)) into.push(value);
    }
  }

  function disposeAll(disposers: readonly (() => void)[]): void {
    // Reverse order: registrations nest, and unwinding outermost-last keeps the DOM consistent while
    // each removal happens (the same LIFO rule the kernel's effect list uses).
    for (let i = disposers.length - 1; i >= 0; i--) {
      try {
        disposers[i]();
      } catch (e) {
        // One broken disposer must not strand the others; a plug-in's own cleanup error is its own
        // bug to report, not a reason to leak the rest of its registrations.
      }
    }
  }

  return {
    v: 1,
    inject(slotName, generator) {
      if (typeof generator !== "function") {
        throw new Error("slots.inject: 第二个参数必须是函数（" + slotName + "）");
      }
      const collected: Array<() => void> = [];
      const produced = generator();
      // Generator shape: iterate and collect every yielded disposer.
      // Plain-function shape: the return value IS the disposer (see the interface comment).
      if (!drainIfIterator(produced, collected) && isDisposer(produced)) {
        collected.push(produced);
      }
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        disposeAll(collected);
      };
    },
    register(spec, component) {
      if (typeof spec.name !== "string" || spec.name === "") {
        throw new Error("slots.register: spec.name 必须是非空字符串");
      }
      // `id` and `key` are both used by real DSH plugins for the same slot: dsh-pet's overlay and
      // settings registrations say `id`, while its right-sidebar tab says `key`
      // (client.js:20371-20377, `{name:"sidebar.right.pane.tab", key: TAB_ID, order:100}`). Both
      // name the slot instance, so both are accepted — requiring only `id` silently dropped that tab.
      const slotId = typeof spec.id === "string" && spec.id !== ""
        ? spec.id
        : (typeof spec.key === "string" && spec.key !== "" ? spec.key : "");
      if (slotId === "") {
        throw new Error("slots.register: spec.id 或 spec.key 必须是其中一个（" + spec.name + "）");
      }
      const entry: SlotEntry = {
        slot: spec.name,
        id: slotId,
        order: typeof spec.order === "number" && Number.isFinite(spec.order) ? spec.order : 1000,
        component: component,
      };
      // Replacing an existing (slot, id) is a re-registration — a plugin reloading its own panel
      // does exactly this. Removing the old entry first keeps one live component per id.
      const existing = entries.findIndex((e) => e.slot === entry.slot && e.id === entry.id);
      if (existing >= 0) entries.splice(existing, 1);
      entries.push(entry);
      let live = true;
      return () => {
        if (!live) return;
        live = false;
        const i = entries.indexOf(entry);
        if (i >= 0) entries.splice(i, 1);
      };
    },
    get(slotName) {
      return entries
        .filter((e) => e.slot === slotName)
        .sort((a, b) => (a.order !== b.order ? a.order - b.order : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
    },
    list() {
      const names = new Set<string>();
      for (const e of entries) names.add(e.slot);
      return [...names].sort();
    },
    size() {
      return entries.length;
    },
  };
}

// ── locale ─────────────────────────────────────────────────────────────────────────────────

/** A dictionary set: locale code → flat key → text. Verified against dsh-pet 0.4.11
 *  (`const dicts = { zh: {...}, en: {...}, ja, es, fr, de, ru, pt }`), where every locale is a flat
 *  `{key: "text"}` object. */
export type LocaleDicts = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface ClientLocale {
  readonly v: 1;
  register(namespace: string, dicts: LocaleDicts): () => void;
  /** Bind one namespace, returning a `t(key, vars)` for the current locale. */
  bind(namespace: string): (key: string, vars?: Readonly<Record<string, unknown>>) => string;
  /** The active locale code. The page sets it; `zh` is the default because that is our UI language. */
  setLocale(locale: string): void;
  currentLocale(): string;
}

/** Replace `{name}` placeholders. Verified against dsh-pet's dictionary entries:
 *  `"{pets} gelöschte(s) Maskottchen haben Verlauf ({messages} Nachrichten)"`. */
function interpolate(template: string, vars: Readonly<Record<string, unknown>> | undefined): string {
  if (vars === undefined) return template;
  return template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => {
    const value = vars[name];
    // An unknown placeholder is left as-is: showing "{messages}" tells the developer a variable was
    // not passed, while blanking it hides the omission behind what looks like missing punctuation.
    if (value === undefined || value === null) return whole;
    return String(value);
  });
}

export function createClientLocale(initialLocale = "zh"): ClientLocale {
  const namespaces = new Map<string, LocaleDicts>();
  let locale = initialLocale;

  return {
    v: 1,
    register(namespace, dicts) {
      if (typeof namespace !== "string" || namespace === "") {
        throw new Error("locale.register: namespace 必须是非空字符串");
      }
      namespaces.set(namespace, dicts);
      let live = true;
      return () => {
        if (!live) return;
        live = false;
        // Identity check: a later registration under the same namespace must not be deleted by this
        // registration's stale disposer.
        if (namespaces.get(namespace) === dicts) namespaces.delete(namespace);
      };
    },
    bind(namespace) {
      return (key, vars) => {
        const dicts = namespaces.get(namespace);
        // Missing dictionary, missing locale and missing key all answer with the KEY, which is the
        // one behaviour that never renders an empty label: a user sees `tabTitle` and can report it.
        if (dicts === undefined) return key;
        const table = dicts[locale];
        if (table === undefined) {
          // Fall back to the first registered locale rather than to the key: a plugin that ships
          // only German should still show German text in a Chinese UI.
          for (const fallback of Object.keys(dicts)) {
            const text = dicts[fallback][key];
            if (typeof text === "string") return interpolate(text, vars);
          }
          return key;
        }
        const text = table[key];
        if (typeof text !== "string") return key;
        return interpolate(text, vars);
      };
    },
    setLocale(next) {
      if (typeof next === "string" && next !== "") locale = next;
    },
    currentLocale() {
      return locale;
    },
  };
}
