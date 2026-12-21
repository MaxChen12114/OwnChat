/**
 * The message-list product: `create(host)` assembles the scroll port, the row factory and the
 * renderer from the four DOM handles app.js passes.
 *
 * Per-instance state is created here and nowhere else: `create` may be called once per page today,
 * but the closure carries the composer/spacer/history/chat handles, so a second create must build
 * its own pair of ports instead of writing into the first. The returned member set is the old
 * literal's, in the same order.
 * @module services/ui/message-list/product
 */
import type { MessageListDeps } from "./deps";
import type { MessageListHost } from "./deps";
import { messageListElOf } from "./deps";
import { createScrollPort } from "./scroll";
import type { ScrollPort } from "./scroll";
import { createRowsPort } from "./rows";
import type { RowsPort } from "./rows";
import { createRenderPort, helpersOf } from "./render";
import type { RenderPort } from "./render";

/** The object app.js mounts under the frozen `messageList` contract name. */
export interface MessageListProduct {
  create(host?: MessageListHost): MessageListApi;
}

/** The per-instance api `create(host)` returns (the old literal's six members). */
export interface MessageListApi extends ScrollPort, RenderPort {
  makeRow(role: string, opts?: import("./rows").RowOpts): import("./rows").MessageListRow;
}

/**
 * Build the message-list product.
 * @param deps - the platform surface resolved by the adapter.
 * @returns The `create(host)` factory the page calls once.
 */
export function createMessageList(deps: MessageListDeps): MessageListProduct {
  return {
    create(host?: MessageListHost): MessageListApi {
      const h: MessageListHost = host || {};
      const composerEl = typeof h.getComposer === "function" ? messageListElOf(h.getComposer()) : null;
      const spacerEl = typeof h.getSpacer === "function" ? messageListElOf(h.getSpacer()) : null;
      const historyWrap = typeof h.getHistory === "function" ? messageListElOf(h.getHistory()) : null;
      const chatEl = typeof h.getChat === "function" ? messageListElOf(h.getChat()) : null;

      const scroll = createScrollPort(deps, { composer: composerEl, spacer: spacerEl, history: historyWrap, chat: chatEl });
      const rows = createRowsPort(deps, chatEl, spacerEl, scroll);
      const render = createRenderPort(deps, chatEl, spacerEl, rows, scroll, helpersOf(h));

      return {
        updateSpacer: scroll.updateSpacer,
        isNearBottom: scroll.isNearBottom,
        scrollToBottom: scroll.scrollToBottom,
        captureAnchor: scroll.captureAnchor,
        restoreAnchor: scroll.restoreAnchor,
        makeRow: rows.makeRow,
        clearUIRows: render.clearUIRows,
        applySessionHistory: render.applySessionHistory,
        renderSession: render.renderSession,
      };
    },
  };
}
