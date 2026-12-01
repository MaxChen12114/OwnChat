/**
 * The top-bar billing button's paint: the mode gate, the dataset amounts, the title and the
 * aria-label.
 *
 * `refresh` is also called from app.js on a timer, so it must survive a page that never received
 * the cost facade: it returns silently instead of throwing into the caller's tick. And free mode
 * must not read the figures at all — the button says "not billed", never "¥0".
 *
 * @module services/ui/topbar-cost/button
 */
import { topbarCostView } from "../topbar-cost";
import type { TopbarCostDeps } from "./deps";

export interface TopbarCostButton {
  /** Repaint `#costDisplay` from storage and the cost facade. */
  refresh(): void;
}

/**
 * Build the button painter over one page.
 * @param deps - page ports (element lookup, the mode flag, the figures).
 */
export function createTopbarCostButton(deps: TopbarCostDeps): TopbarCostButton {
  function refresh(): void {
    const btn = deps.byId("costDisplay");
    if (!btn) return;
    if (!deps.hasCost()) return;
    const billable = deps.modeIsFast();
    const stats = billable ? deps.costStats() : null;
    const view = topbarCostView({
      billable: billable,
      figures: stats,
    });
    if (view.placeholder) btn.classList.add("cost-placeholder");
    else btn.classList.remove("cost-placeholder");
    btn.title = view.title;
    btn.setAttribute("aria-label", view.ariaLabel);
    if (view.today === null || view.total === null) {
      delete btn.dataset.today;
      delete btn.dataset.total;
    } else {
      btn.dataset.today = view.today;
      btn.dataset.total = view.total;
    }
  }

  return { refresh };
}
