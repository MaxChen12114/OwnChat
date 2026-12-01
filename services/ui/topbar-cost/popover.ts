/**
 * The bill popover: the open/close state machine, the body re-parenting, the placement clamp and
 * the 2s repaint while the card is open.
 *
 * `#topbar` carries `backdrop-filter: blur()`, which makes it the containing block for fixed
 * children. A card left inside it would position against the bar instead of the viewport, so it
 * moves to body and `left`/`top` stay viewport coordinates. The coordinates are zeroed before
 * measuring because a leftover `left` would feed back into the measured width.
 *
 * @module services/ui/topbar-cost/popover
 */
import { topbarCostBillHtml, topbarCostPopPlace } from "../topbar-cost";
import type { TopbarCostDeps } from "./deps";

export interface TopbarCostPopover {
  /** Bind the four listeners and the follow timer; a missing button or card is a silent no-op. */
  ready(): void;
}

/**
 * Build the popover over one page.
 * @param deps - page ports (element lookup, viewport width, the document/window buses).
 */
export function createTopbarCostPopover(deps: TopbarCostDeps): TopbarCostPopover {
  function ready(): void {
    const btn = deps.byId("costDisplay");
    const pop = deps.byId("billPop");
    if (!btn || !pop) return;

    // #topbar carries backdrop-filter: blur(), which makes it the containing block for fixed children.
    // A card left inside it would position against the bar instead of the viewport, so it moves to body
    // and `left`/`top` stay viewport coordinates.
    if (pop.parentElement !== deps.body()) deps.body()!.appendChild(pop);

    function render(): void {
      pop!.innerHTML = topbarCostBillHtml(btn!.dataset.today, btn!.dataset.total);
    }

    function place(): void {
      // Zero first: a leftover left from the previous open would feed back into the measured width.
      pop!.style.left = "0px";
      pop!.style.top = "0px";
      const anchor = btn!.getBoundingClientRect();
      const next = topbarCostPopPlace({
        anchorLeft: anchor.left,
        anchorBottom: anchor.bottom,
        popWidth: pop!.getBoundingClientRect().width,
        viewportWidth: deps.winWidth(),
      });
      pop!.style.left = next.left + "px";
      pop!.style.top = next.top + "px";
    }

    function open(): void {
      render();
      pop!.hidden = false;
      place();
    }

    function close(): void {
      pop!.hidden = true;
    }

    btn.addEventListener("click", function (e: Event) {
      e.stopPropagation();
      if (pop!.hidden) open();
      else close();
    });
    btn.addEventListener("keydown", function (e: KeyboardEvent) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (pop!.hidden) open();
        else close();
      }
    });
    deps.onDocClick(function (target: unknown) {
      if (pop!.hidden) return;
      if (deps.contains(pop!, target)) return;
      close();
    });
    deps.onDocKeydown(function (key: string | undefined) {
      if (key === "Escape" && !pop!.hidden) close();
    });
    deps.onWin("resize", function () {
      if (!pop!.hidden) place();
    });
    // Follow the dataset while the card is open: app.js refreshes it on its own cycle.
    deps.setInterval(function () {
      if (!pop!.hidden) render();
    }, 2000);
  }

  return { ready };
}
