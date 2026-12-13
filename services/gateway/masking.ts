/**
 * Settings -> Privacy as the gateway's masker: a literal transcription of
 * internal/masking/masking.go's decisions and calls. The local PII model's download and
 * inference are not ported; they are injected as ports, as are the clock, the timer and the
 * log. The wait and its failure policy are kept exactly as Go wrote them.
 * @module services/gateway/masking
 */

import type { HookHit } from "./hooks.ts";
import type { HttpResponsePort } from "./redact/writer.ts";
import { type RedactHit, type ModelPort, type Found, type Options, newOptions } from "./redact/types.ts";
import type { Rule } from "./redact/rules.ts";
import { Redactor, type RedactPorts } from "./redact/index.ts";

/** The settings masking reads on every call. Ported from the fields used in internal/masking/masking.go:optionsCtx. */
export interface MaskSettings {
  readonly Redact: boolean;
  readonly RedactPersonal: boolean;
  readonly RedactWords: readonly string[];
  readonly RedactWordsAnyCase: boolean;
  readonly RedactWordsWhole: boolean;
  readonly RedactRules: readonly Rule[];
  readonly RedactKinds: Readonly<Record<string, boolean>>;
  readonly RedactActions: Readonly<Record<string, string>>;
  readonly RedactAllow: readonly string[];
  readonly RedactShape: boolean;
  readonly RedactModel: boolean;
  readonly RedactModelOff: boolean;
  readonly RedactModelAuto: boolean;
  readonly RedactModelName: string;
  readonly RedactModelScore: number;
}

/** Where a request's mask may go, and whether an unread count is kept. Ported from masking.go:WithRoute/WithForced/WithUnread. */
export interface MaskContext {
  readonly route?: string;
  readonly forced?: boolean;
  readonly unread?: { n: number };
}

/** The default wait for the model on by default. Ported from internal/masking/masking.go:defaultWait. */
export const defaultWait: number = 2 * 1000;
/** The wait for a model the user turned on. Ported from internal/masking/masking.go:strictWait. */
export const strictWait: number = 15 * 1000;
/** How long a strict wait that ran out keeps the model "behind". Ported from internal/masking/masking.go:behindAge. */
export const behindAge: number = 60 * 1000;
/** How long to wait for a model to hand back what it read once ctx ended. Ported from internal/masking/masking.go:handBack. */
export const handBack: number = 100;

/** What the model read; a partial answer says how much it missed. */
export interface ModelFindResult {
  readonly got: readonly (readonly Found[])[];
  readonly partial: { readonly of: number; readonly missing: number; readonly err: string } | undefined;
}

/** The local model, injected in place of internal/pii. */
export interface LocalModelPort {
  readonly id: string;
  installed(): boolean;
  managesWeights(): boolean;
  generation(): string;
  find(texts: readonly string[], deadline: number): Promise<ModelFindResult>;
}

/** The environment a masked request needs. */
export interface MaskPorts extends RedactPorts {
  now(): number;
  /** a cancellable timer, standing in for time.AfterFunc and context.WithDeadline */
  after(ms: number, fn: () => void): { cancel(): void };
  log(message: string): void;
  /** the model the settings picked, or none */
  model(): LocalModelPort | undefined;
  /** whether any local model is downloaded, standing in for pii.ManagedModelInstalled */
  onDisk(): boolean;
  /** start a download, standing in for fetch/toGuard */
  download(id: string, on: boolean): void;
  /** save a model as the default's, standing in for settings.UseDefaultRedactModel */
  rememberDefault(id: string): void;
}

/** Whether the settings ask for anything to be masked. Ported from internal/masking/masking.go:Wanted. */
export function Wanted(st: MaskSettings): boolean {
  return st.Redact || st.RedactPersonal || st.RedactWords.length > 0;
}

/** Whether st wants the local model, left on by default. Ported from internal/masking/masking.go:ModelWanted. */
export function ModelWanted(st: MaskSettings, onDisk: boolean): boolean {
  if (st.RedactModel) return true;
  if (st.RedactModelOff) return false;
  if (st.RedactModelAuto) return true;
  return st.RedactModelName === "" && !onDisk;
}

/** How long a request waits for the model. Ported from internal/masking/masking.go:waitFor. */
export function waitFor(strict: boolean, behind: number, now: number): number {
  if (!strict) return defaultWait;
  if (behind !== 0 && now - behind < behindAge) return Math.min(defaultWait, strictWait);
  return strictWait;
}

/** The score a model's find must reach; pii.Threshold is outside the snapshot. */
function threshold(score: number, _m: LocalModelPort): number {
  return Math.max(0, Math.min(score, 1));
}

/** Add each value found to hits, without the value itself. Ported from internal/masking/masking.go:told. */
function told(hits: HookHit[]): (h: RedactHit) => void {
  return (h: RedactHit): void => {
    hits.push({ Kind: h.Kind, By: h.By, Placeholder: h.Placeholder, Action: h.Action, Head: h.Head, Len: h.Len });
  };
}

