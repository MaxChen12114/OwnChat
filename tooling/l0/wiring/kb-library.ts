/* l0-wiring-part: closes the shared IIFE; parsed as part of public/services/memory/kb-library.ts */
/**
 * l0/wiring/kb-library.ts — host for the folder-backed knowledge base.
 *
 * Fragments: kb/00-core.ts (storage + engine ports) → kb/10-sources.ts (folder pickers/scanners) →
 * kb/20-ui.ts (manager overlay) → this file. They share one IIFE, the same shape as the app/settings
 * splits; only this file is registered in l0/emit.mjs's WIRINGS.
 *
 * What leaves the closure: one member on the existing `__charMemory` facade. No new `window.__*`
 * name, so the frozen-contract ledger and the load-order graph stay untouched.
 */
  (function (g) {
    var f = g.hostApi && typeof g.hostApi.get === "function" ? g.hostApi.get("charMemory") : g.__charMemory;
    if (!f) return;
    f.lib = {
      list: api.list,
      get: api.get,
      create: api.create,
      rename: api.rename,
      setDesc: api.setDesc,
      setScope: api.setScope,
      setSource: api.setSource,
      remove: api.remove,
      docs: api.docs,
      removeDoc: api.removeDoc,
      search: api.search,
      sync: api.sync,
      refreshStats: api.refreshStats,
      visible: api.visible,
      scopesFor: api.scopesFor,
      labelOf: api.labelOf,
      detachCard: api.detachCard,
      // UI entry points (sidebar button / programmatic open)
      open: kbOpenManager,
      close: kbCloseManager,
      pickFolder: pickFolder,
      _db: DB_NAME,
    };
  })(window);

  function bindEntry() {
    var btn = document.getElementById("kbLibBtn");
    if (!btn || btn.__kblBound) return;
    btn.__kblBound = true;
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      kbOpenManager();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bindEntry);
  else bindEntry();
})(typeof window !== "undefined" ? window : globalThis);

import type * as KbLibraryProduct from "../../../services/memory/kb-library.ts";
declare const api: KbLibraryProduct.KbLibrary;
declare const kbOpenManager: (id?: unknown) => Promise<void>;
declare const kbCloseManager: () => void;
declare const pickFolder: () => Promise<unknown>;
declare const DB_NAME: string;
export type {};
