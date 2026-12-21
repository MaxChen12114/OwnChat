/**
 * The scroll behaviours: the bottom spacer, the near-bottom test, the throttled jump and the
 * history anchor.
 *
 * Three rules are carried over because all three were fixes:
 *  - **The spacer is `ceil(composer + gap + extra + keyboardInset)`.** Fractional composer heights
 *    would otherwise leave a 1px sliver of chat visible behind the composer, and the `--kb` fallback
 *    path is the one WebViews need where the layout viewport does not shrink.
 *  - **The jump is RAF-throttled and yields to a gesture.** Each delta chunk used to fire
 *    `isNearBottom()` + `scrollTo`, two synchronous layout queries fighting the main thread at
 *    streaming frequency; and while a touch/wheel gesture holds the scroll position (the deadline
 *    chat-ux maintains) the view must not be yanked back to the bottom.
 *  - **A history repaint restores one anchor.** Rows built at the top of the list shift everything
 *    below them; capturing the first visible row (by node for a prefix insert, by `data-sidx` for a
 *    full repaint) and correcting `scrollTop` by the measured delta is what keeps the reader's
 *    place instead of jumping to the bottom or to the top.
 * @module services/ui/message-list/scroll
 */
import type { MessageListDeps, MessageListEl } from "./deps";
import { messageListElOf } from "./deps";
import { ML_DEFAULT_EXTRA, ML_DEFAULT_GAP, mlIsNearBottom, mlParseLen, mlSpacerHeight } from "../message-list";

/** The four boxes the spacer math, the scroll and the anchor need (all may be absent in a harness). */
export interface ScrollEls {
  composer: MessageListEl | null;
  spacer: MessageListEl | null;
  history: MessageListEl | null;
  chat: MessageListEl | null;
}

/** What a history repaint must preserve: the user's place, not just "scroll to bottom". */
export interface ScrollAnchor {
  /** The view was within the near-bottom band, so staying at the bottom is the right restore. */
  atBottom: boolean;
  /** First row crossing the viewport top; kept by reference because a prefix insert reuses rows. */
  el: MessageListEl | null;
  /** That row's `data-sidx`: the identity a full repaint has to look the fresh row up by. */
  sidx: string;
  /** The row's top relative to the scroller at snapshot time. */
  offset: number;
}

/** The scroll port the row factory and the renderer share. */
export interface ScrollPort {
  updateSpacer(): void;
  isNearBottom(): boolean;
  scrollToBottom(): void;
  /** Snapshot the visible anchor before mutating the row list (null when there is no scroller). */
  captureAnchor(): ScrollAnchor | null;
  /**
   * Put the view back where {@link captureAnchor} found it.
   * @param anchor - the snapshot, or null for "nothing to restore".
   * @param mode - `element` when the row node survives (prefix insert); `sidx` when the repaint
   *   rebuilt every row and the snapshot can only be matched by session index.
   */
  restoreAnchor(anchor: ScrollAnchor | null, mode: "element" | "sidx"): void;
}

/**
 * Build the scroll port over the resolved dependencies.
 * @param deps - the slice's platform surface.
 * @param els - the composer/spacer/history/chat handles captured at create().
 * @returns The three scroll behaviours plus the anchor pair.
 */
export function createScrollPort(deps: MessageListDeps, els: ScrollEls): ScrollPort {
  const composerEl = els.composer;
  const spacerEl = els.spacer;
  const historyWrap = els.history;
  const chatEl = els.chat;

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

  /** A row's top relative to the scroller's top; null where the platform cannot measure. */
  function rowTop(el: MessageListEl): number | null {
    if (!historyWrap || typeof el.getBoundingClientRect !== "function") return null;
    try {
      const rect = el.getBoundingClientRect();
      const scroller = historyWrap.getBoundingClientRect();
      const top = typeof rect.top === "number" ? rect.top : NaN;
      const base = typeof scroller.top === "number" ? scroller.top : NaN;
      if (!isFinite(top) || !isFinite(base)) return null;
      return top - base;
    } catch (e) {
      return null;
    }
  }

  /** First row whose bottom edge is below the viewport top — the one the reader is looking at. */
  function visibleRow(): MessageListEl | null {
    if (!chatEl || !historyWrap) return null;
    try {
      const scroller = historyWrap.getBoundingClientRect();
      const scrollerTop = typeof scroller.top === "number" ? scroller.top : NaN;
      if (!isFinite(scrollerTop)) return null;
      for (let i = 0; i < chatEl.children.length; i++) {
        const el = messageListElOf(chatEl.children[i]);
        if (!el || !el.classList || !el.classList.contains("row")) continue;
        if (typeof el.getBoundingClientRect !== "function") continue;
        const rect = el.getBoundingClientRect();
        const bottom = typeof rect.bottom === "number"
          ? rect.bottom
          : (typeof rect.top === "number" && typeof rect.height === "number" ? rect.top + rect.height : NaN);
        if (!isFinite(bottom)) continue;
        if (bottom > scrollerTop) return el;
      }
    } catch (e) {
      return null;
    }
    return null;
  }

  function captureAnchor(): ScrollAnchor | null {
    if (!historyWrap) return null;
    const atBottom = isNearBottom();
    const el = visibleRow();
    const sidx = el && el.dataset && typeof el.dataset.sidx === "string" ? el.dataset.sidx : "";
    const top = el ? rowTop(el) : null;
    return { atBottom: atBottom, el: el, sidx: sidx, offset: top === null ? 0 : top };
  }

  function findRowBySidx(sidx: string): MessageListEl | null {
    if (!chatEl || !sidx) return null;
    for (let i = 0; i < chatEl.children.length; i++) {
      const el = messageListElOf(chatEl.children[i]);
      if (!el || !el.dataset) continue;
      if (el.dataset.sidx === sidx) return el;
    }
    return null;
  }

  function restoreAnchor(anchor: ScrollAnchor | null, mode: "element" | "sidx"): void {
    if (!anchor) return;
    if (anchor.atBottom) { scrollToBottom(); return; }
    if (!historyWrap) return;
    const target = mode === "element" ? anchor.el : findRowBySidx(anchor.sidx);
    if (!target) return;
    const top = rowTop(target);
    if (top === null) return;
    const delta = top - anchor.offset;
    if (!delta) return;
    try { historyWrap.scrollTop += delta; } catch (e) { swallow("ui.message-list.scroll", e); }
  }

  return {
    updateSpacer: updateSpacer,
    isNearBottom: isNearBottom,
    scrollToBottom: scrollToBottom,
    captureAnchor: captureAnchor,
    restoreAnchor: restoreAnchor,
  };
}
