// services/plugin/host-settings.ts — the `settings` host service a Cordis plugin injects.
//
// WHY THIS SERVICE EXISTS AT ALL
//
// Three real packages inject it and every one of them will not activate without it:
//
//   dsh-mobile-plugin 0.5.163   settings.update ×41, describe ×30, mutate ×19, watch ×8
//   dsh-connect-workbuddy 5.38.1 settings.configure / update / describe / mutate
//   dsh-perm-gate 5.10.4        settings.describe / mutate, through its own HTTP bridge
//
// Measured: before this service existed, dsh-perm-gate sat at `pending` with `missing: ["tools"]`
// and dsh-connect-workbuddy at `pending` with `missing: ["settings"]`. Adding it is what turns those
// into `active`.
//
// THE CONTRACT, READ OFF dsh-perm-gate's OWN BRIDGE (`lib/bridge.js:55-130`) — NOT GUESSED
//
// The first implementation of this file was wrong in a way only a real caller exposed. It assumed
// `mutate(namespace, transformFn)`. The real signature is:
//
//   describe(options?)                 → AN ARRAY of descriptors, one per namespace, each `{ ns, ... }`
//                                        options may carry `{ redactSecrets: true }`
//   mutate(ns, ops, expectedRevision?) → `ops` is an ORDERED OP LOG, not a transform:
//                                          [{ op: "set",   path: ["a","b"], value: 1 },
//                                           { op: "unset", path: ["c"] }]
//                                        `expectedRevision` is optimistic concurrency: a mismatch
//                                        must THROW a conflict, which the bridge turns into
//                                        `settings-conflict`
//   writable                           → a boolean the bridge reads as `svc.writable !== false`
//   update(patch, { notify })          → shallow merge of one namespace (dsh-mobile-plugin's shape)
//   watch(fn) / configure({auto},fiber) / notify()
//
// The failure that revealed it: perm-gate's `/settings/describe` answered
// `{"code":"settings-unavailable","message":"settings service not resolved yet"}` even though the
// service existed — because `describe()` returned an OBJECT, so `.find()` on it was not a function and
// the plugin's own try/catch reported "not resolved". A shape mismatch reads as an unavailable
// service, which is the most misleading failure mode there is.
//
// PERSISTENCE
//
// One JSON file per namespace under `<dataDir>/plugin-settings/<ns>.json`, with a `revision` counter
// inside. Deliberately not the app's SQLite: plugin config must survive a schema migration, and a
// plugin that corrupts its namespace must not be able to reach the conversation store. Writes are
// atomic (temp + rename) because a crash mid-write would leave truncated JSON that fails to parse on
// the next boot — and the recovery from that is "your settings are gone".
//
// @module services/plugin/host-settings

import fs from "node:fs";
import path from "node:path";

/** One write in an op log, as `mutate` receives them. */
export interface SettingsOp {
  readonly op: "set" | "unset";
  /** The path into the namespace's object. `["a","b"]` addresses `{a:{b:…}}`. */
  readonly path: readonly string[];
  readonly value?: unknown;
}

/** What `describe` reports for one namespace. `ns` is what a caller matches on. */
export interface SettingsDescriptor {
  readonly ns: string;
  readonly revision: number;
  /** The current values, with secret-looking fields masked when `redactSecrets` was asked for. */
  readonly value: Readonly<Record<string, unknown>>;
  readonly writable: boolean;
}

export interface SettingsUpdateOptions {
  /** `false` suppresses watcher callbacks for this change. */
  readonly notify?: boolean;
}

export type SettingsWatcher = (value: Readonly<Record<string, unknown>>) => void;

/** Thrown when `expectedRevision` does not match. The plugin turns this into `settings-conflict`. */
export class SettingsConflictError extends Error {
  constructor(ns: string, expected: number, actual: number) {
    super("settings conflict in " + ns + ": expected revision " + String(expected) + ", actual " + String(actual));
    this.name = "SettingsConflictError";
  }
}