/** What the masker does with a whole reply. Ported from internal/gwmw/gwmw.go:Masker and Teller. */
export interface Masker {
  JSON(body: string): Promise<{ readonly body: string; readonly count: number }>;
  Text(s: string): Promise<{ readonly text: string; readonly count: number }>;
  JSONHits(body: string, ctx?: MaskContext): Promise<{ readonly body: string; readonly hits: readonly HookHit[] }>;
  TextHits(s: string, ctx?: MaskContext): Promise<{ readonly text: string; readonly hits: readonly HookHit[] }>;
  Value(p: string): string | undefined;
  Restore(s: string, escaped: boolean): string;
  Writer(w: HttpResponsePort): { readonly writer: HttpResponsePort; done(): void };
  Preview(s: string): Promise<{ readonly out: string; readonly hits: readonly HookHit[]; readonly off: boolean }>;
}

/** The Masker, reading the settings on each call. Ported from internal/masking/masking.go:Masker. */
export class GatewayMasker implements Masker {
  private behind = 0;
  private readonly fetched = new Map<string, number>();
  private guardTried = 0;
  private partialLogged = 0;
  private currentUnread: { n: number } | undefined;

  // Field assignments, not parameter properties: Node's strip-only TypeScript mode rejects them.
  private readonly settings: () => MaskSettings;
  private readonly redactor: Redactor;
  private readonly ports: MaskPorts;

  constructor(
    settings: () => MaskSettings,
    redactor: Redactor,
    ports: MaskPorts,
  ) {
    this.settings = settings;
    this.redactor = redactor;
    this.ports = ports;
  }

  /** Options for one call, with the model's wait ending when the request does. Ported from internal/masking/masking.go:optionsCtx. */
  private options(ctx: MaskContext = {}): Options {
    const st = this.settings();
    this.currentUnread = ctx.unread;
    let o: Options = {
      ...newOptions(),
      Secrets: st.Redact, Personal: st.RedactPersonal, Words: st.RedactWords,
      WordsAnyCase: st.RedactWordsAnyCase, WordsWhole: st.RedactWordsWhole, Rules: st.RedactRules,
      Kinds: st.RedactKinds, Actions: st.RedactActions, Allow: st.RedactAllow, Shape: st.RedactShape,
      Route: ctx.route ?? "",
    };
    if (ctx.forced === true && !Wanted(st)) o = { ...o, Secrets: true, Personal: true };
    const wanted = o.Secrets || o.Personal;
    if (wanted && ModelWanted(st, this.ports.onDisk())) {
      const m = this.ports.model();
      if (m !== undefined && m.installed()) {
        const min = threshold(st.RedactModelScore, m);
        return {
          ...o,
          MinScore: min,
          Model: this.model(m, min, st.RedactModel),
          ModelGeneration: m.generation(),
          NamesByModel: m.id === "astrlink-guard",
        };
      }
      if (m !== undefined && m.managesWeights()) this.fetch(m, st.RedactModel);
    }
    return o;
  }

  /** Start a download at most once an hour. Ported from internal/masking/masking.go:fetch. */
  private fetch(m: LocalModelPort, on: boolean): void {
    const now = this.ports.now();
    const last = this.fetched.get(m.id);
    if (last !== undefined && now - last < 60 * 60 * 1000) return;
    this.fetched.set(m.id, now);
    this.ports.download(m.id, on);
  }

  /** How a request waits for the model, keeping what it read by the deadline. Ported from internal/masking/masking.go:model. */
  private model(m: LocalModelPort, min: number, strict: boolean): ModelPort {
    const wait = waitFor(strict, this.behind, this.ports.now());
    const by = this.ports.now() + wait;
    return async (texts: readonly string[]): Promise<readonly (readonly Found[])[]> => {
      const remaining = Math.max(0, by - this.ports.now());
      let got: readonly (readonly Found[])[] = [];
      let err: string | undefined;
      let partial: { readonly of: number; readonly missing: number; readonly err: string } | undefined;
      let timedOut = false;
      const timer = this.ports.after(remaining, () => { timedOut = true; });
      try {
        const result = await this.find(m, texts, by);
        got = result.got;
        partial = result.partial;
        err = partial !== undefined ? partial.err : undefined;
      } catch (e) {
        err = String(e);
      } finally {
        timer.cancel();
      }
      if (partial !== undefined) {
        this.notePartial(partial, wait);
        if (this.currentUnread !== undefined) this.currentUnread.n += partial.missing;
        if (strict && partial.missing > 0 && (err === "deadline" || timedOut)) this.behind = this.ports.now();
        if (got.length !== texts.length) got = texts.map(() => []);
      } else if (err !== undefined && strict) {
        throw new Error(err); // gwmw.Safely holds the request back rather than sending it with only the rules
      } else if (err !== undefined) {
        return texts.map(() => []);
      } else if (strict) {
        this.behind = 0;
      }
      return got.map((fs) => fs.filter((f) => f.Score >= min));
    };
  }

