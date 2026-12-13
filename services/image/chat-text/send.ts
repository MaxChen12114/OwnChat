/**
 * The send path: the cooldown/cap gate, the base-image resolve, the prompt expansion and the one
 * provider call, plus the manual "send one now" entry the settings button uses.
 *
 * Three behaviours are load-bearing:
 *  - **The gate is consulted before anything is drawn.** A refused signal must leave no bubble.
 *  - **Rapid multi-character contexts skip the cooldown.** Group orchestration and the fishbowl
 *    debate run several characters in a row; the cooldown would silence every one after the first.
 *  - **The timeout is armed after the base image resolves**, because a selfie without a base can
 *    wait on a first-time base generation and a scene cannot. `retry` re-arms it.
 * @module services/image/chat-text/send
 */
import type { ChatTextDeps, ChatTextEl } from "./deps";
import type { ChatTextSettings } from "./settings";
import type { PhotoBubblePort } from "./bubble";
import { detectKind, LS_LAST_AT, shouldSend, timeoutFor } from "../chat-text";
import type { PhotoKind } from "../chat-text";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** `handleSignal` options; `card`, `kind` and `scenePrompt` are caller overrides. */
export interface SignalOpts {
  scene?: string;
  card?: unknown;
  afterRow?: ChatTextEl | null;
  manual?: boolean;
  kind?: string;
  scenePrompt?: string;
}

/** The send port the facade exposes. */
export interface ChatTextSend {
  handleSignal(opts: SignalOpts): void;
  requestManual(sceneText: unknown): void;
  inRapidMultiContext(): boolean;
}

/** A record read for the card. */
function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) out[k] = v;
  }
  return out;
}

/** The provider answer narrowed to the one field the bubble needs. */
function imageUrlOf(result: unknown): string | null {
  if (!result || typeof result !== "object" || !("imageUrl" in result)) return null;
  const url = result.imageUrl;
  return url ? String(url) : null;
}

/**
 * Build the send port over the settings and the bubble.
 * @param deps - the slice's platform surface.
 * @param settings - the switch/cooldown/cap/counter/base-image port.
 * @param bubble - the four bubble writers.
 * @returns The signal handler and the manual entry.
 */
export function createSendPort(deps: ChatTextDeps, settings: ChatTextSettings, bubble: PhotoBubblePort): ChatTextSend {
  // Group orchestration and the fishbowl debate both run several characters in a row; the cooldown
  // would otherwise silence every one of them after the first.
  function inRapidMultiContext(): boolean {
    try {
      if (deps.fishbowlMode()) return true;
    } catch (e) { swallow("image.chat-text.send", e); }
    try {
      if (deps.sceneIsMulti()) return true;
    } catch (e) { swallow("image.chat-text.send", e); }
    return false;
  }

  // The main flow: a signal arrived, so produce the image. `manual` bypasses cooldown and cap.
  function handleSignal(opts: SignalOpts): void {
    const o = opts || {};
    const scene = o.scene;
    if (!scene) return;
    const card = o.card || deps.activeCard() || null;
    const afterRow = o.afterRow || null;
    const manual = !!o.manual;
    const kind: PhotoKind = o.kind === "scene" ? "scene" : detectKind(scene);
    const lastAtRaw = deps.storageGet(LS_LAST_AT);
    const allowed = shouldSend({
      enabled: settings.isEnabled(),
      manual: manual,
      rapidMulti: inRapidMultiContext(),
      now: deps.now(),
      lastAt: parseInt(lastAtRaw || "0", 10) || 0,
      cooldownSec: settings.cooldownSec(),
      cap: settings.capPerChat(),
      count: settings.chatCount(),
    });
    if (!allowed) return;

    const rec = recOf(card);
    const characterId = rec.id ? String(rec.id) : "__none__";
    deps.storageSet(LS_LAST_AT, String(deps.now()));
    if (!manual) settings.bumpChatCount();

    const target = bubble.renderPhotoBubble(afterRow, card);
    let done = false;
    let timer = 0;
    let timeoutMs = 30000;
    let baseImg: unknown = null;

    function arm(): void {
      done = false;
      deps.clearTimeout(timer);
      timer = deps.setTimeout(() => {
        if (done) return;
        done = true;
        bubble.setBubbleError(target, retry, deps.t("image.chatText.timeout"));
      }, timeoutMs);
    }
    function retry(): void {
      if (target) domSvc.setHtml(target, bubble.loading());
      arm();
      runSend();
    }
    function runSend(): void {
      Promise.resolve(settings.callSendPhoto(characterId, o.scenePrompt || scene, baseImg || undefined, kind))
        .then((res) => {
          if (done) return;
          done = true;
          deps.clearTimeout(timer);
          const url = imageUrlOf(res);
          if (url) {
            bubble.setBubbleImage(target, url);
            if (kind !== "scene" && !baseImg) {
              bubble.setBubbleNotice(target, deps.t("image.chatText.noBaseNote"));
            }
          } else bubble.setBubbleError(target, retry, deps.t("image.chatText.emptyResult"));
        })
        .catch((err) => {
          if (done) return;
          done = true;
          deps.clearTimeout(timer);
          bubble.setBubbleError(target, retry, err);
        });
    }

    (kind === "scene" ? Promise.resolve(null) : Promise.resolve(settings.getBaseImage(characterId)).catch(() => null))
      .then((base) => {
        baseImg = base;
        timeoutMs = timeoutFor(kind, !!base);
      })
      .then(() => {
        arm();
        return settings.expandScene(scene, card, kind);
      })
      .then((p) => {
        o.scenePrompt = p;
        runSend();
      })
      .catch(() => {
        o.scenePrompt = scene;
        runSend();
      });
  }

  // One photo on demand, for the settings button.
  function requestManual(sceneText: unknown): void {
    const trimmed = sceneText ? String(sceneText).trim() : "";
    const scene = trimmed || "随手自拍,自然表情";
    const rows = deps.qAll("#chat .row.ai");
    const last = rows.length ? rows[rows.length - 1] : null;
    handleSignal({ scene: scene, afterRow: last, manual: true });
  }

  return { handleSignal: handleSignal, requestManual: requestManual, inRapidMultiContext: inRapidMultiContext };
}
