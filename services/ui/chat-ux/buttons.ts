/**
 * The chat rows' action buttons: copy / retry / delete on every bubble, plus the stop button on the
 * AI row that is currently streaming.
 *
 * The decisions — sidx parsing, the turn-delete span, the resend give-up rule, stop visibility —
 * live in services/ui/chat-ux.ts and are imported here. This module owns the elements, the
 * mutation observer and the five frozen contracts; every contract read goes through
 * {@link ChatUxDeps} so the direct-read gate sees one adapter instead of six call sites.
 * @module services/ui/chat-ux/buttons
 */
import { chatUxIsStreaming, chatUxParseSidx, chatUxPlanTurnDelete, chatUxResendShouldGiveUp, chatUxResendText } from "../chat-ux";
import type { UxRow } from "../chat-ux";
import type { ChatUxDeps, ChatUxEl } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** A row's session index; `fallback` covers pre-sidx data exactly like the old `sidOf`. */
function sidOf(row: ChatUxEl, fallback: number | null): number | null {
  return chatUxParseSidx(row && row.dataset ? row.dataset.sidx : undefined, fallback);
}

/**
 * Wire the row buttons. The two elements are looked up on load, and the function returns without
 * doing anything when the chat UI is not on the page (the welcome / login shells).
 * @param deps - platform and contract ports resolved by the adapter.
 */
