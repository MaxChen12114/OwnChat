/**
 * The three scroll behaviours: the bottom spacer, the near-bottom test and the throttled jump.
 *
 * Two rules are carried over because both were fixes:
 *  - **The spacer is `ceil(composer + gap + extra + keyboardInset)`.** Fractional composer heights
 *    would otherwise leave a 1px sliver of chat visible behind the composer, and the `--kb` fallback
 *    path is the one WebViews need where the layout viewport does not shrink.
 *  - **The jump is RAF-throttled and yields to a gesture.** Each delta chunk used to fire
 *    `isNearBottom()` + `scrollTo`, two synchronous layout queries fighting the main thread at
 *    streaming frequency; and while a touch/wheel gesture holds the scroll position (the deadline
 *    chat-ux maintains) the view must not be yanked back to the bottom.
 * @module services/ui/message-list/scroll
 */
import type { MessageListDeps, MessageListEl } from "./deps";
import { ML_DEFAULT_EXTRA, ML_DEFAULT_GAP, mlIsNearBottom, mlParseLen, mlSpacerHeight } from "../message-list";

/** The three boxes the spacer math and the scroll need (all may be absent in a harness). */
export interface ScrollEls {
  composer: MessageListEl | null;
  spacer: MessageListEl | null;
  history: MessageListEl | null;
}

/** The scroll port the row factory and the renderer share. */
export interface ScrollPort {
  updateSpacer(): void;
  isNearBottom(): boolean;
  scrollToBottom(): void;
}

/**
 * Build the scroll port over the resolved dependencies.
 * @param deps - the slice's platform surface.
 * @param els - the composer/spacer/history handles captured at create().
 * @returns The three scroll behaviours.
 */
export function createScrollPort(deps: MessageListDeps, els: ScrollEls): ScrollPort {
  const composerEl = els.composer;
  const spacerEl = els.spacer;
  const historyWrap = els.history;

  function updateSpacer(): void {
    if (!composerEl || !spacerEl || !historyWrap) return;
    const rect = composerEl.getBoundingClientRect();
    // 4.83: the --kb fallback path (WebViews where the layout viewport does not shrink) must
    // give up keyboard height at the bottom of the chat flow.
    const gap = mlParseLen(deps.computedValue("--composer-gap"), ML_DEFAULT_GAP);
    const extra = mlParseLen(deps.computedValue("--spacer-extra"), ML_DEFAULT_EXTRA);
    const kb = mlParseLen(deps.computedValue("--kb"), 0);
    const h = mlSpacerHeight(rect.height, gap, extra, kb);
    spacerEl.style.height = h + "px";
    historyWrap.style.scrollPaddingBottom = h + "px";
  }

  function isNearBottom(): boolean {
    if (!historyWrap) return false;
    return mlIsNearBottom(historyWrap.scrollHeight - historyWrap.scrollTop - historyWrap.clientHeight);
  }

  let rafPending = false;
  function scrollToBottom(): void {
    // 2026-10-07 drag-lag fix (E-A): while a touch/wheel gesture holds the scroll position
    // (deadline maintained by chat-ux), do not yank the view back to the bottom — streaming
    // deltas used to turn a held finger into a tug-of-war.
    const until = deps.contract("scrollTouchUntil");
    if (deps.now() < (typeof until === "number" ? until : 0)) return;
    if (rafPending || !historyWrap) return;
    rafPending = true;
    deps.raf(() => {
      rafPending = false;
      historyWrap.scrollTo({ top: historyWrap.scrollHeight, behavior: "auto" });
    });
  }

  return { updateSpacer: updateSpacer, isNearBottom: isNearBottom, scrollToBottom: scrollToBottom };
}
