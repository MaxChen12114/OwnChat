/**
 * Placeholders: a keyed, stable tag for every value, and the in-memory table that lets the
 * vendor's answer put the value back. Transcription of internal/redact/redact.go's
 * "placeholders" section. HMAC goes through an injected Web-Crypto-compatible subtle port and
 * the key's random bytes through an injected rng port, so this file touches no global.
 * @module services/gateway/redact/tag
 */

import { kindCats, lazyRe, type Re } from "./types.ts";

/** The HMAC key and signature half of Web Crypto, injected by the host. */
export interface SubtlePort {
  importKey(format: string, keyData: Uint8Array, algorithm: { readonly name: string; readonly hash: string }, extractable: boolean, keyUsages: readonly string[]): Promise<unknown>;
  sign(algorithm: { readonly name: string }, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}

/** Where the 32 key bytes come from, injected in place of crypto/rand. */
export interface RngPort {
  fill(bytes: Uint8Array): Uint8Array;
}

/** Where the key is kept across restarts, injected in place of os.ReadFile/os.WriteFile. */
export interface KeyFilePort {
  dir(path: string): string;
  read(path: string): Promise<Uint8Array | undefined>;
  mkdir(dir: string, mode: number): Promise<void>;
  write(path: string, bytes: Uint8Array, mode: number): Promise<void>;
}

/** The environment a placeholder needs. */
export interface TagPorts {
  readonly subtle: SubtlePort;
  readonly rng: RngPort;
  readonly keyFile: KeyFilePort;
}

/** A placeholder as Mask writes it. Ported from internal/redact/redact.go:placeholderRe. */
export const placeholderRe: Re = lazyRe(`\\{\\{[A-Z][A-Z0-9_]*_[a-z2-7]{8}\\}\\}`);

/** maxValues bounds what is held; past it the half used longest ago is let go. Ported from internal/redact/redact.go:maxValues. */
export const maxValues: number = 200_000;

/** base32 with no padding, as encoding/base32.StdEncoding.WithPadding(NoPadding) encodes. */
function base32(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let out = "";
  let bits = 0;
  let acc = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(acc << (5 - bits)) & 31];
  return out;
}

/** How a value goes out: a placeholder, or a made-up key of its form. */
export type Put = (kind: string, v: string) => Promise<string>;

/** The value table, standing in for redact.go's mu-guarded values/kinds/used/clock/keyOf. */
export class PlaceholderStore {
  private readonly values = new Map<string, string>();
  private readonly kinds = new Set<string>();
  readonly shapes = new Map<string, string>();
  private readonly used = new Map<string, number>();
  private clock = 0;
  private keyOf: Uint8Array | undefined;
  private keyPath = "";
  /** reindex stands in for known.go's reindexKnown after an eviction. */
  private readonly reindex: () => void;

  // Written out as a field assignment rather than a parameter property: Node's strip-only TypeScript
  // mode rejects `constructor(private readonly x)`, and the test suite imports these modules as .ts.
  constructor(reindex: () => void = () => {}) {
    this.reindex = reindex;
  }

  /** Choose where the key lives across restarts; once loaded, both it and the path stay fixed. */
  setKeyPath(path: string): void {
    if (this.keyOf === undefined) this.keyPath = path;
  }

  /** The 32-byte HMAC key, loaded once. Ported from internal/redact/redact.go:key/loadKey. */
  async key(ports: TagPorts): Promise<Uint8Array> {
    if (this.keyOf !== undefined) return this.keyOf;
    let k: Uint8Array | undefined;
    if (this.keyPath !== "") {
      const read = await ports.keyFile.read(this.keyPath);
      if (read !== undefined && read.length >= 32) k = read.slice(0, 32);
    }
    if (k === undefined) {
      k = new Uint8Array(32);
      ports.rng.fill(k);
      if (this.keyPath !== "") {
        await ports.keyFile.mkdir(ports.keyFile.dir(this.keyPath), 0o700);
        await ports.keyFile.write(this.keyPath, k, 0o600);
      }
    }
    this.keyOf = k;
    return k;
  }

