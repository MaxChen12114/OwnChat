/* tooling/bundles/mobile-shell/stage.ts
 * ─────────────────────────────────────────────────────────────────────
 * 内容舞台：沙盘页之上那一层覆盖式 iframe / 纯文本视图，以及「哪个标签归舞台所有」的切换。
 *
 * 手机只保留一个前台舞台：切标签时按目标标签重建 iframe，后台标签不进内存；同一个标签重复
 * 进入不重载（沙盘世界不会莫名其妙换一张）。返回只隐藏不销毁 iframe，再进即复用。
 *
 * 自家页要读同源 localStorage 的主题，不套 sandbox；内联 HTML 与外链进隔离沙箱。
 * ─────────────────────────────────────────────────────────────────────
 */
import type { StageSpec } from "./contracts";
import { win } from "./env";
import { markNew, pages, renderWork, specOf } from "./work";
import { build } from "./shell-dom";
import { panelTabs, state } from "./state";

/** 舞台里当前这套沙盘 iframe 的握手监听；换 iframe / 清空时必须拆掉，避免旧引用泄漏。 */
let wiredHandler: ((ev: MessageEvent) => void) | null = null;

/** 只有站内内置沙盘才走 host-ready 协议；外链跨源页面一律不发消息、不碰它的 DOM。 */
function isBuiltInSandbox(raw: string): boolean {
  try {
    const u = new URL(raw, win.location.href);
    if (u.origin !== win.location.origin) return false;
    return u.pathname === "/tools/sandbox/index.html" || u.pathname === "/tools/sandbox/" || u.pathname === "/tools/sandbox";
  } catch (e) {
    return false;
  }
}

function unwireSandbox(): void {
  if (wiredHandler) win.removeEventListener("message", wiredHandler);
  wiredHandler = null;
}

/** 告诉内置沙盘「宿主接管了工具栏」：页内 #panel 隐藏，只留舞台这一条页头。 */
function postHostReady(frame: HTMLIFrameElement, title: string): void {
  const fw = frame.contentWindow;
  if (!fw) return;
  try {
    fw.postMessage({ __panel: 1, type: "host-ready", data: { title: title } }, win.location.origin);
  } catch (e) {
    swallow("bundles.mobile-shell.stage", e);
  }
}

/**
 * 接上内置沙盘的两条握手路径：iframe load 后主动发 host-ready；页面自己先发 ready 时也回一次。
 * 两条都只对同源内置沙盘生效，且页面端对重复 host-ready 是幂等的（只隐藏 #panel + postState）。
 */
function wireSandbox(frame: HTMLIFrameElement, title: string): void {
  unwireSandbox();
  const send = function (): void { postHostReady(frame, title); };
  frame.addEventListener("load", send);
  const onMsg = function (ev: MessageEvent): void {
    if (ev.source !== frame.contentWindow) return;
    const d: unknown = ev.data;
    if (!d || typeof d !== "object") return;
    if (Reflect.get(d, "__panel") !== 1 || Reflect.get(d, "type") !== "ready") return;
    send();
  };
  win.addEventListener("message", onMsg);
  wiredHandler = onMsg;
}

/**
 * 在沙盘页里打开一份内容。
 * @param spec - 舞台内容；`tabId` 非空时表示这份内容归该标签所有。
 */
export function openStage(spec: StageSpec | null | undefined, tabId?: string): void {
  build();
  spec = spec || {};
  const host = document.getElementById("shStage");
  const box = document.getElementById("shStageBox");
  const titleEl = document.getElementById("shStageTitle");
  if (!host || !box) return;
  if (titleEl) titleEl.textContent = String(spec.title || "内容");
  const same = !!tabId && tabId === state.stageTabId && !!box.firstChild;
  if (!same) {
    state.stageTabId = tabId || "";
    unwireSandbox();
    box.innerHTML = "";
    if (spec.mode === "shell-empty") {
      // 未配置沙盘：壳内主题化空态卡，不打开硬编码深色的 host-html 启动引导。
      const note = document.createElement("div");
      note.className = "sh-stage-note";
      const head = document.createElement("b");
      head.textContent = String(spec.title || "沙盘");
      const body = document.createElement("p");
      body.textContent = String(spec.text || "");
      note.appendChild(head);
      note.appendChild(body);
      box.appendChild(note);
    } else if (spec.text != null && !spec.url && spec.html == null) {
      const pre = document.createElement("pre");
      pre.className = "sh-stage-text";
      pre.textContent = String(spec.text);
      box.appendChild(pre);
    } else {
      const f = document.createElement("iframe");
      f.setAttribute("title", String(spec.title || "沙盘内容"));
      f.setAttribute("loading", "lazy");
      // 自家页要读同源 localStorage 的主题，不套 sandbox；内联 HTML 与外链进隔离沙箱
      if (spec.mode === "host-html" || spec.mode === "external") f.setAttribute("sandbox", "allow-scripts allow-forms allow-popups");
      if (spec.url) {
        const rawUrl = String(spec.url);
        if (isBuiltInSandbox(rawUrl)) wireSandbox(f, String(spec.title || "沙盘"));
        f.src = rawUrl;
      } else {
        f.srcdoc = String(spec.html || "");
      }
      box.appendChild(f);
    }
  }
  const openBtn = host.querySelector("[data-stage-open]");
  if (openBtn instanceof HTMLElement) openBtn.hidden = !spec.url;
  state.stageSpec = spec;
  host.hidden = false;
}

/** @param clear - 真清空（stage_close）；否则只收起视图，iframe 留着复用。 */
export function closeStage(clear?: boolean): void {
  const host = document.getElementById("shStage");
  if (host) host.hidden = true;
  if (!clear) return;
  unwireSandbox();
  const box = document.getElementById("shStageBox");
  if (box) box.innerHTML = "";
  state.stageSpec = null;
  state.stageTabId = "";
}

/** 在新窗口打开舞台当前 URL（纯文本 / 内联内容没有 URL，按键静默无效）。 */
export function openStageWindow(): void {
  if (!state.stageSpec || !state.stageSpec.url) return;
  try { win.open(String(state.stageSpec.url), "_blank", "noopener"); } catch (e) { swallow("bundles.mobile-shell.stage", e); }
}

/** 把某个标签的内容铺到舞台上；标签没有内容时清空舞台。 */
export function showTab(tab: PanelTabRecord | null): void {
  const spec = specOf(tab);
  if (!spec) { closeStage(true); return; }
  openStage(spec, tab ? tab.id : "");
  markNew(false);
}

/** 打开目录里的一页：走同一个标签状态机（去重 / 排序规则与桌面一致）。 */
export function openPageItem(pageId: string): void {
  const tabs = panelTabs();
  if (!tabs) return; // 状态机未就绪：安全 no-op，adopt 之后用户再点即可
  state.tabs = tabs.open(state.tabs, { pageId: pageId }, pages(), { now: Date.now(), seq: ++state.pageSeq });
  renderWork();
  showTab(tabs.active(state.tabs));
}

/** 卡片 id 可能是已开标签（activate）或目录页（page: 前缀），两路都认。 */
export function openStageById(id: string): void {
  const key = String(id || "");
  if (key.indexOf("page:") === 0) { openPageItem(key.slice(5)); return; }
  const tabs = panelTabs();
  if (!tabs) return; // 状态机未就绪：安全 no-op
  const next = tabs.activate(state.tabs, key);
  if (next !== state.tabs) { state.tabs = next; renderWork(); showTab(tabs.active(state.tabs)); return; }
  const page = tabs.findPageById(key, pages());
  if (page) openPageItem(page.id);
}
