// services/plugin/host-tools.ts — the `tools` host service a Cordis plugin injects.
//
// WHY THIS SERVICE EXISTS
//
// It is the single biggest reason a real DSH plugin cannot run on a bare host, and the one capability
// gap that is OURS rather than the plugin's: three of the seven packages sampled on 2026-12-05 inject
// it, and none of them loads without it.
//
//   dsh-ops 0.5.7          ~20 `ops_*` tools via register, plus guard and restrict
//   dsh-windows-mcp 0.2.19  2 tools + a guard that vetoes the bridged `mcp__windows__*` set
//   dsh-perm-gate 5.10.4    no registration at all — it OBSERVES every call through the
//                           `tools/pre-execute` waterfall and answers allow/deny/ask/cancel
//
// Measured: before this file existed, dsh-perm-gate 5.10.4 sat at `pending` with
// `missing: ["tools"]`. Everything else about it loaded. With this service it reaches `active` with
// 14 HTTP routes registered.
//
// THE CONTRACT IS TAKEN FROM THE HOST'S OWN IMPLEMENTATION, NOT FROM THE CALLERS
//
// All of this was read out of `@deepseek-ai/dsh-tools@0.2.3-alpha.4` (installed as a transitive peer
// while mounting dsh-connect-workbuddy) and cross-checked against the three callers above. Three
// things in the first draft of this file were WRONG, and each one would have produced a silent,
// plausible-looking failure:
//
//   1. THE ORDER. Real dispatch is
//          pre-execute waterfall → (ask → approval) → guard → body
//      (`shared-*.js:1476-1490`). The first draft ran guard before the waterfall, so a permission
//      gate's deny would still have run every guard, and the `ask` branch would have bypassed guards
//      entirely.
//   2. `restrict` IS NOT ON THE DISPATCH PATH. It filters the MODEL-VISIBLE tool list
//      (`dsh-windows-mcp/lib/index.js:752-757`: "keeps the bridged schemas out of the model-facing
//      tool list"), while `guard` is "a synchronous global veto inside dispatch, so a model that
//      remembers the names from history still cannot execute them". Putting restrict first in the
//      dispatch chain conflated the two — and hid the fact that this host must ALSO keep denied
//      names out of the schema list.
//   3. `output.render` IS REQUIRED. `assertToolDefinition` throws a TypeError without it
//      (`shared-*.js:693-702`), and `render` returns the `ContentBlock[]` the MODEL reads — it is not
//      decoration. Skipping it (or JSON-stringifying the value instead) loses `ops_bash`'s
//      stdout/stderr sections and exit-code anchors, so a model's read of a failed command degrades.
//
// THREE DECISIONS THAT ARE OURS, STATED SO THEY ARE NOT MISTAKEN FOR THE CONTRACT
//
//   · `destructive` / `annotations` on a registration are accepted but not part of the DSH contract
//     (the sub-agent's source sweep found no real caller). They are mapped onto the main app's own
//     `destructive` gate, which is a strictly additional safety check.
//   · The main app's `ToolRegistry` is the consumer. DSH's `{execute, output}` is mapped onto the
//     app's `{run}`, and `output.render` is applied to produce the text the app's UI shows. That
//     mapping is this file's whole reason to exist: two registries would mean a plugin's tool is
//     invisible to the agent loop.
//   · `restrict` denies BOTH the schema projection and dispatch. Real DSH relies on guard for the
//     second half; doing both here is stricter and is what a user who flipped a switch expects.
//
// @module services/plugin/host-tools

/** A JSON-Schema object as both ecosystems spell it. Kept as a plain record: neither side may import
 *  the other's schema type, and the value is passed through untouched. */
export type ToolParameters = Readonly<Record<string, unknown>>;

/** One content block, as `output.render` returns them (`contracts.d.ts:16-23`). The model reads
 *  these, so a renderer's formatting matters and must not be replaced with JSON. */
export interface ToolContentBlock {
  readonly type: string;
  readonly text?: string;
}

/** A grant/denial with a structured payload, as `ToolGuard` may return it. */
export interface ToolGuardDenial {
  readonly reason: string;
  readonly info?: unknown;
}

