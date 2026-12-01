/**
 * The dictionary loader and the pseudo-element override stylesheet.
 *
 * The dictionary (`/shared/core/i18n-dict.js`) is fetched lazily and only for the English UI, so a
 * Chinese user pays nothing for it. The pseudo-element labels are not text nodes, so the DOM walk
 * cannot reach them; the override stylesheet is built from the dictionary's own translations and
 * mounted only when at least one label actually translated.
 * @module lib/i18n/dict
 */
import type { I18nApi } from "../i18n";
import type { I18nDeps } from "./deps";
import type { I18nUiState } from "./state";
import { DICT_SRC, PSEUDO_RULES } from "./values";

/** The lazy dictionary entry points. */
export interface DictLoader {
  /** Load the dictionary once, then run `cb`; a failed load only clears the loading flag. */
  loadDict(cb?: () => void): void;
  /** Inject `#i18nPseudoOverrides` when any pseudo-element label translates. */
  injectPseudoOverrides(): void;
}

/**
 * Build the loader.
 * @param deps - page ports (script load, head, style element).
 * @param svc - the translation engine (ready/loadFrom/tr).
 * @param state - the loading flag shared with the observer's schedule().
 * @returns The two entry points the product calls.
 */
export function createDictLoader(deps: I18nDeps, svc: I18nApi, state: I18nUiState): DictLoader {
  function loadDict(cb?: () => void): void {
    if (svc.ready()) {
      cb && cb();
      return;
    }
    if (state.loading) return;
    state.loading = true;
    deps.loadScript(
      DICT_SRC,
      function () {
        try {
          const globals = deps.dictGlobals();
          svc.loadFrom(globals.dict || {}, globals.patterns);
        } catch (e) {
          // a malformed dictionary leaves the engine on whatever it already had
        }
        state.loading = false;
        cb && cb();
      },
      function () {
        state.loading = false;
      },
    );
  }

  function injectPseudoOverrides(): void {
    let css = "";
    for (let i = 0; i < PSEUDO_RULES.length; i++) {
      const selector = PSEUDO_RULES[i][0];
      const label = PSEUDO_RULES[i][1];
      const translated = svc.tr(label);
      if (translated !== label) {
        css += selector + ' { content: "' + translated.replace(/"/g, '\\"') + '" !important; }\n';
      }
    }
    if (!css) return;
    const st = deps.make("style");
    st.id = "i18nPseudoOverrides";
    st.textContent = css;
    const head = deps.head();
    if (!head) return;
    head.appendChild(st);
  }

  return { loadDict: loadDict, injectPseudoOverrides: injectPseudoOverrides };
}
