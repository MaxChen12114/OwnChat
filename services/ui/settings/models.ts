/**
 * Model-channel cards: the DeepSeek built-in toolkit switches, the channel manager (preset + custom
 * registry) and custom per-model pricing — plus the frozen `byoProviderSvc` facade the request
 * adapter reads.
 *
 * Verbatim move of tooling/l0/wiring/settings/50-models.js (and 00-core.js's byo facade) with the
 * dependency seam replaced. The channel manager is the one card that keeps its hand-written mount:
 * it renders a whole dynamic panel with its own scoped stylesheet, which is not the declareCard +
 * card-shell shape.
 * @module services/ui/settings/models
 */
import type { El, ProviderModel, SettingsDeps } from "./deps";
import { deepseekPresetReady } from "./deepseek-ready";
import { normalizeMode } from "../settings";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** Loose record view of one stored pricing row (values are copied out, never aliased). */
function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return out;
  const entries = Object.entries(value);
  for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  return out;
}

/** One unsaved edit of a custom channel; captured before a repaint and restored afterwards. */
interface ChannelDraft {
  key: string;
  name: string | undefined;
  endpoint: string | undefined;
  apiKey: string | undefined;
  model: string | undefined;
  sel: string | undefined;
  thinkingStyle: string | undefined;
  /** 上游协议（chat / anthropic / gemini），随草稿一起暂存，切渠道再切回来不丢。 */
  wire: string | undefined;
}

/** A scroll position tagged with the channel it belongs to. */
interface ChannelScroll {
  key: string;
  top: number;
}

/** The model cards' mount entries (the byo facade lives in services/model-router/byo-provider.ts). */
export interface ModelsSettings {
  mountDeepSeekKitCard(): void;
  mountByoCard(): void;
  mountCustomPricingCard(): void;
}

/**
 * Build the model cards.
 * @param deps - platform and service ports resolved by tooling/l0/wiring/settings.js.
 * @returns The card mount functions.
 */
