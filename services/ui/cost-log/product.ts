/**
 * The cost-log product assembly.
 *
 * The card is mounted on `load` rather than at parse time because the settings drawer may not have
 * built its slots yet; the slot lookup claims occupancy before checking the DOM, so a page that
 * still ships a static `#costSummary` keeps the claim without mounting a second copy. Everything
 * else runs in the old wiring's order: mount, export, clear, sync, then the refresh hook and the
 * first render, then the settings-button repaint.
 *
 * @module services/ui/cost-log/product
 */
import { wireCostClear, wireCostExport, wireCostSync } from "./actions";
import type { CostLogCard } from "./card";
import type { CostLogDeps } from "./deps";

/**
 * Register the load handler that mounts and wires the card.
 * @param deps - page ports resolved by the adapter.
 * @param card - the card the buttons repaint.
 */
export function startCostLog(deps: CostLogDeps, card: CostLogCard): void {
  deps.onWinLoad(function () {
    card.mount();
    wireCostExport(deps);
    wireCostClear(deps, card);
    wireCostSync(deps, card);
    // The sync engine calls this after pulling remote buckets, so the card needs no poll of its own.
    deps.exposeRefresh(card.render);
    card.render();
    // Background turns can bill between drawer opens; repaint when the settings button is pressed.
    const settingsBtn = deps.byId("settingsBtn");
    if (settingsBtn) deps.onEl(settingsBtn, "click", card.render);
  });
}