export function wireRowActions(deps: ChatUxDeps): void {
  const chat = deps.dom.byId("chat");
  const sendBtn = deps.dom.byId("sendBtn");
  const msgInput = deps.dom.byId("msg");
  if (!chat || !sendBtn || !msgInput) return;

  // Styling lives in styles.css .msg-action-btn, shared with the Phase 4 theme system
  // (minimal / glass). 2026-09-14: linear SVG icons replaced bare text glyphs (■ U+25A0 /
  // ↺ U+21BA) which rendered as emoji on some platforms. Buttons are borderless, icon-only,
  // with the label in title/aria-label; text labels were wide and noisy.
  const ICON_STOP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
  const ICON_RETRY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';
  const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M15 6.5V5.2A2.2 2.2 0 0 0 12.8 3H5.2A2.2 2.2 0 0 0 3 5.2v7.6A2.2 2.2 0 0 0 5.2 15h1.3"/></svg>';
  const ICON_DEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9.5 7V5.4A1.4 1.4 0 0 1 10.9 4h2.2a1.4 1.4 0 0 1 1.4 1.4V7"/><path d="M6.5 7l.8 12a1.6 1.6 0 0 0 1.6 1.5h6.2a1.6 1.6 0 0 0 1.6-1.5L17.5 7"/><path d="M10.5 11v6M13.5 11v6"/></svg>';

  function makeBtn(label: string, iconSvg?: string): ChatUxEl {
    const btn = deps.dom.make("button");
    btn.className = "msg-action-btn";
    if (iconSvg) {
      domSvc.setHtml(btn, domSvc.htmlTrusted(iconSvg, "icon:repository-table"));
      btn.classList.add("icon-only");
    } else {
      btn.textContent = label;
    }
    btn.setAttribute("title", label);
    btn.setAttribute("aria-label", label);
    return btn;
  }

  // Shared: copy a bubble's text, with a navigator.clipboard + execCommand fallback for mobile.
  function bindCopy(btn: ChatUxEl, bubbleSelector: string, row: ChatUxEl): void {
    deps.dom.onEl(btn, "click", function () {
      const bubble = deps.dom.q(row, bubbleSelector);
      const text = bubble ? bubble.textContent.trim() : "";
      const doFallback = (): void => {
        const ta = deps.dom.make("textarea");
        ta.value = text;
        ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px;";
        const body = deps.dom.body();
        if (body) body.appendChild(ta);
        ta.focus();
        ta.select();
        try {
          deps.win.execCommand("copy");
          btn.classList.add("ok");
        } catch (e) {
          btn.textContent = deps.t("chatActions.failed");
        }
        if (body) body.removeChild(ta);
        deps.win.setTimeout(function () {
          btn.classList.remove("ok");
        }, 1200);
      };
      const clipboard = deps.win.clipboard();
      if (clipboard && deps.win.isSecureContext()) {
        clipboard
          .writeText(text)
          .then(function () {
            btn.classList.add("ok");
            deps.win.setTimeout(function () {
              btn.classList.remove("ok");
            }, 1200);
          })
          .catch(doFallback);
      } else {
        doFallback();
      }
    });
  }

  // Rows as the engine sees them. DOM row order is NOT the session index (agent tool rounds fold
  // into the following AI row) — data-sidx, stamped by the renderer, is authoritative; the engine
  // falls back to DOM indices only for pre-sidx data.
  function sessionLen(): number | null {
    const app = deps.app();
    try {
      const a = app && app.getSessionMessages ? app.getSessionMessages() : null;
      return a && typeof a.length === "number" ? a.length : null;
    } catch (e) {
      return null;
    }
  }

  function collectRows(): UxRow[] {
    return deps.dom.all(chat, ".row").map(function (r) {
      return { isUser: r.classList.contains("user"), sidx: sidOf(r, null) };
    });
  }

  // Shared: resend from a user row — remove every row from it down, truncate the session, refill
  // the composer and trigger send.
  function resendFromUserRow(userRow: ChatUxEl): void {
    const abort = deps.contracts.abortCurrent();
    if (abort) abort(true);
    const allRows = deps.dom.all(chat, ".row");
    const userIdx = allRows.indexOf(userRow);
    if (userIdx < 0) return;
    const bubble = deps.dom.q(userRow, ".bubble.user");
    if (!bubble) return;
    // 2026-09-14 attachment rework: the bubble holds file chips only, never file payloads, and
    // truncating would drop the original message (with full attachment text) from memory and
    // disk. Restore the ORIGINAL message from the session and re-stage its attachments instead.
    // 2026-10-08: read and truncate by the real index (sidx) — DOM row order is wrong on
    // sessions with agent tool rounds, which used to resend someone else's message.
    const sidx = sidOf(userRow, userIdx);
    if (sidx === null) return;
    let msg: Record<string, unknown> | null = null;
    try {
      const app = deps.app();
      msg = app && app.getSessionMessageAt ? app.getSessionMessageAt(sidx) : null;
    } catch (e) {
      // a missing session message falls back to the bubble text
    }
    const userText = chatUxResendText(msg, bubble.textContent.trim());
    if (chatUxResendShouldGiveUp(msg, userText)) return; // empty text AND no attachments
    for (let i = allRows.length - 1; i >= 0; i--) allRows[i].remove();
    try {
      const attach = deps.attach();
      if (msg && attach && attach.restage) attach.restage(msg);
    } catch (e) {
      // attachment re-staging is best-effort
    }
    const truncate = deps.contracts.sessionTruncateTo();
    if (truncate) truncate(sidx);
    const reset = deps.contracts.resetSending();
    if (reset) reset();
    else {
      sendBtn.disabled = false;
      sendBtn.textContent = "Send";
    }
    msgInput.value = userText;
    deps.win.dispatchInput(msgInput);
    deps.win.setTimeout(function () {
      deps.win.dispatchEnter(msgInput);
    }, 30);
  }

  // Shared: delete one full turn — the user row and/or its AI reply, plus any messages agent
  // tool rounds persisted. `mode` stays in the signature for caller compatibility (the
  // fromUser/fromAi distinction is subsumed by the turn boundary).
  function deleteRowPair(anchorRow: ChatUxEl, mode: string): void {
    void mode;
    const abort = deps.contracts.abortCurrent();
    if (abort) abort(true);
    const allRows = deps.dom.all(chat, ".row");
    const idx = allRows.indexOf(anchorRow);
    if (idx < 0) return;
    const plan = chatUxPlanTurnDelete(collectRows(), idx, sessionLen());
    if (!plan) return;
    for (let i = plan.endIdx - 1; i >= plan.startIdx; i--) allRows[i].remove();
    const del = deps.contracts.sessionDeleteAt();
    if (del) {
      // bySession: delete the real session span. Pre-sidx fallback: delete by the just-removed
      // DOM row count (closer to the real turn span than the old fixed ±1). Both cases pass
      // plan.start/plan.count — the engine picked which interpretation the arguments carry.
      del(plan.start, plan.count);
    }
    // __abortCurrent(true) already discarded partialStream, but its streaming row can linger in
    // the DOM — removing it here avoids a dangling AI row while the session has one message less.
    deps.dom.all(chat, '.row.ai[data-streaming="1"]').forEach(function (r) {
      r.remove();
    });
  }

  function addAiButtons(aiRow: ChatUxEl): void {
    if (aiRow.dataset.btnsAttached) return;
    aiRow.dataset.btnsAttached = "1";
    const content = deps.dom.q(aiRow, ".content");
    if (!content) return;

    const wrap = deps.dom.make("div");
    wrap.className = "my-action-btns";
    wrap.style.cssText =
      "display:flex;justify-content:flex-start;gap:8px;padding:4px 4px 2px;flex-wrap:wrap;";

    // Stop (visible only mid-stream; full stop semantics: releases the waiting gate, aborts the
    // request, unlocks Send. The old abort-fetch-only version never unwound a loop blocked on a
    // permission wait, so isSending stayed locked until relaunch).
    const stopBtn = makeBtn(deps.t("chatActions.stop"), ICON_STOP);
    stopBtn.classList.add("my-stop-btn");
    stopBtn.style.display = chatUxIsStreaming(aiRow.dataset.streaming) ? "" : "none";
    deps.dom.onEl(stopBtn, "click", function () {
      const stop = deps.contracts.stopCurrent();
      if (stop) stop();
      else {
        const abort = deps.contracts.abortCurrent();
        if (abort) abort();
      }
      stopBtn.style.display = "none";
      try {
        delete aiRow.dataset.streaming;
      } catch (e) {
        aiRow.removeAttribute("data-streaming");
      }
    });

    const copyBtn = makeBtn(deps.t("chatActions.copy"), ICON_COPY);
    bindCopy(copyBtn, ".bubble.ai", aiRow);

    // Retry: resend from the preceding user message.
    const retryBtn = makeBtn(deps.t("chatActions.retry"), ICON_RETRY);
    deps.dom.onEl(retryBtn, "click", function () {
      const allRows = deps.dom.all(chat, ".row");
      const aiIdx = allRows.indexOf(aiRow);
      if (aiIdx < 0) return;
      const prev = allRows[aiIdx - 1];
      if (!prev || !prev.classList.contains("user")) return;
      resendFromUserRow(prev);
    });

    // Delete: this AI row plus the user message before it, streaming leftovers cleaned up.
    const delBtn = makeBtn(deps.t("chatActions.delete"), ICON_DEL);
    deps.dom.onEl(delBtn, "click", function () {
      deleteRowPair(aiRow, "fromAi");
    });

    wrap.appendChild(stopBtn);
    wrap.appendChild(retryBtn);
    wrap.appendChild(delBtn);
    wrap.appendChild(copyBtn);
    content.appendChild(wrap);
  }

  function addUserButtons(userRow: ChatUxEl): void {
    if (userRow.dataset.btnsAttached) return;
    userRow.dataset.btnsAttached = "1";
    const content = deps.dom.q(userRow, ".content");
    if (!content) return;

    const wrap = deps.dom.make("div");
    wrap.className = "my-action-btns";
    wrap.style.cssText =
      "display:flex;justify-content:flex-end;gap:8px;padding:4px 4px 2px;flex-wrap:wrap;";

    const copyBtn = makeBtn(deps.t("chatActions.copy"), ICON_COPY);
    bindCopy(copyBtn, ".bubble.user", userRow);

    // Retry: resend from this user message; everything after it is dropped.
    const retryBtn = makeBtn(deps.t("chatActions.retry"), ICON_RETRY);
    deps.dom.onEl(retryBtn, "click", function () {
      resendFromUserRow(userRow);
    });

    // Delete: this user row plus the AI reply right after it.
    const delBtn = makeBtn(deps.t("chatActions.delete"), ICON_DEL);
    deps.dom.onEl(delBtn, "click", function () {
      deleteRowPair(userRow, "fromUser");
    });

    wrap.appendChild(retryBtn);
    wrap.appendChild(delBtn);
    wrap.appendChild(copyBtn);
    content.appendChild(wrap);
  }

  // Watch for newly added message rows and attach buttons (streaming replies, history restore,
  // multi-agent switching all trigger this).
  const observer = new MutationObserver(function () {
    deps.dom.all(chat, ".row.ai").forEach(addAiButtons);
    deps.dom.all(chat, ".row.user").forEach(addUserButtons);
  });
  observer.observe(chat, { childList: true });

  // First load: attach buttons to restored history too.
  deps.dom.all(chat, ".row.ai").forEach(addAiButtons);
  deps.dom.all(chat, ".row.user").forEach(addUserButtons);
}
