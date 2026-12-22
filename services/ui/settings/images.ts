/**
 * Image and speech cards: style, API key, quota counter, portrait base image, prompt cache, local
 * album, the local GPT-SoVITS voice card and the cloud voice card.
 *
 * Verbatim move of tooling/l0/wiring/settings/70-images.js with the dependency seam replaced. The
 * late mounts (image and voice cards run on window `load`, after every service script has loaded)
 * keep their once-only flags in this factory's closure, which is the same lifetime the old
 * module-level flags had.
 * @module services/ui/settings/images
 */
import type { El, SettingsDeps } from "./deps";
import { SETTINGS_PAGE_KEYS, normalizeAutoplay } from "../settings";
import { deepseekPresetReady } from "./deepseek-ready";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The image/voice cards' entries, called from the panel open and the window load listeners. */
export interface ImagesSettings {
  mountImageCards(): void;
  mountVoiceCards(): void;
}

/**
 * Build the image/voice cards.
 * @param deps - platform and service ports resolved by tooling/l0/wiring/settings.js.
 * @returns The late-mount entries.
 */
export function createImagesSettings(deps: SettingsDeps): ImagesSettings {
  const dom = deps.dom;
  const win = deps.win;
  const ui = deps.ui;
  const services = deps.services;

  let _imgCardsMounted = false;
  let _voiceCardsMounted = false;

  function getSlot(): El | null {
    return dom.of(services.slotRegistry.pick("settingsImageSlot"));
  }

  function getVoiceSlot(): El | null {
    return dom.of(services.slotRegistry.pick("settingsVoiceSlot"));
  }

  function mountImageCards(): void {
    if (_imgCardsMounted) return;
    if (!getSlot()) return;
    mountImgStyleCard();
    mountImgKeyCard();
    mountImgQuotaCard();
    // Section headers are plain divs inside the image slot; each is created once.
    (function () {
      const s = getSlot();
      if (s && !dom.byId("imgSecTitle1")) {
        const d = dom.make("div");
        d.id = "imgSecTitle1";
        d.style.cssText = "font-size:11px;font-weight:700;color:var(--muted);letter-spacing:.06em;padding:14px 0 4px;border-top:1px solid rgba(127,127,127,.12);margin-top:4px;";
        d.textContent = "角色立绘";
        s.appendChild(d);
      }
    })();
    mountImgPortraitCard();
    (function () {
      const s = getSlot();
      if (s && !dom.byId("imgSecTitle2")) {
        const d = dom.make("div");
        d.id = "imgSecTitle2";
        d.style.cssText = "font-size:11px;font-weight:700;color:var(--muted);letter-spacing:.06em;padding:14px 0 4px;border-top:1px solid rgba(127,127,127,.12);margin-top:4px;";
        d.textContent = "画廊·缓存";
        s.appendChild(d);
      }
    })();
    mountImgAlbumCard();
    mountImgCacheCard();
    _imgCardsMounted = true;
  }

  function mountVoiceCards(): void {
    if (_voiceCardsMounted) return;
    if (!getVoiceSlot()) return;
    mountCloudTtsCard(); // cloud voice: web and guests can use it, which is why the tab is visible
    mountTtsCard(); // local GPT-SoVITS: desktop shell only
    _voiceCardsMounted = true;
  }

  // The style table is owned by services/image/portrait.ts (portraitSvc.styles()); adding a style
  // there makes both dropdowns grow, with no second copy here.
  function styleOpts(pt: { styles(): Array<{ key: string; label: string }> }): string {
    const rows = pt && pt.styles ? pt.styles() : [];
    return rows
      .map(function (p) {
        return '<option value="' + p.key + '">' + p.label + "</option>";
      })
      .join("");
  }

  function mountImgStyleCard(): void {
    deps.copyReady(mountImgStyleCardNow);
  }

  function mountImgStyleCardNow(): void {
    const pt = services.portraitSvc;
    if (!pt) return;
    services.slotRegistry.declareCard({
      id: "imgStyleCard",
      slotId: "settingsImageSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "imgStyleCard",
          title: "全局画风",
          extra: '<div class="rowline"><label style="font-size:12px;opacity:.6;">画风</label><select id="imgStyleSelect" style="flex:1;padding:8px 10px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;">' + styleOpts(pt) + "</select></div>",
        });
        const card = dom.of(shell.card);
        const first = dom.first(host);
        if (first) host.insertBefore(card, first);
        else host.appendChild(card);
        // The select's reflect/listen/write collapses into bindText (service path only —
        // portraitSvc is guaranteed past the guard above); the cross-card repaint keeps riding the
        // imagestyle:changed event.
        const bound = services.bindEl.bindText(card, "#imgStyleSelect", {
          key: "imgStyleSelect",
          read: function () {
            return pt.getStyle();
          },
          write: function (raw: string) {
            pt.setStyle(raw);
            return raw;
          },
          fallbackGet: null,
          fallbackSet: null,
          onChange: null,
        });
        const sel = bound ? bound.el : null;
        if (sel) {
          win.on("imagestyle:changed", function (e) {
            const v = (e && e.detail && e.detail.style) || pt.getStyle();
            if (sel.value !== v) sel.value = v;
          });
        }
        return card;
      },
    });
  }

  function mountImgKeyCard(): void {
    // The image API key card shares the model-API slot; it yields to the channel UI when that is
    // present (the single-key card is the fallback for an old cached page).
    if (dom.root().dataset.imageChannelsUi === "1") {
      try {
        dom.dispatchDoc(new CustomEvent("cfw:mount-image-channels"));
      } catch (e) { swallow("ui.settings.images", e); }
      return;
    }
    deps.copyReady(mountImgKeyCardNow);
  }

  function mountImgKeyCardNow(): void {
    const slot = dom.of(services.slotRegistry.pick("setModelApiSlot")) || getSlot();
    if (!slot || dom.byId("imgKeyCard")) return;
    if (slot) services.slotRegistry.claim({ cardId: "imgKeyCard", slotId: "setModelApiSlot" });
    const K = "cfw_image_key_v1";
    const card = dom.make("div");
    card.className = "card";
    card.id = "imgKeyCard";
    domSvc.setHtml(card, domSvc.htmlRaw('<h4><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>图像 API Key</h4><div class="rowline"><input type="password" id="imgKeyInput" placeholder="Bearer Token" style="padding:8px 10px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;"></div><div class="rowline"><div class="btn-row btn-row--end"><button class="smallbtn" id="imgKeySave">保存</button><button class="smallbtn danger" id="imgKeyClear">清除</button></div></div><div id="imgKeyStatus" class="field-hint field-hint--mt8"></div>'));
    slot.appendChild(card);
    const inp = dom.byId("imgKeyInput"), sts = dom.byId("imgKeyStatus");
    try {
      inp.value = localStorage.getItem(K) || "";
    } catch (e) { swallow("ui.settings.images", e); }
    function setMsg(): void {
      try {
        sts.textContent = localStorage.getItem(K) ? "已保存 Key" : "未设置 Key";
      } catch (e) { swallow("ui.settings.images", e); }
    }
    setMsg();
    dom.on(dom.byId("imgKeySave"), "click", function () {
      try {
        localStorage.setItem(K, (inp.value || "").trim());
      } catch (e) { swallow("ui.settings.images", e); }
      setMsg();
    });
    dom.on(dom.byId("imgKeyClear"), "click", function () {
      try {
        localStorage.removeItem(K);
      } catch (e) { swallow("ui.settings.images", e); }
      inp.value = "";
      setMsg();
    });
  }

  function mountImgQuotaCard(): void {
    deps.copyReady(mountImgQuotaCardNow);
  }

  function mountImgQuotaCardNow(): void {
    // The quota engine guard stays ahead of the declaration (old code skipped silently when it was
    // absent); the limit input has no mount-time reflect — renderCard paints it — so this is not the
    // bindNumber shape.
    const q = services.imageQuota;
    if (!q) return;
    services.slotRegistry.declareCard({
      id: "imgQuotaCard",
      slotId: "settingsImageSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "imgQuotaCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="2"/><path d="M7 16v-4M12 16V8M17 16v-6"/></svg>图像额度计数',
          extra: '<div id="imgQuotaDisplay" style="margin:6px 0 8px;"></div><div style="height:6px;border-radius:4px;background:rgba(127,127,127,.2);overflow:hidden;margin-bottom:12px;"><div id="imgQuotaBar" style="height:100%;width:0;transition:width .25s;"></div></div><div class="rowline"><label style="font-size:12px;color:var(--muted);">每日额度</label><input type="number" id="imgQuotaLimit" min="1" max="9999" style="width:90px;padding:5px 8px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;"><div class="btn-row"><button class="smallbtn" id="imgQuotaMinus">-1</button><button class="smallbtn" id="imgQuotaPlus">+1</button><button class="smallbtn danger" id="imgQuotaReset">今日归零</button></div></div>',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const lim = dom.byId("imgQuotaLimit");
        if (lim)
          dom.on(lim, "change", function () {
            q.setLimit(lim.value);
          });
        const qp = dom.byId("imgQuotaPlus");
        if (qp)
          dom.on(qp, "click", function () {
            q.add(1);
          });
        const qm = dom.byId("imgQuotaMinus");
        if (qm)
          dom.on(qm, "click", function () {
            q.add(-1);
          });
        const qr = dom.byId("imgQuotaReset");
        if (qr)
          dom.on(qr, "click", function () {
            q.reset();
          });
        if (q.renderCard) q.renderCard();
        return card;
      },
    });
  }

  function mountImgPortraitCard(): void {
    deps.copyReady(mountImgPortraitCardNow);
  }

  function mountImgPortraitCardNow(): void {
    const pt = services.portraitSvc;
    if (!pt) return;
    services.slotRegistry.declareCard({
      id: "imgPortraitCard",
      slotId: "settingsImageSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const opts = styleOpts(pt);
        const shell = services.cardShell.createCardShell({
          id: "imgPortraitCard",
          title: "角色立绘 → 发图基准图",
          extra: '<div id="imgPortraitWho" style="font-size:13px;margin:4px 0;"></div><div class="rowline"><label style="font-size:12px;opacity:.6;">画风</label><select id="imgPortraitStyle" style="flex:1;padding:6px 8px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;">' + opts + '</select></div><div class="rowline"><div class="btn-row btn-row--end"><button class="smallbtn" id="imgPortraitGen">生成立绘</button><button class="smallbtn" id="imgPortraitSet" disabled>设为基准图</button><button class="smallbtn danger" id="imgPortraitClear">清除基准图</button></div></div><div id="imgPortraitStatus" style="font-size:11px;opacity:.6;margin-top:8px;"></div><div id="imgPortraitPreview" style="margin-top:10px;display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap;"></div>',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const genBtn = dom.byId("imgPortraitGen"), setBtn = dom.byId("imgPortraitSet"), delBtn = dom.byId("imgPortraitClear"), status = dom.byId("imgPortraitStatus"), preview = dom.byId("imgPortraitPreview");
        // The style select's reflect/listen/write rides bindText; imagestyle:changed repaints through
        // the bound handle's element, as in the style card.
        const bound = services.bindEl.bindText(card, "#imgPortraitStyle", {
          key: "imgPortraitStyle",
          read: function () {
            return pt.getStyle();
          },
          write: function (raw: string) {
            pt.setStyle(raw);
            return raw;
          },
          fallbackGet: null,
          fallbackSet: null,
          onChange: null,
        });
        const sel = bound ? bound.el : null;
        if (sel) {
          win.on("imagestyle:changed", function (e) {
            const v = (e && e.detail && e.detail.style) || pt.getStyle();
            if (sel.value !== v) sel.value = v;
          });
        }
        function setMsg(t: string): void {
          if (status) status.textContent = t || "";
        }
        function activeCard(): { id?: string; name?: string; icon?: string } | null {
          try {
            return services.characterSvc && services.characterSvc.getActiveCard && services.characterSvc.getActiveCard();
          } catch (e) {
            return null;
          }
        }
        function refreshWho(): void {
          const who = dom.byId("imgPortraitWho"), c = activeCard();
          if (who)
            domSvc.setHtml(
              who,
              c
                ? domSvc.html`当前角色：<b>${(c.icon ? c.icon + " " : "") + (c.name || "(未命名)")}</b>`
                : domSvc.htmlRaw('<span style="color:#e5484d;">未选择角色卡 — 先去左侧「角色卡」选一个</span>'),
            );
          try {
            if (services.chatImageSvc && services.chatImageSvc.getBaseImage && c) {
              Promise.resolve(services.chatImageSvc.getBaseImage({ characterId: c.id || "default" }))
                .then(function (b) {
                  if (b && preview && !dom.q(preview, "[data-gen]"))
                    domSvc.setHtml(
                      preview,
                      domSvc.el(
                        "div",
                        { style: "text-align:center;" },
                        domSvc.el("img", { attrs: { src: b }, style: "max-width:140px;border-radius:8px;display:block;" }),
                        domSvc.el("div", { style: "font-size:11px;opacity:.6;margin-top:4px;" }, "当前基准图"),
                      ),
                    );
                })
                .catch(function () {});
            }
          } catch (e) { swallow("ui.settings.images", e); }
        }
        if (genBtn)
          dom.on(genBtn, "click", async function () {
            genBtn.disabled = true;
            setMsg("生成中…（约 10-30 秒）");
            try {
              const r = await pt.generateForActive();
              if (preview)
                domSvc.setHtml(
                  preview,
                  domSvc.el(
                    "div",
                    { style: "text-align:center;" },
                    domSvc.el("img", { data: { gen: "1" }, attrs: { src: r.url }, style: "max-width:160px;border-radius:8px;display:block;" }),
                    domSvc.el("div", { style: "font-size:11px;opacity:.6;margin-top:4px;" }, "新立绘：" + (r.name || "")),
                  ),
                );
              if (setBtn) setBtn.disabled = false;
              setMsg("生成完成，点「设为基准图」锁定。");
            } catch (e) {
              setMsg("错误：" + ((e && e.message) || e));
            }
            genBtn.disabled = false;
          });
        if (setBtn)
          dom.on(setBtn, "click", async function () {
            setBtn.disabled = true;
            setMsg("保存基准图中…");
            try {
              await pt.setAsBase();
              setMsg("已设为当前角色的发图基准图。");
            } catch (e) {
              setMsg("错误：" + ((e && e.message) || e));
              setBtn.disabled = false;
            }
          });
        if (delBtn)
          dom.on(delBtn, "click", async function () {
            if (!(services.chatImageSvc && services.chatImageSvc.clearBaseImage)) {
              setMsg("发图模块未就绪");
              return;
            }
            if (!(await ui.confirm("清除当前角色的发图基准图？", { title: "清除基准图", okText: "清除", danger: true }))) return;
            const c = activeCard();
            delBtn.disabled = true;
            setMsg("清除中…");
            try {
              await services.chatImageSvc.clearBaseImage({ characterId: (c && c.id) || "default" });
              if (preview) domSvc.clear(preview);
              if (setBtn) setBtn.disabled = true;
              setMsg("已清除。");
            } catch (e) {
              setMsg("错误：" + ((e && e.message) || e));
            }
            delBtn.disabled = false;
          });
        refreshWho();
        win.on("character:changed", refreshWho);
        return card;
      },
    });
  }

  function mountImgCacheCard(): void {
    deps.copyReady(mountImgCacheCardNow);
  }

  function mountImgCacheCardNow(): void {
    const cache = services.imageCache;
    if (!cache) return;
    services.slotRegistry.declareCard({
      id: "imgCacheCard",
      slotId: "settingsImageSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "imgCacheCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>提示词缓存去重',
          extra: '<label class="rowline" style="cursor:pointer;"><input type="checkbox" id="imgCacheToggle"><span>启用缓存去重</span></label><div id="imgCacheStats" style="font-size:12px;opacity:.75;margin-top:8px;"></div><div class="rowline"><div class="btn-row btn-row--end"><button class="smallbtn danger" id="imgCacheClear">清空缓存</button></div></div>',
        });
        const card = dom.of(shell.card);
        const q = function (id: string): El | null {
          return dom.of(shell.q(id));
        };
        host.appendChild(card);
        // The toggle collapses into bindToggle; the imagecache:changed repaint goes through the
        // handle's refresh(), which re-reads the same isEnabled() the old refresh wrote into checked.
        const tog = services.bindEl.bindToggle(card, "#imgCacheToggle", {
          key: "imgCacheToggle",
          read: function () {
            return cache.isEnabled();
          },
          write: function (on: boolean) {
            cache.setEnabled(on);
          },
          fallbackGet: null,
          fallbackSet: null,
          onChange: null,
        });
        const clr = q("imgCacheClear"), st = q("imgCacheStats");
        function refresh(): void {
          if (tog) tog.refresh();
          if (st) {
            const s = cache.stats();
            st.textContent = "已缓存 " + s.count + " 条，累计省下 " + s.saved + " 次生成";
          }
        }
        if (clr) dom.on(clr, "click", function () {
          cache.clear();
        });
        win.on("imagecache:changed", refresh);
        refresh();
        return card;
      },
    });
  }

  function mountImgAlbumCard(): void {
    deps.copyReady(mountImgAlbumCardNow);
  }

  function mountImgAlbumCardNow(): void {
    const album = services.imageAlbumSvc;
    if (!album) return;
    services.slotRegistry.declareCard({
      id: "imgAlbumCard",
      slotId: "settingsImageSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "imgAlbumCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.2"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="M4 17.5l5-5 3.2 3.2 3.2-3.8 4.1 5"/></svg>本地画廊',
          extra: '<div id="imgAlbumStat" style="font-size:12px;opacity:.75;margin:6px 0;"></div><div class="rowline"><div class="btn-row btn-row--end"><button class="smallbtn" id="imgAlbumOpen">打开画廊</button><button class="smallbtn danger" id="imgAlbumClear">清空</button></div></div>',
        });
        const q = function (id: string): El | null {
          return dom.of(shell.q(id));
        };
        host.appendChild(dom.of(shell.card));
        const stat = q("imgAlbumStat");
        function refresh(): void {
          album.list().then(function (a) {
            if (stat) stat.textContent = "已收藏 " + a.length + " 张";
          });
        }
        const ob = q("imgAlbumOpen");
        if (ob)
          dom.on(ob, "click", function () {
            album.open();
          });
        const cb = q("imgAlbumClear");
        if (cb)
          dom.on(cb, "click", async function () {
            if (await ui.confirm("清空本地画廊？", { title: "清空画廊", okText: "清空", danger: true })) album.clear();
          });
        win.on("imagealbum:changed", refresh);
        refresh();
        return dom.of(shell.card);
      },
    });
  }

  function mountTtsCard(): void {
    if (!services.tauriSvc || !services.tauriSvc.has()) return;
    const slot = getVoiceSlot();
    if (!slot || dom.byId("omniTtsCard")) return; // local GPT-SoVITS is a local service, not an API: voice tab
    const tts = services.omniTtsSvc;
    if (!tts) return;
    const c = tts.cfg();
    const LR = "cfw_tts_ref_audio_v1", LP = "cfw_tts_prompt_text_v1", LA = "cfw_tts_autoplay_v1", LSPD = "cfw_tts_speed_v1";
    function lsSet(k: string, v: string): void {
      try {
        localStorage.setItem(k, v);
      } catch (e) { swallow("ui.settings.images", e); }
    }
    const card = dom.make("div");
    card.className = "card";
    card.id = "omniTtsCard";
    domSvc.setHtml(card, domSvc.htmlRaw('<h4><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>本地语音</h4><div style="margin-top:8px;"><label style="font-size:12px;color:var(--muted);display:block;margin-bottom:4px;">参考音频完整路径 (.wav)</label><div class="btn-row"><input id="omniTtsRef" type="text" style="flex:1;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;"><button class="smallbtn" id="omniTtsRefPick" type="button">选择…</button></div></div><div style="margin-top:10px;"><label style="font-size:12px;color:var(--muted);display:block;margin-bottom:4px;">参考音频对应文字 (可留空)</label><input id="omniTtsPrompt" type="text" style="width:100%;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;"></div><div style="margin-top:10px;"><label for="omniTtsSpeed" style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin-bottom:4px;"><span>语速</span><span id="omniTtsSpeedLabel" style="font-variant-numeric:tabular-nums;">1.00×</span></label><input id="omniTtsSpeed" type="range" min="0.5" max="1.5" step="0.05" value="1" style="width:100%;"><div class="field-hint field-hint--mt4"></div></div><div class="rowline" style="margin-top:10px;"><div class="toggle"><input type="checkbox" id="omniTtsAuto"><label for="omniTtsAuto">自动朗读每条 AI 回复(默认关)</label></div><div class="btn-row"><button class="smallbtn" id="omniTtsTest" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 4.9v14.2L19.5 12z"/></svg>试听</button></div></div><div style="margin-top:12px;border-top:1px solid rgba(127,127,127,.12);padding-top:10px;"><label style="font-size:12px;color:var(--muted);display:block;margin-bottom:4px;">音色模型（底模，扫描热切，免重启）</label><div class="rowline"><select id="omniTtsScanSovits" style="flex:1;padding:6px 8px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:12px;"><option value="">SoVITS(.pth) — 点扫描列出</option></select><select id="omniTtsScanGpt" style="flex:1;padding:6px 8px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:12px;"><option value="">GPT(.ckpt) — 可选</option></select></div><div class="rowline"><div class="btn-spacer field-hint"></div><div class="btn-row"><button class="smallbtn" id="omniTtsScan" type="button">扫描已装</button><button class="smallbtn" id="omniTtsScanApply" type="button">应用所选</button></div></div></div><div style="margin-top:12px;border-top:1px solid rgba(127,127,127,.12);padding-top:10px;"><label style="font-size:12px;color:var(--muted);display:block;margin-bottom:4px;">稳定音色 / 多参考（可选）</label><div id="omniTtsAuxList" class="row-stack"></div><div class="rowline"><input id="omniTtsAuxInput" type="text" placeholder="参考音频 .wav 路径" style="flex:1;min-width:0;padding:6px 8px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:12px;"><div class="btn-row"><button class="smallbtn" id="omniTtsAuxPick" type="button">选择文件(可多选)</button><button class="smallbtn" id="omniTtsAuxAdd" type="button">＋ 添加</button><button class="smallbtn danger" id="omniTtsAuxClear" type="button">清空全部</button></div></div><div class="field-hint field-hint--mt6"></div></div><div id="omniTtsStatus" class="field-hint field-hint--mt8"></div>'));
    slot.appendChild(card);
    const refEl = dom.q(card, "#omniTtsRef"), promptEl = dom.q(card, "#omniTtsPrompt"), autoEl = dom.q(card, "#omniTtsAuto");
    refEl.value = c.refAudioPath;
    promptEl.value = c.promptText;
    autoEl.checked = c.autoplay;
    const speedEl = dom.q(card, "#omniTtsSpeed"), speedLb = dom.q(card, "#omniTtsSpeedLabel");
    if (speedEl) {
      let sv = parseFloat(localStorage.getItem(LSPD) || "1");
      if (!(sv >= 0.5 && sv <= 1.5)) sv = 1;
      speedEl.value = String(sv);
      if (speedLb) speedLb.textContent = sv.toFixed(2) + "×";
      dom.on(speedEl, "input", function () {
        const v = parseFloat(speedEl.value) || 1;
        if (speedLb) speedLb.textContent = v.toFixed(2) + "×";
        lsSet(LSPD, String(v));
      });
    }
    async function renderStatus(): Promise<void> {
      const s = dom.q(card, "#omniTtsStatus");
      if (!s) return;
      const cc = tts.cfg();
      // The port decides: whether the service was started from the tray or by double-clicking a
      // .bat, a listening 9880 means running.
      const alive = tts.probeService ? await tts.probeService() : cc.serviceRunning === true;
      s.textContent = alive ? "✓ 语音服务运行中（端口 " + cc.port + (cc.ttsDir ? "，" + cc.ttsDir : "") : "● 语音服务未启动 — 双击你的启动 .bat 或托盘「语音启动服务」,等控制台出现 Uvicorn running";
    }
    renderStatus();
    dom.on(refEl, "change", function () {
      lsSet(LR, refEl.value.trim());
    });
    dom.on(promptEl, "change", function () {
      lsSet(LP, promptEl.value.trim());
    });
    dom.on(autoEl, "change", function () {
      lsSet(LA, autoEl.checked ? "1" : "0");
    });
    // "Choose…" opens the native tts_pick_file dialog; an old .exe without the command says so and
    // falls back to pasting the path.
    const refPick = dom.q(card, "#omniTtsRefPick");
    if (refPick)
      dom.on(refPick, "click", async function () {
        if (typeof tts.pickFile !== "function") {
          alert("当前运行的桌面版较旧,没有文件选择框命令(tts_pick_file)— 强刷页面并更新到新版后即可;暂时请直接粘贴 .wav 完整路径");
          return;
        }
        const p = await tts.pickFile();
        if (p) {
          refEl.value = p;
          lsSet(LR, p);
          const s = dom.q(card, "#omniTtsStatus");
          if (s) s.textContent = "已选参考音频:" + p;
        }
      });
    dom.on(dom.q(card, "#omniTtsTest"), "click", async function () {
      lsSet(LR, refEl.value.trim());
      lsSet(LP, promptEl.value.trim());
      const s = dom.q(card, "#omniTtsStatus");
      if (!refEl.value.trim()) {
        alert("先填(或用「选择…」选)参考音频 .wav 完整路径,再点试听。");
        return;
      }
      await tts.refreshNativeCfg();
      renderStatus();
      // Synthesize one utterance: do not rely on "did the App start the service" — a .bat-started
      // service has no child process, but a listening port can synthesize. Report the real result.
      if (s) s.textContent = "合成中…(首次要加载模型,十几秒~一两分钟)";
      tts.stop();
      let blob: Blob | null = null, synthErr = null;
      try {
        blob = await tts.synthWith({ text: "你好呀，现在能听到我说话了吗？" });
      } catch (e) {
        synthErr = e;
      }
      if (!blob) {
        const port = tts.cfg().port;
        if (s) s.textContent = "";
        if (synthErr && /返回\s*4\d\d/.test(String((synthErr && synthErr.message) || ""))) {
          // The service is up but api_v2 rejected the request (most often the selected base model
          // does not match the GPT-SoVITS core version). Show the raw error instead of sending the
          // user to the console.
          alert("GPT-SoVITS 收到请求但合成失败了 —— 多半是当前所选底模和你的 GPT-SoVITS 核心版本不兼容(换回匹配的 .pth + .ckpt,或升级 GPT-SoVITS 核心再试)。\n\napi_v2 原始报错:\n" + String(synthErr.message) + "\n\n(同样的红字也会打印在你的 api_v2 控制台窗口里)");
        } else {
          alert("试听没出声 —— 八成是 GPT-SoVITS 服务还没起来(端口 " + port + " 连不上),或参考音频路径不对。\n\n1) 确认你的 api_v2 窗口里已经出现 Uvicorn running on http://127.0.0.1:" + port + "(双击你的 .bat 或托盘「语音启动服务」都行),起来之后再点试听;\n2) 若服务已在跑还是没声:多半是「参考音频」填的路径不对(必须是真实存在的 .wav 完整路径),或所选底模没加载成功。");
        }
        return;
      }
      // Getting audio bytes is not the same as hearing it: play and wait for the result. playBlob
      // falls back to Web Audio when <audio> cannot play, and only both failing is reported.
      if (s) s.textContent = "✓ 合成成功，播放中…";
      try {
        await tts.enqueuePlay(blob);
        if (s) s.textContent = "✓ 合成并播放完成(若没听到:检查系统音量/输出设备,或换底模/参考音再试)";
      } catch (e) {
        if (s) s.textContent = "";
        alert("音频已经合成出来了,但这台设备的网页层没把它播出来(WebView 播放被拒或解码失败)。\n\n排查:\n1) 系统没静音、输出设备正常;\n2) Ctrl+Shift+R 强刷页面后重试(已加 Web Audio 兜底播放);\n3) 仍无声:把 F12 控制台里 [TTS] 开头的红字发我。\n\n(" + ((e && e.message) || e) + ")");
      }
    });
    // Stable voice / multi-reference: manage the auxiliary reference list (synthWith carries
    // aux_ref_audio_paths automatically).
    const auxListEl = dom.q(card, "#omniTtsAuxList"), auxInput = dom.q(card, "#omniTtsAuxInput"), auxAdd = dom.q(card, "#omniTtsAuxAdd"), auxPick = dom.q(card, "#omniTtsAuxPick"), auxClear = dom.q(card, "#omniTtsAuxClear");
    function renderAux(): void {
      if (!auxListEl) return;
      const list = (tts.getAuxRefs && tts.getAuxRefs()) || [];
      if (!list.length) {
        domSvc.setHtml(auxListEl, domSvc.htmlRaw('<div class="field-hint">（未加辅助参考，只用单条主参考）</div>'));
        return;
      }
      domSvc.clear(auxListEl);
      list.forEach(function (p, idx) {
        const row = dom.make("div");
        row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;";
        const span = dom.make("span");
        span.style.cssText = "flex:1;word-break:break-all;color:var(--muted);";
        span.textContent = p;
        const del = dom.make("button");
        del.className = "smallbtn danger";
        del.type = "button";
        del.textContent = "删除";
        dom.on(del, "click", function () {
          const l = (tts.getAuxRefs && tts.getAuxRefs()) || [];
          l.splice(idx, 1);
          tts.setAuxRefs(l);
          renderAux();
        });
        row.appendChild(span);
        row.appendChild(del);
        auxListEl.appendChild(row);
      });
    }
    renderAux();
    // One entry point for auxiliary references: validate .wav + dedupe → store → repaint. Both the
    // file picker and the manual input go through it; an array (multi-pick) or a string (manual,
    // split on ; | newlines) is accepted.
    function addAux(v: unknown): boolean {
      const raw = Array.isArray(v) ? v : String(v == null ? "" : v).split(/[\r\n;|]+/);
      const cands = raw
        .map(function (x) {
          return (x || "").trim();
        })
        .filter(function (x) {
          return x;
        });
      if (!cands.length) {
        alert("先用「选择文件」选(可多选),或在输入框手填 .wav 路径(多条用 ; 或 | 分隔),再点添加");
        return false;
      }
      const l = (tts.getAuxRefs && tts.getAuxRefs()) || [];
      let added = 0, dup = 0, bad = 0;
      cands.forEach(function (p) {
        if (!/\.wav$/i.test(p)) {
          bad++;
          return;
        }
        if (l.indexOf(p) >= 0) {
          dup++;
          return;
        }
        l.push(p);
        added++;
      });
      if (added) {
        tts.setAuxRefs(l);
        renderAux();
      }
      const s = dom.q(card, "#omniTtsStatus");
      if (s) s.textContent = "已加 " + added + " 条辅助参考" + (dup ? "，跳过 " + dup + " 条重复" : "") + (bad ? "，忽略 " + bad + " 条非 .wav" : "") + (added ? " — 合成时与主参考一起融合稳定音色" : "");
      if (!added && bad && !dup) alert("辅助参考必须是具体的 .wav 文件路径(不能是文件夹)");
      return added > 0;
    }
    // "Choose files" picks .wav through the native dialog and inserts them directly; an old .exe
    // without tts_pick_file says so and falls back to manual paths.
    if (auxPick)
      dom.on(auxPick, "click", async function () {
        if (typeof tts.pickFiles !== "function" && typeof tts.pickFile !== "function") {
          alert("当前运行的桌面版较旧,没有文件选择框命令 — 强刷页面并更新到新版后即可;暂时请直接粘贴 .wav 完整路径");
          return;
        }
        // Multi-select: pickFiles returns several at once; on an old .exe without tts_pick_files it
        // falls back to a single pick internally, and the pickFile-only fallback covers older tts.js.
        const ps = typeof tts.pickFiles === "function" ? await tts.pickFiles() : await tts.pickFile().then(function (p) {
          return p ? [p] : [];
        });
        if (ps && ps.length && addAux(ps)) auxInput.value = "";
      });
    // "Add" inserts the manual/pasted paths from the input (picking files already inserted them).
    if (auxAdd)
      dom.on(auxAdd, "click", function () {
        if (addAux(auxInput.value)) auxInput.value = "";
      });
    // "Clear all" removes every auxiliary reference in one go (the main reference is untouched).
    if (auxClear)
      dom.on(auxClear, "click", function () {
        const l = (tts.getAuxRefs && tts.getAuxRefs()) || [];
        const s = dom.q(card, "#omniTtsStatus");
        if (!l.length) {
          if (s) s.textContent = "辅助参考本来就是空的,无需清空";
          return;
        }
        if (!confirm("确定清空全部 " + l.length + " 条辅助参考吗?\n\n只清辅助参考列表,主参考音不受影响\n纯本地操作,清错了重新添加即可")) return;
        tts.setAuxRefs([]);
        renderAux();
        if (s) s.textContent = "已清空全部辅助参考(原 " + l.length + " 条)";
      });
    // Scan installed base models (WebUI-like list): the native tts_list_models walks
    // GPT_weights*/SoVITS_weights*.
    const scanSovits = dom.q(card, "#omniTtsScanSovits"), scanGpt = dom.q(card, "#omniTtsScanGpt");
    const scanBtn = dom.q(card, "#omniTtsScan"), scanApply = dom.q(card, "#omniTtsScanApply");
    function fillScan(sel: El | null, arr: string[] | undefined, label: string): void {
      if (!sel) return;
      const options = domSvc.frag(domSvc.el("option", { attrs: { value: "" } }, label));
      for (let i = 0; i < (arr || []).length; i++) {
        const v = arr[i];
        options.appendChild(domSvc.el("option", { attrs: { value: v } }, v));
      }
      domSvc.setHtml(sel, options);
    }
    // Show the last selected base model (switchWeights stores it), even before "scan": that is what
    // makes it feel remembered. The runtime re-applies it on the first synthesis.
    function preselect(sel: El | null, val: string): void {
      if (!sel || !val) return;
      let has = false;
      for (let i = 0; i < sel.options.length; i++) {
        if (sel.options[i].value === val) {
          has = true;
          break;
        }
      }
      if (!has) {
        const o = dom.make("option");
        o.value = val;
        o.textContent = val;
        sel.appendChild(o);
      }
      sel.value = val;
    }
    const savedW = (tts.getCurrentWeights && tts.getCurrentWeights()) || { sovits: "", gpt: "" };
    preselect(scanSovits, savedW.sovits);
    preselect(scanGpt, savedW.gpt);
    if (savedW.sovits) {
      const _ss = dom.q(card, "#omniTtsStatus");
      if (_ss && !_ss.textContent) _ss.textContent = "上次已切底模:" + savedW.sovits + (savedW.gpt ? " + " + savedW.gpt : "") + "(重启后首次合成会自动切回)";
    }
    if (scanBtn)
      dom.on(scanBtn, "click", async function () {
        const s = dom.q(card, "#omniTtsStatus");
        if (s) s.textContent = "扫描中…";
        const r = (tts.listInstalledModels && (await tts.listInstalledModels())) || { gpt: [], sovits: [] };
        if (r.error) {
          if (s) s.textContent = "扫描失败:" + r.error + "(先在托盘设好并启动 GPT-SoVITS 文件夹)";
          return;
        }
        fillScan(scanSovits, r.sovits, "SoVITS(.pth)，共 " + (r.sovits || []).length + " 个,选一个");
        fillScan(scanGpt, r.gpt, "GPT(.ckpt)（可选），共 " + (r.gpt || []).length + " 个");
        const sw = (tts.getCurrentWeights && tts.getCurrentWeights()) || { sovits: "", gpt: "" };
        preselect(scanSovits, sw.sovits);
        preselect(scanGpt, sw.gpt);
        if (s) s.textContent = "扫到 SoVITS " + (r.sovits || []).length + " 个 / GPT " + (r.gpt || []).length + " 个 — 选好点「应用所选」热切" + (sw.sovits ? "(已自动选回上次:" + sw.sovits + ")" : "");
      });
    if (scanApply)
      dom.on(scanApply, "click", async function () {
        const sovits = scanSovits && scanSovits.value, gpt = scanGpt && scanGpt.value, s = dom.q(card, "#omniTtsStatus");
        if (!sovits && !gpt) {
          alert("先点「扫描已装」再选一个 SoVITS(.pth)(GPT 可选)");
          return;
        }
        if (s) s.textContent = "切换中…";
        const r = await tts.switchWeights({ sovits: sovits, gpt: gpt });
        if (s) s.textContent = r && r.ok ? "✓ 已切到所选权重，热生效,无需重启" : "切换失败:" + ((r && r.reason) || "未知");
      });
  }

  /**
   * Cloud voice card: the worker's /api/tts (the key lives only in env), so the web build and guests
   * can use it — that is why the tab is not shell-only.
   */
  function mountCloudTtsCard(): void {
    deps.copyReady(mountCloudTtsCardNow);
  }

  function mountCloudTtsCardNow(): void {
    const cloud = services.cloudTtsSvc;
    if (!cloud) return;
    services.slotRegistry.declareCard({
      id: "cloudTtsCard",
      slotId: "settingsVoiceSlot",
      build: function (slot) {
        const host = dom.of(slot);
        // Server-side DeepSeek readiness: the one helper shared with the kit card. Recomputed on
        // every registry change below, so a late refreshPresets() flips the card instead of
        // leaving it stuck on the boot-time answer.
        let ready = deepseekPresetReady(services.providersSvc);
        let c = cloud.cfg();
        // The six rules live in styles.css under the [data-card="cloudTtsCard"] scope.
        const shell = services.cardShell.createCardShell({
          id: "cloudTtsCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/></svg>云端语音',
          extra: '<div id="cloudTtsWarn" class="settings-warn" style="display:none;"><span>服务端未配置 DEEPSEEK_API_KEY，云端语音不可用；部署侧执行 wrangler secret put DEEPSEEK_API_KEY 后刷新本页。</span></div>'
            + '<div class="ds-kit-sec"><div class="ds-kit-hd">朗读引擎'
            + '<div class="ui-seg" role="group" aria-label="朗读引擎"><button type="button" class="ui-seg-item" data-engine="off">不朗读</button><button type="button" class="ui-seg-item" data-engine="cloud">云端</button><button type="button" class="ui-seg-item" data-engine="local">本地</button></div></div>'
            + '<div id="dsKitTtsOpts" style="margin-top:8px;"><div class="rowline"><div class="toggle"><input type="checkbox" id="cloudTtsAuto"><label for="cloudTtsAuto">自动朗读每条 AI 回复</label></div>'
            + '<div class="btn-row"><select id="cloudTtsVoice" style="padding:6px 8px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:12px;">'
            + '<option value="stella">stella · 女声</option><option value="tide">tide · 男声</option></select>'
            + '<button class="smallbtn" id="cloudTtsTest" type="button">试听</button></div></div></div></div>'
            // Browser dictation, not a server ASR: same key as the kit card, and the hint says so.
            + '<div class="rowline"><label class="field-label" for="cloudVoiceInput">语音识别（浏览器听写）</label><div class="toggle"><input type="checkbox" id="cloudVoiceInput"></div><span id="cloudVoiceInputHint" class="field-hint field-hint--full">浏览器内置听写，免费、不耗 API；关闭后聊天输入框的麦克风会隐藏。</span></div>'
            + '<div id="cloudTtsStatus" class="field-hint field-hint--mt8"></div>'
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const auto = dom.q(card, "#cloudTtsAuto"), voice = dom.q(card, "#cloudTtsVoice"), test = dom.q(card, "#cloudTtsTest"), st = dom.q(card, "#cloudTtsStatus");
        const asr = dom.q(card, "#cloudVoiceInput"), asrHint = dom.q(card, "#cloudVoiceInputHint");
        const warn = dom.q(card, "#cloudTtsWarn");
        function status(msg: string): void {
          if (st) st.textContent = msg || "";
        }
        function localAvailable(): boolean {
          // The local GPT-SoVITS engine is desktop-only (mountTtsCard gates on the same probe).
          // On web / phone the local autoplay key can still be present (left over or copied from
          // another build); without this gate the card would claim the unavailable local engine.
          return !!(services.tauriSvc && services.tauriSvc.has());
        }
        function localOn(): boolean {
          if (!localAvailable()) return false;
          try {
            return normalizeAutoplay(localStorage.getItem(SETTINGS_PAGE_KEYS.autoplay));
          } catch (e) {
            return false;
          }
        }
        function localSet(on: boolean): void {
          try {
            localStorage.setItem(SETTINGS_PAGE_KEYS.autoplay, on ? "1" : "0");
          } catch (e) { swallow("ui.settings.images", e); }
        }
        function currentEngine(): string {
          return c.enabled ? "cloud" : localAvailable() && localOn() ? "local" : "off";
        }
        function paintEngine(): void {
          const eng = currentEngine();
          const localOk = localAvailable();
          const btns = dom.all(card, ".ui-seg-item");
          for (let j = 0; j < btns.length; j++) {
            const b = btns[j];
            const engine = b.getAttribute("data-engine");
            if (engine === "local") b.style.display = localOk ? "" : "none";
            const on = engine === eng;
            b.classList.toggle("active", on);
            b.setAttribute("aria-pressed", on ? "true" : "false");
            if (engine === "cloud") {
              // Readiness flips at runtime (providersSvc refresh); re-enable when it arrives.
              b.disabled = !ready;
              b.style.opacity = ready ? "" : ".4";
              b.style.cursor = ready ? "" : "not-allowed";
            }
          }
          const opts = dom.q(card, "#dsKitTtsOpts");
          if (opts) opts.style.display = eng === "cloud" ? "" : "none";
          if (auto) {
            auto.checked = c.enabled;
            auto.disabled = !ready;
          }
          if (voice) voice.disabled = !ready;
          if (test) test.disabled = !ready;
          if (warn) warn.style.display = ready ? "none" : "";
        }
        /** Recompute the shared DeepSeek readiness answer; repaint only when it changed. */
        function refreshReady(): void {
          const next = deepseekPresetReady(services.providersSvc);
          if (next === ready) return;
          ready = next;
          paintEngine();
          paintAsr();
        }
        // Browser dictation (ASR) is not part of the TTS engine: it has its own key, shared with the
        // DeepSeek kit card, and only controls whether the composer shows the microphone.
        const ASR_HINT = "浏览器内置听写，免费、不耗 API；关闭后聊天输入框的麦克风会隐藏。";
        const ASR_UNSUPPORTED = "当前浏览器不支持语音识别，聊天麦克风不会出现。";
        function asrState(): { on: boolean; usable: boolean } {
          try {
            const svc = services.settingsVoiceInput;
            if (!svc) return { on: false, usable: false };
            return { on: svc.read() !== false, usable: svc.supported() !== false };
          } catch (e) {
            return { on: false, usable: false };
          }
        }
        function paintAsr(): void {
          const s = asrState();
          if (asr) {
            // Display-only mirror of the kit card: an unsupported browser must show the switch
            // unchecked (not "checked but disabled"), while the stored key stays default-on so a
            // supported browser still gets the microphone.
            asr.checked = s.usable && s.on;
            asr.disabled = !s.usable;
          }
          if (asrHint) asrHint.textContent = s.usable ? ASR_HINT : ASR_UNSUPPORTED;
        }
        /** One cross-card broadcast after every write; the kit card mirrors these switches. */
        function broadcast(): void {
          try {
            win.dispatch(new CustomEvent("cfw:external-settings"));
          } catch (e) { swallow("ui.settings.images", e); }
        }
        const segs = dom.all(card, ".ui-seg-item");
        for (let k = 0; k < segs.length; k++) {
          const b = segs[k];
          dom.on(b, "click", function () {
            if (b.disabled) return;
            const eng = b.getAttribute("data-engine");
            if (eng === "local" && !localAvailable()) return;
            cloud.setEnabled(eng === "cloud");
            localSet(eng === "local");
            c = cloud.cfg();
            paintEngine();
            paintAsr();
            status(eng === "cloud" ? "已切到云端语音" : eng === "local" ? "已切到本地语音（桌面版需启动 GPT-SoVITS）" : "朗读已关闭");
            broadcast();
          });
        }
        paintEngine();
        paintAsr();
        // The kit card writes the same ASR key and the same TTS enabled key; this is the reverse
        // direction of the broadcast. No re-dispatch here: the listener only re-reads storage.
        win.on("cfw:external-settings", function () {
          c = cloud.cfg();
          paintEngine();
          paintAsr();
        });
        // Late preset refresh: providersSvc.refreshPresets() writes the registry and emits, so the
        // readiness answer above is recomputed then, not kept at the mount-time snapshot.
        try {
          const P = services.providersSvc;
          if (P && typeof P.on === "function") P.on(refreshReady);
        } catch (e) { swallow("ui.settings.images", e); }
        if (asr)
          dom.on(asr, "change", function () {
            try {
              const svc = services.settingsVoiceInput;
              if (svc && typeof svc.write === "function") svc.write(!!asr.checked);
            } catch (e) { swallow("ui.settings.images", e); }
            paintAsr();
            status(asr.checked ? "已开启语音识别（聊天麦克风可见）" : "已关闭语音识别（聊天麦克风隐藏）");
            broadcast();
          });
        if (auto)
          dom.on(auto, "change", function () {
            cloud.setEnabled(!!auto.checked);
            if (auto.checked) localSet(false);
            c = cloud.cfg();
            paintEngine();
            paintAsr();
            status(auto.checked ? "已开启云端朗读" : "已关闭");
            broadcast();
          });
        if (voice)
          dom.on(voice, "change", function () {
            cloud.setVoice(voice.value);
            status("音色已切换为 " + (voice.value === "tide" ? "tide · 男声" : "stella · 女声"));
          });
        if (test)
          dom.on(test, "click", function () {
            status("合成中…");
            cloud.stop();
            cloud.speak("你好，这是 DeepSeek 云端语音的试听。");
            const wait = setInterval(function () {
              if (!cloud.isPlaying()) {
                clearInterval(wait);
                status(cloud.lastError() ? "失败：" + cloud.lastError() : "试听完成");
              }
            }, 300);
          });
        return card;
      },
    });
  }

  return { mountImageCards: mountImageCards, mountVoiceCards: mountVoiceCards };
}
