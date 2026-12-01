/**
 * The settings page shell: the category tab nav, the panel open/close wiring and the control
 * bindings that belong to the page rather than to one card (topbar switches, chat display toggles,
 * reply style, font + text-effect previews).
 *
 * Why it is its own module: these were the 278-line host file's bodies, and they are the only
 * settings code that must run even when every card fails to mount — the nav decides which category
 * is visible, and the panel button is the only way in. The card mount functions it calls arrive
 * through {@link PagePorts} so this module never imports a sibling factory; `settings.ts` owns that
 * ordering, exactly like the old single IIFE's function hoisting did.
 * @module services/ui/settings/page
 */
import type { El, SettingsDeps } from "./deps";
import { SETTINGS_PAGE_KEYS, normalizeFontSize } from "../settings";

/** The sibling work the page shell triggers; assembled in services/ui/settings.ts. */
export interface PagePorts {
  mountImageCards(): void;
  mountVoiceCards(): void;
  /** Mount every static card in the frozen order. */
  mountStaticSettingsCards(): void;
  refreshAuth(): void;
  refreshSync(): void;
  initSyncChatToggle(): void;
  initSyncWipeBtn(): void;
  initCloudExcludeSection(): void;
  setupSyncAuthUI(): void;
  setupThinkDisplaySetting(): void;
  syncSettingsControlsFromLS(): void;
}

/** The page shell's public surface: init runs once at boot; openCat is the frozen global. */
export interface PageSettings {
  init(): void;
  /** Open the panel on one category (the frozen openSettingsCat global). */
  openCat(cat: string): void;
  initCatNav(): void;
  initPanelToggle(): void;
  initStateLayerToggle(): void;
  initTopbarToggles(): void;
  initChatToggles(): void;
}

/**
 * Build the page shell.
 * @param deps - platform and service ports resolved by tooling/l0/wiring/settings.js.
 * @param ports - the sibling mount/init functions, assembled by services/ui/settings.ts.
 * @returns The page shell's functions.
 */
