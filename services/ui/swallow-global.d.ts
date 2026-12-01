// services/ui/swallow-global.d.ts — the bare-global face of the silent-catch sink.
//
// Why this file exists (2026-11-30, fourth-round empty-catch sweep):
//   services/**/*.ts is emitted into classic scripts, so a catch site cannot `import` the sink — it
//   calls the global the swallow wiring publishes. The four-hundred-odd migrated sites therefore read
//   `catch (e) { swallow("<domain>.<file>", e); }`, and tsc sees no declaration for that name unless
//   one is written down here. Without it every touched file gains a TS2304 and the type ratchet turns
//   red, which is exactly the failure mode this declaration removes.
//
// Why it is a separate .d.ts instead of a line in tooling/typecheck/globals.d.ts:
//   globals.d.ts is the shared seam for the window.__* facades and sits inside another batch's edit
//   lock. A script-scoped declaration under services/ is picked up by the existing
//   `"../../services/**/*"` include, needs no config change, and cannot collide with that file.
//   The file has no top-level import/export on purpose: that is what keeps the declarations global
//   (a module-scoped .d.ts would declare a different, unreachable swallow).
//
// Shape source of truth: services/ui/swallow.ts (SwallowOpts / SwallowEntry). Only the fields the
// call sites and the dev panel read are declared here; the ledger's firstAt/lastAt stay an
// implementation detail of the sink so a caller cannot pin them. The real module's exports are
// bridged onto globalThis by tooling/l0/emit.mjs (`globalThis.<exportedName> = <name>`), and boot
// loads /services/ui/swallow.js before every business module (tooling/l0/scripts.json), so the bare
// name resolves at runtime exactly as declared here.

/**
 * Absorb one failure under `tag`. Never throws and never changes control flow, so a `catch` body
 * that used to be empty keeps running its surrounding fallback path unchanged.
 * @param tag "<domain>.<file>" or "<domain>.<file>.<action>" — aggregated in `swallowStats()`.
 * @param error The value bound by the catch clause (`unknown` by construction).
 * @param opts `{ once: false }` warns on every occurrence instead of the first per tag.
 */
declare function swallow(tag: string, error: unknown, opts?: { once?: boolean }): void;

/** Per-tag ledger, most frequent first. Fresh copies: mutating the result does not touch the sink. */
declare function swallowStats(): ReadonlyArray<{ tag: string; count: number; first: string }>;

/** Drop every counter (dev panel "clear" button and tests that need a clean ledger). */
declare function swallowReset(): void;
