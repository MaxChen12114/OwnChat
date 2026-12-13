/**
 * The chat-ux product assembly: the welcome-page patch runs immediately (it must beat the inline
 * click handler), and the row buttons / auto-scroll wire in that order.
 *
 * 2026-12-08: boot scripts are appended dynamically, so this file can mount AFTER `window.load`
 * (slow first paint, cold history hydrate). A plain onWin("load") then never fires and restored
 * messages keep no action row — the mobile DeepSeek action bar needs those real buttons. Wire
 * immediately when the document is already past "loading"; keep the listener otherwise.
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
  let wired = false;
  const wire = (): void => {
    if (wired) return;
    wired = true;
    wireRowActions(deps);
    wireAutoScroll(deps);
  };
  if (deps.dom.readyState() !== "loading") wire();
  else deps.dom.onWin("load", wire);
}
