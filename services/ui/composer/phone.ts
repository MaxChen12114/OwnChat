/**
 * The phone composer's three presentation states, and the DOM order that goes with them.
 *
 * WorkBuddy is the shape the owner asked for (2026-12-11):
 *   collapsed — one compact rounded bar: [voice] [placeholder] [attach]. The textarea, the think
 *               dropdown and the send key are not rendered (display:none), so the id "collapsed"
 *               on `#composer[data-composer-state]` is the one fact the CSS reads.
 *   expanded  — the full card: [voice] [think] [textarea] [attach] [send]. The think control sits
 *               next to the mic (the Auto position in the reference), the attach button next to
 *               send. Tapping anywhere on the collapsed bar — padding and the gaps between
 *               controls included, not just the placeholder button — enters this state.
 *   voice     — the dictation panel owns the row: hold / cancel / send. The text controls and the
 *               think dropdown are hidden; the mic stays as the panel switch.
 *
 * Transitions that come back to collapsed: an accepted send (the app path calls
 * {@link PhoneApi.noteSendCommitted} once it has cleared the box), a real blur that leaves the
 * composer (focusout, after a short grace period), Escape while the card is expanded, and closing
 * the voice panel (cancel or send). A failed/rejected send never calls the port, so the draft and
 * the expanded card stay put. Typing a draft and then tapping the page keeps the text: collapsing
 * only hides the textarea, it never clears its value.
 *
 * The module owns only presentation: it never reads storage, never sends and never talks to the
 * recognizer. `voice.ts` calls {@link PhoneApi.setState} when its panel opens/closes, and hands the
 * mic node in through {@link PhoneApi.attachVoice} once the capability probe has mounted it.
 * @module services/ui/composer/phone
 */
import type { ComposerDeps, El } from "./deps";

/** The three states the phone composer can be in. */
export type PhoneComposerState = "collapsed" | "expanded" | "voice";

/** The nodes the phone layout moves. The mic is attached later (it may not exist). */
export interface PhonePorts {
  input: El | null;
  composer: El | null;
  attach: El | null;
  /** The hidden file input that travels with the attach button. */
  file: El | null;
  think: El | null;
  send: El | null;
  /** The voice panel once voice.ts created it; the layout keeps it last in both orders. */
  panelNode(): El | null;
}

/** The shell surface the composer factory (and voice.ts) calls. */
export interface PhoneApi {
  /** Hand in the mic node once voice.ts has mounted it; re-applies the layout. */
  attachVoice(btn: El | null): void;
  /** Re-check the breakpoint, order the controls and (on entry) pick the initial state. */
  applyLayout(): void;
  /** Switch state; ignored when the phone layout is not active. */
  setState(state: PhoneComposerState, focusInput?: boolean): void;
  /** Report that the app send path accepted the turn and cleared the box; collapses the empty card. */
  noteSendCommitted(): void;
  /** The current state, or "" when the desktop layout owns the composer. */
  state(): PhoneComposerState | "";
  /** Whether the phone layout currently owns the composer. */
  isActive(): boolean;
  /** The placeholder node once it has been created (tests and a11y checks read it). */
  placeholder(): El | null;
}

/** The `keydown` subset the Escape check reads; a type predicate keeps the code cast-free. */
interface KeyEventLike {
  key: string;
  shiftKey: boolean;
  isComposing?: boolean;
}

function isKeyEvent(event: Event): event is Event & KeyEventLike {
  return "key" in event;
}

/** The `focusout` subset: relatedTarget is absent in some WebViews, hence optional. */
interface FocusEventLike {
  relatedTarget?: unknown;
}

function isFocusEvent(event: Event): event is Event & FocusEventLike {
  return "relatedTarget" in event;
}

/** The collapsed bar's only copy. The dictionary covers the key; late nodes are translated too. */
export const PHONE_PLACEHOLDER_TEXT = "发消息或按住说话…";

/** iOS may deliver focusout after the file-picker click; keep the card through this window. */
const ATTACH_GUARD_MS = 1500;

/**
 * @param deps - the composer platform object.
 * @param ports - the fixed nodes and the (later) mic.
 * @returns The phone-layout surface.
 */
