// services/plugin/plugin-tools.ts — the page-side half of the DSH plugin tool bridge.
//
// WHY THIS FILE EXISTS
//
// A DSH package registers its tools on the HOST (`ctx.tools.register`), because in real DSH the
// host owns the agent loop. In OwnChat the agent loop is the PAGE: `services/agent/agent-kernel.ts`
// builds a ToolRegistry, `registry.toSchemas()` is what the model is offered, and `tool.run` is what
// executes. The two registries therefore live on opposite sides of an HTTP boundary:
//
//     Node sidecar                              page
//     host-tools.ts  (Map of DshToolSpec)  →   this file → ToolRegistry
//
// Without this bridge a plugin's tools are registered, listed, and callable BY THE PLUGIN, and the
// model never sees them — the plugin looks installed and does nothing. That is the exact failure
// this module removes: it pulls the host's model-facing projection over HTTP and defines one page
// tool per plugin tool, whose `run` calls back to the host.
//
// WHY IT IS PURE LOGIC WITH AN INJECTED TRANSPORT
//
// Two reasons, both learned the hard way elsewhere in this repo:
//   · testability — a fetch call baked in means every assertion needs a live server;
//   · one place to get the URL and error handling right — the repo already has seven different
//     sidecar fetch wrappers (pc / source / local-exec / job / council / host / global). An eighth
//     hand-rolled one inside a tool body would drift.
//
// The transport is injected; `createFetchTransport` at the bottom is the real one, and it is the
// only part that touches the network.
//
// WHAT IS DELIBERATELY NOT HERE
//
// No `destructive` mapping. DSH's `spec.destructive` describes what the TOOL does, and the page's
// `destructive` decides whether to ASK THE USER. Copying the flag across would make every plugin
// tool prompt on every call (real packages set it almost always), which trains the user to approve
// without reading. The plugin's own guards and pre-execute waterfall are the author's policy and
// they run on the sidecar; the page keeps its own work-mode gate. Two policies, each in the place
// that can enforce it.
//
// @module services/plugin/plugin-tools

/** One entry of `GET /api/plugins/tools`. Mirrors host-tools' `schemas()` projection. */
export interface PluginToolSchema {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

/** The response of `GET /api/plugins/tools`. */
export interface PluginToolList {
  readonly v: 1;
  readonly tools: readonly PluginToolSchema[];
}

/** The four dispatch outcomes the sidecar returns. Anything else is treated as a failed call. */
export type PluginToolOutcome =
  | { readonly kind: "ok"; readonly content: readonly { readonly type: string; readonly text?: string }[]; readonly value: unknown }
  | { readonly kind: "deny"; readonly reason: string; readonly info?: unknown }
  | { readonly kind: "ask"; readonly reason?: string; readonly displayReason?: Readonly<Record<string, string>> }
  | { readonly kind: "cancel" };

/** How to reach the sidecar. Injected so tests never open a socket (see the module header). */
export interface PluginToolTransport {
  /** `GET /api/plugins/tools`. Rejects on transport failure; an empty list is NOT a failure. */
  list(): Promise<PluginToolList>;
  /** `POST /api/plugins/tools/<name>`. Rejects on transport failure only. */
  invoke(name: string, args: Readonly<Record<string, unknown>>): Promise<PluginToolOutcome>;
}

/** The slice of the page registry this module needs. Narrow on purpose: `define` is the only
 *  method a dynamic registration needs, and typing the whole registry would pull the agent kernel
 *  into every test that only wants to check the adaptation.
 *
 *  Declared structurally rather than imported because the emit channel only carries import-free
 *  sources: `services/agent/registry.ts` types `registry` as `unknown` for the same reason, so the
 *  caller hands us an `unknown` and `asDefineTarget` narrows it at the boundary. */
export interface DefineTarget {
  define(def: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Readonly<Record<string, unknown>>;
    readonly run: (args: Record<string, unknown>, context: Record<string, unknown>) => unknown;
  }): unknown;
}

/** Narrow an untyped registry. Returns null when it cannot define, which the caller treats as
 *  "no plugin tools this turn" — the same state as a sidecar with none installed, so the turn
 *  still works. No `as` here: every read is checked, so a registry missing `define` is reported
 *  rather than causing a TypeError deep inside the loop.
 *
 *  `remove` is resolved in the same pass because callers hold the same `unknown`: making them dig
 *  into it again would duplicate the reflection and invite a cast at each site. */
