/**
 * The scroll-half of the mobile shell: hide the top and bottom bars while the user reads downward,
 * reveal them on any upward move, at the top, or when there is nothing to scroll.
 *
 * `lastY` is the baseline the next event is compared against; the published `navHideReset` is how a
 * programmatic jump (history restore, character switch, session switch) tells this listener "you did
 * not see that scroll". The rAF throttle keeps a long flick to one decision per frame.
 *
 * @module services/ui/mobile-shell/scroll
 */
import { msIsScrollable, msScrollAction } from "../mobile-shell";
import type { MobileShellDeps, MsEl } from "./deps";

/**
 * Attach the scroll listener and publish the baseline reset.
 * @param deps - page ports.
 * @param historyWrap - the transcript scroller captured at `create()` time; null disables the half.
 */
export function setupScrollHide(deps: MobileShellDeps, historyWrap: MsEl | null): void {
  if (!historyWrap) return;
  let lastY = 0;
  let ticking = false;

  function reset(): void {
    deps.body()!.classList.remove("nav-hidden");
    lastY = historyWrap!.scrollTop;
  }
  deps.publishReset(reset);

  historyWrap.addEventListener(
    "scroll",
    function () {
      if (ticking) return;
      ticking = true;
      deps.raf(function () {
        ticking = false;
        const y = historyWrap!.scrollTop;
        const action = msScrollAction(y, lastY, msIsScrollable(historyWrap!.scrollHeight, historyWrap!.clientHeight));
        if (action === "show") deps.body()!.classList.remove("nav-hidden");
        else if (action === "hide") deps.body()!.classList.add("nav-hidden");
        if (action !== "none") lastY = y;
      });
    },
    { passive: true },
  );
}
