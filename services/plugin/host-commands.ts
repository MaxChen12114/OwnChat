// services/plugin/host-commands.ts — the `commands` host service a Cordis plugin injects.
//
// WHY THIS SERVICE EXISTS
//
// A Cordis plugin adds slash commands by calling
//
//   ctx.commands.register({ name: "pet", description: "...", input?: { hint: "..." }, handler })
//
// and expects a disposer. The handler signature, verified against dsh-pet 0.4.11's three commands,
// is `({ rawInput }) => { kind: "success" | "error", text }` — synchronous, string in, a verdict
// object out. Note what is NOT there: no async, no message injection, no direct access to a session.
// The plugin decides what a command means; the host only routes text to it and shows the text back.
//
// DESIGN CONSEQUENCE: a command that wants to talk to a model does so through ITS OWN effect
// (dsh-pet's /chat writes into its own state and the pet pipeline picks it up). That keeps this
// service free of any model/LLM dependency, which is why it can be built and tested independently
// of the `llm` service.
//
// NAME RULES: `/` + one word. The DSH contract registers bare names ("balance"), and the host
// renders the slash — so a name arriving with a leading "/" is normalized rather than rejected
// (the intent is unambiguous), while spaces/colons are rejected because they cannot be typed.
//
// DUPLICATES REJECT, DO NOT SHADOW: two plugins registering "chat" makes which one runs depend on
// load order, which is unauditable. Same-scope duplicates throw, mirroring the kernel's `provide`.
// Unregistering frees the name for a later registration (that is what a reload does).
//
// @module services/plugin/host-commands

/** What a plugin's handler receives: the raw argument text after the command name, untrimmed. */
export interface CommandInvocation {
  readonly rawInput: string;
  /** The full line the user typed, with the leading slash, for a handler that wants to re-parse. */
  readonly rawCommand: string;
  /** The command's own name (without slash). */
  readonly name: string;
}

/** The verdict a handler returns. Matches the DSH shape exactly; `kind` drives how the host shows it. */
export interface CommandResult {
  readonly kind: "success" | "error";
  readonly text: string;
}

/** One command as a plugin declares it. */
export interface CommandSpec {
  readonly name: string;
  readonly description: string;
  /** Optional argument hint shown by the host's command list, e.g. `[消息]（留空 = 碎碎念）`. */
  readonly input?: { readonly hint: string };
  readonly handler: (invocation: CommandInvocation) => CommandResult | Promise<CommandResult>;
}

/** What a plugin sees as `ctx.commands`. */
export interface HostCommands {
  readonly v: 1;
  /** Register a command; returns the disposer Cordis expects from a register call. */
  register(spec: CommandSpec): () => void;
  /** Look a command up by name (with or without a leading slash). */
  get(name: string): CommandSpec | null;
  /** Every live command, sorted by name — the shape a command palette renders. */
  list(): readonly { readonly name: string; readonly description: string; readonly hint: string }[];
  /** Parse `/name rest of line` into its parts. Null when the text is not a command or is unknown. */
  parse(line: string): { readonly spec: CommandSpec; readonly invocation: CommandInvocation } | null;
  /** Size, for tests and a status view. */
  size(): number;
}

/** Command names are one word: letters, digits, dash, underscore. Anything else cannot be typed. */
const NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/i;

function normalizeName(raw: string): string | null {
  let name = raw.trim();
  if (name.charAt(0) === "/") name = name.slice(1);
  return NAME_RE.test(name) ? name : null;
}

export function createHostCommands(): HostCommands {
  const live = new Map<string, CommandSpec>();

  return {
    v: 1,
    register(spec) {
      const name = normalizeName(String(spec.name === undefined ? "" : spec.name));
      if (name === null) {
        throw new Error("commands.register: 非法命令名 " + JSON.stringify(spec.name) + "（/ 后只能是一个词：字母数字下划线短横，≤32 字符）");
      }
      if (typeof spec.handler !== "function") {
        throw new Error("commands.register: handler 必须是函数（" + name + "）");
      }
      if (live.has(name)) {
        // Reject rather than shadow: which implementation runs would otherwise depend on load
        // order, and a user typing /chat would get a different plugin depending on the day.
        throw new Error("commands.register: 命令重名 " + JSON.stringify(name) + "（已由另一个插件注册；重名不覆盖）");
      }
      const stored: CommandSpec = {
        name: name,
        description: typeof spec.description === "string" ? spec.description : "",
        input: spec.input !== undefined && typeof spec.input.hint === "string" ? { hint: spec.input.hint } : undefined,
        handler: spec.handler,
      };
      live.set(name, stored);
      let alive = true;
      return () => {
        // Idempotent, and identity-checked: if the slot was somehow replaced, disposing this
        // registration must not delete the replacement.
        if (!alive) return;
        alive = false;
        if (live.get(name) === stored) live.delete(name);
      };
    },
    get(name) {
      const normalized = normalizeName(String(name));
      return normalized === null ? null : live.get(normalized) || null;
    },
    list() {
      return [...live.values()]
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map((c) => ({ name: c.name, description: c.description, hint: c.input === undefined ? "" : c.input.hint }));
    },
    parse(line) {
      const text = String(line);
      // A command line starts at the very beginning: `/pet cat`. Leading whitespace is allowed
      // because message inputs often arrive padded, but the slash must come first after it.
      const m = /^\s*\/([A-Za-z][A-Za-z0-9_-]*)(?:\s+([\s\S]*))?$/.exec(text);
      if (m === null) return null;
      const spec = live.get(m[1]);
      if (spec === undefined) return null;
      return {
        spec: spec,
        invocation: {
          rawInput: m[2] === undefined ? "" : m[2],
          rawCommand: text.trim(),
          name: m[1],
        },
      };
    },
    size() {
      return live.size;
    },
  };
}

/**
 * Run a command handler and normalize whatever it did into a CommandResult.
 *
 * Why normalize instead of trusting the return value: the handler's declared type is
 * `CommandResult | Promise<CommandResult>`, but a plugin compiled against a looser DSH type may
 * return `undefined` or a bare string. The host must not crash on that — a command that returns
 * nothing should read as "done, nothing to say", not as a 500.
 */
export async function runCommand(
  spec: CommandSpec,
  invocation: CommandInvocation,
): Promise<CommandResult> {
  try {
    const result: unknown = await spec.handler(invocation);
    if (typeof result === "string") return { kind: "success", text: result };
    if (isResultLike(result)) {
      return { kind: result.kind === "error" ? "error" : "success", text: result.text };
    }
    return { kind: "success", text: "" };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { kind: "error", text: "/" + spec.name + " 执行失败：" + message };
  }
}

/** Structural guard for the loose return shape. A `text` is the only required part; a missing or
 *  unrecognised `kind` reads as success, which is what "the command ran" means. */
function isResultLike(v: unknown): v is { readonly kind?: unknown; readonly text: string } {
  if (!isRecord(v)) return false;
  return typeof v["text"] === "string";
}

/** Same lineage as the trust gate's helper: a type guard, not an assertion. */
function isRecord(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