/** One tool as a DSH plugin declares it. Every field below appears in the three sampled packages. */
export interface DshToolSpec {
  readonly name: string;
  readonly description?: string;
  readonly parameters?: ToolParameters;
  /** REQUIRED by the real registry. `render` produces the blocks the model reads. */
  readonly output?: {
    readonly schema?: ToolParameters;
    readonly render?: (args: unknown, value: unknown) => readonly ToolContentBlock[];
    readonly presentationMeta?: (args: unknown, value: unknown) => unknown;
  };
  /** The body. `exec` carries the per-call context (see DshToolExec). */
  readonly execute?: (args: Record<string, unknown>, exec?: DshToolExec) => unknown;
  /** Not a DSH field; mapped onto the main app's own destructive gate. */
  readonly destructive?: boolean;
  readonly annotations?: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
  readonly isConcurrencySafe?: boolean;
}

/**
 * What a plugin's `execute` receives as its second argument.
 *
 * FIELD NAMES ARE LOAD-BEARING. The argument bag is `arguments`, NOT `args`: dsh-perm-gate REWRITES
 * it mid-flight to sandbox a shell command
 * (`dsh-perm-gate/lib/index.js:219-227`: `exec.arguments = { ...exec.arguments, command: ... }`).
 * A host that froze the object or named it `args` would break that rewrite silently. `sessionId` and
 * `cwd` are read defensively by perm-gate (direct field first, then `agent.session.*`), so both
 * spellings are populated here.
 */
export interface DshToolExec {
  readonly name?: string;
  /** MUTABLE on purpose: a pre-execute listener may rewrite it. */
  arguments?: Record<string, unknown>;
  readonly agent?: unknown;
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly signal?: unknown;
  readonly callId?: string;
  /** The live registry, which dsh-windows-mcp reads to report which tools are present. */
  readonly tools?: unknown;
}

/** What a pre-execute listener may answer. All four kinds occur in real packages. */
export type PreToolDecision =
  | { readonly kind: "allow" }
  | { readonly kind: "deny"; readonly reason: string; readonly info?: unknown }
  | { readonly kind: "cancel" }
  | { readonly kind: "ask"; readonly reason?: string; readonly displayReason?: Readonly<Record<string, string>> };

/** A guard's return: `undefined` allows, anything else denies. A string is the reason; an object may
 *  carry `info`. Both shapes occur in real packages. */
export type ToolGuard = (exec: DshToolExec) => string | ToolGuardDenial | undefined;

/** `next` continues the chain. A listener that returns without calling it still decides — see the
 *  waterfall note in `dispatch`. */
export type ToolNext = () => Promise<PreToolDecision>;

export interface HostTools {
  readonly v: 1;
  register(spec: DshToolSpec): () => void;
  guard(fn: ToolGuard): () => void;
  restrict(spec: { readonly allow?: readonly string[]; readonly deny?: readonly string[] }): () => void;
  /** Registered tools, MINUS the ones a live restriction hides. This is the model-facing view. */
  list(): readonly { readonly name: string; readonly description: string }[];
  /** The schema projection. `schemas` and `definitions` are two names for it across DSH lines
   *  (0.2.2 uses `definitions`, 0.2.3 renamed it), and real packages probe BOTH — dsh-windows-mcp
   *  tries `definitions` then `schemas` (`index.js:493`), while dsh-ops' official-tool-hiding
   *  requires `schemas` to be present (`official-tool-hiding.js:30`). Providing both is what makes
   *  either probe succeed instead of silently degrading the plugin's UI. */
  schemas(): readonly { readonly name: string; readonly description: string; readonly parameters: ToolParameters }[];
  definitions(scope?: unknown, toolSet?: unknown): readonly { readonly name: string; readonly description: string; readonly parameters: ToolParameters }[];
  /** One tool by name regardless of restriction. `scope` is accepted and ignored: this host has one
   *  registry, and the callers pass an agent only to ask "is it there". */
  get(name: string, scope?: unknown): DshToolSpec | undefined;
  /** Whether a name may be dispatched at all (registered, not restricted). */
  executable(name: string, agent?: unknown, toolSet?: unknown): boolean;
  /**
   * What one scope can see and restrict.
   *
   * WHY THIS EXISTS — it is a PERMISSION CORRECTNESS issue, not a convenience:
   * dsh-ops' session-shells.js:318 guards its whole restrict branch with
   *     if (!tools?.view?.(agent)?.restrictableNames?.has?.(BASH_TOOL)) continue;
   * so when `view` is absent the `?.` chain yields undefined, `!undefined` is true, and the branch
   * is SKIPPED. The result is not a crash — it is `ops_bash` staying visible to an agent that was
   * supposed to lose it. Silent loss of a permission tightening is worse than an exception.
   *
   * Three-level fallback copied from dsh-windows-mcp (`index.js:826-831`): use view(), else derive
   * the names from the schema projection, else null. Null tells the caller "cannot answer", which is
   * the one honest alternative.
   */
  view(scope?: unknown): { readonly visible: readonly string[]; readonly knownNames: ReadonlySet<string>; readonly restrictableNames: ReadonlySet<string> } | null;
  size(): number;
  /**
   * Run the REAL dispatch order and then the body:
   *   restrict → pre-execute waterfall → guards → execute → render
   * Returns the decision/`{kind:"ok", content}` shape the caller reports.
   */
  dispatch(name: string, args: Record<string, unknown>, exec?: DshToolExec): Promise<unknown>;
}

