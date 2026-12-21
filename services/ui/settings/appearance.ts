/**
 * Appearance settings cards: topbar cost button, chat background, theme style, ambient audio, app
 * shell effect level, UI language, the panel-tools URLs and conversation auto-naming.
 *
 * The card bodies are verbatim moves of tooling/l0/wiring/settings/10-appearance.js. What changed is
 * only the dependency seam: `window.slotRegistry` → `services.slotRegistry`,
 * `document.getElementById` → `dom.byId`, `window.addEventListener` → `win.on`, and the shell's
 * `unknown` handles are narrowed once through `dom.of`. All copy, ids, storage keys and event names
 * are unchanged — the bilingual engine matches whole text nodes and the card shell is byte-pinned.
 * @module services/ui/settings/appearance
 */
import { type El, endpointText, type SettingsDeps } from "./deps";
import { panelToolRows, type PanelToolEntry } from "../settings-panel-tools";

/** The appearance cards' mount entries, called by the static mount table / panel-open late mounts. */
export interface AppearanceSettings {
  mountTopbarCostCard(): void;
  mountBackgroundCard(): void;
  mountThemeCard(): void;
  mountAmbientCard(): void;
  mountAppFxCard(): void;
  mountI18nCard(): void;
  mountPanelToolsCard(): void;
  mountConvAutonameCard(): void;
}

/**
 * Build the appearance cards.
 * @param deps - platform and service ports resolved by tooling/l0/wiring/settings.js.
 * @returns The card mount functions.
 */
