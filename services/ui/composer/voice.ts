/**
 * The desktop voice button: mount rules, the dictation session and the transcript painting.
 *
 * Why it is born here and not in index.html: Web Speech exists in a minority of desktop browsers and
 * is absent from every mobile WebView, so a static node would be a dead control almost everywhere.
 * `setupVoiceInput` mounts it only when the API and the 1024px desktop breakpoint both hold, and
 * returns null otherwise — no placeholder, no stub. Dictation only ever writes into the textarea; it
 * never presses send.
 *
 * Session state: `voiceBase` is the text the box held before the first word and is never rewritten
 * while listening; `voiceFinal` is the committed transcript; `voiceInterim` is the live tail the
 * browser may revise on every event. Rendering is always base + final + interim, so a revision
 * replaces the tail instead of duplicating the committed half.
 * @module services/ui/composer/voice
 */
import type { ComposerDeps, El, SpeechEvent, SpeechRec } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


// Same 18px linear set as the attach button; styles-controls.css scales it down to 16px inside
// the 34px box so the microphone reads at the same weight as the paperclip and sparkle.
const VOICE_ICON_HTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" '
  + 'stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<rect x="9" y="3" width="6" height="11" rx="3"/>'
  + '<path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/>'
  + '<path d="M12 18v3M8.5 21h7"/></svg>';

/** The host ports the voice button needs. */
export interface VoicePorts {
  input: El | null;
  composer: El | null;
}

/** The voice surface the shell returns to its caller. */
export interface VoiceApi {
  setupVoiceInput(): El | null;
}

/** The `key` of an Escape press without naming KeyboardEvent (the harnesses pass plain objects). */
function keyOf(event: Event): string {
  if ("key" in event && typeof event.key === "string") return event.key;
  return "";
}

/**
 * @param deps - the resolved dependency object.
 * @param ports - the textarea and the composer element the microphone mounts into.
 * @returns The voice surface.
 */