export interface ToolsOptions {
  /** The app's real registration hook. Absent = keep our own list (read-back still works). */
  readonly register?: (definition: {
    readonly name: string;
    readonly description: string;
    readonly parameters: ToolParameters;
    readonly run: (args: Record<string, unknown>, context: Record<string, unknown>) => unknown;
    readonly destructive: boolean;
  }) => (() => void) | void;
  /**
   * The waterfall a plugin subscribes to through `ctx.on("tools/pre-execute", …)`. Supplying it is
   * what lets a permission gate see and refuse calls. Receiver signature:
   *   (event, exec, next) => Promise<PreToolDecision | undefined>
   * Returning `undefined` means "this chain has no opinion" and is treated as `allow`, NOT as a
   * denial: a Cordis waterfall listener that forgets to call `next()` would otherwise veto the tail
   * (dsh-windows-mcp documents that exact crash at `index.js:940-948`).
   */
  readonly waterfall?: (event: string, exec: DshToolExec, next: ToolNext) => Promise<PreToolDecision | undefined>;
  readonly onError?: (name: string, error: unknown) => void;
}

/** A tool body's result, after the renderer has produced the model-visible blocks. */
export interface ToolOutcome {
  readonly kind: "ok";
  readonly content: readonly ToolContentBlock[];
  readonly value: unknown;
}

/**
 * Adapt a Cordis event bus into the `waterfall` hook this service wants.
 *
 * Why this exists as a named export instead of a closure each caller writes: the event name is a
 * contract (`tools/pre-execute`), and the "no subscriber = allow" rule has to match the one
 * `dispatch` already applies to `undefined`. Two hand-written adapters would drift, and the drift
 * is invisible — a wrong event name means the permission gate is simply never consulted, which
 * looks exactly like a gate that approved everything.
 *
 * The bus's `waterfall` already gives the needed semantics: each listener may answer or call
 * `next()`; no listener means the tail runs. The tail here is "allow", which is why an install
 * with no permission plugin behaves as it did before this hook existed.
 */
export function waterfallFromBus(bus: {
  waterfall(event: string, args: readonly unknown[], tail: () => Promise<unknown>): Promise<unknown>;
}): (event: string, exec: DshToolExec, next: ToolNext) => Promise<PreToolDecision | undefined> {
  return async function waterfall(event, exec, next) {
    const produced = await bus.waterfall(event, [exec], async () => next());
    // The bus returns whatever the chain produced. `undefined` stays `undefined` — that is the
    // "no opinion" value dispatch treats as allow, and collapsing it to `{kind:"allow"}` here would
    // hide the difference between "nobody looked" and "someone said yes".
    return asDecision(produced);
  };
}

/** Narrow an untyped bus/plugin answer into a PreToolDecision, rejecting garbage.
 *
 *  A permission plugin is third-party code; a malformed answer must not be silently coerced into
 *  `allow` (fail-open) or into a crash the host cannot attribute. Unknown shapes become an explicit
 *  denial naming the value, which is the one outcome that both stops the call and says why.
 *
 *  Built as a type PREDICATE rather than a cast on purpose: `as` here would be an escape-ratchet
 *  entry, and re-reading the fields into a new object is also the only way to guarantee the value
 *  handed to dispatch has exactly the fields dispatch reads. */