export function createModelsSettings(deps: SettingsDeps): ModelsSettings {
  const dom = deps.dom;
  const ui = deps.ui;
  const services = deps.services;

  /**
   * DeepSeek toolkit card: the five switches of one product — read URL / safety check (server-side
   * built-in tools the worker only attaches to DeepSeek channels), deep search (the paid tier of the
   * web-search card), cloud TTS and browser dictation (ASR). Every row is the shared settings
   * pattern (`label.field-label` left + `.toggle` pill right + a full-width hint below) and every
   * switch has exactly one data home: the kit service, settingsWebSearch, cloudTtsSvc or
   * settingsVoiceInput. This card only mirrors them; a write broadcasts `cfw:external-settings` so
   * the dedicated cards repaint, and this card repaints on the same event without re-dispatching.
   */
  function mountDeepSeekKitCard(): void {
    deps.copyReady(mountDeepSeekKitCardNow);
  }

  function mountDeepSeekKitCardNow(): void {
    services.slotRegistry.declareCard({
      id: "deepseekKitCard",
      slotId: "setModelApiSlot",
      build: function (slot) {
        const host = dom.of(slot);
        // Keys and the "only '1' is on" normalization live in services/ui/settings-deepseek-kit.ts,
        // the same source prompt-profile.deepseekKitPayload reads.
        const kit = services.settingsDeepSeekKit;
        const KIT = kit && kit.KEYS ? kit.KEYS : null;
        function kitRead(which: "readUrl" | "safety"): boolean {
          try {
            return !!(kit && KIT && kit.read(KIT[which]));
          } catch (e) {
            return false;
          }
        }
        function kitWrite(which: "readUrl" | "safety", on: boolean): void {
          try {
            if (kit && KIT) kit.write(KIT[which], on);
          } catch (e) { swallow("ui.settings.models", e); }
        }
        /** One row shape for all five switches: label left, pill right, hint on its own line. */
        function toggleRow(id: string, label: string, hint: string, hintId?: string): string {
          return '<div class="rowline"><label class="field-label" for="' + id + '">' + label + "</label>"
            + '<div class="toggle"><input type="checkbox" id="' + id + '"></div>'
            + '<span class="field-hint field-hint--full"' + (hintId ? ' id="' + hintId + '"' : "") + ">" + hint + "</span></div>";
        }
        const ASR_HINT = "浏览器内置听写，免费、不耗 API；关闭后聊天输入框的麦克风会隐藏。";
        const ASR_UNSUPPORTED = "当前浏览器不支持语音识别，聊天麦克风不会出现。";
        // Server-side DeepSeek readiness gates TTS, read_url and safety_check: all three only run
        // on the official DeepSeek channel. Deep search stays enabled (Exa/DDG work without it).
        const CLOUD_TTS_HINT = "开启后朗读引擎切到云端（DeepSeek 语音合成），与「语音」分类同步。";
        const CLOUD_TTS_UNAVAILABLE = "服务端未配置 DEEPSEEK_API_KEY，云端语音不可用；部署侧 wrangler secret put 后刷新。";
        const DEEP_SEARCH_HINT = "联网搜索的付费深搜通道（DeepSeek / Exa，按次计费）；开启会自动打开联网搜索总开关；未配 key 自动降级免费搜索。";
        const READ_URL_HINT = "模型自行抓取消息里的 URL。";
        const READ_URL_UNAVAILABLE = "服务端未配置 DeepSeek 渠道，读链接不可用；仅 DeepSeek 官方渠道生效。";
        const SAFETY_HINT = "输入输出基础筛查，按次计费。";
        const SAFETY_UNAVAILABLE = "服务端未配置 DeepSeek 渠道，安全校验不可用；仅 DeepSeek 官方渠道生效。";
        const KIT_WARN = "服务端未配置 DEEPSEEK_API_KEY，云端语音、读链接与安全校验不可用；请部署侧执行 wrangler secret put DEEPSEEK_API_KEY 后刷新本页。";
        const shell = services.cardShell.createCardShell({
          id: "deepseekKitCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/></svg>DeepSeek 全家桶',
          extra: toggleRow("dsVoiceInput", "语音识别（浏览器听写）", ASR_HINT, "dsVoiceInputHint")
            + toggleRow("dsCloudTts", "云端语音（TTS）", CLOUD_TTS_HINT, "dsCloudTtsHint")
            + toggleRow("dsDeepSearch", "深度搜索", DEEP_SEARCH_HINT)
            + toggleRow("dsReadUrl", "读链接", READ_URL_HINT, "dsReadUrlHint")
            + toggleRow("dsSafety", "安全校验", SAFETY_HINT, "dsSafetyHint")
            + '<div id="kitStatus" class="field-hint field-hint--mt8"></div>'
            + '<div id="dsKitWarn" class="settings-warn" style="display:none;"><span>' + KIT_WARN + "</span></div>",
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const st = dom.of(shell.q("kitStatus"));
        function status(msg: string): void {
          if (st) st.textContent = msg || "";
        }
        const readUrl = dom.q(card, "#dsReadUrl");
        const safety = dom.q(card, "#dsSafety");
        const deep = dom.q(card, "#dsDeepSearch");
        const cloudTts = dom.q(card, "#dsCloudTts");
        const voice = dom.q(card, "#dsVoiceInput");
        const voiceHint = dom.q(card, "#dsVoiceInputHint");
        const cloudTtsHint = dom.q(card, "#dsCloudTtsHint");
        const readUrlHint = dom.q(card, "#dsReadUrlHint");
        const safetyHint = dom.q(card, "#dsSafetyHint");
        const kitWarn = dom.q(card, "#dsKitWarn");

        // Read sides. Each service is optional: a page that loaded before one of them must still
        // build the card, with the row disabled rather than throwing.
        function wsState(): { enabled: boolean; deep: boolean } {
          try {
            const ws = services.settingsWebSearch;
            if (ws && typeof ws.read === "function") return ws.read();
          } catch (e) { swallow("ui.settings.models", e); }
          return { enabled: false, deep: false };
        }
        function ttsEnabled(): boolean {
          try {
            const tts = services.cloudTtsSvc;
            return !!(tts && typeof tts.cfg === "function" && tts.cfg().enabled);
          } catch (e) {
            return false;
          }
        }
        function asrState(): { on: boolean; usable: boolean } {
          try {
            const asr = services.settingsVoiceInput;
            if (!asr) return { on: false, usable: false };
            return { on: asr.read() !== false, usable: asr.supported() !== false };
          } catch (e) {
            return { on: false, usable: false };
          }
        }

        function repaint(): void {
          // The server-side answer is read on every repaint (and the card subscribes to registry
          // changes below), so a late refreshPresets() flips these rows instead of leaving them on
          // the mount-time snapshot.
          const ready = deepseekPresetReady(services.providersSvc);
          const kitUsable = !!(kit && KIT);
          if (readUrl) {
            readUrl.checked = kitRead("readUrl");
            readUrl.disabled = !ready || !kitUsable;
          }
          if (readUrlHint) readUrlHint.textContent = ready ? READ_URL_HINT : READ_URL_UNAVAILABLE;
          if (safety) {
            safety.checked = kitRead("safety");
            safety.disabled = !ready || !kitUsable;
          }
          if (safetyHint) safetyHint.textContent = ready ? SAFETY_HINT : SAFETY_UNAVAILABLE;
          const ws = wsState();
          if (deep) {
            deep.checked = ws.deep;
            // Deep search is not gated on the DeepSeek key: Exa / the free DDG tier work alone.
            deep.disabled = !services.settingsWebSearch;
          }
          if (cloudTts) {
            cloudTts.checked = ttsEnabled();
            cloudTts.disabled = !services.cloudTtsSvc || !ready;
          }
          if (cloudTtsHint) cloudTtsHint.textContent = ready ? CLOUD_TTS_HINT : CLOUD_TTS_UNAVAILABLE;
          const asr = asrState();
          if (voice) {
            // Display-only: the stored preference defaults to on even on hosts without Web Speech,
            // so gating the checkmark on `usable` stops an unsupported host from showing "on"
            // with no microphone. The key itself is untouched, so a supported browser keeps the
            // default-on behaviour.
            voice.checked = asr.usable && asr.on;
            voice.disabled = !asr.usable;
          }
          if (voiceHint) voiceHint.textContent = asr.usable ? ASR_HINT : ASR_UNSUPPORTED;
          if (kitWarn) kitWarn.style.display = ready ? "none" : "";
        }

        // One broadcast after every write; the dedicated cards repaint from it and this card's own
        // listener does the same, so the two directions cannot diverge.
        function changed(msg: string): void {
          repaint();
          status(msg);
          try {
            deps.win.dispatch(new CustomEvent("cfw:external-settings"));
          } catch (e) { swallow("ui.settings.models", e); }
        }

        if (readUrl)
          dom.on(readUrl, "change", function () {
            kitWrite("readUrl", !!readUrl.checked);
            changed(readUrl.checked ? "已开启读链接" : "已关闭读链接");
          });
        if (safety)
          dom.on(safety, "change", function () {
            kitWrite("safety", !!safety.checked);
            changed(safety.checked ? "已开启安全校验" : "已关闭安全校验");
          });
        if (deep)
          dom.on(deep, "change", function () {
            // Deep cannot exist without the master switch: when search is off, enabling deep turns
            // both on through the service's own write(enabled, deep) entry.
            const ws = services.settingsWebSearch;
            try {
              if (ws && typeof ws.writeDeep === "function") {
                if (!deep.checked) ws.writeDeep(false);
                else if (wsState().enabled) ws.writeDeep(true);
                else if (typeof ws.write === "function") ws.write(true, true);
              }
            } catch (e) { swallow("ui.settings.models", e); }
            changed(deep.checked ? "已开启深度搜索（联网搜索同步打开）" : "已关闭深度搜索");
          });
        if (cloudTts)
          dom.on(cloudTts, "change", function () {
            try {
              const tts = services.cloudTtsSvc;
              if (tts && typeof tts.setEnabled === "function") tts.setEnabled(!!cloudTts.checked);
            } catch (e) { swallow("ui.settings.models", e); }
            changed(cloudTts.checked ? "已开启云端语音（朗读引擎切到云端）" : "已关闭云端语音");
          });
        if (voice)
          dom.on(voice, "change", function () {
            try {
              const asr = services.settingsVoiceInput;
              if (asr && typeof asr.write === "function") asr.write(!!voice.checked);
            } catch (e) { swallow("ui.settings.models", e); }
            changed(voice.checked ? "已开启语音识别" : "已关闭语音识别（聊天麦克风隐藏）");
          });

        // Late preset refresh: providersSvc.refreshPresets() writes the registry and emits, so the
        // readiness answer is recomputed here instead of frozen at build time.
        try {
          const providers = services.providersSvc;
          if (providers && typeof providers.on === "function") providers.on(repaint);
        } catch (e) { swallow("ui.settings.models", e); }
        deps.win.on("cfw:external-settings", repaint);
        repaint();
        return card;
      },
    });
  }

  /**
   * Channel manager: the data layer is `providersSvc` (cfw_providers_v3), this card is DOM only.
   *  - preset channels: server registry (GET /api/providers), the key lives in the Worker env;
   *  - custom channels: local endpoint/apiKey, models pulled through the worker proxy (CORS/GFW);
   *  - per-model switches: checked = shows in the topbar model dropdown; switching channel = chat
   *    goes through it.
   */
  function mountByoCard(): void {
    deps.copyReady(mountByoCardNow);
  }

  function mountByoCardNow(): void {
    const slot = dom.of(services.slotRegistry.pick("setModelApiSlot"));
    if (slot) services.slotRegistry.claim({ cardId: "byoProviderCard", slotId: "setModelApiSlot" });
    if (!slot || dom.byId("byoProviderCard")) return;
    const P = services.providersSvc;
    if (!P) return; // providers.js not loaded (old cached page): do not mount, do not throw
    let _guest = false;
    try {
      _guest = !!(services.authSvc && services.authSvc.getToken && !services.authSvc.getToken());
    } catch (e) { swallow("ui.settings.models", e); }
    const toastFn = ui.toast;
    function curMode(): string {
      try {
        return normalizeMode(localStorage.getItem("cfw_mode"));
      } catch (e) {
        return "free";
      }
    }
    // Null-free variant: unknown keys answer an empty record, which every caller treats the same as
    // the old `null` (they all test `kind !== 'custom'` first).
    function parseKey(key: string): { kind?: string; id?: string } {
      const s = String(key || "");
      if (s.indexOf("preset:") === 0) return { kind: "preset", id: s.slice(7) };
      if (s.indexOf("custom:") === 0) return { kind: "custom", id: s.slice(7) };
      return {};
    }
    // 2026-12-08：字段行与「图像模型 · 渠道管理」卡同一套（label.field-label--block +
    // .field-input--fluid）；本卡不再维护 INP/LBL 内联字段样式常量。

    // 2026-12-08 重构（对照「图像模型 · 渠道管理」卡）：
    // 卡壳、左列表 / 右详情、.field-btn 渠道行、.field-label--block + .field-input--fluid
    // 字段行全部沿用既有组件与相同结构；不再自造 prov-ch / prov-badge / rowline 变体。
    // 说明块用与图像卡相同的 <details class="settings-tip">，但默认 open，不把密钥存放位置藏起来。
    const card = dom.make("div");
    card.className = "card";
    card.id = "byoProviderCard";
    domSvc.setHtml(
      card,
      domSvc.htmlRaw(
        "<h4>聊天模型 · 渠道管理</h4>" +
          '<details class="settings-tip"><summary id="provCardStorageTitle"></summary><span id="provCardStorageBody"></span></details>' +
          '<div class="prov-split"><div id="provList" class="prov-list"></div><div id="provDetail" class="prov-detail"></div></div>',
      ),
    );
    const byoStorageTitle = dom.q(card, "#provCardStorageTitle");
    if (byoStorageTitle) byoStorageTitle.textContent = deps.t("settings.models.byo.storageTitle");
    const byoStorageBody = dom.q(card, "#provCardStorageBody");
    if (byoStorageBody) byoStorageBody.textContent = deps.t("settings.models.byo.storageBody");
    // 本卡只保留「模型勾选列表」这一组内部样式；其余全部是既有组件。
    const cardCss = dom.make("style");
    cardCss.textContent = [
      "#byoProviderCard .prov-split{display:flex;gap:12px;flex-wrap:wrap;margin-top:10px;align-items:flex-start}",
      "#byoProviderCard .prov-list{flex:0 0 190px;min-width:158px;display:flex;flex-direction:column;gap:4px}",
      "#byoProviderCard .prov-detail{flex:1;min-width:230px;border-left:1px solid var(--border,#333);padding-left:12px}",
      "#byoProviderCard .prov-sec{margin-top:14px}",
      "#byoProviderCard .prov-sec-hd{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
      "#byoProviderCard .prov-sec-title{font-size:12.5px;font-weight:600}",
      "#byoProviderCard .prov-chip{font-size:11px;line-height:18px;color:var(--muted);border:1px solid var(--border,#333);border-radius:999px;padding:0 8px;white-space:nowrap}",
      "#byoProviderCard .prov-toolbar{margin-top:8px}",
      "#byoProviderCard .prov-actions{margin-top:12px}",
      "#byoProviderCard .prov-hint{font-size:11px;color:var(--muted)}",
      "#byoProviderCard .prov-box{margin-top:8px;border:1px solid var(--border,#333);border-radius:8px;max-height:260px;overflow:auto}",
      "#byoProviderCard .prov-grp{display:flex;justify-content:space-between;gap:8px;padding:8px 10px 3px;font-size:11px;color:var(--muted);border-top:1px solid var(--border-soft,var(--border,#333))}",
      "#byoProviderCard .prov-grp:first-child{border-top:0}",
      "#byoProviderCard .prov-row{display:flex;align-items:center;gap:8px;padding:4px 10px;font-size:12.5px;cursor:pointer}",
      "#byoProviderCard .prov-row:hover{background:var(--ac-soft)}",
      "#byoProviderCard .prov-row input{accent-color:var(--ac);margin:0;flex:0 0 auto}",
      "#byoProviderCard .prov-row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      "#byoProviderCard .prov-empty{padding:10px;font-size:12px;color:var(--muted)}",
      "#byoProviderCard .prov-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin-top:8px;font-size:12.5px}",
      "#byoProviderCard .prov-code{font-size:11.5px;color:var(--muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all}",
      // 手机端把两栏拆开：渠道列表与详情都吃满卡片宽度，不再留 190px 的窄左栏。
      "@media (max-width:720px){#byoProviderCard #provList{flex:1 1 100%!important;width:100%!important;min-width:0!important}#byoProviderCard #provDetail{flex:1 1 100%!important;width:100%!important;min-width:0!important;border-left:0!important;padding-left:0!important;margin-top:12px}}",
    ].join("\n");
    card.appendChild(cardCss);
    slot.appendChild(card);
    const listEl = dom.q(card, "#provList"), detailEl = dom.q(card, "#provDetail");
    let selKey = P.effectiveKey(curMode()) || (P.channels()[0] && P.channels()[0].key) || "";

    function activeKey(): string | null {
      return P.read().activeId;
    }
    function findChannel(key: string) {
      const chs = P.channels();
      for (let i = 0; i < chs.length; i++) if (chs[i].key === key) return chs[i];
      return null;
    }
    /**
     * 2026-12-09：渠道行原先把「协议 · Key 归属 · 模型 id」join 成一整段文本，英文 UI 的整串
     * 字典永远命中不了。这里把最后一段拆成独立文本节点：状态/「模型」标签各自可命中字典，
     * 模型 id 保持原样不翻译，分隔符是不含中文的纯文本节点。
     */
    function appendKeyTag(host: El, c: { kind: string; detail?: Record<string, unknown> }): void {
      const detail: Record<string, unknown> = c.detail || {};
      if (c.kind === "preset") {
        host.appendChild(
          domSvc.el("span", {}, detail.configured === true ? "Key 已配置" : detail.configured === false ? "Key 未配置" : "Key 状态未知"),
        );
        return;
      }
      if (detail.model) {
        host.appendChild(domSvc.el("span", {}, "模型"));
        host.appendChild(domSvc.text(" "));
        host.appendChild(domSvc.el("span", {}, String(detail.model)));
        return;
      }
      host.appendChild(domSvc.el("span", {}, "未选模型"));
    }

    /** 渠道的实际上游协议；与 Worker 的 normalizeWire 同口径，缺省/非法值都是 chat。 */
    function wireOf(c: { kind: string; detail?: Record<string, unknown> }): string {
      if (c.kind === "preset") return "chat";
      const raw = String((c.detail || {}).wire || "chat");
      return raw === "anthropic" || raw === "gemini" ? raw : "chat";
    }

    function wireText(wire: string): string {
      return wire === "anthropic" ? "Anthropic" : wire === "gemini" ? "Gemini" : "Chat";
    }

    /**
     * 2026-12-08：字段行与「图像模型 · 渠道管理」卡同一套 ——
     * label.field-label--block 在上、控件 .field-input--fluid 占满一行、说明用 .field-hint。
     * 不再用 rowline 的左右挤压排版，也不再自造 prov-link / prov-badge。
     * 网关/协议的信息仍按 magpie 设置页的“名称 + 值”语义成对呈现，只是换成本站的
     * 上下字段形态，保证与同分类的其它设置卡一致。
     */
    function field(label: string, control: El, hint?: string): DocumentFragment {
      const box = domSvc.el("div", { style: "margin-top:8px;" });
      box.appendChild(domSvc.el("label", { class: "field-label field-label--block" }, label));
      box.appendChild(control);
      const frag = domSvc.frag(box);
      if (hint) frag.appendChild(domSvc.el("div", { class: "field-hint", style: "margin-top:4px;" }, hint));
      return frag;
    }

    function linkBlock(wire: string, preset: boolean): DocumentFragment {
      const frag = domSvc.frag();
      // 预设渠道的协议固定为 OpenAI Chat，渠道行的小字已经写着 Chat；再在详情里铺
      // 「上游协议 / 链路 / 网关」三行只是把实现细节倒给用户，已删除。
      // 只有自定义渠道的 wire 是真正可保存的设置，才保留这个选择器。
      if (!preset) {
        const sel = domSvc.el("select", { attrs: { id: "provWire" }, class: "field-input field-input--fluid" });
        sel.appendChild(domSvc.el("option", { attrs: { value: "chat", selected: wire === "chat" ? true : undefined } }, "OpenAI Chat（默认，推荐）"));
        sel.appendChild(domSvc.el("option", { attrs: { value: "anthropic", selected: wire === "anthropic" ? true : undefined } }, "Anthropic Messages"));
        sel.appendChild(domSvc.el("option", { attrs: { value: "gemini", selected: wire === "gemini" ? true : undefined } }, "Gemini"));
        frag.appendChild(field("上游协议", sel));
      }
      return frag;
    }

    function renderList(): void {
      const chs = P.channels(), act = activeKey(), eff = P.effectiveKey(curMode());
      const frag = domSvc.frag();
      if (_guest) {
        frag.appendChild(domSvc.el("div", { style: "font-size:11px;color:var(--muted);margin:0 0 6px;" }, "访客模式：预设渠道已关闭，请新增自己的自定义渠道。"));
      }
      let curKind = "";
      chs.forEach(function (c) {
        if (c.kind !== curKind) {
          curKind = c.kind;
          frag.appendChild(
            domSvc.el(
              "div",
              { style: "font-size:11px;color:var(--muted);margin:" + (curKind === "preset" ? "0" : "8px") + " 0 2px;" },
              c.kind === "preset" ? "预设渠道（服务端 Key）" : "自定义直连（账号同步）",
            ),
          );
        }
        const isAct = act === c.key, isEff = !act && eff === c.key, isSel = selKey === c.key;
        const btn = domSvc.el("button", {
          attrs: { type: "button", "data-key": c.key },
          class: "field-btn",
          style: isSel ? "border-color:var(--accent,#7aa2f7);" : "",
        });
        const name = domSvc.el("b", { style: "font-size:12.5px;" }, c.name || "");
        if (isAct) name.appendChild(domSvc.el("span", { style: "color:var(--accent,#7aa2f7);" }, "　● 使用中"));
        else if (isEff) name.appendChild(domSvc.el("span", { style: "color:var(--muted);" }, "　跟随免费/快速"));
        btn.appendChild(name);
        const meta = domSvc.el("small", {
          style: "color:var(--muted);font-size:11px;display:block;margin-top:1px;word-break:break-all;",
        });
        meta.appendChild(domSvc.el("span", {}, wireText(wireOf(c))));
        meta.appendChild(domSvc.text(" · "));
        meta.appendChild(domSvc.el("span", {}, c.kind === "preset" ? "服务端 Key" : "账号同步"));
        meta.appendChild(domSvc.text(" · "));
        appendKeyTag(meta, c);
        btn.appendChild(meta);
        frag.appendChild(btn);
      });
      frag.appendChild(
        domSvc.el("button", { attrs: { type: "button", "data-new": "1" }, class: "field-btn", style: "border-style:dashed;color:var(--muted);" }, "＋ 新增自定义渠道"),
      );
      domSvc.setHtml(listEl, frag);
    }

    function modelsBlock(key: string): DocumentFragment {
      const all = P.modelsAll(key);
      // Group by vendor and offer bulk buttons: a flat list stopped being usable once the free tier
      // grew to 50 models. Rows show the short name (after "/"), the full id rides in the title, and
      // the vendor appears once in the group header.
      const groups: Array<{ vendor: string; rows: ProviderModel[] }> = [], gi: Record<string, { vendor: string; rows: ProviderModel[] }> = {};
      all.forEach(function (m) {
        const v = String(m.id).indexOf("/") >= 0 ? String(m.id).split("/")[0] : "";
        if (!gi[v]) {
          gi[v] = { vendor: v, rows: [] };
          groups.push(gi[v]);
        }
        gi[v].rows.push(m);
      });
      const onCount = all.filter(function (m) {
        return m.enabled;
      }).length;
      const frag = domSvc.frag();
      const section = domSvc.el("div", { class: "prov-sec" });
      const head = domSvc.el("div", { class: "prov-sec-hd" });
      head.appendChild(domSvc.el("span", { class: "prov-sec-title" }, "模型列表"));
      if (all.length) head.appendChild(domSvc.el("span", { class: "prov-chip" }, "已启用 " + onCount + " / " + all.length));
      head.appendChild(domSvc.el("span", { style: "flex:1;" }));
      head.appendChild(domSvc.el("button", { class: "smallbtn", attrs: { type: "button", id: "provFetch" } }, "拉取模型列表"));
      section.appendChild(head);
      if (all.length) {
        const toolbar = domSvc.el("div", { class: "prov-toolbar btn-row" });
        toolbar.appendChild(domSvc.el("button", { class: "smallbtn", attrs: { type: "button", id: "provSelAll" } }, "全选"));
        toolbar.appendChild(domSvc.el("button", { class: "smallbtn", attrs: { type: "button", id: "provSelRec" } }, "恢复推荐"));
        toolbar.appendChild(domSvc.el("button", { class: "smallbtn", attrs: { type: "button", id: "provSelNone" } }, "清空"));
        
        section.appendChild(toolbar);
      }
      const box = domSvc.el("div", { class: "prov-box" });
      if (all.length) {
        groups.forEach(function (g) {
          const groupHead = domSvc.el("div", { class: "prov-grp" });
          groupHead.appendChild(domSvc.el("span", {}, g.vendor || "默认"));
          groupHead.appendChild(domSvc.el("span", {}, String(g.rows.length)));
          box.appendChild(groupHead);
          g.rows.forEach(function (m) {
            const id = String(m.id);
            const short = id.indexOf("/") >= 0 ? id.slice(id.indexOf("/") + 1) : id;
            const row = domSvc.el("label", { class: "prov-row", attrs: { title: id } });
            row.appendChild(domSvc.el("input", { attrs: { type: "checkbox", "data-mid": id, checked: m.enabled ? true : undefined } }));
            row.appendChild(domSvc.el("span", {}, short));
            box.appendChild(row);
          });
        });
      } else {
        box.appendChild(domSvc.el("div", { class: "prov-empty" }, "还没拉取过模型列表 · 点右上「拉取模型列表」（拉不到可手填）"));
      }
      section.appendChild(box);
      section.appendChild(domSvc.el("div", { class: "prov-hint", attrs: { id: "provFetchMsg" }, style: "margin-top:6px;" }));
      frag.appendChild(section);
      return frag;
    }

    function useBtn(key: string, usable: boolean, why?: string): DocumentFragment {
      const isAct = activeKey() === key;
      if (isAct) return domSvc.frag(domSvc.el("span", { style: "font-size:12px;color:var(--accent,#7aa2f7);" }, "● 当前渠道"));
      return domSvc.frag(
        domSvc.el("button", {
          class: "smallbtn",
          attrs: { type: "button", id: "provUse", disabled: usable ? undefined : true, title: usable ? undefined : why || "" },
        }, "使用此渠道"),
      );
    }

    // Records the channel actually rendered (scroll preservation compares against it, not selKey:
    // selecting a channel changes selKey before the render).
    let renderedKey = "";

    function renderDetail(): void {
      let c = findChannel(selKey);
      if (!c) {
        const chs = P.channels();
        c = chs[0] || null;
        if (c) selKey = c.key;
      }
      if (!c) {
        domSvc.clear(detailEl);
        return;
      }
      const detail: Record<string, unknown> = c.detail || {};
      const frag = domSvc.frag();
      if (c.kind === "preset") {
        const m = detail;
        const title = domSvc.el("div", { style: "font-weight:600;font-size:14px;" }, c.name || "");
        title.appendChild(domSvc.el("span", { style: "font-size:11px;color:var(--muted);font-weight:400;" }, "　预设渠道"));
        frag.appendChild(title);
        const endpointField = field(
          "Endpoint",
          domSvc.el("input", { attrs: { readonly: true, value: String(m.endpoint || "") }, class: "field-input field-input--fluid", style: "color:var(--muted);" }),
        );
        frag.appendChild(endpointField);
        // Status and default model used to share one line; a long id wrapped it into a mess, so
        // they are a wrapping info row.
        const meta = domSvc.el("div", { class: "prov-meta" });
        const conf = domSvc.el("span");
        if (m.configured === true) {
          conf.appendChild(domSvc.el("span", { style: "color:#4caf50;" }, "✓ 已配置"));
        } else if (m.configured === false) {
          conf.appendChild(domSvc.el("span", { style: "color:#e57373;" }, "✗ 未配置（由部署方填写）"));
        } else {
          conf.appendChild(domSvc.el("span", { style: "color:var(--muted);" }, "状态未知"));
        }
        meta.appendChild(conf);
        meta.appendChild(domSvc.el("span", { class: "prov-hint" }, "默认模型"));
        meta.appendChild(domSvc.el("code", { class: "prov-code" }, String(m.defaultModel || "（无）")));
        frag.appendChild(meta);
        frag.appendChild(modelsBlock(selKey));
        const actions = domSvc.el("div", { class: "btn-row prov-actions" });
        actions.appendChild(useBtn(selKey, true));
        frag.appendChild(actions);
      } else {
        const p = detail;
        const enabled = P.enabledModels(selKey);
        const title = domSvc.el("div", { style: "font-weight:600;font-size:14px;" }, String(p.name || c.id));
        title.appendChild(domSvc.el("span", { style: "font-size:11px;color:var(--muted);font-weight:400;" }, "　自定义直连 · Key 随账号同步"));
        frag.appendChild(title);
        frag.appendChild(linkBlock(String(p.wire || "chat"), false));
        // 2026-12-08：字段行与「图像模型 · 渠道管理」卡同一套 ——
        // label.field-label--block 在上、.field-input--fluid 占满一行。
        frag.appendChild(field("名称", domSvc.el("input", { attrs: { id: "provName", value: String(p.name || "") }, class: "field-input field-input--fluid" })));
        frag.appendChild(
          field(
            "Endpoint",
            domSvc.el("input", {
              attrs: { id: "provEndpoint", value: String(p.endpoint || ""), placeholder: "https://integrate.api.nvidia.com/v1/chat/completions" },
              class: "field-input field-input--fluid",
            }),
            "/v1/chat/completions 全路径，或 /v1 base。",
          ),
        );
        frag.appendChild(
          field(
            "API Key",
            domSvc.el("input", { attrs: { id: "provKey", type: "password", value: String(p.apiKey || ""), placeholder: "Bearer Token" }, class: "field-input field-input--fluid" }),
            "本地 vLLM / ollama / LM Studio 可留空。",
          ),
        );
        const modelSel = domSvc.el("select", { attrs: { id: "provModelSel" }, class: "field-input field-input--fluid" });
        if (enabled.length) {
          enabled.forEach(function (mm) {
            modelSel.appendChild(
              domSvc.el("option", { attrs: { value: mm.id, selected: p.model === mm.id ? true : undefined } }, mm.id),
            );
          });
        } else {
          modelSel.appendChild(domSvc.el("option", { attrs: { value: "" } }, "— 启用模型为空 —"));
        }
        frag.appendChild(field("模型", modelSel));
        frag.appendChild(
          field(
            "手填",
            domSvc.el("input", {
              attrs: { id: "provModelText", value: String(p.model || ""), placeholder: "gpt-4o / glm-4-plus / qwen-max ..." },
              class: "field-input field-input--fluid",
            }),
            "拉不到模型列表时手填；保存时优先用这里的值。",
          ),
        );
        const thinkSel = domSvc.el("select", { attrs: { id: "provThinkingStyle" }, class: "field-input field-input--fluid" });
        thinkSel.appendChild(domSvc.el("option", { attrs: { value: "none", selected: !p.supportsThinking ? true : undefined } }, "不支持思考"));
        thinkSel.appendChild(
          domSvc.el(
            "option",
            { attrs: { value: "onoff", selected: p.supportsThinking && p.thinkingStyle === "vllm" ? true : undefined } },
            "支持 · vLLM / NIM 接口",
          ),
        );
        thinkSel.appendChild(
          domSvc.el(
            "option",
            {
              attrs: {
                value: "levels",
                selected: p.supportsThinking && p.thinkingStyle !== "vllm" && p.thinkingStyle !== "effort" ? true : undefined,
              },
            },
            "支持 · DeepSeek 接口",
          ),
        );
        // Third dialect: send reasoning_effort only, never thinking (AMD Token Factory 400s on
        // thinking).
        thinkSel.appendChild(
          domSvc.el(
            "option",
            { attrs: { value: "effort", selected: p.supportsThinking && p.thinkingStyle === "effort" ? true : undefined } },
            "支持 · 仅 reasoning_effort（AMD 等）",
          ),
        );
        frag.appendChild(field("思考支持", thinkSel));
        frag.appendChild(modelsBlock(selKey));
        const actions = domSvc.el("div", { class: "btn-row prov-actions" });
        actions.appendChild(useBtn(selKey, !!(p.endpoint && p.model), "先保存"));
        actions.appendChild(domSvc.el("button", { class: "smallbtn", attrs: { type: "button", id: "provSave" } }, "保存此渠道"));
        actions.appendChild(domSvc.el("button", { class: "smallbtn danger", attrs: { type: "button", id: "provDelete" } }, "删除"));
        frag.appendChild(actions);
      }
      domSvc.setHtml(detailEl, frag);
      renderedKey = selKey;
    }

    // Unsaved edits: capture before every repaint and restore afterwards, so pulling models or an
    // event refresh never wipes a half-filled form. Only restored for the same channel; switching
    // channels abandons the draft, which is predictable given the save button and its hints.
    function captureDraft(): ChannelDraft | null {
      if (!detailEl) return null;
      const k = parseKey(selKey);
      if (!k || k.kind !== "custom") return null;
      const g = function (id: string): string | undefined {
        const el = dom.q(detailEl, "#" + id);
        return el ? el.value : undefined;
      };
      if (g("provName") === undefined && g("provEndpoint") === undefined) return null;
      return { key: selKey, name: g("provName"), endpoint: g("provEndpoint"), apiKey: g("provKey"), model: g("provModelText"), sel: g("provModelSel"), thinkingStyle: g("provThinkingStyle"), wire: g("provWire") };
    }
    function restoreDraft(d: ChannelDraft | null): void {
      if (!d || d.key !== selKey) return;
      const s = function (id: string, v: string | undefined): void {
        const el = dom.q(detailEl, "#" + id);
        if (el && v != null) el.value = v;
      };
      s("provName", d.name);
      s("provEndpoint", d.endpoint);
      s("provKey", d.apiKey);
      s("provModelText", d.model);
      if (d.sel != null) {
        const selEl = dom.q(detailEl, "#provModelSel");
        if (selEl) {
          try {
            selEl.value = d.sel;
          } catch (e) { swallow("ui.settings.models", e); }
        }
      }
      s("provThinkingStyle", d.thinkingStyle);
      s("provWire", d.wire);
    }
    // Data actions (pull/enable) commit the current draft first, so the user does not have to
    // remember to hit save.
    function commitDraftIfCurrent(): void {
      const d = captureDraft();
      if (!d || d.key !== selKey) return;
      const k = parseKey(selKey);
      if (!k || k.kind !== "custom") return;
      const _ts = d.thinkingStyle || "levels";
      P.saveCustom(k.id, {
        name: (d.name || "").trim() || "未命名服务商",
        endpoint: (d.endpoint || "").trim(),
        apiKey: (d.apiKey || "").trim(),
        model: ((d.model || "") || d.sel || "").trim(),
        supportsThinking: _ts !== "none",
        thinkingStyle: _ts === "onoff" ? "vllm" : _ts === "none" ? "none" : _ts === "effort" ? "effort" : "deepseek",
        needsReasoningHistory: _ts !== "none",
      });
    }
    // Scroll preservation: checking one model goes toggleModel → write → emit → renderAll, and the
    // rebuilt detail is a new DOM node with scrollTop 0 (the user sees "it jumped to the top").
    function captureScroll(): ChannelScroll {
      const b = dom.q(detailEl, ".prov-box");
      return { key: renderedKey, top: b ? b.scrollTop : 0 };
    }
    function restoreScroll(c: ChannelScroll): void {
      if (!c || !c.top || c.key !== renderedKey || !c.key) return;
      const b = dom.q(detailEl, ".prov-box");
      if (b) b.scrollTop = c.top;
    }
    function renderAll(): void {
      const d = captureDraft();
      const sc = captureScroll();
      renderList();
      renderDetail();
      restoreDraft(d);
      restoreScroll(sc);
    }

    // Left column: click only inspects. Activation is the detail pane's「使用此渠道」按钮 ——
    // 与「图像模型 · 渠道管理」卡一致（Saving is not switching），避免点开详情就把后续聊天切走。
    dom.on(listEl, "click", function (e) {
      const b = dom.closest(e.target, "button");
      if (!b) return;
      if (b.hasAttribute("data-new")) {
        const id = P.newCustom();
        selKey = "custom:" + id;
        renderAll();
        toastFn("已新建自定义渠道 · 填好端点与模型后点「保存此渠道」", 3200);
        return;
      }
      const key = b.getAttribute("data-key");
      if (!key) return;
      commitDraftIfCurrent(); // save the current channel's in-progress edits before leaving it
      selKey = key;
      renderAll();
    });

    // Right column: pull / check / save / delete / enable.
    dom.on(detailEl, "click", async function (e) {
      const t = dom.of(e.target);
      if (!t) return;
      // Bulk selection goes through setAllModels (one write), not N toggles + N repaints.
      if (t.id === "provSelAll" || t.id === "provSelNone" || t.id === "provSelRec") {
        const pickRec = t.id === "provSelRec";
        const n = P.setAllModels(selKey, t.id !== "provSelNone", { onlyRecommended: pickRec });
        toastFn(
          t.id === "provSelNone"
            ? "已全部取消勾选（下拉只剩渠道默认模型）"
            : pickRec
              ? "已恢复推荐：勾上 " + n + " 个（DeepSeek / Nemotron）"
              : "已全选 " + n + " 个模型",
          2200,
        );
        renderAll();
        return;
      }
      if (t.id === "provFetch") {
        t.disabled = true;
        const msgEl = dom.q(detailEl, "#provFetchMsg");
        if (msgEl) msgEl.textContent = "拉取中…（经 Worker 代理）";
        commitDraftIfCurrent(); // commit first so the post-pull repaint cannot lose it
        const k = parseKey(selKey);
        const opts: { endpoint?: string; apiKey?: string } = {};
        if (k.kind === "custom") {
          const epEl = dom.q(detailEl, "#provEndpoint");
          const kyEl = dom.q(detailEl, "#provKey");
          opts.endpoint = (epEl && epEl.value) || "";
          opts.apiKey = (kyEl && kyEl.value) || "";
        }
        const r = await P.fetchModels(selKey, opts);
        if (r.ok) toastFn("拉到 " + r.count + " 个模型" + (r.title ? "（" + r.title + "）" : "") + " · 勾选要用的", 2600);
        else toastFn("没拉到模型：" + (r.error || "未知原因") + " · 可手填模型名", 4200);
        renderAll();
        return;
      }
      if (t.id === "provSave") {
        const pid = parseKey(selKey).id;
        const nameEl = dom.q(detailEl, "#provName"), epEl = dom.q(detailEl, "#provEndpoint"), kyEl = dom.q(detailEl, "#provKey");
        const selEl = dom.q(detailEl, "#provModelSel"), mdEl = dom.q(detailEl, "#provModelText"), styleEl = dom.q(detailEl, "#provThinkingStyle");
        const wireEl = dom.q(detailEl, "#provWire");
        const model = ((mdEl && mdEl.value) || (selEl && selEl.value) || "").trim();
        const thinkStyle = (styleEl && styleEl.value) || "deepseek";
        const wireRaw = (wireEl && wireEl.value) || "chat";
        P.saveCustom(pid, {
          name: (nameEl.value || "").trim() || "未命名服务商",
          endpoint: (epEl.value || "").trim(),
          apiKey: (kyEl.value || "").trim(),
          model: model,
          supportsThinking: thinkStyle !== "none",
          thinkingStyle: thinkStyle === "onoff" ? "vllm" : thinkStyle === "none" ? "none" : thinkStyle === "effort" ? "effort" : "deepseek",
          needsReasoningHistory: thinkStyle !== "none",
          // 只认三个值，其余落回 chat —— 与 Worker 的 normalizeWire 同口径。
          wire: wireRaw === "anthropic" || wireRaw === "gemini" ? wireRaw : "chat",
        });
        toastFn("已保存此渠道", 1800);
        renderAll();
        return;
      }
      if (t.id === "provDelete") {
        const c2 = findChannel(selKey);
        // The theme dialog when feedbackSvc is present, the native one otherwise — the same branch
        // the old inline code had, so the fallback copy stays "删除这个渠道？".
        const feedback = services.feedbackSvc;
        const okDel = feedback && feedback.confirm
          ? await feedback.confirm({ title: "删除渠道", message: "删除「" + ((c2 && c2.name) || "") + "」？本机保存的 Key 一并删除。", danger: true, okText: "删除" })
          : confirm("删除这个渠道？");
        if (!okDel) return;
        P.deleteCustom(parseKey(selKey).id);
        selKey = P.effectiveKey(curMode());
        renderAll();
        return;
      }
      if (t.id === "provUse") {
        commitDraftIfCurrent(); // commit the draft before enabling
        P.setActive(selKey);
        const c3 = findChannel(selKey);
        toastFn("已切到「" + ((c3 && c3.name) || selKey) + "」", 2200);
        renderAll();
        return;
      }
    });

    dom.on(detailEl, "change", function (e) {
      const t = dom.of(e.target);
      if (!t) return;
      if (t && t.hasAttribute && t.hasAttribute("data-mid")) {
        P.toggleModel(selKey, t.getAttribute("data-mid"), !!t.checked);
        renderAll();
        return;
      }
      if (t && t.id === "provModelSel") {
        const mdEl = dom.q(detailEl, "#provModelText");
        if (mdEl) mdEl.value = t.value;
      }
    });

    P.on(function () {
      try {
        renderAll();
      } catch (e) { swallow("ui.settings.models", e); }
    });
    renderAll();
    // First paint data: refresh preset metadata; if the selected preset channel has no list or a
    // stale one, pull it silently.
    P.refreshPresets().then(function () {
      renderAll();
      const k = parseKey(selKey);
      if (k && k.kind === "preset" && (!P.modelsAll(selKey).length || P.modelsStale(selKey))) {
        P.fetchModels(selKey).then(function () {
          renderAll();
        });
      }
    });
  }

  /** Custom per-model pricing: cfw_custom_pricing_v1, merged live by app.js calcCost on every turn. */
  function mountCustomPricingCard(): void {
    deps.copyReady(mountCustomPricingCardNow);
  }

  function mountCustomPricingCardNow(): void {
    services.slotRegistry.declareCard({
      id: "customPricingCard",
      slotId: "setModelApiSlot",
      build: function (slot) {
        const host = dom.of(slot);
        // Table guard and price validation live in services/ui/settings-custom-pricing.ts, the same
        // source cost/ledger reads. localStorage stays as the service-absent fallback.
        const K = "cfw_custom_pricing_v1";
        const cp = services.settingsCustomPricing;
        function read(): Record<string, unknown> {
          if (cp) return cp.table();
          try {
            const o = JSON.parse(localStorage.getItem(K) || "{}");
            return o && typeof o === "object" && !Array.isArray(o) ? o : {};
          } catch (e) {
            return {};
          }
        }
        function write(o: Record<string, unknown>): void {
          try {
            localStorage.setItem(K, JSON.stringify(o || {}));
          } catch (e) { swallow("ui.settings.models", e); }
        }
        const shell = services.cardShell.createCardShell({
          id: "customPricingCard",
          title: "自定义模型定价",
          extra: '<div class="settings-grid-2">'
            + '<label><span>模型 ID</span><input id="cpModel" type="text" placeholder="deepseek-v4-flash / qwen-max / gpt-4o ..."></label>'
            + '<label><span>缓存命中输入价</span><input id="cpCache" type="number" min="0" step="0.001" placeholder="0.02"></label>'
            + '<label><span>普通输入价</span><input id="cpInput" type="number" min="0" step="0.001" placeholder="1.00"></label>'
            + '<label><span>输出价</span><input id="cpOutput" type="number" min="0" step="0.001" placeholder="2.00"></label>'
            + "</div>"
            + '<div class="rowline"><div id="cpStatus" class="btn-spacer field-hint"></div><div class="btn-row btn-row--end"><button class="smallbtn" id="cpUseCurrent" type="button">填当前模型</button><button class="smallbtn" id="cpSave" type="button">保存定价</button><button class="smallbtn danger" id="cpDelete" type="button">删除此模型</button></div></div>'
            + '<div id="cpList" class="settings-mini-list"></div>',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const model = dom.q(card, "#cpModel"), cache = dom.q(card, "#cpCache"), input = dom.q(card, "#cpInput"), output = dom.q(card, "#cpOutput"), status = dom.q(card, "#cpStatus"), list = dom.q(card, "#cpList");
        function setMsg(t: string): void {
          if (status) status.textContent = t || "";
        }
        function fill(id: string): void {
          const all = read(), p = recOf(all[id]);
          model.value = id || "";
          cache.value = p.cache_hit != null ? String(p.cache_hit) : "";
          input.value = p.input != null ? String(p.input) : "";
          output.value = p.output != null ? String(p.output) : "";
        }
        function render(): void {
          const all = read(), ids = Object.keys(all).sort();
          if (!ids.length) {
            domSvc.setHtml(list, domSvc.htmlRaw('<div style="font-size:11px;color:var(--muted);padding-top:8px;">暂无自定义定价</div>'));
            return;
          }
          const frag = domSvc.frag();
          ids.forEach(function (id) {
            const p = recOf(all[id]);
            const btn = domSvc.el("button", { attrs: { type: "button", "data-id": id } });
            btn.appendChild(domSvc.el("span", {}, id));
            btn.appendChild(domSvc.el("small", {}, "in " + String(p.input == null ? "" : p.input) + " / out " + String(p.output == null ? "" : p.output)));
            frag.appendChild(btn);
          });
          domSvc.setHtml(list, frag);
        }
        dom.on(list, "click", function (e) {
          const b = dom.closest(e.target, "button[data-id]");
          if (b) fill(b.getAttribute("data-id"));
        });
        dom.on(dom.q(card, "#cpUseCurrent"), "click", function () {
          let id = "";
          try {
            const byo = services.byoProviderSvc && services.byoProviderSvc.get && services.byoProviderSvc.get();
            const modelSel = dom.byId("modelSel");
            id = (byo && byo.model) || (modelSel && modelSel.value) || "";
          } catch (e) { swallow("ui.settings.models", e); }
          fill(id);
          setMsg(id ? "已填入当前模型" : "没有可用的当前模型");
        });
        dom.on(dom.q(card, "#cpSave"), "click", function () {
          const id = (model.value || "").trim();
          // parsePrice returns null for invalid input; NaN makes the >= 0 checks below reject it
          // (null >= 0 is true in JS).
          function pr(s: string): number {
            const v = cp ? cp.parsePrice(s) : parseFloat(s);
            return v === null ? NaN : v;
          }
          const p = { cache_hit: pr(cache.value), input: pr(input.value), output: pr(output.value) };
          if (!id) {
            alert("先填写模型 ID");
            return;
          }
          if (!(p.cache_hit >= 0) || !(p.input >= 0) || !(p.output >= 0)) {
            alert("三个价格都要填数字，单位是 ¥/百万 token");
            return;
          }
          const all = read();
          all[id] = p;
          write(all);
          render();
          setMsg("已保存 " + id + " 的定价");
        });
        dom.on(dom.q(card, "#cpDelete"), "click", function () {
          const id = (model.value || "").trim();
          if (!id) return;
          const all = read();
          delete all[id];
          write(all);
          fill("");
          render();
          setMsg("已删除 " + id + " 的自定义定价");
        });
        render();
        return card;
      },
    });
  }

  return {
    mountDeepSeekKitCard: mountDeepSeekKitCard,
    mountByoCard: mountByoCard,
    mountCustomPricingCard: mountCustomPricingCard,
  };
}
