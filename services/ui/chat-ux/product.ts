/**
 * The chat-ux product assembly: the welcome-page patch runs immediately (it must beat the inline
 * click handler), and the two load handlers are registered in the old order — buttons first, then
 * auto-scroll.
 * @module services/ui/chat-ux/product
 */
import type { ChatUxDeps } from "./deps";
import { wireRowActions } from "./buttons";
import { wireAutoScroll } from "./scroll";
import { wireWelcomeDismissFix } from "./welcome";

/**
 * Start the three behaviours over one dependency object.
 * @param deps - platform and contract ports resolved by the adapter.
 */
export function startChatUx(deps: ChatUxDeps): void {
  wireWelcomeDismissFix(deps);
  deps.dom.onWin("load", function () {
    wireRowActions(deps);
  });
  deps.dom.onWin("load", function () {
    wireAutoScroll(deps);
  });
}