function asDecision(value: unknown): PreToolDecision | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null) {
    return { kind: "deny", reason: "tools/pre-execute 返回了非对象决策：" + String(value) };
  }
  const kind = Reflect.get(value, "kind");
  if (kind === "allow") return { kind: "allow" };
  if (kind === "cancel") return { kind: "cancel" };
  if (kind === "deny") {
    const reason = Reflect.get(value, "reason");
    const info = Reflect.get(value, "info");
    return { kind: "deny", reason: typeof reason === "string" ? reason : "tools/pre-execute 拒绝（未给理由）", info: info };
  }
  if (kind === "ask") {
    const reason = Reflect.get(value, "reason");
    const display = Reflect.get(value, "displayReason");
    return {
      kind: "ask",
      reason: typeof reason === "string" ? reason : undefined,
      displayReason: isStringRecord(display) ? display : undefined,
    };
  }
  return { kind: "deny", reason: "tools/pre-execute 返回了未知决策：" + String(kind) };
}

/** `displayReason` is a language→text table on every real package (perm-gate maps zh/en). A plain
 *  string there is a shape bug worth dropping, not worth crashing on. */
function isStringRecord(value: unknown): value is Readonly<Record<string, string>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  for (const key of Object.keys(value)) {
    if (typeof Reflect.get(value, key) !== "string") return false;
  }
  return true;
}

