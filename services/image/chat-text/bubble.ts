/**
 * The photo bubble: the spinner, the image, the base-image notice and the retry box.
 *
 * The insertion order is load-bearing — a photo belongs right after the answer that asked for it,
 * not at the bottom of a long history: `afterRow` is used when it is still the chat's child, else the
 * row lands before the bottom spacer, else at the end. Every variant re-scrolls, because a photo
 * that arrives off-screen reads as "nothing happened".
 * @module services/image/chat-text/bubble
 */
import type { ChatTextDeps, ChatTextEl } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The bubble's public surface: build a placeholder, then fill it in one of three ways. */
export interface PhotoBubblePort {
  loading(): DocumentFragment;
  renderPhotoBubble(afterRow: ChatTextEl | null, card: unknown): ChatTextEl | null;
  setBubbleImage(bubble: ChatTextEl | null, imageUrl: unknown): void;
  setBubbleNotice(bubble: ChatTextEl | null, text: string): void;
  setBubbleError(bubble: ChatTextEl | null, retryFn: (() => void) | null, errMsg: unknown): void;
  scrollChat(): void;
}

/** A record read for the card fields the bubble prints. */
function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) out[k] = v;
  }
  return out;
}

/**
 * Build the bubble port over the resolved dependencies.
 * @param deps - the slice's platform surface.
 * @returns The four bubble writers plus the shared scroll.
 */
export function createPhotoBubble(deps: ChatTextDeps): PhotoBubblePort {
  function loading(): DocumentFragment {
    const frag = domSvc.htmlRaw(
      '<div style="display:flex;align-items:center;gap:8px;opacity:.75;font-size:13px;"><span style="width:14px;height:14px;border:2px solid currentColor;border-top-color:transparent;border-radius:50%;display:inline-block;animation:ci-spin .8s linear infinite;"></span><span class="ci-loading-label"></span></div>',
    );
    // The spinner skeleton is static; the label is copy and lands through the text sink.
    const label = frag.querySelector(".ci-loading-label");
    if (label) label.textContent = deps.t("image.chatText.sending");
    return frag;
  }

  function ensureSpinCss(): void {
    if (deps.byId("ci-spin-css")) return;
    const style = deps.doc.createElement("style");
    style.id = "ci-spin-css";
    style.textContent = "@keyframes ci-spin{to{transform:rotate(360deg)}}";
    deps.doc.head.appendChild(style);
  }

  function scrollChat(): void {
    const hw = deps.byId("history");
    if (!hw) return;
    try {
      hw.scrollTo({ top: hw.scrollHeight, behavior: "auto" });
    } catch (e) {
      hw.scrollTop = hw.scrollHeight;
    }
  }

  function renderPhotoBubble(afterRow: ChatTextEl | null, card: unknown): ChatTextEl | null {
    const chat = deps.byId("chat");
    const spacer = deps.byId("bottom-spacer");
    if (!chat) return null;
    ensureSpinCss();
    const rec = recOf(card);
    const row = deps.doc.createElement("div");
    row.className = "row ai chat-image-row";
    const avatar = deps.doc.createElement("div");
    avatar.className = "avatar bot";
    const face = deps.doc.createElement("span");
    face.className = "bot-face";
    face.textContent = rec.icon ? String(rec.icon) : "🙂";
    avatar.appendChild(face);
    if (rec.name) avatar.title = String(rec.name);
    const content = deps.doc.createElement("div");
    content.className = "content";
    const meta = deps.doc.createElement("div");
    meta.className = "meta";
    if (rec.name) meta.textContent = String(rec.name);
    const head = deps.doc.createElement("div");
    head.className = "row-head";
    head.appendChild(avatar);
    head.appendChild(meta);
    const bubble = deps.doc.createElement("div");
    bubble.className = "bubble ai chat-image-bubble";
    bubble.style.minWidth = "140px";
    domSvc.setHtml(bubble, loading());
    content.appendChild(bubble);
    row.appendChild(head);
    row.appendChild(content);
    deps.decorateAiRow(row, card);
    if (afterRow && afterRow.parentNode === chat && afterRow.nextSibling) chat.insertBefore(row, afterRow.nextSibling);
    else if (spacer) chat.insertBefore(row, spacer);
    else chat.appendChild(row);
    scrollChat();
    return bubble;
  }

  function setBubbleImage(bubble: ChatTextEl | null, imageUrl: unknown): void {
    if (!bubble) return;
    domSvc.clear(bubble);
    const img = deps.doc.createElement("img");
    img.src = String(imageUrl);
    img.alt = deps.t("image.chatText.photoAlt");
    // A long conversation keeps every image decoded and resident; lazy/deferred keeps offscreen
    // photos cheap without changing what is on screen.
    try {
      img.loading = "lazy";
      img.decoding = "async";
    } catch (e) { swallow("image.chat-text.bubble", e); }
    img.style.cssText = "max-width:220px;max-height:300px;border-radius:10px;display:block;cursor:zoom-in;";
    img.addEventListener("click", () => {
      deps.openUrl(String(imageUrl));
    });
    bubble.appendChild(img);
    scrollChat();
  }

  // A selfie with no base image is generated from the card alone, so say so instead of pretending.
  function setBubbleNotice(bubble: ChatTextEl | null, text: string): void {
    if (!bubble) return;
    const n = deps.doc.createElement("div");
    n.className = "chat-image-notice";
    n.style.cssText = "margin-top:6px;font-size:11px;line-height:1.5;color:#b8860b;opacity:.9;max-width:220px;word-break:break-word;";
    n.textContent = "ⓘ " + text;
    bubble.appendChild(n);
    scrollChat();
  }

  function setBubbleError(bubble: ChatTextEl | null, retryFn: (() => void) | null, errMsg: unknown): void {
    if (!bubble) return;
    domSvc.clear(bubble);
    const box = deps.doc.createElement("div");
    box.style.cssText = "display:flex;align-items:center;gap:8px;font-size:13px;color:#c66;flex-wrap:wrap;";
    const txt = deps.doc.createElement("span");
    txt.textContent = deps.t("image.chatText.sendFailed");
    const btn = deps.doc.createElement("button");
    btn.textContent = deps.t("image.chatText.retry");
    btn.className = "smallbtn";
    btn.style.cssText = "font-size:12px;padding:2px 8px;";
    btn.addEventListener("click", () => {
      if (retryFn) retryFn();
    });
    box.appendChild(txt);
    box.appendChild(btn);
    // `errMsg.message || errMsg` — an Error prints its message, a bare string prints itself.
    const msg = errMsg && typeof errMsg === "object" && "message" in errMsg ? errMsg.message : errMsg;
    if (msg) {
      const d = deps.doc.createElement("div");
      d.style.cssText = "width:100%;font-size:11px;opacity:.7;word-break:break-all;";
      d.textContent = String(msg);
      box.appendChild(d);
    }
    bubble.appendChild(box);
  }

  return {
    loading: loading,
    renderPhotoBubble: renderPhotoBubble,
    setBubbleImage: setBubbleImage,
    setBubbleNotice: setBubbleNotice,
    setBubbleError: setBubbleError,
    scrollChat: scrollChat,
  };
}
