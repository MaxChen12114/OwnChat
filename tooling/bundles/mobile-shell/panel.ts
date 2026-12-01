/* tooling/bundles/mobile-shell/panel.ts
 * ─────────────────────────────────────────────────────────────────────
 * 手机态的 __panel 画布契约：把宿主留下的空壳补成能用的舞台，并把舞台 iframe 接进
 * call / call-result 协议。
 *
 * 为什么要补：桌面内容落在 __panel（panel-host.js 的右栏画布）；手机端 panel-host 在
 * <1024px 直接 return，__panel.open 恒回「画布未装配」，agent 的 stage_open 挂的东西无处可去。
 * 壳在手机态补齐同一份契约的 open/close/state/view/tools，把内容路由到沙盘页的覆盖式 iframe；
 * 桌面态由 unpatchPanel 原样还原。不改 panel-host、不改 stage-tools、不新增全局。
 * ─────────────────────────────────────────────────────────────────────
 */
import type { PanelApi, StageCallReply } from "./contracts";
import { api, win } from "./env";
import { go } from "./nav";
import { closeStage, openStage, showTab } from "./stage";
import { markNew, pages, renderWork, specOf } from "./work";
import { state } from "./state";

/** stage_call 的手机实现：把调用转发进舞台 iframe，协议与 panel-frame 的 call/call-result 一致。 */
let callSeq = 0;

/** 收窄一条 call-result 消息；形状不对返回 null（条件与 panel-frame 的应答逐条对应）。 */
function readStageCallReply(value: unknown, callId: string): StageCallReply | null {
  if (!value || typeof value !== "object") return null;
  if (!("__panel" in value) || value.__panel !== 1) return null;
  if (!("type" in value) || value.type !== "call-result") return null;
  if (!("data" in value) || !value.data || typeof value.data !== "object") return null;
  const data = value.data;
  if (!("id" in data) || data.id !== callId) return null;
  const ok = "ok" in data ? !!data.ok : false;
  const result = "result" in data ? data.result : undefined;
  const error = "error" in data ? String(data.error || "画布调用失败") : "画布调用失败";
  return { ok: ok, result: result, error: error };
}

export function stageCall(fn: string, args?: unknown, timeoutMs?: unknown, id?: string): Promise<unknown> {
  const name = String(fn || "").trim();
  if (!name) return Promise.reject(new Error("stage_call 需要 fn"));
  const target = id ? win.hostApi.service("panelTabs").byId(state.tabs, id) : win.hostApi.service("panelTabs").active(state.tabs);
  if (!target) return Promise.reject(new Error("画布是空的 —— 先用 stage_open 打开一个页面"));
  if (target.id !== state.tabs.activeId) {
    state.tabs = win.hostApi.service("panelTabs").activate(state.tabs, target.id);
    renderWork();
    showTab(win.hostApi.service("panelTabs").active(state.tabs));
  }
  const found = document.querySelector("#shStageBox iframe");
  const f = found instanceof HTMLIFrameElement ? found : null;
  const frameWin = f && f.contentWindow;
  if (!frameWin) return Promise.reject(new Error("沙盘画布还没就绪 —— 先在沙盘页打开这个内容"));
  const ms = Math.max(1000, Math.min(120000, parseInt(String(timeoutMs || 0), 10) || 15000));
  const callId = "sh" + (++callSeq);
  return new Promise(function (resolve, reject) {
    let timer = 0;
    function cleanup() { win.removeEventListener("message", onMsg); win.clearTimeout(timer); }
    function onMsg(ev: MessageEvent) {
      const d = readStageCallReply(ev.data, callId);
      if (!d) return;
      if (ev.source && ev.source !== frameWin) return;
      cleanup();
      if (d.ok) resolve(d.result);
      else reject(new Error(d.error));
    }
    timer = win.setTimeout(function () {
      cleanup();
      reject(new Error("画布没有回应 " + name + "（" + Math.round(ms / 1000) + " 秒）"));
    }, ms);
    win.addEventListener("message", onMsg);
    try { frameWin.postMessage({ __panel: 1, type: "call", data: { id: callId, fn: name, args: args } }, "*"); }
    catch (e) { cleanup(); reject(e); }
  });
}

