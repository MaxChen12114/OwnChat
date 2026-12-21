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
import { adoptPanelTabs, panelTabs, state } from "./state";
import { PANEL_PATCH_INTERVAL_MS, keepPolling } from "./retry";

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
  // 状态机晚于壳加载：未接管前拒绝得可读，不是同步抛异常。
  const tabs = panelTabs();
  if (!tabs) return Promise.reject(new Error("标签状态机未就绪（页面仍在启动），请稍后重试"));
  const target = id ? tabs.byId(state.tabs, id) : tabs.active(state.tabs);
  if (!target) return Promise.reject(new Error("画布是空的 —— 先用 stage_open 打开一个页面"));
  if (target.id !== state.tabs.activeId) {
    state.tabs = tabs.activate(state.tabs, target.id);
    renderWork();
    showTab(tabs.active(state.tabs));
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
/** 被替换的那个画布对象：panelSvc 可能在壳启动之后才由 runtimeCore 挂载（db/transport 就绪）。 */
let panelObj: PanelApi | null = null;
/** 等待 panelSvc 出现的重试计时器（只留一个）。 */
let patchTimer = 0;

/** 画布对象：宿主注册表优先，旧 `__panel` 兜底（L1a 收口前的页面）。 */
function panelApi(): PanelApi | null {
  const viaHost = win.hostApi.service("panelSvc");
  if (isPanelApi(viaHost) && viaHost.v === 1) return viaHost;
  const legacy = api("panel");
  if (isPanelApi(legacy) && legacy.v === 1) return legacy;
  return null;
}

/** 手机态把画布的空壳补成能用的舞台；桌面态由 unpatchPanel 还原。 */
export function patchPanel(): boolean {
  const panel = panelApi();
  if (!panel) return false;
  // Same object already patched: keep the originals and the wrappers in place.
  if (panelObj === panel && panelOrig) return true;
  panelObj = panel;
  panelOrig = {
    open: panel.open, openPage: panel.openPage, expand: panel.expand, close: panel.close,
    state: panel.state, view: panel.view, tools: panel.tools, call: panel.call,
  };
  panel.open = function (spec) {
    spec = spec || {};
    const tabs = panelTabs();
    if (!tabs) return { ok: false, error: "标签状态机未就绪，请稍后重试。" };
    state.tabs = tabs.open(state.tabs, spec, pages(), { now: Date.now(), seq: ++state.pageSeq });
    const tab = tabs.active(state.tabs);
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
  panel.openPage = function (id) { return panel.open({ pageId: id }); };
  panel.expand = function () { go("work"); };
  panel.close = function (id) {
    const tabs = panelTabs();
    if (!tabs) return { ok: false, error: "标签状态机未就绪，请稍后重试。" };
    const target = id || state.tabs.activeId;
    if (!target) return { ok: true, id: "" };
    const next = tabs.close(state.tabs, target, { now: Date.now() });
    if (next === state.tabs) return { ok: false, error: "没有这个标签：" + target };
    state.tabs = next;
    renderWork();
    if (state.stageTabId === target) {
      const active = tabs.active(state.tabs);
      if (active) showTab(active); else closeStage(true);
    }
    markNew(false);
    return { ok: true, id: target };
  };
  panel.state = function () {
    const tabs = panelTabs();
    const tab = tabs ? tabs.active(state.tabs) : null;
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
  panel.view = function (name) {
    if (name !== "canvas" || !state.stageSpec) return;
    go("work");
    const tabs = panelTabs();
    const tab = tabs ? tabs.active(state.tabs) : null;
    if (tab) showTab(tab);
  };
  panel.tools = function () {
    return pages().map(function (pg) {
      return { id: pg.id, title: pg.label, url: pg.href || "", icon: pg.icon || "" };
    });
  };
  panel.call = stageCall;
  return true;
}

/**
 * 等 panelSvc 挂载后再补画布，并顺手接管晚到的 panelTabs。
 *
 * 2026-12-16 第二刀：壳前移到 slot-registry 之后，panelTabs（第 206 项）与 panelSvc（第 208 项
 * 之后由 runtimeCore 挂载，db/transport 就绪才 apply）都比壳晚得多 —— 慢设备上 10s 级也正常。
 * 所以按 500ms 轮询；window.load 之后再给 60 次（30 秒）窗口，任何一个成功后停止。
 * 加载完成前不消耗预算（页面自己还没 load，panelSvc 不可能更晚）。
 */
export function patchPanelWhenReady(): void {
  if (adoptPanelTabs()) renderWork(state.workSeg);
  if (patchPanel()) return;
  if (patchTimer) win.clearTimeout(patchTimer);
  let tries = 0;
  const tick = function (): void {
    patchTimer = 0;
    if (adoptPanelTabs()) renderWork(state.workSeg);
    if (patchPanel()) return;
    if (document.readyState === "complete") tries++;
    if (keepPolling(document.readyState, tries)) patchTimer = win.setTimeout(tick, PANEL_PATCH_INTERVAL_MS);
  };
  patchTimer = win.setTimeout(tick, PANEL_PATCH_INTERVAL_MS);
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
  if (patchTimer) { win.clearTimeout(patchTimer); patchTimer = 0; }
  if (!panelObj || !panelOrig) return;
  Object.keys(panelOrig).forEach(function (k) { panelObj[k] = panelOrig[k]; });
  panelObj = null;
  panelOrig = null;
}