  /** The placeholder v of kind goes as, made and not remembered. Ported from internal/redact/redact.go:tag. */
  async tag(kind: string, v: string, ports: TagPorts): Promise<string> {
    const rawKey = await this.key(ports);
    const cryptoKey = await ports.subtle.importKey("raw", rawKey, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const data = new TextEncoder().encode(kind + "\u0000" + v);
    const sig = await ports.subtle.sign({ name: "HMAC" }, cryptoKey, data);
    return "{{" + kind + "_" + base32(new Uint8Array(sig)).slice(0, 8).toLowerCase() + "}}";
  }

  /** The placeholder a value is sent as, remembered for Restore. Ported from internal/redact/redact.go:placeholder. */
  async placeholder(kind: string, v: string, ports: TagPorts): Promise<string> {
    const p = await this.tag(kind, v, ports);
    if (!this.values.has(p)) {
      this.makeRoom();
      this.values.set(p, v);
      this.kinds.add(kind);
    }
    this.touch(p);
    return p;
  }

  /** Say p was used now. Ported from internal/redact/redact.go:touch. */
  private touch(p: string): void {
    this.clock++;
    this.used.set(p, this.clock);
  }

  /** Let the half of values used longest ago go when full. Ported from internal/redact/redact.go:makeRoom. */
  private makeRoom(): void {
    if (this.values.size < maxValues) return;
    const ps = [...this.values.keys()].sort((a, b) => (this.used.get(a) ?? 0) - (this.used.get(b) ?? 0));
    for (const p of ps.slice(0, Math.floor(ps.length / 2))) {
      this.values.delete(p);
      this.shapes.delete(p);
      this.used.delete(p);
    }
    this.reindex();
  }

  /** How o sends a value. Ported from internal/redact/redact.go:Options.put/standIn. */
  put(ports: TagPorts, shaped: Put | undefined): Put {
    if (shaped !== undefined) return (kind: string, v: string): Promise<string> => shaped(kind, v);
    return (kind: string, v: string): Promise<string> => this.placeholder(kind, v, ports);
  }

  /** The value behind a placeholder, while this run of magpie remembers it. Ported from internal/redact/redact.go:Value. */
  value(p: string): string | undefined {
    return this.values.get(p);
  }

  /** Whether anything is masked at all. Ported from internal/redact/redact.go:holding. */
  holding(): boolean {
    return this.values.size > 0;
  }

  /** As much of v as may be kept where v itself may not. Ported from internal/redact/redact.go:Hint. */
  hint(kind: string, v: string): { readonly head: string; readonly n: number } {
    const runes = [...v];
    const n = runes.length;
    if (n < 2) return { head: "", n };
    let k = 1;
    if (kindCats[kind] !== true && kind !== "TERM" && n >= 16) {
      k = 0;
      for (const c of runes) {
        if (k >= 4 || !("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_".includes(c))) break;
        k++;
        if (c === "-" || c === "_") break;
      }
      k = Math.max(k, 1);
    }
    return { head: runes.slice(0, k).join(""), n };
  }

  /** Count placeholders in s this store has no value for. Ported from internal/redact/redact.go:unresolvedIn. */
  unresolvedIn(s: string): number {
    if (!s.includes("{{") || !s.includes("_")) return 0;
    let n = 0;
    const scan = new RegExp(placeholderRe.source, "g");
    for (let m = scan.exec(s); m !== null; m = scan.exec(s)) {
      if (!this.values.has(m[0])) n++;
    }
    return n;
  }

  /** Whether any kind has been masked, for the word tail of a stream. Ported from internal/redact/redact.go:wordTail. */
  allKinds(): Iterable<string> {
    return this.kinds;
  }

  /** Values remembered here, for the values masked before that a text still carries. */
  entries(): Iterable<readonly [string, string]> {
    return this.values;
  }
}
