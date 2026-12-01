/**
 * The `Window` members the agent-workspace slice reads, declared once so
 * `services/data/agent-workspace/deps.ts` can name them without an assertion.
 *
 * `dbSvc`, `appSvc` and `tauriSvc` are already declared by other slices (globals.d.ts,
 * services/tools/agent/tools/window.d.ts, services/ui/settings/window.d.ts); redeclaring them with
 * another type would be a duplicate property error, so this file only adds the one name nobody else
 * declares: the lazily loaded text-search port.
 */
import type { TextSearchPort } from "../agent-workspace";

declare global {
  interface Window {
    /** tooling/l0/wiring/text-search.js → services/data/text-search.ts (may load after this slice). */
    textSearchSvc?: TextSearchPort | null;
  }
}

export {};
