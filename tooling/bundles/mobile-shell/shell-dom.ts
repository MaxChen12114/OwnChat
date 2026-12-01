/* tooling/bundles/mobile-shell/shell-dom.ts
 * ─────────────────────────────────────────────────────────────────────
 * 建壳：一次把 DOM 建全（对话页 / 沙盘页 / 内容舞台 / 控制台抽屉 / 状态胶囊弹层 / 底栏），
 * 并把点击与 Escape 两件事委托在这一层。
 *
 * build() 是懒建的：桌面 ≥1024px 从不调用，所以桌面零 DOM 开销；任何会碰到壳的动作
 * （切页、开控制台、开舞台）都先过 build() 这一道门，重复调用直接返回。
 *
 * 事件只在这里委托一次：内联 innerHTML 里的按钮不各自绑事件，靠 data-* 属性路由，
 * 重建/搬动节点都不会丢监听。
 * ─────────────────────────────────────────────────────────────────────
 */
import { CLOSE_ICON, ICONS } from "./icons";
import { injectCss } from "./styles";
import { setCapsule } from "./capsule";
import { setConsole } from "./console-drawer";
import { pageOf, go } from "./nav";
import { closeStage, openStageById, openStageWindow } from "./stage";
import { renderWork } from "./work";
import { state } from "./state";

/** 底栏按钮：三个键同宽同形，控制台仍是从属的覆盖式抽屉（靠 .on 高亮与遮罩表达开合）。 */
function dockItem(key: "chat" | "work" | "console", label: string, panel?: boolean): string {
  const cls = "sh-item" + (key === "chat" && !panel ? " on" : "");
  const attr = panel ? 'data-panel="console"' : 'data-page="' + key + '"';
  const aria = panel
    ? 'role="button" aria-label="控制台（桌面右栏 · 活动 / 群聊 / 状态，覆盖在当前页之上）" aria-expanded="false" aria-controls="shConsole"'
    : 'aria-label="' + label + '"';
  return '<button class="' + cls + '" ' + attr + ' ' + aria + '>' +
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[key] + '</svg>' +
    '<span>' + label + '</span></button>';
}

/** 页头：与 #topbar 同款，不再自造一套标题条语言。 */
function head(title: string, sub?: string): string {
  return '<div class="sh-head">' +
    '<h2>' + title + '</h2>' +
    (sub ? '<span class="sh-sub">' + sub + '</span>' : '') +
    '<button class="sh-close" data-back="1" aria-label="返回对话">' + CLOSE_ICON + '</button>' +
    '</div>';
}