export function createAppearanceSettings(deps: SettingsDeps): AppearanceSettings {
  const dom = deps.dom;
  const win = deps.win;
  const services = deps.services;
  const constants = deps.constants;

  /** The topbar cost button card in the interface category's top slot. */
  function mountTopbarCostCard(): void {
    deps.copyReady(mountTopbarCostCardNow);
  }

  function mountTopbarCostCardNow(): void {
    // The card-level id (topbarCostCard) is new; the inner toggle keeps its old id
    // (showTopbarCostToggle) because the page shell and the toggles wiring read it.
    services.slotRegistry.declareCard({
      id: "topbarCostCard",
      slotId: "setAppearanceTopSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "topbarCostCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.2"/><path d="M3.5 9.2h17"/></svg>顶栏资金按钮',
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="showTopbarCostToggle"><label for="showTopbarCostToggle">显示实时资金按钮（顶栏：今日 / 总计）</label></div></div>',
        });
        host.appendChild(dom.of(shell.card));
        return shell.card;
      },
    });
  }

  /**
   * Chat background card. Storage keeps the old shape so existing backgrounds survive:
   *   cfw_ui_overrides_v1.bg = { src: URL | '__local__', opacity, blur }
   *   cfw_ui_assets_v1.bgData = locally uploaded base64 (never synced)
   * Applying the background is theme.js's `applyBg`, run once at boot and after every write here.
   */
  function mountBackgroundCard(): void {
    deps.copyReady(mountBackgroundCardNow);
  }

  function mountBackgroundCardNow(): void {
    services.slotRegistry.declareCard({
      id: "chatBgCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "chatBgCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M21 16l-5-5L5 20"/></svg>聊天背景图',
          extra: '<div style="margin-top:8px;"><label class="field-label field-label--block">图片 URL</label>'
            + '<div class="row-inline" style="gap:6px;"><input id="chatBgUrl" type="text" placeholder="https://… 或留空" style="flex:1;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;">'
            + '<button class="smallbtn" id="chatBgUrlApply" type="button">应用</button></div></div>'
            // 2026-12-10：两颗按钮原先直接塞在 .rowline 里，手机端各自内容宽、换行不齐。
            // 改成既有 .btn-row（桌面仍是 flex 内容宽，手机断点变等宽两列），状态文字留在同一行，
            // 手机端由 .btn-row > span 规则独占一行。
            + '<div class="btn-row" style="margin-top:10px;"><input type="file" id="chatBgFile" accept="image/*" style="display:none"><button class="smallbtn" id="chatBgPick" type="button">上传本地图片</button><button class="smallbtn danger" id="chatBgClear" type="button">清除背景</button><span id="chatBgStatus" class="field-hint"></span></div>'
            + '<div style="margin-top:12px;"><label for="chatBgOpacity" class="field-label-row field-label-row--tight"><span>不透明度</span><span id="chatBgOpacityLbl">100%</span></label><input id="chatBgOpacity" type="range" min="0" max="100" step="1" value="100" style="width:100%;"></div>'
            + '<div style="margin-top:8px;"><label for="chatBgBlur" class="field-label-row field-label-row--tight"><span>模糊</span><span id="chatBgBlurLbl">0px</span></label><input id="chatBgBlur" type="range" min="0" max="24" step="1" value="0" style="width:100%;"></div>'
            + '<div style="margin-top:8px;"><label for="chatBgPosX" class="field-label-row field-label-row--tight"><span>水平位置</span><span id="chatBgPosXLbl">居中</span></label><input id="chatBgPosX" type="range" min="0" max="100" step="1" value="50" style="width:100%;"></div>'
            + '<div style="margin-top:8px;"><label for="chatBgPosY" class="field-label-row field-label-row--tight"><span>垂直位置</span><span id="chatBgPosYLbl">居中</span></label><input id="chatBgPosY" type="range" min="0" max="100" step="1" value="50" style="width:100%;"></div>',
        });
        const card = dom.of(shell.card);
        const q = function (id: string): El | null {
          return dom.of(shell.q(id));
        };
        host.appendChild(card);
        // Shape/parse/label/delete rules live in services/ui/settings-background.ts; this card keeps
        // the DOM, the file picker, the status line and the read-back.
        const _bg = services.settingsBackground;
        function status(t: string): void {
          const el = q("chatBgStatus");
          if (el) el.textContent = t || "";
        }
        function sync(fromAsset: boolean): void {
          const bgRaw = _bg.readConfig().bg || {};
          const cfg = _bg.parseConfig(bgRaw);
          if (!fromAsset) {
            const u = q("chatBgUrl");
            if (u) u.value = cfg.src && cfg.src !== "__local__" ? cfg.src : "";
          }
          const oe = q("chatBgOpacity"), be = q("chatBgBlur"), xe = q("chatBgPosX"), ye = q("chatBgPosY");
          if (oe) oe.value = String(cfg.opacity);
          if (be) be.value = String(cfg.blur);
          if (xe) xe.value = String(cfg.posX);
          if (ye) ye.value = String(cfg.posY);
          const ol = q("chatBgOpacityLbl"), bll = q("chatBgBlurLbl"), xl = q("chatBgPosXLbl"), yl = q("chatBgPosYLbl");
          if (ol) ol.textContent = cfg.opacity + "%";
          if (bll) bll.textContent = cfg.blur + "px";
          if (xl) xl.textContent = _bg.posLabel(cfg.posX);
          if (yl) yl.textContent = _bg.posLabel(cfg.posY);
          status(cfg.src ? (cfg.src === "__local__" ? "当前：本机上传的图片" : "当前：URL") : "当前：未设置");
        }
        dom.on(q("chatBgUrlApply"), "click", function () {
          _bg.writeConfig(_bg.applyUrl(_bg.readConfig(), q("chatBgUrl").value));
          sync(false);
        });
        dom.on(q("chatBgPick"), "click", function () {
          q("chatBgFile").click();
        });
        dom.on(q("chatBgFile"), "change", function (e) {
          const input = dom.of(e.target);
          const f = input && input.files && input.files[0];
          if (!f) return;
          if (_bg.isOverUploadLimit(f.size)) {
            status("图片超过 4MB，换一张小一点的（base64 会更大）");
            if (input) input.value = "";
            return;
          }
          const rd = new FileReader();
          rd.onload = function () {
            const a = _bg.readAssets();
            a.bgData = String(rd.result || "");
            _bg.writeAssets(a);
            _bg.setLocalSource();
            sync(true);
          };
          rd.onerror = function () {
            status("读取文件失败");
          };
          rd.readAsDataURL(f);
          if (input) input.value = "";
        });
        dom.on(q("chatBgClear"), "click", function () {
          _bg.writeConfig(_bg.clearBg(_bg.readConfig()));
          const a = _bg.readAssets();
          delete a.bgData;
          _bg.writeAssets(a);
          const u = q("chatBgUrl");
          if (u) u.value = "";
          sync(false);
        });
        dom.on(q("chatBgOpacity"), "input", function () {
          _bg.setField("opacity", q("chatBgOpacity").value);
          sync(true);
        });
        dom.on(q("chatBgBlur"), "input", function () {
          _bg.setField("blur", q("chatBgBlur").value);
          sync(true);
        });
        dom.on(q("chatBgPosX"), "input", function () {
          _bg.setField("posX", q("chatBgPosX").value);
          sync(true);
        });
        dom.on(q("chatBgPosY"), "input", function () {
          _bg.setField("posY", q("chatBgPosY").value);
          sync(true);
        });
        sync(false);
        return card;
      },
    });
  }

  /** Theme style picker: four styles, radio group, live sync through themeSvc.subscribe. */
  function mountThemeCard(): void {
    deps.copyReady(mountThemeCardNow);
  }

  function mountThemeCardNow(): void {
    services.slotRegistry.declareCard({
      id: "appearanceThemeCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "appearanceThemeCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg>外观风格',
          extra: '<div class="theme-options">'
            + '<label class="theme-option"><input type="radio" name="cfwTheme" value="minimal"><div class="theme-swatch theme-swatch-minimal"></div><div class="theme-text"><div class="theme-title">极简</div><div class="theme-sub">Notion 风格，日/夜双态</div></div></label>'
            + '<label class="theme-option"><input type="radio" name="cfwTheme" value="glass"><div class="theme-swatch theme-swatch-glass"></div><div class="theme-text"><div class="theme-title">玻璃</div><div class="theme-sub">毛玻璃，晴空竹屋</div></div></label>'
            + '<label class="theme-option"><input type="radio" name="cfwTheme" value="lumen"><div class="theme-swatch theme-swatch-lumen"></div><div class="theme-text"><div class="theme-title">流光</div><div class="theme-sub">液态玻璃 · 文档式聊天</div></div></label>'
            + '<label class="theme-option" data-nsfw><input type="radio" name="cfwTheme" value="candle"><div class="theme-swatch theme-swatch-candle"></div><div class="theme-text"><div class="theme-title">烛夜私语</div><div class="theme-sub">暗调 · 私享</div></div></label>'
            + "</div>",
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        function syncChecked(): void {
          const cur = (services.themeSvc && services.themeSvc.get && services.themeSvc.get().style) || "minimal";
          dom.all(card, 'input[name="cfwTheme"]').forEach(function (r) {
            r.checked = r.value === cur;
          });
        }
        dom.all(card, 'input[name="cfwTheme"]').forEach(function (r) {
          dom.on(r, "change", function () {
            if (!r.checked) return;
            if (services.themeSvc && services.themeSvc.set) services.themeSvc.set({ style: r.value });
          });
        });
        syncChecked();
        if (services.themeSvc && services.themeSvc.subscribe) services.themeSvc.subscribe(syncChecked);
        return card;
      },
    });
  }

  /**
   * Ambient audio card shell only: the chips and their event wiring live in theme.js
   * `wireAmbientCard()` (the track registry is the single source); this function owns the frame.
   * No data-nsfw — ambient audio is available under every theme.
   */
  function mountAmbientCard(): void {
    deps.copyReady(mountAmbientCardNow);
  }

  function mountAmbientCardNow(): void {
    services.slotRegistry.declareCard({
      id: "ambientCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "ambientCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h2l2-5 3 10 3-7 2 4h6"/></svg>氛围音',
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="ambEnabled"><label for="ambEnabled">启用氛围音</label></div>'
            + '<div class="btn-row"><button class="smallbtn" id="ambStopAll" type="button">全部停止</button></div></div>'
            + '<div class="amb-layer"><div class="amb-layer-head"><span class="amb-layer-name">环境声</span>'
            + '<label class="amb-vol" for="ambVolAmb"><span>音量</span><input type="range" id="ambVolAmb" min="0" max="100" step="1" value="60"><span class="amb-vol-val" id="ambVolAmbLabel">60%</span></label></div>'
            + '<div class="amb-chips" id="ambChipsAmb"></div></div>'
            + '<div class="amb-layer"><div class="amb-layer-head"><span class="amb-layer-name">背景音乐</span>'
            + '<label class="amb-vol" for="ambVolMus"><span>音量</span><input type="range" id="ambVolMus" min="0" max="100" step="1" value="35"><span class="amb-vol-val" id="ambVolMusLabel">35%</span></label></div>'
            + '<div class="amb-chips" id="ambChipsMus"></div></div>',
        });
        host.appendChild(dom.of(shell.card));
        try {
          if (services.themeSvc && services.themeSvc.wireAmbientCard) services.themeSvc.wireAmbientCard();
        } catch (e) { swallow("ui.settings.appearance", e); }
        return shell.card;
      },
    });
  }

  /**
   * App-shell effect level. In the shell (including the desktop shell, which is also
   * `?shell=android`) "smooth first" is the default: index.html's
   * `html.android-app:not(.fx-rich)` overrides drop the blur / mixed layers / always-on animation.
   * Bubble-level blur and shimmer stay off in every level (their cost grows with message count).
   */
  function mountAppFxCard(): void {
    if (!dom.root().classList.contains("android-app")) return;
    deps.copyReady(mountAppFxCardNow);
  }

  function mountAppFxCardNow(): void {
    services.slotRegistry.declareCard({
      id: "appFxCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "appFxCard",
          title: "App 内特效档位",
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="appFxRichToggle"><label for="appFxRichToggle">完整特效（更耗电 / 可能卡顿）</label></div></div>'
            + '<h4 style="margin-top:12px;">内存</h4>'
            + '<div class="rowline"><div class="toggle"><input type="checkbox" id="appMemIdleToggle"><label for="appMemIdleToggle">空闲自动释放内存</label></div></div>',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const sa = services.settingsAppearance;
        // The reflect/listen/write triple is bindToggle's shape; keys and polarity stay on
        // settingsAppearance. A missing service binds nothing rather than throwing.
        services.bindEl.bindToggle(card, "#appFxRichToggle", {
          key: sa ? sa.APP_FX_KEY : "cfw_app_fx_rich_v1",
          read: sa ? function () { return sa.appFxOn(localStorage.getItem(sa.APP_FX_KEY)); } : null,
          write: sa ? function (on: boolean) { localStorage.setItem(sa.APP_FX_KEY, sa.flagValue(on)); } : null,
          fallbackGet: null,
          fallbackSet: null,
          onChange: function (on: boolean) {
            dom.root().classList.toggle("fx-rich", on);
          },
        });
        // Absent means on (the shell is a long-running surface): show checked until the user writes.
        services.bindEl.bindToggle(card, "#appMemIdleToggle", {
          key: sa ? sa.MEM_IDLE_KEY : "cfw_mem_idle_release_v1",
          read: sa ? function () { return sa.memIdleOn(localStorage.getItem(sa.MEM_IDLE_KEY)); } : null,
          write: sa ? function (on: boolean) { localStorage.setItem(sa.MEM_IDLE_KEY, sa.flagValue(on)); } : null,
          fallbackGet: null,
          fallbackSet: null,
          onChange: null,
        });
        return card;
      },
    });
  }

  /**
   * UI language. The bilingual engine is a script pair: /shared/lib/i18n.js plus
   * /shared/core/i18n-dict.js (the dictionary is lazy-loaded only for English), replacing whole
   * rendered text nodes. Model output and user content are never translated. Switching reloads.
   */
  function mountI18nCard(): void {
    deps.copyReady(mountI18nCardNow);
  }

  function mountI18nCardNow(): void {
    services.slotRegistry.declareCard({
      id: "i18nCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "i18nCard",
          title: "界面语言",
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="i18nEnToggle"><label for="i18nEnToggle">English UI</label></div></div>',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const sa = services.settingsAppearance;
        services.bindEl.bindToggle(card, "#i18nEnToggle", {
          key: sa ? sa.UI_LANG_KEY : "cfw_ui_lang_v1",
          read: sa ? function () { return sa.langIsEn(localStorage.getItem(sa.UI_LANG_KEY)); } : null,
          write: sa ? function (on: boolean) { localStorage.setItem(sa.UI_LANG_KEY, sa.langValue(on)); } : null,
          fallbackGet: null,
          fallbackSet: null,
          onChange: function () {
            win.reload();
          },
        });
        return card;
      },
    });
  }

  /**
   * Content panel card: a live inventory of the content services mounted in the right column plus
   * one generic external-source address.
   *
   * The inventory is painted from `window.toolCatalog` — the single build-time parse of
   * `public/tools/<id>/tool.json` that the left rail, the panel tab machine and the mobile shell
   * already consume. Nothing service-specific is written into the card: when the directory is
   * empty the neutral empty state shows, and the "open" action resolves `panelSvc` at click time
   * (the panel mounts later than this card) with a `window.open(href)` fallback.
   *
   * The external address is the one knob the tool directory cannot describe: tool.json has no
   * "external source" field. The row is therefore generic and hidden entirely when the endpoint
   * table has no key for the panel source; it writes the panel host's existing base key, so the
   * panel and this card keep one truth. A change dispatches `panel:config-changed` so panel-host
   * rescans.
   */
  function mountPanelToolsCard(): void {
    deps.copyReady(mountPanelToolsCardNow);
  }

  function mountPanelToolsCardNow(): void {
    services.slotRegistry.declareCard({
      id: "panelToolsCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const viewsApi = services.sandboxViews;
        // The panel endpoint's storage key comes from the one endpoint table; the views port is the
        // fallback for an old boot order. Nothing service-specific is written into the card.
        const externalKey = endpointText(services).key("panel") || (viewsApi ? viewsApi.baseKey : "");
        const shell = services.cardShell.createCardShell({
          id: "panelToolsCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2.4"/><path d="M9 4.5v15"/></svg>内容面板',
          extra: '<div style="margin-top:10px;"><div class="field-label field-label--block">' + deps.t("settings.appearance.panel.listTitle") + '</div>'
            + '<div id="panelToolsList" class="settings-mini-list" style="max-height:none;overflow:visible;"></div>'
            + '<div id="panelToolsEmpty" class="field-hint field-hint--mt8"></div></div>'
            + '<div id="panelExternalBox" style="margin-top:12px;"><div class="field-label field-label--block">' + deps.t("settings.appearance.panel.externalLabel") + '</div>'
            + '<div class="rowline" style="gap:8px;border-top:none;padding-top:4px;"><input type="text" id="panelExternalUrl" maxlength="300" class="field-input field-input--grow" placeholder="' + deps.t("settings.appearance.panel.externalPlaceholder") + '">'
            + '<div class="btn-row"><button class="smallbtn" id="panelExternalUrlSave" type="button">' + deps.t("settings.appearance.panel.save") + '</button><button class="smallbtn danger" id="panelExternalUrlClear" type="button">' + deps.t("settings.appearance.panel.clear") + '</button></div></div>'
            + '<div class="settings-tip"><span>' + deps.t("settings.appearance.panel.externalTip") + '</span></div></div>',
        });
        const card = dom.of(shell.card);
        const q = function (id: string): El | null {
          return dom.of(shell.q(id));
        };
        host.appendChild(card);

        function notify(): void {
          try {
            win.dispatch(new CustomEvent("panel:config-changed"));
          } catch (e) { swallow("ui.settings.appearance", e); }
        }

        // The catalogue is the single directory truth. The panel service is read at paint time when
        // it is already up (capability-gated records that never mounted drop out); a panel that has
        // not mounted yet must not hide rows, because the click path resolves it again.
        let catalog: unknown[] = [];
        try {
          const cat = services.toolCatalog;
          if (cat && typeof cat.entries === "function") catalog = cat.entries();
        } catch (e) { swallow("ui.settings.appearance", e); }
        let panelTools: unknown;
        try {
          const panel = services.panelSvc;
          if (panel && typeof panel.tools === "function") panelTools = panel.tools();
        } catch (e) { swallow("ui.settings.appearance", e); }
        const rows = panelToolRows(catalog, panelTools);
        const list = q("panelToolsList");
        const empty = q("panelToolsEmpty");
        if (list) {
          if (!rows.length) {
            list.hidden = true;
            if (empty) empty.textContent = deps.t("settings.appearance.panel.empty");
          } else {
            if (empty) empty.hidden = true;
            for (let i = 0; i < rows.length; i++) {
              const row = rows[i];
              const btn = dom.make("button");
              btn.type = "button";
              btn.setAttribute("data-tool-id", row.id);
              if (row.desc) btn.title = row.desc;
              const label = dom.make("span");
              label.textContent = row.label;
              const hint = dom.make("small");
              hint.textContent = deps.t("settings.appearance.panel.open");
              btn.appendChild(label);
              btn.appendChild(hint);
              dom.on(btn, "click", function () {
                const panel = services.panelSvc;
                if (panel && typeof panel.openPage === "function") {
                  try {
                    const result: unknown = panel.openPage(row.id);
                    const failed = result !== null && typeof result === "object" && "ok" in result && result.ok === false;
                    if (!failed) {
                      if (typeof panel.expand === "function") panel.expand();
                      return;
                    }
                  } catch (e) { swallow("ui.settings.appearance", e); }
                }
                if (row.href) win.open(row.href);
              });
              list.appendChild(btn);
            }
          }
        }

        // No external-source key: hide the whole block instead of offering a dead field.
        const externalBox = q("panelExternalBox");
        if (!externalKey) {
          if (externalBox) externalBox.hidden = true;
          return card;
        }
        const input = q("panelExternalUrl");
        const save = q("panelExternalUrlSave");
        const clear = q("panelExternalUrlClear");
        if (!input || !save || !clear) return card;
        try {
          input.value = localStorage.getItem(externalKey) || "";
        } catch (e) { swallow("ui.settings.appearance", e); }
        function apply(): void {
          let value = String(input.value || "").trim();
          if (value) {
            const checked = constants.normalizeSandboxBase(value);
            if (!checked || !checked.ok) {
              input.style.borderColor = "#b4553f";
              return;
            }
            value = checked.base;
            input.value = value;
          }
          input.style.borderColor = "";
          try {
            if (value) localStorage.setItem(externalKey, value);
            else localStorage.removeItem(externalKey);
          } catch (e) { swallow("ui.settings.appearance", e); }
          notify();
        }
        dom.on(save, "click", apply);
        dom.on(clear, "click", function () {
          input.value = "";
          input.style.borderColor = "";
          try {
            localStorage.removeItem(externalKey);
          } catch (e) { swallow("ui.settings.appearance", e); }
          notify();
        });
        dom.on(input, "keydown", function (e) {
          if (e.key === "Enter") {
            e.preventDefault();
            apply();
          }
        });
        return card;
      },
    });
  }

  /**
   * Conversation auto-naming. Both switches only write this device's localStorage and the naming
   * module reads the same pair, so this does not depend on __convAutoname having loaded.
   */
  function mountConvAutonameCard(): void {
    deps.copyReady(mountConvAutonameCardNow);
  }

  function mountConvAutonameCardNow(): void {
    services.slotRegistry.declareCard({
      id: "convAutonameCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "convAutonameCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6.5h16M4 12h10M4 17.5h7"/><circle cx="18.5" cy="16.5" r="3"/></svg>会话自动命名',
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="convAutonameToggle"><label for="convAutonameToggle">新对话自动命名（本地即时，零请求）</label></div></div>'
            + '<div class="rowline"><div class="toggle"><input type="checkbox" id="convAutonameAiToggle"><label for="convAutonameAiToggle">首轮回复后用 AI 精炼标题</label></div></div>',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        // Master/sub gating (keys, polarity, disabled gate) lives in
        // services/ui/settings-autoname.ts and shares its keys with conv/autoname.ts.
        // Hand-written on purpose: the master write repaints the sub toggle, which is not the
        // single-control shape bindToggle covers.
        const t = dom.q(card, "#convAutonameToggle");
        const ai = dom.q(card, "#convAutonameAiToggle");
        const pair = services.settingsAutoname.read();
        t.checked = pair.on;
        ai.checked = pair.aiOn;
        ai.disabled = !pair.on;
        dom.on(t, "change", function () {
          const p2 = services.settingsAutoname.writeMaster(!!t.checked);
          ai.checked = p2.aiOn;
          ai.disabled = !p2.on;
        });
        dom.on(ai, "change", function () {
          services.settingsAutoname.writeAi(!!ai.checked);
        });
        return card;
      },
    });
  }

  return {
    mountTopbarCostCard: mountTopbarCostCard,
    mountBackgroundCard: mountBackgroundCard,
    mountThemeCard: mountThemeCard,
    mountAmbientCard: mountAmbientCard,
    mountAppFxCard: mountAppFxCard,
    mountI18nCard: mountI18nCard,
    mountPanelToolsCard: mountPanelToolsCard,
    mountConvAutonameCard: mountConvAutonameCard,
  };
}