export interface NarrowedRegistry extends DefineTarget {
  /** Undefined when the registry has no `remove`. The bridge then cannot retract — it still works,
   *  a stale tool just lingers, which is the pre-existing behaviour of a Map with no delete. */
  readonly remove: ((name: string) => unknown) | null;
}

export function narrowRegistry(value: unknown): NarrowedRegistry | null {
  if (typeof value !== "object" || value === null) return null;
  const define = Reflect.get(value, "define");
  if (typeof define !== "function") return null;
  const remove = Reflect.get(value, "remove");
  return {
    define(def) {
      return Reflect.apply(define, value, [def]);
    },
    remove: typeof remove === "function"
      ? (name: string) => Reflect.apply(remove, value, [name])
      : null,
  };
}

/** Names this bridge has defined, so a second call can retract the previous set. */
export interface PluginToolBridge {
  /** Pull the list and define one page tool per entry. Returns the names defined.
   *
   *  Idempotent per name: a re-registration overwrites (the page registry's `define` is a Map set),
   *  and names no longer present are removed — a plugin that was uninstalled must not leave a tool
   *  behind that the model can still see but that can no longer be executed. */
  refresh(): Promise<readonly string[]>;
  /** Remove everything this bridge defined. Safe to call twice. */
  dispose(): void;
  /** The names currently defined by this bridge (not the whole registry). */
  names(): readonly string[];
}

export interface PluginToolsOptions {
  readonly transport: PluginToolTransport;
  /** Where to define. Usually the page's per-turn ToolRegistry. */
  readonly registry: DefineTarget;
  /** Optional: remove a name from the registry. Supplied by the caller because `DefineTarget` is
   *  narrow. When absent, a stale tool is left in place and `dispose` cannot retract — callers that
   *  pass a real registry pass `remove`. */
  readonly remove?: (name: string) => unknown;
  /** Where a malformed sidecar answer is reported. Defaults to silence: this runs inside a turn. */
  readonly onError?: (message: string, error: unknown) => void;
}

/** Prefix every bridged tool so a name clash with a builtin is visible in the model's tool list
 *  rather than silently overwriting the builtin. A plugin is free to call its tool `read_file`;
 *  the page already has one, and the builtin must win. */
export const PLUGIN_TOOL_PREFIX = "plugin_";

/** Reduce a dispatch outcome to the string the model reads.
 *
 *  Why stringify `content` rather than passing the blocks through: the page's `ToolRunner` returns
 *  `unknown` and the loop `JSON.stringify`s it into one `role:"tool"` message. DSH's `content` is a
 *  list of blocks meant for a rich UI. Sending the blocks as JSON would show the model `[{"type":
 *  "text",...}]` instead of the text the tool rendered. Joining the text blocks reproduces exactly
 *  what the author's `output.render` decided the model should see — including bash exit-code anchors
 *  and stdout/stderr sectioning, which is the whole reason `render` exists. */
export function outcomeToText(outcome: PluginToolOutcome): string {
  if (outcome.kind === "ok") {
    const parts: string[] = [];
    for (const block of outcome.content) {
      if (typeof block.text === "string" && block.text !== "") parts.push(block.text);
    }
    // No text block at all: fall back to the raw value so the model at least sees the payload
    // instead of an empty string (which reads as "the tool succeeded and said nothing").
    if (parts.length === 0) return stringifyValue(outcome.value);
    return parts.join("\n");
  }
  if (outcome.kind === "deny") {
    return "已拒绝：" + (outcome.reason === "" ? "插件未给理由" : outcome.reason);
  }
  if (outcome.kind === "ask") {
    return "需要审批：" + (typeof outcome.reason === "string" && outcome.reason !== "" ? outcome.reason : "插件请求人工确认");
  }
  return "已取消";
}

/** JSON with a guard: `undefined` and circular values must not throw inside a tool body. */
function stringifyValue(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    const out = JSON.stringify(value);
    return typeof out === "string" ? out : String(value);
  } catch (e) {
    return String(value);
  }
}

