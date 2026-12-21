/**
 * The voice input button: mount rules, the dictation session and the transcript painting.
 *
 * Why it is born here and not in index.html: Web Speech is missing from many WebViews, so a static
 * node would be a dead control on those hosts. `setupVoiceInput` mounts it whenever the capability
 * probe (`SpeechRecognition` / `webkitSpeechRecognition`) answers, on desktop and mobile alike, and
 * returns null otherwise — no placeholder, no stub. Dictation only ever writes into the textarea;
 * it never presses send.
 *
 * Session state: `voiceBase` is the text the box held before the first word and is never rewritten
 * while listening; `voiceFinal` is the committed transcript; `voiceInterim` is the live tail the
 * browser may revise on every event. Rendering is always base + final + interim, so a revision
 * replaces the tail instead of duplicating the committed half.
 * @module services/ui/composer/voice
 */
import type { ComposerDeps, El, SpeechEvent, SpeechRec } from "./deps";
import type { PhoneApi } from "./phone";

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
  /** The send key: the mobile voice panel sends through the same click path the user uses. */
  send: El | null;
  /** The phone presentation: the mic reports panel open/close into it (state 3 / state 1). */
  phone: PhoneApi;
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
  const sendEl = ports.send;

  let voiceBtn: El | null = null;
  let voiceRec: SpeechRec | null = null;
  let voiceRunning = false;
  let voiceBase = "";
  let voiceFinal = "";
  let voiceInterim = "";
  let voiceLastPainted = "";
  let voiceSelfWrite = false;
  let voiceStopTimer: unknown = 0;
  // Mobile voice-panel mode (2026-12-11): the mic becomes a shape switch, the input card expands
  // into a panel with live transcript / hold-to-talk / cancel / send, and collapses afterwards.
  let voicePanel: El | null = null;
  let voiceLive: El | null = null;
  let voiceLiveText: El | null = null;
  let voicePreview: El | null = null;
  let voiceHold: El | null = null;
  let voiceHoldHint: El | null = null;
  let voiceSendBtn: El | null = null;
  let voicePanelOpen = false;
  let voiceMobile = false;
  let voiceModeBase = "";
  let voicePress = false;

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
    if (voiceLiveText) voiceLiveText.textContent = next;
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
    if (voicePreview && voicePanelOpen) voicePreview.value = inputEl ? inputEl.value || "" : "";
    voiceSyncButtons();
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
    voiceSyncButtons();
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
    // Phone: the mic is the shape switch (open/close the voice panel), not a dictation toggle.
    if (voiceMobile) {
      if (voicePanelOpen) {
        voiceAbort();
        voiceClosePanel(false);
      } else {
        voiceOpenPanel();
      }
      return;
    }
    if (voiceRunning) voiceStop();
    else voiceStart();
  }

  /* ── Mobile voice-panel mode ─────────────────────────────────────────────────────────────
     Desktop keeps the historical mic button (toggle dictation into the textarea). On a phone the
     mic is the leftmost control and opens a panel in place: live transcript, hold-to-talk, an
     editable preview after release, cancel and send. The panel feeds the SAME send key the user
     would press, so there is no second send path. */

  /** Dispatch the normal input event so the textarea height and send shape follow a panel write. */
  function voiceDispatchInput(): void {
    if (!inputEl) return;
    const ev = deps.makeEvent("input", { bubbles: true });
    if (!ev) return;
    voiceSelfWrite = true;
    try {
      inputEl.dispatchEvent(ev);
    } catch (e) {
      // The value is already in the box; only the height refresh is lost.
    } finally {
      voiceSelfWrite = false;
    }
  }

  function voiceSyncButtons(): void {
    const holdLabel = voiceRunning ? "松开结束" : "按住说话";
    if (voiceHold) {
      voiceHold.setAttribute("aria-label", holdLabel);
      voiceHold.setAttribute("aria-pressed", voiceRunning ? "true" : "false");
      if (voiceRunning) voiceHold.classList.add("pressing");
      else voiceHold.classList.remove("pressing");
    }
    if (voiceHoldHint) voiceHoldHint.textContent = holdLabel;
    if (voiceSendBtn) {
      if (voiceRunning) voiceSendBtn.setAttribute("disabled", "");
      else voiceSendBtn.removeAttribute("disabled");
    }
    if (voiceLive) voiceLive.hidden = !voicePanelOpen || (!voiceRunning && !(voiceLiveText && voiceLiveText.textContent));
    if (voicePreview) voicePreview.hidden = !voicePanelOpen || voiceRunning;
  }

  /** The panel counts as mounted only while it is still a child of the composer. A host re-render
   *  that detaches it must not leave the composer in voice mode with nothing to show: the class
   *  that hides the four text controls is derived from this answer. */
  function voicePanelAttached(): boolean {
    return !!(voicePanel && composerEl && voicePanel.parentNode === composerEl);
  }

  /** The one place that writes the panel's own visibility. The composer's presentation state
   *  (`collapsed` / `expanded` / `voice`) belongs to phone.ts; this module only reports into it. */
  function voiceSyncView(): void {
    const open = voicePanelOpen && voicePanelAttached();
    if (voicePanel) voicePanel.hidden = !open;
  }

  /** Create the panel once; it lives inside the input card and stays hidden off the phone mode. */
  function voiceEnsurePanel(): void {
    if (!doc || !composerEl) return;
    if (voicePanel) {
      if (voicePanel.parentNode === composerEl) return;
      // Detached by a host re-render: put the same node back so its listeners survive.
      try {
        composerEl.appendChild(voicePanel);
      } catch (e) { swallow("ui.composer.voice", e); }
      return;
    }
    const panel = doc.createElement("div");
    panel.className = "voice-panel";
    panel.hidden = true;

    const live = doc.createElement("div");
    live.className = "voice-live";
    live.hidden = true;
    const label = doc.createElement("span");
    label.className = "voice-live-label";
    label.textContent = "实时转写";
    const liveText = doc.createElement("div");
    liveText.className = "voice-live-text";
    live.appendChild(label);
    live.appendChild(liveText);

    const preview = doc.createElement("textarea");
    preview.className = "voice-preview";
    preview.hidden = true;
    preview.setAttribute("rows", "2");
    preview.setAttribute("aria-label", "语音转写预览");

    const micRow = doc.createElement("div");
    micRow.className = "voice-mic-row";
    const hold = doc.createElement("button");
    hold.type = "button";
    hold.className = "voice-hold";
    domSvc.setHtml(hold, domSvc.htmlTrusted(VOICE_ICON_HTML, "icon:repository-table"));
    hold.setAttribute("aria-label", "按住说话");
    hold.setAttribute("aria-pressed", "false");
    const holdHint = doc.createElement("span");
    holdHint.className = "voice-hold-hint";
    holdHint.textContent = "按住说话";
    micRow.appendChild(hold);
    micRow.appendChild(holdHint);

    const actions = doc.createElement("div");
    actions.className = "voice-actions";
    const cancel = doc.createElement("button");
    cancel.type = "button";
    cancel.className = "voice-cancel";
    cancel.textContent = "取消";
    const send = doc.createElement("button");
    send.type = "button";
    send.className = "voice-send";
    send.textContent = "发送";

    actions.appendChild(cancel);
    actions.appendChild(send);
    panel.appendChild(live);
    panel.appendChild(preview);
    panel.appendChild(micRow);
    panel.appendChild(actions);
    try {
      composerEl.appendChild(panel);
    } catch (e) {
      return;
    }

    hold.addEventListener("pointerdown", function (e: Event) {
      if (typeof e.preventDefault === "function") e.preventDefault();
      voicePress = true;
      // The editable preview is the source of truth between presses; seed the recognizer base
      // with it so a second hold appends to what the user already sees.
      if (voicePreview && inputEl && voicePreview.value !== inputEl.value) {
        inputEl.value = voicePreview.value;
        voiceLastPainted = inputEl.value;
      }
      voiceStart();
      voiceSyncButtons();
    });
    function release(): void {
      if (!voicePress) return;
      voicePress = false;
      voiceStop();
      voiceSyncButtons();
    }
    hold.addEventListener("pointerup", release);
    hold.addEventListener("pointercancel", release);
    hold.addEventListener("pointerleave", release);
    cancel.addEventListener("click", function () {
      voiceAbort();
      voiceClosePanel(false);
    });
    send.addEventListener("click", function () {
      const text = voicePreview ? voicePreview.value : inputEl ? inputEl.value : "";
      if (!text || !text.replace(/\s/g, "")) return;
      if (inputEl) {
        inputEl.value = text;
        voiceLastPainted = text;
      }
      voiceDispatchInput();
      voiceClosePanel(true);
      if (sendEl) {
        try {
          sendEl.click();
        } catch (e) { swallow("ui.composer.voice", e); }
      }
    });

    voicePanel = panel;
    voiceLive = live;
    voiceLiveText = liveText;
    voicePreview = preview;
    voiceHold = hold;
    voiceHoldHint = holdHint;
    voiceSendBtn = send;
    voiceSyncView();
  }

  function voiceOpenPanel(): void {
    if (!voiceMobile) return;
    voiceEnsurePanel();
    if (!voicePanel || !composerEl || !voicePanelAttached()) return;
    voiceModeBase = inputEl ? inputEl.value || "" : "";
    voicePanelOpen = true;
    if (voicePreview) {
      voicePreview.value = voiceModeBase;
      voicePreview.hidden = false;
    }
    if (voiceLiveText) voiceLiveText.textContent = voiceModeBase;
    voiceSyncView();
    voiceSyncButtons();
    ports.phone.setState("voice");
    // Collapsing the textarea is how the soft keyboard retracts before the panel appears.
    if (inputEl && typeof inputEl.blur === "function") inputEl.blur();
  }

  /** @param keepText - true after sending (the sent text stays in the box until the send path clears
   *  it); false on cancel, where the pre-panel text is restored. Idempotent: calling it while the
   *  panel is already closed only reasserts the text state, so a stale class can never survive. */
  function voiceClosePanel(keepText: boolean): void {
    const wasOpen = voicePanelOpen;
    if (voiceRunning) voiceAbort();
    voicePanelOpen = false;
    voicePress = false;
    if (voiceLive) voiceLive.hidden = true;
    if (voicePreview) voicePreview.hidden = true;
    if (!keepText && wasOpen && inputEl) {
      inputEl.value = voiceModeBase;
      voiceLastPainted = voiceModeBase;
      voiceDispatchInput();
    }
    voiceSyncView();
    ports.phone.setState("collapsed");
  }

  /**
   * Keep the phone flag in sync and hand the actual node order to phone.ts (it owns the three
   * presentation states and the order that goes with each). Runs once at mount and after a mic is
   * attached; resize is handled by {@link voiceSyncMode} so the two modules never order twice.
   */
  function voiceApplyLayout(): void {
    if (!voiceBtn || !composerEl) return;
    const mobile = deps.isPhone();
    voiceMobile = mobile;
    if (mobile) voiceEnsurePanel();
    ports.phone.applyLayout();
    if (mobile) {
      voiceSyncView();
    } else if (voicePanelOpen) {
      // Rotation/resize to the desktop layout: the panel belongs to the phone row only.
      voiceClosePanel(false);
    }
  }

  /**
   * Resize only updates this module's own breakpoint flag. phone.ts already listens to the same
   * event and owns the one order pass; calling applyLayout here as well used to double-order the
   * row (and, on a keyboard resize, move the focused textarea). This listener must never touch
   * `#msg` or the composer's child order.
   */
  function voiceSyncMode(): void {
    if (!voiceBtn || !composerEl) return;
    const mobile = deps.isPhone();
    if (mobile === voiceMobile) return;
    voiceMobile = mobile;
    if (mobile) voiceEnsurePanel();
    voiceSyncView();
    if (!mobile && voicePanelOpen) {
      voiceClosePanel(false);
    }
  }

  /**
   * The settings switch behind the microphone (`cfw_voice_input_enabled_v1`, default on). Turning
   * it off hides the button and ends any live session — dictation cannot keep running behind a
   * hidden control; turning it back on restores the same mounted button.
   */
  function voiceApplyEnabled(): void {
    if (!voiceBtn) return;
    let enabled = true;
    try {
      enabled = deps.voiceInputEnabled() !== false;
    } catch (e) {
      enabled = true;
    }
    voiceBtn.style.display = enabled ? "" : "none";
    voiceBtn.setAttribute("aria-hidden", enabled ? "false" : "true");
    if (enabled) return;
    if (voiceRunning) voiceAbort();
    if (voicePanelOpen) voiceClosePanel(false);
  }

  // Mounts the mic; phone.ts owns where it sits in each state. Called once by create(); a second
  // call returns the same node. Missing Web Speech returns null and leaves the composer untouched —
  // no dead button on hosts without the capability.
  function setupVoiceInput(): El | null {
    if (voiceBtn) return voiceBtn;
    if (!doc || !inputEl || !composerEl) return null;
    let existing: El | null = null;
    try {
      existing = doc.getElementById("voiceInputBtn");
    } catch (e) { swallow("ui.composer.voice", e); }
    if (existing) {
      voiceBtn = existing;
      ports.phone.attachVoice(existing);
      voiceApplyLayout();
      voiceApplyEnabled();
      return existing;
    }
    const Ctor = deps.speechCtor();
    if (!Ctor) return null;
    const btn = doc.createElement("button");
    btn.id = "voiceInputBtn";
    btn.type = "button";
    btn.className = "chip-btn voice-btn";
    btn.title = "语音输入";
    btn.setAttribute("aria-label", "语音输入");
    btn.setAttribute("aria-pressed", "false");
    domSvc.setHtml(btn, domSvc.htmlTrusted(VOICE_ICON_HTML, "icon:repository-table"));
    btn.addEventListener("click", voiceToggle);
    const before = sendEl && sendEl.parentNode === composerEl ? sendEl : null;
    try {
      composerEl.insertBefore(btn, before);
    } catch (e) {
      return null;
    }
    inputEl.addEventListener("input", voiceOnManualInput);
    voiceBtn = btn;
    ports.phone.attachVoice(btn);
    voiceApplyLayout();
    voiceApplyEnabled();
    return btn;
  }

  // One resize listener for this module (flag only); phone.ts owns the order pass.
  deps.onWindowResize(voiceSyncMode);
  // Live side of the settings switch: both cards write the same key and broadcast after writing.
  try {
    deps.onExternalSettings(voiceApplyEnabled);
  } catch (e) { swallow("ui.composer.voice", e); }

  return { setupVoiceInput: setupVoiceInput };
}