export function createPageSettings(deps: SettingsDeps, ports: PagePorts): PageSettings {
  const dom = deps.dom;
  const win = deps.win;
  const services = deps.services;

  /** Category tab switching: show the plan's active category and persist the choice. */
  function initCatNav(): void {
    const nav = dom.q(dom.doc, ".settings-cat-nav");
    if (!nav) return;
    const items = dom.all(nav, ".scn-item");
    const cats = dom.all(dom.doc, ".set-cat");
    // Visibility gate (devOnly / voice shell-only) and "saved category no longer valid → first
    // visible" live in services/ui/settings-cat-nav.ts; this file only applies the plan.
    const plan = services.settingsCatNav.plan(items.map((it) => ({ cat: it.dataset.cat, devOnly: !!it.dataset.devOnly })));
    items.forEach((it) => {
      if (plan.hidden.indexOf(it.dataset.cat) >= 0) it.style.display = "none";
    });
    function switchTo(cat: string): void {
      items.forEach((it) => it.classList.toggle("active", it.dataset.cat === cat));
      cats.forEach((c) => c.classList.toggle("active", c.dataset.cat === cat));
      services.settingsCatNav.save(cat);
    }
    switchTo(plan.active);
    items.forEach((it) => dom.on(it, "click", () => switchTo(it.dataset.cat)));
  }

  /** Panel open/close: mask visibility, image/voice card late mounts, and the re-entry refreshes. */
  function initPanelToggle(): void {
    const settingsBtn = dom.byId("settingsBtn");
    const settingsMask = dom.byId("settingsMask");
    const closeSettingsBtn = dom.byId("closeSettings");
    const customPromptEl = dom.byId("customPrompt");
    const agentPersonalizeEl = dom.byId("agentPersonalize");
    // historyKeep retired: opening the panel no longer back-fills a local-history switch.
    const LS_CUSTOM = SETTINGS_PAGE_KEYS.customPrompt;

    function openPanel(): void {
      if (!settingsMask) return;
      // The mobile drawer sits above the settings mask, so opening the panel while the drawer is
      // up would put it underneath and look unresponsive. Collapse the drawer first.
      try {
        dom.body().classList.remove("drawer-open");
      } catch (e) { swallow("ui.settings.page", e); }
      settingsMask.style.display = "flex";
      ports.mountImageCards();
      ports.mountVoiceCards();
      if (customPromptEl) customPromptEl.value = localStorage.getItem(LS_CUSTOM) || "";
      // Unsaved edits are not kept across a close: every open re-reads the saved instruction.
      if (agentPersonalizeEl) {
        const apCard = dom.byId("agentPersonalizeCard");
        if (apCard && typeof apCard.__agentPersonalizeReset === "function") apCard.__agentPersonalizeReset();
        else {
          agentPersonalizeEl.value = localStorage.getItem(SETTINGS_PAGE_KEYS.personalize) || "";
          try {
            agentPersonalizeEl.dispatchEvent(new Event("input", { bubbles: true }));
          } catch (e) { swallow("ui.settings.page", e); }
        }
      }
      ports.refreshAuth();
      ports.refreshSync();
    }

    if (settingsBtn) dom.on(settingsBtn, "click", openPanel);
    if (closeSettingsBtn) {
      dom.on(closeSettingsBtn, "click", () => {
        if (settingsMask) settingsMask.style.display = "none";
      });
    }
    if (settingsMask) {
      dom.on(settingsMask, "click", (event) => {
        if (event.target === settingsMask) settingsMask.style.display = "none";
      });
    }
  }

  /** Role-state layer switch; shares its key/polarity with the stateLayerPayload reader. */
  function initStateLayerToggle(): void {
    const el = dom.byId("stateLayerToggle");
    if (!el) return;
    el.checked = services.settingsToggles.read("stateLayer");
    dom.on(el, "change", () => {
      services.settingsToggles.write("stateLayer", !!el.checked);
    });
  }

  /** Topbar component switches: the cost button is the only one, and it is reverse-polarity. */
  function initTopbarToggles(): void {
    const html = dom.root();
    const t = dom.byId("showTopbarCostToggle");
    if (!t) return;
    const on = services.settingsToggles.read("topbarCost");
    t.checked = on;
    const applyCost = (v: boolean): void => {
      const p = services.settingsToggles.planClass("topbarCost", v);
      if (p.className) html.classList.toggle(p.className, p.add);
    };
    applyCost(on);
    dom.on(t, "change", () => {
      services.settingsToggles.write("topbarCost", !!t.checked);
      applyCost(!!t.checked);
    });
  }

  /** Chat display controls: the two hide toggles, reply style, font size and the font/fx previews. */
  function initChatToggles(): void {
    const html = dom.root();
    const hideMsgEl = dom.byId("hideMsgActionsToggle");
    if (hideMsgEl) {
      hideMsgEl.checked = services.settingsToggles.read("hideMsgActions");
      dom.on(hideMsgEl, "change", () => {
        services.settingsToggles.write("hideMsgActions", !!hideMsgEl.checked);
        const p = services.settingsToggles.planClass("hideMsgActions", !!hideMsgEl.checked);
        if (p.className) html.classList.toggle(p.className, p.add);
      });
    }
    const hideStEl = dom.byId("hideStatsToggle");
    if (hideStEl) {
      hideStEl.checked = services.settingsToggles.read("hideStats");
      dom.on(hideStEl, "change", () => {
        services.settingsToggles.write("hideStats", !!hideStEl.checked);
        const p = services.settingsToggles.planClass("hideStats", !!hideStEl.checked);
        if (p.className) html.classList.toggle(p.className, p.add);
      });
    }
    // The reply-style card's key and whitelist live in services/ui/settings-reply-style.ts; the
    // localStorage line is the fallback when the service product is absent.
    const replyStyleEl = dom.byId("replyStyleSel");
    if (replyStyleEl) {
      const rs = services.settingsReplyStyle;
      replyStyleEl.value = rs ? rs.read() : localStorage.getItem("cfw_reply_style_v1") || "default";
      dom.on(replyStyleEl, "change", () => {
        if (rs) rs.write(replyStyleEl.value);
        else localStorage.setItem("cfw_reply_style_v1", replyStyleEl.value);
      });
    }
    const fontSizeEl = dom.byId("chatFontSizeRange");
    const fontSizeLb = dom.byId("chatFontSizeLabel");
    if (fontSizeEl) {
      let fs = normalizeFontSize(localStorage.getItem(SETTINGS_PAGE_KEYS.fontSize));
      if (!(fs >= 12 && fs <= 22)) fs = 13;
      fontSizeEl.value = String(fs);
      if (fontSizeLb) fontSizeLb.textContent = fs + "px";
      // A range input reports live via `input`; the label follows the same value.
      dom.on(fontSizeEl, "input", () => {
        const v = parseInt(fontSizeEl.value, 10) || 13;
        if (fontSizeLb) fontSizeLb.textContent = v + "px";
        html.style.setProperty("--chat-font-size", v + "px");
        localStorage.setItem(SETTINGS_PAGE_KEYS.fontSize, String(v));
      });
    }
    // Theme and text: font preview, custom font, three text-effect levels. The rule side lives in
    // services/ui/chat-appearance.ts; this block only back-fills and reacts.
    const A = services.chatAppearance;
    const fontFamilyEl = dom.byId("chatFontFamilySel");
    const customFontEl = dom.byId("chatFontCustom");
    const customApply = dom.byId("chatFontCustomApply");
    const customClear = dom.byId("chatFontCustomClear");
    const fontPreview = dom.byId("chatFontPreview");
    const previewLine = dom.byId("chatFontPreviewLine");
    const previewReplay = dom.byId("chatFontPreviewReplay");
    const fxEl = dom.byId("chatTextFxSel");
    const LS_FONT = SETTINGS_PAGE_KEYS.fontFamily;
    const LS_FX = SETTINGS_PAGE_KEYS.textFx;
    function currentFont(): string {
      if (A) return A.readFont();
      try {
        return localStorage.getItem(LS_FONT) || "";
      } catch (e) {
        return "";
      }
    }
    function currentFx(): string {
      if (A) return A.readFx();
      try {
        const v = localStorage.getItem(LS_FX) || "off";
        return v === "soft" || v === "strong" ? v : "off";
      } catch (e) {
        return "off";
      }
    }
    function applyFontLocal(v: string): string {
      const s = String(v == null ? "" : v).trim();
      if (A) return A.setFont(s);
      try {
        if (s) localStorage.setItem(LS_FONT, s);
        else localStorage.removeItem(LS_FONT);
      } catch (e) { swallow("ui.settings.page", e); }
      if (s) html.style.setProperty("--chat-font-family", s);
      else html.style.removeProperty("--chat-font-family");
      return s;
    }
    function presetFor(v: string): { value: string } | null {
      if (A) return A.presetFor(v);
      if (!fontFamilyEl || !v) return null;
      return Array.from(fontFamilyEl.options).find((o) => o.value === v && o.value !== "__custom__") || null;
    }
    function syncFontUI(): void {
      const v = currentFont();
      const p = presetFor(v);
      if (fontFamilyEl) fontFamilyEl.value = p ? p.value : v ? "__custom__" : "";
      if (customFontEl) customFontEl.value = p ? "" : v;
    }
    function syncFxUI(): void {
      const fx = currentFx();
      if (fxEl) fxEl.value = fx;
      if (fontPreview) fontPreview.setAttribute("data-text-fx", fx);
    }
    // Replay the sample line after a font/effect change: removing and re-adding the class (with a
    // forced reflow in between) is what restarts the animation.
    function replayPreview(): void {
      if (!previewLine) return;
      previewLine.classList.remove("is-replay");
      void previewLine.offsetWidth;
      previewLine.classList.add("is-replay");
    }
    if (previewReplay) dom.on(previewReplay, "click", replayPreview);
    if (fontFamilyEl) {
      dom.on(fontFamilyEl, "change", () => {
        const v = fontFamilyEl.value;
        if (v === "__custom__") {
          if (customFontEl) customFontEl.focus();
          return;
        }
        applyFontLocal(v);
        if (customFontEl) customFontEl.value = "";
        syncFontUI();
        replayPreview();
      });
    }
    if (customApply && customFontEl) {
      dom.on(customApply, "click", () => {
        const v = applyFontLocal(customFontEl.value);
        if (!v) {
          customFontEl.focus();
          return;
        }
        syncFontUI();
        replayPreview();
      });
      dom.on(customFontEl, "keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          customApply.click();
        }
      });
    }
    if (customClear) {
      dom.on(customClear, "click", () => {
        applyFontLocal("");
        if (customFontEl) customFontEl.value = "";
        syncFontUI();
        replayPreview();
      });
    }
    if (fxEl) {
      dom.on(fxEl, "change", () => {
        const v = fxEl.value;
        if (A) A.setFx(v);
        else {
          try {
            localStorage.setItem(LS_FX, v);
          } catch (e) { swallow("ui.settings.page", e); }
          if (v === "soft" || v === "strong") html.setAttribute("data-text-fx", v);
          else html.removeAttribute("data-text-fx");
        }
        syncFxUI();
        replayPreview();
      });
    }
    syncFontUI();
    syncFxUI();
    replayPreview();
  }

  /** Boot order: cards first (the init* bodies bind by id), then nav, panel, controls, sync. */
  function init(): void {
    ports.mountStaticSettingsCards();
    initCatNav();
    initPanelToggle();
    initStateLayerToggle();
    initTopbarToggles();
    initChatToggles();
    ports.initSyncChatToggle();
    ports.initSyncWipeBtn();
    ports.initCloudExcludeSection();
    ports.setupSyncAuthUI();
    ports.setupThinkDisplaySetting();
    win.on("load", ports.mountImageCards);
    win.on("load", ports.mountVoiceCards);
  }

  /** Open the panel on one category (frozen openSettingsCat global): show, then click the tab. */
  function openCat(cat: string): void {
    try {
      const mask = dom.byId("settingsMask");
      if (mask) mask.style.display = "flex";
      const it = dom.q(dom.doc, '.settings-cat-nav .scn-item[data-cat="' + String(cat || "") + '"]');
      if (it) it.click();
    } catch (e) { swallow("ui.settings.page", e); }
  }

  return {
    init: init,
    openCat: openCat,
    initCatNav: initCatNav,
    initPanelToggle: initPanelToggle,
    initStateLayerToggle: initStateLayerToggle,
    initTopbarToggles: initTopbarToggles,
    initChatToggles: initChatToggles,
  };
}