/** 建壳（幂等）：首次调用注入样式、建 DOM、挂事件，之后只返回。 */
export function build(): void {
  if (state.built) return;
  injectCss();

  const wrap = document.createElement("div");
  wrap.id = "mobileShell";
  wrap.innerHTML =
    '<div class="sh-body">' +
      '<section class="sh-page on" data-page="chat" aria-label="对话"></section>' +

      /* 沙盘：一个「摆给人看」的台面。agent 挂上来的展示页、地图、图片、文档都算内容，
         不再只有图片算产物。卡片由 renderWork() 按分段填，内容在页内 iframe 里打开。 */
      '<section class="sh-page" data-page="work" aria-label="沙盘">' +
        head("沙盘", "内容台面") +
        '<div class="sh-body-in" id="shWorkBody">' +
          '<div class="sh-seg" id="shWorkSeg">' +
            '<button data-seg="all" class="on">全部</button>' +
            '<button data-seg="mount">挂载</button>' +
            '<button data-seg="map">地图</button>' +
            '<button data-seg="image">图片</button>' +
            '<button data-seg="doc">文档</button>' +
          '</div>' +
          '<div class="sh-panes" id="shWorkPanes"></div>' +
        '</div>' +
        /* 内容舞台：覆盖在沙盘页之上，返回即回收藏起来的 iframe（不重载） */
        '<section class="sh-stage" id="shStage" hidden aria-label="沙盘内容">' +
          '<div class="sh-stage-bar">' +
            '<button class="sh-stage-btn" data-stage-back="1" aria-label="返回沙盘">返回</button>' +
            '<b id="shStageTitle">内容</b>' +
            '<button class="sh-stage-btn" data-stage-open="1" aria-label="在新窗口打开">新窗</button>' +
          '</div>' +
          '<div class="sh-stage-box" id="shStageBox"></div>' +
        '</section>' +
      '</section>' +

      /* 控制台：桌面右栏 活动/群聊/状态的覆盖式抽屉，从任何页面唤起，不切走当前页。
         注意：它不是沙盘 —— 沙盘摆 agent 的内容，控制台看过程与状态。 */
      '<div class="sh-scrim" data-close-console="1" aria-hidden="true"></div>' +
      '<section class="sh-console" id="shConsole" role="dialog" aria-label="控制台（桌面右栏：活动 / 群聊 / 状态）" aria-hidden="true">' +
        '<div class="sh-head">' +
          '<h2>控制台</h2><span class="sh-sub">活动 / 群聊 / 状态</span>' +
          '<button class="sh-close" data-close-console="1" aria-label="收起控制台">' + CLOSE_ICON + '</button>' +
        '</div>' +
        '<div class="sh-body-in" id="shConsoleBody"></div>' +
      '</section>' +
    '</div>' +
    /* 状态胶囊弹层：里面放的是顶栏搬过来的真控件（免费/快速 与 模型下拉） */
    '<div class="sh-cap-scrim" data-close-cap="1" aria-hidden="true"></div>' +
    '<section class="sh-cap-pop" id="shCapPop" role="dialog" aria-label="模式与模型" aria-hidden="true">' +
      '<div class="sh-head">' +
        '<h2>模式与模型</h2><span class="sh-sub">免费 / 快速 · 模型</span>' +
        '<button class="sh-close" data-close-cap="1" aria-label="收起">' + CLOSE_ICON + '</button>' +
      '</div>' +
      '<div class="sh-cap-body" id="shCapsuleBody"></div>' +
      '<div class="sh-cap-tip">顶栏放不下的控件收在这里，改完直接生效；桌面端会自动搬回顶栏原位。</div>' +
    '</section>' +
    '<nav class="sh-dock" aria-label="主导航">' +
      dockItem("chat", "对话") + dockItem("work", "沙盘") + dockItem("console", "控制台", true) +
    '</nav>';
  document.body.appendChild(wrap);

  wrap.addEventListener("click", function (e) {
    const t = e.target;
    if (!(t instanceof Element)) return;
    if (t.closest("[data-close-cap]")) { setCapsule(false); return; }
    const close = t.closest("[data-close-console]");
    if (close) { setConsole(false); return; }
    const panelBtn = t.closest("[data-panel]");
    if (panelBtn) { setConsole(!state.consoleOpen); return; }
    const card = t.closest("[data-open]");
    if (card instanceof HTMLElement) { openStageById(card.dataset.open || ""); return; }
    if (t.closest("[data-stage-back]")) { closeStage(false); return; }
    if (t.closest("[data-stage-open]")) { openStageWindow(); return; }
    const item = t.closest(".sh-item");
    if (item instanceof HTMLElement && item.dataset.page) { go(pageOf(item.dataset.page)); return; }
    if (t.closest("[data-back]")) { go("chat"); return; }
    const seg = t.closest("[data-seg]");
    if (seg instanceof HTMLElement) {
      const which = seg.dataset.seg;
      const box = document.getElementById("shWorkBody");
      if (!box) return;
      box.querySelectorAll("[data-seg]").forEach(function (b) {
        if (!(b instanceof HTMLElement)) return;
        b.classList.toggle("on", b.dataset.seg === which);
      });
      renderWork(which);
    }
  });

  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    const stage = document.getElementById("shStage");
    if (stage && !stage.hidden) { closeStage(false); return; }
    if (state.capOpen) { setCapsule(false); return; }
    if (state.consoleOpen) setConsole(false);
  });

  state.built = true;
  renderWork("all");
}
