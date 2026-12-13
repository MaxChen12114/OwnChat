/**
 * The gateway's agent middleware point: what changes a request on its way in and its reply on
 * the way back. Transcription of internal/gwmw/gwmw.go and internal/middleware/run.go's
 * execution order. A Run fails open: a hook that throws, takes too long or drops the body
 * leaves it as it was. The JS runtime is not ported; each plugin's hooks are injected as
 * plain functions. The HTTP writer is an injected port.
 * @module services/gateway/hooks
 */

import { commentLines, eventEnd, splitEvent, type HttpResponsePort } from "./redact/writer.ts";

/** What an agent middleware is told of a request. Ported from internal/gwmw/gwmw.go:Info. */
export interface Info {
  readonly Protocol: string;
  readonly Model: string;
  readonly Stream: boolean;
  readonly Path: string;
  readonly Agent: string;
  readonly Caller: Caller | undefined;
}

/** The agent a request came from. Ported from internal/gwmw/gwmw.go:Caller. */
export interface Caller {
  readonly Agent: string;
  readonly Name: string;
  readonly Via: readonly string[];
}

/** A request a middleware turned away. Ported from internal/gwmw/gwmw.go:Reject. */
export interface Reject {
  readonly Status: number;
  readonly Message: string;
}

/** The provider a request is tried on. Ported from internal/gwmw/gwmw.go:To. */
export interface To {
  readonly ID: string;
  readonly Name: string;
  readonly Account: string;
  readonly Model: string;
  readonly Origin: string;
}

/** An account a request is about to be tried on. Ported from internal/gwmw/gwmw.go:Account. */
export interface AccountInfo {
  readonly Agent: string;
  readonly User: string;
  readonly Plan: string;
  readonly ID: string;
  readonly Name: string;
  readonly Model: string;
}

/** A value found by a masker, told without the value. Ported from internal/gwmw/gwmw.go:Hit. */
export interface HookHit {
  readonly Kind: string;
  readonly By: string;
  readonly Placeholder: string;
  readonly Action: string;
  readonly Head: string;
  readonly Len: number;
}

/** Whether hits hold a value the user asked to hold a request back for. Ported from internal/gwmw/gwmw.go:Blocks. */
export function Blocks(hits: readonly HookHit[]): boolean {
  return hits.some((h) => h.Action === "block");
}

/** What a hook is told besides the body; stands in for the JS runtime's ctx. */
export interface HookContext {
  readonly info: Info;
  readonly options: Readonly<Record<string, unknown>>;
  readonly state: Record<string, unknown>;
  readonly provider: To | undefined;
  status: number;
  reject(status: number, message: string): void;
}

/** One plugin's injected JS hooks. A missing hook is a hook that wasn't registered. */
export interface JsHooks {
  readonly onRequest?: (body: string, ctx: HookContext) => Promise<string | undefined | null> | string | undefined | null;
  readonly onProvider?: (body: string, ctx: HookContext) => Promise<string | undefined | null> | string | undefined | null;
  readonly onAccount?: (a: AccountInfo, ctx: HookContext) => Promise<{ readonly skip: boolean; readonly by: string } | undefined>;
  readonly onEvent?: (data: string, ctx: HookContext) => Promise<string | undefined | null> | string | undefined | null;
  readonly onResponse?: (body: string, ctx: HookContext) => Promise<string | undefined | null> | string | undefined | null;
}

/** A middleware on agents' requests. Ported from internal/gwmw/gwmw.go:Agent. */
export interface Agent {
  /** nil leaves the request alone */
  Begin(info: Info): Run | undefined;
}

/** A middleware on one request. Ported from internal/gwmw/gwmw.go:Run. */
export interface Run {
  Request(body: string): Promise<{ readonly body: string; readonly reject: Reject | undefined }>;
  Tried(body: string, to: To): Promise<string>;
  Account(a: AccountInfo): Promise<{ readonly skip: boolean; readonly by: string }>;
  Wrap(w: HttpResponsePort): { readonly writer: HttpResponsePort; done(): void };
  End(): void;
  /** the injected hooks a chain carries, when the Run was built here */
  readonly hooks?: readonly JsHooks[];
}

/** The environment hook runs need: a clock, a timer and a log sink. */
export interface HookPorts {
  /** wait at most ms, then give up on the hook and leave the body as it was */
  withTimeout<T>(work: Promise<T>, ms: number): Promise<T | undefined>;
  /** diagnostic sink, standing in for m.fail */
  log(message: string): void;
}

