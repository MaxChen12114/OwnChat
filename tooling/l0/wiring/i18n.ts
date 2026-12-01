/**
 * i18n — bilingual UI, browser adapter (the engine is lib/i18n.ts, the DOM half lib/i18n/*.ts).
 *
 * Two mechanisms, in the order a paint uses them:
 *
 *   1. **Catalog** (`__i18n.t("oobe.title")`) — the forward path. Catalogs live in
 *      `/locales/zh.json` and `/locales/en.json`, are fetched at boot, and are addressed by stable
 *      key. Both files are fetched for the English UI (en for the active language, zh as the
 *      documented fallback); a Chinese user fetches only zh.
 *   2. **Legacy dictionary** (`tr`) — explains the strings the catalog migration has not reached yet.
 *      Translation runs **after rendering**: the engine matches whole strings exactly, so a user
 *      message, a model reply or a character name cannot equal a UI label and comes back untouched.
 *      The worst case is a miss — which is why the dictionary can grow incrementally without touching
 *      the ~2200 call sites.
 *
 * Two things are easy to break here:
 *   · Concatenated labels never hit the exact dictionary; they need the pattern rules that ship
 *     with the dictionary file.
 *   · Switching back to Chinese reloads the page. The DOM has already been rewritten in place and
 *     reversing that swap is neither cheap nor safe.
 *
 * What stays in this file: nothing but the publish and the boot call. The dictionary script load,
 * the DOM walk, the skip lists, the observer, the dialog patch, the pseudo-element override
 * stylesheet and the coverage collector live in lib/i18n/{dict,text,observer,values}.ts behind
 * I18nDeps; deps.ts is the slice's only page reader.
 *
 * Export: hostApi.get("i18n") = { lang, setLang, tr, t, hasCatalog, loadCatalog, whenReady, applyAll, stats,
 *         catalogStats }.
 */
;(function (g) {
  "use strict";
  var product = initI18n();
  g.hostApi.provide("i18n", product.facade);
  product.boot();
})(typeof globalThis !== "undefined" ? globalThis : window);

import type * as I18nProduct from "../../../lib/i18n/product.ts";
declare const initI18n: () => I18nProduct.I18nProduct;
export type {};