export interface HostSettings {
  readonly v: 1;
  /** Whether plugins may write. The bridge reads this as `svc.writable !== false`. */
  readonly writable: boolean;
  /** Every namespace descriptor. An ARRAY — callers do `.find((d) => d.ns === ns)`. */
  describe(options?: { readonly redactSecrets?: boolean }): readonly SettingsDescriptor[];
  /** Apply an op log to one namespace. Throws SettingsConflictError on a revision mismatch. */
  mutate(ns: string, ops: readonly SettingsOp[], expectedRevision?: number): Promise<SettingsDescriptor>;
  /** Shallow-merge a patch. Accepts BOTH real forms: `update(patch)` and `update(ns, patch, opts?)`. */
  update(
    first: string | Readonly<Record<string, unknown>>,
    second?: Readonly<Record<string, unknown>> | SettingsUpdateOptions,
    third?: SettingsUpdateOptions,
  ): Promise<Readonly<Record<string, unknown>>>;
  /** Shallow-merge a patch into a NAMED namespace. */
  updateNamespace(ns: string, patch: Readonly<Record<string, unknown>>, options?: SettingsUpdateOptions): Promise<SettingsDescriptor>;
  watch(ns: string | undefined, callback: SettingsWatcher): () => void;
  configure(options?: unknown, fiber?: unknown): () => void;
  notify(ns?: string): void;
  /** Register a namespace so `describe()` lists it before anything is written. */
  declare(ns: string, defaults?: Readonly<Record<string, unknown>>): void;
  namespaces(): readonly string[];
}

export interface SettingsOptions {
  readonly dir?: string;
  readonly defaults?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly onError?: (ns: string, error: unknown) => void;
  /** Set false to make the service read-only; plugins then see `writable === false`. */
  readonly writable?: boolean;
}

interface NamespaceState {
  value: Record<string, unknown>;
  revision: number;
  readonly watchers: SettingsWatcher[];
}

const DEFAULT_NAMESPACE = "default";

/** A file-safe namespace name. A plugin id is already dash-separated; anything else is sanitized
 *  rather than rejected, because refusing to persist is worse than persisting under a normalized
 *  name. `..` is stripped explicitly: this value becomes a path segment. */
function fileSafe(ns: string): string {
  const cleaned = ns.replace(/[^A-Za-z0-9._@-]/g, "_").replace(/\.\./g, "_");
  return cleaned === "" ? DEFAULT_NAMESPACE : cleaned;
}

/** Fields whose names look like secrets, masked by `describe({redactSecrets:true})`.
 *  Case-insensitive substring match, which is deliberately blunt: a plugin that names a field
 *  `apiKey`, `authToken` or `frpPassword` must not have it echoed into a settings page response. */
const SECRET_HINTS = ["key", "token", "secret", "password", "passwd", "credential", "cookie", "authorization"];

function looksSecret(name: string): boolean {
  const lowered = name.toLowerCase();
  for (const hint of SECRET_HINTS) {
    if (lowered.indexOf(hint) >= 0) return true;
  }
  return false;
}

/** Deep-copy with secret-looking leaves replaced by a marker. Arrays and nested objects recurse. */
function redact(value: unknown, keyHint: string): unknown {
  if (looksSecret(keyHint)) return "[redacted]";
  if (Array.isArray(value)) return value.map((entry) => redact(entry, keyHint));
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) out[key] = redact(inner, key);
    return out;
  }
  return value;
}

/** A plain-object guard. `typeof x === "object" && x !== null && !Array.isArray(x)` narrows to
 *  `object`, which is still not indexable; this predicate states the shape we require so the
 *  consumers below need no assertion. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Shallow-merge a patch into a namespace.
 *
 * TWO ARGUMENT FORMS ARE REAL, and both are used by live packages:
 *
 *   update(patch)                  dsh-mobile-plugin (`settings.update({ frpUrl: '' })`) — the
 *                                  namespace is implied by the plugin's own binding
 *   update(ns, patch, options?)    dsh-perm-gate (`svc.update(ENTRY_ID, { rules: … })`,
 *                                  `index.js:335/344`)
 *
 * The first draft accepted only the one-argument form, so perm-gate's seed write threw
 * "settings.update: 补丁必须是对象" — it passed the namespace string as the patch. Both forms are
 * therefore dispatched on the argument types, not on arity alone.
 */
