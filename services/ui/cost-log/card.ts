/**
 * The cost-log card: the slot declaration, the card-shell fragments and the one render pass that
 * fills `#costSummary` and `#costDailyList`.
 *
 * The render is cheap enough to run on every settings open (one storage read plus one pass over the
 * log), which is why the sync engine and the settings button can both call it directly.
 *
 * @module services/ui/cost-log/card
 */
import {
  costDailyListHtml,
  costDateKey,
  costLogAggregate,
  costSummaryHtml,
  costWeekStart,
  costCardExtra,
  costCardTitle,
} from "../cost-log";
import type { CostLogDeps, CostLogEl } from "./deps";

export interface CostLogCard {
  /** Declare the card into `setAccountSlot` through the slot registry. */
  mount(): void;
  /** Repaint the summary strip and the day list from storage. */
  render(): void;
}

/**
 * Build the cost-log card over one page.
 * @param deps - page ports (cost facade, clock, document handles).
 */
export function createCostLogCard(deps: CostLogDeps): CostLogCard {
  function render(): void {
    const now = deps.now();
    const aggregate = costLogAggregate(deps.loadLog(), {
      today: costDateKey(new Date(now)),
      weekStart: costWeekStart(now),
      deviceId: deps.deviceId(),
      sumDay: deps.sumDay(),
    });
    const summary = deps.byId("costSummary");
    if (summary) summary.innerHTML = costSummaryHtml(aggregate);
    const daily = deps.byId("costDailyList");
    if (daily) daily.innerHTML = costDailyListHtml(aggregate);
  }

  function mount(): void {
    deps.copyReady(mountNow);
  }

  function mountNow(): void {
    // 2026-11-28 card-shell batch 2: shell + declareCard. The old mount probe sat on the inner
    // costSummary div while the card element already carried id costLogCard — declaring under the
    // card id moves the probe onto the card, and the summary/daily-list ids stay untouched (the
    // render pass still fills them by document id). The title and body come from the split
    // costCardTitle/costCardExtra fragments (services/ui/cost-log.ts); the description is a catalog
    // key now, so it cannot drift from the English build.
    deps.slotRegistry()!.declareCard({
      id: "costLogCard",
      slotId: "setCostSlot",
      build: function (slot: unknown) {
        const shell = deps.cardShell()!.createCardShell({
          id: "costLogCard",
          title: costCardTitle(),
          extra: costCardExtra(),
        });
        deps.of(slot)!.appendChild(deps.of(shell.card)!);
        return shell.card;
      },
    });
  }

  return { mount, render };
}
