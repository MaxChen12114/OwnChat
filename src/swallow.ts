/**
 * src/swallow.ts — the Worker-side twin of services/ui/swallow.ts.
 *
 * Why a separate module: the Worker is a pure ESM bundle (wrangler `main = "src/worker.ts"`); it never
 * loads the browser boot list, has no `window`, and must not import the browser service layer. The
 * semantics are nevertheless the SAME contract, because a reader of `wrangler tail` should see the
 * same shape as a reader of the browser console:
 *   1. count per tag — {@link swallowStats} answers "what keeps failing and how often";
 *   2. report at most once per tag — the first failure prints its message, later ones only bump the
 *      counter (a per-request retry loop must not flood the log);
 *   3. never throw and never change control flow — call sites stay inside their `catch`, so a path
 *      that used to be an empty body keeps returning the same fallback value / Response;
 *   4. no imports and no globals — pure values in, console out.
 *
 * Call-site rule (identical to the browser sink): `catch (e) { swallow("worker.<file>", e); }`, with
 * the tag derived from the source path (`src/worker/streaming.ts` → `worker.streaming`). A catch
 * that hides something an operator must see is NOT a swallow site: `console.error` first, then
 * swallow, and report it in the migration notes.
 *
 * The two implementations are deliberately not shared: services/** is emitted as a classic script by
 * type stripping and cannot carry imports, while the Worker must stay self-contained for wrangler.
 * test/swallow-sweep.test.mjs locks the same four properties against both sources, so drift between
 * them turns red instead of producing two different diagnostic experiences.
 * @module src/swallow
 */

/** Options of {@link swallow}. */
export interface SwallowOpts {
  /** `false` warns on every occurrence; default (true) warns only the first time a tag appears. */
  once?: boolean;
}

/** One tag's accumulated record, as returned by {@link swallowStats}. */
export interface SwallowEntry {
  /** The caller-supplied tag, verbatim. */
  tag: string;
  /** How many failures this tag has absorbed since load (or the last {@link swallowReset}). */
  count: number;
  /** Clipped message of the FIRST failure; the one worth reading. */
  first: string;
  /** Epoch milliseconds of the first / latest occurrence. */
  firstAt: number;
  lastAt: number;
}

/** A pathological error (huge payload, throwing getter) must not print megabytes. */
const MAX_MESSAGE = 200;

/** Insertion order is irrelevant: {@link swallowStats} sorts, so output is deterministic per run. */
const entries = new Map<string, SwallowEntry>();

/** Best-effort human message for anything a catch can bind, without ever throwing. */
function messageOf(e: unknown): string {
  try {
    if (e instanceof Error) return e.message || e.name || "Error";
    if (typeof e === "string") return e;
    if (e !== null && typeof e === "object") {
      const withMessage = e as { message?: unknown };
      if (typeof withMessage.message === "string" && withMessage.message) return withMessage.message;
      const json = JSON.stringify(e);
      if (typeof json === "string") return json;
    }
    return String(e);
  } catch {
    return "unprintable error";
  }
}

/** Hard cap, so a 40MB response body bound to a catch cannot destroy the log. */
function clip(s: string): string {
  return s.length > MAX_MESSAGE ? s.slice(0, MAX_MESSAGE) + "…" : s;
}

/**
 * Absorb one failure under `tag`.
 *
 * Never throws: an unprintable error, a broken console, or a non-string tag all degrade to the old
 * empty-catch behaviour rather than replacing the original failure with a second one.
 */
export function swallow(tag: string, e: unknown, opts?: SwallowOpts): void {
  try {
    const key = typeof tag === "string" && tag !== "" ? tag : "unknown";
    let rec = entries.get(key);
    if (rec === undefined) {
      rec = { tag: key, count: 0, first: clip(messageOf(e)), firstAt: Date.now(), lastAt: 0 };
      entries.set(key, rec);
    }
    rec.count += 1;
    rec.lastAt = Date.now();
    const once = opts === undefined || opts.once !== false;
    // The first warning is the only one that carries a fresh message; repeats only bump the count.
    if (once && rec.count > 1) return;
    if (typeof console === "undefined" || typeof console.warn !== "function") return;
    const detail = once ? rec.first : clip(messageOf(e));
    const note = once
      ? "（同 tag 后续静默；累计 " + rec.count + " 次，明细用 swallowStats() 查）"
      : "（第 " + rec.count + " 次）";
    console.warn("[swallow] " + key + ": " + detail + note);
  } catch {
    // The sink must not become the failure it is meant to absorb.
  }
}

/**
 * Snapshot of every tag this Worker isolate has swallowed, most frequent first (ties by tag, so two
 * runs over the same events print the same order). Returns fresh objects: a caller cannot corrupt
 * the ledger.
 */
export function swallowStats(): SwallowEntry[] {
  try {
    return Array.from(entries.values())
      .map((r) => ({ tag: r.tag, count: r.count, first: r.first, firstAt: r.firstAt, lastAt: r.lastAt }))
      .sort((a, b) => (b.count - a.count) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  } catch {
    return [];
  }
}

/** Drop every counter. Used by tests and by any future admin probe. */
export function swallowReset(): void {
  try {
    entries.clear();
  } catch {
    // A frozen Map is not a reason to break a request.
  }
}
