/**
 * The status panel's assembly: one context port, one runtime, one readyState gate.
 *
 * The gate moved here from the adapter because it is a decision, not a platform access. The old
 * wiring ended with `if (document.readyState === "loading") addEventListener("DOMContentLoaded",
 * start); else start();` — same condition, same two branches, called from `initStatusPanel()`.
 * @module services/ui/status-panel/product
 */
import type { StatusPanelDeps } from "./deps";
import { createContextPort } from "./context";
import { createPanelRuntime } from "./render";

/**
 * Mount the panel and start the refresh loop.
 * @param deps - the platform surface resolved by the adapter.
 */
export function startStatusPanel(deps: StatusPanelDeps): void {
  const context = createContextPort(deps);
  const runtime = createPanelRuntime(deps, context);
  // The skeleton carries copy; wait for the catalog so the first paint never shows raw keys.
  const boot = (): void => { deps.copyReady(() => runtime.start()); };
  if (deps.readyState() === "loading") deps.onDoc("DOMContentLoaded", boot);
  else boot();
}
