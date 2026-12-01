/**
 * Smart auto-scroll for the chat transcript: follow new content while the user sits at the bottom,
 * stay out of the way while they read, and yield completely during a touch/wheel gesture.
 *
 * The 2026-10-07 drag-lag fix (E-A) is the part worth keeping in mind: while a finger is scrolling,
 * auto-follow must pause; the old implementation fired a smooth scroll per ~70ms text mutation, so
 * holding the finger kept yanking the position back. The deadline is shared with app.js's scroll
 * path through the `scrollTouchUntil` hostApi contract; the arithmetic lives in
 * services/ui/chat-ux.ts and this module only wires the listeners.
 * @module services/ui/chat-ux/scroll
 */
import { chatUxIsTouchActive, chatUxNextTouchUntil, chatUxShouldFollow } from "../chat-ux";
import type { ChatUxDeps } from "./deps";

/**
 * Wire the scroll listeners. Returns without doing anything when #chat / #history are absent.
 * @param deps - platform and contract ports resolved by the adapter.
 */
export function wireAutoScroll(deps: ChatUxDeps): void {
  const chat = deps.dom.byId("chat");
  const history = deps.dom.byId("history");
  if (!chat || !history) return;

  // Follow to the latest message while the user sits at the bottom; leave them alone while they
  // scroll up to read.
  let autoScroll = true;
  deps.dom.onEl(history, "scroll", function () {
    const dist = history.scrollHeight - history.scrollTop - history.clientHeight;
    autoScroll = chatUxShouldFollow(dist, true);
  }, { passive: true });

  // 2026-10-07 drag-lag fix (E-A): while a finger is scrolling, auto-follow must yield. Now:
  // ① programmatic scrolls are instant (behavior:"auto"), never competing with gesture animation;
  // ② auto-follow pauses for TOUCH_WINDOW_MS after the last touch/wheel/pointer event, control
  // fully in the finger. The deadline math lives in the engine.
  const markUserScroll = (): void => {
    deps.contracts.setScrollTouchUntil(chatUxNextTouchUntil(deps.contracts.scrollTouchUntil() || 0, Date.now()));
  };
  ["touchstart", "touchmove", "wheel", "pointerdown"].forEach(function (ev) {
    deps.dom.onEl(history, ev, markUserScroll, { passive: true });
  });

  const scrollObserver = new MutationObserver(function () {
    if (!autoScroll) return;
    if (chatUxIsTouchActive(deps.contracts.scrollTouchUntil() || 0, Date.now())) return; // finger still scrolling — yield
    history.scrollTo({ top: history.scrollHeight, behavior: "auto" });
  });
  scrollObserver.observe(chat, { childList: true, subtree: true, characterData: true });

  // Clicking Send: force to the bottom even if the user had scrolled up into history.
  const sendBtn = deps.dom.byId("sendBtn");
  if (sendBtn) {
    deps.dom.onEl(sendBtn, "click", function () {
      autoScroll = true;
      deps.contracts.setScrollTouchUntil(0); // an explicit send outranks the gesture suppression window
      deps.win.setTimeout(function () {
        history.scrollTo({ top: history.scrollHeight, behavior: "auto" });
      }, 50);
    });
  }
}
