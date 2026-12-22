/**
 * The per-bubble speak button and the auto-read observer for the speech engines.
 *
 * Two engines can read a reply aloud: the desktop shell's local GPT-SoVITS service (`state.inApp`)
 * and the per-device cloud speech facade (`deps.cloud()`). The desktop shell keeps its original
 * behaviour — every scanned AI row gets the button. Outside the shell (web / mobile browser) the
 * button belongs to cloud speech: it is injected only while `cloud.cfg().enabled` is on, removed
 * when the setting is switched off, and restored when it is switched back on through the
 * `cfw:external-settings` broadcast (see `onExternalSettings` in `./deps`). The observer itself is
 * mounted by `initTts().start` only when the host has at least one of the two engines.
 *
 * Two DOM conventions carry history and must not be "cleaned up":
 *  - once a bubble finishes streaming, the voice tags are cut from the DISPLAYED text and the
 *    original is stored in `bubble.dataset.ttsRaw`, which speaking reads. That way a future TTS API
 *    can still see the tags the model produced while `cleanForSpeech` does the stripping;
 *  - auto-read marks every bubble it has seen with `dataset.omniTtsAuto`, and boot marks the
 *    existing history as already read — otherwise the whole backlog would be read aloud at startup.
 *
 * @module services/media/tts/ui
 */
import type { TtsDeps } from "./deps";
import type { TtsPlayer } from "./play";
import type { TtsSynth } from "./synth";
import type { TtsState } from "./state";
import type { TtsTextApi } from "../tts-text";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** What the host's `start()` needs from this module. */
export interface TtsUi {
  /** Begin watching the chat column; the caller only starts it when an engine can speak. */
  start(): void;
}

/**
 * Build the DOM half.
 *
 * @param deps - The cloud facade (auto-read consults it before the local gate).
 * @param state - The session state: the auto-read debounce timer.
 * @param player - Playback and the stop/autoSpeak entry points.
 * @param synth - Synthesis config (autoplay / enabled) and the native config pull.
 * @param textApi - The text rules: tag detection, tag stripping, splitting.
 */