/** How long one hook call costs the request. Ported from internal/middleware/run.go:requestLimit/eventLimit (values outside the snapshot). */
export const requestLimit: number = 2000;
/** How long one event hook call costs the request. */
export const eventLimit: number = 200;

/** Call one hook; a throw, a timeout or a null leaves the body as it was. Ported from internal/middleware/run.go:Run.apply. */
async function apply(
  hook: ((body: string, ctx: HookContext) => Promise<string | undefined | null> | string | undefined | null) | undefined,
  data: string,
  ctx: HookContext,
  limit: number,
  ports: HookPorts,
): Promise<string | undefined> {
  if (hook === undefined) return undefined;
  try {
    const out = await ports.withTimeout(Promise.resolve(hook(data, ctx)), limit);
    if (typeof out !== "string") return undefined;
    return out;
  } catch {
    return undefined;
  }
}

/** The middleware of one request. Each plugin's hooks share ctx.state for the whole request. */
class ChainRun implements Run {
  private rejected: Reject | undefined;
  private status = 200;
  private readonly state: Record<string, unknown> = {};
  private readonly contexts: HookContext[];

  // Field assignments, not parameter properties: Node's strip-only TypeScript mode rejects them.
  private readonly info: Info;
  readonly hooks: readonly JsHooks[];
  readonly ports: HookPorts;

  constructor(
    info: Info,
    hooks: readonly JsHooks[],
    ports: HookPorts,
  ) {
    this.info = info;
    this.hooks = hooks;
    this.ports = ports;
    this.contexts = hooks.map((h) => ({
      info,
      options: {},
      state: this.state,
      provider: undefined,
      status: this.status,
      reject: (status: number, message: string): void => {
        const code = status >= 400 && status <= 599 ? status : 403;
        if (this.rejected === undefined) this.rejected = { Status: code, Message: message };
      },
    }));
  }

  /** Run each onRequest in turn. Ported from internal/middleware/run.go:Run.Request. */
  async Request(body: string): Promise<{ readonly body: string; readonly reject: Reject | undefined }> {
    let out = body;
    for (let i = 0; i < this.hooks.length; i++) {
      const h = this.hooks[i];
      if (h === undefined || h.onRequest === undefined) continue;
      const made = await apply(h.onRequest, out, this.contexts[i] ?? this.contexts[0], requestLimit, this.ports);
      if (this.rejected !== undefined) return { body, reject: this.rejected };
      if (made !== undefined) out = made;
    }
    return { body: out, reject: undefined };
  }

  /** Run each onProvider with ctx.provider set; null leaves the try alone. Ported from internal/middleware/run.go:Run.Tried. */
  async Tried(body: string, to: To): Promise<string> {
    let out = body;
    for (let i = 0; i < this.hooks.length; i++) {
      const h = this.hooks[i];
      const ctx = this.contexts[i];
      if (h === undefined || h.onProvider === undefined || ctx === undefined) continue;
      const withTo: HookContext = { ...ctx, provider: to };
      const made = await apply(h.onProvider, out, withTo, requestLimit, this.ports);
      if (made !== undefined) out = made;
    }
    return out;
  }

  /** Ask each hook, before a try, whether its account may be used. Ported from internal/gwmw/gwmw.go:Accounts and run.go's ctx.reject. */
  async Account(a: AccountInfo): Promise<{ readonly skip: boolean; readonly by: string }> {
    for (let i = 0; i < this.hooks.length; i++) {
      const h = this.hooks[i];
      const ctx = this.contexts[i];
      if (h === undefined || h.onAccount === undefined || ctx === undefined) continue;
      try {
        const out = await portsOrTimeout(h.onAccount(a, ctx), this.ports);
        if (out !== undefined && out.skip) return { skip: true, by: this.info.Agent };
      } catch {
        // fails open
      }
    }
    return { skip: false, by: "" };
  }

  /** Wrap w so each onEvent sees one event and onResponse a whole reply. Ported from internal/middleware/run.go:Run.Wrap. */
  Wrap(w: HttpResponsePort): { readonly writer: HttpResponsePort; done(): void } {
    const hasEvent = this.hooks.some((h) => h.onEvent !== undefined);
    const hasResp = this.hooks.some((h) => h.onResponse !== undefined);
    if (!hasEvent && !hasResp) return { writer: w, done: () => {} };
    const rw = new HookWriter(w, this, hasEvent, hasResp);
    return { writer: rw, done: () => { rw.finish(); } };
  }

