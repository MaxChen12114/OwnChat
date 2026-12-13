/**
 * Redaction: secrets, personal data and the user's own words go to a vendor as stable
 * placeholders, and come back as they were. One Redactor holds the in-memory state the Go
 * package kept in globals; every I/O it needs is injected. Re-exports are grouped by the Go
 * file they were ported from.
 * @license MIT (ported from yetone/magpie; see THIRD_PARTY.md)
 * @module services/gateway/redact
 */

import { placeholderRe, PlaceholderStore, type TagPorts } from "./tag.ts";
import { RuleCompiler } from "./rules.ts";
import { buildRules } from "./rules-table.ts";
import { AnyCases } from "./words.ts";
import { RuleMemo } from "./memo.ts";
import { newAllowKept, type AllowKeptPorts } from "./apply.ts";
import { Mask, Preview, SentState, type MaskDeps } from "./mask.ts";
import { MaskJSON, RestoreJSON } from "./json.ts";
import { restore, restoreJSON, partialTail } from "./restore.ts";
import { RedactWriter, type HttpResponsePort } from "./writer.ts";
import type { Options } from "./types.ts";

export * from "./types.ts";
export * from "./rules.ts";
export * from "./tag.ts";
export * from "./words.ts";
export * from "./rules-table.ts";
export * from "./memo.ts";
export * from "./apply.ts";
export * from "./mask.ts";
export * from "./json.ts";
export * from "./restore.ts";
export * from "./writer.ts";

/** The ports redaction needs from its host. */
export interface RedactPorts extends TagPorts {
  /** whether a TLD is in the ICANN public suffix list */
  icann(tld: string): boolean;
  /** today as "2006-01-02", for the rule memo */
  date(): string;
  /** sha256 hex, for the rule memo's key */
  digest(text: string): Promise<string>;
}

/** A redactor, holding what the Go package held in package-level variables. */
export class Redactor {
  readonly store: PlaceholderStore;
  readonly compiler: RuleCompiler;
  readonly memo: RuleMemo;
  readonly anyCases: AnyCases;
  readonly allowed: AllowKeptPorts;
  readonly sent: SentState;
  readonly rules: ReturnType<typeof buildRules>;

  // A field assignment, not a parameter property: Node's strip-only TypeScript mode rejects
  // `constructor(private readonly x)` and the test suite imports these modules as .ts.
  private readonly ports: RedactPorts;

  constructor(ports: RedactPorts) {
    this.ports = ports;
    this.store = new PlaceholderStore();
    this.compiler = new RuleCompiler();
    this.memo = new RuleMemo();
    this.anyCases = new AnyCases();
    this.allowed = newAllowKept();
    this.sent = new SentState();
    this.rules = buildRules(ports.icann);
  }

  private deps(): MaskDeps {
    return {
      rules: this.rules,
      ports: this.ports,
      store: this.store,
      compiler: this.compiler,
      memo: this.memo,
      memoPorts: { date: () => this.ports.date(), digest: this.ports.digest },
      anyCases: this.anyCases,
      allowed: this.allowed,
      icann: this.ports.icann,
      sent: this.sent,
    };
  }

  /** Choose where the placeholder key is kept; must be called before the first mask. */
  setKeyPath(path: string): void {
    this.store.setKeyPath(path);
  }

  /** Mask s as o asks. Ported from internal/redact/redact.go:Mask. */
  mask(s: string, o: Options): Promise<{ readonly text: string; readonly count: number }> {
    return Mask(s, o, this.deps());
  }

  /**
   * Mask a request body's strings where they are the agent's words, keeping what a vendor sealed
   * with a signature, what is an identifier matched across two places, and what the agent defines
   * as structure. Ported from internal/redact/json.go:MaskJSON.
   */
  maskJSON(body: string, o: Options): Promise<{ readonly body: string; readonly count: number }> {
    return MaskJSON(body, o, this.deps());
  }

  /** Put the values back in a whole JSON reply. Ported from internal/redact/json.go:RestoreJSON. */
  restoreJSONBody(body: string): string {
    return RestoreJSON(body, this.store);
  }

  /** Preview s, keeping nothing. Ported from internal/redact/redact.go:Preview. */
  preview(s: string, o: Options): Promise<string> {
    return Preview(s, o, this.deps());
  }

  /** Put the values back. Ported from internal/redact/redact.go:Restore. */
  restore(s: string, escaped: boolean): string {
    return restore(s, escaped, this.store);
  }

  /** The value behind a placeholder, while this run remembers it. */
  value(p: string): string | undefined {
    return this.store.value(p);
  }

  /** Wrap a response writer so a stream's placeholders are restored event by event. */
  writer(w: HttpResponsePort): RedactWriter {
    return new RedactWriter(w, this.store);
  }

  /** Whether s holds a text written as a placeholder. Ported from internal/redact/redact.go:HasPlaceholder. */
  hasPlaceholder(s: string): boolean {
    return s.includes("{{") && placeholderRe.matchString(s);
  }

  /** How much of the end of s may be the start of a placeholder. */
  tail(s: string): number {
    return partialTail(s, this.store);
  }
}

/** Restore a whole JSON reply without a Redactor, for a host that only has the value table. */
export { restoreJSON };