export function createTtsUi(
  deps: TtsDeps,
  state: TtsState,
  player: TtsPlayer,
  synth: TtsSynth,
  textApi: TtsTextApi,
): TtsUi {
  // The readable text of one AI message, for speaking. The display layer already cut the tags, with
  // the original kept in dataset.ttsRaw, and speaking prefers that original: that way a future TTS
  // API can still see the tags the model produced, while cleanForSpeech does the stripping.
  function rowText(row: HTMLElement | null): string {
    if (!row) return "";
    const b = row.querySelector<HTMLElement>(".bubble");
    if (!b) return "";
    const raw = b.dataset ? b.dataset.ttsRaw : "";
    let t = raw != null && raw !== "" ? raw : b.textContent || "";
    // Choice-signal cleaning: strip [选项]...[/选项] / [opt]...[/opt] before speaking, so the
    // clickable options are not read aloud. Only the spoken text is cleaned, never the DOM — hiding
    // them and rendering them as chips is choices.js's job, which reads bubble.textContent directly.
    t = t.replace(/\[选项\][\s\S]*?\[\/选项\]/g, "").replace(/\[opt\][\s\S]*?\[\/opt\]/gi, "");
    return t.trim();
  }

  // Inject the speak button into an AI bubble.
  const SPK_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5h3.2L11.5 18V6L7.2 9.5z"/><path d="M15 8.6a4 4 0 0 1 0 6.8"/><path d="M17.3 6a7 7 0 0 1 0 12"/></svg>';

  function cloudEnabled(): boolean {
    try {
      const cloud = deps.cloud();
      return !!(cloud && cloud.cfg().enabled);
    } catch (e) {
      return false;
    }
  }

  // Desktop has the local engine; everywhere else the button exists only while cloud speech is on.
  function canSpeak(): boolean {
    return state.inApp || cloudEnabled();
  }

  function injectBtn(row: HTMLElement | null): void {
    if (!row || !canSpeak() || row.classList.contains("user") || row.classList.contains("pacing-typing")) return;
    if (row.querySelector(".omni-tts-btn")) return;
    const content = row.querySelector<HTMLElement>(".content");
    if (!content) return;
    const btn = document.createElement("button");
    btn.className = "omni-tts-btn";
    btn.type = "button";
    btn.title = "朗读这条消息";
    btn.setAttribute("aria-label", "朗读");
    domSvc.setHtml(btn, domSvc.htmlTrusted(SPK_SVG, "icon:repository-table"));
    btn.style.cssText =
      "display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin-top:4px;padding:0;border:none;border-radius:6px;background:transparent;color:inherit;opacity:.5;cursor:pointer;transition:opacity .15s,background .15s;";
    btn.addEventListener("mouseover", function () {
      btn.style.opacity = "1";
      btn.style.background = "rgba(127,127,127,.14)";
    });
    btn.addEventListener("mouseout", function () {
      btn.style.opacity = ".5";
      btn.style.background = "transparent";
    });
    btn.addEventListener("click", function () {
      hideVoiceTags(row);
      const t = rowText(row);
      if (t) {
        player.stop();
        player.autoSpeak(t);
      }
    });
    const stats = content.querySelector(".stats");
    if (stats) content.insertBefore(btn, stats);
    else content.appendChild(btn);
  }

  function removeBtn(row: HTMLElement | null): void {
    if (!row) return;
    const btn = row.querySelector<HTMLElement>(".omni-tts-btn");
    if (btn) btn.remove();
  }

  function scanAll(): void {
    const rows = document.querySelectorAll<HTMLElement>("#chat .row.ai");
    if (!canSpeak()) {
      // Cloud speech switched off outside the shell: drop every injected button. Re-enabling is the
      // same scan run again from the external-settings listener.
      for (let i = 0; i < rows.length; i++) removeBtn(rows[i]);
      return;
    }
    for (let i = 0; i < rows.length; i++) {
      injectBtn(rows[i]);
      hideVoiceTags(rows[i]);
    }
  }

  // Whether an AI bubble can be read yet: streaming has finished and no typing animation is running.
  function isReadable(row: HTMLElement | null): boolean {
    if (!row || row.classList.contains("pacing-typing")) return false;
    if (row.dataset && row.dataset.streaming === "1") return false;
    const b = row.querySelector<HTMLElement>(".bubble");
    if (b && b.classList.contains("wechat-typing")) return false;
    return true;
  }

  function markSeen(row: HTMLElement | null): void {
    if (row && row.dataset) row.dataset.omniTtsAuto = "1";
  }

  // Tags hidden from view but still speakable: once a bubble finishes streaming, the tags are cut
  // from the DISPLAYED text and the original is stored in bubble.dataset.ttsRaw, which speaking
  // reads. Since 2026-10-06 this no longer depends on an emotion library existing — the protocol
  // stands on its own.
  function hideVoiceTags(row: HTMLElement | null): void {
    try {
      if (!row) return;
      if (!isReadable(row)) return;
      const b = row.querySelector<HTMLElement>(".bubble");
      if (!b || !b.dataset || b.dataset.ttsTagHidden === "1") return;
      if (b.children && b.children.length) return; // innerHTML 渲染的 agent/历史气泡不动,免破坏排版
      const raw = b.textContent || "";
      if (!textApi.hasVoiceTag(raw)) {
        b.dataset.ttsTagHidden = "1";
        return;
      }
      const shown = textApi.stripVoiceTags(raw);
      b.dataset.ttsRaw = raw; // 朗读取原文
      b.dataset.ttsTagHidden = "1";
      if (shown && shown !== raw) b.textContent = shown; // 显示去标签
    } catch (e) {
      /* a bubble mid-render is not an error */
    }
  }

  // Auto-read: speak every AI bubble that has finished forming and has not been read yet, in DOM
  // order. WeChat-style consecutive messages split one reply into several bubbles (.row.ai), and the
  // old logic only read the last one, skipping everything before it. Now it walks DOM order from the
  // first bubble and stops at one that is still typing, so order is preserved and nothing is
  // skipped. speak() queues internally, so clips never overlap.
  function maybeAutoplay(): void {
    let cloudOn = false;
    try {
      const cloud = deps.cloud();
      cloudOn = !!(cloud && cloud.cfg().enabled);
    } catch (e) {
      cloudOn = false;
    }
    if (!synth.cfg().autoplay && !cloudOn) return;
    if (state.autoTimer) clearTimeout(state.autoTimer);
    state.autoTimer = setTimeout(function () {
      const rows = document.querySelectorAll<HTMLElement>("#chat .row.ai");
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (row.dataset && row.dataset.omniTtsAuto === "1") continue;
        if (!isReadable(row)) break;
        markSeen(row);
        hideVoiceTags(row);
        const t = rowText(row);
        if (t) player.autoSpeak(t);
      }
    }, 500);
  }

  async function boot(): Promise<void> {
    const chat = document.getElementById("chat");
    if (!chat) {
      setTimeout(boot, 500);
      return;
    }
    // Pull the native speech config once at startup (port / running state); on failure fall back to
    // the local cache without blocking UI injection.
    await synth.refreshNativeCfg();
    // Mark existing AI bubbles as already read at startup, so auto-read does not read the entire
    // history — only replies that arrive after boot.
    const existing = chat.querySelectorAll<HTMLElement>(".row.ai");
    for (let i = 0; i < existing.length; i++) markSeen(existing[i]);
    scanAll();
    // Settings cards broadcast after writing a switch; cloud speech on the web is only visible
    // through this event, so rescan synchronously instead of waiting for the next DOM mutation.
    try {
      deps.onExternalSettings(function () {
        scanAll();
      });
    } catch (e) {
      /* a host without the broadcast still rescans on the next DOM mutation */
    }
    try {
      const mo = new MutationObserver(function () {
        scanAll();
        maybeAutoplay();
      });
      mo.observe(chat, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-streaming"] });
    } catch (e) {
      /* no MutationObserver: the speak buttons still work, auto-read stays off */
    }
    // The TTS settings card is mounted by settings.js.
  }

  function start(): void {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();
  }

  return { start: start };
}
