/* tooling/bundles/mobile-shell/boot.ts
 * ─────────────────────────────────────────────────────────────────────
 * 开壳时机：媒体查询决定桌面/手机、直达参数只吃一次、放行卡与内容面板配置变化联动。
 *
 * apply() 是唯一在两种布局间切换的函数：手机态建壳、贴 shell-mobile、搬胶囊、补 __panel；
 * 桌面态把类名、抽屉、胶囊、右栏与 __panel 全部还原，且从不建壳（桌面零开销）。
 *
 * 直达参数只吃一次（见 bootConsole / bootCap 的注释），否则 resize 触发 apply() 时会把用户
 * 手动关掉的面板又掀开。
 * ─────────────────────────────────────────────────────────────────────
 */
import { html, win } from "./env";
import { homeCapsule, placeCapsule, setCapsule } from "./capsule";
import { homeStage, setConsole } from "./console-drawer";
import { go } from "./nav";
import { patchPanelWhenReady, unpatchPanel } from "./panel";
import { build } from "./shell-dom";
import { forceShellCss } from "./shell-css";
import { showTab } from "./stage";
import { renderWork } from "./work";
import { adoptPanelTabs, panelTabs, state } from "./state";

const params = new URLSearchParams(location.search);
const FORCE = params.get("shell") === "mobile";
const MQ = win.matchMedia("(max-width: 1023px)");
const bootParam = params.get("page");
if (bootParam === "work" || bootParam === "sandbox") state.current = "work";
// 直达参数只吃一次，避免 resize 触发 apply() 时把用户手动关掉的面板又掀开
let bootConsole = (bootParam === "console" || bootParam === "stage");
let bootCap = params.get("cap") === "1";
/** pending 是否是壳自动顶起来的抽屉；用户自己打开的控制台不归它关。 */
let permSurfaced = false;
let scheduleTimer = 0;

/** 手机态开壳 / 桌面态还原（唯一在两种布局间切换的函数）。 */
export function apply(): void {
  const adopted = adoptPanelTabs();
  const on = FORCE || MQ.matches;
  if (!on) {
    html.classList.remove("shell-mobile", "shell-chat", "shell-console-open", "shell-cap-open");
    // 抽屉的 aria/高亮与 .on 状态跟着壳一起复位，免得回到手机态还留着「已展开」。
    if (state.built) setConsole(false);
    state.consoleOpen = false;
    unpatchPanel();          // 桌面把 __panel 还给 panel-host，一个字节不改它的行为
    homeCapsule();
    homeStage();
    return;
  }
  // 强制开壳（?shell=mobile）可能在 >1023px 的宽桌面：壳样式表的 media 条件不成立，先把
  // link 的 media 置回 all，样式表加载后照常生效。正常桌面与手机走 media 条件，不碰这里。
  if (FORCE) forceShellCss(document);
  build();
  if (adopted) renderWork(state.workSeg); // 晚到的状态机接管：目录卡片补一次
  html.classList.add("shell-mobile");
  go(state.current);
  placeCapsule();
  patchPanelWhenReady();     // 手机端 panelSvc 由 runtimeCore 晚挂载：补契约定时重试到出现为止
  if (bootConsole) { setConsole(true); bootConsole = false; }
  if (bootCap) { setCapsule(true); bootCap = false; }
}

function schedule(): void {
  win.clearTimeout(scheduleTimer);
  scheduleTimer = win.setTimeout(apply, 80);
}

/** 注册联动事件并按当前布局开壳（DOM 已就绪就立即开，否则等 DOMContentLoaded）。 */
export function boot(): void {
  /* 放行卡联动：agent-console.js 有待放行请求时广播 cfw:perm-pending，决策后广播 cfw:perm-resolved。
     壳只收「这次由它自动顶起」的抽屉，用户自己打开的控制台不动；多张卡连发 pending 不覆盖首标记，
     免得第二张卡把「本来关着」记成「本来开着」。 */
  win.addEventListener("cfw:perm-pending", function () {
    if (!html.classList.contains("shell-mobile")) return;
    if (!permSurfaced && !state.consoleOpen) permSurfaced = true;
    setConsole(true);                       // 首次打开时把右栏搬进抽屉
    const foundTab = document.querySelector('#rightSidebar .rs-tab[data-rs-tab="fishbowl"]');
    const tab = foundTab instanceof HTMLElement ? foundTab : null;
    if (tab && !tab.classList.contains("active")) tab.click();
  });
  win.addEventListener("cfw:perm-resolved", function () {
    if (!permSurfaced) return;
    permSurfaced = false;
    if (html.classList.contains("shell-mobile") && state.consoleOpen) setConsole(false);
  });

  /* Settings saved a sandbox/GEO root: pages() re-reads sandboxViews on the next call, so re-render
     the work grid and re-resolve the active stage instead of keeping a stale iframe URL. */
  win.addEventListener("panel:config-changed", function () {
    if (!html.classList.contains("shell-mobile") || state.current !== "work") return;
    const tabs = panelTabs();
    if (!tabs) return;
    renderWork(state.workSeg);
    const active = tabs.active(state.tabs);
    if (active) showTab(active);
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", apply);
  } else {
    apply();
  }
  if (MQ.addEventListener) MQ.addEventListener("change", schedule);
  else if (MQ.addListener) MQ.addListener(schedule);
}
