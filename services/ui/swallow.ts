/**
 * Central sink for failures a UI path chooses not to promote to an error.
 *
 * Why it exists: the wiring layer had 600+ empty `catch {}` bodies. Each one was a local, defensible
 * decision ("a failed vibrate must not break the toggle"), but together they made silent
 * disappearance the default behaviour: a panel closes, a card never mounts, a request loses its
 * overrides — and the console says nothing, so the bug is reported as "it just doesn't work".
 *
 * The contract is deliberately smaller than an error-reporting framework:
 *   1. count per tag — {@link swallowStats} answers "what keeps failing and how often";
 *   2. report at most once per tag — the first failure prints its message, later ones only bump the
 *      counter. A retry loop inside a 2s repaint timer would otherwise flood the console and bury
 *      the first (diagnostic) message;
 *   3. never throw and never change control flow — call sites stay inside their `catch`, so the
 *      surrounding fallback path runs exactly as it did with an empty body;
 *   4. zero dependencies, pure values in / console out, so Node can import the TS source directly
 *      (the browser gets the emitted classic script; the wiring publishes `window.swallowStats`).
 *
 * Green-field rule for call sites: `catch (e) { swallow("area.action", e); }` — the tag is
 * "file-or-area dot action" (`dev.panelRepaint`, `agent.steerQueue`). A catch that hides something
 * the user must see is NOT a swallow site: log `console.error` first, then swallow, and the report
 * of that migration calls it out.
 *
 * The 2026-11-30 fourth-round sweeps applied that rule to services/** (440 bodies in 96 sources),
 * tooling/l0/wiring/** (95), tooling/bundles/** (30) and src/** (13), with the tag derived from the
 * source path (`services/chat/app/agent.ts` → `chat.app.agent`, `tooling/bundles/flow/canvas.ts` →
 * `bundles.flow.canvas`) so the ledger reads as a file list. A body carrying only a comment was left
 * alone — the comment is the written reason — and test/swallow-sweep.test.mjs keeps that boundary:
 * zero empty bodies, every tag equal to its path. The Worker cannot reach this browser-bridged
 * global, so src/swallow.ts carries the same contract as a self-contained ESM module.
 * @module services/ui/swallow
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

/** Hard cap, so a 40MB response body bound to a catch cannot destroy the console. */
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
      ? "（同 tag 后续静默；累计 " + rec.count + " 次，明细 window.swallowStats()）"
      : "（第 " + rec.count + " 次）";
    console.warn("[swallow] " + key + ": " + detail + note);
  } catch {
    // The sink must not become the failure it is meant to absorb.
  }
}

/**
 * Snapshot of every tag this page has swallowed, most frequent first (ties by tag, so two runs over
 * the same events print the same order). Returns fresh objects: a caller cannot corrupt the ledger.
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

/** Drop every counter. For the dev panel's "clear" button and for tests that need a clean ledger. */
export function swallowReset(): void {
  try {
    entries.clear();
  } catch {
    // A frozen Map is not a reason to break a panel.
  }
}
