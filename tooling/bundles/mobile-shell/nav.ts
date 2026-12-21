/* tooling/bundles/mobile-shell/nav.ts
 * ─────────────────────────────────────────────────────────────────────
 * 路由：底栏条目、页头返回键与 ?page 参数最终都落在这里。
 *
 * 手机端只有两个页面（对话 / 沙盘）；控制台是覆盖层，所以 stage / console 两个旧名字一律转成
 * 「打开控制台」而不是切页。sandbox 是「沙盘」的正式名，work 是旧参数，两者落到同一页面。
 *
 * 点沙盘 tab 就是桌面「点顶栏 ⊞」的那一次点击：有新挂载时直接把内容铺上台面，
 * 不用让人再点一次卡片。
 * ─────────────────────────────────────────────────────────────────────
 */
import { html } from "./env";
import { setCapsule } from "./capsule";
import { setConsole } from "./console-drawer";
import { build } from "./shell-dom";
import { markNew } from "./work";
import { openStage } from "./stage";
import { panelTabs, state } from "./state";
import type { ShellPage } from "./contracts";

/** 点条目带来的页面名：只有 chat/work 会出现在 data-page 上，其余一律回落对话页。 */
export function pageOf(value: string | undefined): "chat" | "work" {
  return value === "work" || value === "sandbox" ? "work" : "chat";
}

/** 切页（控制台的两个旧名字转成打开抽屉，不是第三个页面）。 */
export function go(page: ShellPage): void {
  if (page === "stage" || page === "console") { setConsole(true); return; }
  build();
  if (state.consoleOpen) setConsole(false);
  if (state.capOpen) setCapsule(false);
  const enteringWork = (page === "work" || page === "sandbox");
  state.current = enteringWork ? "work" : "chat";
  if (enteringWork) {
    const badge = document.querySelector('.sh-item[data-page="work"].has-new');
    const pending = state.stageSpec;
    if (badge && pending) {
      // 状态机可能还没接管（壳在 tab-state 之前）：此时按「一次性内容」铺开，不抛错。
      const tabs = panelTabs();
      const active = tabs ? tabs.active(state.tabs) : null;
      openStage(pending, active ? active.id : "");
    }
    markNew(false);
  }
  const shell = document.getElementById("mobileShell");
  if (!shell) return;
  shell.querySelectorAll(".sh-page").forEach(function (p) {
    if (!(p instanceof HTMLElement)) return;
    p.classList.toggle("on", p.dataset.page === state.current);
  });
  shell.querySelectorAll(".sh-item[data-page]").forEach(function (b) {
    if (!(b instanceof HTMLElement)) return;
    b.classList.toggle("on", b.dataset.page === state.current);
  });
  // 对话页让原界面透出来，沙盘页真正盖住
  html.classList.toggle("shell-chat", state.current === "chat");
}
