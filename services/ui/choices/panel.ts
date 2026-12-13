/**
 * The chip panel itself: the mount anchor, the send fallback chain, the panel/chip construction and
 * the clear.
 *
 * The two behaviours that carry history, both kept verbatim:
 *  - **The send chain is ordered.** `appSvc.sendOne` first, then `#sendBtn.click()`, then a
 *    synthetic Enter keydown last — a compose-into-#msg-then-press-Enter primary path broke on
 *    mobile WebViews that swallow synthetic KeyboardEvents.
 *  - **Compose focuses synchronously.** The focus call must happen inside the click gesture and
 *    before the bar is torn down; once the DOM changes, iOS/Android WebViews refuse to open the
 *    soft keyboard ("tapping compose does nothing").
 * @module services/ui/choices/panel
 */
import type { ChoicesDeps, ChoicesEl } from "./deps";
import { CH_BAR_ID, CH_DEFAULT_META, CH_META_ICONS, CH_STYLE_ID, choicesCss } from "./styles";
import type { MetaAction } from "./styles";
import { chNormalize, chParseChoices } from "../choices";
import type { ChParse } from "../choices";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** The render options the three entry paths pass (`offer_choices`, the pause exits, the scan). */
export interface RenderOpts {
  /** Return `false` to stop the send (the caller handled the pick). */
  onPick?(value: unknown, isMeta: boolean): unknown;
  /** `false` hides the continue/another/compose bar. */
  includeMeta?: boolean;
  metaActions?: MetaAction[];
  /** `false` renders the chips without sending the pick. */
  autoSend?: boolean;
}

/** The panel's public surface (the three render entry points share one bar). */
export interface ChoicesPanel {
  parseChoices(text: unknown): ChParse;
  ensureStyle(): void;
  composerHost(): ChoicesEl | null;
  sendAsUser(text: unknown): void;
  renderChoices(options: unknown[] | null | undefined, opts?: RenderOpts): ChoicesEl | null;
  clearChoices(): void;
  parseAndRender(rawText: unknown, opts?: RenderOpts): ChParse;
}

/**
 * Build the panel port over the resolved dependencies.
 * @param deps - the slice's platform surface.
 * @returns The panel the scanner and the product share.
 */
