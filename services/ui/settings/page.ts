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
import { chatTextFxRule, normalizeTextFx } from "../chat-appearance-rules";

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
    /** Scroll the panel back to the top — a category switch must not inherit the last scroll. */
    function resetScroll(): void {
      // Three nodes scroll on different platforms: the panel itself (desktop), the shell wrapper
      // and the mask (the Android override turns the mask into the scroll container).
      [dom.byId("settings"), dom.q(dom.doc, ".settings-shell"), dom.byId("settingsMask")].forEach((el) => {
        if (el) el.scrollTop = 0;
      });
    }
    function switchTo(cat: string): void {
      items.forEach((it) => it.classList.toggle("active", it.dataset.cat === cat));
      cats.forEach((c) => c.classList.toggle("active", c.dataset.cat === cat));
      services.settingsCatNav.save(cat);
      resetScroll();
    }
    switchTo(plan.active);
    items.forEach((it) => dom.on(it, "click", () => switchTo(it.dataset.cat)));
    /**
     * 2026-12-06：打开面板时再校验一次当前分类。
     *
     * 这原本是 services/ui/settings-nav-init.ts（一个独立脚本）的职责 —— 它和本函数各自绑
     * `.scn-item` 的点击、各自写 cfw_settings_cat_v1、各自复位滚动，同一个 `#settingsBtn` 上
     * 因此挂着五个监听。那份实现没有 devOnly/voice 门控，只有「当前 tab 不可见就跳首个可见」。
     * 现在把它唯一有价值的行为并进来，再删掉那个脚本：门控与回落从此只有一个出处。
     *
     * 为什么必须在「打开时」而不是「初始化时」校验：开发者模式与云端语音都是运行期才开合的，
     * 初始化时可见的 tab 到打开时可能已经隐藏（或反之），只靠 init 那一遍会停在空分类上。
     */
    function revalidateOnOpen(): void {
      const current = nav.querySelector(".scn-item.active");
      const hiddenNow = current instanceof HTMLElement && current.offsetParent === null;
      if (!current || hiddenNow) {
        const visibleItem = items.filter((it) => it.offsetParent !== null)[0];
        switchTo((visibleItem && visibleItem.dataset.cat) || plan.active);
      } else {
        resetScroll();
      }
    }
    const settingsBtn = dom.byId("settingsBtn");
    if (settingsBtn) dom.on(settingsBtn, "click", () => { setTimeout(revalidateOnOpen, 0); });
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

    /**
     * 2026-12-10：长说明默认折叠。卡壳的 desc 是 <p>（很多卡 100+ 字），所有者要求像
     * 模型 API 的「密钥存储」一样默认收起。做在页面层而不是逐卡改 markup：一张卡写多长
     * 由文案决定，逐卡判断会漏；这里扫 .card 的直接子 <p>，超过阈值才包成
     * details.settings-tip。短说明与 settings-warn 不动。
     */
    let collapseTimer: ReturnType<typeof setTimeout> | null = null;
    let collapseObserver: MutationObserver | null = null;
    function collapseLongCopy(root: El): void {
      const cards = dom.all(root, ".card");
      for (const card of cards) {
        const kids = Array.from(card.children);
        for (const kid of kids) {
          if (kid.tagName !== "P") continue;
          if ((kid.textContent || "").trim().length < 90) continue;
          const details = dom.make("details");
          details.className = "settings-tip";
          const summary = dom.make("summary");
          summary.textContent = deps.t("settings.card.more");
          details.appendChild(summary);
          kid.replaceWith(details);
          details.appendChild(kid);
        }
      }
    }
    function scheduleCollapse(): void {
      if (!settingsMask || collapseTimer !== null) return;
      collapseTimer = setTimeout(() => {
        collapseTimer = null;
        try { collapseLongCopy(settingsMask); } catch (e) { swallow("ui.settings.page", e); }
      }, 120);
    }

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
      if (!collapseObserver && typeof MutationObserver === "function") {
        collapseObserver = new MutationObserver(scheduleCollapse);
        collapseObserver.observe(settingsMask, { childList: true, subtree: true });
      }
      scheduleCollapse();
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
    // The reply-style card's key, whitelist and default all live in services/ui/settings-reply-style.ts.
    //
    // 2026-12-06：这里原来有两个分支 —— 「端口在就拿端口的，端口不在就自己读 localStorage」。
    // 那个 fallback 分支是**死代码**：deps.ts 把 settingsReplyStyle 声明为非可选的端口成员
    // （`readonly settingsReplyStyle: ReplyStyleApi`），端口永远在。而它里面恰恰藏着这个 key 的
    // 又一份字面量 —— 真发生重命名时，它不会红、只会静默读一个空 key。删掉分支比「把字面量
    // 换成常量」更彻底：不存在的代码不会漂移。
    const replyStyleEl = dom.byId("replyStyleSel");
    if (replyStyleEl) {
      const rs = services.settingsReplyStyle;
      replyStyleEl.value = rs.read();
      dom.on(replyStyleEl, "change", () => { rs.write(replyStyleEl.value); });
    }
    const fontSizeEl = dom.byId("chatFontSizeRange");
    const fontSizeLb = dom.byId("chatFontSizeLabel");
    if (fontSizeEl) {
      // 2026-12-06：这一行后面原来还有一句 `if (!(fs >= 12 && fs <= 22)) fs = 13;` —— 即在
      // normalizeFontSize 已经钳过一次之后，再钳同一组字面量一次。删掉：区间与默认值只有
      // chat-appearance-rules.ts 一个出处，这里只负责回填 UI。
      const fs = normalizeFontSize(localStorage.getItem(SETTINGS_PAGE_KEYS.fontSize));
      fontSizeEl.value = String(fs);
      if (fontSizeLb) fontSizeLb.textContent = fs + "px";
      // A range input reports live via `input`; the label follows the same value.
      dom.on(fontSizeEl, "input", () => {
        // 拖动时也走权威归一化：滑块的 min/max 已由卡片按同一份定义生成，这里只是兜住
        // 「浏览器给了一个非数字」这种边界，避免把 NaN 写进 CSS 变量与存储。
        const v = normalizeFontSize(fontSizeEl.value);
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
      // 2026-12-06：兜底分支原来自己写了一份 `v === "soft" || v === "strong"` 白名单
      // （第三份拷贝）。改用权威归一化，白名单只在 chat-appearance-rules.ts 里存在一次。
      try {
        return normalizeTextFx(localStorage.getItem(LS_FX));
      } catch (e) {
        return chatTextFxRule().fallback;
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
        const v = normalizeTextFx(fxEl.value);
        if (A) A.setFx(v);
        else {
          try {
            localStorage.setItem(LS_FX, v);
          } catch (e) { swallow("ui.settings.page", e); }
          // 白名单判定交给 normalizeTextFx；这里只按结果落到 DOM（非默认档才写 data-text-fx）。
          if (v === chatTextFxRule().fallback) html.removeAttribute("data-text-fx");
          else html.setAttribute("data-text-fx", v);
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