export function createHostTools(options: ToolsOptions = {}): HostTools {
  const tools = new Map<string, DshToolSpec>();
  const unregisterFns = new Map<string, () => void>();
  const guards: ToolGuard[] = [];
  /** Live restrictions, in registration order. A disposer removes its own entry. */
  const restrictions: Array<{ allow: ReadonlySet<string> | null; deny: ReadonlySet<string> }> = [];
  const onError = options.onError === undefined ? () => {} : options.onError;

  /** Is this name hidden by any live restriction? `allow` is a whitelist for INHERITED tools; every
   *  tool this service registered is treated as one namespace, so `allow` filters the whole list. */
  function hiddenByRestriction(name: string): boolean {
    for (const rule of restrictions) {
      if (rule.deny.has(name)) return true;
      if (rule.allow !== null && !rule.allow.has(name)) return true;
    }
    return false;
  }

  /** Render a body's return value into the content blocks the model reads.
   *
   *  This is where `output.render` is honoured, and WHY it must be: the renderer is what turns a
   *  command result into stdout/stderr sections with exit-code anchors. Falling back to
   *  `JSON.stringify` is only for a tool that declared no renderer at all (which the real registry
   *  refuses; we accept it so a hand-written tool still works, with a text block that is at least
   *  readable). */
  function renderOf(spec: DshToolSpec, args: Record<string, unknown>, value: unknown): readonly ToolContentBlock[] {
    const render = spec.output === undefined ? undefined : spec.output.render;
    if (typeof render === "function") {
      try {
        const blocks = render(args, value);
        if (Array.isArray(blocks) && blocks.length > 0) {
          const out: ToolContentBlock[] = [];
          for (const block of blocks) {
            if (typeof block !== "object" || block === null) continue;
            const record: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(block));
            const type = typeof record["type"] === "string" ? record["type"] : "text";
            const text = typeof record["text"] === "string" ? record["text"] : undefined;
            out.push(text === undefined ? { type: type } : { type: type, text: text });
          }
          if (out.length > 0) return out;
        }
      } catch (e) {
        // A broken renderer must not swallow the result: the model still needs an answer, and the
        // error is reported where the host logs plugin failures.
        onError(spec.name + ":render", e);
      }
    }
    const text = typeof value === "string" ? value : JSON.stringify(value === undefined ? null : value, null, 2);
    return [{ type: "text", text: text }];
  }

  /** Map one DSH spec onto the app's definition shape and hand it to the registry. */
  function defineInApp(spec: DshToolSpec): (() => void) | null {
    if (options.register === undefined) return null;
    const execute = spec.execute;
    if (typeof execute !== "function") return null;
    const created = options.register({
      name: spec.name,
      description: typeof spec.description === "string" ? spec.description : "",
      parameters: spec.parameters === undefined ? { type: "object", properties: {} } : spec.parameters,
      run(args, context) {
        // `arguments` (not `args`) is the field name a real plugin rewrites; see DshToolExec.
        const exec: DshToolExec = {
          name: spec.name,
          arguments: args,
          agent: context["agent"],
          sessionId: typeof context["sessionId"] === "string" ? context["sessionId"] : undefined,
          cwd: typeof context["cwd"] === "string" ? context["cwd"] : undefined,
          signal: context["signal"],
          tools: { list: () => self.list(), get: (n: string) => self.get(n), size: () => self.size() },
        };
        return execute(args, exec);
      },
      destructive: spec.destructive === true,
    });
    return typeof created === "function" ? created : null;
  }

  const self: HostTools = {
    v: 1,

    register(spec) {
      if (typeof spec !== "object" || spec === null) throw new Error("tools.register: 定义必须是对象");
      if (typeof spec.name !== "string" || spec.name === "") throw new Error("tools.register: name 必须是非空字符串");
      if (typeof spec.execute !== "function") throw new Error("tools.register: " + spec.name + " 必须有 execute 函数");
      // The real registry refuses a definition without a renderer (`shared-*.js:693-702`). We accept
      // it (a hand-written tool with no renderer still produces readable text) but SAY so, because
      // the difference shows up as a model reading raw JSON.
      if (spec.output === undefined || typeof spec.output.render !== "function") {
        // Loud enough to find in a log, quiet enough not to fail a mount: the real DSH would reject
        // this outright, so a plugin shipping such a definition is already suspect. The message says
        // "render" explicitly because that is the word a reader greps for.
        onError(spec.name, new Error("tools.register: " + spec.name + " 缺少 output.render（真实 DSH 会拒绝注册这个工具）"));
      }
      const previous = unregisterFns.get(spec.name);
      if (previous !== undefined) {
        try {
          previous();
        } catch (e) {
          // A stale removal that fails is not a reason to refuse the new registration.
        }
        unregisterFns.delete(spec.name);
      }
      tools.set(spec.name, spec);
      const undo = defineInApp(spec);
      if (undo !== null) unregisterFns.set(spec.name, undo);
      let live = true;
      return () => {
        if (!live) return;
        live = false;
        if (tools.get(spec.name) === spec) tools.delete(spec.name);
        const undoFn = unregisterFns.get(spec.name);
        if (undoFn !== undefined) {
          unregisterFns.delete(spec.name);
          try {
            undoFn();
          } catch (e) {
            // Removing a tool the registry already dropped is not an error.
          }
        }
      };
    },

    guard(fn) {
      if (typeof fn !== "function") throw new Error("tools.guard: 必须是函数");
      guards.push(fn);
      let live = true;
      return () => {
        if (!live) return;
        live = false;
        const i = guards.indexOf(fn);
        if (i >= 0) guards.splice(i, 1);
      };
    },

    restrict(spec) {
      // An empty filter is a caller bug, not a no-op: the real API throws (`index.js:576`). We accept
      // it but report, because throwing from inside a plugin's settings toggle would surface as a
      // broken switch rather than as a rejected configuration.
      const allow = spec === null || typeof spec !== "object" || !Array.isArray(spec.allow)
        ? null
        : new Set(spec.allow.filter((n): n is string => typeof n === "string"));
      const deny = spec === null || typeof spec !== "object" || !Array.isArray(spec.deny)
        ? new Set<string>()
        : new Set(spec.deny.filter((n): n is string => typeof n === "string"));
      if (allow === null && deny.size === 0) {
        onError("restrict", new Error("restrict({}) 是无效配置：至少要给 allow 或 deny"));
      }
      const entry = { allow: allow, deny: deny };
      restrictions.push(entry);
      let live = true;
      return () => {
        if (!live) return;
        live = false;
        const i = restrictions.indexOf(entry);
        if (i >= 0) restrictions.splice(i, 1);
      };
    },

    list() {
      const out: Array<{ readonly name: string; readonly description: string }> = [];
      for (const [name, spec] of tools) {
        if (hiddenByRestriction(name)) continue;
        out.push({ name: name, description: typeof spec.description === "string" ? spec.description : "" });
      }
      out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return out;
    },

    get(name) {
      return tools.get(name);
    },

    executable(name, _agent, _toolSet) {
      return tools.has(name) && !hiddenByRestriction(name);
    },

    schemas() {
      const out: Array<{ readonly name: string; readonly description: string; readonly parameters: ToolParameters }> = [];
      for (const [name, spec] of tools) {
        if (hiddenByRestriction(name)) continue;
        out.push({
          name: name,
          description: typeof spec.description === "string" ? spec.description : "",
          parameters: spec.output === undefined || spec.output.schema === undefined
            ? (spec.parameters === undefined ? { type: "object", properties: {} } : spec.parameters)
            : spec.output.schema,
        });
      }
      out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return out;
    },

    definitions(_scope, _toolSet) {
      // Same projection as `schemas()`: the two names exist because DSH renamed the API, and a
      // package probes whichever spelling its version line knows.
      return self.schemas();
    },

    view(_scope) {
      // Level 1 (this host): the registry IS the scope, so the visible set is what list() reports.
      const visible = self.list().map((r) => r.name);
      if (visible.length === 0 && tools.size === 0) return null;
      // Level 2 fallback would be derived from the schema projection; here it is the same data, so
      // the set is built once. `knownNames` is every registered name (restricted or not) and
      // `restrictableNames` is what a restriction may name — the distinction dsh-ops relies on.
      const known = new Set<string>();
      const restrictable = new Set<string>();
      for (const [name] of tools) {
        known.add(name);
        if (!hiddenByRestriction(name)) restrictable.add(name);
      }
      return { visible: visible, knownNames: known, restrictableNames: restrictable };
    },

    size() {
      return tools.size;
    },

    async dispatch(name, args, exec) {
      // ── Layer 1: static restriction ────────────────────────────────────────────────────────
      // The real host keeps restricted names out of the SCHEMA list and relies on guards for
      // dispatch. Checking here too is stricter, which is what a switch that says "off" should mean.
      if (hiddenByRestriction(name)) {
        return { kind: "deny", reason: "工具 " + name + " 已被 restrict 隐藏" };
      }
      const spec = tools.get(name);
      if (spec === undefined || typeof spec.execute !== "function") {
        return { kind: "deny", reason: "没有这个工具：" + name };
      }
      // `arguments` is the field name a listener rewrites; the same object is handed to the body so a
      // sandbox rewrite of `command` reaches `execute`.
      const execInput: DshToolExec = { name: name, arguments: args, ...(exec === undefined ? {} : exec), tools: {
        list: () => self.list(), get: (n: string) => self.get(n), size: () => self.size(),
      } };

      // ── Layer 2: the pre-execute waterfall (FIRST, per the real dispatch order) ─────────────
      let decision: PreToolDecision;
      if (options.waterfall === undefined) {
        decision = { kind: "allow" };
      } else {
        const produced = await options.waterfall("tools/pre-execute", execInput, () => Promise.resolve({ kind: "allow" }));
        // `undefined` is "this chain has no opinion". Treating it as a denial is the crash
        // dsh-windows-mcp documents: a listener that forgets to call next() must not veto the tail.
        decision = produced === undefined ? { kind: "allow" } : produced;
      }
      if (decision.kind !== "allow") return decision;

      // ── Layer 3: guards (AFTER the waterfall, per `shared-*.js:1490`) ──────────────────────
      for (const guard of guards) {
        let verdict: string | ToolGuardDenial | undefined;
        try {
          verdict = guard(execInput);
        } catch (e) {
          onError(name, e);
          return { kind: "deny", reason: "guard 抛错：" + (e instanceof Error ? e.message : String(e)) };
        }
        // STRICTLY `undefined` means "no opinion". null/false/"" are values, and any value is the
        // verdict — a guard whose policy engine returned null must not open the gate.
        if (verdict !== undefined) {
          if (typeof verdict === "string") return { kind: "deny", reason: verdict };
          return verdict === null ? { kind: "deny", reason: "guard 返回 null" } : { kind: "deny", reason: verdict.reason, info: verdict.info };
        }
      }

      // ── Layer 4: the body, then its renderer ───────────────────────────────────────────────
      const value = await Promise.resolve(spec.execute === undefined ? undefined : spec.execute(execInput.arguments === undefined ? args : execInput.arguments, execInput));
      const outcome: ToolOutcome = { kind: "ok", content: renderOf(spec, execInput.arguments === undefined ? args : execInput.arguments, value), value: value };
      return outcome;
    },
  };
  return self;
}