export function createChoicesPanel(deps: ChoicesDeps): ChoicesPanel {
  function ensureStyle(): void {
    if (deps.byId(CH_STYLE_ID)) return;
    const style = deps.doc.createElement("style");
    style.id = CH_STYLE_ID;
    style.textContent = choicesCss();
    deps.doc.head.appendChild(style);
  }

  /** Mount anchor above the composer (prefer .input-floating, fall back to #msg's parent). */
  function composerHost(): ChoicesEl | null {
    const floating = deps.q(".input-floating");
    if (floating) return floating;
    const msg = deps.byId("msg");
    return msg ? deps.parentOf(msg) : null;
  }

  function sendAsUser(text: unknown): void {
    // The old chain's first step: `appSvc && typeof appSvc.sendOne === "function"`.
    const app = deps.app();
    if (app && typeof app === "object" && "sendOne" in app && typeof app.sendOne === "function") {
      try {
        app.sendOne.call(app, { text: text });
        return;
      } catch (e) { swallow("ui.choices.panel", e); }
    }
    const msg = deps.byId("msg");
    if (!msg) return;
    msg.value = text;
    try {
      deps.dispatchInput(msg);
    } catch (e) { swallow("ui.choices.panel", e); }
    const btn = deps.byId("sendBtn");
    if (btn) {
      btn.click();
      return;
    }
    try {
      deps.dispatchEnter(msg);
    } catch (e) { swallow("ui.choices.panel", e); }
  }

  function parseChoices(text: unknown): ChParse {
    return chParseChoices(text);
  }

  function clearChoices(): void {
    const bar = deps.byId(CH_BAR_ID);
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
  }

  function renderChoices(options: unknown[] | null | undefined, opts?: RenderOpts): ChoicesEl | null {
    const list = options || [];
    const o: RenderOpts = opts || {};
    const norm = chNormalize(list);
    const includeMeta = o.includeMeta !== false;
    if (!norm.length && !includeMeta) {
      clearChoices();
      return null;
    }

    ensureStyle();
    clearChoices();
    const host = composerHost();
    if (!host) return null;

    const bar = deps.doc.createElement("div");
    bar.id = CH_BAR_ID;

    const head = deps.doc.createElement("div");
    head.className = "oc-head";
    const title = deps.doc.createElement("span");
    title.className = "oc-title";
    title.textContent = norm.length ? deps.t("choices.title") : deps.t("choices.titleContinue");
    const hint = deps.doc.createElement("span");
    hint.className = "oc-hint";
    hint.textContent = norm.length ? deps.t("choices.hint") : deps.t("choices.hintCompose");
    head.appendChild(title);
    head.appendChild(hint);
    bar.appendChild(head);

    function pick(value: unknown, isMeta: boolean): void {
      try {
        if (typeof o.onPick === "function" && o.onPick(value, isMeta) === false) {
          clearChoices();
          return;
        }
      } catch (e) { swallow("ui.choices.panel", e); }
      if (o.autoSend === false) {
        clearChoices();
        return;
      }
      sendAsUser(value);
      clearChoices();
    }

    norm.forEach((entry, i) => {
      const b = deps.doc.createElement("button");
      b.type = "button";
      b.className = "oc-chip";
      const idx = deps.doc.createElement("span");
      idx.className = "oc-idx";
      idx.textContent = String(i + 1);
      b.appendChild(idx);
      b.appendChild(deps.makeText(entry.label));
      b.addEventListener("click", () => {
        pick(entry.value, false);
      });
      bar.appendChild(b);
    });

    if (includeMeta) {
      const metas = o.metaActions || CH_DEFAULT_META;
      const foot = deps.doc.createElement("div");
      foot.className = "oc-foot";
      metas.forEach((mAct) => {
        const b = deps.doc.createElement("button");
        b.type = "button";
        b.className = "oc-chip oc-meta";
        const icon = mAct.icon || CH_META_ICONS[mAct.value] || "";
        if (icon) {
          const ico = domSvc.el("span", { class: "oc-ico" });
          ico.appendChild(domSvc.htmlTrusted(icon, "icon:repository-table"));
          domSvc.setHtml(b, ico);
        }
        b.appendChild(deps.makeText(mAct.labelKey ? deps.t(mAct.labelKey) : String(mAct.label || "")));
        b.addEventListener("click", () => {
          if (mAct.value === "__compose__") {
            // 2026-09-10 fix: focus must happen synchronously inside the click gesture and before
            // the chip bar is torn down — once the DOM changes, iOS/Android WebViews refuse to
            // open the soft keyboard ("tapping compose does nothing").
            const m = deps.byId("msg");
            if (m) {
              try {
                m.focus({ preventScroll: true });
                if (m.setSelectionRange) m.setSelectionRange(String(m.value || "").length, String(m.value || "").length);
              } catch (e) {
                try {
                  m.focus();
                } catch (e) { swallow("ui.choices.panel", e); }
              }
            }
            clearChoices();
            try {
              if (m && m.scrollIntoView) m.scrollIntoView({ block: "center" });
            } catch (e) { swallow("ui.choices.panel", e); }
            return;
          }
          pick(mAct.value, true);
        });
        foot.appendChild(b);
      });
      bar.appendChild(foot);
    }

    // Insert above the composer (host's first child, same pattern as scene-strip).
    if (host.firstChild) host.insertBefore(bar, host.firstChild);
    else host.appendChild(bar);
    return bar;
  }

  function parseAndRender(rawText: unknown, opts?: RenderOpts): ChParse {
    const r = parseChoices(rawText);
    if (r.options.length) renderChoices(r.options, opts);
    return r;
  }

  return {
    parseChoices: parseChoices,
    ensureStyle: ensureStyle,
    composerHost: composerHost,
    sendAsUser: sendAsUser,
    renderChoices: renderChoices,
    clearChoices: clearChoices,
    parseAndRender: parseAndRender,
  };
}