  /** The context of hook i, with the reply status it last saw. */
  contextFor(i: number): HookContext | undefined {
    return this.contexts[i];
  }

  /** The reply status a response writer saw. */
  setStatus(code: number): void {
    this.status = code;
    for (const c of this.contexts) c.status = code;
  }

  /** Give the runtimes back. Ported from internal/middleware/run.go:Run.End. */
  End(): void {
    for (const k of Object.keys(this.state)) delete this.state[k];
  }
}

/** Await a hook's answer, bounded by the request limit. */
async function portsOrTimeout<T>(work: Promise<T> | T, ports: HookPorts): Promise<T | undefined> {
  return ports.withTimeout(Promise.resolve(work), requestLimit);
}

/** A hook on a stream or whole reply. Ported from internal/middleware/run.go:writer. */
class HookWriter implements HttpResponsePort {
  private mode: number = 0;
  private buf = "";
  private doneOnce = false;
  private chain: Promise<void> = Promise.resolve();

  // Field assignments, not parameter properties: Node's strip-only TypeScript mode rejects them.
  private readonly w: HttpResponsePort;
  private readonly run: ChainRun;
  private readonly ev: boolean;
  private readonly resp: boolean;

  constructor(
    w: HttpResponsePort,
    run: ChainRun,
    ev: boolean,
    resp: boolean,
  ) {
    this.w = w;
    this.run = run;
    this.ev = ev;
    this.resp = resp;
  }

  header(name: string): string {
    return this.w.header(name);
  }

  deleteHeader(name: string): void {
    this.w.deleteHeader(name);
  }

  writeHeader(code: number): void {
    this.run.setStatus(code);
    this.w.writeHeader(code);
  }

  flush(): void {
    if (this.mode !== 2) this.w.flush();
  }

  write(text: string): number {
    if (this.mode === 0) this.decide(text);
    if (this.mode === 3) return this.w.write(text);
    if (this.mode === 2) {
      this.buf += text;
      return text.length;
    }
    this.buf += text;
    for (;;) {
      const c = commentLines(this.buf);
      if (c > 0) {
        this.w.write(this.buf.slice(0, c));
        this.buf = this.buf.slice(c);
        continue;
      }
      const [i, n] = eventEnd(this.buf);
      if (i < 0) break;
      const ev = this.buf.slice(0, i + n);
      this.buf = this.buf.slice(i + n);
      this.chain = this.chain.then(() => this.event(ev));
    }
    return text.length;
  }

  /** Decide stream, whole or as-is from the response headers. Ported from internal/middleware/run.go:writer.decide. */
  private decide(first: string): void {
    const ct = this.w.header("Content-Type");
    const enc = this.w.header("Content-Encoding");
    if (enc !== "" && enc.toLowerCase() !== "identity") this.mode = 3;
    else if (ct.includes("event-stream")) this.mode = 1;
    else if (ct === "" && (first.startsWith("event:") || first.startsWith("data:"))) this.mode = 1;
    else if (ct.includes("json")) this.mode = 2;
    else this.mode = 3;
    if (this.mode === 1 && !this.ev || this.mode === 2 && !this.resp) this.mode = 3;
    if (this.mode !== 3) this.w.deleteHeader("Content-Length");
  }

  /** Apply the onEvent hooks to one event and write it. Ported from internal/middleware/run.go:writer.event. */
  private async event(ev: string): Promise<void> {
    const split = splitEvent(ev);
    if (!split.ok) {
      this.w.write(ev);
      return;
    }
    let data = split.data;
    let changed = false;
    for (let i = 0; i < this.run.hooks.length; i++) {
      const h = this.run.hooks[i];
      const ctx = this.run.contextFor(i);
      if (h === undefined || h.onEvent === undefined || ctx === undefined) continue;
      const made = await apply(h.onEvent, data, ctx, eventLimit, this.run.ports);
      if (made === undefined) continue;
      // a null or a dropped event is a hook that failed open: the event goes as it was
      if (made === "") continue;
      data = made;
      changed = true;
    }
    this.w.write(changed ? split.pre + data + split.post : ev);
  }