export function mountVoice(deps: ComposerDeps, ports: VoicePorts): VoiceApi {
  const doc = deps.doc;
  const inputEl = ports.input;
  const composerEl = ports.composer;

  let voiceBtn: El | null = null;
  let voiceRec: SpeechRec | null = null;
  let voiceRunning = false;
  let voiceBase = "";
  let voiceFinal = "";
  let voiceInterim = "";
  let voiceLastPainted = "";
  let voiceSelfWrite = false;
  let voiceStopTimer: unknown = 0;

  // UI language, not navigator.language: the box, the labels and the dictation language must
  // agree, and the settings switch is the only source that knows which UI the user picked.
  function voiceLanguage(): string {
    return deps.langIsEnglish() ? "en-US" : "zh-CN";
  }

  // A space between two non-empty fragments unless one side already supplies whitespace. The
  // recognizer's own transcripts have no stable leading/trailing spacing across engines.
  function voiceJoin(left: string, right: string): string {
    const a = left || "";
    const b = right || "";
    if (!a) return b;
    if (!b) return a;
    return /\s$/.test(a) || /^\s/.test(b) ? a + b : a + " " + b;
  }

  // Every write goes through the normal `input` event so the existing rAF auto-height and the
  // send-button shape run unchanged — the voice path owns no layout logic of its own.
  function voicePaint(force: boolean): void {
    const next = voiceJoin(voiceBase, voiceJoin(voiceFinal, voiceInterim));
    const changed = inputEl.value !== next;
    if (changed) {
      inputEl.value = next;
      try {
        inputEl.setSelectionRange(next.length, next.length);
      } catch (e) { swallow("ui.composer.voice", e); }
    }
    voiceLastPainted = next;
    if (!changed && !force) return;
    voiceSelfWrite = true;
    const ev = deps.makeEvent("input", { bubbles: true });
    try {
      // A host without Event (or a partial shim) still gets the text; only the height refresh
      // is lost, and the next real input event repairs it.
      if (ev) inputEl.dispatchEvent(ev);
    } catch (e) {
      // swallow on purpose: the text is already in the box
    } finally {
      voiceSelfWrite = false;
    }
  }

  // Idempotent on purpose: onend, onerror and a click-stop can race, and the first caller owns
  // the cleanup. Handlers are dropped before any repaint so a late event cannot re-enter.
  function voiceTeardown(repaint: boolean): void {
    if (!voiceRunning && !voiceRec) return;
    const rec = voiceRec;
    voiceRec = null;
    voiceRunning = false;
    if (voiceStopTimer) {
      try {
        deps.clearTimeout(voiceStopTimer);
      } catch (e) { swallow("ui.composer.voice", e); }
      voiceStopTimer = 0;
    }
    if (rec) {
      try {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
      } catch (e) { swallow("ui.composer.voice", e); }
    }
    try {
      doc.removeEventListener("keydown", voiceOnKeydown, true);
    } catch (e) { swallow("ui.composer.voice", e); }
    if (voiceBtn) {
      voiceBtn.classList.remove("listening");
      voiceBtn.setAttribute("aria-pressed", "false");
    }
    voiceInterim = "";
    // If the box changed underneath us (send clears it without an input event), the session no
    // longer owns the text: leave the new value alone instead of restoring the old ghost.
    if (repaint && inputEl.value === voiceLastPainted) voicePaint(true);
  }

  // User took over the box mid-dictation: abort without repainting, so neither the typed text
  // nor the live preview is overwritten.
  function voiceAbort(): void {
    const rec = voiceRec;
    voiceTeardown(false);
    if (rec) {
      try {
        rec.abort();
      } catch (e) { swallow("ui.composer.voice", e); }
    }
  }

  function voiceOnManualInput(): void {
    if (voiceSelfWrite || !voiceRunning) return;
    voiceAbort();
  }

  function voiceOnResult(event: SpeechEvent): void {
    if (!voiceRunning || !event || !event.results) return;
    // The box is ours only while it still holds the last text we painted. A send clears it
    // without an input event, so this guard is what stops a late transcript from resurrecting
    // the message that was just sent.
    if (inputEl.value !== voiceLastPainted) {
      voiceAbort();
      return;
    }
    const results = event.results;
    const from = typeof event.resultIndex === "number" && event.resultIndex > 0 ? event.resultIndex : 0;
    const finals: string[] = [];
    const tails: string[] = [];
    for (let i = from; i < results.length; i++) {
      const result = results[i];
      if (!result) continue;
      const alt = result[0];
      const text = alt && typeof alt.transcript === "string" ? alt.transcript : "";
      if (!text) continue;
      (result.isFinal ? finals : tails).push(text);
    }
    if (finals.length) {
      finals.forEach(function (part) {
        voiceFinal = voiceJoin(voiceFinal, part.replace(/^\s+|\s+$/g, ""));
      });
    }
    voiceInterim = tails.join("").replace(/^\s+|\s+$/g, "");
    voicePaint(false);
  }

  function voiceOnError(): void {
    // Permission denied, cloud recognizer offline, no microphone, no speech: all of them end
    // the session. Swallow the payload — the contract is "restore the button, never throw" —
    // and let teardown repaint base + committed so no interim ghost survives.
    voiceTeardown(true);
  }

  function voiceOnEnd(): void {
    voiceTeardown(true);
  }

  function voiceOnKeydown(event: Event): void {
    if (keyOf(event) === "Escape" && voiceRunning) {
      if (typeof event.preventDefault === "function") event.preventDefault();
      voiceStop();
    }
  }

  function voiceStart(): void {
    if (voiceRunning) return;
    const Ctor = deps.speechCtor();
    if (!Ctor || !inputEl || !voiceBtn) return;
    let rec: SpeechRec | null = null;
    try {
      rec = new Ctor();
    } catch (e) {
      return;
    }
    voiceBase = inputEl.value || "";
    voiceFinal = "";
    voiceInterim = "";
    voiceLastPainted = voiceBase;
    voiceRec = rec;
    voiceRunning = true;
    try {
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = voiceLanguage();
      rec.onresult = voiceOnResult;
      rec.onerror = voiceOnError;
      rec.onend = voiceOnEnd;
      rec.start();
    } catch (e) {
      // start() throws synchronously when the recognizer is already active or permission was
      // refused before the prompt; the click must not leave a stuck listening state.
      voiceTeardown(false);
      return;
    }
    // A synchronous onerror/onend from start() has already torn the session down.
    if (!voiceRunning) return;
    voiceBtn.classList.add("listening");
    voiceBtn.setAttribute("aria-pressed", "true");
    try {
      doc.addEventListener("keydown", voiceOnKeydown, true);
    } catch (e) { swallow("ui.composer.voice", e); }
  }

  function voiceStop(): void {
    if (!voiceRunning) return;
    const rec = voiceRec;
    if (!rec) {
      voiceTeardown(true);
      return;
    }
    try {
      rec.stop();
    } catch (e) {
      voiceTeardown(true);
      return;
    }
    // Browsers normally fire onend within a frame. The timer only covers a recognizer that
    // swallows stop() (or a WebView that loses the event), so the button cannot stay lit with
    // no way back.
    if (!voiceStopTimer && deps.hasTimers()) {
      voiceStopTimer = deps.setTimeout(function () {
        voiceStopTimer = 0;
        const stuck = voiceRec;
        voiceTeardown(true);
        // A recognizer that swallowed stop() may still hold the microphone; abort is the only
        // way to release it without waiting for another event. Handlers are already detached,
        // so the abort's onend cannot repaint or re-enter.
        if (stuck) {
          try {
            stuck.abort();
          } catch (e) { swallow("ui.composer.voice", e); }
        }
      }, 1600);
    }
  }

  function voiceToggle(): void {
    if (voiceRunning) voiceStop();
    else voiceStart();
  }

  // Mounts the mic between the "思考" chip and the textarea. Called once by create(); a second
  // call returns the same node. Missing Web Speech or a sub-1024px layout returns null and
  // leaves the composer untouched — no dead button on phones or unsupported desktops.
  function setupVoiceInput(): El | null {
    if (voiceBtn) return voiceBtn;
    if (!doc || !inputEl || !composerEl) return null;
    let existing: El | null = null;
    try {
      existing = doc.getElementById("voiceInputBtn");
    } catch (e) { swallow("ui.composer.voice", e); }
    if (existing) {
      voiceBtn = existing;
      return existing;
    }
    const Ctor = deps.speechCtor();
    if (!Ctor) return null;
    const desktop = deps.matchesDesktop();
    if (!desktop) return null;
    const btn = doc.createElement("button");
    btn.id = "voiceInputBtn";
    btn.type = "button";
    btn.className = "chip-btn voice-btn";
    btn.title = "语音输入";
    btn.setAttribute("aria-label", "语音输入");
    btn.setAttribute("aria-pressed", "false");
    domSvc.setHtml(btn, domSvc.htmlTrusted(VOICE_ICON_HTML, "icon:repository-table"));
    btn.addEventListener("click", voiceToggle);
    let think: El | null = null;
    try {
      think = doc.getElementById("thinkToggle");
    } catch (e) { swallow("ui.composer.voice", e); }
    const before =
      think && think.parentNode === composerEl && think.nextSibling
        ? think.nextSibling
        : inputEl.parentNode === composerEl
          ? inputEl
          : null;
    try {
      composerEl.insertBefore(btn, before);
    } catch (e) {
      return null;
    }
    inputEl.addEventListener("input", voiceOnManualInput);
    voiceBtn = btn;
    return btn;
  }

  return { setupVoiceInput: setupVoiceInput };
}