  /** m.Find with a hand-back window once the deadline passes. Ported from internal/masking/masking.go:find. */
  private async find(m: LocalModelPort, texts: readonly string[], by: number): Promise<ModelFindResult> {
    let timer: { cancel(): void } | undefined;
    const expired = new Promise<"expired">((resolve) => {
      timer = this.ports.after(Math.max(0, by - this.ports.now()), () => resolve("expired"));
    });
    try {
      const result = await Promise.race([m.find(texts, by), expired]);
      if (result === "expired") {
        const handed = await Promise.race([m.find(texts, by), this.wait(handBack)]);
        if (handed === "expired") return { got: [], partial: { of: 0, missing: texts.length, err: "deadline" } };
        return handed;
      }
      return result;
    } catch (e) {
      return { got: [], partial: { of: 0, missing: texts.length, err: String(e) } };
    } finally {
      timer?.cancel();
    }
  }

  /** A timer that resolves to the same sentinel. */
  private wait(ms: number): Promise<"expired"> {
    return new Promise((resolve) => { this.ports.after(ms, () => resolve("expired")); });
  }

  /** Log a partial read at most once a minute. Ported from internal/masking/masking.go:notePartial. */
  private notePartial(p: { readonly of: number; readonly missing: number; readonly err: string }, wait: number): void {
    if (p.missing === 0) return;
    const now = Math.floor(this.ports.now() / 1000);
    if (this.partialLogged !== 0 && now - this.partialLogged < 60) return;
    this.partialLogged = now;
    this.ports.log(`masking: the local model read ${p.of - p.missing} of a request's ${p.of} texts in ${wait}ms (${p.err}); the rules masked the rest alone, and the model keeps reading for the next request`);
  }

  /**
   * Mask a JSON body. Ported from internal/masking/masking.go:Masker.JSON.
   *
   * The call is redact.MaskJSON, not redact.Mask: masking a body as one text put placeholders into
   * `signature` values and Anthropic answers 400 "Invalid `signature` in `thinking` block".
   */
  async JSON(body: string): Promise<{ readonly body: string; readonly count: number }> {
    const o = this.options();
    if (!o.Secrets && !o.Personal && o.Words.length === 0) return { body, count: 0 };
    return this.redactor.maskJSON(body, o);
  }

  /** Mask one string. Ported from internal/masking/masking.go:Masker.Text. */
  async Text(s: string): Promise<{ readonly text: string; readonly count: number }> {
    return this.redactor.mask(s, this.options());
  }

  /** JSON with what it masked. Ported from internal/masking/masking.go:Masker.JSONHitsContext. */
  async JSONHits(body: string, ctx: MaskContext = {}): Promise<{ readonly body: string; readonly hits: readonly HookHit[] }> {
    const o = this.options(ctx);
    if (!o.Secrets && !o.Personal && o.Words.length === 0) return { body, hits: [] };
    const hits: HookHit[] = [];
    const out = await this.redactor.maskJSON(body, { ...o, Seen: told(hits) });
    return { body: out.body, hits };
  }

  /** Text with what it masked. Ported from internal/masking/masking.go:Masker.TextHitsContext. */
  async TextHits(s: string, ctx: MaskContext = {}): Promise<{ readonly text: string; readonly hits: readonly HookHit[] }> {
    const hits: HookHit[] = [];
    const out = await this.redactor.mask(s, { ...this.options(ctx), Seen: told(hits) });
    return { text: out.text, hits };
  }

  /** The value behind a placeholder. Ported from internal/masking/masking.go:Masker.Value. */
  Value(p: string): string | undefined {
    return this.redactor.value(p);
  }

  /** Put the values back. Ported from internal/masking/masking.go:Masker.Restore. */
  Restore(s: string, escaped: boolean): string {
    return this.redactor.restore(s, escaped);
  }

  /** Wrap a response writer. Ported from internal/masking/masking.go:Masker.Writer. */
  Writer(w: HttpResponsePort): { readonly writer: HttpResponsePort; done(): void } {
    const rw = this.redactor.writer(w);
    return { writer: rw, done: () => { rw.finish(); } };
  }

  /** Mask as if masking were on, keeping nothing. Ported from internal/masking/masking.go:Preview. */
  async Preview(s: string): Promise<{ readonly out: string; readonly hits: readonly HookHit[]; readonly off: boolean }> {
    let o = this.options();
    let off = false;
    if (!o.Secrets && !o.Personal && o.Words.length === 0) {
      o = { ...o, Secrets: true, Personal: true };
      off = true;
    }
    const hits: HookHit[] = [];
    const out = await this.redactor.preview(s, { ...o, Seen: told(hits) });
    return { out, hits, off };
  }
}

/** What the local model is doing that a request may wait on. Ported from internal/masking/masking.go:busy. */
export function busy(st: { readonly loading: boolean; readonly running: boolean; readonly waiting: number }): string {
  let what = "";
  if (st.loading) what = "it is still loading";
  else if (st.running) what = "it is masking another request";
  else return "";
  if (st.waiting > 0) what += `, with ${st.waiting} more waiting for it`;
  return what;
}
