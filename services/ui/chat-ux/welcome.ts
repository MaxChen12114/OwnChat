/**
 * The desktop welcome page: closing it hides it for THIS SESSION ONLY, never permanently.
 *
 * index.html's ✕ handler writes `cfw_welcome_dismissed_v1='1'` synchronously, which used to kill
 * the welcome page forever. Here: ① boot clears the persisted flag so every launch counts as
 * not-yet-dismissed; ② after a close click, clear the key one tick later to override the inline
 * write — the page stays hidden for the session but returns on relaunch. The web build has no
 * `html.is-desktop`, so the welcome page is already display:none there and this block is a no-op.
 *
 * Behaviour and comment copied from the classic wiring; only the platform calls moved behind
 * {@link ChatUxDeps}.
 * @module services/ui/chat-ux/welcome
 */
import { CHATUX_WELCOME_DISMISSED_KEY } from "../chat-ux";
import type { ChatUxDeps } from "./deps";

/**
 * Install the session-only dismissal fix.
 * @param deps - platform ports resolved by the adapter.
 */
export function wireWelcomeDismissFix(deps: ChatUxDeps): void {
  const KEY = CHATUX_WELCOME_DISMISSED_KEY;
  deps.win.storageRemove(KEY);
  const root = deps.dom.docElement();
  try {
    if (root) root.classList.remove("welcome-dismissed");
  } catch (e) {
    // a missing <html> class list is not fatal here
  }
  function wire(): void {
    const cb = deps.dom.byId("owCloseBtn");
    if (!cb || cb.__uxDismissFix) return;
    cb.__uxDismissFix = "1";
    deps.dom.onEl(cb, "click", function () {
      // The inline handler in index.html writes LS='1' synchronously; clear one tick later so
      // this session keeps the page hidden but nothing persists.
      deps.win.setTimeout(function () {
        deps.win.storageRemove(KEY);
      }, 0);
    });
  }
  if (deps.dom.readyState() === "loading") deps.dom.onDoc("DOMContentLoaded", wire);
  else wire();
  deps.win.setTimeout(wire, 800);
}