  /** Apply the onResponse hooks to a whole reply. Ported from internal/middleware/run.go:writer.finish. */
  finish(): void {
    if (this.doneOnce) return;
    this.doneOnce = true;
    void this.chain.then(async (): Promise<void> => {
      if (this.mode === 2) {
        let body = this.buf;
        for (let i = 0; i < this.run.hooks.length; i++) {
          const h = this.run.hooks[i];
          const ctx = this.run.contextFor(i);
          if (h === undefined || h.onResponse === undefined || ctx === undefined) continue;
          const made = await apply(h.onResponse, body, ctx, requestLimit, this.run.ports);
          if (made !== undefined) body = made;
        }
        this.w.write(body);
      } else if (this.mode === 1 && this.buf !== "") {
        this.w.write(this.buf);
      }
      this.flush();
    });
  }
}

/** The registry of agent middleware, standing in for gwmw's mu-guarded agents/maskers/refresh. */
export class HookRegistry {
  private readonly agents: Agent[] = [];
  private refresh: (() => void) | undefined;
  private lastAsk = 0;
  private busy = false;

  // A field assignment, not a parameter property: Node's strip-only mode rejects the latter and
  // this module is imported as .ts by the gateway tests.
  private readonly ports: HookPorts & { now(): number; second(): number };

  constructor(ports: HookPorts & { now(): number; second(): number }) {
    this.ports = ports;
  }

  /** Register an agent middleware until the returned function removes it. Ported from internal/gwmw/gwmw.go:Use. */
  use(a: Agent): () => void {
    this.agents.push(a);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const i = this.agents.indexOf(a);
      if (i >= 0) this.agents.splice(i, 1);
    };
  }

  /** The agent middlewares registered now, in their order. Ported from internal/gwmw/gwmw.go:Agents. */
  agentsNow(): readonly Agent[] {
    return [...this.agents];
  }

  /** Set what is asked when an agent hook is wanted but none is served. Ported from internal/gwmw/gwmw.go:Refresh. */
  setRefresh(f: (() => void) | undefined): void {
    this.refresh = f;
  }

  /** Agents, with at most one refresh a second when none is served. Ported from internal/gwmw/gwmw.go:AgentsWanted. */
  agentsWanted(want: () => boolean): readonly Agent[] {
    if (this.agents.length > 0) return this.agentsNow();
    this.ask(want);
    return this.agentsNow();
  }

  /** Ask the refresh at most once a second, never from inside one. Ported from internal/gwmw/gwmw.go:throttle.ask. */
  private ask(want: () => boolean): void {
    const now = this.ports.now();
    if (now - this.lastAsk < this.ports.second() || this.busy) return;
    this.busy = true;
    this.lastAsk = now;
    try {
      if (this.refresh !== undefined && want()) this.refresh();
    } finally {
      this.busy = false;
    }
  }

  /** Begin each agent middleware, in order; the first that serves is the chain. Ported from internal/gwmw/gwmw.go:Agent.Begin. */
  begin(info: Info): Run | undefined {
    const all = this.agentsWanted(() => true);
    const hooks: JsHooks[] = [];
    for (const a of all) {
      const r = a.Begin(info);
      if (r !== undefined && r.hooks !== undefined) hooks.push(...r.hooks);
    }
    return hooks.length === 0 ? undefined : new ChainRun(info, hooks, this.ports);
  }
}

/** A Run built directly from injected JS hooks, for a plugin without an Agent wrapper. */
export function beginHooks(info: Info, hooks: readonly JsHooks[], ports: HookPorts): Run | undefined {
  return hooks.length === 0 ? undefined : new ChainRun(info, hooks, ports);
}

/** A masker, injected by the redact plugin. Ported from internal/gwmw/gwmw.go:Masker. */
export interface MaskerPort {
  JSON(body: string): Promise<{ readonly body: string; readonly count: number }>;
  Text(s: string): Promise<{ readonly text: string; readonly count: number }>;
  Restore(s: string, escaped: boolean): string;
  Writer(w: HttpResponsePort): { readonly writer: HttpResponsePort; done(): void };
}

/** The error a request gets when masking is wanted and nothing can mask it. Ported from internal/gwmw/gwmw.go:ErrUnmasked. */
export const ErrUnmasked: string = "masking is on in magpie's Settings › Privacy, but the Masking built-in isn't serving it, so nothing was sent; turn it on in Plugins › Built-in";

/** Fail closed: the masker for a request, or an error. Ported from internal/gwmw/gwmw.go:Masking. */
export function masking(wanted: boolean, served: MaskerPort | undefined): { readonly masker: MaskerPort | undefined; readonly error: string } {
  if (!wanted) return { masker: undefined, error: "" };
  if (served !== undefined) return { masker: served, error: "" };
  return { masker: undefined, error: ErrUnmasked };
}