function isPatchLike(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Is this the `{notify?}` options bag rather than a settings patch? Every key must be `notify`, so a
 *  patch that happens to contain other fields is never mistaken for options. */
function isOptionsLike(value: unknown): value is SettingsUpdateOptions {
  if (!isPatchLike(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((k) => k === "notify");
}

/** Set one path in a nested object, creating intermediate objects. Mutates `root` in place — the
 *  caller owns a private copy (mutate() deep-clones before applying the op log). */
function setPath(root: Record<string, unknown>, segments: readonly string[], value: unknown): boolean {
  if (segments.length === 0) return false;
  let cursor: Record<string, unknown> = root;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const next = cursor[seg];
    if (!isPlainObject(next)) {
      // Creating the intermediate is the useful behaviour: a plugin setting `a.b.c` on a namespace
      // that has no `a` means it, and failing would leave the plugin unable to persist anything
      // until it wrote `a` itself.
      const created: Record<string, unknown> = {};
      cursor[seg] = created;
      cursor = created;
      continue;
    }
    cursor = next;
  }
  cursor[segments[segments.length - 1]] = value;
  return true;
}

/** Delete one path. A missing intermediate is not an error: unset is idempotent. */
function unsetPath(root: Record<string, unknown>, segments: readonly string[]): boolean {
  if (segments.length === 0) return false;
  let cursor: Record<string, unknown> = root;
  for (let i = 0; i < segments.length - 1; i++) {
    const next = cursor[segments[i]];
    if (!isPlainObject(next)) return false;
    cursor = next;
  }
  return Reflect.deleteProperty(cursor, segments[segments.length - 1]);
}

/** Structural deep copy of a settings tree. Plain JSON data only (that is all a settings file holds),
 *  and written as a recursive function rather than JSON.parse(JSON.stringify(...)) because the latter
 *  returns `any` and every call site then needs an assertion. */
function deepCopy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(deepCopy);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) out[key] = deepCopy(inner);
    return out;
  }
  return value;
}

