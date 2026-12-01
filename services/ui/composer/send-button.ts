/**
 * The send button's shape and the textarea's auto-height, plus the rAF throttle both share.
 *
 * Two rules carry the meaning: the button becomes stop only while a turn runs AND the box is empty
 * (text in the box means the press is an interjection, not an interrupt — same button, two
 * meanings), and resetting the icon goes through `innerHTML` because `textContent = "发送"` would
 * drop the SVG.
 *
 * The rAF throttle is one frame per burst: every keystroke otherwise forces a scrollHeight read plus
 * two style writes, which is the measured hitch when a drag gesture runs alongside typing.
 * @module services/ui/composer/send-button
 */
import { composerSendMode } from "../composer";
import type { ComposerDeps, El } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** The host ports the button needs (normalized by the adapter's `create`). */
export interface SendButtonPorts {
  input: El | null;
  send: El | null;
  sendIconHtml: string;
  stopIconHtml: string;
  isAgentRunning(): boolean;
  onLayoutChange(): void;
}

/** The button surface the shell returns to its caller. */
export interface SendButtonApi {
  updateSendBtnState(): void;
  wireInput(): void;
}

/**
 * @param deps - the resolved dependency object.
 * @param ports - the textarea, the button, the two icon strings and the two callbacks.
 * @returns The button and input surface.
 */
export function mountSendButton(deps: ComposerDeps, ports: SendButtonPorts): SendButtonApi {
  const inputEl = ports.input;
  const sendBtn = ports.send;
  const sendIconHtml = ports.sendIconHtml;
  const stopIconHtml = ports.stopIconHtml;
  const isAgentRunning = ports.isAgentRunning;
  const onLayoutChange = ports.onLayoutChange;

  function updateSendBtnState(): void {
    if (!sendBtn) return;
    const mode = composerSendMode(!!isAgentRunning(), (inputEl && inputEl.value) || "");
    if (mode === "stop") {
      if (!sendBtn.classList.contains("is-stop")) {
        sendBtn.classList.add("is-stop");
        domSvc.setHtml(sendBtn, domSvc.htmlTrusted(stopIconHtml, "snapshot:element-markup"));
      }
      sendBtn.title = "停止";
      sendBtn.setAttribute("aria-label", "停止");
      return;
    }
    if (sendBtn.classList.contains("is-stop")) {
      sendBtn.classList.remove("is-stop");
      if (sendIconHtml) domSvc.setHtml(sendBtn, domSvc.htmlTrusted(sendIconHtml, "snapshot:element-markup"));
      else sendBtn.textContent = "发送";
    }
    sendBtn.title = "发送";
    sendBtn.setAttribute("aria-label", "发送");
  }

  // One frame per burst: every keystroke otherwise forces a scrollHeight read plus two style
  // writes, which is the measured hitch when a drag gesture runs alongside typing.
  let inputRaf = 0;
  function wireInput(): void {
    if (!inputEl) return;
    inputEl.addEventListener("input", function () {
      if (inputRaf) return;
      inputRaf = deps.requestFrame(function () {
        inputRaf = 0;
        inputEl.style.height = "auto";
        inputEl.style.height = inputEl.scrollHeight + "px";
        updateSendBtnState();
        onLayoutChange();
      });
    });
  }

  return { updateSendBtnState: updateSendBtnState, wireInput: wireInput };
}