export function createPluginToolBridge(options: PluginToolsOptions): PluginToolBridge {
  const registry = options.registry;
  const remove = options.remove;
  const onError = options.onError === undefined ? () => {} : options.onError;
  /** name → whether this bridge defined it. Only names we own are ever retracted. */
  const defined = new Map<string, true>();

  function registerOne(schema: PluginToolSchema): string {
    const pageName = PLUGIN_TOOL_PREFIX + schema.name;
    // The bridge's own name is accepted only if it declares it. `plugin_x` from a plugin called
    // `x` and from a plugin that literally named its tool `plugin_x` collide — a Map set means the
    // last one wins, which is the same rule the page registry already applies to any duplicate.
    registry.define({
      name: pageName,
      description: schema.description,
      parameters: schema.parameters,
      run: async (args) => {
        let outcome: PluginToolOutcome;
        try {
          outcome = await options.transport.invoke(schema.name, args);
        } catch (e) {
          // A transport failure is reported as text, not thrown: a thrown tool error reaches the
          // model as `{error}` with no explanation, and the model's best response is to retry the
          // same call. Text telling it the sidecar is unreachable lets it choose something else.
          return "插件工具不可用：" + ((e && e.message) || String(e));
        }
        return outcomeToText(outcome);
      },
    });
    defined.set(pageName, true);
    return pageName;
  }

  return {
    async refresh() {
      const list = await options.transport.list();
      const fresh = new Set<string>();
      const out: string[] = [];
      for (const schema of list.tools) {
        if (typeof schema.name !== "string" || schema.name === "") {
          onError("plugins/tools: 条目缺少 name，已跳过", schema);
          continue;
        }
        const pageName = registerOne(schema);
        fresh.add(pageName);
        out.push(pageName);
      }
      // Retract what this bridge defined in an earlier refresh and the host no longer lists. Only
      // OUR names: a builtin or another bundle's tool is not ours to remove.
      for (const pageName of [...defined.keys()]) {
        if (fresh.has(pageName)) continue;
        defined.delete(pageName);
        if (remove !== undefined) {
          try { remove(pageName); } catch (e) { onError("plugins/tools: 撤销 " + pageName + " 失败", e); }
        }
      }
      return out;
    },
    dispose() {
      for (const pageName of [...defined.keys()]) {
        defined.delete(pageName);
        if (remove !== undefined) {
          try { remove(pageName); } catch (e) { onError("plugins/tools: 撤销 " + pageName + " 失败", e); }
        }
      }
    },
    names() {
      return [...defined.keys()];
    },
  };
}

// ── The real transport ────────────────────────────────────────────────────────────────────────
//
// Kept at the bottom and separate: everything above is policy and shape, this is the only code that
// opens a socket. It uses the page's global `fetch`, which `tooling/l0/wiring/auth.ts` has already
// wrapped to attach the Bearer token for any `/api/` URL — that is why both endpoints live under
// `/api/` (see services/auth/token.ts: a token is only added to `/api/` and `/sync`).
//
// `keepalive: false` and no cache: a tool list changes as plugins come and go, and a cached 304
// would leave the model with a tool that no longer exists.

export interface FetchTransportOptions {
  /** Origin prefix. Empty for the page (same origin); a full base URL in tests. */
  readonly base?: string;
  /** Injected for tests. Defaults to the global fetch. */
  readonly fetchImpl?: (url: string, init?: Readonly<Record<string, unknown>>) => Promise<{ readonly ok: boolean; readonly status: number; json(): Promise<unknown> }>;
}