export function mountPhone(deps: ComposerDeps, ports: PhonePorts): PhoneApi {
  const input = ports.input;
  const composer = ports.composer;
  const attach = ports.attach;
  const file = ports.file;
  const think = ports.think;
  const send = ports.send;
  const panelNode = ports.panelNode;

  let voiceBtn: El | null = null;
  let placeholderEl: El | null = null;
  let current: PhoneComposerState | "" = "";
  let active = false;
  /** The layout the DOM was last ordered for; "" before the first pass. */
  let layoutMode: "phone" | "desktop" | "" = "";
  /** True between compositionstart/compositionend; no state write may blur the box meanwhile. */
  let composing = false;
  /** A focusout arrived during composition; collapse once the IME lets go. */
  let blurPending = false;
  /** A tap outside the card is an explicit exit even where a WebView keeps focus in the box. */
  let forceCollapse = false;
  /** The grace timer that separates a real focus exit from an in-composer button hand-off. */
  let collapseTimer: unknown = 0;
  /** Focus state mirrored from the textarea (no dependency on document.activeElement). */
  let inputFocused = false;
  /** A late focusout before this timestamp belongs to the file picker, not to a real exit. */
  let attachGuardUntil = 0;

  /** Pause the theme's continuous motion while the phone composer is actually in use. Desktop
   *  keeps the full tier: this module must not slow the theme for a desktop textarea focus. */
  function syncThemeLive(): void {
    const on = active && (inputFocused || current === "voice");
    try {
      const root = deps.doc && deps.doc.documentElement;
      if (root && root.classList) root.classList.toggle("composer-live", on);
    } catch (e) { swallow("ui.composer.phone", e); }
  }

  function cancelCollapse(): void {
    blurPending = false;
    forceCollapse = false;
    if (!collapseTimer) return;
    const handle = collapseTimer;
    collapseTimer = 0;
    try { deps.clearTimeout(handle); } catch (e) { swallow("ui.composer.phone", e); }
  }

  function focusStillInside(): boolean {
    try {
      const focus = deps.doc && deps.doc.activeElement;
      return !!(focus && within(focus, composer));
    } catch (e) {
      return false;
    }
  }

  function collapseNow(): void {
    if (!active || current !== "expanded") return;
    if (composing) { blurPending = true; return; }
    // relatedTarget can be null on a tap into page blank space; activeElement is the tiebreaker,
    // except after an explicit tap outside (some WebViews do not move focus there).
    if (!forceCollapse && focusStillInside()) return;
    setState("collapsed");
  }

  /** @param force - a tap outside the card; ignore a WebView that kept focus in the textarea. */
  function scheduleCollapse(force?: boolean): void {
    if (!active || current !== "expanded") return;
    if (!force && attachGuardUntil && Date.now() < attachGuardUntil) return;
    if (force) forceCollapse = true;
    if (composing) { blurPending = true; return; }
    if (collapseTimer) {
      const handle = collapseTimer;
      collapseTimer = 0;
      try { deps.clearTimeout(handle); } catch (e) { swallow("ui.composer.phone", e); }
    }
    try {
      collapseTimer = deps.setTimeout(function () {
        collapseTimer = 0;
        collapseNow();
      }, 140);
    } catch (e) {
      collapseTimer = 0;
      collapseNow();
    }
  }

  function isActive(): boolean {
    try {
      return deps.isPhone();
    } catch (e) {
      return false;
    }
  }

  function ensurePlaceholder(): El | null {
    if (placeholderEl) return placeholderEl;
    if (!deps.doc) return null;
    // The static node in index.html is translated by the first i18n pass; the dynamic fallback
    // exists for the vm harnesses and for any host that ships the composer without that markup.
    const existing = (() => {
      try {
        return typeof deps.doc.getElementById === "function" ? deps.doc.getElementById("composerPlaceholder") : null;
      } catch (e) {
        return null;
      }
    })();
    const el: El = existing || deps.doc.createElement("button");
    el.setAttribute("type", "button");
    el.className = "composer-placeholder";
    if (!el.textContent) el.textContent = PHONE_PLACEHOLDER_TEXT;
    el.setAttribute("aria-label", el.textContent || PHONE_PLACEHOLDER_TEXT);
    // A real <button> takes focus on the pointerdown default; that focus transfer lands after
    // setState() focused #msg and closes the soft keyboard on Android/iOS. Cancel the pointer
    // default so the button never takes focus. Do NOT preventDefault the click: that cancels the
    // user activation Android WebView needs for input.focus() to raise the keyboard.
    el.addEventListener("pointerdown", function (event: Event) {
      if (typeof event.preventDefault === "function") event.preventDefault();
    });
    el.addEventListener("click", function () {
      setState("expanded", true);
    });
    placeholderEl = el;
    return el;
  }

  /**
   * Insert `node` immediately before `ref` when both live in the composer; no-op otherwise.
   * The already-in-place check is what makes repeated layout passes move zero nodes: removing and
   * re-inserting a focused textarea is enough for the browser to blur it and drop the IME.
   */
  function place(node: El | null, ref: El | null): void {
    if (!node || !composer || node.parentNode !== composer) return;
    const target = ref && ref.parentNode === composer ? ref : null;
    if (target) {
      if (node.nextSibling === target || node.nextElementSibling === target) return;
    } else {
      const last = composer.lastElementChild || composer.lastChild;
      if (node === last) return;
    }
    try {
      composer.insertBefore(node, target);
    } catch (e) { swallow("ui.composer.phone", e); }
  }

  /** True when `node` is `root` or one of its descendants; walks parentNode so svg/path targets work. */
  function within(node: unknown, root: El | null): boolean {
    let cur: unknown = node;
    while (cur) {
      if (cur === root) return true;
      cur = (cur as { parentNode?: unknown }).parentNode || null;
    }
    return false;
  }

  /** The phone order: voice, think, placeholder, textarea, attach, file, send (panel appended later). */
  function orderPhone(): void {
    if (!composer) return;
    if (voiceBtn && voiceBtn.parentNode !== composer) {
      try { composer.appendChild(voiceBtn); } catch (e) { swallow("ui.composer.phone", e); }
    }
    const ph = ensurePlaceholder();
    if (ph && ph.parentNode !== composer) {
      try { composer.appendChild(ph); } catch (e) { swallow("ui.composer.phone", e); }
    }
    // Re-insert in reverse: each node goes in front of the one that must follow it.
    place(send, null);
    place(file, send);
    place(attach, file);
    place(input, attach);
    place(ph, input);
    place(think, ph);
    place(voiceBtn, think);
    place(panelNode(), null);
  }

  /** The desktop order the old markup shipped: attach, file, think, textarea, mic, send. */
  function orderDesktop(): void {
    if (!composer) return;
    place(send, null);
    place(voiceBtn, send);
    place(input, voiceBtn);
    place(think, input);
    place(file, think);
    place(attach, file);
    place(panelNode(), null);
  }

  function writeState(state: PhoneComposerState | ""): void {
    if (!composer) return;
    if (!state) {
      if (typeof composer.removeAttribute === "function") composer.removeAttribute("data-composer-state");
      return;
    }
    if (typeof composer.setAttribute === "function") composer.setAttribute("data-composer-state", state);
  }

  function setState(state: PhoneComposerState, focusInput?: boolean): void {
    if (!active) return;
    current = state;
    writeState(state);
    if (state === "expanded" && focusInput && input && typeof input.focus === "function") {
      try { input.focus(); } catch (e) { swallow("ui.composer.phone", e); }
    } else if (state === "collapsed" && input && typeof input.blur === "function" && !composing) {
      // State 1 is the keyboard-closed bar: leaving focus in the hidden textarea would keep it up.
      // Never blur mid-composition: the IME owns the focus until compositionend.
      try { input.blur(); } catch (e) { swallow("ui.composer.phone", e); }
    }
    syncThemeLive();
  }

  /** The app cleared the box after accepting the turn; collapse only an empty expanded card. */
  function noteSendCommitted(): void {
    if (!active || current !== "expanded") return;
    if (input && String(input.value || "").trim()) return;
    cancelCollapse();
    setState("collapsed");
  }

  function applyLayout(): void {
    if (!composer) return;
    const phone = isActive();
    if (phone) {
      // Ordering is a layout-change operation, not a resize operation. Re-running it on every
      // keyboard resize is what moved the focused textarea and closed the IME.
      if (layoutMode !== "phone") orderPhone();
      layoutMode = "phone";
      active = true;
      if (current === "") {
        const hasText = !!(input && String(input.value || "").trim());
        setState(hasText ? "expanded" : "collapsed");
      } else {
        writeState(current);
      }
    } else {
      if (layoutMode !== "desktop") orderDesktop();
      layoutMode = "desktop";
      active = false;
      current = "";
      writeState("");
    }
    syncThemeLive();
  }

  // Focus always means "the user wants to type": go to the expanded card.
  if (input) {
    input.addEventListener("focus", function () {
      inputFocused = true;
      cancelCollapse();
      syncThemeLive();
      if (active && current !== "expanded") setState("expanded");
    });
    input.addEventListener("blur", function () {
      inputFocused = false;
      syncThemeLive();
    });
    // The IME owns focus between these two events. Any collapse request that arrives meanwhile is
    // deferred instead of blurring the box mid-composition.
    input.addEventListener("compositionstart", function () {
      composing = true;
    });
    input.addEventListener("compositionend", function () {
      composing = false;
      syncThemeLive();
      if (blurPending) scheduleCollapse();
    });
  }
  if (attach) {
    // A chosen file has to be visible and sendable, so the card expands before the picker opens.
    attach.addEventListener("click", function () {
      // The picker takes the page's focus on iOS; its late focusout must not close the card while
      // the user is choosing a file.
      attachGuardUntil = Date.now() + ATTACH_GUARD_MS;
      if (active && current === "collapsed") setState("expanded", false);
    });
  }
  if (composer) {
    // A real focus exit (tap into blank page space, another panel, another app) collapses the card
    // after a short grace period so clicking a control inside the card never collapses it first.
    composer.addEventListener("focusin", function () {
      cancelCollapse();
    });
    composer.addEventListener("focusout", function (event: Event) {
      if (!active || current !== "expanded") return;
      const next = isFocusEvent(event) ? event.relatedTarget : null;
      if (next && within(next, composer)) {
        cancelCollapse();
        return;
      }
      scheduleCollapse();
    });
    // The whole collapsed bar is the tap target, not only the placeholder button: its padding and
    // the gaps between controls belong to the bar too. The mic, the attach button, the hidden file
    // input and the voice panel keep their own click paths (this delegate never swallows them);
    // everything else opens the card in one gesture and focuses the box. The panel matters for
    // cancel/send: those handlers set "collapsed" during their own click, so by the time this
    // bubble listener runs the guard below would pass and wrongly re-open the card.
    composer.addEventListener("click", function (event: Event) {
      if (!active || current !== "collapsed") return;
      const target: unknown = event.target;
      // The send key is never a collapsed-bar tap: the voice panel sends by calling
      // sendEl.click(), and that synthetic click bubbles here after the panel already collapsed.
      // Without this guard it re-opens the card instead of staying folded.
      if (within(target, voiceBtn) || within(target, attach) || within(target, send)
        || within(target, file) || within(target, panelNode())) return;
      // The bar is a div; the only focusable default in it is the placeholder button, whose
      // pointerdown already cancels focus. Never preventDefault this click: on Android WebView it
      // cancels the user activation that lets setState()'s input.focus() raise the soft keyboard.
      setState("expanded", true);
    });
  }

  // A tap outside the card is the one exit that must work even when a WebView leaves focus in the
  // hidden textarea (no focusout). A tap inside the card is the opposite signal: it cancels a
  // pending focusout collapse, so tapping think/attach/send while the keyboard is up never folds
  // the card out from under the control. The same scheduler owns the delay and the state write.
  try {
    deps.doc.addEventListener("click", function (event: Event) {
      if (!active || current !== "expanded") return;
      const target: unknown = event.target;
      if (within(target, composer)) {
        cancelCollapse();
        return;
      }
      scheduleCollapse(true);
    });
  } catch (e) { swallow("ui.composer.phone", e); }

  // Escape closes the expanded card. The voice state belongs to voice.ts (its recognizer has its
  // own Escape stop path), so this listener stays out of it.
  try {
    deps.doc.addEventListener("keydown", function (event: Event) {
      if (composing || !isKeyEvent(event) || event.key !== "Escape") return;
      if (!active || current !== "expanded") return;
      if (event.isComposing) return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      setState("collapsed");
    });
  } catch (e) { swallow("ui.composer.phone", e); }

  // The mobile-shell bundle (which adds `html.shell-mobile`) loads after this module, and an
  // Android WebView can report a wide layout viewport while the shell is still booting. Without a
  // second pass, `isPhone()` is false at composer.ts's initial applyLayout() and the phone state
  // never activates: the pre-layout CSS paints a collapsed bar, but its delegated click is gated
  // on `active` and does nothing. Only the class that flips the decision is observed: theme and
  // pulse classes change constantly during playback and must not re-enter the layout path.
  // A real browser always has MutationObserver; the vm harnesses do not, so they skip this block
  // and keep their fake clocks/DOM untouched.
  try {
    const root = deps.doc && deps.doc.documentElement;
    const view = deps.doc && deps.doc.defaultView;
    if (root && view && view.MutationObserver) {
      let lastShellMobile = false;
      try { lastShellMobile = root.classList.contains("shell-mobile"); } catch (e) { lastShellMobile = false; }
      const mo = new view.MutationObserver(function () {
        let next = false;
        try { next = root.classList.contains("shell-mobile"); } catch (e) { next = false; }
        if (next === lastShellMobile) return;
        lastShellMobile = next;
        applyLayout();
      });
      mo.observe(root, { attributes: true, attributeFilter: ["class"] });
    }
  } catch (e) { swallow("ui.composer.phone", e); }

  // Resize is not a layout change. Only the phone↔desktop flip reorders nodes; a keyboard resize
  // (or any other viewport change) leaves the focused textarea exactly where it is.
  deps.onWindowResize(function () {
    const phone = isActive();
    if (layoutMode !== "" && phone === (layoutMode === "phone")) return;
    applyLayout();
  });

  return {
    attachVoice(btn: El | null) {
      // A late mic (or one reattached by a host render) needs the order pass; an unchanged node
      // must not reset layoutMode, or a mere re-probe would move the focused textarea again.
      if (btn !== voiceBtn || (btn && composer && btn.parentNode !== composer)) {
        voiceBtn = btn;
        layoutMode = "";
      }
      applyLayout();
    },
    applyLayout: applyLayout,
    setState: setState,
    noteSendCommitted: noteSendCommitted,
    state() {
      return current;
    },
    isActive: function () {
      return active;
    },
    placeholder() {
      return placeholderEl;
    },
  };
}