export function createHostSettings(options: SettingsOptions = {}): HostSettings {
  const states = new Map<string, NamespaceState>();
  const onError = options.onError === undefined ? () => {} : options.onError;
  const dir = options.dir;
  const writable = options.writable !== false;

  function pathOf(ns: string): string | null {
    if (dir === undefined) return null;
    return path.join(dir, fileSafe(ns) + ".json");
  }

  /** Namespace names that have a settings file on disk. Used by `describe()` so a freshly started
   *  host lists what it is about to load rather than an empty array. A directory that does not exist
   *  (the state of every install that never changed a plugin setting) yields an empty list, which is
   *  not an error. */
  function namespacesOnDisk(): readonly string[] {
    if (dir === undefined) return [];
    let entries: readonly string[];
    try {
      entries = fs.readdirSync(dir);
    } catch (e) {
      return [];
    }
    const out: string[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".json")) continue;
      const ns = entry.slice(0, -5);
      if (ns === "" || states.has(ns)) continue;
      out.push(ns);
    }
    return out;
  }

  /**
   * Read one namespace from disk. A file that does not parse is NOT replaced: the error is reported
   * and the defaults are used, leaving the broken file for a human to inspect. Overwriting it would
   * destroy whatever the user configured and the failure would never be noticed.
   */
  function loadFromDisk(ns: string): { value: Record<string, unknown>; revision: number } | null {
    const file = pathOf(ns);
    if (file === null) return null;
    try {
      if (!fs.existsSync(file)) return null;
      const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      if (typeof parsed !== "object" || parsed === null) return null;
      const record: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(parsed));
      // The on-disk shape is `{ value: {...}, revision: n }`. A bare object (an older layout) is
      // accepted as the value at revision 0, so an install that predates the revision counter keeps
      // its settings instead of silently starting over.
      const inner = record["value"];
      if (isPlainObject(inner)) {
        return {
          value: Object.fromEntries(Object.entries(inner)),
          revision: typeof record["revision"] === "number" && Number.isFinite(record["revision"]) ? record["revision"] : 0,
        };
      }
      return { value: record, revision: 0 };
    } catch (e) {
      onError(ns, e);
      return null;
    }
  }

  function stateOf(ns: string): NamespaceState {
    let state = states.get(ns);
    if (state !== undefined) return state;
    const fromDisk = loadFromDisk(ns);
    const defaults = options.defaults === undefined ? undefined : options.defaults[ns];
    const initial = fromDisk !== null
      ? fromDisk
      : { value: defaults === undefined ? {} : Object.fromEntries(Object.entries(defaults)), revision: 0 };
    state = { value: initial.value, revision: initial.revision, watchers: [] };
    states.set(ns, state);
    return state;
  }

  /** Persist atomically: write a sibling temp file, then rename over the target. */
  function persist(ns: string, state: NamespaceState): void {
    const file = pathOf(ns);
    if (file === null || dir === undefined) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const temp = file + ".tmp-" + String(process.pid);
      fs.writeFileSync(temp, JSON.stringify({ value: state.value, revision: state.revision }, null, 2) + "\n", "utf8");
      fs.renameSync(temp, file);
    } catch (e) {
      onError(ns, e);
    }
  }

  function fire(state: NamespaceState): void {
    // Snapshot first: a watcher that unsubscribes itself must not skip its neighbour, and one that
    // subscribes during the callback must not receive the event already in flight.
    const snapshot = state.watchers.slice();
    const view = Object.freeze(Object.fromEntries(Object.entries(state.value)));
    for (let i = 0; i < snapshot.length; i++) {
      try {
        snapshot[i](view);
      } catch (e) {
        onError("watcher", e);
      }
    }
  }

  function descriptorOf(ns: string, redactSecrets: boolean): SettingsDescriptor {
    const state = stateOf(ns);
    let value: Record<string, unknown>;
    if (redactSecrets) {
      const masked = redact(state.value, "");
      value = isPlainObject(masked) ? Object.fromEntries(Object.entries(masked)) : {};
    } else {
      value = Object.fromEntries(Object.entries(state.value));
    }
    return {
      ns: ns,
      revision: state.revision,
      value: Object.freeze(value),
      writable: writable,
    };
  }

  const self: HostSettings = {
    v: 1,
    writable: writable,

    describe(describeOptions) {
      const redactSecrets = describeOptions !== undefined && describeOptions.redactSecrets === true;
      // After a restart, nothing has touched a namespace yet, so `states` is empty even though files
      // exist on disk. Scanning the directory first is what makes a fresh host report the settings it
      // is about to load — without it `describe()` after boot returned `[]` and every plugin's settings
      // page looked new.
      for (const ns of namespacesOnDisk()) {
        if (!states.has(ns)) stateOf(ns);
      }
      const out: SettingsDescriptor[] = [];
      // Stable order: the array is matched with `.find((d) => d.ns === ns)` and rendered in a settings
      // page, so an order that changes between calls makes the UI flicker.
      for (const ns of [...states.keys()].sort()) out.push(descriptorOf(ns, redactSecrets));
      return out;
    },

    async mutate(ns, ops, expectedRevision) {
      const state = stateOf(ns);
      // Optimistic concurrency: the caller read `revision` from describe() and passes it back. A
      // mismatch means someone else wrote in between, and silently overwriting would lose their change.
      if (typeof expectedRevision === "number" && expectedRevision !== state.revision) {
        throw new SettingsConflictError(ns, expectedRevision, state.revision);
      }
      if (!writable) throw new Error("settings: 本宿主设置为只读");
      if (!Array.isArray(ops)) throw new Error("settings.mutate: ops 必须是数组");
      // Work on a COPY: a rejected op mid-log must leave the stored value untouched. Applying in
      // place and throwing halfway is exactly the partial write this guards against.
      const copied = deepCopy(state.value);
      const next: Record<string, unknown> = isPlainObject(copied) ? copied : {};
      for (const op of ops) {
        if (typeof op !== "object" || op === null) throw new Error("settings.mutate: op 必须是对象");
        const segments = op.path;
        if (!Array.isArray(segments) || segments.some((s) => typeof s !== "string")) {
          throw new Error("settings.mutate: op.path 必须是字符串数组");
        }
        if (op.op === "set") setPath(next, segments, op.value);
        else if (op.op === "unset") unsetPath(next, segments);
        else throw new Error("settings.mutate: 未知 op " + String(op.op));
      }
      state.value = next;
      state.revision++;
      persist(ns, state);
      fire(state);
      return descriptorOf(ns, false);
    },

    async update(first, second, third) {
      // Dispatch on the ARGUMENT TYPES, not on arity: `update(patch)` and `update(ns, patch)` are
      // both real, and a string first argument unambiguously means the two-argument form.
      if (typeof first === "string") {
        if (!isPatchLike(second)) throw new Error("settings.update(" + first + ", patch): 补丁必须是对象");
        const updateOptions = third !== undefined && isPatchLike(third) ? third : undefined;
        const result = await self.updateNamespace(first, second, updateOptions);
        return result.value;
      }
      if (!isPatchLike(first)) throw new Error("settings.update: 补丁必须是对象");
      // The one-argument form's optional second argument is OPTIONS, not another patch. `notify` is
      // the only key it may carry, so an object whose every key is `notify` is treated as options —
      // a settings patch containing a field literally named `notify` would be ambiguous, and this
      // side of the choice (treat it as options) is what keeps `update(patch, {notify:false})`
      // working, which is the documented call shape.
      const updateOptions = second !== undefined && isOptionsLike(second) ? second : undefined;
      const result = await self.updateNamespace(DEFAULT_NAMESPACE, first, updateOptions);
      return result.value;
    },

    async updateNamespace(ns, patch, updateOptions) {
      if (typeof patch !== "object" || patch === null) throw new Error("settings.update: 补丁必须是对象");
      if (!writable) throw new Error("settings: 本宿主设置为只读");
      const state = stateOf(ns);
      state.value = { ...state.value, ...Object.fromEntries(Object.entries(patch)) };
      state.revision++;
      persist(ns, state);
      const notify = updateOptions === undefined || updateOptions.notify !== false;
      if (notify) fire(state);
      return descriptorOf(ns, false);
    },

    watch(ns, callback) {
      const name = typeof ns === "string" && ns !== "" ? ns : DEFAULT_NAMESPACE;
      if (typeof callback !== "function") throw new Error("settings.watch: 回调必须是函数");
      const state = stateOf(name);
      state.watchers.push(callback);
      let live = true;
      return () => {
        if (!live) return;
        live = false;
        const i = state.watchers.indexOf(callback);
        if (i >= 0) state.watchers.splice(i, 1);
      };
    },

    configure(_options, _fiber) {
      // Real DSH binds the plugin's config lifecycle to its fiber here. Our kernel already disposes
      // the plugin's scope, so there is nothing to bind — but the call must return a disposer, because
      // plugins write `ctx.effect(() => settings.configure({...}))` and an undefined return makes
      // `ctx.effect` throw "effect must return a disposer".
      return () => {};
    },

    notify(ns) {
      const name = typeof ns === "string" && ns !== "" ? ns : DEFAULT_NAMESPACE;
      fire(stateOf(name));
    },

    declare(ns, defaults) {
      if (typeof ns !== "string" || ns === "") return;
      stateOf(ns);
      if (defaults !== undefined) {
        const state = stateOf(ns);
        for (const [key, value] of Object.entries(defaults)) {
          if (!(key in state.value)) state.value[key] = value;
        }
      }
    },

    namespaces() {
      return [...states.keys()].sort();
    },
  };
  return self;
}