/** 桌面宿主画布的原成员（只记壳替换过的那一组，unpatchPanel 按原键还原）。 */
let panelOrig: Record<string, unknown> | null = null;

/** 手机态把 __panel 的空壳补成能用的画布；桌面态由 unpatchPanel 还原。 */
export function patchPanel(): void {
  const p = api("panel");
  if (!isPanelApi(p) || p.v !== 1) return;
  // p 与 panel 是同一个画布对象：openPage 转发与成员替换都写在这里，读代码不必回看收窄条件。
  const panel: PanelApi = p;
  if (!panelOrig) {
    panelOrig = {
      open: p.open, openPage: p.openPage, expand: p.expand, close: p.close,
      state: p.state, view: p.view, tools: p.tools, call: p.call,
    };
  }
  p.open = function (spec) {
    spec = spec || {};
    state.tabs = win.hostApi.service("panelTabs").open(state.tabs, spec, pages(), { now: Date.now(), seq: ++state.pageSeq });
    const tab = win.hostApi.service("panelTabs").active(state.tabs);
    if (!tab) return { ok: false, error: "至少给 page / url / html / text 之一。" };
    const nextSpec = specOf(tab);
    renderWork();
    // 当前内容**立即生效**：桌面有顶栏 ⊞ 可展开，手机没有，所以 state/view/call
    // 必须马上认这份 spec；只是不切页、不弹 iframe（不抢用户的屏幕）。
    state.stageSpec = nextSpec;
    if (state.current === "work") {
      if (nextSpec) openStage(nextSpec, tab.id);
      markNew(false);
    } else {
      markNew(true);               // 在对话里：只点亮 tab，点进沙盘即展开
    }
    return { ok: true, mode: nextSpec ? nextSpec.mode : "", title: tab.title, id: tab.id };
  };
  p.openPage = function (id) { return panel.open({ pageId: id }); };
  p.expand = function () { go("work"); };
  p.close = function (id) {
    const target = id || state.tabs.activeId;
    if (!target) return { ok: true, id: "" };
    const next = win.hostApi.service("panelTabs").close(state.tabs, target, { now: Date.now() });
    if (next === state.tabs) return { ok: false, error: "没有这个标签：" + target };
    state.tabs = next;
    renderWork();
    if (state.stageTabId === target) {
      const active = win.hostApi.service("panelTabs").active(state.tabs);
      if (active) showTab(active); else closeStage(true);
    }
    markNew(false);
    return { ok: true, id: target };
  };
  p.state = function () {
    const tab = win.hostApi.service("panelTabs").active(state.tabs);
    return {
      expanded: state.current === "work", width: win.innerWidth,
      view: state.stageSpec ? "canvas" : "activity", tab: "fishbowl",
      hasContent: state.tabs.tabs.length > 0, activeId: state.tabs.activeId,
      title: tab ? tab.title : "",
      tabs: state.tabs.tabs.map(function (t) {
        return { id: t.id, title: t.title, pageId: t.pageId, icon: t.icon, active: t.id === state.tabs.activeId };
      }),
      catalog: pages().map(function (pg) {
        return { id: pg.id, title: pg.label, url: pg.href || "", icon: pg.icon || "" };
      }),
    };
  };
  p.view = function (name) {
    if (name !== "canvas" || !state.stageSpec) return;
    go("work");
    const tab = win.hostApi.service("panelTabs").active(state.tabs);
    if (tab) showTab(tab);
  };
  p.tools = function () {
    return pages().map(function (pg) {
      return { id: pg.id, title: pg.label, url: pg.href || "", icon: pg.icon || "" };
    });
  };
  p.call = stageCall;
}

/** 结构探针：v 是数字、open 是函数即视为画布契约；不用断言，也不给任何类型开后门。 */
function isPanelApi(value: unknown): value is PanelApi {
  if (!value || typeof value !== "object") return false;
  if (!("v" in value) || typeof value.v !== "number") return false;
  if (!("open" in value) || typeof value.open !== "function") return false;
  return true;
}

/** 桌面态：把宿主画布的原成员逐键还回去。 */
export function unpatchPanel(): void {
  const p = api("panel");
  if (!isPanelApi(p) || !panelOrig) return;
  Object.keys(panelOrig).forEach(function (k) { p[k] = panelOrig[k]; });
  panelOrig = null;
}
