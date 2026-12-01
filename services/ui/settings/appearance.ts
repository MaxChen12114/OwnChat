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
import type { El, SettingsDeps } from "./deps";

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
          desc: '控制顶栏那个实时资金按钮(今日 / 总计)的显示。关闭后剩余按钮(模式切换 / 内置 / 同步 / 设置)自动紧凑排列。<b>仅本设备生效</b>(不进云同步)。',
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="showTopbarCostToggle"><label for="showTopbarCostToggle">显示实时资金按钮（顶栏：今日 / 总计）</label></div></div>',
          tip: '资金数据始终在「高级 → 费用日志」卡里完整可看;关掉顶栏仅减少视觉占用,不影响计费/同步。',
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
    services.slotRegistry.declareCard({
      id: "chatBgCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "chatBgCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M21 16l-5-5L5 20"/></svg>聊天背景图',
          desc: '给聊天区铺一张背景图（覆盖在主题底色上）。<b>仅本设备生效</b>：URL、图片、模糊与位置都不进云同步，换设备需要重新设置。',
          extra: '<div style="margin-top:8px;"><label style="font-size:12px;color:var(--muted);display:block;margin-bottom:4px;">图片 URL</label>'
            + '<div style="display:flex;gap:6px;"><input id="chatBgUrl" type="text" placeholder="https://… 或留空" style="flex:1;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;">'
            + '<button class="smallbtn" id="chatBgUrlApply" type="button">应用</button></div></div>'
            + '<div class="rowline" style="margin-top:10px;gap:6px;"><input type="file" id="chatBgFile" accept="image/*" style="display:none"><button class="smallbtn" id="chatBgPick" type="button">上传本地图片</button><button class="smallbtn danger" id="chatBgClear" type="button">清除背景</button><span id="chatBgStatus" style="font-size:11px;color:var(--muted);"></span></div>'
            + '<div style="margin-top:12px;"><label for="chatBgOpacity" style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin-bottom:4px;"><span>不透明度</span><span id="chatBgOpacityLbl">100%</span></label><input id="chatBgOpacity" type="range" min="0" max="100" step="1" value="100" style="width:100%;"></div>'
            + '<div style="margin-top:8px;"><label for="chatBgBlur" style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin-bottom:4px;"><span>模糊</span><span id="chatBgBlurLbl">0px</span></label><input id="chatBgBlur" type="range" min="0" max="24" step="1" value="0" style="width:100%;"></div>'
            + '<div style="margin-top:8px;"><label for="chatBgPosX" style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin-bottom:4px;"><span>水平位置</span><span id="chatBgPosXLbl">居中</span></label><input id="chatBgPosX" type="range" min="0" max="100" step="1" value="50" style="width:100%;"></div>'
            + '<div style="margin-top:8px;"><label for="chatBgPosY" style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin-bottom:4px;"><span>垂直位置</span><span id="chatBgPosYLbl">居中</span></label><input id="chatBgPosY" type="range" min="0" max="100" step="1" value="50" style="width:100%;"></div>',
          tip: '上传的图片以 base64 存在本机（体积大，不进云同步）；换设备请用 URL。位置滑杆用来挪画面：0% = 靠左/靠上，100% = 靠右/靠下（图片按 cover 铺满，挪动即换露出区域）。背景图只在没有实色底的地方透出来，不影响侧栏与气泡可读性。',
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
          const f = e.target.files && e.target.files[0];
          if (!f) return;
          if (_bg.isOverUploadLimit(f.size)) {
            status("图片超过 4MB，换一张小一点的（base64 会更大）");
            e.target.value = "";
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
          e.target.value = "";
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
    services.slotRegistry.declareCard({
      id: "appearanceThemeCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "appearanceThemeCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg>外观风格',
          desc: '切换整站配色与视觉氛围,四种风格随时切换。<b>仅本设备生效</b>(不进云同步)。',
          extra: '<div class="theme-options">'
            + '<label class="theme-option"><input type="radio" name="cfwTheme" value="minimal"><div class="theme-swatch theme-swatch-minimal"></div><div class="theme-text"><div class="theme-title">极简</div><div class="theme-sub">Notion 风格，日/夜双态</div></div></label>'
            + '<label class="theme-option"><input type="radio" name="cfwTheme" value="glass"><div class="theme-swatch theme-swatch-glass"></div><div class="theme-text"><div class="theme-title">玻璃</div><div class="theme-sub">毛玻璃，晴空竹屋</div></div></label>'
            + '<label class="theme-option"><input type="radio" name="cfwTheme" value="lumen"><div class="theme-swatch theme-swatch-lumen"></div><div class="theme-text"><div class="theme-title">流光</div><div class="theme-sub">液态玻璃 · 文档式聊天</div></div></label>'
            + '<label class="theme-option" data-nsfw><input type="radio" name="cfwTheme" value="candle"><div class="theme-swatch theme-swatch-candle"></div><div class="theme-text"><div class="theme-title">烛夜私语</div><div class="theme-sub">暗调 · 私享</div></div></label>'
            + "</div>",
          tip: "烛夜私语需先解锁才可见,含呼吸光效;极简 / 流光下方会出现日/夜切换。聊天呈现可独立切换:跟随主题 / 气泡 / 文档;流光默认文档,其余主题默认气泡。",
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
    services.slotRegistry.declareCard({
      id: "ambientCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "ambientCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h2l2-5 3 10 3-7 2 4h6"/></svg>氛围音',
          desc: "环境声与背景音乐两条独立音轨,可同时叠加、音量独立,切换带淡入淡出。RP 模式下 Agent 会按剧情自行调用(聊天里说「放点音乐」也会照做)。",
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="ambEnabled"><label for="ambEnabled">启用氛围音</label></div>'
            + '<div class="btns"><button class="smallbtn" id="ambStopAll" type="button">全部停止</button></div></div>'
            + '<div class="amb-layer"><div class="amb-layer-head"><span class="amb-layer-name">环境声</span>'
            + '<label class="amb-vol" for="ambVolAmb"><span>音量</span><input type="range" id="ambVolAmb" min="0" max="100" step="1" value="60"><span class="amb-vol-val" id="ambVolAmbLabel">60%</span></label></div>'
            + '<div class="amb-chips" id="ambChipsAmb"></div></div>'
            + '<div class="amb-layer"><div class="amb-layer-head"><span class="amb-layer-name">背景音乐</span>'
            + '<label class="amb-vol" for="ambVolMus"><span>音量</span><input type="range" id="ambVolMus" min="0" max="100" step="1" value="35"><span class="amb-vol-val" id="ambVolMusLabel">35%</span></label></div>'
            + '<div class="amb-chips" id="ambChipsMus"></div></div>',
          tip: '点标签播放、再点一下停止;高亮的是当前在放的轨。浏览器/手机 WebView 需先点过页面才会出声(自动播放限制)。音源全部为 CC0,来源见 <code>public/assets/ambient/CREDITS.txt</code>。',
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
    services.slotRegistry.declareCard({
      id: "appFxCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "appFxCard",
          title: "App 内特效档位",
          desc: 'App 壳内<b>默认「流畅优先」</b>：关闭毛玻璃模糊、全屏混合层、常驻动画与背景光晕律动，拖动/滚动更跟手、更省电。勾选可换回玻璃 / 烛光的完整观感（代价是耗电与可能的卡顿）。<br>气泡级的磨砂与流光已<b>永久关闭</b>（成本随消息条数增长），不再随本开关恢复。',
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="appFxRichToggle"><label for="appFxRichToggle">完整特效（更耗电 / 可能卡顿）</label></div></div>'
            + '<h4 style="margin-top:12px;">内存</h4>'
            + "<p>壳长时间挂在后台后，页面会持住大量缓存内存（与特效档位关系不大）。开启后：<b>窗口在后台超过 10 分钟</b>且没有发送中/待批/草稿时，自动刷新页面释放内存 —— 聊天记录已落盘，不受影响。</p>"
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
    services.slotRegistry.declareCard({
      id: "i18nCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "i18nCard",
          title: "界面语言",
          desc: "英文界面是<b>运行时翻译插件</b>（beta）：按字典把界面文案替换成英文 —— 模型输出、消息内容、角色名不会被翻译。已覆盖主路径；个别未覆盖的文案仍显示中文，可增量补字典。切换语言会刷新页面。",
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="i18nEnToggle"><label for="i18nEnToggle">English UI（beta，部分文案未覆盖）</label></div></div>',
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
   * Content panel card: the two external URLs of the right-side tab host. The sandbox root key,
   * http(s) validation, path joining and guidance live in services/sandbox/views.ts; this card owns
   * the inputs and the writes. A change dispatches `panel:config-changed` so panel-host rescans.
   */
  function mountPanelToolsCard(): void {
    services.slotRegistry.declareCard({
      id: "panelToolsCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const MAP_KEY = "cfw_panel_map_url_v1";
        const viewsApi = services.sandboxViews;
        const SANDBOX_KEY = viewsApi ? viewsApi.baseKey : "";
        const inputStyle = "flex:1;min-width:0;padding:8px 10px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;";
        // Both URL sections carry their own nested settings-tip, so the tips ride in `extra`
        // verbatim instead of the shell's trailing tip block.
        const shell = services.cardShell.createCardShell({
          id: "panelToolsCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2.4"/><path d="M9 4.5v15"/></svg>内容面板',
          desc: '左栏「工作台」和右栏「+」打开的是<b>同一份目录</b>（public/tools/*/tool.json），标签都在右栏里切。下面两个是外部页面地址，<b>仅本设备生效</b>；留空表示未配置。',
          extra: '<div style="margin-top:10px;"><div style="font-size:12px;color:var(--muted);margin-bottom:6px;">沙盘地址（独立仓）</div>'
            + '<div class="rowline" style="align-items:center;gap:8px;"><input type="text" id="panelSandboxUrl" maxlength="300" placeholder="' + services.endpoints.defaultBase("panel") + '" style="' + inputStyle + '"><button class="smallbtn" id="panelSandboxUrlSave" type="button">保存</button><button class="smallbtn" id="panelSandboxUrlClear" type="button">清除</button></div>'
            + '<div class="settings-tip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.6h.01"/></svg><span>沙盘不在本仓：在沙盘仓库目录执行 <code>cd OwnChat-Sandbox &amp;&amp; npm run dev</code>，默认地址 <code>' + services.endpoints.defaultBase("panel") + '</code>。这里填<b>根地址</b>；「沙盘」标签默认打开星系→行星→地图，配置后另出现「星图」页（3D 飞行页不挂）。手机访问需局域网 IP 或独立部署。</span></div></div>'
            + '<div style="margin-top:14px;"><div style="font-size:12px;color:var(--muted);margin-bottom:6px;">GEO 地图地址（外部源）</div>'
            + '<div class="rowline" style="align-items:center;gap:8px;"><input type="text" id="panelMapUrl" maxlength="300" placeholder="' + services.endpoints.origin("artifacts") + '/map-viewer/" style="' + inputStyle + '"><button class="smallbtn" id="panelMapUrlSave" type="button">保存</button><button class="smallbtn" id="panelMapUrlClear" type="button">清除</button></div>'
            + '<div class="settings-tip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.6h.01"/></svg><span>先启动 GEO-Agent（它的启动器会拉起 8795 / 8796）。未填时右栏不出现 GEO 地图入口——不占位、不显示引导。</span></div></div>',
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
        function bind(inputId: string, saveId: string, clearId: string, key: string, normalize: (value: string) => { ok: boolean; value: string }): void {
          const input = q(inputId);
          const save = q(saveId);
          const clear = q(clearId);
          function apply(): void {
            let v = String(input.value || "").trim();
            if (v) {
              if (!key) {
                input.style.borderColor = "#b4553f";
                return;
              }
              const checked = normalize(v);
              if (!checked || !checked.ok) {
                input.style.borderColor = "#b4553f";
                return;
              }
              input.value = checked.value;
              v = checked.value;
            }
            input.style.borderColor = "";
            try {
              if (v) localStorage.setItem(key, v);
              else localStorage.removeItem(key);
            } catch (e) { swallow("ui.settings.appearance", e); }
            notify();
          }
          input.value = key
            ? (function () {
                try {
                  return localStorage.getItem(key) || "";
                } catch (e) {
                  return "";
                }
              })()
            : "";
          dom.on(save, "click", apply);
          dom.on(clear, "click", function () {
            input.value = "";
            input.style.borderColor = "";
            if (key) {
              try {
                localStorage.removeItem(key);
              } catch (e) { swallow("ui.settings.appearance", e); }
            }
            notify();
          });
          dom.on(input, "keydown", function (e) {
            if (e.key === "Enter") {
              e.preventDefault();
              apply();
            }
          });
        }
        bind("panelSandboxUrl", "panelSandboxUrlSave", "panelSandboxUrlClear", SANDBOX_KEY, function (value) {
          const r = constants.normalizeSandboxBase(value);
          return r && r.ok ? { ok: true, value: r.base } : { ok: false, value: "" };
        });
        bind("panelMapUrl", "panelMapUrlSave", "panelMapUrlClear", MAP_KEY, function (value) {
          return /^https?:\/\//i.test(value) ? { ok: true, value: value } : { ok: false, value: "" };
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
    services.slotRegistry.declareCard({
      id: "convAutonameCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "convAutonameCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6.5h16M4 12h10M4 17.5h7"/><circle cx="18.5" cy="16.5" r="3"/></svg>会话自动命名',
          desc: "新建会话默认叫「新对话」。开启后，发出第一条消息就会用本地规则截取一个短名，首轮回复后再让模型精炼成更贴切的名称。<b>仅本设备生效</b>。",
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="convAutonameToggle"><label for="convAutonameToggle">新对话自动命名（本地即时，零请求）</label></div></div>'
            + '<div class="rowline"><div class="toggle"><input type="checkbox" id="convAutonameAiToggle"><label for="convAutonameAiToggle">首轮回复后用 AI 精炼标题（每个新会话多一次轻量模型调用）</label></div></div>',
          tip: "只作用于名字仍是「新对话」的会话；你手动改过的名字不会被覆盖，「主对话」保持原名，已有历史会话不动。",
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
