/**
 * The two-generation cache of what the rules found in a long text. An agent sends its whole
 * history on every turn, so without it every turn ran each rule over every message before it
 * again. Only the hash and the places found are kept, never a value. Literal transcription of
 * internal/redact/rulememo.go; the hash and the clock are injected.
 * @module services/gateway/redact/memo
 */

import type { Options, Span } from "./types.ts";

/** A shorter text costs less to read than to look up. Ported from internal/redact/rulememo.go:ruleMemoMin. */
export const ruleMemoMin: number = 256;
/** Two generations, as sentMemo keeps. Ported from internal/redact/rulememo.go:ruleMemoEntries. */
export const ruleMemoEntries: number = 1 << 16;

/** The hash port, standing in for sha256.New and its fmt.Fprintf writes. */
export type DigestPort = (text: string) => Promise<string>;

/** What the memo needs from the environment. */
export interface MemoPorts {
  /** today as "2006-01-02", standing in for dateClock().Format */
  date(): string;
  readonly digest: DigestPort;
}

/** The cache, standing in for rulememo.go's mutex-guarded cur/old maps. */
export class RuleMemo {
  private cur = new Map<string, readonly Span[]>();
  private old = new Map<string, readonly Span[]>();
  private runs = 0;

  /** How many texts of ruleMemoMin bytes or more the rules ran over (a test reads it). */
  count(): number {
    return this.runs;
  }

  /** Count one long text the rules ran over. Ported from internal/redact/redact.go:ruleRuns.Add. */
  ran(): void {
    this.runs++;
  }

  /** Forget what was found, as a test starts anew. */
  forget(): void {
    this.cur = new Map<string, readonly Span[]>();
    this.old = new Map<string, readonly Span[]>();
    this.runs = 0;
  }

  /** What the rules found, reused when the same text is masked again. Ported from internal/redact/rulememo.go:memoRules. */
  async memo(s: string, o: Options, ports: MemoPorts, find: () => readonly Span[] | Promise<readonly Span[]>): Promise<readonly Span[]> {
    if (s.length < ruleMemoMin) return find();
    const kinds = Object.keys(o.Kinds).map((k) => `"${k}"=${o.Kinds[k] === true}`).sort();
    let rulesText = "";
    if (o.Secrets) {
      for (const r of o.Rules) rulesText += `"${r.Kind}":"${r.Prefix}":"${r.Regex}";`;
    }
    const text = `${ports.date()}\u0000${o.Secrets}\u0000${o.Personal}\u0000${kinds.join(",")}\u0000${rulesText}\u0000${s}`;
    const key = await ports.digest(text);
    const hit = this.cur.get(key) ?? this.old.get(key);
    if (hit !== undefined) {
      if (!this.cur.has(key)) this.add(key, hit); // still in use: kept past the next turnover
      return [...hit];
    }
    const found = await find();
    const clipped = found.slice();
    this.add(key, clipped);
    return found;
  }

  /** Add one entry, turning the generations over when the newer is full. Ported from internal/redact/rulememo.go:ruleAdd. */
  private add(key: string, sp: readonly Span[]): void {
    if (this.cur.size >= ruleMemoEntries) {
      this.old = this.cur;
      this.cur = new Map<string, readonly Span[]>();
    }
    this.cur.set(key, sp);
  }
}