export function createFetchTransport(options: FetchTransportOptions = {}): PluginToolTransport {
  const base = options.base === undefined ? "" : options.base;
  const doFetch = options.fetchImpl === undefined
    ? (url: string, init?: Readonly<Record<string, unknown>>) => globalThis.fetch(url, init)
    : options.fetchImpl;

  async function jsonOrThrow(response: { readonly ok: boolean; readonly status: number; json(): Promise<unknown> }, what: string): Promise<unknown> {
    if (!response.ok) throw new Error(what + "：HTTP " + response.status);
    try {
      return await response.json();
    } catch (e) {
      throw new Error(what + "：响应不是合法 JSON");
    }
  }

  return {
    async list() {
      const raw = await jsonOrThrow(
        await doFetch(base + "/api/plugins/tools", { method: "GET", credentials: "same-origin", cache: "no-store" }),
        "拉取插件工具清单",
      );
      // Shape-check rather than trust: the sidecar is ours, but a `--no-plugins` run answers a
      // different shape, and a silent `undefined.tools` in a turn is much harder to read than this.
      if (typeof raw !== "object" || raw === null) throw new Error("插件工具清单不是对象");
      const tools = Reflect.get(raw, "tools");
      if (!Array.isArray(tools)) throw new Error("插件工具清单缺少 tools 数组");
      const parsed: PluginToolSchema[] = [];
      for (const item of tools) {
        if (typeof item !== "object" || item === null) continue;
        const name = Reflect.get(item, "name");
        if (typeof name !== "string" || name === "") continue;
        const description = Reflect.get(item, "description");
        const parameters = Reflect.get(item, "parameters");
        parsed.push({
          name: name,
          description: typeof description === "string" ? description : "",
          parameters: typeof parameters === "object" && parameters !== null && !Array.isArray(parameters)
            ? Object.fromEntries(Object.entries(parameters))
            : { type: "object", properties: {} },
        });
      }
      return { v: 1, tools: parsed };
    },

    async invoke(name, args) {
      const raw = await jsonOrThrow(
        await doFetch(base + "/api/plugins/tools/" + encodeURIComponent(name), {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ arguments: args }),
        }),
        "执行插件工具 " + name,
      );
      return parseOutcome(raw, name);
    },
  };
}

/** Narrow the sidecar's answer into a PluginToolOutcome. Unknown shapes become a denial naming the
 *  value — fail-closed, the same rule the sidecar applies to a plugin's malformed decision. */
export function parseOutcome(raw: unknown, name: string): PluginToolOutcome {
  if (typeof raw !== "object" || raw === null) {
    return { kind: "deny", reason: "插件工具 " + name + " 返回了非对象结果" };
  }
  const kind = Reflect.get(raw, "kind");
  if (kind === "ok") {
    const content: { type: string; text?: string }[] = [];
    const blocks = Reflect.get(raw, "content");
    if (Array.isArray(blocks)) {
      for (const block of blocks) {
        if (typeof block !== "object" || block === null) continue;
        const type = Reflect.get(block, "type");
        const text = Reflect.get(block, "text");
        content.push({ type: typeof type === "string" ? type : "text", text: typeof text === "string" ? text : undefined });
      }
    }
    return { kind: "ok", content: content, value: Reflect.get(raw, "value") };
  }
  if (kind === "deny") {
    const reason = Reflect.get(raw, "reason");
    return { kind: "deny", reason: typeof reason === "string" ? reason : "插件未给理由", info: Reflect.get(raw, "info") };
  }
  if (kind === "ask") {
    const reason = Reflect.get(raw, "reason");
    const display = Reflect.get(raw, "displayReason");
    return {
      kind: "ask",
      reason: typeof reason === "string" ? reason : undefined,
      displayReason: isStringRecord(display) ? display : undefined,
    };
  }
  if (kind === "cancel") return { kind: "cancel" };
  return { kind: "deny", reason: "插件工具 " + name + " 返回了未知结果：" + String(kind) };
}

function isStringRecord(value: unknown): value is Readonly<Record<string, string>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  for (const key of Object.keys(value)) {
    if (typeof Reflect.get(value, key) !== "string") return false;
  }
  return true;
}

// ── The one call a turn makes ────────────────────────────────────────────────────────────────
//
// `installPluginTools` is what `services/chat/app/agent.ts` calls, and the whole reason it is HERE
// rather than there: app.js runs 21 lines under its own ratchet (test/app-ratchet.test.mjs), and
// this is thirty lines of failure handling that belong with the bridge it wraps, not in the chat
// orchestration root. The turn ends up with one guarded call.
//
// It NEVER throws. Every reason the bridge can be unavailable — a sidecar that is down, a
// `--no-plugins` run, a page whose boot line predates this artifact, a host without the endpoint —
// means "no plugin tools this turn", which is exactly the state before this feature existed. The
// error goes to the console rather than to the user: the chat works, and a toast about a subsystem
// they never configured would be noise.
//
// Call it BEFORE the turn compiles its tool pipeline (turn.ts), for the same reason char-memory's
// `defineTools` sits there: a tool defined after `toolRuntimeSvc.create` bypasses pre/post and quota
// accounting, so a plugin tool registered late would be the one kind of tool with no accounting.

