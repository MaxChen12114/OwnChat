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
    services.slotRegistry.declareCard({
      id: "neutralCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const esc = services.escapeSvc.esc;
        const shell = services.cardShell.createCardShell({
          id: "neutralCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/></svg>基础行为准则',
          desc: "给助手定的 system 行为准则——语言口吻、事实与诚实、扮演与创作、代码与技术、排版格式。",
          extra: '<div style="margin-top:10px;"><select id="neutralIdSel" style="width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;"></select></div>',
          tip: "文件放在 <code>src/prompts/bases/locked/</code>（规则与 <code>bases/unlocked/</code> 一致：任意 <code>.md</code>/<code>.txt</code>/子目录，id = 文件名）。<b>默认</b> = 排序第一份。切换后<b>下一轮</b>生效。往那里放一个新文件、部署，这里自动多一项。",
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
    services.slotRegistry.declareCard({
      id: "baseIdCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const esc = services.escapeSvc.esc;
        const shell = services.cardShell.createCardShell({
          id: "baseIdCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/></svg>基座提示词',
          desc: "基座提示词是 system 提示词的第一段，所有聊天都吃它——内置模型与自定义直连一样。这里选的是它的版本。",
          extra: '<div style="margin-top:10px;"><select id="baseIdSel" style="width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;"></select></div>',
          tip: "选项就是 <code>src/prompts/bases/unlocked/</code> 里的文件名（<b>默认</b> = 排序第一份；想让某份当默认，就在它名字最前面加个数字）。切换后<b>下一轮</b>生效。往那里放一个新 <code>.md</code>，部署后这里自动多一项。锁定态走的是另一套「基础行为准则」（<code>bases/locked/</code>），与本卡互斥显示。",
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
          lab.textContent = "自定义目录（src/prompts/custom/）";
          wrap.appendChild(lab);
          const cs = dom.make("select");
          cs.id = "customBaseIdSel";
          cs.style.cssText = "width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;";
          const cids = constants.customIds;
          if (!cids.length) {
            domSvc.setHtml(cs, domSvc.htmlRaw('<option value="">（目录为空 —— 把 .md / .txt 放进去并部署）</option>'));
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
    services.slotRegistry.declareCard({
      id: "baseRegistryCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "baseRegistryCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.5h6l1.6 2h9.4v9a1.5 1.5 0 0 1-1.5 1.5H4.5A1.5 1.5 0 0 1 3 18.5v-11z"/><path d="M3.5 7.5V6a1.5 1.5 0 0 1 1.5-1.5h4"/></svg>基座目录',
          desc: "两套目录，二选一：<b>内置</b>读 <code>src/prompts/bases/</code>，<b>自定义</b>读 <code>src/prompts/custom/</code>。选定目录后再到下面「基座提示词」卡里挑具体哪一份。",
          extra: '<div style="margin-top:10px;"><select id="baseRegistrySel" style="width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;"><option value="">内置（src/prompts/bases/）</option><option value="custom">自定义（src/prompts/custom/）</option></select></div>',
          tip: "切换后<b>下一轮</b>生效。两套目录各自记住选择，来回切不会丢；目录为空时使用默认档。",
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
    services.slotRegistry.declareCard({
      id: "webSearchCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "webSearchCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>联网搜索',
          desc: "开启后，普通聊天遇到需要实时信息的问题（新闻、价格、版本、赛事…）时会自己搜索再回答，并在引用处附来源链接。搜索由<b>你自己的 Worker</b> 执行 —— 官方 API 里没有内置搜索，这里是把搜索工具挂在聊天请求上、由 Worker 侧跑。",
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="webSearchToggle"><label for="webSearchToggle">启用联网搜索</label></div>'
            + '<div class="toggle" style="margin-top:6px;"><input type="checkbox" id="webSearchDeepToggle"><label for="webSearchDeepToggle">深度搜索（DeepSeek / Exa，按次计费；DeepSeek ≈¥0.005/次）</label></div></div>'
            + '<div id="webSearchStatus" style="font-size:11px;color:var(--muted);margin-top:8px;"></div>',
          tip: "默认走免费的 DuckDuckGo,它不通时自动改用 <b>Bing</b>(同样免费);勾了「深度搜索」且 Worker 侧配了 <code>DEEPSEEK_SEARCH_API_KEY</code>（或复用 <code>DEEPSEEK_API_KEY</code>）时优先走 DeepSeek 搜索（<code>wrangler secret put DEEPSEEK_SEARCH_API_KEY</code>）；否则配了 <code>EXA_API_KEY</code> 走 Exa；都没配或调用失败则自动降级。开了联网的回复会比平时慢一些——要多 1~2 轮「搜索 + 复述结果」。查询词会发到你自己的 Worker 再转给搜索服务;Agent 模式的 <code>web_search</code> 工具不受此开关影响。",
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
        });
        dom.on(d, "change", function () {
          if (ws) ws.writeDeep(!!d.checked);
          else localStorage.setItem("cfw_web_search_deep_v1", d.checked ? "1" : "0");
          paint();
        });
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
          desc: "关掉上面的开关 = 不发送内置的角色提示词，只发下面这段（当前会话有角色卡时，角色卡仍然优先）。适合你想完全接管人设的场合。仅本设备。",
          extra: '<textarea id="customPrompt" rows="5" placeholder="输入自定义人物设定或全局指令…" style="width:100%;box-sizing:border-box;padding:8px 10px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;resize:vertical;"></textarea>',
          tip: "这段只在上面开关关掉时发送；留空 = 不追加任何内容。",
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
