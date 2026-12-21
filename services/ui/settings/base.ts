/**
 * Base-prompt and chat-configuration cards: the locked behaviour guide, the base prompt version,
 * the built-in/custom catalogue switch, web search, and the web-mode persona template.
 *
 * Verbatim move of tooling/l0/wiring/settings/20-base.js with the dependency seam replaced:
 * services come from `deps.services`, the catalogue lists from `deps.constants` (they are /config.js
 * globals, not services), and every DOM lookup/property write goes through `deps.dom`.
 * @module services/ui/settings/base
 */
import type { El, SettingsDeps } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The base/persona cards' mount entries. */
export interface BaseSettings {
  mountNeutralCard(): void;
  mountBaseIdCard(): void;
  mountBaseRegistryCard(): void;
  mountWebSearchCard(): void;
  mountPersonaCard(): void;
}

/**
 * Build the base-prompt cards.
 * @param deps - platform and service ports resolved by tooling/l0/wiring/settings.js.
 * @returns The card mount functions.
 */
export function createBaseSettings(deps: SettingsDeps): BaseSettings {
  const dom = deps.dom;
  const win = deps.win;
  const services = deps.services;
  const constants = deps.constants;

  /**
   * Locked-state behaviour guide. It is visible only while locked, so the copy never mentions
   * unlocking: the locked state is a disguise, and any hint that a switch exists gives it away.
   * The mutual exclusion with the base-prompt card is stated on that card's tip instead (it is
   * only visible after unlocking). Both cards prepend into #setChatSlot, so the hidden one takes
   * no space and the visible one is always first.
   */
  function mountNeutralCard(): void {
    deps.copyReady(mountNeutralCardNow);
  }

  function mountNeutralCardNow(): void {
    services.slotRegistry.declareCard({
      id: "neutralCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const esc = services.escapeSvc.esc;
        const shell = services.cardShell.createCardShell({
          id: "neutralCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/></svg>基础行为准则',
          extra: '<div style="margin-top:10px;"><select id="neutralIdSel" style="width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;"></select></div>',
        });
        const card = dom.of(shell.card);
        const q = function (id: string): El | null {
          return dom.of(shell.q(id));
        };
        card.setAttribute("data-locked-only", "");
        host.prepend(card);
        const bs = q("neutralIdSel");
        if (!bs) return card;
        // Selection key and default live in services/ui/settings-base-id.ts (same source as the
        // prompt-profile read side).
        const sel = services.settingsBaseId;
        const KB = sel.NEUTRAL_ID_KEY;
        const ids = constants.neutralIds;
        bs.innerHTML =
          '<option value="">默认</option>' +
          ids
            .map(function (id: string) {
              return '<option value="' + esc(id) + '">' + esc(id) + "</option>";
            })
            .join("");
        try {
          bs.value = sel.readSelection(KB);
        } catch (e) { swallow("ui.settings.base", e); }
        dom.on(bs, "change", function () {
          try {
            sel.writeSelection(KB, bs.value);
          } catch (e) { swallow("ui.settings.base", e); }
        });
        return card;
      },
    });
  }

  /**
   * Base prompt version card. It is its own card because the base prompt is the first system
   * segment for every chat (built-in and custom endpoints alike) and has nothing to do with the
   * custom-endpoint settings it used to be buried under. The card carries data-nsfw so the
   * locked state hides it entirely rather than greying it out.
   */
  function mountBaseIdCard(): void {
    deps.copyReady(mountBaseIdCardNow);
  }

  function mountBaseIdCardNow(): void {
    services.slotRegistry.declareCard({
      id: "baseIdCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const esc = services.escapeSvc.esc;
        const shell = services.cardShell.createCardShell({
          id: "baseIdCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/></svg>基座提示词',
          extra: '<div style="margin-top:10px;"><select id="baseIdSel" style="width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;"></select></div>',
        });
        const card = dom.of(shell.card);
        const q = function (id: string): El | null {
          return dom.of(shell.q(id));
        };
        card.setAttribute("data-nsfw", "");
        host.prepend(card);
        // Options come from APP_BASE_IDS in /config.js (worker-side bases discovery). Only the id is
        // stored; the real whitelist lives in the server's resolveBaseId.
        const bs = q("baseIdSel");
        if (!bs) return card;
        // cfw_base_id_v1 shares neutral/custom normalization in services/ui/settings-base-id.ts.
        const sel = services.settingsBaseId;
        const KB = sel.BASE_ID_KEY;
        const ids = constants.baseIds;
        // No annotations in the dropdown: the file name is the label, so renaming never invalidates
        // a hint table.
        bs.innerHTML =
          '<option value="">默认</option>' +
          ids
            .map(function (id: string) {
              return '<option value="' + esc(id) + '">' + esc(id) + "</option>";
            })
            .join("");
        // A stored id that no longer exists makes the select land on the empty option, which shows
        // "默认" and matches the worker's whitelist fallback.
        try {
          bs.value = sel.readSelection(KB);
        } catch (e) { swallow("ui.settings.base", e); }
        dom.on(bs, "change", function () {
          try {
            sel.writeSelection(KB, bs.value);
          } catch (e) { swallow("ui.settings.base", e); }
        });
        // Public builds carry a second catalogue (src/prompts/custom/). The topbar button only
        // switches catalogues; the versions are picked here. Private builds never set the flag.
        if (constants.baseSwitchMode) {
          const wrap = dom.make("div");
          wrap.style.cssText = "margin-top:12px;";
          const lab = dom.make("div");
          lab.style.cssText = "font-size:12px;opacity:.65;margin-bottom:5px;";
          lab.textContent = "自定义目录";
          wrap.appendChild(lab);
          const cs = dom.make("select");
          cs.id = "customBaseIdSel";
          cs.style.cssText = "width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;";
          const cids = constants.customIds;
          if (!cids.length) {
            domSvc.setHtml(cs, domSvc.htmlRaw('<option value="">目录为空</option>'));
            cs.disabled = true;
          } else {
            cs.innerHTML =
              '<option value="">默认</option>' +
              cids
                .map(function (id: string) {
                  return '<option value="' + esc(id) + '">' + esc(id) + "</option>";
                })
                .join("");
            // cfw_custom_id_v1 read/write live in services/ui/settings-base-id.ts, the same source
            // prompt-profile.currentCustomId reads.
            const bid = services.settingsBaseId;
            try {
              cs.value = bid ? bid.read() : localStorage.getItem("cfw_custom_id_v1") || "";
            } catch (e) { swallow("ui.settings.base", e); }
            dom.on(cs, "change", function () {
              if (bid) bid.write(cs.value);
              else
                try {
                  if (cs.value) localStorage.setItem("cfw_custom_id_v1", cs.value);
                  else localStorage.removeItem("cfw_custom_id_v1");
                } catch (e) { swallow("ui.settings.base", e); }
            });
          }
          wrap.appendChild(cs);
          const anchor = dom.parent(bs);
          const hostEl = anchor && dom.parent(anchor);
          if (hostEl) hostEl.insertBefore(wrap, dom.next(anchor));
        }
        return card;
      },
    });
  }

  /**
   * Built-in vs custom catalogue switch. The topbar button used to carry "switch catalogue" and
   * "switch version" at once and was long confused with private-mode unlocking, so the catalogue
   * entry now lives here. It writes cfw_base_registry_v1; prompt-profile's baseIdPayload re-reads it
   * on every request assembly, so no repaint is needed. Only public builds get the card: a private
   * build has one catalogue and the dropdown would be empty.
   */
  function mountBaseRegistryCard(): void {
    if (!constants.baseSwitchMode) return;
    deps.copyReady(mountBaseRegistryCardNow);
  }

  function mountBaseRegistryCardNow(): void {
    services.slotRegistry.declareCard({
      id: "baseRegistryCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "baseRegistryCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.5h6l1.6 2h9.4v9a1.5 1.5 0 0 1-1.5 1.5H4.5A1.5 1.5 0 0 1 3 18.5v-11z"/><path d="M3.5 7.5V6a1.5 1.5 0 0 1 1.5-1.5h4"/></svg>基座目录',
          extra: '<div style="margin-top:10px;"><select id="baseRegistrySel" style="width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;"><option value="">内置</option><option value="custom">自定义</option></select></div>',
        });
        const card = dom.of(shell.card);
        const q = function (id: string): El | null {
          return dom.of(shell.q(id));
        };
        card.setAttribute("data-nsfw", "");
        host.prepend(card);
        const sel = q("baseRegistrySel");
        if (!sel) return card;
        // The catalogue switch is custom/built-in only; normalization is in
        // services/ui/settings-base-id.ts.
        const svc = services.settingsBaseId;
        try {
          sel.value = svc.readRegistry();
        } catch (e) { swallow("ui.settings.base", e); }
        dom.on(sel, "change", function () {
          try {
            svc.writeRegistry(sel.value);
          } catch (e) { swallow("ui.settings.base", e); }
        });
        return card;
      },
    });
  }

  /**
   * Web search. Searches run through this project's own Worker: free DuckDuckGo/Bing as the
   * fallback, DeepSeek search first when "deep" is on and a key is configured. Default off — the
   * card must not silently forward queries. Ordinary chat only; Agent mode already has web_search.
   */
  function mountWebSearchCard(): void {
    deps.copyReady(mountWebSearchCardNow);
  }

  function mountWebSearchCardNow(): void {
    services.slotRegistry.declareCard({
      id: "webSearchCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "webSearchCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>联网搜索',
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="webSearchToggle"><label for="webSearchToggle">启用联网搜索</label></div>'
            + '<div class="toggle" style="margin-top:6px;"><input type="checkbox" id="webSearchDeepToggle"><label for="webSearchDeepToggle">深度搜索</label></div></div>'
            + '<div id="webSearchStatus" class="field-hint field-hint--mt8"></div>',
        });
        const card = dom.of(shell.card);
        const q = function (id: string): El | null {
          return dom.of(shell.q(id));
        };
        host.appendChild(card);
        const t = q("webSearchToggle");
        const d = q("webSearchDeepToggle");
        const st = q("webSearchStatus");
        // Read/write rules (two keys are `=== '1'`, turning the master off clears deep) live in
        // services/ui/settings-web-search.ts, the same source prompt-profile reads.
        const ws = services.settingsWebSearch;
        function paint(): void {
          const s = ws
            ? ws.read()
            : {
                enabled: localStorage.getItem("cfw_web_search_v1") === "1",
                deep: localStorage.getItem("cfw_web_search_deep_v1") === "1",
              };
          t.checked = s.enabled;
          d.checked = s.deep;
          d.disabled = !s.enabled;
          if (st) st.textContent = !s.enabled ? "未启用（聊天只靠模型自身知识）" : s.deep ? "已启用：深搜(DeepSeek/Exa)优先，未配 key 自动降级" : "已启用：免费搜索(DuckDuckGo)";
        }
        dom.on(t, "change", function () {
          if (ws) ws.writeEnabled(!!t.checked);
          else {
            localStorage.setItem("cfw_web_search_v1", t.checked ? "1" : "0");
            if (!t.checked) localStorage.setItem("cfw_web_search_deep_v1", "0");
          }
          paint();
          // The kit card mirrors this switch; the broadcast is the one cross-card channel.
          try {
            win.dispatch(new CustomEvent("cfw:external-settings"));
          } catch (e) { swallow("ui.settings.base", e); }
        });
        dom.on(d, "change", function () {
          if (ws) ws.writeDeep(!!d.checked);
          else localStorage.setItem("cfw_web_search_deep_v1", d.checked ? "1" : "0");
          paint();
          try {
            win.dispatch(new CustomEvent("cfw:external-settings"));
          } catch (e) { swallow("ui.settings.base", e); }
        });
        // The kit card writes the same two keys; this re-read makes that direction visible here.
        win.on("cfw:external-settings", paint);
        paint();
        return card;
      },
    });
  }

  /**
   * Web-mode persona template. The textarea's save path is wired by app.js by id; settings only
   * back-fills it on panel open (see page.ts). The "inject built-in persona" switch is the only
   * remaining entry for that ability now that the topbar button means work/roleplay.
   */
  function mountPersonaCard(): void {
    deps.copyReady(mountPersonaCardNow);
  }

  function mountPersonaCardNow(): void {
    // The card body order is h4 → toggle row → p → textarea → tip, which the fixed h4/p/extra/tip
    // order cannot express; `lead` is the pre-desc fragment slot. The textarea keeps id
    // customPrompt (app.js wires it by that id) and the toggle keeps useBuiltinToggle.
    services.slotRegistry.declareCard({
      id: "personaTemplateCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "personaTemplateCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>网页自定义人物模板',
          lead: '<div class="rowline" style="margin-bottom:8px;"><div class="toggle"><input type="checkbox" id="useBuiltinToggle"><label for="useBuiltinToggle">注入内置角色提示词</label></div></div>',
          extra: '<textarea id="customPrompt" rows="5" placeholder="输入自定义人物设定或全局指令…" style="width:100%;box-sizing:border-box;padding:8px 10px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;resize:vertical;"></textarea>',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const ub = dom.byId("useBuiltinToggle");
        if (!ub) return card;
        // Missing means on; normalization lives in services/ui/settings-persona.ts, the same source
        // app.js reads.
        const persona = services.settingsPersona;
        ub.checked = persona.readUseBuiltin();
        dom.on(ub, "change", function () {
          persona.writeUseBuiltin(!!ub.checked);
          // app.js caches useBuiltin in a module variable (request assembly needs it); this
          // broadcast is what makes it re-read.
          try {
            win.dispatch(new CustomEvent("cfw:external-settings"));
          } catch (e) { swallow("ui.settings.base", e); }
        });
        return card;
      },
    });
  }

  return {
    mountNeutralCard: mountNeutralCard,
    mountBaseIdCard: mountBaseIdCard,
    mountBaseRegistryCard: mountBaseRegistryCard,
    mountWebSearchCard: mountWebSearchCard,
    mountPersonaCard: mountPersonaCard,
  };
}
