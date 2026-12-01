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
import type { ByoModel, El, ProviderModel, SettingsDeps } from "./deps";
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
}

/** A scroll position tagged with the channel it belongs to. */
interface ChannelScroll {
  key: string;
  top: number;
}

/** The model cards' mount entries plus the byo facade this product publishes. */
export interface ModelsSettings {
  mountDeepSeekKitCard(): void;
  mountByoCard(): void;
  mountCustomPricingCard(): void;
  /** Frozen `window.byoProviderSvc`: the active custom provider as one endpoint+model pair. */
  byoProvider: { get(): ByoModel | null };
}

/**
 * Build the model cards and the byo facade.
 * @param deps - platform and service ports resolved by tooling/l0/wiring/settings.js.
 * @returns The card mount functions and the facade the adapter publishes.
 */
export function createModelsSettings(deps: SettingsDeps): ModelsSettings {
  const dom = deps.dom;
  const ui = deps.ui;
  const services = deps.services;

  /**
   * Frozen byo facade: the registry's active custom provider, or a v2 localStorage fallback for an
   * old cached page. The fallback also requires activeId to hit — the old "any provider in the list
   * hijacks every request" bug is fixed by that requirement.
   */
  const byoProvider = {
    get(): ByoModel | null {
      try {
        const providers = services.providersSvc;
        if (providers && providers.byoSnapshot) return providers.byoSnapshot();
      } catch (e) { swallow("ui.settings.models", e); }
      try {
        const o = JSON.parse(localStorage.getItem("cfw_byo_providers_v2") || "null");
        if (o && Array.isArray(o.providers) && o.activeId) {
          let p = null;
          for (let i = 0; i < o.providers.length; i++) if (o.providers[i].id === o.activeId) p = o.providers[i];
          if (p && p.endpoint && p.model) {
            const out: ByoModel = {
              id: p.id,
              name: p.name,
              endpoint: p.endpoint,
              model: p.model,
              supportsThinking: !!p.supportsThinking,
              needsReasoningHistory: !!p.needsReasoningHistory,
              models: Array.isArray(p.models) ? p.models : [],
            };
            if (typeof p.apiKey === "string" && p.apiKey) out.apiKey = p.apiKey;
            return out;
          }
        }
      } catch (e) { swallow("ui.settings.models", e); }
      return null;
    },
  };

  /**
   * DeepSeek toolkit card: read_url / safety_check are server-side built-in tools that the worker
   * only attaches to DeepSeek channels. Web search has its own card; cloud speech lives in the voice
   * category. The card's tip is a bare span without the info glyph, so it rides in `extra`.
   */
  function mountDeepSeekKitCard(): void {
    services.slotRegistry.declareCard({
      id: "deepseekKitCard",
      slotId: "setModelApiSlot",
      build: function (slot) {
        const host = dom.of(slot);
        // Keys and the "only '1' is on" normalization live in services/ui/settings-deepseek-kit.ts,
        // the same source prompt-profile.deepseekKitPayload reads.
        const kit = services.settingsDeepSeekKit;
        const KIT = kit.KEYS;
        const shell = services.cardShell.createCardShell({
          id: "deepseekKitCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/></svg>DeepSeek 全家桶',
          desc: "服务端内置工具，选 DeepSeek 渠道即自动生效：<b>读链接</b>把消息里的网址交给服务端抓取；<b>安全校验</b>对输入输出做基础筛查。按量计费，Key 只在你的 Worker 里。<b>仅本设备</b>。",
          extra: '<div class="ds-kit-sec"><div class="ds-kit-hd">服务端工具</div>'
            + '<label class="ds-kit-row"><input type="checkbox" id="dsReadUrl"><span>读链接 <span style="opacity:.6">— 模型自行抓取消息里的 URL</span></span></label>'
            + '<label class="ds-kit-row"><input type="checkbox" id="dsSafety"><span>安全校验 <span style="opacity:.6">— 输入输出基础筛查，按次计费</span></span></label></div>'
            + '<div id="kitStatus" style="font-size:11px;color:var(--muted);margin-top:8px;"></div>'
            + '<div class="settings-tip"><span>联网搜索用「对话」分类的「联网搜索」卡，那里已支持 DeepSeek 搜索，不在这里重复。<b>云端语音</b>在「语音」分类，网页版与访客都能用。</span></div>',
        });
        const card = dom.of(shell.card);
        const css = dom.make("style");
        css.textContent = [
          "#deepseekKitCard .ds-kit-sec{margin-top:12px;border-top:1px solid var(--border-soft,var(--border,#333));padding-top:10px}",
          "#deepseekKitCard .ds-kit-hd{font-size:12px;color:var(--muted);margin-bottom:4px}",
          "#deepseekKitCard .ds-kit-row{display:flex;align-items:flex-start;gap:8px;cursor:pointer;font-size:12.5px;line-height:1.5;margin-top:7px}",
          "#deepseekKitCard .ds-kit-row input{flex:0 0 auto;margin:2px 0 0;accent-color:var(--ac)}",
        ].join("\n");
        card.appendChild(css);
        host.appendChild(card);
        const st = dom.of(shell.q("kitStatus"));
        function status(msg: string): void {
          if (st) st.textContent = msg || "";
        }
        // Both checkboxes are the plain reflect/listen/write shape, so bindToggle carries them with
        // the status message on onChange.
        services.bindEl.bindToggle(card, "#dsReadUrl", {
          key: KIT.readUrl,
          read: function () {
            return kit.read(KIT.readUrl);
          },
          write: function (on: boolean) {
            kit.write(KIT.readUrl, on);
          },
          fallbackGet: null,
          fallbackSet: null,
          onChange: function (on: boolean) {
            status(on ? "已开启读链接" : "已关闭读链接");
          },
        });
        services.bindEl.bindToggle(card, "#dsSafety", {
          key: KIT.safety,
          read: function () {
            return kit.read(KIT.safety);
          },
          write: function (on: boolean) {
            kit.write(KIT.safety, on);
          },
          fallbackGet: null,
          fallbackSet: null,
          onChange: function (on: boolean) {
            status(on ? "已开启安全校验" : "已关闭安全校验");
          },
        });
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
    const INP = "width:100%;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;";
    const LBL = "font-size:12px;color:var(--muted);display:block;margin-bottom:4px;";
    const BTN = "cursor:pointer;text-align:left;width:100%;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:12px;line-height:1.5;";

    const card = dom.make("div");
    card.className = "card";
    card.id = "byoProviderCard";
    domSvc.setHtml(
      card,
      domSvc.htmlRaw(
        "<h4>聊天模型 · 渠道管理</h4>" +
          "<p>聊天走哪个模型渠道，这里说了算。左侧选渠道（点击即切换），右侧看详情：拉取模型列表、<b>勾选要用的模型</b>（未勾选的不会出现在顶栏下拉里）。" +
          "「预设渠道」的 Key 在服务端 Worker 里（本页只见状态）；「自定义渠道」可接任意 OpenAI 兼容端点（云厂商 / 本地 vLLM、ollama、LM Studio），<b>API Key 随账号同步</b>（存在你自己的 Cloudflare KV，换设备不用重填）。</p>" +
          '<div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:10px;align-items:flex-start;">' +
          '<div id="provList" style="flex:0 0 190px;min-width:158px;display:flex;flex-direction:column;gap:4px;"></div>' +
          '<div id="provDetail" style="flex:1;min-width:230px;border-left:1px solid var(--border,#333);padding-left:12px;"></div>' +
          "</div>",
      ),
    );
    // The panel was all inline styles, which cannot express hover and drifts per row. One scoped
    // stylesheet inside the card (every class prefixed prov-) fixes that; the markup uses classes.
    const cardCss = dom.make("style");
    cardCss.textContent = [
      "#byoProviderCard .prov-sec{margin-top:14px}",
      "#byoProviderCard .prov-sec-hd{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
      "#byoProviderCard .prov-sec-title{font-size:12.5px;font-weight:600}",
      "#byoProviderCard .prov-chip{font-size:11px;line-height:18px;color:var(--muted);border:1px solid var(--border,#333);border-radius:999px;padding:0 8px;white-space:nowrap}",
      "#byoProviderCard .prov-toolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:8px}",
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
    function keyTag(c: { kind: string; detail?: Record<string, unknown> }): string {
      const detail: Record<string, unknown> = c.detail || {};
      if (c.kind === "preset") {
        return detail.configured === true ? "Key 已配置" : detail.configured === false ? "Key 未配置" : "";
      }
      return detail.model ? "模型 " + detail.model : "未选模型";
    }

    function renderList(): void {
      const chs = P.channels(), act = activeKey(), eff = P.effectiveKey(curMode());
      const frag = domSvc.frag();
      let hasContent = false;
      if (_guest) {
        frag.appendChild(domSvc.el("div", { style: "font-size:11px;color:var(--muted);margin:0 0 6px;" }, "访客模式：预设渠道已关闭，请新增自己的自定义渠道。"));
        hasContent = true;
      }
      let curKind = "";
      chs.forEach(function (c) {
        if (c.kind !== curKind) {
          curKind = c.kind;
          frag.appendChild(
            domSvc.el(
              "div",
              { style: "font-size:11px;color:var(--muted);margin:" + (hasContent ? "8px" : "0") + " 0 2px;" },
              c.kind === "preset" ? "预设渠道（服务端 Key）" : "自定义直连（账号同步）",
            ),
          );
          hasContent = true;
        }
        const isAct = act === c.key, isEff = !act && eff === c.key, isSel = selKey === c.key;
        const btn = domSvc.el("button", { attrs: { type: "button", "data-key": c.key }, style: BTN + (isSel ? "border-color:var(--accent,#7aa2f7);" : "") });
        const strong = domSvc.el("b", { style: "font-size:12.5px;" }, c.name || "");
        if (isAct) strong.appendChild(domSvc.el("span", { style: "color:var(--accent,#7aa2f7);" }, "　● 使用中"));
        else if (isEff) strong.appendChild(domSvc.el("span", { style: "color:var(--muted);" }, "　○ 跟随免费/快速"));
        btn.appendChild(strong);
        btn.appendChild(domSvc.el("small", { style: "color:var(--muted);font-size:11px;display:block;margin-top:1px;word-break:break-all;" }, keyTag(c)));
        frag.appendChild(btn);
      });
      frag.appendChild(domSvc.el("button", { attrs: { type: "button", "data-new": "1" }, style: BTN + "border-style:dashed;color:var(--muted);" }, "＋ 新增自定义渠道"));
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
        const toolbar = domSvc.el("div", { class: "prov-toolbar" });
        toolbar.appendChild(domSvc.el("button", { class: "smallbtn", attrs: { type: "button", id: "provSelAll" } }, "全选"));
        toolbar.appendChild(domSvc.el("button", { class: "smallbtn", attrs: { type: "button", id: "provSelRec" } }, "恢复推荐"));
        toolbar.appendChild(domSvc.el("button", { class: "smallbtn", attrs: { type: "button", id: "provSelNone" } }, "清空"));
        toolbar.appendChild(domSvc.el("span", { class: "prov-hint" }, "勾选 = 出现在顶栏下拉"));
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
        title.appendChild(domSvc.el("span", { style: "font-size:11px;color:var(--muted);font-weight:400;" }, "　预设渠道 · " + String(m.label || "")));
        frag.appendChild(title);
        frag.appendChild(
          domSvc.el(
            "div",
            { style: "font-size:12px;color:var(--muted);margin-top:4px;" },
            "服务端渠道：API Key 存在 Worker 环境变量（" + String(m.keyEnv || "") + "），本页面不见 Key、不能改。",
          ),
        );
        const endpointField = domSvc.el("div", { style: "margin-top:10px;" });
        endpointField.appendChild(domSvc.el("label", { style: LBL }, "Endpoint（只读）"));
        endpointField.appendChild(
          domSvc.el("input", { attrs: { readonly: true, value: String(m.endpoint || "") }, style: INP + "color:var(--muted);font-size:12px;" }),
        );
        frag.appendChild(endpointField);
        // Status and default model used to share one line; a long id wrapped it into a mess, so
        // they are a wrapping info row.
        const meta = domSvc.el("div", { class: "prov-meta" });
        const conf = domSvc.el("span");
        if (m.configured === true) {
          conf.appendChild(domSvc.el("span", { style: "color:#4caf50;" }, "✓ 已配置"));
        } else if (m.configured === false) {
          conf.appendChild(domSvc.el("span", { style: "color:#e57373;" }, "✗ 未配置"));
          conf.appendChild(domSvc.text("（部署侧执行 wrangler secret put " + String(m.keyEnv || "") + "）"));
        } else {
          conf.appendChild(domSvc.el("span", { style: "color:var(--muted);" }, "状态未知（没连上服务端）"));
        }
        meta.appendChild(conf);
        meta.appendChild(domSvc.el("span", { class: "prov-hint" }, "默认模型"));
        meta.appendChild(domSvc.el("code", { class: "prov-code" }, String(m.defaultModel || "（无）")));
        frag.appendChild(meta);
        frag.appendChild(modelsBlock(selKey));
        const actions = domSvc.el("div", { class: "btns", style: "margin-top:12px;" });
        actions.appendChild(useBtn(selKey, true));
        frag.appendChild(actions);
      } else {
        const p = detail;
        const enabled = P.enabledModels(selKey);
        const title = domSvc.el("div", { style: "font-weight:600;font-size:14px;" }, String(p.name || c.id));
        title.appendChild(domSvc.el("span", { style: "font-size:11px;color:var(--muted);font-weight:400;" }, "　自定义直连 · Key 随账号同步"));
        frag.appendChild(title);
        const nameField = domSvc.el("div", { style: "margin-top:10px;" });
        nameField.appendChild(domSvc.el("label", { style: LBL }, "名称"));
        nameField.appendChild(domSvc.el("input", { attrs: { id: "provName", value: String(p.name || "") }, style: INP }));
        frag.appendChild(nameField);
        const endpointField = domSvc.el("div", { style: "margin-top:8px;" });
        endpointField.appendChild(domSvc.el("label", { style: LBL }, "Endpoint（/v1/chat/completions 全路径，或 /v1 base）"));
        endpointField.appendChild(
          domSvc.el("input", {
            attrs: { id: "provEndpoint", value: String(p.endpoint || ""), placeholder: "https://integrate.api.nvidia.com/v1/chat/completions" },
            style: INP,
          }),
        );
        frag.appendChild(endpointField);
        const keyField = domSvc.el("div", { style: "margin-top:8px;" });
        keyField.appendChild(domSvc.el("label", { style: LBL }, "API Key（本地 vLLM/ollama/LM Studio 可留空）"));
        keyField.appendChild(
          domSvc.el("input", { attrs: { id: "provKey", type: "password", value: String(p.apiKey || ""), placeholder: "Bearer Token" }, style: INP }),
        );
        frag.appendChild(keyField);
        const modelRow = domSvc.el("div", { class: "rowline", style: "margin-top:8px;align-items:center;gap:8px;" });
        modelRow.appendChild(domSvc.el("label", { style: LBL + "margin:0;min-width:34px;" }, "模型"));
        const modelSel = domSvc.el("select", { attrs: { id: "provModelSel" }, style: INP + "flex:1;min-width:0;" });
        if (enabled.length) {
          enabled.forEach(function (mm) {
            modelSel.appendChild(
              domSvc.el("option", { attrs: { value: mm.id, selected: p.model === mm.id ? true : undefined } }, mm.id),
            );
          });
        } else {
          modelSel.appendChild(domSvc.el("option", { attrs: { value: "" } }, "— 启用模型为空 —"));
        }
        modelRow.appendChild(modelSel);
        frag.appendChild(modelRow);
        const textRow = domSvc.el("div", { style: "margin-top:6px;" });
        textRow.appendChild(
          domSvc.el("input", {
            attrs: { id: "provModelText", value: String(p.model || ""), placeholder: "手填 fallback：gpt-4o / glm-4-plus / qwen-max ..." },
            style: INP,
          }),
        );
        frag.appendChild(textRow);
        const thinkRow = domSvc.el("div", { class: "rowline", style: "margin-top:8px;align-items:center;gap:8px;" });
        thinkRow.appendChild(domSvc.el("label", { style: LBL + "margin:0;min-width:64px;" }, "思考支持"));
        const thinkSel = domSvc.el("select", { attrs: { id: "provThinkingStyle" }, style: INP + "flex:1;min-width:0;" });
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
        thinkRow.appendChild(thinkSel);
        frag.appendChild(thinkRow);
        frag.appendChild(modelsBlock(selKey));
        const actions = domSvc.el("div", { class: "btns", style: "margin-top:12px;" });
        actions.appendChild(useBtn(selKey, !!(p.endpoint && p.model), "先保存端点与模型，再启用"));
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
      return { key: selKey, name: g("provName"), endpoint: g("provEndpoint"), apiKey: g("provKey"), model: g("provModelText"), sel: g("provModelSel"), thinkingStyle: g("provThinkingStyle") };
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

    // Left column: click switches immediately.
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
      const k = parseKey(key), c = findChannel(key);
      if (activeKey() !== key) {
        const cd: Record<string, unknown> = (c && c.detail) || {};
        if (k && k.kind === "custom" && c && (!cd.endpoint || !cd.model)) {
          toastFn("这个渠道还没填端点/模型 · 先在右侧填好，再启用", 3200);
        } else {
          P.setActive(key);
          toastFn("已切到「" + ((c && c.name) || key) + "」后续聊天走它", 2600);
        }
      }
      renderAll();
    });

    // Right column: pull / check / save / delete / enable.
    dom.on(detailEl, "click", async function (e) {
      const t = e.target;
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
        const model = ((mdEl && mdEl.value) || (selEl && selEl.value) || "").trim();
        const thinkStyle = (styleEl && styleEl.value) || "deepseek";
        P.saveCustom(pid, {
          name: (nameEl.value || "").trim() || "未命名服务商",
          endpoint: (epEl.value || "").trim(),
          apiKey: (kyEl.value || "").trim(),
          model: model,
          supportsThinking: thinkStyle !== "none",
          thinkingStyle: thinkStyle === "onoff" ? "vllm" : thinkStyle === "none" ? "none" : thinkStyle === "effort" ? "effort" : "deepseek",
          needsReasoningHistory: thinkStyle !== "none",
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
      const t = e.target;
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
          desc: "给自定义直连或候选池里的新模型补价格。单位是 <b>¥ / 百万 token</b>；保存后费用估算立即生效，并随云同步跨端保存。",
          extra: '<div class="settings-grid-2">'
            + '<label><span>模型 ID</span><input id="cpModel" type="text" placeholder="deepseek-v4-flash / qwen-max / gpt-4o ..."></label>'
            + '<label><span>缓存命中输入价</span><input id="cpCache" type="number" min="0" step="0.001" placeholder="0.02"></label>'
            + '<label><span>普通输入价</span><input id="cpInput" type="number" min="0" step="0.001" placeholder="1.00"></label>'
            + '<label><span>输出价</span><input id="cpOutput" type="number" min="0" step="0.001" placeholder="2.00"></label>'
            + "</div>"
            + '<div class="rowline" style="margin-top:10px;"><div id="cpStatus" style="font-size:11px;color:var(--muted);flex:1;"></div><div class="btns"><button class="smallbtn" id="cpUseCurrent" type="button">填当前模型</button><button class="smallbtn" id="cpSave" type="button">保存定价</button><button class="smallbtn danger" id="cpDelete" type="button">删除此模型</button></div></div>'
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
    byoProvider: byoProvider,
  };
}
