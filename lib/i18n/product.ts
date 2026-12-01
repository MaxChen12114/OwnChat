/**
 * The i18n product assembly: the engine over the resolved storage/fetch ports, the text pass, the
 * dictionary loader, the observer and the exact facade the `i18n` contract carries.
 *
 * The facade is the shape every copy builder and settings card has always read: `lang` / `stats` /
 * `ready` / `catalogReady` are getters because the engine's values move, while the functions are
 * passed through unchanged. `applyAll` is the first full pass; `boot` is the page's kick-off
 * (catalog fetch plus, for English, the class, the dialog patch and the ready-gated first pass).
 * @module lib/i18n/product
 */
import { createI18n } from "../i18n";
import type { CatalogStats, I18nApi, I18nStats, Lang } from "../i18n";
import { createDictLoader } from "./dict";
import type { I18nDeps } from "./deps";
import { createObserver } from "./observer";
import { createI18nUiState } from "./state";
import { createTextPass } from "./text";
import { CATALOG_BASE, LS_LANG } from "./values";

/** The object the adapter publishes as the `i18n` contract. */
export interface I18nFacade {
  readonly lang: Lang;
  setLang(next: unknown): void;
  tr(s: unknown): string;
  t(key: unknown, params?: Record<string, unknown>): string;
  tCopy(copy: unknown): string;
  hasCatalog(key: unknown, lang?: unknown): boolean;
  loadCatalog(lang: unknown): Promise<boolean>;
  whenReady(fn: () => void): void;
  readonly catalogReady: boolean;
  catalogStats(): CatalogStats;
  applyAll(): void;
  collect(): string[];
  readonly stats: I18nStats;
  readonly ready: boolean;
  _dictSize(): number;
}

/** What the wiring adapter publishes plus its boot step. */
export interface I18nProduct {
  readonly facade: I18nFacade;
  /** Catalog kick-off and, for the English UI, the first full pass. */
  boot(): void;
}

/**
 * Build the i18n product over one dependency object.
 * @param deps - page ports resolved by the adapter.
 * @returns The facade and the boot step.
 */
export function createI18nProduct(deps: I18nDeps): I18nProduct {
  const svc: I18nApi = createI18n({
    storage: deps.storage,
    langKey: LS_LANG,
    catalogBase: CATALOG_BASE,
    fetchJson: deps.fetchJson,
  });
  const state = createI18nUiState();
  const pass = createTextPass(deps, svc, state);
  const dict = createDictLoader(deps, svc, state);
  const observer = createObserver(deps, svc, state, pass);

  // Lookup (implementation lives in the service).
  function tr(s: unknown): string {
    return svc.tr(s);
  }
  function t(key: unknown, params?: Record<string, unknown>): string {
    return svc.t(key, params);
  }
  // Copy descriptors ({ key, params }) come back from services; rendering them is the DOM half's job.
  function tCopy(copy: unknown): string {
    return svc.tCopy(copy);
  }

  function applyAll(): void {
    if (svc.lang() !== "en") return;
    dict.loadDict(function () {
      state.applying = true;
      const body = deps.body();
      if (body) pass.walk(body);
      state.applying = false;
      observer.startObserver();
      dict.injectPseudoOverrides();
    });
  }

  function setLang(next: unknown): void {
    svc.setLang(next);
    // Full reload: English -> Chinese has to restore the original copy, and Chinese -> English
    // gets a clean first-pass replacement this way.
    deps.reload();
  }

  const facade: I18nFacade = {
    get lang() {
      return svc.lang();
    },
    setLang: setLang,
    tr: tr,
    t: t,
    tCopy: tCopy,
    hasCatalog: svc.hasCatalog,
    loadCatalog: svc.loadCatalog,
    whenReady: svc.whenReady,
    get catalogReady() {
      return svc.catalogReady();
    },
    catalogStats: svc.catalogStats,
    applyAll: applyAll,
    collect: pass.collect,
    get stats() {
      return svc.stats();
    },
    get ready() {
      return svc.ready();
    },
    _dictSize: function () {
      return svc.dictSize();
    },
  };

  function boot(): void {
    // Catalog kick-off. Started here (not on DOMContentLoaded) so the two small files are in flight
    // while the remaining ~170 boot scripts run; a failure is recorded, never thrown.
    try {
      svc.loadCatalog("zh");
      if (svc.lang() === "en") svc.loadCatalog("en");
    } catch (e) {
      // a broken catalog never blocks boot
    }

    if (svc.lang() === "en") {
      try {
        deps.markEnglish();
      } catch (e) {
        // a detached document only loses the html hint
      }
      deps.patchDialogs(tr);
      if (deps.readyState() === "loading") {
        deps.onReady(applyAll);
      } else {
        applyAll();
      }
    }
  }

  return { facade: facade, boot: boot };
}
