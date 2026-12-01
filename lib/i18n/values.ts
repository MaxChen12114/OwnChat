/**
 * The DOM half's fixed tables: the language storage key, the catalog directory, the dictionary
 * script URL, the two skip lists, the CJK probe and the pseudo-element copy map.
 *
 * These are values, not behaviour, and they are the part a translator or a coverage audit reads to
 * know which nodes the text pass refuses to touch. They live in one file so the walker, the
 * attribute pass and the pseudo-element override cannot drift apart.
 * @module lib/i18n/values
 */

/** Settings -> Appearance -> "English UI (beta)" writes this key. */
export const LS_LANG = "cfw_ui_lang_v1";
/** Catalog directory; `loadCatalog("en")` fetches `<base>en.json`. */
export const CATALOG_BASE = "/locales/";
/** The legacy dictionary data file (loaded lazily, only for the English UI). */
export const DICT_SRC = "/shared/core/i18n-dict.js?v=49"; // bump when the dictionary content changes

/** Attributes the pass translates. */
export const ATTRS: readonly string[] = ["title", "placeholder", "aria-label"];

/**
 * Two skip tiers. The text tier only skips real content areas — it MUST NOT skip select:
 * the text of an <option> is a UI label, and skipping it is why the settings dropdowns stayed
 * Chinese in the English UI. input/textarea hold no text nodes (their value is an attribute),
 * so skipping them only affects the attributes those elements carry.
 * The attribute tier translates title / placeholder / aria-label; input and select are no longer
 * blocked there.
 */
export const TEXT_SKIP = [
  "#msg", "textarea", "[contenteditable='true']",
  "pre", "code", "script", "style",
  ".bubble", ".md-body", ".reasoning-text", ".reasoning-block",
  // `.stats` (the token estimate line) is deliberately NOT skipped: it is UI copy, and an
  // earlier version that treated it as content left Chinese showing in the English UI.
  ".conv-preview", ".char-item", ".dev-panel", "#devHud",
].join(",");

export const ATTR_SKIP = [
  "pre", "code", "script", "style",
  ".bubble", ".md-body", ".reasoning-text", ".reasoning-block",
  ".dev-panel", "#devHud",
].join(",");

/** Only CJK strings are looked up by the legacy dictionary. */
export const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Pseudo-element copy (such as the three thinking-effort labels) is not a text node, so the DOM
 * walk cannot reach it. With the English UI on, an override stylesheet is injected and the
 * translated labels come from the dictionary. A new pseudo-element only needs one more selector
 * line below.
 */
export const PSEUDO_RULES: ReadonlyArray<readonly [string, string]> = [
  ['#composer #thinkToggle.active[data-mobile-effort="minimal"] .think-label::after', "极低"],
  ['#composer #thinkToggle.active[data-mobile-effort="low"] .think-label::after', "低"],
  ['#composer #thinkToggle.active[data-mobile-effort="medium"] .think-label::after', "中"],
  ['#composer #thinkToggle.active[data-mobile-effort="high"] .think-label::after', "高"],
  ['#composer #thinkToggle.active[data-mobile-effort="max"] .think-label::after', "最高"],
  ['#composer #thinkToggle.active[data-mobile-effort="xhigh"] .think-label::after', "更高"],
];
