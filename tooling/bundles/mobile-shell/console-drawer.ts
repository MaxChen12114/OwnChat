/* tooling/bundles/mobile-shell/console-drawer.ts
 * ─────────────────────────────────────────────────────────────────────
 * 控制台抽屉：当前会话的过程视图（活动 / 群聊 / 状态），从底栏唤起、覆盖在当前页之上。
 *
 * 为什么搬桌面右栏：这三栏 tab 的内容、事件与滚动都在桌面右栏里维护着，重写一份就是第二个
 * 真源。壳只把 #rightSidebar 整块搬进抽屉，收起后留在面板里（显隐交给 CSS），不反复搬动；
 * 右栏真的缺失时给一句可读提示，不让用户盯着一块空抽屉。
 *
 * 它不是沙盘：沙盘摆 agent 的内容，控制台看过程与状态，两者不合并。
 * ─────────────────────────────────────────────────────────────────────
 */
import { html, slot } from "./env";
import { moveHome, moveTo } from "./relocate";
import { setCapsule } from "./capsule";
import { build } from "./shell-dom";
import { state } from "./state";

/** 控制台 = 桌面右栏整块搬过来（活动 / 群聊 / 状态 三栏 tab 随之可用，不用重写内容）。 */
export function placeStage(): boolean {
  const aside = slot("rightSidebar");
  const host = document.getElementById("shConsoleBody");
  if (!host) return false;
  const missing = host.querySelector("[data-sh-console-missing]");
  if (!aside) {
    // 右栏是静态 #rightSidebar，正常不会缺；真缺时给一句可读提示，别让用户盯空抽屉。
    if (!host.childElementCount) {
      host.innerHTML = '<div class="sh-hint" data-sh-console-missing><b>桌面右栏未就绪</b>' +
        '控制台读取的是桌面右栏「活动 / 群聊 / 状态」。右栏挂载后重新打开控制台即可。</div>';
    }
    return false;
  }
  if (missing) missing.remove();
  if (aside.parentNode !== host) moveTo(aside, host);
  return true;
}

/** 桌面态：右栏搬回原位。 */
export function homeStage(): void {
  const aside = slot("rightSidebar");
  if (aside) moveHome(aside);
}

/** 控制台开合。右栏只在首次打开时搬一次，收起后留在面板里（显隐交给 CSS）。 */
export function setConsole(open: boolean): void {
  build();
  state.consoleOpen = !!open;
  if (state.consoleOpen) { setCapsule(false); placeStage(); }
  html.classList.toggle("shell-console-open", state.consoleOpen);
  const panel = document.getElementById("shConsole");
  if (panel) panel.setAttribute("aria-hidden", state.consoleOpen ? "false" : "true");
  const btn = document.querySelector("[data-panel]");
  if (btn) btn.setAttribute("aria-expanded", state.consoleOpen ? "true" : "false");
  document.querySelectorAll(".sh-item[data-panel]").forEach(function (b) {
    b.classList.toggle("on", state.consoleOpen);
  });
}