/** The `window.pluginTools` facade this module publishes (see tooling/l0/wiring/plugin-tools.ts).
 *
 *  `install(registry)` is the ONE call a turn makes. Binding it here rather than making the caller
 *  thread the facade back in keeps `services/chat/app/agent.ts` to a single line — that slice runs
 *  21 lines under its ratchet, and this subsystem is not chat-domain glue. */
export interface PluginToolsFacade {
  readonly v: number;
  /** Pull the list and define page tools. Never throws; an unavailable bridge yields `names: []`. */
  install(registry: unknown): Promise<InstallResult>;
  narrowRegistry: typeof narrowRegistry;
  createPluginToolBridge: typeof createPluginToolBridge;
  createFetchTransport: typeof createFetchTransport;
}

export interface InstallResult {
  readonly names: readonly string[];
}

export interface FacadeOptions {
  /** Transport override. Unset = the real fetch (page); a test passes a fake. */
  readonly transport?: PluginToolTransport;
  readonly onLog?: (message: string) => void;
}

/** The two members the chat root reads off `window.pluginTools`. Deliberately minimal: the root
 *  calls `install` and nothing else, and a narrower interface is a narrower thing to keep in sync. */
export interface PluginToolsPort {
  readonly v: number;
  install(registry: unknown): Promise<{ readonly names: readonly string[] }>;
}

/** Narrow `window.pluginTools`. Returns undefined when the artifact is absent or shaped wrong, which
 *  the caller treats as "no plugin tools this turn" — the same state as before this feature. */
export function asPluginToolsPort(value: unknown): PluginToolsPort | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const version = Reflect.get(value, "v");
  const install = Reflect.get(value, "install");
  if (typeof version !== "number" || typeof install !== "function") return undefined;
  return {
    v: version,
    install: (registry: unknown) => Promise.resolve(Reflect.apply(install, value, [registry])).then(asInstallResult),
  };
}

/** Validate a facade's answer so a malformed one cannot make the caller read `.names` of undefined. */
function asInstallResult(value: unknown): { readonly names: readonly string[] } {
  if (typeof value !== "object" || value === null) return { names: [] };
  const names = Reflect.get(value, "names");
  if (!Array.isArray(names)) return { names: [] };
  const out: string[] = [];
  for (const name of names) {
    if (typeof name === "string") out.push(name);
  }
  return { names: out };
}

/** Bind the facade. Separate from the internals so the wiring file stays a literal publisher. */
export function createPluginToolsFacade(options: FacadeOptions = {}): PluginToolsFacade {
  const onLog = options.onLog === undefined ? () => {} : options.onLog;
  return {
    v: 1,
    install: (registry) => installOne(registry, options.transport, onLog),
    narrowRegistry: narrowRegistry,
    createPluginToolBridge: createPluginToolBridge,
    createFetchTransport: createFetchTransport,
  };
}

/** The whole install path, with every failure collapsed to "no plugin tools this turn".
 *
 *  NEVER throws. A sidecar that is down, a `--no-plugins` run, a page whose boot line predates this
 *  artifact, a host without the endpoint — all of them mean "no plugin tools", which is exactly the
 *  state before this feature existed. The error goes to the console rather than to the user: the
 *  chat works, and a toast about a subsystem they never configured would be noise. */
async function installOne(
  registry: unknown,
  transportOverride: PluginToolTransport | undefined,
  log: (message: string) => void,
): Promise<InstallResult> {
  const target = narrowRegistry(registry);
  if (target === null) return { names: [] };
  const remove = target.remove;
  const bridge = createPluginToolBridge({
    transport: transportOverride === undefined ? createFetchTransport() : transportOverride,
    registry: target,
    remove: remove === null ? undefined : remove,
    onError: (message, error) => log("[plugin-tools] " + message + " " + describeError(error)),
  });
  try {
    const names = await bridge.refresh();
    if (names.length > 0) log("[plugin-tools] 已接入 " + names.length + " 个插件工具：" + names.join(", "));
    return { names: names };
  } catch (e) {
    log("[plugin-tools] 插件工具未接入（本轮按无插件工具继续）：" + describeError(e));
    return { names: [] };
  }
}

/** One-line error text: the console is the only place this subsystem reports to, and an `Error`
 *  stringified by hand reads worse than its message. */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) || String(error);
  } catch (e) {
    return String(error);
  }
}
